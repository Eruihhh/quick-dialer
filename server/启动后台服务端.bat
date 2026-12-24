@echo off
chcp 65001 >nul
title 快捷拨号 · 通话后台服务端
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 Node.js，请先安装 Node.js 22 或更高版本：https://nodejs.org
  pause
  exit /b 1
)
node --no-warnings server.js
pause
