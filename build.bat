@echo off
setlocal
cd /d "%~dp0"
set "SFH_CLIENT_VERSION="
set "SFH_SERVER_VERSION="
if "%~1"=="" (
  set /p "SFH_CLIENT_VERSION=Client version [Enter: current, -: skip]: "
  set /p "SFH_SERVER_VERSION=Server version [Enter: current, -: skip]: "
)
node scripts\build-release.cjs %*
set "RESULT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %RESULT%

#  .\build.bat {client version} {server version}