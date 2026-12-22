@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node lib\standalone\main.js --practice
if errorlevel 1 pause
