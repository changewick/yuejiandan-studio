@echo off
setlocal
cd /d "%~dp0"
title Qingyun TTS - Windows PC Backend

if not exist "%~dp0start.mjs" (
    echo [ERROR] Please EXTRACT the entire ZIP folder to Desktop before running!
    echo         Do NOT double-click directly inside WinRAR / 360Zip / 7-Zip preview.
    powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show([string][char[]]@(0x8BF7,0x5148,0x628A,0x6574,0x4E2A,0x538B,0x7F29,0x5305,0x3010,0x5B8C,0x6574,0x89E3,0x538B,0x3011,0x5230,0x684C,0x9762,0x6587,0x4EF6,0x5939,0xFF0C,0x518D,0x8FDB,0x5165,' ','p','c','-','b','a','c','k','e','n','d',' ',0x53CC,0x51FB,0x8FD0,0x884C,0xFF01,0x0A,0xFF08,0x4E0D,0x8981,0x76F4,0x63A5,0x5728,0x538B,0x7F29,0x8F6F,0x4EF6,0x9884,0x89C8,0x7A97,0x53E3,0x91CC,0x53CC,0x51FB,0xFF09), 'Qingyun TTS')" >nul 2>nul
    pause
    exit /b 1
)

set "NODE_BIN="

if exist "%~dp0node.exe" (
    set "NODE_BIN=%~dp0node.exe"
    goto :run_server
)

where node >nul 2>nul
if not errorlevel 1 (
    set "NODE_BIN=node"
    goto :run_server
)

if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
    goto :run_server
)

if exist "%LocalAppData%\Programs\nodejs\node.exe" (
    set "NODE_BIN=%LocalAppData%\Programs\nodejs\node.exe"
    goto :run_server
)

if defined NVM_SYMLINK (
    if exist "%NVM_SYMLINK%\node.exe" (
        set "NODE_BIN=%NVM_SYMLINK%\node.exe"
        goto :run_server
    )
)

echo ==============================================================
echo  First-time setup: Node.js not found on this PC.
echo  Auto-downloading portable Node.js LTS from China mirror...
echo  (Takes ~5-15 seconds, no installation needed)
echo ==============================================================
curl.exe -L -f --retry 2 -o "%~dp0node.exe.tmp" "https://npmmirror.com/mirrors/node/latest-v20.x/win-x64/node.exe"
if not exist "%~dp0node.exe.tmp" (
    curl.exe -L -f --retry 2 -o "%~dp0node.exe.tmp" "https://nodejs.org/dist/latest-v20.x/win-x64/node.exe"
)

if exist "%~dp0node.exe.tmp" (
    move /y "%~dp0node.exe.tmp" "%~dp0node.exe" >nul
    set "NODE_BIN=%~dp0node.exe"
    goto :run_server
)

echo [ERROR] Could not download portable Node.js automatically.
echo Please install Node.js LTS from https://nodejs.org and retry.
pause
exit /b 1

:run_server
chcp 65001 >nul
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }" >nul 2>nul
"%NODE_BIN%" "%~dp0start.mjs"
if errorlevel 1 (
    echo.
    echo [ERROR] Backend exited unexpectedly. Keep this window open to check logs.
    pause
)
pause
