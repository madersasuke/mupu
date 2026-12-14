'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const DEFAULT_TIMESTAMP = 'http://timestamp.digicert.com';
const CODE_SIGNING_EKU = '1.3.6.1.5.5.7.3.3';
const CERTIFICATE_VARS = ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD'];

function normalizedThumbprint(value) {
  const result = String(value || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-F0-9]{40}$/.test(result)) throw new Error('MUPU_SIGN_CERT_SHA1 必须是 40 位证书指纹。');
  return result;
}

function timestampUrl(value) {
  let url;
  try { url = new URL(value || DEFAULT_TIMESTAMP); } catch { throw new Error('签名时间戳地址无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('签名时间戳必须使用无账号密码的 HTTP(S) 地址。');
  }
  return url.toString();
}

function inspectCertificate(source, env) {
  const fixedScript = fs.readFileSync(path.join(__dirname, 'inspect-signing-certificate.ps1'), 'utf8');
  const encodedCommand = Buffer.from(fixedScript, 'utf16le').toString('base64');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand], {
    input: JSON.stringify(source), encoding: 'utf8', windowsHide: true, env,
    timeout: 90_000, maxBuffer: 1024 * 1024,
  });
  // Do not echo provider errors: no paths, certificate passwords or environment values in logs.
  if (result.error || result.status !== 0) throw new Error('无法读取签名证书：请检查证书、密码、私钥权限及在线信任链。');
  try { return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim()); }
  catch { throw new Error('签名证书检查未返回有效结果。'); }
}

function validateCertificate(certificate, policy, now = Date.now()) {
  if (!certificate || certificate.hasPrivateKey !== true) throw new Error('签名证书没有可用私钥。');
  if (!Array.isArray(certificate.ekuOids) || !certificate.ekuOids.includes(CODE_SIGNING_EKU)) {
    throw new Error('证书未明确包含代码签名用途 EKU。');
  }
  const from = Date.parse(certificate.notBefore);
  const until = Date.parse(certificate.notAfter);
  if (!Number.isFinite(from) || !Number.isFinite(until) || now < from || now >= until) {
    throw new Error('签名证书尚未生效或已过期。');
  }
  if (certificate.selfSigned !== false || certificate.chainTrusted !== true) {
    throw new Error('代码签名证书必须通过在线信任链验证，不能使用自签证书。');
  }
  if (certificate.publisherName !== policy.publisherName) throw new Error('签名证书发布者与 build/signing-policy.json 不一致。');
  if (policy.certificateSha256 && certificate.certificateSha256?.toLowerCase() !== policy.certificateSha256.toLowerCase()) {
    throw new Error('签名证书与发布策略固定的 SHA256 不一致。');
  }
  normalizedThumbprint(certificate.thumbprint);
  return certificate;
}

function der(tag, value) {
  const bytes = Buffer.from(value);
  const length = bytes.length < 128 ? Buffer.from([bytes.length]) : (() => {
    const hex = bytes.length.toString(16).padStart(Math.ceil(bytes.length.toString(16).length / 2) * 2, '0');
    const size = Buffer.from(hex, 'hex');
    return Buffer.concat([Buffer.from([0x80 | size.length]), size]);
  })();
  return Buffer.concat([Buffer.from([tag]), length, bytes]);
}

function createTimestampQuery() {
  const digest = crypto.createHash('sha256').update(crypto.randomBytes(32)).digest();
  const algorithm = der(0x30, Buffer.from('06096086480165030402010500', 'hex'));
  const imprint = der(0x30, Buffer.concat([algorithm, der(0x04, digest)]));
  const nonceBytes = crypto.randomBytes(8);
  nonceBytes[0] |= 0x80;
  const nonce = der(0x02, Buffer.concat([Buffer.from([0]), nonceBytes]));
  return { digest, body: der(0x30, Buffer.concat([der(0x02, [1]), imprint, nonce, der(0x01, [0xff])])) };
}

function readDer(buffer, offset = 0) {
  const tag = buffer[offset++];
  let length = buffer[offset++];
  if (tag == null || length == null) throw new Error('invalid DER');
  if (length & 0x80) {
    const count = length & 0x7f;
    if (!count || count > 4 || offset + count > buffer.length) throw new Error('invalid DER length');
    length = buffer.readUIntBE(offset, count); offset += count;
  }
  if (offset + length > buffer.length) throw new Error('truncated DER');
  return { tag, value: buffer.subarray(offset, offset + length), next: offset + length };
}

function validateTimestampReply(reply, digest) {
  try {
    const response = readDer(reply);
    if (response.tag !== 0x30 || response.next !== reply.length) return false;
    const statusInfo = readDer(response.value);
    if (statusInfo.tag !== 0x30) return false;
    const status = readDer(statusInfo.value);
    if (status.tag !== 0x02 || status.value.length !== 1 || ![0, 1].includes(status.value[0])) return false;
    const token = readDer(response.value, statusInfo.next);
    if (token.tag !== 0x30 || token.next !== response.value.length) return false;
    const contentType = readDer(token.value);
    const signedData = Buffer.from('2a864886f70d010702', 'hex');
    // This is a liveness check. The final Authenticode gate verifies the trusted timestamp signature.
    return contentType.tag === 0x06 && contentType.value.equals(signedData) && token.value.includes(digest);
  } catch { return false; }
}

function probeTimestamp(address) {
  const endpoint = timestampUrl(address);
  const query = createTimestampQuery();
  return new Promise((resolve, reject) => {
    const transport = endpoint.startsWith('https:') ? https : http;
    const request = transport.request(endpoint, {
      method: 'POST', timeout: 15_000,
      headers: { 'content-type': 'application/timestamp-query', accept: 'application/timestamp-reply', 'content-length': query.body.length },
    }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) request.destroy(new Error('timestamp reply too large'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        if (response.statusCode !== 200 || !validateTimestampReply(Buffer.concat(chunks), query.digest)) {
          reject(new Error('签名时间戳服务未返回有效 RFC3161 回复，已停止正式构建。'));
        } else resolve(true);
      });
      response.on('error', () => reject(new Error('签名时间戳服务连接失败，已停止正式构建。')));
    });
    request.once('timeout', () => request.destroy(new Error('timestamp timeout')));
    request.once('error', () => reject(new Error('签名时间戳服务无法连接，已停止正式构建。')));
    request.end(query.body);
  });
}

/**
 * The returned env may contain a PFX password. Pass it directly to spawn; never log it.
 * Release builds require a real certificate and policy before prepareRuntime/build runs.
 * The only unsigned path is the explicit local `dir` target, never an installer/portable.
 */
async function createSigningConfig(options = {}) {
  const { baseConfig = {}, target = 'nsis', env = process.env, platform = process.platform,
    projectRoot = path.resolve(__dirname, '..'),
    inspect = inspectCertificate, probe = probeTimestamp, now = Date.now(),
  } = options;
  const targets = Array.isArray(target) ? target : [target];
  if (targets.length < 1 || targets.some(value => !['dir', 'nsis', 'portable'].includes(value))) throw new Error('未知 Windows 打包目标。');
  const development = targets.length === 1 && targets[0] === 'dir';
  const config = structuredClone(baseConfig);
  const builderEnv = { ...env };
  for (const name of CERTIFICATE_VARS) delete builderEnv[name];
  config.win = { ...config.win, verifyUpdateCodeSignature: true };
  delete config.win.signtoolOptions;
  delete config.win.azureSignOptions;
  // Azure support is deliberately not activated: electron-builder automatically installs its
  // PowerShell modules. Configure that provider only after the company account is provisioned.
  if (development) {
    config.forceCodeSigning = false;
    config.win.signExecutable = false;
    return { config, env: builderEnv, summary: { mode: 'unsigned-development', distributable: false } };
  }
  if (platform !== 'win32') throw new Error('正式 Windows 签名构建必须在 Windows 上执行。');
  if (env.ELECTRON_BUILDER_OFFLINE === 'true') throw new Error('正式签名构建必须联网完成时间戳，不能设置 ELECTRON_BUILDER_OFFLINE=true。');
  if (env.MUPU_AZURE_SIGN_ENDPOINT || baseConfig.win?.azureSignOptions) {
    throw new Error('Azure Artifact Signing 尚未完成公司账号配置；此接入不会自动安装模块或注册身份。请使用已配置的正式证书。');
  }
  const hasStore = Boolean(env.MUPU_SIGN_CERT_SHA1);
  const hasPfx = Boolean(env.MUPU_SIGN_PFX_FILE);
  if (hasStore === hasPfx) throw new Error('正式发布需要且只能选择一个签名证书来源：MUPU_SIGN_CERT_SHA1 或 MUPU_SIGN_PFX_FILE。当前未配置可发布证书。');
  const policyFile = options.policyFile || path.join(projectRoot, 'build', 'signing-policy.json');
  const readPolicy = options.readPolicy || require('./verify-signature.cjs').readSigningPolicy;
  const policy = readPolicy(policyFile);
  const source = hasStore ? { mode: 'store', thumbprint: normalizedThumbprint(env.MUPU_SIGN_CERT_SHA1) } : (() => {
    const file = env.MUPU_SIGN_PFX_FILE;
    let isFile = false;
    try { isFile = fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true; } catch { /* handled below */ }
    if (!path.isAbsolute(file) || !/\.(pfx|p12)$/i.test(file) || !isFile) {
      throw new Error('MUPU_SIGN_PFX_FILE 必须指向本机绝对路径的现有 PFX/P12 文件。');
    }
    if (typeof env.MUPU_SIGN_PFX_PASSWORD !== 'string') throw new Error('请通过 MUPU_SIGN_PFX_PASSWORD 环境变量提供 PFX 密码（允许空密码）。');
    // electron-builder 26.15.3 trims passwords before calling SignTool. Reject that
    // unsupported case rather than silently changing the caller's actual password.
    if (env.MUPU_SIGN_PFX_PASSWORD !== env.MUPU_SIGN_PFX_PASSWORD.trim()) {
      throw new Error('当前构建器不支持首尾含空白的 PFX 密码，请由证书管理员提供兼容的证书文件。');
    }
    return { mode: 'pfx', file };
  })();
  const certificate = validateCertificate(await inspect(source, env), policy, now);
  if (hasStore && normalizedThumbprint(certificate.thumbprint) !== source.thumbprint) throw new Error('读取到的证书与所选指纹不一致。');
  const timestamp = timestampUrl(env.MUPU_SIGN_TIMESTAMP_URL);
  if (await probe(timestamp) !== true) throw new Error('签名时间戳服务未通过检查。');
  const signtoolOptions = {
    signingHashAlgorithms: ['sha256'],
    publisherName: policy.publisherName,
    rfc3161TimeStampServer: timestamp,
    timeStampServer: timestamp,
    ...(hasStore ? { certificateSha1: source.thumbprint } : { certificateFile: source.file }),
  };
  if (hasPfx) builderEnv.WIN_CSC_KEY_PASSWORD = env.MUPU_SIGN_PFX_PASSWORD;
  config.forceCodeSigning = true;
  config.win = { ...config.win, signExecutable: true, signAndEditExecutable: true, signtoolOptions };
  return {
    config, env: builderEnv,
    summary: { mode: source.mode, publisherName: policy.publisherName, thumbprint: certificate.thumbprint,
      expiresAt: certificate.notAfter, timestamp, distributable: true },
  };
}

module.exports = { createSigningConfig, inspectCertificate, validateCertificate, probeTimestamp,
  createTimestampQuery, validateTimestampReply, timestampUrl };
