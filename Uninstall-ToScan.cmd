@echo off
setlocal
chcp 65001 >nul
title ToScan 卸载
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-install.ps1" Uninstall
set "result=%errorlevel%"
pause
exit /b %result%
