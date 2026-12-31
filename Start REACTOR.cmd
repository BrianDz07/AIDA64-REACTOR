@echo off
setlocal
cd /d "%~dp0"
if not exist "%~dp0REACTOR-Background.exe" (
 echo Run Build.cmd first.
 pause
 exit /b 1
)
start "" "%~dp0REACTOR-Background.exe"
