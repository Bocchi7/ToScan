@echo off
setlocal
chcp 65001 >nul
title ToScan 安装
pushd "%~dp0"
if errorlevel 1 (
  echo 无法打开 ToScan 安装目录。请先将 ZIP 解压到本机，再运行安装脚本。
  pause
  exit /b 1
)

call scripts\windows-node.cmd && goto :install
echo 正在安装 Node.js LTS…
where winget.exe >nul 2>&1
if errorlevel 1 goto :nodeError
winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements || goto :nodeError
call scripts\windows-node.cmd || goto :nodeError

:install
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "scripts\windows-install.ps1" Install
if "%errorlevel%"=="2" goto :running
if not "%errorlevel%"=="0" goto :failed
popd
call "%~dp0Start-ToScan.cmd"
exit /b %errorlevel%

:running
start "" "http://127.0.0.1:5173/"
popd
exit /b 0

:nodeError
echo 无法准备 Node.js。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本，再双击本文件。
:failed
popd
pause
exit /b 1
