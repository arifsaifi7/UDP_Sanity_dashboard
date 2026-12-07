@echo off
echo ===IP=== > "%~dp0reach.txt"
ipconfig >> "%~dp0reach.txt"
echo ===ROUTE===>> "%~dp0reach.txt"
route print -4 >> "%~dp0reach.txt"
echo ===CURL===>> "%~dp0reach.txt"
curl.exe --ipv4 --silent --show-error --connect-timeout 6 --max-time 8 -o NUL -w "HTTP=%%{http_code}" http://10.14.59.132:4000/ >> "%~dp0reach.txt" 2>&1
echo.>> "%~dp0reach.txt"
echo DONE>> "%~dp0reach.txt"
