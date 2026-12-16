# Viral Studio Factory

Estudio modular para creacion, automatizacion y renderizado de videos cortos (9:16) y horizontales (16:9), compuesto por:

- **Frontend Web (src/):** Interfaz React + TypeScript con modo guiado (EasyCreatePanel), modo creador/experimentado (CreateVideoPanel), editor de escenas (SceneEditor), linea de tiempo (BottomTimeline), pestana de video IA (VideoAiTab) y catalogo de motores (EnginesCatalogPanel).
- **Gateway Local (viral-factory-gateway/, puerto 8787, contrato v2.1.0):** Servidor Node.js con TypeScript, renderizado local con FFmpeg (ffmpeg_local), rotacion de claves (KeyPoolManager), persistencia, control de gasto (spend-guard), control de calidad (clip-qc) y catalogos de medios/video.
- **Extension y Userscript (viral-factory-extension/, viral-factory-userscript/):** Integracion con el flujo del estudio y automatizacion desde el navegador.
- **Bridge y Herramientas (viral-factory-bridge/, tools/, vendor/):** Utilidades de soporte, verificacion, profundidad 2.5D y director de escenas.

## Flujos y motores soportados

- **Renderizado local (ffmpeg_local):** Composicion de clips, transiciones, efecto Ken Burns / parallax 2.5D, subtitulos y verificacion de calidad de salida.
- **IA / Guion:** Groq, SambaNova, NVIDIA, Hugging Face, OpenRouter y configuracion en viral-factory-gateway/config/engines.json.
- **Medios y Voz:** Pixabay, Unsplash, Coverr, archivos publicos, Edge TTS, narracion local de Windows y ElevenLabs.
- **Video:** ffmpeg_local, hf_space, remote_gpu (REMOTE_GPU_URL opcional), JSON2Video, Apiframe, Replicate y catalogo modular.

## Requisitos previos

- **Node.js 22+** (probado en Windows con Node v26.14.0).
- **FFmpeg** instalado y disponible en el equipo o configurado en el Gateway.

## Instalacion y ejecucion

### 1. Gateway (:8787)
1. Entra a viral-factory-gateway y copia .env.example a .env (configura LICENSE_TOKENS y tus claves; nunca subas .env).
2. Ejecuta npm install, npm run build y node dist/server.js.
3. Verifica la salud en GET [http://127.0.0.1:8787/v1/health](http://127.0.0.1:8787/v1/health).

### 2. Frontend Web
1. Ejecuta npm install y npm run dev para desarrollo (o npm run build para produccion).
2. Ejecuta las pruebas con: node --experimental-strip-types --test src/studio/createVideoView.test.ts src/studio/easyCreateView.test.ts

## Documentacion de referencia

- ARCHITECTURE.md
- MASTER_PROGRESS.md
- MODULOS_Y_CLAVES.md
- MOTOR_VIDEO_INTERCAMBIABLE.md
- CHANGELOG.md
