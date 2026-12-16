
@echo off
setlocal
chcp 65001 >nul
title Revisar referencias Stickman

set "ROOT=%~dp0vendor\stickman-video-director\skills\directing-stickman-videos"
set "LOG=%USERPROFILE%\Desktop\stickman-referencias.txt"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$root='%ROOT%'; $log='%LOG%';" ^
 "$files=@(" ^
 "'assets\b1\approved-baseline.json'," ^
 "'assets\b1\portrait-approved-2026-11-13.json'," ^
 "'scripts\b-style-reference-review.mjs'," ^
 "'assets\b1\ATTRIBUTION.md'" ^
 ");" ^
 "$out=New-Object System.Collections.Generic.List[string];" ^
 "foreach($rel in $files) {" ^
 "$p=Join-Path $root $rel;" ^
 "$out.Add(''); $out.Add('========== '+$rel+' ==========');" ^
 "if(Test-Path -LiteralPath $p) {" ^
 "$out.Add((Get-Content -LiteralPath $p -Raw));" ^
 "} else {$out.Add('ARCHIVO NO ENCONTRADO')}" ^
 "};" ^
 "$out | Set-Content -LiteralPath $log -Encoding UTF8;" ^
 "Get-Content -LiteralPath $log;" ^
 "Write-Host ''; Write-Host ('Informe: '+$log)"

echo.
pause
