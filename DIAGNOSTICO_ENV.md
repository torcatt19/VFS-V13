# Diagnóstico del `.env` del Gateway — 11-dic-2026

**Proyecto:** Viral Factory Studio · `viral-factory-gateway`
**Comparado:** tu plantilla consolidada (la que adjuntaste), el `.env` instalado en el PC, el `.env.example` anterior del Gateway y el código real (`src/core/config.ts`, `app.ts`, `core/db`).
**Método:** solo nombres y valores no secretos. No se ha mostrado ni copiado ninguna clave. Tampoco se ha llamado a ningún proveedor, ni encendido o reiniciado el Gateway, ni modificado el `.env`.

## 1. Causa exacta del error 401 (comprobada con el código real)

- El `.env` instalado (7061 bytes) es **idéntico a la plantilla**: los mismos 94 nombres y los mismos 18 valores no secretos. **Las 76 variables de claves están vacías**, `LICENSE_TOKENS` incluida.
- Con `LICENSE_TOKENS` vacía, el código (`config.ts`) acepta solo el token interno `vf_dev_local_token`. El Studio (`gatewayClient.ts`) y la extensión (`popup.js` y `background.js`) envían `Ant.1998`, y el Gateway lo rechaza con **401**.
- He cargado tu plantilla con el `loadGatewayConfig` real: el resultado es la licencia `vf_dev_local_token` y que «acepta Ant.1998» es **falso**.
- El guion M2 falla porque no hay **ninguna** clave de IA de texto ni de Cloudflare.
- **Solución:** escribir en `LICENSE_TOKENS` un token nuevo con el formato `token:plan:créditos` y poner **ese mismo** token en los Ajustes del Studio y de la extensión. Además, añadir al menos una clave gratuita de IA de texto. No lo he hecho yo, porque son credenciales y deben ser nuevas.

## 2. Clasificación de las variables (95 en la propuesta)

| Grupo | Variables | Estado en el código |
|---|---|---|
| Servidor y red | NODE_ENV, PORT, HOST, ALLOWED_EXTENSION_IDS, ALLOWED_EXTRA_ORIGINS, PUBLIC_GATEWAY_URL, RATE_LIMIT_MAX_PER_MIN, MEDIA_CACHE_TTL_SEC, INGEST_CACHE_TTL_SEC, INGEST_TIMEOUT_MS, YTDLP_BIN, FFMPEG_BIN | Antiguas. **Las lee el Gateway.** |
| Seguridad | LICENSE_TOKENS, ADMIN_API_KEY, WEBHOOK_SECRET | Antiguas. **Las lee el Gateway.** LICENSE_TOKENS es obligatoria. |
| IA de texto | GEMINI, GROQ, CEREBRAS, SAMBANOVA, NVIDIA, HUGGINGFACE, OPENROUTER, MISTRAL, DEEPSEEK, OPENAI, ANTHROPIC y XAI (`_API_KEYS`), más los 6 `_DEFAULT_MODEL` | Antiguas. **Las lee el Gateway.** Si un modelo queda vacío, se usa el predeterminado del código. |
| Medios | YOUTUBE_DATA_API_KEY(S), PEXELS, PIXABAY, UNSPLASH_ACCESS, COVERR, FREESOUND, **GIPHY_API_KEY** | Antiguas. **Las lee el Gateway.** GIPHY_API_KEY **faltaba** en la plantilla nueva; la he recuperado de la configuración anterior. |
| Cloudflare, voz y exportación | CLOUDFLARE_* (4), ELEVENLABS_* (2), SHOTSTACK_* (2), CLOUDINARY_* (3), DATABASE_URL | Antiguas. **Las lee el Gateway.** |
| GPU propia | REMOTE_GPU_* (3), COMFYUI_URL, COMFYUI_WORKFLOW_FILE, COMFYUI_WORKFLOW_MODEL | Antiguas. **Las lee el Gateway.** |
| Agregadores de vídeo | JSON2VIDEO_API_KEYS, APIFRAME_API_KEYS, FAL_API_KEYS | Antiguas. **Las lee el Gateway** y tienen adaptador real. |
| Agregadores, nombres nuevos | FAL_VIDEO_API_KEYS, REPLICATE_VIDEO_API_KEYS, WAVESPEED_VIDEO_API_KEYS, APIFRAME_VIDEO_API_KEYS | Nuevas (v13). **Las lee el Gateway** y tienen adaptador real. |
| Vídeo directo | KLING_API_KEYS, KLING_ACCESS_KEYS, KLING_SECRET_KEYS, RUNWAY, LUMA, GOOGLE_VEO, GOOGLE_AI_STUDIO, MINIMAX, HAILUO, PIKA, WAN, HUNYUAN, PIXVERSE, VIDU, KREA (`_API_KEYS`) | Nuevas. **Solo se comprueba si existen (sí/no)**, para mostrarlas en la matriz. **No hay adaptador**: rellenarlas no activa ningún motor. |
| Política de gasto | VF_ALLOW_PAID_VIDEO_ENGINES, VFS_VIDEO_ALLOW_PROVIDER_FALLBACK, VFS_VIDEO_REQUIRE_COST_CHECK | **Activas.** «REQUIRE_COST_CHECK=false» se ignora porque el control está forzado en el código. |
| Leídas pero sin efecto | VFS_VIDEO_DEFAULT_PROVIDER, VFS_VIDEO_DEFAULT_MODEL, VFS_VIDEO_MAX_DURATION_SECONDS | Nuevas. Se leen, pero **nada las usa todavía**. MAX_DURATION se recorta a 60 aunque pongas 300. |
| **Sin integración** | GOOGLE_VERTEX_AI_PROJECT_ID, GOOGLE_VERTEX_AI_LOCATION, WAN_PROVIDER, WAN_ENDPOINT, WAN_MODEL, HUNYUAN_PROVIDER, HUNYUAN_ENDPOINT, HUNYUAN_MODEL | **El código no las lee.** Se conservan, marcadas como reservadas. |

El código también lee variables opcionales que no estaban en la plantilla. Ninguna hace falta, porque todas tienen un valor por defecto seguro:

- CLOUDFLARE_IMAGE_MODEL, CLOUDFLARE_TEXT_MODEL, CLOUDFLARE_IMAGE_LONG_SIDE, CLOUDFLARE_AI_BASE
- COMFYUI_TOKEN
- OPENAI_COMPAT_VIDEO_URL, OPENAI_COMPAT_VIDEO_MODEL, OPENAI_COMPAT_VIDEO_API_KEY(S)
- FAL_VIDEO_MODEL, WAVESPEED_VIDEO_MODEL, OPENROUTER_VIDEO_MODEL
- VF_STATE_FILE, VF_VIDEO_EVIDENCE_FILE
- PG* (PGHOST y demás), PG_BIN_DIR

El `.env.example` de la raíz (`GEMINI_API_KEY` y `APP_URL`) es un resto de AI Studio. El Studio no lee ninguna variable de entorno.

## 3. Nombres en singular y en plural (comprobado en `config.ts`)

| Pareja | Comportamiento real | Recomendación |
|---|---|---|
| YOUTUBE_DATA_API_KEY / YOUTUBE_DATA_API_KEYS | Se usa la **singular**; la plural solo si la singular está vacía. Es **una sola clave**, sin rotación: una lista con comas se enviaría entera y fallaría. | Rellena **solo la singular**. |
| FAL_API_KEYS / FAL_VIDEO_API_KEYS | Las dos, más FAL_KEY y FAL_API_KEY, se **juntan en la misma reserva** sin duplicados. | Rellena **solo una**. |
| APIFRAME_API_KEYS / APIFRAME_VIDEO_API_KEYS | Se juntan en la misma reserva, igual que APIFRAME_API_KEY. | Rellena **solo una**. |
| REPLICATE_API_KEYS (antigua) / REPLICATE_VIDEO_API_KEYS (nueva) | Misma reserva. | La plantilla usa la nueva y basta con esa. |
| WAVESPEED_API_KEYS / WAVESPEED_VIDEO_API_KEYS | Misma reserva. | Usa la nueva. |
| GEMINI_API_KEYS / GOOGLE_AI_STUDIO_API_KEYS / GOOGLE_VEO_API_KEYS | Las tres son **distintas**. La primera es para texto y voz con Gemini; las otras dos solo marcan «hay clave» para Veo, que no tiene adaptador. | No las mezcles. |
| KLING_API_KEYS / KLING_ACCESS_KEYS + KLING_SECRET_KEYS | Basta con la primera o con la pareja. Solo se usa para saber si existe. | — |

## 4. Duplicados, incompatibilidades y sobrescrituras

- **No hay nombres repetidos**, ni en la plantilla ni en el `.env` instalado. Si alguna vez hay uno, el Gateway usa la **última** aparición.
- **Incompatibilidades:**
  - `VFS_VIDEO_MAX_DURATION_SECONDS=300` no tiene efecto y el código la limitaría a 60.
  - `HOST` debe seguir en `127.0.0.1`: si se borra, el código escucha en `0.0.0.0`, abierto a la red.
- **Sobrescrituras:** el sistema no define estas variables, así que el `.env` manda.
- **Pérdida respecto a la configuración anterior:** solo `GIPHY_API_KEY`, que ya está recuperada.

## 5. Control de gasto en el backend (punto 7)

**Bloqueado correctamente (comprobado con el código real y tu plantilla, sin llamadas externas):**

- **Generación de vídeo con IA** (`createVideoGenerationJob`). Pasan por aquí todas sus vías de entrada:
  - el Studio y la extensión (`/v1/render/video`);
  - el agente de Producción automática (escenas con IA y tarjetas);
  - la comparación de motores, en modo estricto;
  - la rama Replicate de `/v1/render/generate`;
  - los reintentos del director.
- Con `VF_ALLOW_PAID_VIDEO_ENGINES=0` quedan **bloqueados**, incluso con aprobación de la petición:
  - json2video, apiframe, replicate, fal, wavespeed, openrouter y shotstack;
  - kling, runway, veo, elevenlabs y openai;
  - **cualquier proveedor desconocido**.
- Solo quedan permitidos ffmpeg_local, comfyui, remote_gpu (tu propia GPU) y huggingface (cupo gratuito de tu cuenta, sin cobro).
- Con el interruptor a 1, un **coste desconocido sigue bloqueando**.
- Si pides un motor concreto y está bloqueado, **se detiene** con un `402 PAID_BLOCKED`; no se sustituye por otro.
- Los respaldos solo usan motores permitidos y, con `FALLBACK=false`, no hay ninguno.
- Las 5 pruebas de spend-guard pasan.
- **Exportación:** la exportación en la nube a Shotstack exige el interruptor; si no, se exporta en local.
- **Colas y reinicios:** un trabajo interrumpido no se vuelve a enviar solo («Puedes reintentar sin costo duplicado»). Al reintentar se repite el control.

**Huecos encontrados.** El control de gasto todavía **no cubre** estas rutas:

| # | Ruta | Riesgo |
|---|---|---|
| G1 | `POST /v1/render/generate` con `provider: "shotstack"` | Llama a Shotstack directamente, **sin spend-guard**. Basta con que exista SHOTSTACK_API_KEYS. |
| G2 | El mismo endpoint con `provider: "cloudinary"` | Subida a Cloudinary sin control de gasto (tiene plan gratuito, con su cupo). |
| G3 | Voz (TTS) | La prioridad automática es Edge, Windows, **Gemini** y **OpenAI**. Si fallan las gratuitas y hay clave de Gemini u OpenAI, se usan sin control. ElevenLabs solo se usa si se pide. |
| G4 | IA de texto (guion, agentes) | La prioridad automática incluye **Mistral, DeepSeek, OpenAI, Claude y Grok**, que son de pago por token. Hay respaldo automático **sin control de gasto**. Lo mismo ocurre con la transcripción de OpenAI. |
| G5 | Validación en vivo de proveedores (`account`) | Solo se ejecuta si pulsas «validar». Usa consultas de 0 USD, pero envía tus claves a cada proveedor. |

**Riesgo hoy: nulo en la práctica**, porque esas claves están vacías. **En cuanto pegues una clave de OpenAI, Anthropic, xAI, DeepSeek, Mistral o Shotstack, esas rutas podrían gastar.**

Mientras no se corrijan, la regla es: **deja vacías las claves de pago**. La propuesta las marca como tales.

Para cerrar G1–G4 propongo un parche pequeño, pendiente de tu autorización:

- aplicar `decideSpend` en `createGenerateJob` (Shotstack y Cloudinary);
- en el TTS, saltar gemini, openai y elevenlabs salvo que se cumplan las dos llaves;
- en el router de texto, excluir los proveedores de pago de la prioridad automática salvo que se cumplan las dos llaves.

## 6. Entregables (no tocan el `.env`)

- `viral-factory-gateway\ENV_DEFINITIVO_PROPUESTO.txt`: la versión definitiva, con 95 variables, sin credenciales y con cada una marcada como LEE, ALIAS, SIN EFECTO o RESERVADA.
- `Revisar env.bat`: revisa el `.env` sin mostrar ningún valor. Indica qué falta, detecta parejas duplicadas y errores de formato, y avisa de las claves de pago.
- `Aplicar env definitivo.bat`: **solo si tú lo ejecutas y escribes SI**.
  1. Hace una copia de seguridad, `.env.respaldo-AAAAMMDD-HHMMSS`, y comprueba que es idéntica al original.
  2. Fusiona el `.env` con la propuesta: **conserva todos tus valores no vacíos** y añade al final las variables que no estén en la propuesta, sin borrar nada.
  3. Fija las 3 variables de gasto en 0, false y true.
  4. Comprueba que no se ha perdido ningún valor; si se perdiera alguno, no escribe nada.
  - No enciende ni reinicia el Gateway.
  - Probado en Linux con un `.env` ficticio, no en tu PC.
- La copia de seguridad del `.env` actual **no la he hecho**, porque todavía no se ha modificado nada. La crea `Aplicar env definitivo.bat` justo antes de cambiar el archivo. Las copias `.env.respaldo-*` quedan excluidas de git y de los respaldos .zip.
