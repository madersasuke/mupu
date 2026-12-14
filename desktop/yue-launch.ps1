param(
    [Parameter(Mandatory = $true)][ValidatePattern('^\d{1,3}(\.\d{1,3}){3}$')][string]$CompanyHost,
    [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9 _.-]+(\\[A-Za-z0-9 _.-]+)*$')][string]$RemoteRoot,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')][string]$JobId
)
$ErrorActionPreference = 'Stop'
$octets = $CompanyHost.Split('.') | ForEach-Object { [int]$_ }
if (($octets | Where-Object { $_ -gt 255 }).Count -gt 0 -or -not (
    $octets[0] -eq 10 -or ($octets[0] -eq 172 -and $octets[1] -ge 16 -and $octets[1] -le 31) -or
    ($octets[0] -eq 192 -and $octets[1] -eq 168))) { throw 'Company host must be a private IPv4 address.' }
if (($RemoteRoot.Split('\') | Where-Object { $_ -eq '.' -or $_ -eq '..' }).Count -gt 0) { throw 'Invalid root.' }
$pythonPath = Join-Path $RemoteRoot 'venv\Scripts\python.exe'
$jobDirectory = Join-Path (Join-Path $RemoteRoot 'mupu-jobs') $JobId
$workerPath = Join-Path $jobDirectory 'yue-worker.py'
$inputPath = Join-Path $jobDirectory 'input.json'
$commandLine = '"' + $pythonPath + '" -X utf8 -u "' + $workerPath + '" --job "' + $inputPath + '"'
$session = $null
try {
    $sessionOption = New-CimSessionOption -Protocol Dcom
    $session = New-CimSession -ComputerName $CompanyHost -SessionOption $sessionOption
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $created = Invoke-CimMethod -CimSession $session -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $commandLine; CurrentDirectory = $RemoteRoot; ProcessStartupInformation = $startup
    }
    @{ ReturnValue = [int]$created.ReturnValue; ProcessId = [int]$created.ProcessId } | ConvertTo-Json -Compress
    if ($created.ReturnValue -ne 0) { exit 2 }
} finally {
    if ($null -ne $session) { Remove-CimSession -CimSession $session }
}
