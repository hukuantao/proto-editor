@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "EXE=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%EXE%" (
  echo [ERROR] Electron binary missing. Run npm install in this folder first.
  pause
  exit /b 1
)
echo Starting high-fidelity prototype editor...
start "" "%EXE%" --no-sandbox .
