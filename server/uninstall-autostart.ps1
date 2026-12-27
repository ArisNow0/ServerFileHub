$ErrorActionPreference = 'Stop'
$taskName = 'ServerFileHub Server'
$pidPath = Join-Path $env:LOCALAPPDATA 'ServerFileHub\supervisor.pid'
$supervisorProcessId = $null
if (Test-Path -LiteralPath $pidPath -PathType Leaf) {
  $text = (Get-Content -LiteralPath $pidPath -Raw).Trim()
  if ($text -match '^\d+$') {
    $supervisorProcessId = [int]$text
  }
}

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
}

if ($supervisorProcessId) {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $supervisorProcessId" -ErrorAction SilentlyContinue
  if ($process -and $process.CommandLine -match 'supervisor\.js') {
    & taskkill.exe /PID $supervisorProcessId /T /F | Out-Null
  }
}
Write-Host "Removed '$taskName'."
