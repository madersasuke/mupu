'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const runFile = promisify(execFile);
const POLICY_FILE = path.resolve(__dirname, '..', 'build', 'signing-policy.json');
const SIGNATURE_STATUSES = new Set(['NotSigned', 'HashMismatch', 'NotTrusted', 'NotSupportedFileFormat', 'UnknownError', 'Incompatible']);

function signatureError(message) {
  const error = new Error(`代码签名校验失败：${message}`);
  error.code = 'ERR_MUPU_AUTHENTICODE';
  return error;
}

function validateSigningPolicy(value) {
  if (!value || value.version !== 1 || typeof value.publisherName !== 'string'
    || !value.publisherName.trim() || value.publisherName !== value.publisherName.trim()
    || value.publisherName.length > 256 || /[\r\n\0]/.test(value.publisherName)
    || (value.certificateSha256 !== undefined && (typeof value.certificateSha256 !== 'string'
      || !/^[\da-f]{64}$/i.test(value.certificateSha256)))) {
    throw signatureError('请配置正式代码签名证书的发布者名称。');
  }
  return { version: 1, publisherName: value.publisherName,
    ...(value.certificateSha256 ? { certificateSha256: value.certificateSha256.toUpperCase() } : {}) };
}

function readSigningPolicy(filename = POLICY_FILE) {
  let value;
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) throw new Error();
    value = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
  } catch { throw signatureError('缺少有效的 build/signing-policy.json；不能发布未签名安装包。'); }
  return validateSigningPolicy(value);
}

// Return only public certificate metadata. Never forward PowerShell exception text,
// certificate-store contents, environment variables or signing provider diagnostics.
const INSPECTION_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# The caller may be PowerShell 7 with its own PSModulePath. Load the Windows
# PowerShell modules explicitly so its inherited module path cannot hide them.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
function Test-CertificateChain($certificate, $purpose) {
  if ($null -eq $certificate) { return $false }
  $certificateChain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  try {
    $null = $certificateChain.ChainPolicy.ApplicationPolicy.Add([System.Security.Cryptography.Oid]::new($purpose))
    $certificateChain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::Online
    $certificateChain.ChainPolicy.RevocationFlag = [System.Security.Cryptography.X509Certificates.X509RevocationFlag]::ExcludeRoot
    $certificateChain.ChainPolicy.UrlRetrievalTimeout = [TimeSpan]::FromSeconds(15)
    # WinTrust validates signing time using the timestamp. Check chain trust without
    # incorrectly rejecting a properly timestamped signature after certificate expiry.
    $certificateChain.ChainPolicy.VerificationFlags = [System.Security.Cryptography.X509Certificates.X509VerificationFlags]::IgnoreNotTimeValid
    return [bool]$certificateChain.Build($certificate)
  } finally { $certificateChain.Dispose() }
}
try {
  $signature = Get-AuthenticodeSignature -LiteralPath $env:MUPU_SIGNATURE_TARGET
  $certificate = $signature.SignerCertificate
  $timestampCertificate = $signature.TimeStamperCertificate
  $certificateHash = $null
  $publisherName = $null
  $codeSigningEku = $false
  if ($null -ne $certificate) {
    $publisherName = $certificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    $hashAlgorithm = [System.Security.Cryptography.SHA256]::Create()
    try { $certificateHash = [BitConverter]::ToString($hashAlgorithm.ComputeHash($certificate.RawData)).Replace('-', '') }
    finally { $hashAlgorithm.Dispose() }
    foreach ($extension in $certificate.Extensions) {
      if ($extension -is [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]) {
        foreach ($usage in $extension.EnhancedKeyUsages) { if ($usage.Value -eq '1.3.6.1.5.5.7.3.3') { $codeSigningEku = $true } }
      }
    }
  }
  [ordered]@{
    status = $signature.Status.ToString()
    signatureType = $signature.SignatureType.ToString()
    publisherName = $publisherName
    certificateSha256 = $certificateHash
    codeSigningEku = $codeSigningEku
    signerTrusted = (Test-CertificateChain $certificate '1.3.6.1.5.5.7.3.3')
    hasTimestamp = ($null -ne $timestampCertificate)
    timestampTrusted = (Test-CertificateChain $timestampCertificate '1.3.6.1.5.5.7.3.8')
  } | ConvertTo-Json -Compress
} catch { [Console]::Error.Write('AUTHENTICODE_INSPECTION_FAILED'); exit 1 }
`;

async function inspectAuthenticode(filename, { platform = process.platform } = {}) {
  if (platform !== 'win32') throw signatureError('正式发布必须在 Windows 上验证 Authenticode 信任。');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await runFile(powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(INSPECTION_SCRIPT, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 120000, maxBuffer: 64 * 1024,
        env: { ...process.env, MUPU_SIGNATURE_TARGET: path.resolve(filename) }, encoding: 'utf8' });
    return JSON.parse(stdout.trim().replace(/^\uFEFF/, ''));
  } catch { throw signatureError('无法完成 Windows 证书信任验证，请检查证书和时间戳服务连接。'); }
}

function validateSignatureInspection(inspection, policy) {
  const expected = validateSigningPolicy(policy);
  if (!inspection || typeof inspection !== 'object' || inspection.status !== 'Valid') {
    const status = SIGNATURE_STATUSES.has(inspection?.status) ? inspection.status : 'Invalid';
    throw signatureError(`安装包签名无效（${status}）。`);
  }
  if (inspection.signatureType !== 'Authenticode') throw signatureError('安装包必须包含嵌入式 Authenticode 签名。');
  if (inspection.signerTrusted !== true || inspection.codeSigningEku !== true) {
    throw signatureError('代码签名证书不受本机信任或缺少代码签名用途。');
  }
  if (inspection.publisherName !== expected.publisherName) throw signatureError('签名发布者与正式发布配置不一致。');
  if (!/^[\da-f]{64}$/i.test(inspection.certificateSha256 || '')
    || (expected.certificateSha256 && inspection.certificateSha256.toUpperCase() !== expected.certificateSha256)) {
    throw signatureError('签名证书与正式发布配置不一致。');
  }
  if (inspection.hasTimestamp !== true || inspection.timestampTrusted !== true) {
    throw signatureError('缺少受信任的签名时间戳。');
  }
  return { verified: true, status: 'Valid', publisherName: inspection.publisherName,
    certificateSha256: inspection.certificateSha256.toUpperCase(), timestampVerified: true };
}

async function verifySignature(filename, { policy, inspect = inspectAuthenticode } = {}) {
  const expected = policy === undefined ? readSigningPolicy() : validateSigningPolicy(policy);
  let stat;
  try { stat = fs.lstatSync(filename); } catch { throw signatureError('安装包不存在。'); }
  if (!stat.isFile() || stat.isSymbolicLink()) throw signatureError('安装包文件类型无效。');
  let inspection;
  try { inspection = await inspect(filename); }
  catch { throw signatureError('无法读取安装包签名，请检查 Windows 证书信任和时间戳服务连接。'); }
  return validateSignatureInspection(inspection, expected);
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 3) throw signatureError('用法：node scripts/verify-signature.cjs <安装包.exe>');
    console.log(JSON.stringify(await verifySignature(path.resolve(process.argv[2])), null, 2));
  })().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { readSigningPolicy, validateSigningPolicy, inspectAuthenticode, validateSignatureInspection, verifySignature };
