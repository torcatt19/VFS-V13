
@echo off
setlocal
chcp 65001 >nul
title Comparar Stickman con repositorio oficial

set "ROOT=%~dp0"
set "LOG=%USERPROFILE%\Desktop\stickman-oficial.txt"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$ErrorActionPreference='Stop';" ^
 "$root='%ROOT%'; $log='%LOG%';" ^
 "$local=Join-Path $root 'vendor\stickman-video-director\skills\directing-stickman-videos\assets\b1\approved-2026-10-23.mp4';" ^
 "$tmp=Join-Path $env:TEMP 'vf-stickman-oficial-comparison';" ^
 "try {" ^
 "if(!(Test-Path $local)){throw 'No existe el video local'};" ^
 "if(Test-Path $tmp){Remove-Item $tmp -Recurse -Force};" ^
 "New-Item -ItemType Directory -Path $tmp | Out-Null;" ^
 "$url='https://codeload.github.com/kaomei/stickman-video-director/zip/refs/heads/main';" ^
 "Write-Host 'Descargando repositorio oficial en carpeta temporal...';" ^
 "Invoke-WebRequest -Uri $url -OutFile (Join-Path $tmp 'repo.zip');" ^
 "Expand-Archive (Join-Path $tmp 'repo.zip') -DestinationPath $tmp;" ^
 "$official=Get-ChildItem $tmp -Recurse -File -Filter 'approved-2026-10-23.mp4' | Select-Object -First 1;" ^
 "if(!$official){throw 'El video no aparece en la rama main descargada'};" ^
 "$a=Get-FileHash $local -Algorithm SHA256;" ^
 "$b=Get-FileHash $official.FullName -Algorithm SHA256;" ^
 "$out=@('=== COMPARACION DE REFERENCIA ===','LOCAL: '+$local,'LOCAL SHA256: '+$a.Hash,'OFICIAL: '+$official.FullName,'OFICIAL SHA256: '+$b.Hash,'LOCAL BYTES: '+(Get-Item $local).Length,'OFICIAL BYTES: '+$official.Length,'COINCIDEN: '+($a.Hash -eq $b.Hash));" ^
 "$out | Set-Content $log -Encoding UTF8; $out" ^
 "} catch {('ERROR: '+$_.Exception.Message) | Tee-Object -FilePath $log -Append}" ^
 "Write-Host ''; Write-Host ('Informe: '+$log)"

echo.
pause
