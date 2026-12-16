# Estado de los motores — v14.3 (11-dic-2026)

Presupuesto: 0 USD. `VF_ALLOW_PAID_VIDEO_ENGINES=0` sin cambiar. No se tocó el `.env`.

## Estados

| Estado | Qué significa |
|---|---|
| Registrado | Aparece en el catálogo. |
| Configurado | Tiene lo que necesita. |
| Conectado | Responde a una consulta que no genera nada. |
| Operativo | El Gateway lo puede usar en una producción. |
| Generación validada | Produjo un vídeo real, comprobado. |

## Motores gratuitos

| Motor | Vía | Estado | Evidencia |
|---|---|---|---|
| **Wan 2.2 I2V (imagen→vídeo)** + fotograma FLUX | Space ZeroGPU de Hugging Face | **Generación validada** (desde tu navegador) | MP4 real de 480×832 y 3 s, generado en 36 s |
| **LTX-Video 0.9.8 distilled** (texto e imagen→vídeo) | Space oficial de Lightricks | **Generación validada** (desde tu navegador) | MP4 real de 448×768 y 1,9 s, generado en 7 s |
| **FLUX.1-schnell** (imagen) | Space oficial de Black Forest Labs | **Generación validada** (desde tu navegador) | Imagen real de 576×1024 en 6 s |
| CogVideoX-5B | Space oficial de Zhipu | Conectado (API leída) | Sin generación: la cuota anónima ya estaba agotada |
| AnimateDiff-Lightning | Space oficial de ByteDance | Conectado (API leída) | Sin generación: igual |
| FFmpeg local, archivo, 2.5D y tarjetas | Tu PC | Operativo | Ya validado antes |
| Cloudflare FLUX (imagen) | API con cupo gratis | Operativo si hay credenciales | Ya validado antes |
| Música real (Openverse) | Web | Conectado (v14.2) | Simulado; falta la primera prueba real |

**Falta la prueba dentro del Gateway.** Las generaciones reales salieron desde tu navegador. Falta que el Gateway, reiniciado con esta versión, produzca un vídeo completo con ellos: es la primera prueba que hay que hacer.

**Cuota:** ZeroGPU da una cuota diaria gratuita de GPU. Con `HUGGINGFACE_API_KEYS`, ya presente en tu `.env`, se usa la cuota de tu cuenta. Si se agota, ese Space queda en espera 20 minutos y la escena pasa a imagen IA o a vídeo de archivo. Nunca cobra.

## Qué impedía usar los motores (y está corregido)

1. **Ningún motor gratuito de vídeo IA tenía una ruta utilizable.** Las rutas gratis del catálogo eran ComfyUI o una GPU propia, y no hay GPU. La ruta de Hugging Face estaba marcada como de pago, sin adaptador. Ahora existe `hf_space` con cuatro Spaces reales.
2. **Los motores directos de la v14.1 nunca terminaban un trabajo.** Kling, Runway, Luma, Veo, MiniMax, PixVerse, Vidu y Krea enviaban el trabajo, pero el bucle de consulta de estado solo conocía una lista fija de proveedores. Ahora se consulta cualquier motor registrado. Siguen bloqueados por el gasto.
3. **El Director ignoraba las especialidades** porque los prompts del storyboard están en inglés y las reglas solo entendían español. Ahora entienden los dos idiomas.
4. **Porcentajes forzados:** ninguna modalidad podía pasar del 60 % y las tarjetas del 20 %. Se quitaron. Solo quedan los topes de cuota gratuita por vídeo: 4 escenas de vídeo IA, 8 de imagen IA y 8 de archivo.
5. **Sin Cloudflare no había imagen IA.** Ahora se usa FLUX.1-schnell gratis como respaldo.
6. **Clips IA más cortos que la escena** se repetían en bucle, con un salto visible. Ahora van a cámara lenta suave hasta ×2,2.

## Cómo elige ahora el Director Visual cada escena

| Lo que dice la escena | Modalidad | Escalera si falla |
|---|---|---|
| Movimiento o acción (cohete, explosión, baile…), fantasía o ciencia ficción | **Vídeo IA** | vídeo IA → imagen IA → archivo → tarjeta |
| Personas, lugares o naturaleza reales | **Vídeo de archivo** | archivo → vídeo IA → imagen IA → tarjeta |
| Idea abstracta o emoción | **Imagen IA animada (2.5D)** | imagen IA → vídeo IA → archivo → tarjeta |
| Cifras o datos | **Tarjeta** | — |

Dentro del vídeo IA, el motor se elige por especialidad, calidad y estado real. Normalmente Wan 2.2 va primero (mejor calidad) y LTX-Video después (más rápido). Se descartan los motores que no admiten el formato (CogVideoX solo es horizontal) y los que están en espera por cuota.

Cada escena dice en «De dónde salió cada escena» qué motor la hizo y por qué cambió, si cambió.

**Selección manual:** en Recursos → Vídeo IA aparecen «Hugging Face Spaces (GPU gratis)» y sus cuatro modelos.

## Pendiente

- **Prueba real dentro del Gateway:** reiniciar con el .bat y crear un vídeo en Modo fácil.
- CogVideoX y AnimateDiff: generación real sin comprobar.
- Motores de pago (Kling, Runway, Veo…): conectados y bloqueados. Necesitan tu autorización, el motor y un tope.
- El adaptador antiguo «huggingface» (FLUX por Inference más zoom) queda solo para uso manual: no es vídeo generativo.
- Kaggle: sigue siendo manual (cuaderno), en «Modo avanzado».

## Archivos

- **Nuevos:**
  - `video-catalog/adapters/hf-space.ts`
  - `video-catalog/hf-space.test.ts`
- **Cambiados en `video-catalog/`:**
  - `types.ts`, `catalog-data.ts`, `director.ts` y `registry.ts`
- **Cambiados en `core/` y `routes/`:**
  - `core/spend-guard.ts`
  - `routes/engines.ts`, `routes/render.ts` y `routes/director.ts`
- **Cambiados en `render/`:**
  - `router.ts`, `director.ts`, `scene-media.ts` y `ffmpeg-local.ts`
  - pruebas del Director: `director-mix.test.ts` y `director.test.ts`
- **Otros:**
  - `engines/inventory.ts`
  - `package.json`
  - Studio: `components/resources/VideoAiTab.tsx`

**Respaldo:** `Respaldo antes de v14.3 (motores gratis HF).zip`.

**Pruebas (Linux):**
- Suite del Gateway: 123 de 124. Falla solo la de siempre, que necesita cdn.pixabay.com.
- Después de los últimos cambios repetí las 52 pruebas afectadas y pasan todas.
- Studio: 44 de 44. `tsc` sin errores.
