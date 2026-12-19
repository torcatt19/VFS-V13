# Calidad gratuita Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que los vídeos verticales de VFS muestren en cada frase una imagen que la cuente y tengan ritmo, sonido y color de nivel profesional, solo con recursos gratuitos.

**Architecture:** Todo mejora piezas existentes del camino `produce-local` con `finishPreset: 'social_pro'`. La IA con visión (Gemini gratis) pasa a elegir el clip mirando miniaturas antes de descargarlo. El resto son mejoras deterministas del montaje, con respaldo al comportamiento de hoy.

**Tech Stack:** TypeScript NodeNext ESM, Fastify, FFmpeg 9.1, `node --test` con tsx, Gemini/Groq por HTTP.

**Spec:** `docs/superpowers/specs/2026-12-18-calidad-gratuita-design.md`

## Global Constraints

- Sin pantallas, modos ni apartados nuevos. Solo recursos gratuitos: nunca se activa un motor de pago.
- Todo lo nuevo se activa solo con `finishPreset: 'social_pro'`, salvo la Tarea 1 (proveedores). Sin el preset, el grafo de FFmpeg es idéntico byte a byte (`framing.test.ts`).
- Si un recurso falta, agota su cupo o falla, se usa exactamente lo de hoy. Nada de esto puede tumbar un render.
- Archivos con cambios sin commitear del dueño: copia previa en `viral-factory-gateway/backups/<archivo>.antes-calidad-20261218`, edición mínima, conservar BOM y CRLF, NO commitear. Son: `render.ts`, `ffmpeg-local.ts`, `router.ts`, `director-agent.ts` y su test, `agent-runtime.ts`, `character-overlay-bridge.ts`, `free-tools.ts`, `video-gen-adapter.ts`, `scene-media.ts`, `package.json`.
- Archivos limpios y nuevos: commit por ruta. Nunca `git add -A`, stash ni revert. Nunca leer, imprimir ni tocar `.env`.
- No detener ni reiniciar el Gateway del dueño (:8787). Las pruebas reales usan :8799 con `TEMP` propio.
- `tsc` del Gateway con 0 errores; Studio en 21 (línea base). Ninguna prueba nueva en rojo fuera de las 11 ya conocidas (lista en `task-19-report.md`).
- Las pruebas se lanzan con `node scripts/run-tests.mjs <archivos>`, que aísla y borra los temporales. Añade los archivos de prueba nuevos al script `test` de `package.json`.

## Review Focus

1. **Miniaturas que no cargan** (404, WebP, SVG, vacías): se omiten; con menos de 2 válidas no se llama a la visión y vale el orden de hoy. Test en la Tarea 2.
2. **La visión dice que ninguna miniatura sirve:** se prueba la siguiente búsqueda del Director; si tampoco, el orden de hoy con nota «relevancia baja». Test en la Tarea 2.
3. **Cupo de Gemini agotado a mitad del vídeo:** las escenas restantes siguen sin esperar y sin gastar el cupo del Inspector (Groq). Test en la Tarea 2.
4. **Una sola escena muy corta (< 1,5 s), o voz sin tiempos por palabra:** no hay acercamiento ni efecto, y no hay error. Tests en las Tareas 4 y 5.
5. **Mejora local lenta o bloqueada** (Real-ESRGAN, RIFE): se corta por tiempo y se usa el original. Test en la Tarea 3.

---

### Task 1: Gemini gratis como primera IA con visión

**Files:** Modify `src/engines/ai/router.ts` (dueño), `src/engines/agents/agent-llm.ts`, `src/engines/agents/types.ts`. Test: `src/engines/ai/router-vision.test.ts`, `src/engines/agents/agent-llm.test.ts`.

**Interfaces — Produces:** `AgentLlm.json` acepta `providers?: string[]`, que limita y ordena los proveedores de esa llamada. `AgentLlm.canUse?(provider: string, withImages: boolean): boolean`.

Decisiones:
- `PROVIDER_FALLBACK_MODELS.gemini = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest']`; `gemini-2.5-flash` y `gemini-2.0-flash` pasan a `RETIRED_MODEL_SLUGS`. Los tres primeros también en `VISION_MODELS.gemini`. Comprobado el 2026-12-18 con la clave del dueño: los 2.5 devuelven 404.
- Orden con imágenes: `gemini, groq, openrouter`. Orden de texto: sin cambios (`groq, cloudflare, openrouter`), con `gemini` al final. `VF_AGENT_PROVIDERS` manda en texto; con imágenes filtra, y si no está definido vale el orden de imágenes.
- `vision()` es verdadero si está configurado cualquiera de los tres.

- [ ] Tests primero: `visión: gemini va antes que groq`, `visión: si gemini falla, sigue groq`, `providers limita la llamada: con ['gemini'] no se toca groq`, `los modelos gemini retirados no se intentan`.
- [ ] Verlos fallar, implementar, verlos pasar; `inspector-agent`, `preflight-qc` y `agents-inspect` siguen en verde.
- [ ] Commit por ruta de lo limpio: `feat(ia): Gemini gratis como primera vision`.

### Task 2: Elegir cada clip mirándolo

**Files:** Create `src/engines/render/visual-picker.ts` y `visual-picker.test.ts`. Modify `director-agent.ts` (+test), `scene-media.ts` (campo `queries`), `render.ts`. Test de ruta: `src/routes/stock-relevance-route.test.ts`.

**Interfaces:**
- Consumes: `json({ providers: ['gemini'] })` de la Tarea 1 y `createMosaic` (`media-probe.ts`).
- Produces:
```ts
export interface PickCandidate { id: string; previewUrl: string; title: string }
export interface VisualPick { id: string | null; score: number; reason: string; checked: string[] }
/** null = no se pudo mirar (sin Gemini, sin cupo, < 2 miniaturas): el llamador sigue con su orden. id null = ninguna sirve. */
export async function pickByLooking(deps: { llm: AgentLlm; fetchImage: (url: string) => Promise<Buffer>; toJpeg: (b: Buffer) => Promise<Buffer>; timeoutMs?: number }, narration: string, candidates: PickCandidate[]): Promise<VisualPick | null>
```
- `DirectorScenePlan.stockQueries: string[]` (1-3, inglés) y `SceneMediaSpec.queries?: string[]`. `stockQuery` y `query` siguen existiendo y son la primera.

Decisiones:
- El Director devuelve `stockQueries` con 3 búsquedas distintas: literal, otra forma de mostrar la acción, y detalle o primer plano. Si la IA solo da `stockQuery`, la lista es `[stockQuery]`.
- Por escena: hasta 4 candidatos, los mejores de `selectStock`, ya sin lista negra. Una llamada con las 4 miniaturas, `providers: ['gemini']`, 12 s.
- Pregunta: «¿qué panel cuenta esta frase a alguien que la oye?». Respuesta `{"best":1-4|0,"score":0-100,"reason":"…"}`. Se acepta con `score >= 60`. Debe rechazar animales, objetos o lugares que solo comparten una palabra con la frase.
- Si ninguna sirve, se repite con `queries[1]` y luego `queries[2]`: máximo 3 llamadas por escena y 24 por vídeo. Tras 2 respuestas `null` seguidas no se vuelve a llamar en ese vídeo.
- El clip elegido pasa al primer puesto de `pool`; la descarga y sus reintentos no cambian. El informe de la escena gana `visualPick: { score, reason, query }`.
- Las miniaturas se descargan con `mediaEngine.fetchProxiedAsset` (protección SSRF existente), 5 s y 3 MB como máximo, en paralelo dentro de la escena.
- El re-resolve de la preflight usa el mismo camino.

- [ ] Tests de `pickByLooking`: elige el panel indicado; `best: 0` → `id: null`; `score` 59 → `id: null`; 1 miniatura válida → `null` sin llamar; una miniatura rota se omite y los números siguen casando con su id; `json` → `null` devuelve `null`.
- [ ] Test del Director: `stockQueries` se recorta a 3, quita vacías y duplicadas, y cae a `[stockQuery]`.
- [ ] Test de ruta: con visión simulada que rechaza un perro bebiendo y acepta un vaso de agua de la segunda búsqueda, `sceneSources[0].credit` es el del vaso y `visualPick.query` es `queries[1]`. Sin visión, el resultado es el de hoy. Sin preset, 0 llamadas.
- [ ] Implementar, ver todo en verde y commit por ruta de los archivos limpios.

### Task 3: Nitidez, fluidez y color común

**Files:** Modify `render.ts` (`saveRemoteAsset`), `ffmpeg-local.ts` (composición final), `.gitignore`. Test: `social-finish.test.ts`, `src/routes/stock-relevance-route.test.ts`.

**Interfaces — Consumes:** `enhanceAsset(...)` y `colorGradeFilter()` de `free-tools.ts`, ya existentes.

Decisiones:
- `saveRemoteAsset(item, sceneSec)` llama a `enhanceAsset` solo con `social_pro`, con un tope de 90 s por recurso y 240 s por vídeo. Al vencer, se usa el original. `applied` va al informe de la escena como `enhanced: string[]`.
- `colorGradeFilter()` se añade una sola vez, sobre el vídeo ya unido, antes del personaje y de `ass`. Personaje y subtítulos conservan su color.
- `.gitignore` (si está limpio): `tools/pyenv/`, `tools/realesrgan/`, `tools/rife/`, `tools/rembg-models/`.

- [ ] Tests: `args social_pro: la corrección de color va antes del personaje y de ass`; `VF_COLOR_GRADE=off la quita`; `sin preset no aparece`; `una mejora que no termina se corta y se usa el original` (dependencia inyectable con tope de 50 ms).
- [ ] Implementar, verde y commit por ruta de lo limpio.

### Task 4: Montaje con golpe

**Files:** Create `src/engines/render/social-beats.ts` y su test. Modify `ffmpeg-local.ts`, `render.ts`. Test: `social-finish.test.ts`.

**Interfaces — Produces:**
```ts
export interface Beat { sceneIndex: number; atSec: number; word: string }
/** Como máximo 1 por escena: la palabra con más peso (cifras, luego la más larga que no sea vacía), nunca en los primeros 0,4 s ni los últimos 0,6 s. */
export function keywordBeats(words: Array<{ w: string; start: number; end: number }>, scenes: Array<{ durationSec: number }>): Beat[]
```

Decisiones:
- **Acercamiento:** escala 1 → 1,12 en 0,15 s en cada `Beat`, mantenida hasta el corte siguiente. No en escenas `text`, `image` ni `blender`, ni de menos de 1,5 s.
- **Efectos:** `whoosh` suave (volumen 0,22) en los cortes entre escenas sin efecto propio y `pop` (0,18) en los acercamientos. Máximo 20 en total y separación mínima de 0,35 s. Los efectos elegidos por el Productor tienen prioridad.
- **Dos tomas:** si una escena dura más de 4,2 s y quedó otro candidato aprobado por `selectStock` con 35 o más, el segundo plano usa ese clip. Si no, el otro encuadre de hoy. `ExportProjectPayload.scenes[].altUrl?: string`.
- **Segundo 0:** la primera escena no lleva fundido de entrada de vídeo, y su primer plano dura como máximo 2,5 s.

- [ ] Tests: `keywordBeats` (cifra gana, respeta márgenes, vacío sin palabras), efectos sin solaparse y con tope 20, `altUrl` en el segundo plano, primer plano ≤ 2,5 s, duración total intacta (±0,05 s) y un render real de 3 escenas.
- [ ] Implementar, verde y commit por ruta de lo limpio.

### Task 5: Voz y subtítulos finos

**Files:** Modify `tts-engine.ts`, `render.ts`, `ffmpeg-local.ts`, `script-polish.ts`. Create `src/engines/render/word-timing.ts` y su test.

**Interfaces — Produces:**
```ts
/** Casa las palabras de Whisper con el guion: conserva la ortografía del guion y toma los tiempos de Whisper. null si casa menos del 80 %. */
export function alignWords(script: string, heard: Array<{ w: string; start: number; end: number }>): Array<{ w: string; start: number; end: number }> | null
```

Decisiones:
- **Edge ya da tiempos exactos por palabra.** Whisper (`aiEngine.transcribe`, Groq) solo se usa si los tiempos son estimados. `TtsResult` gana `wordsEstimated?: boolean`. Tope de 20 s; si falla o `alignWords` da `null`, se quedan los estimados.
- **Velocidad:** con `social_pro` y sin `voiceRate` pedido, Edge usa 1,08. El servicio gratuito de Edge no admite `<emphasis>`, así que el énfasis de las palabras clave va en los subtítulos.
- **Palabra clave:** la de `keywordBeats` sale en verde `&H0055E07A` y al 118 %; el resto de palabras activas, como hoy.
- **Guion:** el prompt de `polishScript` pide gancho en los primeros 2 s, frases de 8 a 12 palabras, un giro a mitad («pero…», «lo curioso es…») y cierre con acción. Con `targetSec` ausente, el objetivo se limita a 25-40 s, sin bajar del mínimo de contenido ya existente.

- [ ] Tests: `alignWords` (ortografía del guion, «2»/«dos», null al 70 %), Whisper no se llama con tiempos exactos, se llama con estimados, fallo → estimados; velocidad 1,08 solo con preset y sin petición; color de palabra clave solo con preset.
- [ ] Implementar, verde y commit por ruta de lo limpio.

### Task 6: El personaje nunca tapa lo importante

**Files:** Modify `preflight-qc.ts`, `character-overlay-bridge.ts`, `render.ts`. Test: `preflight-qc.test.ts`, `character-plan.test.ts`.

**Interfaces — Produces:** `PreflightSceneResult.freeSide?: 'left' | 'right' | 'none'`. `planCharacterOverlays(..., sides?: Array<'left' | 'right' | 'none' | undefined>)`: nuevo parámetro final.

Decisiones:
- El prompt de la preflight pide además `"freeSide"`: en qué tercio lateral cabe un personaje sin tapar caras, manos, el objeto principal ni texto. `none` si en ninguno.
- `none` → sin personaje en esa escena. `left` o `right` → manda sobre el lado planificado. Sin dato → como hoy.
- Las escenas sustituidas que no se miraron por el tope de llamadas dejan de puntuar 100: `score: 60`, `visionChecked: false` y nota «sin mirar». Con Gemini disponible, el tope sube de 4 a 10 llamadas.

- [ ] Tests: `freeSide` válido, ausente e inválido; `none` quita el overlay; `left` lo mueve; escena sustituida sin mirar → 60 y nota.
- [ ] Implementar, verde y commit por ruta de lo limpio.

### Task 7: Vídeo IA gratis solo donde importa

**Files:** Create `src/engines/render/ai-scene-budget.ts` y su test. Modify `render.ts`.

**Interfaces — Produces:**
```ts
/** Índices de las escenas con derecho a vídeo IA gratis: la primera, la última y la del medio pedida por el Director. Máximo 3. */
export function keyAiScenes(specs: Array<{ kind: string }>, max?: number): Set<number>
```

Decisiones:
- Con `social_pro` y sin presupuesto de pago, solo las escenas de `keyAiScenes` prueban motores gratuitos. Las demás pedidas como `ai` siguen directas por vídeo de archivo.
- Tope de 120 s por escena IA y 240 s por vídeo, en lugar de 900 s por motor. Un motor que falla no se vuelve a probar en ese vídeo.
- Con presupuesto de pago pedido por el usuario, sin cambios.

- [ ] Tests: `keyAiScenes` (0, 1, 2 y 8 escenas), motor lento cortado por tiempo con crédito devuelto, motor fallido no repetido, escena no clave va a stock.
- [ ] Implementar, verde y commit por ruta de lo limpio.

### Task 8: Comprobación con vídeos reales

**Files:** Create `viral-factory-gateway/scripts/medir-videos.mjs`. Modify `ARCHITECTURE.md`. Evidencia en `data/calidad-gratuita-20261218/`.

- Texto fijo de la cafetería (`task-19-report.md`), 9:16, modo fácil y Modo IA, 2 veces cada uno.
- `medir-videos.mjs <carpeta>` imprime por vídeo: nota del Inspector y si usó IA, nota visual por escena, planos con borde borroso, duración media de plano, LUFS, escenas casi negras, escenas de texto sin dibujo y tiempo total.
- **Aprobado si**, en los 4 vídeos: Inspector con IA ≥ 70, 0 bordes borrosos, 0 escenas negras, LUFS −14 ±0,7, plano medio ≤ 3,5 s y ninguna imagen ajena a la frase al mirar los fotogramas.
- [ ] Ejecutar, corregir lo que falle, suite completa del Gateway y del Studio, ambos `tsc`, documentación y revisión final.
