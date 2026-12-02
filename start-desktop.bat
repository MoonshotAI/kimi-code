@echo off
REM Kimi Code Desktop launcher — builds the native binary (bun) and runs the Electron desktop app.
REM Usage: double-click or run from cmd/powershell.

setlocal

cd /d "%~dp0"

REM The committed dist-web bundle mirrors upstream; validate it before building.
bun apps\kimi-code\scripts\check-web-assets.mjs
if errorlevel 1 (
    echo [ERROR] Web asset check failed. Sync apps\kimi-code\dist-web from code-app.
    pause
    exit /b 1
)

REM Build the native executable (one-time, skip if already built).
if not exist "apps\kimi-code\dist-native\bin\win32-x64\kimi.exe" (
    echo Building native binary (bun)...
    call bun run --cwd apps/kimi-code build:native:bun
    if errorlevel 1 (
        echo [ERROR] Native build failed.
        pause
        exit /b 1
    )
)

REM Launch the Electron app when its source is present.
REM The desktop app source lives in apps\desktop; the CLI launcher is
REM start-native.bat.
if not exist "apps\desktop\package.json" (
    echo [ERROR] apps\desktop is not present in this checkout.
    echo         Use start-native.bat for the native CLI, or restore the desktop source first.
    pause
    exit /b 1
)
echo Starting Kimi Code Desktop...
call bun run --cwd apps\desktop dev

endlocal
