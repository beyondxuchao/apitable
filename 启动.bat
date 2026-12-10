@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting ApiTableStudio (Tauri dev)...
call npm run app:dev
if errorlevel 1 pause
