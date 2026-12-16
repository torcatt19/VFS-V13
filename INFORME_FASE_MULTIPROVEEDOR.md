# Viral Factory Studio — Fase multiproveedor (bloque 1) · 11-dic-2026

Presupuesto: **0 USD**. No se hizo ninguna llamada de autenticación ni de generación a ningún proveedor. Las pruebas usan
servidores y respuestas **simulados**.

## 1. Control de gasto en el backend (nuevo, `src/core/spend-guard.ts`)
- Punto único: `createVideoGenerationJob` del Gateway, por donde pasan `/v1/render/video`, la comparación de motores y «auto».
- Un motor de pago solo se ejecuta con **dos llaves**: `VF_ALLOW_PAID_VIDEO_ENGINES=1` en `.env` **y** `costApproval {provider, maxUsd}`
  en esa petición, con tope ≥ coste estimado. Coste desconocido → bloqueado. Respuesta `402 PAID_BLOCKED` con el motivo; créditos devueltos.
- «auto» y el respaldo (fallback) **nunca** caen en un motor de pago no aprobado. Si la persona eligió un motor concreto y está
  bloqueado, el trabajo se detiene y se explica (no se sustituye en silencio).
- `VFS_VIDEO_REQUIRE_COST_CHECK=false` se ignora; `VFS_VIDEO_ALLOW_PROVIDER_FALLBACK=false` desactiva el respaldo.
- Exportación en la nube (Shotstack, de pago): solo con el interruptor global; si no, FFmpeg local gratis.
- Cada decisión queda en el registro del trabajo («GEO/gasto: …»).
- Studio: la ventana de confirmación de coste ahora envía la aprobación; extensión: pide confirmación y envía tope de 1 USD.
- Motivo: el 10-dic se ejecutaron trabajos JSON2Video (de pago) desde el panel «Gateway» de la extensión sin confirmación.

## 2. Matriz de proveedores (`/v1/engines/providers` y Studio › Catálogo de motores)
| Proveedor | Documentación oficial | Cómo lo usa VFS | Clave en tu .env | Autenticado | Generación real |
|---|---|---|---|---|---|
| Kling AI | kling.ai/document-api | vía Apiframe/fal (directo pendiente: JWT AccessKey+SecretKey) | sí (KLING_API_KEYS) | no | no |
| Runway | docs.dev.runwayml.com | vía Apiframe | sí | no | no |
| Luma | docs.lumalabs.ai | vía Apiframe/fal | sí | no | no |
| Google Veo | Gemini API (developers.googleblog.com) | vía Apiframe/fal | sí | no | no |
| MiniMax/Hailuo | platform.minimax.io | vía Replicate/fal | sí | no | no |
| Pika | API oficial servida por fal (blog.fal.ai) | vía fal (PIKA_API_KEYS no sirve) | vacía | no | no |
| Wan 2.2 | github.com/Wan-Video/Wan2.2 (Apache-2.0) | ComfyUI / GPU propia | sí | no | no |
| HunyuanVideo | github.com/Tencent-Hunyuan/HunyuanVideo (licencia Tencent) | ComfyUI / GPU propia | sí | no | no |
| PixVerse | docs.platform.pixverse.ai | sin adaptador | sí | no | no |
| Vidu | platform.vidu.com/docs | sin adaptador | sí | no | no |
| Krea | docs.krea.ai | sin adaptador | sí | no | no |
| fal / Replicate / WaveSpeed / Apiframe | — | adaptadores existentes | sí (nombres *_VIDEO_API_KEYS ahora reconocidos) | no | no |
| ComfyUI | github.com/comfyanonymous/ComfyUI (GPL-3.0) | adaptador existente | — | — | solo simulado |

«Clave sí» = el nombre existe con valor; **no** significa que funcione. Todos los de pago: **bloqueados** (0 USD).

## 3. Repositorios pedidos
| Repositorio | Licencia | Requisitos | Decisión |
|---|---|---|---|
| HunyuanVideo | Tencent Hunyuan (propia; revisar LICENSE) | ≥45 GB VRAM (544p), ≥60 GB (720p) | Conectable vía ComfyUI en GPU externa. No ejecutable en GT 710. |
| Wan 2.2 | Apache-2.0 | TI2V-5B ≥24 GB; A14B ≥80 GB | Igual: ComfyUI en GPU externa. |
| ComfyUI | GPL-3.0 | GPU para vídeo | Adaptador ya existente (`/prompt`, `/history`, `/view`). Sin servidor real no se valida. |
| mmagic | Apache-2.0 | PyTorch + MMCV; última versión dic-2023 | **No integrado**: dependencias pesadas, Windows sin soporte declarado y poco mantenimiento; la mejora de nitidez ya se cubre con FFmpeg + imágenes a 1536 px. |
| stickman-video-director | MIT | Es una «skill» para agentes de código (Claude Code/Codex), no una librería; su motor A usa créditos de vídeo de pago | **No integrado** como dependencia. |
| archive.org (claves S3) | — | Las claves S3 sirven para **subir/publicar** en Internet Archive | **No se usan** (publicar es público). Sí se integró la **búsqueda** pública de vídeo real en Internet Archive (sin clave ni cupo), filtrando licencias comerciales (dominio público, CC0, CC BY, CC BY-SA). |

## 4. Pruebas (servidor de pruebas, Linux)
- Control de gasto: 5 pruebas (bloqueo 402 sin llamar al proveedor, créditos devueltos, auto/fallback solo gratis, aprobación registrada,
  matriz sin valores, `VFS_VIDEO_REQUIRE_COST_CHECK=false` ignorado).
- Internet Archive: 3 pruebas (licencias, URLs, integración con fetch simulado).
- Suite completa del Gateway y del Studio: ver resultado en el informe del chat.

## 5. Pendiente / limitaciones
- `.env` actual incompleto (solo sección 06): ver `PLANTILLA_ENV_RESTAURAR.txt`. No reiniciar el Gateway hasta restaurarlo.
- Adaptadores directos de Kling, Runway, Luma, Veo, MiniMax, PixVerse, Vidu y Krea: no implementados en este bloque
  (sin presupuesto no se pueden validar; hoy se accede a varios vía agregadores).
- Plantillas de flujo ComfyUI para Wan 2.2 / HunyuanVideo: no se inventaron; deben exportarse desde ComfyUI («Save (API)»).
