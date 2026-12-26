@echo off
setlocal
cd /d "%~dp0"
set "SFH_CLIENT_VERSION="
set "SFH_SERVER_VERSION="
if "%~1"=="" (
  set /p "SFH_CLIENT_VERSION=Client version [Enter: current, -: skip]: "
  set /p "SFH_SERVER_VERSION=Server version [Enter: current, -: skip]: "
)
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "scripts\generate-app-icon.ps1"
if errorlevel 1 goto :failed
node scripts\build-release.cjs %*
set "RESULT=%ERRORLEVEL%"
goto :finish
:failed
set "RESULT=%ERRORLEVEL%"
:finish
if "%~1"=="" pause
exit /b %RESULT%

#  .\build.bat {client version} {server version}
