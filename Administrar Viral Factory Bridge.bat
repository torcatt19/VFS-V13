@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Administrar Viral Factory Bridge
cd /d "%~dp0"

set "NODE_EXE="
if exist "%~dp0..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%~dp0..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
  echo [ERROR] No se encontro node.exe.
  pause
  exit /b 1
)

echo.
echo Comandos (se ejecutan SOLO en este equipo):
echo   init
echo   add-project --id viral-factory-studio --root "%~dp0." --write
echo   issue-token --role owner --ttl 8h
echo   issue-token --role developer --project viral-factory-studio --ttl 8h
echo   roles ^| list-projects ^| verify-audit
echo   approvals ^| approve ID ^| deny ID   (requieren: set VFB_TOKEN=token-de-propietario antes)
echo.
set /p ARGS=Escribe el comando (sin "node"): 
"%NODE_EXE%" "viral-factory-bridge\src\cli.mjs" %ARGS%
echo.
pause
