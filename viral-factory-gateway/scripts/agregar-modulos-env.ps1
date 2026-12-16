# Viral Factory Studio - agrega al .env las variables de los modulos que faltan, VACIAS, para que el dueno pegue sus claves.
# - Nunca borra ni cambia una linea existente: solo AGREGA al final las que no existen.
# - Antes de escribir hace una copia de seguridad del .env en la misma carpeta.
# - Nunca muestra valores: solo nombres de variables.
# - No toca VF_ALLOW_PAID_VIDEO_ENGINES (el interruptor de gasto) ni ninguna otra configuracion.
param([Parameter(Mandatory = $true)][string]$EnvFile)
$ErrorActionPreference = 'Stop'

# [nombre, grupo, donde conseguirla / para que sirve]  (solo nombres que el Gateway lee de verdad)
$modules = @(
  [pscustomobject]@{ N = 'GEMINI_API_KEYS'; G = 'GRATIS - IA de texto'; I = 'Google AI Studio: https://aistudio.google.com/apikey (guiones, ganchos, plan visual)' },
  [pscustomobject]@{ N = 'CEREBRAS_API_KEYS'; G = 'GRATIS - IA de texto'; I = 'https://cloud.cerebras.ai (IA de texto muy rapida)' },
  [pscustomobject]@{ N = 'PEXELS_API_KEYS'; G = 'GRATIS - Archivo'; I = 'https://www.pexels.com/api/ (video y foto de archivo; si no dan clave, dejar vacio)' },
  [pscustomobject]@{ N = 'FREESOUND_API_KEYS'; G = 'GRATIS - Sonido'; I = 'https://freesound.org/apiv2/apply (efectos de sonido con licencia)' },
  [pscustomobject]@{ N = 'GIPHY_API_KEY'; G = 'GRATIS - GIFs'; I = 'https://developers.giphy.com (GIFs para humor)' },
  [pscustomobject]@{ N = 'YTDLP_BIN'; G = 'GRATIS - Radar'; I = 'Ruta completa a yt-dlp.exe (solo lee datos y subtitulos, no descarga videos)' },
  [pscustomobject]@{ N = 'REMOTE_GPU_URL'; G = 'GRATIS - Video IA'; I = 'Direccion de tu GPU remota (Kaggle/Colab) para video generativo potente' },
  [pscustomobject]@{ N = 'REMOTE_GPU_TOKEN'; G = 'GRATIS - Video IA'; I = 'Contrasena que tu mismo inventas para esa GPU remota' },
  [pscustomobject]@{ N = 'CLOUDINARY_CLOUD_NAME'; G = 'CUPO GRATIS - Nube'; I = 'https://cloudinary.com (opcional: guardar videos en la nube)' },
  [pscustomobject]@{ N = 'CLOUDINARY_API_KEY'; G = 'CUPO GRATIS - Nube'; I = 'Cloudinary > Settings > API Keys' },
  [pscustomobject]@{ N = 'CLOUDINARY_API_SECRET'; G = 'CUPO GRATIS - Nube'; I = 'Cloudinary > Settings > API Keys' },
  [pscustomobject]@{ N = 'MISTRAL_API_KEYS'; G = 'DE PAGO / prueba - IA de texto'; I = 'https://console.mistral.ai' },
  [pscustomobject]@{ N = 'DEEPSEEK_API_KEYS'; G = 'DE PAGO - IA de texto'; I = 'https://platform.deepseek.com' },
  [pscustomobject]@{ N = 'OPENAI_API_KEYS'; G = 'DE PAGO - IA de texto y voz'; I = 'https://platform.openai.com/api-keys' },
  [pscustomobject]@{ N = 'ANTHROPIC_API_KEYS'; G = 'DE PAGO - IA de texto'; I = 'https://console.anthropic.com' },
  [pscustomobject]@{ N = 'XAI_API_KEYS'; G = 'DE PAGO - IA de texto (Grok)'; I = 'https://console.x.ai' },
  [pscustomobject]@{ N = 'PIKA_API_KEYS'; G = 'DE PAGO - Video IA (bloqueado por el control de gasto)'; I = 'https://pika.art' },
  [pscustomobject]@{ N = 'SHOTSTACK_API_KEYS'; G = 'DE PAGO - Exportacion en la nube'; I = 'https://shotstack.io' }
)

if (-not (Test-Path -LiteralPath $EnvFile)) { Write-Host "[ERROR] No existe $EnvFile"; exit 1 }
$lines = [IO.File]::ReadAllLines($EnvFile)
$active = @{}
foreach ($l in $lines) { if ($l -match '^\s*([A-Z0-9_]+)\s*=') { $active[$Matches[1]] = $true } }

# Una variable cuenta como presente tambien en su forma singular/plural (PEXELS_API_KEY / PEXELS_API_KEYS): el Gateway lee las dos.
function Test-Present([string]$n) { return $active.ContainsKey($n) -or $active.ContainsKey($n.TrimEnd('S')) -or $active.ContainsKey($n + 'S') }
$toAdd = @($modules | Where-Object { -not (Test-Present $_.N) })
$already = @($modules | Where-Object { Test-Present $_.N })

Write-Host ''
Write-Host ('Ya estaban en tu .env (no se tocan): ' + $already.Count)
foreach ($m in $already) { Write-Host ('  = ' + $m.N) }
if ($toAdd.Count -eq 0) { Write-Host ''; Write-Host '[OK] No falta ninguna variable. Tu .env no se modifico.'; exit 0 }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "$EnvFile.respaldo-$stamp"
Copy-Item -LiteralPath $EnvFile -Destination $backup
Write-Host ''
Write-Host ('[OK] Copia de seguridad: ' + (Split-Path $backup -Leaf))

$raw = [IO.File]::ReadAllText($EnvFile)
$nl = "`r`n"
$sb = New-Object Text.StringBuilder
if ($raw.Length -gt 0 -and -not $raw.EndsWith("`n")) { [void]$sb.Append($nl) }
[void]$sb.Append($nl + '# ===== Modulos agregados por VFS el ' + (Get-Date -Format 'yyyy-MM-dd HH:mm') + ' =====' + $nl)
[void]$sb.Append('# Pega tu clave DESPUES del signo = (sin espacios ni comillas). Vacio = modulo apagado.' + $nl)
[void]$sb.Append('# Varias claves del mismo servicio: separalas con coma. Reinicia con Apagar + Encender.' + $nl)
$group = ''
foreach ($m in $toAdd) {
  if ($m.G -ne $group) { $group = $m.G; [void]$sb.Append($nl + '# --- ' + $group + ' ---' + $nl) }
  [void]$sb.Append('# ' + $m.I + $nl)
  [void]$sb.Append($m.N + '=' + $nl)
}
[IO.File]::AppendAllText($EnvFile, $sb.ToString(), (New-Object Text.UTF8Encoding $false))

Write-Host ''
Write-Host ('Agregadas al final de tu .env, vacias: ' + $toAdd.Count)
foreach ($m in $toAdd) { Write-Host ('  + ' + $m.N + '   (' + $m.G + ')') }
Write-Host ''
Write-Host 'Siguiente paso: abre el .env con el Bloc de notas, pega tus claves despues del = y reinicia Viral Factory.'
exit 0
