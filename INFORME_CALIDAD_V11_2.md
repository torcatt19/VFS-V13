# Viral Factory Studio — Calidad audiovisual v11.1 / v11.2 (10-dic-2026)

## Estado por nivel (sin inventar)
| Capacidad | Investigado | Integrado | Probado (Linux, servidor de Claude) | Validado en tu PC con Cloudflare real |
|---|---|---|---|---|
| Director de arte IA (storyboard por significado, estilo común) — `storyboard.ts` | sí | sí | sí (respuestas simuladas) | **NO** (no se gastó cuota) |
| FLUX.2 klein 864×1536 con respaldo FLUX.1 schnell — `image-gen-cloudflare.ts` | sí (docs Cloudflare) | sí | sí (servidor simulado) | **NO** |
| 2.5D a 1080×1920, menos desenfoque, nitidez — `parallax.ts` | — | sí | **sí, con imágenes FLUX reales de tu PC** | pendiente de reinicio del Gateway |
| Encuadre automático «encajar + fondo difuminado» para imágenes cuadradas | — | sí | **sí**: nitidez 4,4 → ~115 en la misma imagen | pendiente |
| Control de calidad de imagen (borrosa, oscura, quemada, repetida, resolución) — `image-qc.ts` | — | sí | **sí** (calibrado con 9 imágenes FLUX reales: borrosas 2,6–8,4; nítida 131,8) | pendiente |
| Regenerar 1 vez si la imagen no pasa el control (gasta 1 imagen más del cupo, solo cuando TÚ produces) | — | sí | sí (lógica) | **NO** |
| Subtítulos palabra a palabra | ya existía (Edge TTS WordBoundary) | — | — | — |

Pruebas automáticas del Gateway: 78/79 OK. La que falla necesita descargar de cdn.pixabay.com (red del servidor de Claude bloqueada; no es del código).

## Investigación open source (licencias comprobadas o marcadas)
| Herramienta | Uso | Licencia | Clase | Decisión |
|---|---|---|---|---|
| FFmpeg (ya instalado) | blurdetect, xfade, lut3d, signalstats | LGPL/GPL según build | A | usado (QC + 2.5D) |
| Depth Anything V2 **Small** | mapa de profundidad real para 2.5D | Apache-2.0 (Base/Large/Giant: CC-BY-NC-4.0) | A (solo Small) | preparado (`depthPath` ya existe); falta descargar pesos ONNX en tu PC — Hugging Face bloqueado en el servidor de Claude, no se pudo probar |
| onnxruntime-node | ejecutar el modelo en CPU | MIT | A | candidato para Depth Anything |
| whisper.cpp | subtítulos de vídeos ajenos/stock | MIT | A | no necesario hoy (Edge TTS ya da tiempos por palabra) |
| PySceneDetect | cortar stock por escenas | BSD-3 | A | siguiente bloque (requiere Python) |
| Real-ESRGAN (ncnn-vulkan) | ampliar imágenes con IA | BSD-3 | A/B | dudoso en GT 710 (Vulkan antiguo); se prefiere pedir la imagen ya a 1536 px |
| Remotion | plantillas motion graphics | gratis para individuos y empresas ≤3 personas; empresa ≥4 paga | B | ya está en el proyecto; vigilar si crece el equipo |
| LTX-Video / LTX-2 | vídeo generativo | licencia propia de pesos abiertos (restricciones de distribución/servicio) | B | solo vía Kaggle/GPU; leer LICENSE antes de vender |
| Wan 2.2 | vídeo generativo | Apache-2.0 | A (requiere GPU) | ruta Kaggle, sin ejecutar |

## Hallazgo pendiente
Los modelos de texto por defecto del router IA (Groq `qwen/qwen3-32b`, NVIDIA `meta/llama-3.3-70b-instruct`, OpenRouter `:free`) devuelven 404/410; SambaNova pide pago (402). No se tocó.

## Respaldos en la carpeta del proyecto
`Respaldo antes de v11.1.zip`, `Respaldo antes de v11.1 (extra).zip`, `Respaldo antes de v11.2.zip`.
