# Módulos de Viral Factory Studio: cómo encenderlos tú mismo

Todas las claves viven en `viral-factory-gateway\.env`. **Nunca las pegues en un chat.**

## Paso a paso

1. Doble clic en **`Agregar modulos al .env.bat`** (carpeta del proyecto).
   - Agrega al final de tu `.env` solo las variables que faltan, **vacías**.
   - Antes guarda una copia: `.env.respaldo-AAAAMMDD-HHMMSS`.
   - No borra ni cambia ninguna línea tuya y no muestra ninguna clave.
2. Abre el `.env` con el Bloc de notas (el .bat te lo ofrece).
3. Pega tu clave **después del `=`**, sin espacios ni comillas. Si tienes varias claves del mismo servicio, sepáralas con comas.
4. Guarda y reinicia con **«Apagar Viral Factory.bat»** y luego **«Encender Viral Factory.bat»**.
5. Comprueba el estado en el Studio, en **«Qué puede hacer tu equipo hoy»**.

**Para apagar un módulo:** deja su clave vacía (o pon `#` delante de la línea) y reinicia.

## Qué aporta cada módulo

| Variable | Coste | Qué mejora en el vídeo | Dónde se consigue |
|---|---|---|---|
| `GEMINI_API_KEYS` | gratis | Guiones, ganchos y plan visual más inteligentes | https://aistudio.google.com/apikey |
| `CEREBRAS_API_KEYS` | gratis | IA de texto muy rápida (más respaldo) | https://cloud.cerebras.ai |
| `PEXELS_API_KEYS` | gratis | Más vídeo de archivo (si Pexels vuelve a dar claves) | https://www.pexels.com/api/ |
| `FREESOUND_API_KEYS` | gratis | Efectos de sonido con licencia | https://freesound.org/apiv2/apply |
| `GIPHY_API_KEY` | gratis | GIFs para humor | https://developers.giphy.com |
| `YTDLP_BIN` | gratis | Radar: lee datos y subtítulos de vídeos (no descarga) | ruta a `yt-dlp.exe` |
| `REMOTE_GPU_URL` / `REMOTE_GPU_TOKEN` | gratis | Vídeo IA potente en una GPU de Kaggle/Colab | se configura con la guía de GPU remota |
| `CLOUDINARY_*` | cupo gratis | Guardar vídeos en la nube (opcional) | https://cloudinary.com |
| `MISTRAL_` / `DEEPSEEK_` / `OPENAI_` / `ANTHROPIC_` / `XAI_API_KEYS` | de pago | Otras IA de texto | consola de cada proveedor |
| `PIKA_API_KEYS`, `SHOTSTACK_API_KEYS` | de pago | Vídeo IA / exportación en la nube | — |

**Ya configurados en tu PC:**
- Texto: Groq, SambaNova, NVIDIA, Hugging Face, OpenRouter y Cloudflare.
- Imagen: Cloudflare.
- Archivo: Pixabay, Unsplash y Coverr.
- Voz: ElevenLabs.
- YouTube API.
- Las claves de los motores de vídeo de pago, que siguen bloqueados.

## Motores de pago

Aunque tengan clave, **no gastan nada** mientras `VF_ALLOW_PAID_VIDEO_ENGINES=0`. Es tu decisión, no la del instalador, que no toca esa línea. Si un día la pones en `1`, cada vídeo además necesita un presupuesto aprobado (`videoBudgetUsd`) y nunca se pasa de él.

## Vídeo IA gratis sin clave nueva (Spaces de Hugging Face)

Funciona con tu `HUGGINGFACE_API_KEYS` actual. Una cuenta gratuita tiene una cuota diaria de GPU; con más cuota hay más escenas IA por día.

| Generador | Tipo | Estado |
|---|---|---|
| Wan 2.2 | imagen → vídeo | comprobado |
| LTX-Video 0.9.8 | texto/imagen → vídeo | comprobado |
| **LTX-2.5** | texto → vídeo | nuevo (v14.7) |
| **LTX-2.3** | imagen → vídeo | nuevo (v14.7) |
| **HunyuanVideo 1.5** | imagen → vídeo | nuevo (v14.7) |
| CogVideoX-5B | texto → vídeo, horizontal | sin comprobar |
| AnimateDiff-Lightning | animación corta | sin comprobar |

Los que no están comprobados se usan solo como respaldo, nunca como primera opción.

## Equipo de agentes IA (Director, Productor, Inspector)

No necesita ninguna clave nueva: usa la IA de texto que ya tengas (Cloudflare) y, para que el Inspector mire fotogramas, una clave de Groq u OpenRouter. Sin ninguna, todo funciona igual con las reglas de siempre y el informe del vídeo dice «reglas» en vez de «IA».

Variables opcionales en `viral-factory-gateway/.env` (ver `.env.example`):

| Variable | Defecto | Para qué |
|---|---|---|
| `VF_AGENTS` | `auto` | `off` apaga los agentes (reglas) |
| `VF_AGENT_PROVIDERS` | `groq,cloudflare,openrouter,gemini` | orden de proveedores |
| `VF_INSPECTOR_VISION` | `auto` | visión del Inspector |
| `VF_INSPECTOR_MIN_SCORE` | `70` | nota mínima |
| `VF_INSPECTOR_MAX_RETRIES` | `1` | arreglos automáticos |
| `VF_INSPECTOR_TRANSCRIBE` | `off` | `on` compara el audio con el guion |

En el Studio: casilla «Equipo de agentes» en el Modo IA, informe del equipo bajo cada vídeo, «Corregir con el Inspector», chip «Estado del equipo» y Sala de control. Tras cambiar `.env` hay que reiniciar el Gateway.
