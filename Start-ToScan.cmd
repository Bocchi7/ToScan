@echo off
setlocal
chcp 65001 >nul
title ToScan 工作台
pushd "%~dp0"
if errorlevel 1 goto :failed

call scripts\windows-node.cmd
if errorlevel 1 goto :needsInstall
if not exist "dist\web\index.html" goto :needsInstall
if not exist "node_modules\vite\package.json" goto :needsInstall
node.exe --env-file-if-exists=.env scripts\start-local.mjs
if errorlevel 1 goto :startError
popd
exit /b 0

:needsInstall
echo 请先双击 Install-ToScan.cmd 完成安装。
goto :restoreFolder

:startError
echo 工作台启动失败，请查看上方错误。
:restoreFolder
popd
:failed
pause
exit /b 1
