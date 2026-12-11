@echo off
node.exe -e "process.exit(+process.versions.node.split('.')[0] < 24 ? 1 : 0)" >nul 2>&1
if not errorlevel 1 goto :checkNpm

rem The current command window may still have the PATH from before installation.
set "PATH=%ProgramFiles%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%PATH%"
node.exe -e "process.exit(+process.versions.node.split('.')[0] < 24 ? 1 : 0)" >nul 2>&1
if errorlevel 1 exit /b 1

:checkNpm
where npm.cmd >nul 2>&1
exit /b %errorlevel%
