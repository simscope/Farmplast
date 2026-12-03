@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Set-ClimatePin.ps1"
set "pinSetupExit=%ERRORLEVEL%"
echo.
echo Press any key to close this window.
pause >nul
exit /b %pinSetupExit%
