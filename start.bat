@echo off
cd /d "%~dp0"

echo Starting Desktop Dock...

if not exist "node_modules\electron\dist\electron.exe" (
    echo Electron not found. Installing...
    call npm install --save-dev electron@28
    if errorlevel 1 (
        echo INSTALL FAILED
        pause
        exit /b 1
    )
)

echo Launching Electron...
node launcher.js
if errorlevel 1 (
    echo LAUNCH FAILED. See startup.log for details.
    pause
    exit /b 1
)

echo Desktop Dock started!
echo You can close this window safely.
timeout /t 3 /nobreak > nul
exit
