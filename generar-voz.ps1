# Locutor local (Windows SAPI) + conversion a MP3 con el FFmpeg local. Sin servicios de pago.
# Lo lanza generar-voz.bat. No modifica configuracion del sistema.
$ErrorActionPreference = 'Stop'
$Raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
$Salida = Join-Path $Raiz 'audios_generados'

function Buscar-Ffmpeg {
    $candidatos = @(
        (Join-Path $Raiz '..\ffmpeg-9.1-essentials_build\bin'),
        (Join-Path $Raiz '..\ffmpeg\bin'),
        (Join-Path $env:USERPROFILE 'Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin'),
        (Join-Path $env:USERPROFILE 'OneDrive\Desktop\Nueva carpeta (3)\ffmpeg-9.1-essentials_build\bin'),
        'C:\ffmpeg\bin'
    )
    foreach ($c in $candidatos) {
        $exe = Join-Path $c 'ffmpeg.exe'
        if (Test-Path -LiteralPath $exe) { return (Resolve-Path -LiteralPath $exe).Path }
    }
    $cmd = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$ffmpeg = Buscar-Ffmpeg
if (-not $ffmpeg) { Write-Host '[ERROR] No se encontro ffmpeg.exe. Revisa las rutas o el PATH.'; exit 1 }
Write-Host "FFmpeg: $ffmpeg"

Add-Type -AssemblyName System.Speech
$voz = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voces = @($voz.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
    if ($voces.Count -eq 0) { Write-Host '[ERROR] No hay voces de Windows instaladas.'; exit 1 }
    Write-Host '=========================================='
    Write-Host '  GENERADOR DE VOZ LOCAL (SIN ELEVENLABS)'
    Write-Host '=========================================='
    for ($i = 0; $i -lt $voces.Count; $i++) { Write-Host ("{0}. {1} ({2})" -f ($i + 1), $voces[$i].Name, $voces[$i].Culture.Name) }
    $porDefecto = 1
    for ($i = 0; $i -lt $voces.Count; $i++) { if ($voces[$i].Name -like '*Helena*') { $porDefecto = $i + 1 } }
    $entrada = Read-Host "Elige voz (numero, Enter = $porDefecto)"
    $n = 0
    if (-not [int]::TryParse($entrada, [ref]$n) -or $n -lt 1 -or $n -gt $voces.Count) { $n = $porDefecto }
    $voz.SelectVoice($voces[$n - 1].Name)

    $texto = Read-Host 'Escribe el texto a locutar'
    if ([string]::IsNullOrWhiteSpace($texto)) { Write-Host 'Texto vacio: no se genera nada.'; exit 0 }
    $nombre = Read-Host 'Nombre del archivo (sin extension, ej. escena_1)'
    $nombre = ($nombre -replace '[^\p{L}\p{N}_\-]', '_').Trim('_')
    if ([string]::IsNullOrWhiteSpace($nombre)) { $nombre = 'audio' }

    New-Item -ItemType Directory -Path $Salida -Force | Out-Null
    $wav = Join-Path $Salida "$nombre.wav"
    $mp3 = Join-Path $Salida "$nombre.mp3"
    if (Test-Path -LiteralPath $mp3) {
        $r = Read-Host "Ya existe $nombre.mp3. Sobrescribir? (s/N)"
        if ($r -notmatch '^[sSyY]') { Write-Host 'Cancelado. No se modifico nada.'; exit 0 }
    }
    $voz.Rate = 1
    $voz.SetOutputToWaveFile($wav)
    $voz.Speak($texto)
} finally {
    $voz.Dispose()
}

& $ffmpeg -y -loglevel error -i $wav -c:a libmp3lame -b:a 192k $mp3
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $mp3) -or ((Get-Item -LiteralPath $mp3).Length -eq 0)) {
    Write-Host '[ERROR] FFmpeg no pudo crear el MP3. Se conserva el WAV original.'
    exit 1
}
Remove-Item -LiteralPath $wav -Force
Write-Host ''
Write-Host "[OK] Audio guardado en: $mp3"
