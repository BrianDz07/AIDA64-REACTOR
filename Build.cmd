@echo off
setlocal
cd /d "%~dp0"
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /target:exe /platform:x64 /reference:System.Web.Extensions.dll /out:REACTOR.exe Bridge.cs
if errorlevel 1 exit /b 1
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /target:winexe /platform:x64 /define:BACKGROUND /main:ReactorBackground /reference:System.Web.Extensions.dll /out:REACTOR-Background.exe Bridge.cs Background.cs
if errorlevel 1 exit /b 1
"%~dp0REACTOR.exe" --self-test
