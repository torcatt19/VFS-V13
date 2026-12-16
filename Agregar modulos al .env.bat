@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Factory - Agregar modulos al .env

REM Agrega al final de viral-factory-gateway\.env las variables de los modulos que faltan, VACIAS.
REM No borra ni cambia ninguna linea existente, hace copia de seguridad antes y nunca muestra claves.
REM No toca VF_ALLOW_PAID_VIDEO_ENGINES (el interruptor de gasto).

set "ROOT_DIR=%~dp0"
set "ENV_FILE=%ROOT_DIR%viral-factory-gateway\.env"
set "PS1=%ROOT_DIR%viral-factory-gateway\scripts\agregar-modulos-env.ps1"

echo ============================================================
echo   AGREGAR MODULOS AL .ENV (tus claves actuales no se tocan)
echo ============================================================

if not exist "%ENV_FILE%" (
    echo [ERROR] No encuentro %ENV_FILE%
    goto fin
)
if not exist "%PS1%" (
    echo [ERROR] No encuentro %PS1%
    goto fin
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -EnvFile "%ENV_FILE%"
if errorlevel 1 (
    echo.
    echo [ERROR] No se pudo completar. Tu .env no se modifico si arriba no aparece "Copia de seguridad".
    goto fin
)

echo.
set /p "ABRIR=Quieres abrir el .env en el Bloc de notas ahora? (S/N): "
if /i "%ABRIR%"=="S" start "" notepad.exe "%ENV_FILE%"

:fin
echo.
pause
