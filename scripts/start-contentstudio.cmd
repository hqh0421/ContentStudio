@echo off
setlocal EnableDelayedExpansion
rem ================================================================
rem ContentStudio one-click launcher (idempotent, safe to re-run)
rem   1) Docker Desktop / daemon (start and wait if not running)
rem   2) Docker container (compose up -d)
rem   3) Host opencli bridge (daemon mode, start only if not running)
rem NOTE: The bridge depends on host opencli / Chrome extension login /
rem       network-drive paths, so it cannot be containerized; it runs
rem       alongside the container. If login expires, scan the QR on page.
rem Kept ASCII-only on purpose: cmd.exe pre-reads .cmd in the ANSI code
rem page, so non-ASCII text gets garbled even with chcp 65001.
rem ================================================================

cd /d "%~dp0.."
set "COMPOSE=docker\docker-compose.yml"
set "BRIDGE_HEALTH=http://127.0.0.1:19826/health"
set "BRIDGE_TOKEN=contentstudio-bridge-local"
set "APP_HEALTH=http://127.0.0.1:8787/api/health"

echo.
echo ===== ContentStudio launcher =====

rem ---------- 1) Docker daemon ----------
docker info >nul 2>&1
if %errorlevel%==0 (
  echo [1/3] Docker daemon already running
  goto :docker_ok
)
echo [1/3] Docker daemon not running, starting Docker Desktop ...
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

rem ---------- 2) Container ----------
echo [2/3] Starting container ...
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

rem ---------- 3) Host bridge ----------
curl -s -m 3 -H "X-Bridge-Token: %BRIDGE_TOKEN%" "%BRIDGE_HEALTH%" 2>nul | findstr /C:"ok" >nul
if %errorlevel%==0 (
  echo [3/3] Host bridge already running, skipped
  goto :bridge_ok
)
echo [3/3] Starting host bridge ^(daemon mode^) ...
start "ContentStudio-MPBridge" /min cmd /c ""%~dp0start-mp-bridge.cmd""
set /a N=0
:wait_bridge
timeout /t 2 /nobreak >nul
curl -s -m 3 -H "X-Bridge-Token: %BRIDGE_TOKEN%" "%BRIDGE_HEALTH%" 2>nul | findstr /C:"ok" >nul
if %errorlevel%==0 (
  echo       bridge ready: %BRIDGE_HEALTH%
  goto :bridge_ok
)
set /a N+=1
if !N! GEQ 20 (
  echo       [WARN] Bridge not ready in 40s. Check: opencli doctor ; log at APPDATA\ContentStudio\mp-bridge.log
  goto :bridge_ok
)
goto :wait_bridge
:bridge_ok

echo.
echo ===== Done =====
echo   Workbench http://127.0.0.1:8787
echo   Bridge    %BRIDGE_HEALTH%
echo   Bridge log: %%APPDATA%%\ContentStudio\mp-bridge.log
echo   Stop container: docker compose -f "%COMPOSE%" down
echo.
start "" "http://127.0.0.1:8787"
exit /b 0

:fail
echo.
echo ===== Launch failed, see messages above =====
exit /b 1
