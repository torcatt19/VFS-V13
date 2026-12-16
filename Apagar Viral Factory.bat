@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Studio Factory - Apagar Servidores

echo Deteniendo servidores de Viral Studio Factory ^(puertos 8787 y 3000^)...

for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8787 " ^| findstr "LISTENING"') do (
  echo [STOP] Cerrando Gateway :8787 ^(PID %%a^)...
  taskkill /PID %%a /F >nul 2>&1
)

for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":3000 " ^| findstr "LISTENING"') do (
  echo [STOP] Cerrando Web Studio :3000 ^(PID %%a^)...
  taskkill /PID %%a /F >nul 2>&1
)

taskkill /FI "WINDOWTITLE eq Viral Factory Gateway :8787*" /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq Viral Factory Web Studio :3000*" /F >nul 2>&1

echo [OK] Puertos 8787 y 3000 liberados.
timeout /t 2 /nobreak >nul
endlocal
