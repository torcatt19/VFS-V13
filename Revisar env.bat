@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Studio Factory - Revisar env
set "ROOT=%~dp0"
set "NODE_EXE="
if exist "%ROOT%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%ROOT%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
    echo [ERROR] No se encontro node.exe.
    pause
    exit /b 1
)
REM Revisa el .env del Gateway sin mostrar ningún valor
"%NODE_EXE%" "%ROOT%tools\maintenance\env-tools.mjs" check
pause
