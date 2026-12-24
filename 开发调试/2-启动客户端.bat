@echo off
setlocal
chcp 936 >nul
title 快捷拨号 - Windows 客户端
cd /d "%~dp0.."

rem 国内镜像，避免 Electron 二进制从 GitHub 下载失败
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
set "npm_config_registry=https://registry.npmmirror.com"
rem 若从某些 IDE / 终端里启动，这个变量会让 electron 退化成纯 Node，必须清掉
set "ELECTRON_RUN_AS_NODE="

echo ==========================================
echo   快捷拨号  客户端
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js
    echo 请先安装：https://nodejs.org   选 LTS 版本
    echo 装完重启电脑，再双击本文件。
    echo.
    pause
    exit /b 1
)

if not exist "client\" (
    echo [错误] 找不到 client 目录，请确认压缩包完整解压。
    echo 不要把本文件从文件夹里单独拖出来运行。
    echo.
    pause
    exit /b 1
)

cd /d "%~dp0..\client"

rem 完整性校验：判断 electron.exe 是否真实存在，而不是只看 node_modules 目录
if not exist "node_modules\electron\dist\electron.exe" (
    echo 正在安装依赖（约 100MB，首次较慢）...
    echo 使用国内镜像，正常 1-3 分钟。
    echo.
    if not exist "package.json" (
        echo [错误] client 目录里缺少 package.json
        pause
        exit /b 1
    )
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo.
        echo [错误] 依赖安装失败。
        echo 请把上面的报错内容截图反馈。
        echo.
        pause
        exit /b 1
    )
    if not exist "node_modules\electron\dist\electron.exe" (
        echo.
        echo [错误] 依赖装完了，但 electron.exe 仍然缺失。
        echo 说明二进制下载被拦截，请手动下载：
        echo   https://npmmirror.com/mirrors/electron/31.3.1/electron-v31.3.1-win32-x64.zip
        echo 解压后把里面的文件全部放进：
        echo   client\node_modules\electron\dist\
        echo 确保 dist\electron.exe 直接可见。
        echo.
        pause
        exit /b 1
    )
    echo.
    echo 安装完成。
    echo.
)

echo 正在启动客户端...
echo.

if exist "node_modules\.bin\electron.cmd" (
    call "node_modules\.bin\electron.cmd" .
) else (
    call npx --no-install electron .
)

echo.
echo 客户端已退出（退出码 %errorlevel%）。
pause
