@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Studio Factory - Respaldo verificable
set "ROOT_DIR=%~dp0"
set "NODE_EXE="

if exist "%ROOT_DIR%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%ROOT_DIR%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
    echo [ERROR] No se encontro node.exe.
    pause
    exit /b 1
)

echo Node: %NODE_EXE%
echo Creando y verificando el respaldo ^(no incluye credenciales, node_modules ni dist^)...
"%NODE_EXE%" "%ROOT_DIR%tools\backup\vf-backup.mjs" create
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
    echo [OK] Respaldo verificado. Para probar la restauracion:
    echo      node tools\backup\vf-backup.mjs restore-test "ruta-del-respaldo"
) else (
    echo [ERROR] El respaldo NO supero la verificacion. No lo des por bueno.
)
pause
exit /b %RC%
