@echo off

setlocal EnableExtensions

chcp 65001 >nul

title Viral Studio Factory - Arranque Completo



REM ============================================================

REM VIRAL STUDIO FACTORY

REM Gateway :8787 + Web Studio :3000

REM ============================================================



set "ROOT_DIR=%~dp0"

set "GW_DIR=%ROOT_DIR%viral-factory-gateway"

set "STK_DIR=%ROOT_DIR%vendor\stickman-video-director\skills\directing-stickman-videos"

set "STK_RENDER=%GW_DIR%\tools\stickman\render-scene.mjs"

set "STICKMAN_READY=0"



set "NODE_EXE="

set "NODE_DIR="

set "NPM_CMD="

set "FFMPEG_EXE="

set "FFMPEG_DIR="



echo ============================================================================

echo VIRAL STUDIO FACTORY - ARRANQUE INTEGRAL

echo GATEWAY :8787 + WEB STUDIO :3000

echo ============================================================================



echo.

REM ============================================================

REM 1. LOCALIZAR NODE.JS

REM ============================================================



echo [INICIO] Buscando Node.js...



call :find_node



if not defined NODE_EXE goto error_node



for %%I in ("%NODE_EXE%") do set "NODE_DIR=%%~dpI"

set "NPM_CMD=%NODE_DIR%npm.cmd"



if not exist "%NPM_CMD%" (

for /f "delims=" %%N in ('where npm.cmd 2^>nul') do (

set "NPM_CMD=%%N"

goto npm_found

)

)



:npm_found



if not exist "%NPM_CMD%" goto error_npm



echo [OK] Node.js encontrado:

echo %NODE_EXE%

echo [OK] NPM encontrado:

echo %NPM_CMD%

echo.



"%NODE_EXE%" --version

call "%NPM_CMD%" --version

echo.



REM ============================================================

REM 2. LOCALIZAR FFMPEG

REM ============================================================



echo [INICIO] Buscando FFmpeg...



call :find_ffmpeg



if defined FFMPEG_EXE goto ffmpeg_found



echo [AVISO] No se encontro FFmpeg automaticamente.

echo Configura FFMPEG_BIN en viral-factory-gateway\.env.

set "PATH=%NODE_DIR%;%PATH%"

goto ffmpeg_ready



:ffmpeg_found



for %%I in ("%FFMPEG_EXE%") do set "FFMPEG_DIR=%%~dpI"



set "FFMPEG_BIN=%FFMPEG_EXE%"

set "PATH=%NODE_DIR%;%FFMPEG_DIR%;%PATH%"



echo [OK] FFmpeg encontrado:

echo %FFMPEG_EXE%



if exist "%FFMPEG_DIR%ffprobe.exe" (

echo [OK] FFprobe encontrado junto a FFmpeg.

) else (

echo [AVISO] No se encontro ffprobe.exe junto a ffmpeg.exe.

)



:ffmpeg_ready



echo.



REM ============================================================

REM 3. VALIDAR ESTRUCTURA DEL PROYECTO

REM ============================================================



echo [INICIO] Comprobando estructura del proyecto...



if not exist "%ROOT_DIR%package.json" goto error_web_package

if not exist "%GW_DIR%" goto error_gateway

if not exist "%GW_DIR%\package.json" goto error_gateway_package



echo [OK] Web Studio encontrado.

echo [OK] API Gateway encontrado.

echo.



set "VITE_CONFIG_NATIVE_IGNORE_WARNING=true"



REM ============================================================

REM 3B. PREPARAR STICKMAN

REM No modifica .env, Gateway, Bridge ni conexiones.

REM Si falla, el arranque principal continua.

REM ============================================================



call :setup_stickman

echo.



REM ============================================================

REM 4. DETENER INSTANCIAS ANTERIORES

REM ============================================================



echo [1/6] Deteniendo instancias previas en puertos 8787 y 3000...



for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8787 " ^| findstr "LISTENING"') do (

taskkill /PID %%a /F >nul 2>&1

)



for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":3000 " ^| findstr "LISTENING"') do (

taskkill /PID %%a /F >nul 2>&1

)



echo [OK] Puertos comprobados.

echo.



REM ============================================================

REM 5. DEPENDENCIAS

REM ============================================================



echo [2/6] Comprobando dependencias...



if exist "%GW_DIR%\node_modules\pg" goto gateway_deps_ok



echo [INFO] Instalando dependencias del Gateway...



pushd "%GW_DIR%"

if errorlevel 1 goto error_gateway_directory



REM npm ci instala EXACTAMENTE lo que fija package-lock.json y nunca lo reescribe.

if exist "%GW_DIR%\package-lock.json" (

call "%NPM_CMD%" ci --no-audit --no-fund

) else (

call "%NPM_CMD%" install --no-audit --no-fund

)

if errorlevel 1 goto error_gateway_install



popd



:gateway_deps_ok



if exist "%ROOT_DIR%node_modules\vite" goto web_deps_ok



echo [INFO] Instalando dependencias del Web Studio...



pushd "%ROOT_DIR%"

if errorlevel 1 goto error_web_directory



REM P-16: Vite 8 declara esbuild como peer opcional ^0.27 || ^0.28 y package.json fija ^0.25, asi que una instalacion

REM desde cero falla con ERESOLVE. --legacy-peer-deps omite SOLO la comprobacion de peers; las versiones las fija el lock.

REM (Verificado en Linux: mismo lock, mismo bundle. Pendiente de validar en Windows.) npm ci nunca reescribe el lock.

if exist "%ROOT_DIR%package-lock.json" (

call "%NPM_CMD%" ci --legacy-peer-deps --no-audit --no-fund

) else (

call "%NPM_CMD%" install --legacy-peer-deps --no-audit --no-fund

)

if errorlevel 1 goto error_web_install



popd



:web_deps_ok



echo [OK] Dependencias comprobadas.

echo.



REM ============================================================

REM 6. COMPILAR API GATEWAY

REM ============================================================



echo [3/6] Compilando API Gateway...

echo TypeScript -^> dist\server.js



pushd "%GW_DIR%"

if errorlevel 1 goto error_gateway_directory



call "%NPM_CMD%" run build

set "GW_BUILD_ERR=%ERRORLEVEL%"



popd



if not "%GW_BUILD_ERR%"=="0" goto error_build



if not exist "%GW_DIR%\dist\server.js" goto error_dist



echo [OK] Gateway compilado correctamente.

echo.



REM ============================================================

REM 7. VERIFICACION PREVIA

REM ============================================================



echo [4/6] Verificando .env, engines.json, FFmpeg y motores...



if not exist "%GW_DIR%\scripts\startup-verify.mjs" goto error_verify_script



"%NODE_EXE%" "%GW_DIR%\scripts\startup-verify.mjs" --preflight



if errorlevel 1 (

echo.

echo [AVISO] La verificacion previa reporto advertencias o errores.

echo Revisa el resultado antes de utilizar los motores.

)



echo.



REM ============================================================

REM 8. INICIAR SERVIDORES

REM ============================================================



echo [5/6] Iniciando servidores...



echo.

echo [INICIO] Lanzando API Gateway :8787...



start "Viral Factory Gateway :8787" /D "%GW_DIR%" cmd.exe /k ""%NODE_EXE%" "dist\server.js""



timeout /t 2 /nobreak >nul



echo [INICIO] Lanzando Web Studio :3000...



start "Viral Factory Web Studio :3000" /D "%ROOT_DIR%" cmd.exe /k ""%NPM_CMD%" run dev -- --bypass-lock"



echo.

echo [OK] Ventanas de los servidores solicitadas.

echo.



REM ============================================================

REM 9. COMPROBAR DISPONIBILIDAD

REM ============================================================



echo [6/6] Esperando salud de motores y Web Studio...



"%NODE_EXE%" "%GW_DIR%\scripts\startup-verify.mjs" --wait



set "WAIT_ERR=%ERRORLEVEL%"



echo.



if not "%WAIT_ERR%"=="0" (

echo [AVISO] La comprobacion de disponibilidad reporto errores.

echo Revisa las ventanas de Gateway y Web Studio.

)



REM ============================================================

REM 10. FINALIZAR

REM ============================================================



echo ============================================================================

echo VIRAL STUDIO FACTORY

echo ============================================================================

echo.

echo Web Studio : http://localhost:3000

echo Gateway : http://127.0.0.1:8787

echo.

if "%STICKMAN_READY%"=="1" (

echo Stickman : PREPARADO

) else (

echo Stickman : NO DISPONIBLE - arranque principal conservado

)

echo.

echo Chrome:

echo Abre chrome://extensions y recarga la extension si actualizaste.

echo.

echo ============================================================================

echo.



start "" "http://localhost:3000"



echo Los servidores tienen sus propias ventanas.

echo Puedes cerrar esta ventana de arranque cuando quieras.

echo.



if not defined VF_NO_PAUSE pause

exit /b 0



REM ============================================================

REM SUBRUTINA: LOCALIZAR NODE.JS

REM ============================================================



:find_node



if exist "%ROOT_DIR%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe" (

set "NODE_EXE=%ROOT_DIR%..\Nueva carpeta\node-v26.14.0-win-x64\node.exe"

goto :eof

)



if exist "C:\Users\LIDER2\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe" (

set "NODE_EXE=C:\Users\LIDER2\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe"

goto :eof

)



if exist "%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe" (

set "NODE_EXE=%USERPROFILE%\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe"

goto :eof

)



if exist "%USERPROFILE%\OneDrive\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe" (

set "NODE_EXE=%USERPROFILE%\OneDrive\Desktop\Nueva carpeta (3)\Nueva carpeta\node-v26.14.0-win-x64\node.exe"

goto :eof

)



for /f "delims=" %%N in ('where node.exe 2^>nul') do (

set "NODE_EXE=%%N"

goto :eof

)



goto :eof



REM ============================================================

REM SUBRUTINA: LOCALIZAR FFMPEG

REM ============================================================



:find_ffmpeg



if exist "%ROOT_DIR%..\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe" (

set "FFMPEG_EXE=%ROOT_DIR%..\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe"

goto :eof

)



if exist "C:\Users\LIDER2\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe" (

set "FFMPEG_EXE=C:\Users\LIDER2\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe"

goto :eof

)



if exist "%USERPROFILE%\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe" (

set "FFMPEG_EXE=%USERPROFILE%\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe"

goto :eof

)



if exist "%USERPROFILE%\OneDrive\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe" (

set "FFMPEG_EXE=%USERPROFILE%\OneDrive\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe"

goto :eof

)



if exist "C:\ffmpeg\bin\ffmpeg.exe" (

set "FFMPEG_EXE=C:\ffmpeg\bin\ffmpeg.exe"

goto :eof

)



for /f "delims=" %%F in ('where ffmpeg.exe 2^>nul') do (

set "FFMPEG_EXE=%%F"

goto :eof

)



goto :eof



REM ============================================================

REM SUBRUTINA ADICIONAL: PREPARAR STICKMAN

REM ============================================================



:setup_stickman

echo [STICKMAN] Comprobando motor de animacion...



if not exist "%STK_DIR%\package.json" (

echo [AVISO] No se encontro el paquete Stickman. Se omitira.

exit /b 0

)



if not exist "%STK_DIR%\package-lock.json" (

echo [AVISO] Falta package-lock.json. No se ejecutara npm ci.

exit /b 0

)



if not exist "%STK_RENDER%" (

echo [AVISO] No se encontro render-scene.mjs. Se omitira Stickman.

exit /b 0

)



if not defined FFMPEG_EXE (

echo [AVISO] FFmpeg no esta disponible. Se omitira Stickman.

exit /b 0

)



if not exist "%FFMPEG_DIR%ffprobe.exe" (

echo [AVISO] FFprobe no esta disponible. Se omitira Stickman.

exit /b 0

)



if exist "%STK_DIR%\node_modules\@napi-rs\canvas" if exist "%STK_DIR%\node_modules\sharp" goto stickman_deps_ok



echo [STICKMAN] Instalando dependencias fijadas por package-lock...

pushd "%STK_DIR%"

if errorlevel 1 (

echo [AVISO] No se pudo acceder a la carpeta de Stickman.

exit /b 0

)



call "%NPM_CMD%" ci --no-audit --no-fund

set "STK_NPM_ERR=%ERRORLEVEL%"

popd



if not "%STK_NPM_ERR%"=="0" (

echo [AVISO] No se pudieron instalar las dependencias de Stickman.

echo El arranque principal continuara.

exit /b 0

)



:stickman_deps_ok

if exist "%ROOT_DIR%vendor\stickman-prueba.mp4" (

for %%I in ("%ROOT_DIR%vendor\stickman-prueba.mp4") do set "STK_TEST_SIZE=%%~zI"

if not "%STK_TEST_SIZE%"=="0" (

echo [OK] Dependencias instaladas y video de prueba existente.

set "STICKMAN_READY=1"

exit /b 0

)

)



echo [STICKMAN] Ejecutando prueba inicial de renderizado...

if not exist "%ROOT_DIR%vendor" mkdir "%ROOT_DIR%vendor" >nul 2>&1



set "STK_SPEC=%TEMP%\vf-stickman-prueba-%RANDOM%.json"

>"%STK_SPEC%" echo {"aspect":"9:16","durationSec":3,"title":"PRUEBA STICKMAN","prop":"idea","pose":0}



set "FFMPEG=%FFMPEG_EXE%"

set "FFPROBE=%FFMPEG_DIR%ffprobe.exe"



"%NODE_EXE%" "%STK_RENDER%" --skill "%STK_DIR%" --spec "%STK_SPEC%" --out "%ROOT_DIR%vendor\stickman-prueba.mp4"

set "STK_RENDER_ERR=%ERRORLEVEL%"

del "%STK_SPEC%" >nul 2>&1



if not "%STK_RENDER_ERR%"=="0" (

echo [AVISO] La prueba de Stickman fallo. El arranque continuara.

exit /b 0

)



if not exist "%ROOT_DIR%vendor\stickman-prueba.mp4" (

echo [AVISO] Stickman no genero el MP4 esperado. El arranque continuara.

exit /b 0

)



for %%I in ("%ROOT_DIR%vendor\stickman-prueba.mp4") do set "STK_TEST_SIZE=%%~zI"

if "%STK_TEST_SIZE%"=="0" (

echo [AVISO] El MP4 de prueba esta vacio. El arranque continuara.

exit /b 0

)



set "STICKMAN_READY=1"

echo [OK] Stickman preparado. Prueba: vendor\stickman-prueba.mp4

exit /b 0



REM ============================================================

REM ERRORES CONTROLADOS

REM ============================================================



:error_node

echo.

echo [ERROR] No se encontro node.exe.

echo Verifica la instalacion de Node.js o la carpeta portable.

goto fatal



:error_npm

echo.

echo [ERROR] No se encontro npm.cmd junto a Node.js ni en PATH.

goto fatal



:error_web_package

echo.

echo [ERROR] No se encontro package.json del Web Studio.

goto fatal



:error_gateway

echo.

echo [ERROR] No existe la carpeta viral-factory-gateway.

goto fatal



:error_gateway_package

echo.

echo [ERROR] No se encontro package.json del Gateway.

goto fatal



:error_gateway_directory

echo.

echo [ERROR] No se pudo acceder a la carpeta del Gateway.

goto fatal



:error_web_directory

echo.

echo [ERROR] No se pudo acceder a la carpeta del Web Studio.

goto fatal



:error_gateway_install

popd

echo.

echo [ERROR] Fallo la instalacion de dependencias del Gateway.

goto fatal



:error_web_install

popd

echo.

echo [ERROR] Fallo la instalacion de dependencias del Web Studio.

goto fatal



:error_build

echo.

echo [ERROR] Fallo la compilacion del Gateway.

goto fatal



:error_dist

echo.

echo [ERROR] No se genero dist\server.js.

goto fatal



:error_verify_script

echo.

echo [ERROR] No se encontro scripts\startup-verify.mjs.

goto fatal



:fatal

echo.

echo ============================================================================

echo ARRANQUE INTERRUMPIDO

echo ============================================================================

echo.

echo Revisa el error anterior. No se ha confirmado el arranque completo.

echo.

if not defined VF_NO_PAUSE pause

exit /b 1