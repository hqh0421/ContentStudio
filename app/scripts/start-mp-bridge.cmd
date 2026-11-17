@echo off
chcp 65001 >nul
rem ================================================================
rem ContentStudio 宿主机桥 · 守护模式（0.4.12）
rem 桥依赖宿主机三件套（opencli CLI / Chrome 扩展 / 网盘路径），
rem 无法容器化——本脚本以守护循环让它开机常驻、崩溃自动拉起。
rem 开机自启：计划任务 ContentStudio-MPBridge（登录时触发）。
rem 卸载：schtasks /delete /tn "ContentStudio-MPBridge" /f 后删除本文件。
rem ================================================================
cd /d "%~dp0.."
echo ContentStudio - host opencli bridge (daemon mode)
echo Log: %APPDATA%\ContentStudio\mp-bridge.log
:loop
if not exist "%APPDATA%\ContentStudio" mkdir "%APPDATA%\ContentStudio"
node scripts/mp-bridge.mjs >> "%APPDATA%\ContentStudio\mp-bridge.log" 2>&1
echo [%date% %time%] bridge exited, restarting in 5s >> "%APPDATA%\ContentStudio\mp-bridge.log"
echo 桥进程退出，5 秒后自动重启（日志：%APPDATA%\ContentStudio\mp-bridge.log）。按 Ctrl+C 停止守护。
timeout /t 5 /nobreak >nul
goto loop
