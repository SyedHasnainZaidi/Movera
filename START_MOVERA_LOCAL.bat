@echo off
title Movera local - start
REM Movera with portable Node and the bundled database. See tools\local\movera.ps1.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\local\movera.ps1" start %*
set "RESULT=%ERRORLEVEL%"
echo.
pause
exit /b %RESULT%
