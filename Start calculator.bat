@echo off
rem Windows: double-click to start the One Piece card calculator.
rem Close this window or press Ctrl+C to stop it.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
node server.js --open
pause
