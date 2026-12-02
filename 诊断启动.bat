@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "EXE=%~dp0node_modules\electron\dist\electron.exe"
set "VERSIONFILE=%~dp0node_modules\electron\dist\version"
if defined ELECTRON_OVERRIDE_DIST_PATH (
  set "EXE=%ELECTRON_OVERRIDE_DIST_PATH%\electron.exe"
  set "VERSIONFILE=%ELECTRON_OVERRIDE_DIST_PATH%\version"
)
set "SANDBOX_ARG="
if "%PE_UNSAFE_NO_SANDBOX%"=="1" set "SANDBOX_ARG=--no-sandbox"
echo ============================================
echo  Diagnostic launcher v2 - keep this window open
echo ============================================
echo Work dir : %cd%
echo Electron : %EXE%
if exist "%EXE%" (
  echo Exists   : YES
) else (
  echo Exists   : NO  --^> binary missing, tell me
  pause
  exit /b 1
)
echo Version  : & type "%VERSIONFILE%" 2>nul
echo ELECTRON_RUN_AS_NODE cleared: [%ELECTRON_RUN_AS_NODE%]
echo.
echo Trying configs in order; a successful one opens the editor window.
echo (If a config crashes, it auto-tries the next. Please report the codes.)
echo.

echo [1/4] %SANDBOX_ARG% .
"%EXE%" %SANDBOX_ARG% .
set RC1=%ERRORLEVEL%
echo       exit code: %RC1%
if "%RC1%"=="0" goto :ok

echo [2/4] %SANDBOX_ARG% --disable-gpu .
"%EXE%" %SANDBOX_ARG% --disable-gpu .
set RC2=%ERRORLEVEL%
echo       exit code: %RC2%
if "%RC2%"=="0" goto :ok

echo [3/4] %SANDBOX_ARG% --disable-gpu --disable-software-rasterizer .
"%EXE%" %SANDBOX_ARG% --disable-gpu --disable-software-rasterizer .
set RC3=%ERRORLEVEL%
echo       exit code: %RC3%
if "%RC3%"=="0" goto :ok

echo [4/4] %SANDBOX_ARG% --disable-gpu --in-process-gpu .
"%EXE%" %SANDBOX_ARG% --disable-gpu --in-process-gpu .
set RC4=%ERRORLEVEL%
echo       exit code: %RC4%
if "%RC4%"=="0" goto :ok

echo.
echo All configs exited non-zero. Codes: %RC1% / %RC2% / %RC3% / %RC4%
echo (0xC0000005 = -1073741819; 0x80000003 = -2147483645)
echo Please send this whole window to me.
pause
exit /b 1

:ok
echo.
echo A config launched successfully (exit 0). Editor should be open.
pause
exit /b 0
