@echo off
title EL-TARZY - Lock Workers Hotspot (No Internet)
:: Auto-elevate to Administrator
net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0lock-workers-hotspot.ps1"
echo.
pause
