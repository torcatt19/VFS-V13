@echo off
setlocal EnableExtensions
chcp 65001 >nul
REM El texto lo gestiona PowerShell directamente (sin pasar por cmd), por lo que
REM comillas, apostrofos, &, %% y similares ya no rompen el comando.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0generar-voz.ps1"
echo.
pause
endlocal
