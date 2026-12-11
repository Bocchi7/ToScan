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

call scripts\windows-node.cmd && goto :checkPort
echo 正在安装 Node.js LTS…
where winget.exe >nul 2>&1
if errorlevel 1 goto :nodeError
winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements || goto :nodeError
call scripts\windows-node.cmd || goto :nodeError

:checkPort
rem npm ci replaces node_modules. Check the workbench before touching its dependencies.
node.exe -e "const socket = require('node:net').connect(5173, '127.0.0.1'); socket.setTimeout(2000); socket.once('connect', () => process.exit(1)); socket.once('timeout', () => process.exit(1)); socket.once('error', error => process.exit(error.code === 'ECONNREFUSED' ? 0 : 1));" || goto :portError

echo [1/4] 安装项目依赖…
call npm.cmd ci --include=dev || goto :installError
echo [2/4] 准备协议读取所需的 Chromium…
node.exe "node_modules\playwright\cli.js" install chromium || goto :installError
echo [3/4] 构建网页工作台…
call npm.cmd run build || goto :installError
echo [4/4] 构建 Chrome 扩展…
set "VITE_TOSCAN_WEB_URL=http://127.0.0.1:5173"
call npm.cmd run build:extension || goto :installError

echo 安装完成。以后可双击 Start-ToScan.cmd 打开工作台。
echo Chrome 扩展位于 dist\extension，可在 Chrome 扩展管理页加载。
popd
call "%~dp0Start-ToScan.cmd"
exit /b %errorlevel%

:nodeError
echo 无法准备 Node.js。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本，再双击本文件。
goto :failed

:portError
echo 工作台端口 5173 正在使用。请关闭 ToScan 启动窗口后再安装，日常使用可双击 Start-ToScan.cmd。
goto :failed

:installError
echo 安装中断。请查看上方错误，处理后可再次双击本文件。
:failed
popd
pause
exit /b 1
