
@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Diagnostico Stickman - Viral Factory

set "ROOT_DIR=%~dp0"
set "STK_ROOT=%ROOT_DIR%vendor\stickman-video-director"
set "STK_DIR=%STK_ROOT%\skills\directing-stickman-videos"
set "LOG=%USERPROFILE%\Desktop\diagnostico-stickman.txt"

echo ============================================================
echo       DIAGNOSTICO DE INTEGRIDAD - STICKMAN
echo ============================================================
echo.
echo Este proceso NO modifica ningun archivo.
echo.

if not exist "%STK_DIR%\package.json" (
 echo [ERROR] No se encuentra la instalacion de Stickman.
 pause
 exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$ErrorActionPreference='Continue';" ^
 "$root='%STK_ROOT%'; $skill='%STK_DIR%'; $log='%LOG%';" ^
 "$out = New-Object System.Collections.Generic.List[string];" ^
 "$out.Add('=== DIAGNOSTICO STICKMAN ===');" ^
 "$out.Add(('Fecha: '+(Get-Date))); " ^
 "$out.Add(('Carpeta: '+$root));" ^
 "$out.Add('');" ^
 "$out.Add('=== ARCHIVOS DE REFERENCIA ===');" ^
 "$files = Get-ChildItem -LiteralPath $root -Recurse -File -Filter 'approved-2026-10-23.mp4' -ErrorAction SilentlyContinue;" ^
 "if (!$files) {$out.Add('NO SE ENCONTRO approved-2026-10-23.mp4')};" ^
 "foreach ($f in $files) {$h=Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256; $out.Add(('Archivo: '+$f.FullName)); $out.Add(('Bytes: '+$f.Length)); $out.Add(('SHA256: '+$h.Hash)); $out.Add('')};" ^
 "$out.Add('=== CODIGO QUE MENCIONA LA REFERENCIA O EL VALIDADOR ===');" ^
 "$src=Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue | Where-Object {$_.Extension -in '.js','.mjs','.cjs','.ts','.json','.md','.yaml','.yml'};" ^
 "$matches= $src | Select-String -Pattern 'approved-2026-10-23|B-style reference review|reference hash mismatch' -ErrorAction SilentlyContinue;" ^
 "if (!$matches) {$out.Add('No se encontraron coincidencias en archivos de texto')};" ^
 "foreach ($m in $matches) {$out.Add(($m.Path+':'+$m.LineNumber+' : '+$m.Line.Trim()))};" ^
 "$out.Add('');" ^
 "$out.Add('=== PACKAGE LOCK ===');" ^
 "foreach ($p in @((Join-Path $skill 'package.json'),(Join-Path $skill 'package-lock.json'))) {if (Test-Path -LiteralPath $p) {$f=Get-Item -LiteralPath $p; $h=Get-FileHash -LiteralPath $p -Algorithm SHA256; $out.Add(($f.Name+' | '+$f.Length+' bytes | '+$h.Hash))}};" ^
 "$out.Add('');" ^
 "$out.Add('=== REPOSITORIO GIT LOCAL ===');" ^
 "if (Test-Path (Join-Path $root '.git')) { $g=git -C $root status --short 2>&1; $out.Add(($g | Out-String)); $r=git -C $root remote -v 2>&1; $out.Add(($r | Out-String)) } else {$out.Add('No hay metadatos .git en la carpeta vendor')};" ^
 "$out | Tee-Object -FilePath $log;" ^
 "Write-Host ''; Write-Host ('Informe guardado en: '+$log)"

echo.
echo ============================================================
echo Diagnostico terminado.
echo Revisa el archivo diagnostico-stickman.txt en el Escritorio.
echo ============================================================
pause
