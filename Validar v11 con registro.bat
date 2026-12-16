@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Studio Factory - Validacion v11 con registro
set "ROOT=%~dp0"
if not exist "%ROOT%logs" mkdir "%ROOT%logs"
set "LOG=%ROOT%logs\validacion-v11.txt"
set "NODE_EXE="
if exist "%ROOT%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" set "NODE_EXE=%ROOT%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"

echo ============================================================
echo   VALIDACION v11 - NO CIERRES ESTA VENTANA
echo   Puede tardar varios minutos (instala dependencias si faltan).
echo   El resultado se guarda en: logs\validacion-v11.txt
echo ============================================================
echo.

echo === VALIDACION v11 === > "%LOG%"
echo Inicio: %DATE% %TIME% >> "%LOG%"
echo.>> "%LOG%"
echo --- PASO 1: arranque (Encender Viral Factory.bat) --- >> "%LOG%"
set "VF_NO_PAUSE=1"
call "%ROOT%Encender Viral Factory.bat" >> "%LOG%" 2>&1
echo Codigo de salida del arranque: %ERRORLEVEL% >> "%LOG%"

echo.>> "%LOG%"
echo --- PASO 2: comprobaciones --- >> "%LOG%"
echo Node usado: %NODE_EXE% >> "%LOG%"
if exist "%ROOT%viral-factory-gateway\node_modules\pg\package.json" (echo pg instalado: SI >> "%LOG%") else (echo pg instalado: NO >> "%LOG%")
if exist "%ROOT%viral-factory-gateway\dist\routes\director.js" (echo dist con rutas director: SI >> "%LOG%") else (echo dist con rutas director: NO >> "%LOG%")
echo Gateway /v1/health HTTP: >> "%LOG%"
curl.exe -s -o NUL -w "%%{http_code}" http://127.0.0.1:8787/v1/health >> "%LOG%" 2>&1
echo.>> "%LOG%"
echo Studio :3000 HTTP: >> "%LOG%"
curl.exe -s -o NUL -w "%%{http_code}" http://127.0.0.1:3000/ >> "%LOG%" 2>&1
echo.>> "%LOG%"

echo.>> "%LOG%"
echo --- PASO 3: informe del entorno (solo lectura, no muestra claves) --- >> "%LOG%"
if defined NODE_EXE "%NODE_EXE%" "%ROOT%tools\maintenance\windows-validate.mjs" --run-tests >> "%LOG%" 2>&1

echo.>> "%LOG%"
echo --- PASO 4: tipos del Studio (npm run lint) --- >> "%LOG%"
pushd "%ROOT%"
for %%I in ("%NODE_EXE%") do set "NPM_CMD=%%~dpInpm.cmd"
if exist "%NPM_CMD%" (call "%NPM_CMD%" run lint >> "%LOG%" 2>&1) else (call npm.cmd run lint >> "%LOG%" 2>&1)
echo Codigo de salida lint: %ERRORLEVEL% >> "%LOG%"
popd

echo.>> "%LOG%"
echo Fin: %DATE% %TIME% >> "%LOG%"
echo === FIN === >> "%LOG%"
echo.
echo Listo. Avisa a Claude: "validacion terminada".
echo Los servidores siguen abiertos en sus propias ventanas.
pause
