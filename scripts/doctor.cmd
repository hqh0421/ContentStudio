@echo off
rem ================================================================
rem ContentStudio environment self-check (read-only).
rem Checks code, Docker image and container, the running platform,
rem the host bridges, media tools, credentials and startup items,
rem and prints a fix command for every problem it finds.
rem Wrapper around app\scripts\doctor.mjs. Options are passed through:
rem   scripts\doctor.cmd --json
rem Keep this file ASCII-only: cmd.exe pre-reads .cmd in the ANSI code
rem page, so non-ASCII text gets garbled. The script itself prints
rem Chinese, so the console is switched to UTF-8 for the run and
rem switched back afterwards.
rem ================================================================
cd /d "%~dp0..\app"
set "OLDCP="
for /f "tokens=2 delims=:" %%a in ('chcp') do set "OLDCP=%%a"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul
node scripts/doctor.mjs %*
set "RC=%errorlevel%"
if defined OLDCP chcp %OLDCP% >nul
echo.
rem Double-clicked (no arguments): keep the window open so the report can be read
if "%~1"=="" pause
exit /b %RC%
