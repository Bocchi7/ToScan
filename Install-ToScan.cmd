@echo off
setlocal
chcp 65001 >nul
title ToScan 安装
pushd "%~dp0"
if errorlevel 1 goto :folderError

call scripts\windows-node.cmd
if not errorlevel 1 goto :install
echo 正在安装 Node.js LTS…
where winget.exe >nul 2>&1
if errorlevel 1 goto :nodeError
winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto :nodeError
call scripts\windows-node.cmd
if errorlevel 1 goto :nodeError

:install
echo [1/4] 安装项目依赖…
call npm.cmd ci --include=dev
if errorlevel 1 goto :installError
echo [2/4] 准备协议读取所需的 Chromium…
call npm.cmd exec -- playwright install chromium
if errorlevel 1 goto :installError
echo [3/4] 构建网页工作台…
call npm.cmd run build
if errorlevel 1 goto :installError
echo [4/4] 构建 Chrome 扩展…
set "VITE_TOSCAN_WEB_URL=http://127.0.0.1:5173"
call npm.cmd run build:extension
if errorlevel 1 goto :installError

echo 安装完成。以后可双击 Start-ToScan.cmd 打开工作台。
echo Chrome 扩展位于 dist\extension，可在 Chrome 扩展管理页加载。
popd
call "%~dp0Start-ToScan.cmd"
exit /b %errorlevel%

:nodeError
echo 无法准备 Node.js。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本，再双击本文件。
goto :failed

:installError
echo 安装中断。请查看上方错误，处理后可再次双击本文件。
:failed
popd
:folderError
pause
exit /b 1
