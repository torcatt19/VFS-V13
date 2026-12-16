@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Viral Factory - Instalar profundidad 2.5D (Depth Anything V2 Small)

REM Instala SOLO en tools\depth (no toca el Gateway, el Studio, el .env ni el Bridge):
REM  1) onnxruntime-node (MIT) con npm  2) modelo Depth Anything V2 Small int8 (Apache-2.0, ~27 MB) desde Hugging Face
REM  3) prueba real en tu CPU con una imagen del proyecto -> logs\profundidad-prueba.png y logs\profundidad.txt
REM No usa cuotas ni APIs: es una descarga directa de un archivo publico.

set "ROOT_DIR=%~dp0"
set "TOOL=%ROOT_DIR%tools\depth"
set "LOG=%ROOT_DIR%logs\profundidad.txt"
set "MODEL=%TOOL%\models\depth-anything-v2-small-int8.onnx"
set "URL=https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_quantized.onnx"
set "NODE_EXE="
set "FFMPEG_EXE="
if not exist "%ROOT_DIR%logs" mkdir "%ROOT_DIR%logs"
if not exist "%TOOL%\depth.mjs" (echo [ERROR] Falta tools\depth\depth.mjs & goto fin)

call :find_node
if not defined NODE_EXE (echo [ERROR] No encontre Node.js & goto fin)
for %%I in ("%NODE_EXE%") do set "NODE_DIR=%%~dpI"
set "PATH=%NODE_DIR%;%PATH%"
call :find_ffmpeg
if not defined FFMPEG_EXE set "FFMPEG_EXE=ffmpeg"

echo ===== Instalacion de profundidad 2.5D ===== > "%LOG%"
echo [1/3] Instalando onnxruntime-node (puede tardar unos minutos, ~300 MB)...
pushd "%TOOL%"
call "%NODE_DIR%npm.cmd" install --no-audit --no-fund >> "%LOG%" 2>&1
popd
if not exist "%TOOL%\node_modules\onnxruntime-node" (echo [ERROR] npm no instalo onnxruntime-node. Mira logs\profundidad.txt & echo ERROR npm >> "%LOG%" & goto fin)
echo [OK] onnxruntime-node instalado >> "%LOG%"

echo [2/3] Descargando el modelo (~27 MB)...
if not exist "%TOOL%\models" mkdir "%TOOL%\models"
if not exist "%MODEL%" curl.exe -L --fail --retry 2 -o "%MODEL%.part" "%URL%" >> "%LOG%" 2>&1 && move /y "%MODEL%.part" "%MODEL%" >nul
if not exist "%MODEL%" (echo [ERROR] No se pudo descargar el modelo & echo ERROR descarga >> "%LOG%" & goto fin)
for %%A in ("%MODEL%") do echo [OK] modelo %%~zA bytes >> "%LOG%"

echo [3/3] Prueba real en tu CPU...
set "IMG="
for %%F in ("%ROOT_DIR%src\assets\images\*.jpg") do if not defined IMG set "IMG=%%F"
if not defined IMG (echo [AVISO] No hay imagen de prueba en src\assets\images & goto fin)
"%NODE_EXE%" "%TOOL%\depth.mjs" "%IMG%" "%ROOT_DIR%logs\profundidad-prueba.png" --ffmpeg "%FFMPEG_EXE%" >> "%LOG%" 2>&1
if errorlevel 1 (echo [ERROR] La prueba fallo. Mira logs\profundidad.txt & echo ERROR prueba >> "%LOG%" & goto fin)
echo PRUEBA OK >> "%LOG%"
echo.
echo [OK] Profundidad instalada y probada. El Gateway la usara solo al reiniciarlo.
echo      Resultado: logs\profundidad.txt y logs\profundidad-prueba.png

:fin
echo.
echo Instalacion terminada (revisa el mensaje de arriba).
if not defined VF_NO_PAUSE pause
exit /b 0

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