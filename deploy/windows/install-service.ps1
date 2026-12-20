param(
    [string]$BinaryPath = "C:\fire-overlay\core-server.exe",
    [string]$ConfigPath = "C:\fire-overlay\config.toml",
    [string]$ServiceName = "FireOverlayCore"
)

if (-not (Test-Path $BinaryPath)) {
    Write-Error "Binary not found at $BinaryPath"
    exit 1
}

$binArg = "`"$BinaryPath`" --config `"$ConfigPath`""
Write-Host "Registering Windows Service '$ServiceName'..."
New-Service -Name $ServiceName -BinaryPathName $binArg -DisplayName "N-6000 Fire Overlay Core Server" -StartupType Automatic
sc.exe failure $ServiceName reset= 86400 actions= restart/3000/restart/5000/restart/10000
Start-Service -Name $ServiceName
Get-Service -Name $ServiceName
