@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title 清韵听书 - Windows 双电脑一键语音后端

echo ========================================================
echo   清韵听书 · Windows 双电脑一键语音后端启动器
echo   免装 Python / 免装复杂模型 / 手机相机一扫即连
echo ========================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    if exist "%ProgramFiles%\nodejs\node.exe" (
        set "PATH=%ProgramFiles%\nodejs;%PATH%"
    )
)

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [提示] 检测到当前电脑尚未安装 Node.js 运行环境，正在调用系统 winget 自动安装...
    winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
    set "PATH=%ProgramFiles%\nodejs;%PATH%"
)

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未能自动找到 Node.js，请先从 https://nodejs.org 下载安装 LTS 版本后再双击本脚本。
    pause
    exit /b 1
)

if not exist "cloudflared.exe" (
    echo [1/3] 首次运行：正在自动下载官方免费 HTTPS 安全隧道组件 cloudflared.exe ...
    curl.exe -L -f --retry 2 -o "cloudflared.exe.tmp" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
    if exist "cloudflared.exe.tmp" (
        move /y "cloudflared.exe.tmp" "cloudflared.exe" >nul
        echo       下载完成！
    ) else (
        echo [提示] cloudflared.exe 下载较慢或网络受限，如果你装了 Tailscale 也可直接用 Tailscale Funnel 映射 8788 端口。
    )
)

if exist "tunnel.log" del /f /q "tunnel.log" >nul 2>nul

if exist "cloudflared.exe" (
    echo [2/3] 正在启动免费公网 HTTPS 安全隧道（家里 Wi-Fi 与出门 5G 均可连）...
    start /b "" "%~dp0cloudflared.exe" tunnel --url http://127.0.0.1:8788 --no-autoupdate --logfile "%~dp0tunnel.log"
)

echo [3/3] 正在启动本机语音合成服务并打开扫码配对页面...
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://127.0.0.1:8788"

node "%~dp0server.mjs"

echo.
echo 服务已停止。
pause
