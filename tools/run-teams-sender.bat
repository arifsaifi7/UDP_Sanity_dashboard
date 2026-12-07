@echo off
cd /d "%~dp0.."
"C:\Program Files\nodejs\node.exe" "%~dp0teams-background-sender.js" >> "%~dp0teams-sender.log" 2>&1
