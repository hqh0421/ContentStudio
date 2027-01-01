@echo off
rem ================================================================
rem ContentStudio host opencli bridge - daemon mode (0.4.12)
rem Keeps the bridge alive; the bridge depends on host opencli CLI /
rem Chrome extension / network drive paths, so it cannot be containerized.
rem Auto-start: Startup folder ContentStudio-MPBridge.cmd (on login).
rem To stop: press Ctrl+C in this window.
rem NOTE: keep this file ASCII-only. cmd.exe mis-parses UTF-8 Chinese
rem comments after "chcp 65001" and may execute comment fragments as
rem commands (e.g. the "encli is not recognized" noise in the console).
rem ================================================================
powershell -NoProfile -Command "if ($env:MP_BRIDGE_TOKEN -notmatch '^[a-fA-F0-9]{64}$') { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Configure a random 32-byte hex MP_BRIDGE_TOKEN before starting this bridge.
  exit /b 1
)
cd /d "%~dp0..\app"
echo ContentStudio - host opencli bridge (daemon mode)
echo Log: %APPDATA%\ContentStudio\mp-bridge.log
:loop
if not exist "%APPDATA%\ContentStudio" mkdir "%APPDATA%\ContentStudio"
rem Guard: if the port is already listening, another bridge instance is
rem running (usually started by the Startup shortcut). Exit this daemon
rem instead of respawning a node that dies with EADDRINUSE every 5s.
set "BRIDGE_PORT=%MP_BRIDGE_PORT%"
if not defined BRIDGE_PORT set "BRIDGE_PORT=19826"
netstat -ano | findstr /i "LISTENING" | findstr ":%BRIDGE_PORT%" >nul 2>&1
if not errorlevel 1 (
  echo [%date% %time%] port %BRIDGE_PORT% already listening, another bridge instance is running, daemon exit >> "%APPDATA%\ContentStudio\mp-bridge.log"
  echo Bridge already running on port %BRIDGE_PORT%. This daemon will exit.
  timeout /t 3 /nobreak >nul
  exit /b 0
)
node scripts/mp-bridge.mjs >> "%APPDATA%\ContentStudio\mp-bridge.log" 2>&1
echo [%date% %time%] bridge exited, restarting in 5s >> "%APPDATA%\ContentStudio\mp-bridge.log"
echo Bridge exited, restarting in 5s (log: %APPDATA%\ContentStudio\mp-bridge.log). Press Ctrl+C to stop daemon.
timeout /t 5 /nobreak >nul
goto loop
