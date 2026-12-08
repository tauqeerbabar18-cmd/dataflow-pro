@echo off
title DataFlow Pro
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install the LTS version from https://nodejs.org then double-click this file again. & pause & exit /b)
set NODE_ENV=development
set PORT=3000
start "" http://localhost:3000
node --disable-warning=ExperimentalWarning server\index.js
pause
