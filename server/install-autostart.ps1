$ErrorActionPreference = 'Stop'
$taskName = 'ServerFileHub Server'
$serverDirectory = $PSScriptRoot
$supervisor = Join-Path $serverDirectory 'src/supervisor.js'
$runner = Join-Path $serverDirectory 'run-autostart.ps1'
$envFile = Join-Path $serverDirectory '.env'

if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
  throw "Server .env not found: $envFile"
}
if (!(Test-Path -LiteralPath $supervisor -PathType Leaf)) {
  throw "Server supervisor not found: $supervisor"
}
if (!(Test-Path -LiteralPath $runner -PathType Leaf)) {
  throw "Server runner not found: $runner"
}
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
& $node $supervisor --check
if ($LASTEXITCODE -ne 0) {
  throw 'Server configuration or dependency check failed.'
}
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  & (Join-Path $serverDirectory 'uninstall-autostart.ps1')
}
& $node $supervisor --check-port
if ($LASTEXITCODE -ne 0) {
  throw 'Stop the server already using this address or change PORT in .env before installing autostart.'
}

$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $runner + '" -NodePath "' + $node + '"'
$action = New-ScheduledTaskAction -Execute $powerShell -Argument $arguments -WorkingDirectory $serverDirectory
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries

Register-ScheduledTask `
  -TaskName $taskName `
  -Description 'Starts and supervises the ServerFileHub server at user logon.' `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Installed and started '$taskName' for $currentUser."
Write-Host "Server log: $env:LOCALAPPDATA\ServerFileHub\server.log"
