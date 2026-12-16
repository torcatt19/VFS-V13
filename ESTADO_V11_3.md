# Viral Factory Studio — estado real v11.3 (10-dic-2026)

Niveles: **Integrado** = código instalado en tu carpeta · **Probado** = pruebas ejecutadas en el servidor de Claude (Linux) · **Validado** = funcionando en tu PC con resultado real.

| Punto | Estado |
|---|---|
| Cloudflare y demás proveedores | Conservados. `.env` intacto (3073 bytes, sin tocar desde la configuración de Cloudflare). |
| Bloqueo `json2video-cdn1.s3.amazonaws.com` | Integrado + probado. Autorización EXACTA de ese host, solo HTTPS, sin puerto y solo rutas `/clients/<id>/renders/<archivo>`; el resto de `*.amazonaws.com` sigue bloqueado. Procedencia: la URL salió de un render de JSON2Video de tu proyecto (job_render_132fe26441a6) y coincide con el patrón documentado por JSON2Video. Validado: pendiente de reiniciar y reexportar ese proyecto. |
| Gateway y Studio | Gateway en marcha con v11.1 compilada (proveedor de imagen `cloudflare_flux_2_klein_4b`). Studio sirve en :3000. v11.2/v11.3 se activan al reiniciar. |
| Instalación en Windows | Verificada archivo a archivo (hash): v11.1 y v11.2 idénticas a lo entregado; `.env`, Bridge, `data`, `node_modules` sin tocar. Respaldos: `Respaldo antes de v11.1.zip`, `(extra)`, `v11.2`, `v11.3`. |
| Control de calidad de imagen + encaje con fondo difuminado | Integrado + probado con imágenes FLUX reales de tu PC (nitidez 4,4 → ~115). |
| Corrección tonal automática (imágenes muy oscuras o lavadas) | Integrado + probado (lógica). |
| Depth Anything V2 Small (Apache-2.0) + onnxruntime-node (MIT) | Integrado (`tools/depth`, `depth-estimator.ts`). Probado SOLO con un modelo sintético (tubería onnxruntime → mapa PNG). El modelo real no se pudo descargar en el servidor de Claude → **no validado**. Se valida con «Instalar profundidad 2.5D.bat», que hace una prueba real en tu CPU. |
| OpenTimelineIO (Apache-2.0) | Integrado + probado: `GET /v1/render/jobs/:id/timeline.otio` y botón «Exportar a editor (.otio)» en el panel de creación avanzada. Validado con la biblioteca oficial `opentimelineio` 0.18.1. Sin dependencias nuevas. |
| Audio (loudnorm, compresión, ducking), transiciones xfade | Ya existían en `ffmpeg-local.ts`; no se duplicaron. |
| Director de arte IA / FLUX.2 klein / regeneración por calidad | Integrado. **No probado con Cloudflare real** (sin autorización para gastar cuota). |
| Remotion | No instalado en el proyecto (solo hay un esquema «remotion-compatible»). No integrado en este bloque. |
| MoviePy / VapourSynth | Evaluados: duplican lo que FFmpeg ya hace y añaden Python. No integrados. |
| ComfyUI / LTX-Video / Wan 2.2 | Siguen detrás del adaptador de GPU remota existente. No activado: no hay GPU. |

Pruebas automáticas del Gateway: 82/83 (la que falla necesita descargar de cdn.pixabay.com, bloqueado en el servidor de Claude). `tsc` del Studio: sin errores.
