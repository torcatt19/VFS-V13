# Stickman Video Director integrado en VFS — v14.4 (11-dic-2026)

**Origen:** [kaomei/stickman-video-director](https://github.com/kaomei/stickman-video-director), licencia MIT, commit `638c095`.

Ese repositorio es una «skill» para agentes, no un servicio con API: son instrucciones y scripts. VFS usa su **motor de dibujo propio** (estilo B1, «Minimal Line Art»), que trae:

- el personaje de palitos con 3 poses;
- props dibujados a mano;
- el papel con rejilla;
- su validador de capas y su contrato vertical nativo.

**Qué no se usa:** los estilos A (vídeo con IA de pago, Google Flow) y los B que necesitan imágenes de pago (APIMart).

## Recorrido real (prueba de aceptación, Linux)

Studio (Modo fácil, «Animación de palitos») → `POST /v1/director/produce` con `visualStyle: "stickman"` → Director → `produce-local` → escalera de la escena → `renderEngine.createVideoGenerationJob({ provider: 'stickman' })` → adaptador → proceso hijo `tools/stickman/render-scene.mjs` → motor del repositorio → MP4 en la carpeta de subidas → recurso guardado (proveedor `stickman`, modelo `stickman/b1-minimal`) → montaje de VFS (voz, música, subtítulos y transiciones) → exportación.

**Resultado:** MP4 de 1080×1920 y 11,7 s, con vídeo y audio. Las 3 escenas salieron como «animación de palitos».

**Prueba:** `src/engines/video-catalog/stickman.test.ts` (se salta si el repositorio no está instalado).

## Las 10 condiciones

| # | Requisito | Cómo quedó |
|---|---|---|
| 1 | Adaptador dentro del Gateway | `adapters/stickman.ts`, registrado en el registro de motores como uno más. Sin otro Gateway ni otro servicio |
| 2 | Endpoints con la autenticación, la validación y los errores existentes | `GET /v1/engines/stickman`, `POST /v1/engines/stickman/render` y además `POST /v1/render/video` con `provider: "stickman"` |
| 3 | Pedir, supervisar y recuperar | Trabajos normales del Gateway: `GET /v1/render/jobs/:id` y `/download` |
| 4 | Director Visual | Modalidad propia «palitos» (ver abajo). Capacidad en `/v1/render/produce-local/capabilities` y en `/v1/director/health` |
| 5 | Agentes | Cualquier agente o herramienta que hable con el Gateway usa los mismos endpoints. Los agentes del Director lo anuncian en sus notas («animación de palitos (Stickman)»). **No se tocó el Bridge** (restricción vigente); si quieres una herramienta del Bridge que lo llame, es un paso aparte |
| 6 | Pipeline | Entra en la escalera de escenas de `produce-local`: el mismo flujo que el resto. No hay pipeline paralelo |
| 7 | Proyectos y medios | Cada clip queda como recurso guardado con proveedor, modelo, texto y trabajo, y la escena lleva su crédito |
| 8 | Studio y extensión | **Modo fácil:** «Estilo visual: Automático / Animación de palitos». **Modo avanzado:** opción «Animación de palitos» por escena. **Vídeo IA:** selección manual. **Inventario** (extensión y Studio): «Animación de palitos». Todo pasa por el Gateway |
| 9 | Render | MP4 H.264 en la carpeta de subidas: se monta, se edita y se exporta como cualquier clip (incluye el `.otio`) |
| 10 | Modular | Patrón «motor local por proceso hijo»: adaptador + trabajador + entrada de catálogo. Un motor nuevo sigue el mismo patrón |

## Cómo lo usa el Director

- **Estilo «Animación de palitos»** (elegido por ti): todas las escenas con palitos, salvo las cifras, que siguen como tarjeta.
- **Automático:**
  - Vídeo «Para explicar»: las escenas de pasos, consejos o conceptos van con palitos.
  - El resto sigue la regla de v14.3: vídeo IA para movimiento, archivo para lo real, imagen IA para ideas.
- **Respaldo:** si una escena no consigue vídeo IA, imagen IA ni archivo, prueba palitos **antes** que la tarjeta de texto.
- **Reintentos:** el intento 1 y el 2 lo usan; el 3 (mínimo garantizado) solo usa tarjetas.
- **Cada escena:**
  - **Título:** de 1 a 4 palabras de su frase, sin muletillas como «Primero» o «Por último».
  - **Objeto:** según el tema (idea, calendario, cámara, claqueta, nota, código, guion o redes).
  - **Pose:** duda (pregunta), susto (alarma) o explicación.

## Estado honesto

- **Probado en Linux:** dibujo real en horizontal y vertical, y el recorrido completo hasta el MP4 exportado.
- **Sin probar en tu PC:**
  - `Instalar Stickman.bat`: necesita `npm ci` con los binarios de Windows de `@napi-rs/canvas` y `sharp`.
  - El primer vídeo real.
- **Límites:**
  - Es animación por código con 3 poses fijas: no es dibujo nuevo por escena.
  - Los estilos B2–B10 del repositorio necesitan arte propio o imágenes de pago y no se integraron.

## Instalación en tu PC

1. Ejecuta `Instalar Stickman.bat`, en la carpeta del proyecto.
   - Instala las dependencias en `vendor\stickman-video-director`.
   - Hace una prueba de dibujo: `vendor\stickman-prueba.mp4`.
2. Reinicia con «Apagar» y «Encender».
3. En Modo fácil elige «Animación de palitos».

## Archivos

- **Nuevos:**
  - `viral-factory-gateway/src/engines/video-catalog/adapters/stickman.ts` y `stickman.test.ts`
  - `viral-factory-gateway/tools/stickman/render-scene.mjs`
  - `Instalar Stickman.bat`
  - `vendor/stickman-video-director/`: solo lo necesario (116 archivos, 8,4 MB), con su LICENSE MIT
- **Cambiados en el Gateway:**
  - en `video-catalog/`: `types.ts`, `catalog-data.ts`, `director.ts` y `registry.ts`
  - `core/spend-guard.ts`
  - en `routes/`: `render.ts`, `director.ts` y `engines.ts`
  - en `render/`: `director.ts` y `scene-media.ts`
  - `engines/inventory.ts`
  - `package.json`
- **Cambiados en el Studio:**
  - en `studio/`: `enginesClient.ts`, `createVideoView.ts`, `easyCreateView.ts` y su prueba
  - en `components/`: `SceneEditor.tsx`, `CreateVideoPanel.tsx` y `EasyCreatePanel.tsx`
- **Respaldo:** `Respaldo antes de v14.4 (Stickman).zip`.
