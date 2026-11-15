@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo ContentStudio - host opencli bridge
echo Keep this window open while using "Refresh from backend" in the workbench.
echo.
node scripts/mp-bridge.mjs
echo.
echo Bridge stopped. Press any key to close.
pause >nul
