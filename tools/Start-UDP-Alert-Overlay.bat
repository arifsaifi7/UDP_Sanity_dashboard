@echo off
cd /d "%~dp0"
powershell -STA -ExecutionPolicy Bypass -File "%~dp0udp-desktop-overlay.ps1" -BaseUrl "http://10.14.59.132:4000" -Username admin
pause
