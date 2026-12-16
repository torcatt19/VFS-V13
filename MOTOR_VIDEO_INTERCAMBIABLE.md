# Motor audiovisual intercambiable — diseño sobre la infraestructura existente

**Estado:** el motor audiovisual **NO está declarado funcional**. Hay montaje real (FFmpeg) y un conector para motores generativos probado solo contra un servidor simulado. Criterio de cierre (tuyo): ver un vídeo real generado a partir de una descripción.

## 1. Hardware de partida (declarado por el usuario)
NVIDIA GeForce GT 710 (2 GiB) + Intel HD Graphics 4600. **Ningún modelo moderno de generación de vídeo cabe ni rinde en este PC.** La arquitectura no depende de ello: el PC hace montaje, audio, subtítulos, QC y orquestación; la generación visual es un motor enchufable.

## 2. Mapa de reutilización (qué existe / se reutiliza / se integró / falta)

| Etapa | Existe y se reutiliza | Integración hecha en esta entrega | Falta de verdad |
|---|---|---|---|
| Planificación de escenas | M2 `/v1/pipeline/concept`, desglose de `produce-auto` | — | Scene Planner con plano, personaje, continuidad |
| Generación visual | `VideoGenerationProviderAdapter` + `RenderEngine` (trabajos, créditos, idempotencia, polling, assets): json2video, apiframe, replicate, huggingface, ffmpeg_local | **`remote_gpu`**: mismo contrato, opt-in por `REMOTE_GPU_URL`; cambia el motor sin tocar Studio, rutas ni trabajos | Un servidor real detrás (nube gratuita o GPU alquilada) y su modelo |
| Movimiento | Ken Burns / `motion` en export; clips de stock (M3) | — | Movimiento generado, no sintético |
| Continuidad | `styleAnchor` (texto) | El conector envía `imageBase64` (último fotograma) si la escena trae imagen subida | Encadenado de planos (último fotograma → siguiente), referencias de personaje |
| Audio | `TtsEngine` (Edge/Windows/…), SFX, música, ducking | — | Voz/música generadas con control de estilo |
| Montaje y exportación | `/v1/render/export`, `export-validator`, FFmpeg local (xfade, ASS, mezcla) | **P-17**: el Studio sube los recursos locales antes de exportar (el proyecto de ejemplo ya exporta) | — |
| Control de calidad | Validador previo a la exportación | **`clip-qc.ts`**: FFprobe + FFmpeg (`blackdetect`, `freezedetect`, `signalstats`) → `result.qc` y log del trabajo; detecta negro/liso/congelado/corto/ilegible | No distingue zoom sobre imagen fija de movimiento real (prueba `todo`); no mide calidad estética |
| Agentes | Bridge: roles, RBAC, tareas, mensajería, aprobaciones, auditoría encadenada | — | Runtime de agentes (P-19) y monitor |
| Infraestructura | Node, FFmpeg/FFprobe, Gateway, Bridge, persistencia, proyectos | Se reutilizan; **sin sistemas paralelos** | — |

## 3. Niveles de motor según recursos (sin gasto obligatorio)

| Nivel | Qué es | Coste | Estado |
|---|---|---|---|
| 0 — Este PC | FFmpeg: montaje, audio, subtítulos, QC | 0 | Funciona (montaje de imágenes/clips; no genera movimiento) |
| 0b — Metraje real gratuito | `produce-auto` con claves **gratuitas** de bancos de vídeo (M3) → clips con movimiento real, ensamblados por escena | 0 (claves gratuitas; decisión tuya) | Código existe; **no se probó** (sin claves). Es *recuperación de metraje*, no generación |
| 1 — GPU remota gratuita/temporal | Cuaderno gratuito (Colab/Kaggle) o equipo ajeno con GPU, expuesto por túnel, sirviendo un modelo abierto vía el protocolo de §4 | 0, **sin verificar** límites ni términos de uso de esos servicios para este fin | Conector listo; **servidor y modelo no existen aún** |
| 2 — GPU alquilada | Instancia por horas con modelo abierto (p. ej. Wan 2.x / CogVideoX) | De pago: requiere tu autorización y D8 (presupuesto) | Mismo conector |
| 3 — APIs de pago | Replicate / Apiframe / json2video (ya integradas) | De pago | Código existe; sin claves, nunca llamado |

No se descargó ningún modelo ni se ejecutó nada pesado. Capacidad de los modelos y licencias: ver `ESTADO_REAL_VFS.md` (fuentes citadas; las licencias de cada uno hay que revisarlas antes de uso comercial).

## 4. Protocolo del conector `remote_gpu` (HTTP/JSON)
```
POST   {REMOTE_GPU_URL}/v1/videos        {prompt, negativePrompt, styleAnchor, aspectRatio, durationSec, fps, imageBase64?}
                                         -> {id, status?, queuePosition?}
GET    {REMOTE_GPU_URL}/v1/videos/{id}   -> {status: queued|processing|completed|failed, progress?, videoUrl?, error?}
DELETE {REMOTE_GPU_URL}/v1/videos/{id}
```
Seguridad: `https` obligatorio (http solo localhost o red privada); sin credenciales en la URL; token solo en `Authorization` (`REMOTE_GPU_TOKEN`, nunca en trabajos ni respuestas); `videoUrl` solo del **mismo origen**; descarga limitada a 300 MB y a `video/*`. Sin `REMOTE_GPU_URL` el conector no existe y el comportamiento es el anterior. Con la GPU remota configurada, `auto` la prefiere (el Gateway no cobra por llamada; **el coste real lo fija tu servidor**).

Cambiar de motor = cambiar `provider`/`model` o la variable de entorno. No hay que reconstruir el Studio.

## 5. Siguientes pasos (en orden; los marcados * necesitan tu autorización)
1. *Servidor de referencia* para el protocolo (plantilla que envuelva un modelo abierto pequeño) para ejecutar en un cuaderno gratuito, **no en tu PC**. No se ejecutará nada sin tu aprobación.
2. Encadenado de continuidad: usar el último fotograma validado por QC como `imageBase64` del plano siguiente.
3. QC nivel 1: compensación de movimiento global para marcar zoom sobre imagen fija.
4. Scene Planner sobre M2 (plano, personaje, continuidad) como campos del proyecto, sin cambiar rutas existentes.
5. Runtime de agentes v0 sobre las herramientas del Bridge (adaptador de modelo intercambiable; guion para pruebas).
