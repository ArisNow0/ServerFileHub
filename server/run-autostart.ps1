param([string]$NodePath)

$ErrorActionPreference = 'Stop'
if (!$NodePath) {
  $NodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
}
$supervisor = Join-Path $PSScriptRoot 'src/supervisor.js'
if (!(Test-Path -LiteralPath $supervisor -PathType Leaf)) {
  throw "Server supervisor not found: $supervisor"
}
& $NodePath $supervisor
exit $LASTEXITCODE
