@echo off
cd /d "%~dp0"

echo ================================================
echo   Desktop Dock Launcher
echo ================================================
echo.

:: [1] Check Node.js
echo [1] Checking Node.js...
where node > nul 2>&1
if errorlevel 1 (
    echo     ERROR: Node.js not found!
    echo     Download from: https://nodejs.org
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('node --version') do echo     Node %%v - OK
echo.

:: [2] Check Electron
echo [2] Checking Electron...
if not exist "node_modules\electron\dist\electron.exe" (
    echo     Installing Electron...
    call npm install --save-dev electron@28
    if errorlevel 1 (
        echo     ERROR: Install failed
        pause
        exit /b 1
    )
) else (
    echo     Electron - OK
)
echo.

:: [3] Launch
echo [3] Launching Desktop Dock...
node launcher.js
if errorlevel 1 (
    echo     ERROR: Launch failed. See startup.log for details.
    pause
    exit /b 1
)

echo.
echo ================================================
echo   Started! Check screen bottom for the dock bar
echo   System tray icon: blue square
echo   This window can be closed safely
echo ================================================
echo.
ping 127.0.0.1 -n 4 > nul
exit
