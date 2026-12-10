@echo off
rem ================================================================
rem ContentStudio host media bridge - daemon mode (0.4.29)
rem Bilibili link to audio to whisper transcript for the platform.
rem Tools live in D:/AI/cs-tools (yt-dlp, whisper.cpp) and
rem D:/AI/ffmpeg/bin (ffmpeg/ffprobe); none of them are in the repo.
rem Auto-start: copy a shortcut of this file into the Startup folder
rem (shell:startup), same pattern as start-mp-bridge.cmd.
rem To stop: press Ctrl+C in this window.
rem NOTE: keep this file ASCII-only. cmd.exe pre-reads .cmd in the
rem ANSI code page and may execute garbled comment fragments.
rem ================================================================
cd /d "%~dp0..\app"
echo ContentStudio - host media bridge (daemon mode)
echo Log: %APPDATA%\ContentStudio\media-bridge.log
:loop
if not exist "%APPDATA%\ContentStudio" mkdir "%APPDATA%\ContentStudio"
set "BRIDGE_PORT=%MEDIA_BRIDGE_PORT%"
if not defined BRIDGE_PORT set "BRIDGE_PORT=19827"
netstat -ano | findstr /i "LISTENING" | findstr ":%BRIDGE_PORT%" >nul 2>&1
if not errorlevel 1 (
  echo [%date% %time%] port %BRIDGE_PORT% already listening, another media bridge instance is running, daemon exit >> "%APPDATA%\ContentStudio\media-bridge.log"
  echo Media bridge already running on port %BRIDGE_PORT%. This daemon will exit.
  timeout /t 3 /nobreak >nul
  exit /b 0
)
node scripts/media-bridge.mjs >> "%APPDATA%\ContentStudio\media-bridge.log" 2>&1
echo [%date% %time%] media bridge exited, restarting in 5s >> "%APPDATA%\ContentStudio\media-bridge.log"
echo Media bridge exited, restarting in 5s (log: %APPDATA%\ContentStudio\media-bridge.log). Press Ctrl+C to stop daemon.
timeout /t 5 /nobreak >nul
goto loop
