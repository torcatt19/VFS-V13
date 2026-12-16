@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Studio Factory - Aplicar env definitivo
set "ROOT=%~dp0"
set "NODE_EXE="
if exist "%ROOT%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%ROOT%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
    echo [ERROR] No se encontro node.exe.
    pause
    exit /b 1
)
REM Copia de seguridad del .env y fusión con la propuesta definitiva
echo Esto hara una COPIA DE SEGURIDAD de viral-factory-gateway\.env y lo completara
echo con ENV_DEFINITIVO_PROPUESTO.txt. Tus valores actuales se conservan; no se borra nada.
echo No enciende ni reinicia el Gateway.
set "OK="
set /p "OK=Escribe SI para continuar: "
if /i not "%OK%"=="SI" (
    echo Cancelado. No se ha tocado nada.
    pause
    exit /b 0
)
"%NODE_EXE%" "%ROOT%tools\maintenance\env-tools.mjs" apply --confirmo
pause
