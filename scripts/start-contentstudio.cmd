@echo off
setlocal EnableDelayedExpansion
rem ================================================================
rem ContentStudio one-click launcher (idempotent, safe to re-run)
rem   1) Docker Desktop / daemon (start and wait if not running)
rem   2) Image for the version in the VERSION file (build every time: Docker's
rem      layer cache makes it a few seconds when nothing changed, and it can
rem      never run an image that is older than the code on disk)
rem   3) Container (compose up -d), then wait for /api/health
rem   4) Host bridges: the mp bridge, plus the media bridge on machines
rem      that have the media tools installed
rem The bridges depend on host opencli / Chrome extension login /
rem network-drive paths, so they cannot be containerized; they run
rem alongside the container. If login expires, scan the QR on the page.
rem Kept ASCII-only on purpose: cmd.exe pre-reads .cmd in the ANSI code
rem page, so non-ASCII text gets garbled even with chcp 65001.
rem When it is up, run scripts\doctor.cmd for a full health report.
rem ================================================================

cd /d "%~dp0.."
set "COMPOSE=docker\docker-compose.yml"
set "BRIDGE_HEALTH=http://127.0.0.1:19826/health"
if not defined MP_BRIDGE_ALLOWED_HOST set "MP_BRIDGE_ALLOWED_HOST=host.docker.internal"
set "MEDIA_HEALTH=http://127.0.0.1:19827/health"
set "MEDIA_TOKEN=local-media-bridge-token"
set "MEDIA_TOOLS=%MEDIA_TOOLS_DIR%"
if not defined MEDIA_TOOLS set "MEDIA_TOOLS=D:\AI\cs-tools"
set "APP_HEALTH=http://127.0.0.1:8787/api/health"
set "APPVER="
if exist VERSION set /p APPVER=<VERSION
if not defined APPVER set "APPVER=unknown"

echo.
echo ===== ContentStudio launcher =====
echo   code version: %APPVER%

rem ---------- 1) Docker daemon ----------
docker info >nul 2>&1
if %errorlevel%==0 (
  echo [1/4] Docker daemon already running
  goto :docker_ok
)
echo [1/4] Docker daemon not running, starting Docker Desktop ...
set "DD=C:\Users\27694\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe"
if not exist "%DD%" set "DD=C:\Program Files\Docker\Docker\Docker Desktop.exe"
if not exist "%DD%" (
  echo       [ERROR] Docker Desktop.exe not found. Start it manually and re-run.
  goto :fail
)
start "" "%DD%"
set /a N=0
:wait_docker
timeout /t 3 /nobreak >nul
docker info >nul 2>&1
if %errorlevel%==0 (
  echo       daemon ready
  goto :docker_ok
)
set /a N+=1
if !N! GEQ 40 (
  echo       [ERROR] Timed out waiting for Docker daemon ^(120s^). Check Docker Desktop.
  goto :fail
)
echo       waiting for daemon ... !N!/40
goto :wait_docker

:docker_ok

rem ---------- 2) Image ----------
rem Always build. The build context excludes app/data and node_modules
rem (see docker\Dockerfile.dockerignore), so an unchanged build is quick.
echo [2/4] Building image contentstudio:%APPVER% - cached when nothing changed ...
docker compose -f "%COMPOSE%" build
if errorlevel 1 (
  echo       [ERROR] Image build failed. See the messages above.
  goto :fail
)

rem ---------- 3) Container ----------
echo [3/4] Starting container ...
docker compose -f "%COMPOSE%" up -d
if errorlevel 1 (
  echo       [ERROR] Container start failed. Logs: docker compose -f "%COMPOSE%" logs -f contentstudio
  goto :fail
)
set /a N=0
:wait_app
curl -s -m 3 "%APP_HEALTH%" 2>nul | findstr /C:"ok" >nul
if %errorlevel%==0 (
  echo       container healthy: http://127.0.0.1:8787
  goto :app_ok
)
set /a N+=1
if !N! GEQ 20 (
  echo       [WARN] Container did not pass health check in 60s. Continuing; check logs.
  goto :app_ok
)
timeout /t 3 /nobreak >nul
goto :wait_app
:app_ok

rem ---------- 4) Host bridges ----------
echo [4/4] Host bridges ...
if not defined MP_BRIDGE_TOKEN (
  echo       mp bridge disabled: configure a random token to enable.
  goto :mp_ok
)
if not defined MP_BRIDGE_BIND_HOST (
  echo       mp bridge disabled: configure an explicit Docker-reachable bind host.
  goto :mp_ok
)
powershell -NoProfile -Command "try { if ((Invoke-RestMethod -Uri $env:BRIDGE_HEALTH -Headers @{'X-Bridge-Token'=$env:MP_BRIDGE_TOKEN} -TimeoutSec 3).ok) { exit 0 } } catch {}; exit 1" >nul 2>&1
if %errorlevel%==0 (
  echo       mp bridge already running
  goto :mp_ok
)
echo       starting mp bridge in daemon mode ...
start "ContentStudio-MPBridge" /min cmd /c ""%~dp0start-mp-bridge.cmd""
set /a N=0
:wait_bridge
timeout /t 2 /nobreak >nul
powershell -NoProfile -Command "try { if ((Invoke-RestMethod -Uri $env:BRIDGE_HEALTH -Headers @{'X-Bridge-Token'=$env:MP_BRIDGE_TOKEN} -TimeoutSec 3).ok) { exit 0 } } catch {}; exit 1" >nul 2>&1
if %errorlevel%==0 (
  echo       mp bridge ready: %BRIDGE_HEALTH%
  goto :mp_ok
)
set /a N+=1
if !N! GEQ 20 (
  echo       [WARN] mp bridge not ready in 40s. Check: opencli doctor ; log at APPDATA\ContentStudio\mp-bridge.log
  goto :mp_ok
)
goto :wait_bridge
:mp_ok

rem The media bridge is only useful where the media tools live (yt-dlp, whisper, ffmpeg).
rem On a machine without them, starting it would only log warnings, so skip it there.
curl -s -m 3 -H "X-Bridge-Token: %MEDIA_TOKEN%" "%MEDIA_HEALTH%" 2>nul | findstr /C:"ok" >nul
if %errorlevel%==0 (
  echo       media bridge already running
  goto :media_ok
)
if not exist "%MEDIA_TOOLS%\yt-dlp" (
  echo       media bridge skipped: no media tools at %MEDIA_TOOLS%, this machine cannot tear down videos
  goto :media_ok
)
if not exist "%~dp0start-media-bridge.cmd" (
  echo       media bridge skipped: start-media-bridge.cmd not found next to this script
  goto :media_ok
)
echo       starting media bridge in daemon mode ...
start "ContentStudio-MediaBridge" /min cmd /c ""%~dp0start-media-bridge.cmd""
timeout /t 3 /nobreak >nul
curl -s -m 3 -H "X-Bridge-Token: %MEDIA_TOKEN%" "%MEDIA_HEALTH%" 2>nul | findstr /C:"ok" >nul
if %errorlevel%==0 (
  echo       media bridge ready: %MEDIA_HEALTH%
  goto :media_ok
)
echo       [WARN] media bridge not ready yet, check log at APPDATA\ContentStudio\media-bridge.log
:media_ok

echo.
echo ===== Done =====
echo   Workbench http://127.0.0.1:8787
echo   Version   %APPVER%
echo   Mp bridge %BRIDGE_HEALTH%
echo   Bridge log: %%APPDATA%%\ContentStudio\mp-bridge.log
echo   Stop container: docker compose -f "%COMPOSE%" down
echo   Health check:   scripts\doctor.cmd
echo.
start "" "http://127.0.0.1:8787"
exit /b 0

:fail
echo.
echo ===== Launch failed, see messages above =====
exit /b 1
