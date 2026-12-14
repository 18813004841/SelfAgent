@echo off
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0restart-codex.ps1"
if errorlevel 1 (
  echo Codex restart failed.
  pause
  exit /b 1
)
