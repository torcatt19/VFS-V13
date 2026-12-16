# Viral Factory Studio

Plataforma modular de producción audiovisual asistida por IA compuesta por:
- **Web Studio** (editor multipista estilo CapCut en `http://localhost:3000`)
- **API Gateway Local** (Node.js + Fastify + FFmpeg en `http://localhost:8787`, contrato `2.1.0`)
- **Extensión Chrome Manifest V3** + **Userscript Tampermonkey** para capturar enlaces virales directo desde YouTube, TikTok o Instagram

---

## Arquitectura del Sistema

```mermaid
flowchart LR
  subgraph Clientes["Clientes de Producción"]
    WS["Web Studio (Vite / React)<br/>:3000"]
    EXT["Extensión Chrome MV3<br/>popup + mv3-bridge"]
    US["Userscript Tampermonkey"]
  end

  subgraph GW["API Gateway Local (:8787 · Contrato 2.1.0)"]
    AUTH["Auth Bearer + Créditos + Costos USD"]
    PROJ["Biblioteca Multi-Proyecto<br/>/v1/projects"]
    STORE["Persistencia JSON atómica<br/>data/gateway-state.json"]

    M1["M1 Ingesta (Sin límite)<br/>YouTube Data API + yt-dlp"]
    M2["M2 Cerebro Multi-LLM<br/>Groq · SambaNova · NVIDIA · HF · OpenRouter · Gemini"]
    M3["M3 Medios Inteligente<br/>Pixabay · Unsplash · Coverr · Freesound · GIPHY"]
    M4["M4 Voz, Video IA y Render Dual (≤300s)<br/>fal.ai · ElevenLabs/Gemini/OpenAI TTS · Shotstack · FFmpeg Local"]
  end

  WS --> AUTH
  EXT --> AUTH
  US --> AUTH
  AUTH --> M1
  AUTH --> M2
  AUTH --> M3
  AUTH --> M4
  AUTH --> PROJ
  PROJ --> STORE
  M4 --> STORE
```

### Reglas de Duración y Costos
- **Ingesta (M1):** analiza videos de **cualquier duración** sin recortarlos y extrae su estructura viral (`ViralSkeleton`).
- **Exportación MP4 (M4):** límite estricto de **5 minutos (300 segundos)** validado tanto en el editor como en el Gateway.
- **Render Dual:** **FFmpeg Local** exporta MP4 gratis (`$0.00 USD`) con subtítulos, marca de agua, voz TTS, música y mezcla automática de efectos SFX por escena (`boom`, `whoosh`, `pop`, `riser`). Las acciones con saldo real (`fal.ai`, TTS de pago, `Shotstack Cloud`) muestran el costo estimado en USD y solicitan confirmación explícita antes de ejecutarse.

---

## Estructura del Repositorio

```text
.
├── src/                           # Web Studio (React + Tailwind + Vite)
│   ├── components/
│   │   ├── center/                # VideoPreviewStage + paneles de los 5 pasos
│   │   ├── resources/             # VideoAiTab, JobsQueueList, GatewayStatusDrawer
│   │   ├── PaidActionConfirmModal.tsx
│   │   ├── ProjectLibraryMenu.tsx
│   │   ├── TopBar.tsx
│   │   └── BottomTimeline.tsx
│   ├── hooks/                     # useProjectLibrary, useStudioPlayback, useGatewayJobs
│   └── studio/                    # gatewayClient, costEstimator, validators, presets, types
├── viral-factory-gateway/         # API Gateway Node.js (:8787)
│   ├── src/
│   │   ├── core/                  # config, auth, security, cost-estimator, provider-validator, state-store
│   │   ├── engines/
│   │   │   ├── ingest/            # M1 YouTube + yt-dlp
│   │   │   ├── ai/                # M2 Multi-LLM + circuit breaker + director creativo
│   │   │   ├── media/             # M3 Stock sin Pexels + proxy seguro + uploads
│   │   │   └── render/            # M4 tts-engine, shotstack-builder, ffmpeg-local, router
│   │   └── routes/                # account, ingest, ai, media, render, projects
│   ├── tests/                     # Pruebas unitarias e integración
│   ├── scripts/                   # Prueba de aceptación MP4 real con FFmpeg
│   ├── Dockerfile
│   └── docker-compose.yml
├── viral-factory-extension/       # Extensión Chrome Manifest V3
└── viral-factory-userscript/      # Userscript Tampermonkey (3.2.0: pestaña «Guion → vídeo»)
```

---

## Instalación y Arranque

### Opción A: Local en Windows / macOS / Linux (conservando tu `.env` en `:8787`)

1. **Requisitos:** Node.js 20+, `ffmpeg` en el `PATH` (o configurado en `FFMPEG_BIN`) y opcionalmente `yt-dlp`.
2. **Gateway Local (`:8787`):**
   ```bash
   cd viral-factory-gateway
   cp .env.example .env   # Solo si instalas desde cero; conserva tu .env actual al actualizar
   npm install
   npm run build
   node dist/server.js
   ```
3. **Web Studio (`:3000`):**
   ```bash
   npm install
   npm run dev
   ```
4. **Extensión Chrome MV3:**
   - Abre `chrome://extensions`, activa **Modo de desarrollador**, pulsa **Cargar descomprimida** y selecciona `viral-factory-extension/`.
   - Abre el popup de la extensión y pulsa **Verificar llaves reales** para comprobar en vivo tus credenciales configuradas.

### Opción B: Gateway con Docker Compose

```bash
cd viral-factory-gateway
cp .env.example .env   # Configura tus llaves reales antes de levantar
docker compose up -d --build
```

El contenedor incluye Node 22, FFmpeg y `yt-dlp`, corre con usuario no-root (`node`), expone `http://localhost:8787`, monta `./data:/app/data` para persistir proyectos/trabajos/renderizados y verifica salud automática en `GET /v1/health`.

---

## Crear un vídeo por escenas desde un guion

Con el Gateway en marcha, abre el Studio con `?vista=crear` (o el botón «Crear vídeo con IA» de Recursos → Vídeo IA) → «Guion → vídeo por escenas». Cada frase se convierte en una escena (tarjeta animada con FFmpeg) y se exporta con subtítulos y música sintética. También por API: `POST /v1/render/produce-local` (cabecera `Idempotency-Key`; cuerpo `{ script, aspectRatio: "9:16"|"16:9", subtitleStyle, visualMood, voiceProvider: "none"|"auto", music: "none"|"auto", ctaText?, watermarkHandle? }`). Cada escena puede llevar su propia imagen (`sceneMedia`: `image`/`video` subidos, `stock` o `ai` solo si hay motor gratuito conectado); si algo no está disponible, esa escena sale como texto y el motivo queda en `result.sceneSources`. Vista previa del plan: `POST /v1/render/produce-local/plan`. Sin IA propia y sin claves de pago. Para tu token: `LICENSE_TOKENS="tu_token:pro:5000"` en el `.env` del Gateway.

## Contrato del API Gateway (`v2.1.0` — Puerto `8787`)

Todas las rutas `/v1/*` (excepto `/v1/health` y `/v1/health/providers` opcionalmente sin bloqueo) usan `Authorization: Bearer <token>`.

| Dominio | Método y Ruta | Descripción |
| --- | --- | --- |
| Salud | `GET /v1/health` | Estado de M1–M4, capacidades y versión de contrato (`2.1.0`). |
| Salud en vivo | `POST /v1/health/providers` | Prueba real contra los proveedores configurados (latencia y estado de cada llave). |
| Cuenta | `GET /v1/account/me` · `GET /v1/account/ledger` | Plan, créditos restantes y libro de consumo con costo estimado en USD por proyecto. |
| Proyectos | `GET/POST /v1/projects` · `GET/DELETE /v1/projects/:id` | Biblioteca multi-proyecto persistente en disco. |
| M1 Ingesta | `POST /v1/ingest/video` · `POST /v1/ingest/channel` | Análisis sin límite de duración + extracción de `ViralSkeleton`. |
| M2 IA | `POST /v1/ai/complete` · `POST /v1/pipeline/concept` | Generación Multi-LLM con failover y plan completo de escenas desde ADN viral. |
| M3 Medios | `GET /v1/media/search` · `POST /v1/media/upload` · `GET /v1/media/proxy` | Búsqueda en Pixabay, Unsplash, Coverr, Freesound y GIPHY (sin Pexels) + carga local. |
| M4 Voz y Video | `GET /v1/render/voices` · `POST /v1/render/tts` · `GET /v1/render/video/models` · `POST /v1/render/video` · `POST /v1/render/generate` | Voz TTS real con tiempos por palabra, Video IA (`fal.ai` Queue) e imágenes Flux. |
| M4 Exportación | `POST /v1/render/estimate` · `POST /v1/render/export` · `GET /v1/render/jobs` · `POST /v1/render/jobs/:id/cancel` | Estimación USD previa, render dual Cloud / FFmpeg Local (≤300s) con mezcla SFX y cancelación con reembolso. |

---

## Variables de Entorno Clave (`viral-factory-gateway/.env`)

Todas las variables existentes se conservan intactas:

- **Servidor y acceso:** `PORT=8787`, `HOST=0.0.0.0`, `LICENSE_TOKENS`, `ALLOWED_EXTENSION_IDS`, `ALLOWED_EXTRA_ORIGINS`, `ADMIN_API_KEY`, `WEBHOOK_SECRET`, `VF_STATE_FILE`
- **M1 Ingesta:** `YOUTUBE_DATA_API_KEY`, `YTDLP_BIN`, `INGEST_TIMEOUT_MS`
- **M2 Multi-LLM (rotación separada por coma):** `GROQ_API_KEYS`, `SAMBANOVA_API_KEYS`, `NVIDIA_API_KEYS`, `HUGGINGFACE_API_KEYS`, `OPENROUTER_API_KEYS`, `GEMINI_API_KEYS`, `OPENAI_API_KEYS`, `ANTHROPIC_API_KEYS`, `DEEPSEEK_API_KEYS`
- **M3 Stock y SFX:** `PIXABAY_API_KEYS`, `UNSPLASH_ACCESS_KEYS`, `COVERR_API_KEYS`, `FREESOUND_API_KEYS`, `GIPHY_API_KEY`
- **M4 Voz, IA y Render:** `FAL_API_KEYS`, `ELEVENLABS_API_KEYS`, `SHOTSTACK_API_KEYS`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `FFMPEG_BIN`

---

## Pruebas y Validación

```bash
# 1. Suite completa del Gateway (contratos, seguridad, costos USD, SFX, proyectos)
npm --prefix viral-factory-gateway test

# 2. Compilación TypeScript del Gateway
npm --prefix viral-factory-gateway run build

# 3. Prueba de aceptación real: renderiza un MP4 H.264/AAC con voz, subtítulos y SFX
npm --prefix viral-factory-gateway run test:acceptance

# 4. Validadores del Web Studio
npx tsx --test src/studio/validators.test.ts

# 5. Contrato de la Extensión Chrome MV3
node --test viral-factory-extension/tests/extension.test.mjs

# 6. Build y verificación estática del Web Studio
npm run build && npm run lint
```

---

## Solución Rápida de Problemas

- **El Web Studio indica "Gateway local :8787 desconectado":** verifica que `node dist/server.js` esté activo en `viral-factory-gateway/` y que el token en el panel inferior (`Gateway local :8787`) coincida con el definido en `LICENSE_TOKENS`.
- **Error al exportar en FFmpeg Local:** confirma que `ffmpeg -version` funciona en tu terminal o define la ruta exacta del binario en `FFMPEG_BIN` dentro de `.env`.
- **Una llave de IA o stock no responde:** abre el panel `Gateway local :8787` o el popup de la extensión Chrome y pulsa **Verificar llaves reales** para identificar de inmediato qué proveedor falló y si el problema es cuota, clave inválida o red.
- **No se ven cambios tras actualizar:** recarga la extensión en `chrome://extensions` y verifica que `dist/` del Gateway fue recompilado con `npm run build`.
