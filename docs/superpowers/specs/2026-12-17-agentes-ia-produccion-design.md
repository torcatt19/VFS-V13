# Equipo de agentes IA para producción de vídeo — Diseño

Fecha: 2026-12-17 · Proyecto: Viral Studio Factory (Gateway :8787 + Web Studio :3000 + extensión)

## 1. Intención y porqué

El dueño del proyecto quiere que Viral Studio Factory genere **el mejor vídeo posible**. Hoy el modo fácil y el modo
director dan vídeos genéricos y de baja calidad comparados con el «Modo IA» (panel «Crear vídeo con IA», `CreateVideoPanel.tsx`).
Pide tres cosas:

1. **Agentes controlados por IA** en lugar de reglas fijas:
   - un **Director IA** que haga funcionar al director con más eficiencia y criterio;
   - un **Productor audiovisual IA** (voz, música, subtítulos, sonido, personaje);
   - un **Inspector IA** que revise el trabajo del software: que el vídeo salga bien y que el sistema funcione.
2. Que el **modo fácil** tenga las mismas configuraciones y conexiones que ya funcionan en el Modo IA.
3. Que el **modo muñeco** (personaje en el vídeo) funcione de verdad y aparezca en el modo fácil.

La condición es **no dañar lo construido, solo mejorar**.

## 2. Estado actual (lo que el diseño toca)

- **Los dos modos terminan en el mismo render.** El modo fácil llama a `/v1/director/produce` (`src/routes/director.ts`,
  función `launch`). Esa función construye un `brief` con `buildBrief` (`src/engines/render/director.ts`), planifica planos
  con `planStoryboard` (IA de texto Cloudflare) y llama por dentro a `POST /v1/render/produce-local` (`src/routes/render.ts`).
  El Modo IA llama directamente a `produce-local`, con plan de escenas visible (`/v1/render/produce-local/plan`) y una fuente
  elegida para cada escena (`sceneMedia`).
- **Los «agentes» no son IA.** `director.ts` dice: «cuatro "agentes" que son reglas deterministas». Las notas de
  guionista, director, productor y calidad son textos fijos (`director.ts:260-264`).
- **Ya hay IA disponible, con cupo gratuito:**
  - IA de texto Cloudflare (`text-gen-cloudflare.ts`, Llama 3.3 70B, cupo diario);
  - un enrutador con varios proveedores y **visión** (`AiRouterEngine.complete`, admite `images`; con Groq prefiere
    `meta-llama/llama-4-scout-17b-16e-instruct`);
  - Whisper para transcribir (`/v1/ai/transcribe`).
- **Ya hay control de calidad técnico.** `clip-qc.ts` (`assessClip`: negro, congelado, poco movimiento, ilegible),
  `image-qc.ts` y el reintento por estrategias (`STRATEGIES`, `MAX_ATTEMPTS = 3`, `/v1/director/retry`). El modo fácil
  ya sondea el trabajo y decide el reintento con `nextStep()` (`easyCreateView.ts`).
- **El personaje no se dibuja en ningún vídeo:**
  - catálogo en `viral-factory-gateway/assets/characters/manifest.json`, servido por `/api/characters` (`character-routes.mjs`);
  - planificador `buildSceneOverlayPlan` (`overlay-render-hook.mjs` → `contextual-overlay.mjs`);
  - puente TS `planGatewayCharacterOverlays` y `resolveRenderCharacterOverlayPlan` (exportada en `render.ts:1762`),
    **sin llamadas**;
  - funciones PIP en `ffmpeg-local.ts` (`buildContextualPipFilter` y compañía), **sin llamadas** fuera del archivo;
  - en el Studio, la selección vive en localStorage con un puente lleno de parches (`src/studio/characterOverlayBridge.ts`
    declara la misma interfaz dos veces con formas distintas). La interfaz es un script externo
    (`viral-factory-gateway/vfs-character-ui.js`) inyectado en `index.html`. El modo fácil no tiene selector.
- **Radar v9** (entregado hoy): fórmulas ✓ por licencia, con `getRadarV9PromptBlock(licenseId)` en el Gateway y la opción
  `useRadarFormulas` en `/v1/director/script`.

## 3. Objetivos

1. **Director IA.** Decide, escena a escena, la fuente de imagen, el plano, el movimiento, la transición, la duración, el
   tratamiento del gancho y cuándo entra el personaje. Usa el texto, el propósito, la plataforma, las fórmulas ✓ del Radar
   y las capacidades reales del equipo.
2. **Productor audiovisual IA.** Elige voz (género, id, velocidad), música (pista, ambiente, volumen), estilo de
   subtítulos, efectos en transiciones, objetivo de volumen y modo de aparición del personaje, según el tono de cada escena.
3. **Inspector IA del vídeo.** Tras el render revisa:
   - fotogramas clave de cada escena con un modelo de visión: texto legible, imagen acorde a la frase, personaje visible y
     sin tapar subtítulos, sin artefactos;
   - métricas técnicas (`assessClip`, duración, volumen);
   - opcionalmente, que lo narrado coincida con el guion.

   Da una nota de 0 a 100 y una lista de problemas con su arreglo. Si la nota no llega al mínimo, propone un reintento
   **dirigido** (cambiar solo lo que falló).
4. **Inspector IA del sistema.** Revisa motores, claves, FFmpeg, personaje, cupos de IA y Radar, y explica en lenguaje
   llano qué funciona, qué no y cómo arreglarlo.
5. **Modo fácil al nivel del Modo IA.**
   - plan de escenas visible antes de producir;
   - ajuste opcional por escena (plegado);
   - las mismas preferencias compartidas (ambiente, subtítulos, música, voz, CTA, @usuario);
   - fórmulas del Radar, selector de personaje e informe real de los agentes.
6. **Personaje que de verdad aparece** en el vídeo, en el modo fácil y en el Modo IA, con los modos `auto`, `pause_side`,
   `walk_across` y `none`.

## 4. No-objetivos

- No se crea un servicio u orquestador aparte. Todo vive en el Gateway y el Studio actuales.
- No se exige ningún proveedor de pago. Los agentes funcionan con los cupos gratuitos ya conectados.
- No se rehace el diseño visual completo del Studio ni se sustituye el render `produce-local`.
- No se descargan ni copian vídeos de terceros.
- Llevar los agentes a `/v1/render/produce-auto` (pasos 2-5 del modo director) queda **fuera de esta entrega**. Se anota
  como siguiente paso.

## 5. Anti-objetivos (fracaso aunque «funcione»)

- Que sin IA disponible (cupo agotado, sin claves, sin Internet) el vídeo salga **peor o más lento que hoy**. Debe caer
  exactamente al comportamiento actual de reglas.
- Gastar créditos o dinero sin que se vea: cualquier reintento del Inspector se cuenta y se muestra igual que los de hoy.
- Romper rutas, tests o pantallas existentes. Cambiar la forma de respuestas que ya consumen el Studio o la extensión
  (solo se **añaden** campos).
- Que los agentes inventen: el informe debe decir qué hizo la IA y qué hicieron las reglas, con el mismo tono «honesto»
  que ya usa el proyecto.
- Que el personaje tape los subtítulos o la cara del plano principal.

## 6. Restricciones

- Windows, Node portátil v26, ESM (`"type": "module"`), Gateway en TypeScript compilado a `dist/` con `tsc`. `src` y
  `dist` compilan hoy idénticos y deben seguir así.
- FFmpeg 9.1 local. Las rutas de Windows llevan espacios y paréntesis (`Nueva carpeta (3)`).
- Cupos diarios de IA: Cloudflare texto e imagen, Groq. Cada vídeo debe caber en un presupuesto de llamadas acotado
  (§8.6).
- Autenticación por licencia (`requireLicense`). Todo estado de agentes va por licencia.
- Tiempo: los agentes no pueden alargar el arranque de la producción más de ~20 s. El Inspector corre después del render.
- Hay cambios sin commitear del dueño (p. ej. `ffmpeg-local.ts`, `render.ts`) y un test que ya falla (subtítulos ASS en
  `gateway.test.ts`). No se revierte nada ajeno. Ese test se investiga y, si su fallo no es intencionado, se arregla
  aparte y se informa.

## 7. Enfoques considerados

| | Enfoque | A favor | En contra | Decisión |
|---|---|---|---|---|
| A | **Agentes IA dentro del Gateway**, en los puntos donde hoy deciden las reglas | Actúan donde se decide la calidad (plan, mezcla, reintento). Reutilizan la IA, el QC y el render existentes. Respaldo natural a reglas | Hay que tocar el flujo `launch` y `produce-local` con cuidado | **Elegido** |
| B | Orquestador externo que maneja el Gateway como un usuario | Flexible, inspecciona «desde fuera» | Otro proceso que arrancar y mantener. Suele necesitar IA de pago. No puede cambiar decisiones internas del render | Descartado |
| C | Solo llevar el Modo IA al modo fácil, sin agentes | Rápido y barato | No da Director, Productor ni Inspector | Se incorpora como **fase 2** de A |

## 8. Diseño (enfoque A)

### 8.1 Núcleo común de agentes — `viral-factory-gateway/src/engines/agents/`

- `agent-llm.ts`: cliente único para los agentes.
  - Pide **JSON** y lo valida contra un esquema propio (sin dependencias nuevas: validación manual con recorte de
    rangos). Si la respuesta no es válida, un reintento de reparación; si vuelve a fallar, `null`.
  - **Cadena de proveedores**: IA de texto Cloudflare (`planningModel`) → `AiRouterEngine.complete` con los proveedores
    configurados (Groq, OpenRouter gratis, …). Para visión, `AiRouterEngine.complete` con `images`.
  - Cada llamada lleva tiempo máximo, se descuenta del cupo y devuelve `{ data, provider, model, ms }` para el informe.
  - Interruptor global `VF_AGENTS=auto|off` (por defecto `auto`: activos si hay al menos un proveedor).
- `types.ts`: tipos de plan, mezcla e inspección, compartidos y exportados para tests.
- Todos los agentes son **funciones puras con el cliente inyectado**, para probarlas con un LLM simulado (igual que
  `director.ts` hoy).

### 8.2 Director IA — `director-agent.ts`

- **Entrada:** frases de escena (`sceneTexts`), propósito, plataforma, `LadderCapabilities`, storyboard previo si existe,
  bloque de fórmulas Radar (`getRadarV9PromptBlock`), personaje elegido (sí/no y modo) y estrategia del intento.
- **Salida** (`DirectorPlanV2`, por escena):
  - `route`: una de `ai`, `ai_image`, `stock`, `text`, `auto`, siempre limitada a las rutas que permiten las capacidades
    y la estrategia;
  - `visualPrompt`, `stockQuery`, `motion`, `transition` (la duración **no** la decide el agente: la marca la narración
    vía `planLocalProduction`; ver 8.10);
  - `characterBeat`: `none`, `enter`, `pause_side` o `walk_across`;
  - `why`: una frase.

  Más campos globales: `style`, `hookTreatment` y `pacing`.
- **Integración:** en `launch()` se sustituye `planStoryboard` + `buildBrief` por `directorAgent(...)` → el resultado se
  traduce al mismo `brief.body` que espera `produce-local` (`sceneMedia`, prompts y transiciones). Si el agente devuelve
  `null`, se usa **exactamente** el camino actual.
- **Reintentos:** el plan del agente se guarda en `runs` como hoy el storyboard, para no gastar cupo de nuevo en
  reintentos que no lo cambian.

### 8.3 Productor audiovisual IA — `producer-agent.ts`

- **Entrada:** escenas con su tono, propósito, plataforma, preferencias del usuario (que **siempre mandan** si el usuario
  las fijó: voz, subtítulos, música, CTA), voces y pistas de música disponibles y personaje.
- **Salida** (`ProductionMix`):
  - voz (`voiceProvider`, `voiceId`, `voiceRate`) y `subtitleStyle`;
  - música (`music`, `musicAudioUrl` o ambiente, `musicVolume`);
  - `sfxByTransition`, `loudnessTarget` (por defecto −16 LUFS, como `buildCleanAudioFilter`) y `characterMode`.
- **Integración:** rellena los campos de `produce-local` que hoy pone `buildBrief` desde el `Purpose`. Sin agente, se usan
  los preajustes actuales.

### 8.4 Personaje en el render (requisito para 8.2, 8.3 y el modo fácil)

- `produce-local` acepta un campo nuevo y opcional: `character?: { id: string; mode: 'auto'|'pause_side'|'walk_across'|'none' }`.
  Sin campo, todo sigue igual.
- Con el plan de escenas ya calculado, `produce-local` llama a `resolveRenderCharacterOverlayPlan` (hoy sin uso):
  - los segmentos se arman con inicio y fin de cada escena, la frase y la pista de escena;
  - el `characterBeat` del Director, si existe, se impone por escena.
- El filtro resultante (`buildCharacterOverlayFilter` de `contextual-overlay.mjs`) se encadena en la composición final de
  FFmpeg. El constructor debe localizar en `render.ts` / `ffmpeg-local.ts` el punto donde se compone el vídeo final antes
  de subtítulos y audio.
- **Regla:** el personaje va por debajo de los subtítulos en orden de capas y en la mitad contraria a ellos.
- Si el PNG no existe o el filtro falla, el render sigue **sin personaje** y el informe lo dice.
- **Studio:**
  - un componente React nativo `CharacterPicker` (miniaturas desde `/api/characters`, subir uno nuevo con la ruta
    existente, elegir modo) que usan el modo fácil y el Modo IA;
  - `characterOverlayBridge.ts` se limpia: una sola interfaz `{ characterId, characterName, mode }`, mismas claves de
    localStorage y mismo evento `vfs:character-selection-changed`, para que `vfs-character-ui.js` siga funcionando
    mientras exista.

### 8.5 Inspector IA

**A) Inspección del vídeo — `inspector-agent.ts`** y la ruta nueva `POST /v1/agents/inspect/:jobId` (licencia; solo
trabajos propios y terminados).

1. **Pruebas técnicas** sin IA:
   - `assessClip` por escena (ya existe);
   - `ffprobe` de duración y pistas;
   - volumen integrado con `ebur128`.
2. **Fotogramas clave:** uno por escena, en la mitad de la escena, 512 px de ancho, JPEG.
3. **Visión** (si hay proveedor): para cada fotograma, la frase de la escena y la petición del Director, preguntar
   legibilidad, coherencia, personaje y artefactos, con respuesta JSON.
4. **Opcional:** transcripción del audio final y comparación con el guion. Va desactivada por defecto porque gasta cupo.
5. **Resultado:** `InspectionReport { score, passed, issues: [{ scene, kind, severity, fix }], evidence, usedAi }`.
   - Se guarda en el trabajo (`job.result.inspection`, campo nuevo) y se devuelve.
   - Umbral `VF_INSPECTOR_MIN_SCORE` (por defecto 70).
   - Sin visión, la nota sale solo de las pruebas técnicas y el informe lo dice.

**B) Reintento dirigido.** `/v1/director/retry` acepta, de forma opcional, `inspection`. Si viene y no pasó, el siguiente
intento **mantiene la estrategia** y aplica los `fix` a las escenas afectadas:

- cambiar ruta o prompt;
- subir la variante (`bumpVariant`);
- mover el personaje.

No baja de estrategia, como pasa hoy cuando hay un fallo técnico. Máximo `VF_INSPECTOR_MAX_RETRIES` (por defecto 1)
reintentos dirigidos por vídeo, contados dentro de los créditos como cualquier reintento. Los fallos técnicos siguen
usando las estrategias actuales.

**C) Inspección del sistema — `system-inspector.ts`** y la ruta `GET /v1/agents/system-check` (licencia).

- Reúne lo que ya calcula `/v1/director/health`, `/v1/health`, la presencia de FFmpeg y ffprobe, el catálogo de
  personajes (archivos existentes y duplicados), el Radar v9 y los cupos restantes de IA.
- Con IA, redacta el diagnóstico y los pasos en lenguaje llano; sin IA, usa la plantilla actual de `health`.
- No cobra créditos.

### 8.6 Presupuesto por vídeo

- **Director:** 1 llamada (+1 de reparación).
- **Productor:** 1 llamada (+1 de reparación).
- **Inspector:** como máximo 8 llamadas de visión (una por escena, máximo 8). Si hay más escenas, se eligen gancho, cierre
  y una muestra repartida.
- Con cupo agotado, cada agente cae a reglas sin error visible para el usuario más allá de la nota del informe.

### 8.7 Modo fácil al nivel del Modo IA (`EasyCreatePanel.tsx`)

- Antes de producir: **plan de escenas visible** (`previewScenePlan` / `/v1/director/brief` enriquecido con el plan del
  Director IA), con «Ajustar escenas» plegado. Dentro, la misma edición por escena del Modo IA (fuente, «otra toma»),
  reutilizando sus piezas (`GenerativePanel`, `buildSceneMedia`) en lugar de copiarlas.
- **Preferencias compartidas** con el Modo IA (clave `vf_create_script_prefs`): ambiente, subtítulos, música, voz, CTA y
  @usuario. Cambiar en un modo se ve en el otro.
- `CharacterPicker`, la casilla de fórmulas Radar v9 ✓ y la estimación de coste existente.
- **Tras producir:** tarjeta «Informe del equipo»:
  - notas reales de Director, Productor e Inspector, indicando si actuó la IA o las reglas;
  - la nota del Inspector y sus problemas;
  - botón «Corregir con el Inspector», que dispara el reintento dirigido (o lo hace solo si la persona activa
    «Corregir automáticamente»; por defecto activado con 1 reintento).
- **En el Modo IA:** `CharacterPicker`, el informe del Inspector tras producir y **también Director y Productor IA**
  (decisión del dueño, ver 8.10 e).

### 8.8 Interfaz «Estado del equipo»

Un panel en el Studio, junto al indicador del Gateway, que muestra `/v1/agents/system-check`: semáforos y pasos para
arreglar.

### 8.8 b) «Sala de control de agentes» (aprobada por el dueño)

Un mini monitor en vivo donde se ve a los agentes trabajar y convivir.

- **Gateway:** un bus de actividad en memoria por licencia (`engines/agents/activity-bus.ts`).
  - Guarda los últimos 200 eventos, numerados.
  - `GET /v1/agents/activity?after=N` devuelve los eventos desde N.
  - `GET /v1/agents/activity/stream` los envía en directo (eventos de servidor, SSE) con un latido cada 15 s.
  - No necesita PostgreSQL.
  - Emiten eventos el cliente de IA de los agentes (inicio, fin, proveedor, modelo, ms, reparación, caída a reglas),
    las rutas de director, agentes y produce-local (etapas) y el Guardián.
  - Todo texto pasa por `redactSecrets`.
- **Estudio:**
  - Panel flotante en una esquina, plegable y ampliable a pantalla completa.
  - Cuatro estaciones: Director, Productor, Inspector y Guardián. Cada una tiene estado (`idle`, `thinking`,
    `working`, `handoff`, `done`, `rules`, `error`), con su animación propia.
  - Cuando un agente pasa trabajo al siguiente, una luz viaja por la línea que los une.
  - Recorrido del vídeo: Guion ▸ Director ▸ Productor ▸ Render ▸ Inspector ▸ Ajuste, con el tiempo de cada etapa.
  - Registro en vivo. Al pulsar un agente, se ven sus últimas decisiones y su porqué.
  - Medidores: cupo de IA y llamadas del vídeo sobre el presupuesto.
  - Estilo oscuro de cristal, con los colores del Studio. Respeta `prefers-reduced-motion`.
  - Si se corta el canal en directo, consulta cada 3 s.

### 8.9 Compatibilidad

- Solo se **añaden** campos y rutas. Las respuestas actuales de `/v1/director/*` y `/v1/render/produce-local` mantienen
  todo lo que tienen.
- `VF_AGENTS=off` devuelve el comportamiento exacto de hoy. Hay un test que lo comprueba comparando el `brief.body`
  generado.

### 8.10 Contratos concretos (decididos tras la revisión del diseño)

**a) Campos nuevos de `produce-local`** (decisión del diseñador). Para no perder la mitad de lo que deciden Director y
Productor, `produce-local` acepta dos campos **opcionales y aditivos**:

- `sceneStyle?: Array<{ transition?, motion?, sfx?, characterBeat? }>`, uno por escena;
- `audioMix?: { loudnessTarget?, musicDuckDb? }`.

Reglas:

- Solo se aplican donde el pipeline de FFmpeg ya tiene el punto de enganche. Lo que no se pueda aplicar se ignora y el
  informe lo dice.
- Ausentes = comportamiento idéntico al actual.
- Los cambios en `render.ts` y `ffmpeg-local.ts` (que tienen modificaciones sin commitear del dueño) se hacen encima de
  ellas, sin revertir nada, con copia previa en `backups/`.
- `durationSec` sale del esquema del Director: la duración la manda la voz.

**b) Plan del modo fácil → producción** (decisión del diseñador).

- El Director IA corre **una vez, en la vista previa** (`/v1/director/brief`). La respuesta añade `plan` y `planId`.
- El Gateway guarda el plan en memoria por licencia y `planId`, durante 2 horas.
- `/v1/director/produce` acepta, de forma opcional, `planId` y `sceneOverrides` (las mismas entradas que `sceneMedia` del
  Modo IA).
  - Si el `planId` existe y el texto no cambió (se compara un hash), se usa ese plan sin llamar otra vez al Director.
  - Si no existe (p. ej. Gateway reiniciado), se vuelve a planificar.
- Una edición del usuario **sustituye solo esa escena**; el resto sigue siendo del Director.
- Coste por vídeo: 1 llamada al Director y 1 al Productor (el Productor corre al producir, porque depende de la voz y la
  música elegidas en ese momento).

**c) Reintento dirigido** (decisión del diseñador).

- El Gateway **solo** usa `job.result.inspection`, la guardada por `POST /v1/agents/inspect/:jobId`. Ignora cualquier
  inspección que mande el cliente, para que nadie pueda provocar reintentos pagados.
- `/v1/director/retry` acepta el trabajo si está fallido, marcado por QC (como hoy) **o** si tiene una inspección guardada
  con `passed: false` y le quedan reintentos dirigidos. Las demás respuestas 409 no cambian.
- El reintento dirigido va **aparte** de `MAX_ATTEMPTS` y `STRATEGIES`: no consume escalón de estrategia y se marca
  `targeted: true` en la respuesta. Límite `VF_INSPECTOR_MAX_RETRIES` por vídeo, contado en el registro de la producción.

**d) Identidad del personaje** (comprobado en el código).

- Los `id` del catálogo son estables (`char_<marca de tiempo>`, `contextual-overlay.mjs:addCharacterToCatalog`) y la
  subida escribe en el mismo `manifest.json` que lee el render.
- `buildSceneOverlayPlan` cae hoy al **primer** personaje si el `id` no existe. Se mantiene, pero el informe avisa: «el
  personaje elegido ya no existe; se usó X».
- Los duplicados del catálogo (mismo archivo, distinto `id`) no rompen nada; en la fase 6 solo se avisan.

**e) Director y Productor IA en el Modo IA** (decisión del dueño).

- El Modo IA llama hoy directamente a `produce-local`. Se añade la ruta `POST /v1/agents/plan`, con licencia y sin coste
  de créditos más allá del cupo de IA.
  - **Recibe:** guion, ambiente, aspecto, la `sceneMedia` que ya eligió la persona y sus preferencias.
  - **Devuelve:** el plan del Director (`sceneStyle` y una propuesta de `sceneMedia`), la mezcla del Productor
    (`audioMix`, voz, música y subtítulos sugeridos) y un `planId`.
- El Modo IA la llama al mostrar el plan de escenas (`/v1/render/produce-local/plan` ya existente) y presenta las
  sugerencias marcadas como «sugerido por el Director IA».
- **Lo que la persona eligió a mano siempre gana.** El Director solo rellena las escenas en `auto` y el Productor solo los
  campos que la persona dejó en automático.
- Al producir, el Modo IA manda a `produce-local` sus campos de siempre más `sceneStyle` y `audioMix` del plan.
  `produce-local` no llama a ningún agente: así sigue siendo determinista y testeable.
- Una casilla «Usar Director y Productor IA» (activada por defecto, guardada en las preferencias compartidas) permite
  apagarlos para comparar con el resultado de hoy.
- **Test:** con la casilla apagada, el cuerpo enviado a `produce-local` es idéntico al actual.

## 9. Fases de entrega

1. **Personaje real en el render** (8.4) + `CharacterPicker` en los dos modos.
2. **Modo fácil al nivel del Modo IA** (8.7, sin agentes todavía).
3. **Núcleo de agentes + Director IA + Productor IA** (8.1–8.3), en el modo fácil y en el Modo IA (8.10 e).
4. **Inspector de vídeo + reintento dirigido** (8.5 A y B) + informe en el modo fácil y el Modo IA.
5. **Inspector del sistema + panel «Estado del equipo»** (8.5 C y 8.8) **+ «Sala de control de agentes»** (8.8 b).
6. **Pulido:**
   - tests de todo el flujo;
   - investigar el test ASS que falla;
   - limpiar duplicados del catálogo de personajes (con aviso, sin borrar archivos);
   - documentación en `ARCHITECTURE.md` y `MODULOS_Y_CLAVES.md`.

Cada fase termina compilando (`tsc` del Gateway y del Studio), con sus tests en verde y una producción real de prueba con
el Node portátil.

## 10. Pruebas

- **Unidad** (Gateway, `tsx --test`):
  - cada agente con un LLM simulado: JSON válido, JSON inválido → reparación → respaldo, recortes de rangos y rutas no
    permitidas filtradas;
  - el traductor plan → `brief.body`;
  - el planificador de personaje → filtro;
  - la nota del Inspector solo con métricas.
- **Integración:**
  - `produce-local` con `character` produce un MP4 donde el PNG aparece (comprobar píxeles de un fotograma en la zona
    esperada);
  - `VF_AGENTS=off` da el mismo `brief.body` que hoy.
- **Extremo a extremo** con el Gateway real: un vídeo por el modo fácil con agentes, uno con `VF_AGENTS=off` y uno por el
  Modo IA con personaje. Se guardan los informes y fotogramas como evidencia.
- **Studio:** `tsc --noEmit` limpio en `src/` y prueba en el navegador integrado del flujo del modo fácil.

## 11. Configuración nueva (`.env` del Gateway, todo opcional)

| Variable | Defecto | Para qué |
|---|---|---|
| `VF_AGENTS` | `auto` | `off` vuelve a las reglas actuales |
| `VF_AGENT_PROVIDERS` | `cloudflare,groq,openrouter` | Orden de proveedores de texto |
| `VF_INSPECTOR_VISION` | `auto` | `off` = inspección solo técnica |
| `VF_INSPECTOR_MIN_SCORE` | `70` | Nota mínima para aprobar |
| `VF_INSPECTOR_MAX_RETRIES` | `1` | Reintentos dirigidos por vídeo |
| `VF_INSPECTOR_TRANSCRIBE` | `off` | Comparar audio con guion (gasta cupo de Whisper) |

## 12. Lo que queda al criterio del constructor

- La redacción exacta de los prompts de cada agente, siempre que exijan JSON y prohíban copiar texto de las referencias.
- Dónde exactamente encadenar el filtro del personaje en la composición de FFmpeg, siguiendo la regla de capas de 8.4.
- Cómo se eligen los fotogramas cuando hay más de 8 escenas, dentro del criterio de 8.6.
- Nombres internos de funciones y archivos dentro de `src/engines/agents/`.
