param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [Parameter(Mandatory = $true)][string]$PackageDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$resourceComponents = @('resources/app.asar', 'resources/web', 'resources/suno-browser.py', 'resources/suno-browser-arrange.py',
  'resources/yue-worker.py', 'resources/yue-launch.ps1', 'resources/yue-audit-node.py', 'resources/sheetsage-cover-node.py', 'resources/update-config.json')
$executableName = [string][char]0x5e55 + [string][char]0x8c31 + '.exe'
$baseComponents = @($resourceComponents) + @($executableName)
$companyBootstrap = 'mupu-company-profile.json'
$allowed = @($baseComponents)
$clock = [Diagnostics.Stopwatch]::StartNew()
$phases = [Collections.Generic.List[object]]::new()
$root = $null; $journal = $null; $lock = $null; $result = 10; $phase = 'preflight'; $version = $null
$immutableCount = 0; $immutableBytes = [long]0; $payloadBytes = [long]0
$failureLine = 0; $failureType = $null
$pathCheckCache = $null

function Record-Phase([string]$Name) {
  $script:phase = $Name
  $script:phases.Add(@{ phase = $Name; elapsedMs = $script:clock.ElapsedMilliseconds })
}
function Assert-Parts([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value) -or $Value -match '[\x00-\x1f:*?"<>|]' -or $Value -match '^[\\/]' -or $Value -match '[\\/]$') { throw 'Unsafe relative path' }
  foreach ($part in ($Value -split '[\\/]')) {
    if ($part -eq '' -or $part -eq '.' -or $part -eq '..' -or $part -match '[ .]$') { throw 'Unsafe path component' }
  }
}
function Assert-NoLink([string]$Path) {
  $current = [IO.Path]::GetFullPath($Path)
  while ($current) {
    if ($null -ne $script:pathCheckCache -and $script:pathCheckCache.Contains($current)) { break }
    try {
      $attributes = [IO.File]::GetAttributes($current)
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point rejected' }
      if ($null -ne $script:pathCheckCache -and ($attributes -band [IO.FileAttributes]::Directory) -ne 0) { $null = $script:pathCheckCache.Add($current) }
    } catch [IO.FileNotFoundException] { } catch [IO.DirectoryNotFoundException] { }
    $parent = [IO.Path]::GetDirectoryName($current)
    if ($parent -eq $current) { break }
    $current = $parent
  }
}
function Local-Root([string]$Value) {
  if ($Value -notmatch '^[A-Za-z]:[\\/].+' -or $Value.Substring(3) -match '[\x00-\x1f:*?"<>|]') { throw 'Local absolute directory required' }
  Assert-Parts $Value.Substring(3).TrimEnd('\', '/')
  $resolved = [IO.Path]::GetFullPath($Value).TrimEnd('\', '/')
  Assert-NoLink $resolved
  if (-not [IO.Directory]::Exists($resolved)) { throw 'Directory missing' }
  return $resolved
}
function Child-Path([string]$Base, [string]$Relative) {
  Assert-Parts $Relative
  $value = [IO.Path]::GetFullPath([IO.Path]::Combine($Base, $Relative.Replace('/', '\')))
  if (-not $value.StartsWith($Base + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Path escaped root' }
  Assert-NoLink $value
  return $value
}
function Tree-Items([string]$Path) {
  Assert-NoLink $Path
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  $item
  if ($item.PSIsContainer) {
    # Enumerate each level only after checking it, so junctions are never followed.
    foreach ($child in @(Get-ChildItem -LiteralPath $Path -Force)) {
      if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point rejected' }
      Tree-Items $child.FullName
    }
  }
}
function File-Hash([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = $null
  try {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
  } finally { if ($stream) { $stream.Dispose() }; $sha.Dispose() }
}
function Fingerprint([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return 'absent' }
  $records = foreach ($item in @(Tree-Items $Path)) {
    $relative = $item.FullName.Substring($Path.Length).Replace('\', '/')
    if ($item.PSIsContainer) { 'D:' + $relative }
    else { 'F:' + $relative + ':' + $item.Length + ':' + (File-Hash $item.FullName) }
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((($records | Sort-Object -CaseSensitive) -join "`n"))))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function Read-SmallText([string]$Path, [long]$Limit = 8388608) {
  Assert-NoLink $Path
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.PSIsContainer -or $item.Length -gt $Limit) { throw 'Invalid metadata file' }
  return [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
}
function Read-SmallJson([string]$Path, [long]$Limit = 8388608) {
  return (Read-SmallText $Path $Limit) | ConvertFrom-Json
}
function Verify-ImmutableFiles([string]$ManifestText, [string]$Base, [string[]]$Components) {
  # The runtime has >10,000 files. A native .NET loop keeps every SHA256,
  # bounds, credential and reparse check without per-file PowerShell dispatch.
  if (-not ('MupuImmutableVerifier' -as [type])) {
    Add-Type -ReferencedAssemblies @('System.Web.Extensions', 'System.Core') -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
public static class MupuImmutableVerifier {
    static readonly Regex Unsafe = new Regex("[\\x00-\\x1f:*?\"<>|]", RegexOptions.Compiled);
    static readonly Regex Digest = new Regex("\\A[a-fA-F0-9]{64}\\z", RegexOptions.Compiled);
    static readonly Regex Credential = new Regex("\\A(auth\\.json|company-profile\\.bin|mupu-company-profile\\.json|yue2-lan-auth\\.json|codex_auth\\.age|\\.env(\\..*)?)\\z", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    static void NoLink(string path, HashSet<string> directories) {
        for (string current = path; !String.IsNullOrEmpty(current); current = Path.GetDirectoryName(current)) {
            if (directories.Contains(current)) break;
            try {
                FileAttributes attributes = File.GetAttributes(current);
                if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Reparse point rejected");
                if ((attributes & FileAttributes.Directory) != 0) directories.Add(current);
            } catch (FileNotFoundException) { } catch (DirectoryNotFoundException) { }
        }
    }
    public static long[] Verify(string json, string root, string[] components) {
        JavaScriptSerializer serializer = new JavaScriptSerializer { MaxJsonLength = 8388608, RecursionLimit = 64 };
        var manifest = serializer.DeserializeObject(json) as Dictionary<string, object>;
        object[] records = manifest == null ? null : manifest["immutable"] as object[];
        if (records == null || records.Length == 0) throw new InvalidDataException("Missing immutable records");
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var directories = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long count = 0, bytes = 0;
        using (SHA256 sha = SHA256.Create()) foreach (object value in records) {
            var record = value as Dictionary<string, object>;
            string relative = record == null ? null : record["path"] as string;
            string expected = record == null ? null : record["sha256"] as string;
            if (String.IsNullOrWhiteSpace(relative) || relative.Contains("\\") || relative.StartsWith("/") || relative.EndsWith("/") || Unsafe.IsMatch(relative)
                || expected == null || !Digest.IsMatch(expected) || !seen.Add(relative)) throw new InvalidDataException("Invalid immutable record");
            foreach (string part in relative.Split('/')) {
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(" ") || part.EndsWith(".")) throw new InvalidDataException("Unsafe path component");
                if (Credential.IsMatch(part)) throw new InvalidDataException("Unexpected credential file");
            }
            foreach (string component in components) {
                if (relative == component || component == "resources/web" && relative.StartsWith("resources/web/", StringComparison.Ordinal)) throw new InvalidDataException("Mutable path declared immutable");
            }
            object sizeValue = record["size"];
            if (!(sizeValue is int || sizeValue is long || sizeValue is decimal || sizeValue is double || sizeValue is float)) throw new InvalidDataException("Invalid file size");
            decimal number = Convert.ToDecimal(sizeValue);
            if (number < 0 || number > Int64.MaxValue || number != Decimal.Truncate(number)) throw new InvalidDataException("Invalid file size");
            long size = (long)number;
            string file = Path.GetFullPath(Path.Combine(root, relative.Replace('/', '\\')));
            if (!file.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Path escaped installation");
            NoLink(file, directories);
            using (FileStream stream = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (stream.Length != size || !String.Equals(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", ""), expected, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("File verification failed");
            }
            count++; bytes = checked(bytes + size);
        }
        return new long[] { count, bytes };
    }
}
'@
  }
  return [MupuImmutableVerifier]::Verify($ManifestText, $Base, $Components)
}
function Write-Json([string]$Path, $Value) {
  Assert-NoLink $Path
  $temporary = $Path + '.tmp'
  Assert-NoLink $temporary
  [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
  if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [System.Management.Automation.Language.NullString]::Value) }
  else { [IO.File]::Move($temporary, $Path) }
}
function Remove-Safe([string]$Path) {
  if (-not $Path.StartsWith($script:root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Delete escaped installation' }
  Assert-NoLink $Path
  if (Test-Path -LiteralPath $Path) {
    $null = @(Tree-Items $Path)
    Remove-Item -LiteralPath $Path -Recurse -Force
  }
}
function Move-Safe([string]$From, [string]$To) {
  Assert-NoLink $From; Assert-NoLink $To
  $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($To))
  if ([IO.Directory]::Exists($From)) { [IO.Directory]::Move($From, $To) }
  else { [IO.File]::Move($From, $To) }
}
function Assert-Idle {
  $deadline = $script:clock.ElapsedMilliseconds + 10000
  $waiting = $false
  do {
    $running = $false
    foreach ($process in @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)) {
      $exe = [string]$process.ExecutablePath
      if ($exe -and $exe.StartsWith($script:root + '\', [StringComparison]::OrdinalIgnoreCase)) { $running = $true; break }
    }
    if (-not $running) { return }
    if (-not $waiting) { Record-Phase 'waiting-for-exit'; $waiting = $true }
    # The installer starts before Electron finishes quitting. An exiting worker
    # is not an incompatible installation and must not trigger a full reinstall.
    if ($script:clock.ElapsedMilliseconds -ge $deadline) { $script:result = 20; throw 'Installed application still running' }
    Start-Sleep -Milliseconds 200
  } while ($true)
}
function Assert-FileRecord($Record, [string]$Base) {
  if ($null -eq $Record -or $Record.path -isnot [string] -or $Record.path.Contains('\') -or $Record.sha256 -isnot [string] -or $Record.sha256 -notmatch '^[a-fA-F0-9]{64}$' -or $Record.size -isnot [ValueType] -or $Record.size -lt 0 -or [double]$Record.size -ne [long]$Record.size) { throw 'Invalid file record' }
  $file = Child-Path $Base $Record.path
  $item = Get-Item -LiteralPath $file -Force
  if ($item.PSIsContainer -or $item.Length -ne $Record.size -or (File-Hash $file) -ine $Record.sha256) { throw 'File verification failed' }
}
function Is-Component([string]$Relative) {
  foreach ($component in $script:allowed) { if ($Relative -ceq $component -or ($component -ceq 'resources/web' -and $Relative.StartsWith('resources/web/', [StringComparison]::Ordinal))) { return $true } }
  return $false
}
function Resolve-Components($Values) {
  $valuesArray = @($Values)
  if ($valuesArray.Count -ne $script:baseComponents.Count -and $valuesArray.Count -ne ($script:baseComponents.Count + 1)) { throw 'Unexpected components' }
  for ($i = 0; $i -lt $script:baseComponents.Count; $i++) { if ($valuesArray[$i] -cne $script:baseComponents[$i]) { throw 'Unexpected components' } }
  if ($valuesArray.Count -gt $script:baseComponents.Count -and $valuesArray[-1] -cne $script:companyBootstrap) { throw 'Unexpected optional component' }
  return $valuesArray
}
function Assert-CredentialPath([string]$Relative, [bool]$AllowBootstrap = $false) {
  if ($AllowBootstrap -and $Relative -ceq $script:companyBootstrap) { return }
  foreach ($part in ($Relative -split '[\\/]')) {
    if ($part -match '^(auth\.json|company-profile\.bin|mupu-company-profile\.json|yue2-lan-auth\.json|codex_auth\.age|\.env(\..*)?)$') { throw 'Unexpected credential file' }
  }
}
function Validate-Executable($Value) {
  if ($Value.path -cne $script:executableName -or $Value.size -isnot [ValueType] -or $Value.size -le 0 -or $Value.size -gt 1073741824 -or [double]$Value.size -ne [long]$Value.size -or $Value.sha256 -notmatch '^[a-fA-F0-9]{64}$' -or $Value.baseSha256 -notmatch '^[a-fA-F0-9]{64}$' -or @($Value.patches).Count -gt 4096) { throw 'Invalid executable update' }
  $bases = @($Value.baseSha256)
  if ($null -ne $Value.PSObject.Properties['baseSha256s']) {
    $bases = @($Value.baseSha256s)
    if ($bases.Count -lt 1 -or $bases.Count -gt 64) { throw 'Invalid executable bases' }
    $seenBases = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($baseHash in $bases) {
      if ($baseHash -isnot [string] -or $baseHash -notmatch '^[a-fA-F0-9]{64}$' -or -not $seenBases.Add($baseHash)) { throw 'Invalid executable bases' }
    }
    if (-not $seenBases.Contains($Value.baseSha256)) { throw 'Primary executable base missing' }
  }
  $end = [long]0; $bytes = [long]0
  foreach ($patch in @($Value.patches)) {
    if ($patch.offset -isnot [ValueType] -or [double]$patch.offset -ne [long]$patch.offset -or $patch.offset -lt $end -or $patch.data -isnot [string] -or $patch.data.Length -gt 1398104 -or $patch.data -notmatch '^[A-Za-z0-9+/]+={0,2}$') { throw 'Invalid executable patch' }
    $decoded = [Convert]::FromBase64String($patch.data)
    if ($decoded.Length -eq 0 -or [Convert]::ToBase64String($decoded) -cne $patch.data) { throw 'Invalid executable patch encoding' }
    $end = [long]$patch.offset + $decoded.Length
    $bytes += $decoded.Length
    if ($end -gt $Value.size -or $bytes -gt 1048576) { throw 'Executable patch outside bounds' }
  }
  $installed = Child-Path $script:root $Value.path
  if ((Get-Item -LiteralPath $installed -Force).Length -ne $Value.size) { throw 'Executable size changed' }
  $hash = File-Hash $installed
  if ($hash -notin $bases -and $hash -ine $Value.sha256) { throw 'Executable base changed' }
}
function Validate-Journal($Value) {
  if ($Value.formatVersion -ne 1 -or $Value.id -notmatch '^[a-f0-9]{32}$' -or $Value.state -notin @('prepared', 'committed')) { throw 'Invalid recovery journal' }
  $expected = @(Resolve-Components @($Value.components | ForEach-Object { $_.path }))
  for ($i = 0; $i -lt $expected.Count; $i++) {
    if ($Value.components[$i].original -notmatch '^(absent|[a-f0-9]{64})$') { throw 'Invalid recovery component' }
  }
}
function Restore-Journal($Value) {
  Validate-Journal $Value
  $backup = Child-Path $script:root ('.mupu-update-backup-' + $Value.id)
  # Work backwards. A missing backup is accepted only when the old content matches.
  for ($i = $Value.components.Count - 1; $i -ge 0; $i--) {
    $entry = $Value.components[$i]
    $destination = Child-Path $script:root $entry.path
    $saved = Child-Path $backup $entry.path
    if (Test-Path -LiteralPath $saved) {
      if ((Fingerprint $saved) -cne $entry.original) { throw 'Recovery backup changed' }
      Remove-Safe $destination
      Move-Safe $saved $destination
    } elseif ((Fingerprint $destination) -cne $entry.original) {
      if ($entry.original -eq 'absent') { Remove-Safe $destination }
      else { throw 'Recovery backup unavailable' }
    }
  }
  foreach ($entry in $Value.components) { if ((Fingerprint (Child-Path $script:root $entry.path)) -cne $entry.original) { throw 'Recovery verification failed' } }
}
function Clean-Journal($Value) {
  Remove-Safe (Child-Path $script:root ('.mupu-update-stage-' + $Value.id))
  Remove-Safe (Child-Path $script:root ('.mupu-update-backup-' + $Value.id))
  Remove-Safe (Child-Path $script:root '.mupu-update-journal.json')
}

try {
  $root = Local-Root $InstallDir
  $journalPath = Child-Path $root '.mupu-update-journal.json'
  if (Test-Path -LiteralPath $journalPath) { $result = 20 }
  $package = Local-Root $PackageDir
  if ($package -eq $root -or $package.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Package must be outside installation' }
  $lock = [IO.File]::Open((Child-Path $root '.mupu-update.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  Assert-Idle
  if (Test-Path -LiteralPath $journalPath) {
    Record-Phase 'recovering'
    $result = 20
    $oldJournal = Read-SmallJson $journalPath 65536
    Validate-Journal $oldJournal
    if ($oldJournal.state -eq 'prepared') { Restore-Journal $oldJournal }
    Clean-Journal $oldJournal
    $result = 10
  }
  if (-not [IO.File]::Exists((Child-Path $root 'resources/app.asar'))) { throw 'Not an existing installation' }
  Record-Phase 'verifying'
  $pathCheckCache = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $manifestText = Read-SmallText (Child-Path $package 'manifest.json')
  $manifest = $manifestText | ConvertFrom-Json
  if ($manifest.formatVersion -ne 1 -or $manifest.version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' -or @($manifest.immutable).Count -eq 0 -or @($manifest.payloadFiles).Count -eq 0) { throw 'Invalid update manifest' }
  $version = $manifest.version
  $allowed = @(Resolve-Components $manifest.components)
  $hasBootstrap = $allowed -ccontains $companyBootstrap
  $immutableStats = @(Verify-ImmutableFiles $manifestText $root $allowed)
  $immutableCount = $immutableStats[0]; $immutableBytes = $immutableStats[1]
  $payload = Child-Path $package 'payload'
  $payloadSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $manifest.payloadFiles) {
    Assert-CredentialPath $entry.path $hasBootstrap
    if ($entry.path -ceq $executableName -or -not (Is-Component $entry.path) -or -not $payloadSet.Add($entry.path)) { throw 'Invalid payload paths' }
    if ($entry.path -ceq $companyBootstrap -and ($entry.size -lt 1 -or $entry.size -gt 16384)) { throw 'Invalid company bootstrap file' }
    Assert-FileRecord $entry $payload
    $payloadBytes += [long]$entry.size
  }
  foreach ($item in @(Tree-Items $payload)) {
    if (-not $item.PSIsContainer) {
      $relative = $item.FullName.Substring($payload.Length + 1).Replace('\', '/')
      if (-not $payloadSet.Contains($relative)) { throw 'Unlisted payload file' }
    }
  }
  foreach ($component in $resourceComponents) {
    $source = Child-Path $payload $component
    if (($component -eq 'resources/web' -and -not [IO.Directory]::Exists($source)) -or ($component -ne 'resources/web' -and -not [IO.File]::Exists($source))) { throw 'Payload component missing' }
  }
  if ($hasBootstrap -and -not $payloadSet.Contains($companyBootstrap)) { throw 'Company bootstrap missing' }
  Validate-Executable $manifest.executable
  $pathCheckCache = $null
  Assert-Idle
  Record-Phase 'staging'
  $id = [Guid]::NewGuid().ToString('N')
  $stage = Child-Path $root ('.mupu-update-stage-' + $id)
  $backup = Child-Path $root ('.mupu-update-backup-' + $id)
  $null = [IO.Directory]::CreateDirectory($stage)
  foreach ($entry in $manifest.payloadFiles) {
    $to = Child-Path $stage $entry.path
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
    [IO.File]::Copy((Child-Path $payload $entry.path), $to, $false)
    Assert-FileRecord $entry $stage
  }
  $stagedExe = Child-Path $stage $executableName
  [IO.File]::Copy((Child-Path $root $executableName), $stagedExe, $false)
  $stream = [IO.File]::Open($stagedExe, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try {
    foreach ($patch in @($manifest.executable.patches)) {
      $bytes = [Convert]::FromBase64String($patch.data)
      $null = $stream.Seek([long]$patch.offset, [IO.SeekOrigin]::Begin)
      $stream.Write($bytes, 0, $bytes.Length)
    }
    $stream.Flush($true)
  } finally { $stream.Dispose() }
  Assert-FileRecord $manifest.executable $stage
  $originals = @($allowed | ForEach-Object { @{ path = $_; original = (Fingerprint (Child-Path $root $_)) } })
  $journal = @{ formatVersion = 1; id = $id; version = $version; state = 'prepared'; components = $originals }
  Write-Json $journalPath $journal
  Record-Phase 'replacing'
  foreach ($component in $allowed) {
    $destination = Child-Path $root $component
    if (Test-Path -LiteralPath $destination) { Move-Safe $destination (Child-Path $backup $component) }
    Move-Safe (Child-Path $stage $component) $destination
  }
  foreach ($entry in $manifest.payloadFiles) { Assert-FileRecord $entry $root }
  Assert-FileRecord $manifest.executable $root
  $committed = @{} + $journal
  $committed.state = 'committed'
  Write-Json $journalPath $committed
  $journal = $committed
  Record-Phase 'complete'
  $result = 0
  Clean-Journal $journal
  $journal = $null
} catch {
  $pathCheckCache = $null
  $failureLine = $_.InvocationInfo.ScriptLineNumber
  $failureType = $_.Exception.GetType().Name
  if ($journal -and $journal.state -eq 'prepared') {
    Record-Phase 'rolling-back'
    try { Restore-Journal $journal; Clean-Journal $journal; $journal = $null; $result = 10; Record-Phase 'rolled-back' }
    catch { $result = 20; Record-Phase 'recovery-required' }
  } elseif ($result -eq 0) {
    # Installed bytes are verified and committed; a later run can clean leftovers.
    Record-Phase 'complete-cleanup-pending'
  } elseif ($result -eq 20) { Record-Phase 'recovery-required' }
  else { $result = 10; Record-Phase 'full-install-required' }
  if (-not $journal -and (Get-Variable -Name stage -ErrorAction SilentlyContinue)) { try { Remove-Safe $stage } catch { } }
} finally {
  if ($root -and $lock) {
    try { Write-Json (Child-Path $root '.mupu-update-result.json') @{ formatVersion = 1; version = $version; result = $result; phase = $phase; failureLine = $failureLine; failureType = $failureType; elapsedMs = $clock.ElapsedMilliseconds; immutableFiles = $immutableCount; immutableBytes = $immutableBytes; payloadBytes = $payloadBytes; phases = @($phases.ToArray()) } } catch { }
    $lock.Dispose()
    try { Remove-Safe (Child-Path $root '.mupu-update.lock') } catch { }
  }
}
Write-Output ('MUPU_FAST_UPDATE_RESULT=' + $result)
exit $result
