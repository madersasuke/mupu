$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Read only certificate metadata. Do not import a certificate into any Windows store.
# The PFX password is inherited in the environment, never placed in arguments/output.
$certificates = $null
$chain = $null
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  if ($request.mode -eq 'store') {
    $wanted = ([string]$request.thumbprint).ToUpperInvariant()
    $candidates = @(
      Get-ChildItem -LiteralPath 'Cert:\CurrentUser\My', 'Cert:\LocalMachine\My' |
        Where-Object { $_.Thumbprint -eq $wanted -and $_.HasPrivateKey }
    )
    if ($candidates.Count -lt 1) { throw 'certificate unavailable' }
    $certificate = $candidates[0]
  } elseif ($request.mode -eq 'pfx') {
    $certificates = [System.Security.Cryptography.X509Certificates.X509Certificate2Collection]::new()
    $flags = [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet
    $certificates.Import([string]$request.file, [string]$env:MUPU_SIGN_PFX_PASSWORD, $flags)
    $candidates = @($certificates | Where-Object { $_.HasPrivateKey })
    if ($candidates.Count -ne 1) { throw 'one signing identity required' }
    $certificate = $candidates[0]
  } else { throw 'unsupported certificate source' }

  $eku = @()
  foreach ($extension in $certificate.Extensions) {
    if ($extension.Oid.Value -eq '2.5.29.37') {
      $typed = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($extension, $extension.Critical)
      $eku = @($typed.EnhancedKeyUsages | ForEach-Object { $_.Value })
    }
  }
  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::Online
  $chain.ChainPolicy.RevocationFlag = [System.Security.Cryptography.X509Certificates.X509RevocationFlag]::ExcludeRoot
  $chain.ChainPolicy.UrlRetrievalTimeout = [TimeSpan]::FromSeconds(15)
  $chain.ChainPolicy.ApplicationPolicy.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3')) | Out-Null
  if ($certificates) { $chain.ChainPolicy.ExtraStore.AddRange($certificates) }
  $trusted = $chain.Build($certificate)
  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  try { $digest = [BitConverter]::ToString($sha256.ComputeHash($certificate.RawData)).Replace('-', '').ToLowerInvariant() }
  finally { $sha256.Dispose() }
  [ordered]@{
    publisherName = $certificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    subject = $certificate.Subject
    issuer = $certificate.Issuer
    thumbprint = $certificate.Thumbprint
    certificateSha256 = $digest
    notBefore = $certificate.NotBefore.ToUniversalTime().ToString('o')
    notAfter = $certificate.NotAfter.ToUniversalTime().ToString('o')
    hasPrivateKey = $certificate.HasPrivateKey
    ekuOids = @($eku)
    chainTrusted = $trusted
    chainStatus = @($chain.ChainStatus | ForEach-Object { $_.Status.ToString() })
    selfSigned = ($certificate.Subject -eq $certificate.Issuer)
  } | ConvertTo-Json -Depth 4 -Compress
} catch {
  # The original exception may contain a private path or provider-specific detail.
  [Console]::Error.WriteLine('Signing certificate inspection failed. Check the selected certificate, password, private-key access and trust chain.')
  exit 1
} finally {
  if ($chain) { $chain.Dispose() }
  if ($certificates) { foreach ($item in $certificates) { $item.Dispose() } }
}
