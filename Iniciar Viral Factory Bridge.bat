@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Factory Bridge (solo local, 127.0.0.1)
cd /d "%~dp0"

rem --- Localiza Node (portable relativo, Escritorio del usuario o PATH). No instala ni modifica nada. ---
set "NODE_EXE="
if exist "%~dp0..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%~dp0..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
  echo [ERROR] No se encontro node.exe. Instala Node 22 o superior, o ajusta la ruta en este archivo.
  pause
  exit /b 1
)
echo Node: "%NODE_EXE%"

if not exist "viral-factory-bridge\data\bridge.secret" (
  echo.
  echo Primera ejecucion: ejecuta antes "Administrar Viral Factory Bridge.bat" para autorizar tu proyecto y emitir tokens.
  echo.
)

"%NODE_EXE%" "viral-factory-bridge\src\cli.mjs" start
echo.
echo El Bridge se ha detenido.
pause
