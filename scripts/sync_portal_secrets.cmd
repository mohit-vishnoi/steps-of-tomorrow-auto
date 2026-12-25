@echo off
cd /d "%~dp0\.."
powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\export_github_secrets.ps1" -SyncPortal
pause
