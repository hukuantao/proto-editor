@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
if not exist "%~dp0node_modules\electron\dist\version" (
  echo [ERROR] Electron runtime missing. Run npm install in this folder first.
  pause
  exit /b 1
)
echo Starting high-fidelity prototype editor...
node "%~dp0scripts\start-electron.js" --detached
if errorlevel 1 pause
