@echo off
setlocal
chcp 936 >nul
title 快捷拨号 - 环境检查
cd /d "%~dp0.."

echo ==========================================
echo   快捷拨号  环境检查
echo ==========================================
echo.

echo [1] Node.js
where node >nul 2>nul
if errorlevel 1 (
    echo     X 未安装 Node.js  -- 请装 LTS：https://nodejs.org
) else (
    for /f "delims=" %%v in ('node -v') do echo     OK %%v
    echo     路径：
    where node
)
echo.

echo [2] npm 与镜像源
where npm >nul 2>nul
if errorlevel 1 (
    echo     X 未找到 npm
) else (
    for /f "delims=" %%v in ('npm -v') do echo     版本 %%v
    for /f "delims=" %%v in ('npm config get registry') do echo     源   %%v
)
echo.

echo [3] Electron 运行时
if exist "client\node_modules\electron\dist\electron.exe" (
    echo     OK electron.exe 已就位
    for %%f in ("client\node_modules\electron\dist\electron.exe") do echo     大小 %%~zf 字节
) else (
    echo     X 缺少 client\node_modules\electron\dist\electron.exe
    echo       这是"electron 不是内部或外部命令"的直接原因
    echo       双击 2-启动客户端.bat 会自动补装
)
if defined ELECTRON_RUN_AS_NODE (
    echo     ! 警告：环境变量 ELECTRON_RUN_AS_NODE 已设置，会导致客户端无法打开
)
echo.

echo [4] 模拟手机端（端口 8723）
netstat -ano | findstr ":8723 " | findstr "LISTENING" >nul
if errorlevel 1 (
    echo     - 端口 8723 未监听，模拟手机还没启动
) else (
    echo     OK 8723 已在监听
)
echo.

echo [5] 局域网地址（真机联调时填这个）
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do echo     %%a
echo.

echo [6] 安卓安装包
if exist "quickdial.apk" (
    for %%f in ("quickdial.apk") do echo     OK quickdial.apk  %%~zf 字节
) else (
    echo     X 缺少 quickdial.apk
)
echo.

echo 检查结束。按任意键关闭。
pause >nul
