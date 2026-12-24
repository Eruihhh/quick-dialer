@echo off
title 模拟手机端 - 快捷拨号
cd /d "%~dp0.."

echo ==========================================
echo  模拟手机端
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js
    echo 请先安装：https://nodejs.org  选 LTS 版本
    echo 装完后关掉本窗口，重新双击本文件。
    echo.
    pause
    exit /b 1
)

echo Node.js 版本：
node -v
echo.
echo 正在启动，保持本窗口开启不要关闭...
echo.

node "mock\mock-phone.js" 8723

echo.
echo 服务已停止。
pause
