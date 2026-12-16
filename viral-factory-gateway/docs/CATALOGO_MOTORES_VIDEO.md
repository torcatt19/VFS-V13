# Catálogo modular de generadores de vídeo — Viral Factory Studio

> Generado el 2026-12-10 a partir de `src/engines/video-catalog/catalog-data.ts`. Trabajo realizado en una **copia aislada**; el proyecto principal no se modificó. Presupuesto: **0 USD**.
> **Ningún motor se declara funcional.** No existe todavía ningún vídeo generado por IA a partir de una descripción: los conectores se probaron únicamente contra servidores simulados.

## 0. Resultado en los tres grupos pedidos

| Grupo | Nº | Contenido |
|---|---|---|
| **Conectados y probados** (generan vídeo de verdad, verificado y revisado por una persona) | **0** | Ninguno. Es lo correcto: no se ha generado ningún vídeo real. |
| **Preparados para conectar** (adaptador implementado, falta URL / credencial / servidor / autorización) | **32** | 3 por vías sin coste por llamada (ComfyUI/GPU propia/pasarela gratuita de terceros): Wan 2.2, AnimateDiff, CogVideoX-Flash via pasarela gratuita de terceros. 29 comerciales **desactivados y sin credenciales**: Wan 2.1, LTX-Video 0.9.x, LTX-2.5, HunyuanVideo, CogVideoX, Mochi 1, I2VGen-XL, Pyramid-Flow, VideoCrafter2, ToonCrafter, PIA, Wan 2.5 / 2.7 / 3.0, MiniMax H3, Hailuo 02 / 2.3 / video-01, Kling 2.5 / 3 / 4.0, Seedance 1 / 1.5 / 2.0 / 2.5, Veo 3.1, Gemini Omni 1.1/1.2 Flash, Runway Gen-4.5, Luma Ray 3.2 / Dream Machine, PixVerse v4 - v6, Vidu Q3 / Q4, Grok Imagine Video, HappyHorse 1.0 / 1.1, Leonardo Motion 2.0, P-Video, FLUX 3 Video, VEED Fabric 1.0, DreamActor M2.0. |
| **Investigados** (identificados; requieren desarrollo o validación) | **22** | Wan 2.2 Animate / S2V / Wan-Dancer, HunyuanVideo 1.5, Kandinsky 6.0 Video, FramePack / FramePack F1, LongCat-Video, LongCat-Video-Avatar 1.6, Ovi 1.1, SkyReels V2, SkyReels V3, MAGI-2 Preview, Open-Sora 2.0, Step-Video-T2V, Stable Video Diffusion, ModelScope / DAMO text-to-video 1.7B, Index-AniSora, HoloCine, JoyAI-Echo, SANA-Video, Hotshot-XL, Zeroscope v2 XL, Pika H3 Flex, Sora 2. |

Distinción solicitada, tal como la calcula el Gateway (`GET /v1/engines/summary`):

- **Adaptadores implementados (8):** `comfyui`, `remote_gpu`, `openai_compat`, `openrouter`, `fal`, `wavespeed`, `replicate`, `apiframe` (nuevos en este trabajo: `comfyui`, `openai_compat`, `openrouter`, `fal`, `wavespeed`; ya existían: `remote_gpu` —entrega anterior—, `replicate` —ampliado con los modelos verificados del catálogo— y `apiframe`).
- **Proveedores gratuitos conectados:** 0 (ninguno: no hay servidor ComfyUI, GPU remota ni pasarela configurados en este entorno).
- **Motores alcanzables solo por una vía comercial, preparados para una activación futura autorizada:** 29 (incluye modelos abiertos que hoy solo tienen una vía alojada de pago, p. ej. vía Replicate). Todas las vías de pago nuevas exigen la **doble activación** descrita en la sección 5 y están **desactivadas y sin credenciales**.

## 1. Catálogo (54 entradas; 44 más allá de Wan, LTX-Video, HunyuanVideo, CogVideoX y Mochi)

Leyenda de calidad (`tier`): **S** referencia del mercado, **A** muy bueno, **B** utilizable, **C** limitado, **D** obsoleto/experimental. Es una **estimación editorial** a partir de las fuentes; VFS no ha medido la calidad de ninguno.
Los campos que no se pudieron comprobar figuran en la sección 8 y **no se rellenaron de memoria**.

| # | Motor | Desarrollador | Acceso | Tipo | Cal. | Duración · resolución | VRAM autoalojado | Licencia → comercial | Gratis / coste | Madurez | Estado en el Gateway |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Wan 2.2 (T2V-A14B / I2V-A14B / TI2V-5B)** ([repo](https://github.com/Wan-Video/Wan2.2)) | Alibaba (Wan-Video) | código abierto + comercial | t2v/i2v | A | ~5 s por clip (TI2V-5B: 720p 24 fps) · 480p-720p | TI2V-5B ~24 GB con offload; A14B ~80 GB; cuantizaciones GGUF comunitarias ~6-16 GB (ComfyUI-GGUF) | Apache-2.0 → uso comercial: sí | Pesos libres (autoalojado). No se verifico ninguna API gratuita. · Autoalojado: coste de la GPU. Alojado: de pago (Replicate/WaveSpeed). | production | preparado (falta configurar) vía comfyui |
| 2 | **Wan 2.1 (1.3B / 14B)** (repo sin verificar: Wan-Video/Wan2.1) | Alibaba (Wan-Video) | código abierto + comercial | t2v/i2v | B | ~5 s · 480p-720p | no verificado en las fuentes consultadas | Apache-2.0 (no reverificado en esta sesion) → uso comercial: no verificado | Pesos libres. · Autoalojado: coste de la GPU. Replicate: de pago. | stable | preparado (falta configurar) vía replicate (pago) |
| 3 | **Wan 2.2 Animate / S2V / Wan-Dancer** (repo sin verificar: Wan-Video/Wan2.2) | Alibaba (Wan-Video) | código abierto | v2v/talking/r2v | A | no verificado · no verificado | Animate-14B / S2V-14B: no verificado (modelos de 14B) | Apache-2.0 (Wan-Dancer: pesos abiertos en HF, Apache 2.0) → uso comercial: sí | Pesos libres. · Coste de la GPU. | stable | investigado |
| 4 | **LTX-Video 0.9.x (13B distilled)** (repo sin verificar: Lightricks/LTX-Video) | Lightricks | código abierto + comercial | t2v/i2v | B | no verificado · no verificado | no verificado | no verificado (licencia de la familia LTX) → uso comercial: no verificado | Pesos libres; HF Inference Providers lo recomienda. · Autoalojado o proveedores de pago. | legacy | preparado (falta configurar) vía replicate (pago) |
| 5 | **LTX-2.5 (Fast / Pro)** ([repo](https://github.com/Lightricks/LTX-2)) | Lightricks | código abierto + comercial | t2v/i2v/multishot | A | multi-plano en una ejecucion (duracion maxima no indicada) · hasta 4K segun fuente · audio | 32 GB con FP8 (la guia LTX tambien cita A100/H100 y 80 GB: conflicto) | LTX-2.x Community License (gratis por debajo de 10 M USD de ingresos) segun VD/LTXG; fal afirma Apache-2.0: CONFLICTO → uso comercial: condicional | Pesos libres bajo la licencia comunitaria. · Autoalojado: GPU. fal: ~0.08 USD/s (LTX-2.3 Pro 1080p). | production | preparado (falta configurar) vía fal (pago) |
| 6 | **HunyuanVideo** (repo sin verificar: Tencent-Hunyuan/HunyuanVideo) | Tencent | código abierto + comercial | t2v | B | no verificado · 720p | 60-80 GB a 720p | Licencia Tencent (excluye UE/Reino Unido/Corea del Sur) → uso comercial: condicional | Pesos con licencia propia. · Autoalojado: GPU grande. Replicate: de pago. | stable | preparado (falta configurar) vía replicate (pago) |
| 7 | **HunyuanVideo 1.5** ([repo](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5)) | Tencent | código abierto | t2v/i2v | A | clips largos segun la fuente (sin cifra) · no verificado | ~14 GB con offload (VD) / 80 GB+ sin cuantizar (LTXG): CONFLICTO | Licencia Tencent (excluye UE/Reino Unido/Corea del Sur) → uso comercial: condicional | Pesos con licencia propia. · Coste de la GPU. | stable | investigado |
| 8 | **CogVideoX (2B / 5B / 1.5)** (repo sin verificar: THUDM/CogVideo) | Zhipu AI | código abierto | t2v/i2v | B | clips cortos · no verificado | 2B ~4 GB con optimizaciones de diffusers; 1.5 ~10 GB (TC) o 40 GB+ (LTXG): CONFLICTO | 2B Apache-2.0; 5B licencia CogVideoX; 1.5 Apache-2.0 (LTXG) → uso comercial: condicional | Pesos libres. El unico candidato de API a 0 USD (cogvideox-flash) esta en su propia entrada. · Coste de la GPU. | stable | preparado (falta configurar) vía replicate (pago) |
| 9 | **Mochi 1** (repo sin verificar: genmoai/mochi) | Genmo | código abierto | t2v | B | no verificado · 480p | ~22 GB | Apache-2.0 → uso comercial: sí | Pesos libres. · Coste de la GPU. | stable | preparado (falta configurar) vía replicate (pago) |
| 10 | **Kandinsky 6.0 Video (Lite 3B)** ([repo](https://github.com/kandinskylab/kandinsky-6)) | Kandinsky Lab | código abierto | t2v/i2v | B | 5 s · 480x864 · audio | Lite 3B: 16 GB | MIT → uso comercial: sí | Pesos libres (MIT). · Coste de la GPU. | experimental | investigado |
| 11 | **FramePack / FramePack F1** ([repo](https://github.com/lllyasviel/FramePack)) | lllyasviel | código abierto | i2v | B | 60-120 s por imagen (segun la fuente) · no verificado | 6 GB (VD) | Codigo Apache-2.0; licencia de pesos no indicada → uso comercial: no verificado | Codigo y pesos libres. · Coste de la GPU (la mas baja del catalogo: 6 GB). | stable | investigado |
| 12 | **LongCat-Video** ([repo](https://github.com/meituan-longcat/LongCat-Video)) | Meituan | código abierto | t2v/i2v/v2v | B | largo por encadenamiento · no verificado | no verificado | MIT → uso comercial: sí | Pesos libres (MIT). · Coste de la GPU. | stable | investigado |
| 13 | **LongCat-Video-Avatar 1.6** (repo sin verificar: meituan-longcat/LongCat-Video) | Meituan | código abierto | talking | B | no verificado · no verificado | no verificado | MIT (familia LongCat; no reverificado) → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | experimental | investigado |
| 14 | **Ovi 1.1 (video + voz conjuntos)** (repo sin verificar: character-ai/Ovi) | Character.AI | código abierto | t2v/i2v/talking | B | no verificado · no verificado · audio | 32 GB / 24 GB con fp8 | Apache-2.0 → uso comercial: sí | Pesos libres. · Coste de la GPU. | experimental | investigado |
| 15 | **SkyReels V2 (diffusion forcing)** (repo sin verificar: SkyworkAI/SkyReels-V2) | Skywork | código abierto | t2v/i2v | B | longitud "infinita" segun la fuente · no verificado | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | stable | investigado |
| 16 | **SkyReels V3**  | Skywork | código abierto | t2v/i2v/r2v/talking | A | no verificado · no verificado | <24 GB en modo de poca VRAM | Skywork Community License → uso comercial: condicional | Pesos bajo licencia comunitaria. · Coste de la GPU. | stable | investigado |
| 17 | **MAGI-2 Preview**  | Sand AI | código abierto | t2v/i2v | B | no verificado · no verificado | 8 GPUs Hopper | Apache-2.0 → uso comercial: sí | Pesos libres, pero requiere un cluster. · Inviable sin cluster. | experimental | investigado |
| 18 | **Open-Sora 2.0** (repo sin verificar: hpcaitech/Open-Sora) | HPC-AI Tech | código abierto | t2v/i2v | C | no verificado · no verificado | >50 GB (VD) / 24 GB+ con optimizacion de memoria (LTXG): CONFLICTO | Apache-2.0 → uso comercial: sí | Codigo, entrenamiento y pesos abiertos. · Coste de la GPU. | stable | investigado |
| 19 | **Step-Video-T2V** (repo sin verificar: stepfun-ai/Step-Video-T2V) | StepFun | código abierto | t2v | B | no verificado · no verificado | ~80 GB | MIT → uso comercial: sí | Pesos libres. · GPU de 80 GB. | stable | investigado |
| 20 | **Stable Video Diffusion (SVD)** (repo sin verificar: Stability-AI/generative-models) | Stability AI | código abierto | i2v | C | clips muy cortos · no verificado | 8-16 GB | Stability Community License → uso comercial: condicional | Pesos con licencia comunitaria. · Coste de la GPU. | legacy | investigado |
| 21 | **AnimateDiff** (repo sin verificar: guoyww/AnimateDiff) | comunidad (guoyww et al.) | código abierto | t2v/i2v | C | clips muy cortos (bucles) · baja | no verificado | no verificado → uso comercial: no verificado | Pesos y nodos ComfyUI libres. · Coste de la GPU. | legacy | preparado (falta configurar) vía comfyui |
| 22 | **I2VGen-XL** (repo sin verificar: ali-vilab/i2vgen-xl) | Alibaba (ali-vilab) | código abierto | i2v | D | no verificado · no verificado | ~16 GB | MIT segun HFG; Replicate lo marca como no comercial: CONFLICTO → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | legacy | preparado (falta configurar) vía replicate (pago) |
| 23 | **Pyramid-Flow**  | comunidad (jy0205) | código abierto | t2v/i2v | C | no verificado · no verificado | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | legacy | preparado (falta configurar) vía replicate (pago) |
| 24 | **VideoCrafter2**  | AILab-CVC | código abierto | t2v | D | no verificado · baja | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | legacy | preparado (falta configurar) vía replicate (pago) |
| 25 | **ModelScope / DAMO text-to-video 1.7B**  | Alibaba DAMO | código abierto | t2v | D | ~2 s · 256x256 | no verificado | no verificado → uso comercial: no verificado | Pesos libres. El Gateway ya lo usa via HF (text-to-video-ms-1.7b). · HF Inference: cuota no verificada. | legacy | investigado |
| 26 | **ToonCrafter**  | comunidad (Doubiiu; Replicate fofr) | código abierto | i2v | B | interpolacion corta · no verificado | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | stable | preparado (falta configurar) vía replicate (pago) |
| 27 | **Index-AniSora (V1-V3.2)** ([repo](https://github.com/bilibili/Index-anisora)) | Bilibili | código abierto | t2v/i2v | A | no verificado · no verificado | V3.1: 12 GB | Apache-2.0 (V2/V3) → uso comercial: sí | Pesos en HF (IndexTeam/Index-anisora) y ModelScope. · Coste de la GPU. | stable | investigado |
| 28 | **HoloCine** ([repo](https://github.com/yihao-meng/HoloCine)) | yihao-meng et al. | código abierto | t2v/multishot | B | 241 fotogramas (~15 s) multiplano · no verificado | no verificado (sobre Wan2.2-T2V-A14B; requiere FlashAttention) | CC BY-NC-SA 4.0 (solo academico) → uso comercial: no | Pesos libres no comerciales. · GPU grande. | experimental | investigado |
| 29 | **JoyAI-Echo (Echo-LongVideo)** ([repo](https://github.com/jd-opensource/JoyAI-Echo)) | JD Open Source | código abierto | t2v/multishot | B | 10+ minutos multiplano con memoria y agente director · no verificado | no verificado (basado en LTX-2) | Academico/no comercial + licencia comunitaria de LTX-2 → uso comercial: no | Pesos libres no comerciales. · GPU grande. | experimental | investigado |
| 30 | **SANA-Video** ([repo](https://github.com/NVlabs/Sana)) | NVIDIA (NVlabs) | código abierto | t2v/i2v | B | hasta 1 minuto a 16 fps · hasta 2K | no indicado (desplegable en RTX 5090) | no especificada en la pagina → uso comercial: no verificado | La pagina dice "code and model will be publicly released": disponibilidad dudosa. · GPU de gama alta. | experimental | investigado |
| 31 | **Hotshot-XL**  | Hotshot | código abierto | t2v | D | GIF corto · baja | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | legacy | investigado |
| 32 | **PIA (Personalized Image Animator)**  | open-mmlab | código abierto | i2v | D | muy corto · baja | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | legacy | preparado (falta configurar) vía replicate (pago) |
| 33 | **Zeroscope v2 XL**  | cerspense | código abierto | t2v | D | muy corto · 576x320 | no verificado | no verificado → uso comercial: no verificado | Pesos libres. · Coste de la GPU. | legacy | investigado |
| 34 | **CogVideoX-Flash via pasarela gratuita de terceros (NovAI)**  | Zhipu (modelo) / NovAI (pasarela) | API con cuota gratuita | t2v | C | clips cortos · no verificado | n/a (servicio alojado; no se autoaloja) | terminos no publicados → uso comercial: no verificado | Facturado a 0 USD segun el articulo; sin cuotas numericas ni terminos comerciales publicados; cola de baja prioridad. · 0 USD segun la fuente (SIN verificar). | experimental | preparado (falta configurar) vía openai_compat |
| 35 | **Wan 2.5 / 2.7 / 3.0 (alojados)**  | Alibaba | comercial | t2v/i2v/r2v/multishot | S | hasta 30 s (Wan 3.0, Replicate/OpenRouter) · 480p-1080p | n/a (servicio alojado; no se autoaloja) | servicio propietario (pesos de 2.5+ no publicados segun APIF) → uso comercial: condicional | No se verifico cuota gratuita. · OpenRouter Wan 3.0 desde 0.03 USD/s; fal Wan 2.7 0.10 USD/s (720p); Alibaba Model Studio 0.05-0.20 USD/s. | production | preparado (falta configurar) vía openrouter (pago) |
| 36 | **MiniMax H3** ([repo](https://github.com/MiniMax-AI/MiniMax-H3)) | MiniMax | comercial + código abierto | t2v/i2v | S | 4-15 s · 768p | 80 GB, o 24-32 GB con int8 y offload | Licencia comunitaria que EXCLUYE EE. UU., UE, Reino Unido y Corea del Sur → uso comercial: condicional | Pesos con licencia restringida. · API ~4.80 USD/min (AA) o 0.08 USD/s. | production | preparado (falta configurar) vía openrouter (pago) |
| 37 | **Hailuo 02 / 2.3 / video-01**  | MiniMax | comercial | t2v/i2v | A | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Algunos creditos de bienvenida segun APIF (sin cifra). · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 38 | **Kling 2.5 / 3 / 4.0**  | Kuaishou | comercial | t2v/i2v/r2v | S | Kling 4.0: 3-30 s (fal) · hasta 4K (V3 en fal) | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Plataforma de consumidor kling.ai: ~6 generaciones/dia, 720p, marca de agua, cola de 45 min a 2 h; SIN API gratuita. · API de pago (Replicate, fal, Apiframe). | production | preparado (falta configurar) vía apiframe (pago) |
| 39 | **Seedance 1 / 1.5 / 2.0 / 2.5**  | ByteDance | comercial | t2v/i2v | S | no verificado · 720p+ · audio | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Sin cuota gratuita verificada. · fal Seedance 2.0: 0.3034 USD/s (720p con audio). | production | preparado (falta configurar) vía replicate (pago) |
| 40 | **Veo 3.1 (+ Fast / Lite)**  | Google | comercial | t2v/i2v | S | no verificado · hasta 1080p+ · audio | n/a (servicio alojado; no se autoaloja) | servicio propietario (SynthID) → uso comercial: condicional | Sin cuota gratuita verificada. · API 0.05-0.60 USD/s; fal 0.20 (sin audio) / 0.40 (con audio) USD/s. | production | preparado (falta configurar) vía apiframe (pago) |
| 41 | **Gemini Omni 1.1/1.2 Flash (video)**  | Google | comercial | t2v/i2v/v2v | A | no verificado · no verificado · audio | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Sin cuota gratuita verificada. · Facturado por tokens (OpenRouter). | production | preparado (falta configurar) vía replicate (pago) |
| 42 | **Runway Gen-4.5**  | Runway | comercial | t2v/i2v/v2v | A | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Saldo inicial unico con marca de agua (APIF); las generaciones gratuitas terminaron segun ZSKY. · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 43 | **Luma Ray 3.2 / Dream Machine**  | Luma AI | comercial | t2v/i2v | A | no verificado · 720p en el plan gratis | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Web: ~10 generaciones/mes, 720p, con marca de agua (ZSKY); sin API gratuita. · API de pago. | production | preparado (falta configurar) vía replicate (pago) |
| 44 | **PixVerse v4 - v6**  | PixVerse | comercial | t2v/i2v | A | no verificado · 720p+ | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Sin cuota gratuita verificada. · fal PixVerse V6: 0.06 USD/s (720p). | production | preparado (falta configurar) vía replicate (pago) |
| 45 | **Vidu Q3 / Q4**  | Shengshu | comercial | t2v/i2v/r2v | A | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Sin cuota gratuita verificada. · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 46 | **Grok Imagine Video (1.0 / 1.5)**  | xAI | comercial | t2v/i2v | A | no verificado · no verificado · audio | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | El video gratuito de Grok termino segun ZSKY. · fal 0.05-0.07 USD/s. | production | preparado (falta configurar) vía replicate (pago) |
| 47 | **HappyHorse 1.0 / 1.1**  | Alibaba | comercial | t2v/i2v | A | no verificado · 720p+ | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Sin cuota gratuita verificada. · fal 0.14 USD/s (720p). | production | preparado (falta configurar) vía replicate (pago) |
| 48 | **Pika H3 Flex**  | Pika | comercial | t2v | A | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Web gratis: ~3 generaciones/dia, 720p y marca de agua grande (ZSKY); sin API gratuita. · API ~2.10 USD/min (AA). | production | investigado |
| 49 | **Leonardo Motion 2.0**  | Leonardo.Ai | comercial | i2v | B | no verificado · 720p | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Web: ~150 tokens/dia, movimiento muy limitado (ZSKY). · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 50 | **P-Video (familia PrunaAI)**  | PrunaAI | comercial | t2v/i2v/talking/r2v | B | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: no verificado | Sin cuota verificada. · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 51 | **FLUX 3 Video**  | Black Forest Labs | comercial | t2v/i2v | A | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: no verificado | Sin cuota verificada. · De pago (fal). | experimental | preparado (falta configurar) vía fal (pago) |
| 52 | **VEED Fabric 1.0 (avatar hablante)**  | VEED | comercial | talking | B | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: condicional | Sin cuota verificada. · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 53 | **DreamActor M2.0 (transferencia de movimiento)**  | ByteDance | comercial | v2v | A | no verificado · no verificado | n/a (servicio alojado; no se autoaloja) | servicio propietario → uso comercial: no verificado | Sin cuota verificada. · De pago. | production | preparado (falta configurar) vía replicate (pago) |
| 54 | **Sora 2**  | OpenAI | comercial | t2v/i2v | S | n/a · n/a | n/a (servicio alojado; no se autoaloja) | n/a → uso comercial: no verificado | Descontinuado: app cerrada el 2026-04-26 y API apagada el 2026-09-24 segun las fuentes. · n/a | discontinued | investigado |

**Vídeos de ejemplo reales:** no se recopilaron enlaces verificados a ejemplos por motor en esta sesión. Es un dato pedido que **queda pendiente** (se evitó citar vídeos de demostración no comprobados).

## 2. Clasificación por especialidad, calidad y tipo

| Especialidad | Gratuitos / abiertos (calidad) | Solo comerciales (calidad) |
|---|---|---|
| Cinematográfico | MiniMax H3 (S), Wan 2.2 (A), LTX-2.5 (A), HunyuanVideo 1.5 (A), SkyReels V3 (A), Wan 2.1 (B), LTX-Video 0.9.x (B), HunyuanVideo (B), Kandinsky 6.0 Video (B), Ovi 1.1 (B), SkyReels V2 (B), MAGI-2 Preview (B), Step-Video-T2V (B), HoloCine (B), JoyAI-Echo (B) | Wan 2.5 / 2.7 / 3.0 (S), Kling 2.5 / 3 / 4.0 (S), Seedance 1 / 1.5 / 2.0 / 2.5 (S), Veo 3.1 (S), Hailuo 02 / 2.3 / video-01 (A), Gemini Omni 1.1/1.2 Flash (A), Runway Gen-4.5 (A), Luma Ray 3.2 / Dream Machine (A), PixVerse v4 - v6 (A), Vidu Q3 / Q4 (A), Grok Imagine Video (A), HappyHorse 1.0 / 1.1 (A), Pika H3 Flex (A), FLUX 3 Video (A) |
| Realista | MiniMax H3 (S), Wan 2.2 (A), HunyuanVideo 1.5 (A), Wan 2.1 (B), LTX-Video 0.9.x (B), HunyuanVideo (B), CogVideoX (B), Mochi 1 (B), Step-Video-T2V (B), Open-Sora 2.0 (C) | Wan 2.5 / 2.7 / 3.0 (S), Kling 2.5 / 3 / 4.0 (S), Seedance 1 / 1.5 / 2.0 / 2.5 (S), Veo 3.1 (S), Hailuo 02 / 2.3 / video-01 (A), Gemini Omni 1.1/1.2 Flash (A), Luma Ray 3.2 / Dream Machine (A), Grok Imagine Video (A), HappyHorse 1.0 / 1.1 (A), FLUX 3 Video (A) |
| Anime / dibujos | Index-AniSora (A), ToonCrafter (B), AnimateDiff (C) | PixVerse v4 - v6 (A), Vidu Q3 / Q4 (A) |
| Animación 2D/3D | Index-AniSora (A), ToonCrafter (B), AnimateDiff (C), PIA (D) | DreamActor M2.0 (A), Leonardo Motion 2.0 (B) |
| Fantasía / ciencia ficción | — ninguno — | Leonardo Motion 2.0 (B) |
| Terror | — ninguno — | Veo 3.1 (S) |
| Documental / histórico | — ninguno — | Veo 3.1 (S) |
| Publicidad / producto | LTX-2.5 (A) | Kling 2.5 / 3 / 4.0 (S), Seedance 1 / 1.5 / 2.0 / 2.5 (S), Runway Gen-4.5 (A), PixVerse v4 - v6 (A), Pika H3 Flex (A), P-Video (B), VEED Fabric 1.0 (B) |
| Movimiento complejo | MiniMax H3 (S), Wan 2.2 (A), Wan 2.2 Animate / S2V / Wan-Dancer (A), Wan 2.1 (B), Mochi 1 (B) | Wan 2.5 / 2.7 / 3.0 (S), Kling 2.5 / 3 / 4.0 (S), Seedance 1 / 1.5 / 2.0 / 2.5 (S), Hailuo 02 / 2.3 / video-01 (A), Runway Gen-4.5 (A) |
| Personas / rostros | Wan 2.2 (A), Wan 2.2 Animate / S2V / Wan-Dancer (A), HunyuanVideo (B), Mochi 1 (B), FramePack / FramePack F1 (B), LongCat-Video-Avatar 1.6 (B), Ovi 1.1 (B) | Kling 2.5 / 3 / 4.0 (S), Veo 3.1 (S), DreamActor M2.0 (A), VEED Fabric 1.0 (B) |
| Animales / naturaleza | CogVideoX (B), Stable Video Diffusion (C) | — |
| Vehículos | — ninguno — | Kling 2.5 / 3 / 4.0 (S) |
| Entornos | Wan 2.2 (A), Stable Video Diffusion (C) | Veo 3.1 (S), Luma Ray 3.2 / Dream Machine (A) |
| Largo / multiescena | LTX-2.5 (A), FramePack / FramePack F1 (B), LongCat-Video (B), SkyReels V2 (B), MAGI-2 Preview (B), HoloCine (B), JoyAI-Echo (B), SANA-Video (B) | Wan 2.5 / 2.7 / 3.0 (S) |
| Personajes / criaturas | Wan 2.2 Animate / S2V / Wan-Dancer (A), SkyReels V3 (A), FramePack / FramePack F1 (B) | Vidu Q3 / Q4 (A), DreamActor M2.0 (A) |
| Avatar hablante | Wan 2.2 Animate / S2V / Wan-Dancer (A), SkyReels V3 (A), Kandinsky 6.0 Video (B), LongCat-Video-Avatar 1.6 (B), Ovi 1.1 (B) | P-Video (B), VEED Fabric 1.0 (B) |
| Experimental | SANA-Video (B), Open-Sora 2.0 (C), AnimateDiff (C), Pyramid-Flow (C), CogVideoX-Flash via pasarela gratuita de terceros (C), I2VGen-XL (D), VideoCrafter2 (D), ModelScope / DAMO text-to-video 1.7B (D), Hotshot-XL (D), PIA (D), Zeroscope v2 XL (D) | — |

**Cobertura honesta:** no se encontró un modelo **dedicado** a terror ni a documental/histórico; solo el generalista comercial Veo 3.1 figura con esas especialidades *por prompt y estilo*. Publicidad/producto también la cubren generalistas comerciales. Lo único dedicado a anime/dibujos es **Index-AniSora** (abierto) y, en menor medida, ToonCrafter y PixVerse.

| Tipo | Motores |
|---|---|
| t2v | Wan 2.2, Wan 2.1, LTX-Video 0.9.x, LTX-2.5, HunyuanVideo, HunyuanVideo 1.5, CogVideoX, Mochi 1, Kandinsky 6.0 Video, LongCat-Video, Ovi 1.1, SkyReels V2, SkyReels V3, MAGI-2 Preview, Open-Sora 2.0, Step-Video-T2V, AnimateDiff, Pyramid-Flow, VideoCrafter2, ModelScope / DAMO text-to-video 1.7B, Index-AniSora, HoloCine, JoyAI-Echo, SANA-Video, Hotshot-XL, Zeroscope v2 XL, CogVideoX-Flash via pasarela gratuita de terceros, Wan 2.5 / 2.7 / 3.0, MiniMax H3, Hailuo 02 / 2.3 / video-01, Kling 2.5 / 3 / 4.0, Seedance 1 / 1.5 / 2.0 / 2.5, Veo 3.1, Gemini Omni 1.1/1.2 Flash, Runway Gen-4.5, Luma Ray 3.2 / Dream Machine, PixVerse v4 - v6, Vidu Q3 / Q4, Grok Imagine Video, HappyHorse 1.0 / 1.1, Pika H3 Flex, P-Video, FLUX 3 Video, Sora 2 |
| i2v | Wan 2.2, Wan 2.1, LTX-Video 0.9.x, LTX-2.5, HunyuanVideo 1.5, CogVideoX, Kandinsky 6.0 Video, FramePack / FramePack F1, LongCat-Video, Ovi 1.1, SkyReels V2, SkyReels V3, MAGI-2 Preview, Open-Sora 2.0, Stable Video Diffusion, AnimateDiff, I2VGen-XL, Pyramid-Flow, ToonCrafter, Index-AniSora, SANA-Video, PIA, Wan 2.5 / 2.7 / 3.0, MiniMax H3, Hailuo 02 / 2.3 / video-01, Kling 2.5 / 3 / 4.0, Seedance 1 / 1.5 / 2.0 / 2.5, Veo 3.1, Gemini Omni 1.1/1.2 Flash, Runway Gen-4.5, Luma Ray 3.2 / Dream Machine, PixVerse v4 - v6, Vidu Q3 / Q4, Grok Imagine Video, HappyHorse 1.0 / 1.1, Leonardo Motion 2.0, P-Video, FLUX 3 Video, Sora 2 |
| v2v | Wan 2.2 Animate / S2V / Wan-Dancer, LongCat-Video, Gemini Omni 1.1/1.2 Flash, Runway Gen-4.5, DreamActor M2.0 |
| r2v | Wan 2.2 Animate / S2V / Wan-Dancer, SkyReels V3, Wan 2.5 / 2.7 / 3.0, Kling 2.5 / 3 / 4.0, Vidu Q3 / Q4, P-Video |
| talking | Wan 2.2 Animate / S2V / Wan-Dancer, LongCat-Video-Avatar 1.6, Ovi 1.1, SkyReels V3, P-Video, VEED Fabric 1.0 |
| multishot | LTX-2.5, HoloCine, JoyAI-Echo, Wan 2.5 / 2.7 / 3.0 |

## 3. APIs accesibles y opciones gratuitas (lo que realmente es gratis)

| Opción | ¿Gratis de verdad? | Detalle y límites verificados |
|---|---|---|
| Modelos abiertos autoalojados (Wan 2.2, LTX, Mochi, AniSora…) | Sí, pero **necesitan una GPU** | Los pesos son libres; el coste es el hardware. Tu GT 710 (2 GB) no puede ejecutar ninguno: el mínimo citado es ~6 GB (FramePack) y lo habitual 16–80 GB. |
| **Google Colab gratuito** como servidor | **No permitido** | La FAQ oficial prohíbe en tiempos de ejecución gratuitos "bypassing the notebook UI to work mainly through a web interface" y el control remoto; además la GPU no está garantizada y las sesiones duran como máximo 12 h. Por tanto **no es una vía viable** para alojar el servidor `remote_gpu` o ComfyUI. Kaggle y Hugging Face Spaces: términos **sin verificar**. |
| CogVideoX-Flash vía pasarela de terceros (NovAI) | **Declarado 0 USD, sin verificar** | El único candidato de API a coste cero. El autor del artículo declara conflicto de interés, el servicio enruta a la plataforma china de Zhipu, no publica cuotas ni términos comerciales y él mismo lo desaconseja para entregables. No se ha contactado el servicio. Adaptador `openai_compat` preparado. |
| Kling, Pika, Luma, Leonardo (web de consumo) | Cuota diaria/mensual pequeña | 3–10 generaciones/día o mes, 720p, marca de agua, cola larga; **sin API gratuita**. No se pueden usar desde el Gateway. |
| Apiframe | No | 100 créditos de arranque que se desbloquean con verificación de teléfono o un pago único de 1 USD. |
| WaveSpeed | Crédito de prueba de 1 USD **solo si eres elegible** | No garantizado por registrarse. Es de pago. |
| fal.ai, Replicate, OpenRouter | No | Pago por uso. No se verificó ninguna cuota gratuita de video. |
| Hugging Face Inference Providers | **Sin verificar** | La página consultada no documenta cuota gratuita; enruta a fal/Replicate. |

**Conclusión franca:** con 0 USD y sin GPU, **hoy no hay una vía verificada para generar vídeo por IA**. Las únicas rutas realistas son: (a) probar la pasarela gratuita de terceros bajo tu autorización y asumiendo el riesgo de privacidad/continuidad, (b) usar una GPU propia o prestada (amigo, universidad, portátil con GPU) con ComfyUI, o (c) autorizar un gasto mínimo y acotado más adelante.

## 4. Qué integrar primero (orden recomendado con presupuesto 0)

1. **ComfyUI como motor genérico (`comfyui`)** — gratis, un único adaptador sirve a Wan 2.2, AnimateDiff y cualquier modelo que tu workflow exporte. Tiene soporte citado para Wan 2.2 (GGUF) y AnimateDiff. Requiere una GPU accesible.
2. **GPU remota propia (`remote_gpu`)** — ya existía; sirve para un servidor tuyo con cualquier modelo.
3. **Pasarela compatible (`openai_compat`)** — única opción sin coste declarado; primera prueba viable sin pago (sección 7).
4. **Index-AniSora, Wan 2.2, LTX-2.5, Kandinsky 6, FramePack** como primeros modelos a servir en (1)/(2), por licencia permisiva (Apache/MIT; LTX con condiciones) y requisitos de memoria razonables.
5. Comerciales (preparados, **desactivados**): OpenRouter (API unificada), fal.ai, WaveSpeed, Replicate, Apiframe. Solo tras tu autorización de gasto.

## 5. Arquitectura de adaptadores

```
Director Audiovisual ──recommendEngines()──▶ ranking explicable (estilo, calidad, presupuesto, licencia, región)
Usuario (manual) ─────────────────────────┐
                                           ▼
POST /v1/engines/compare ──▶ RenderEngine.createVideoGenerationJob(strictProvider)  ← sin sustitución de motor
                                           │
        ┌──────────────┬───────────────┬───┴──────────┬──────────────┬─────────────┐
     comfyui      remote_gpu     openai_compat    openrouter*       fal*       wavespeed*     (replicate*, apiframe* ya existentes)
   (* de pago: solo con VF_VIDEO_ENGINES + VF_ALLOW_PAID_VIDEO_ENGINES=1 + credencial)
```

Piezas nuevas (todas en `viral-factory-gateway/`):

- `src/engines/video-catalog/catalog-data.ts`: catálogo declarativo (añadir un motor = añadir una entrada).
- `.../registry.ts`: registro condicional de adaptadores y cálculo de estado (`researched / ready_to_connect / configured / connected_no_video / verified_generation`).
- `.../adapters/{comfyui,openrouter,fal,wavespeed,openai-compat}.ts`: un adaptador por protocolo; reutilizan la interfaz `VideoGenerationProviderAdapter` existente, así que **créditos, idempotencia, trabajos, QC y exportación no cambian**.
- `.../director.ts`: gancho del Director (ranking determinista y explicable).
- `.../compare.ts` + `src/routes/engines.ts`: `GET /v1/engines`, `/summary`, `/:id`, `POST /:id/check` (sonda sin coste), `/recommend`, `/compare`, `GET /compare/:id`.
- `scripts/verify-engine.ts`: prueba técnica controlada (ensayo por defecto).
- Cambios mínimos en archivos existentes: `router.ts` (registro, modo estricto, prefijo de modelo genérico, `isConfigured`), `video-gen-adapter.ts` (ids de proveedor, `isConfigured`, `addModels` de Replicate), `config.ts`, `cost-estimator.ts`, `routes/render.ts`, `app.ts`, `.env.example`.

Adaptadores:

| Id | Descripción | Coste | Variables necesarias (solo nombres) | Sonda sin coste | Protocolo contrastado con |
|---|---|---|---|---|---|
| `comfyui` | ComfyUI (servidor propio / remoto, modelos abiertos) | sin coste por llamada | `VF_VIDEO_ENGINES (incluir comfyui)`, `COMFYUI_URL`, `COMFYUI_WORKFLOW_FILE` | GET /system_stats (no genera nada) | conocimiento general (sin verificar) |
| `remote_gpu` | GPU remota propia (protocolo remote_gpu) | sin coste por llamada | `REMOTE_GPU_URL` | ninguna (solo se verifica al generar en tu servidor) | conocimiento general (sin verificar) |
| `openai_compat` | Pasarela de video asincrona compatible (p. ej. CogVideoX-Flash gratuito de terceros) | sin coste por llamada | `VF_VIDEO_ENGINES (incluir openai_compat)`, `OPENAI_COMPAT_VIDEO_URL`, `OPENAI_COMPAT_VIDEO_API_KEY`, `OPENAI_COMPAT_VIDEO_MODEL` | ninguna documentada | documentación oficial consultada |
| `openrouter` | OpenRouter Video API (agregador, DE PAGO) | de pago | `VF_VIDEO_ENGINES (incluir openrouter)`, `VF_ALLOW_PAID_VIDEO_ENGINES=1`, `OPENROUTER_API_KEY` | GET /api/v1/videos/models (lista modelos; no genera) | documentación oficial consultada |
| `fal` | fal.ai cola (DE PAGO) | de pago | `VF_VIDEO_ENGINES (incluir fal)`, `VF_ALLOW_PAID_VIDEO_ENGINES=1`, `FAL_KEY` | ninguna (no hay endpoint de listado sin coste en la doc consultada) | documentación oficial consultada |
| `wavespeed` | WaveSpeedAI (DE PAGO) | de pago | `VF_VIDEO_ENGINES (incluir wavespeed)`, `VF_ALLOW_PAID_VIDEO_ENGINES=1`, `WAVESPEED_API_KEY` | ninguna documentada | documentación oficial consultada |
| `replicate` | Replicate (adaptador previo del Gateway, DE PAGO) | de pago | `REPLICATE_API_KEYS` | ninguna | documentación oficial consultada |
| `apiframe` | Apiframe (adaptador previo del Gateway, DE PAGO) | de pago | `APIFRAME_API_KEYS` | ninguna | documentación oficial consultada |

Garantías de seguridad y de presupuesto cero:

- **Doble activación para los de pago:** el motor debe figurar en `VF_VIDEO_ENGINES` **y** existir `VF_ALLOW_PAID_VIDEO_ENGINES=1` **y** la credencial. Una clave por sí sola no activa nada (probado también con `OPENROUTER_API_KEY`, que ya se usa para texto).
- Ningún motor nuevo entra en la prioridad `auto`; solo se usan si se piden por nombre.
- La credencial **solo viaja al origen del proveedor**, nunca a la CDN de descarga; las URL devueltas por un tercero deben ser https públicas (rechazo de IP privadas, redirecciones y credenciales en la URL); límite de 300 MB y comprobación del tipo de contenido.
- Los errores se redactan (no contienen la clave). Las sondas son solo lecturas y nunca generan.
- **Comparación estricta:** cada trabajo usa el motor pedido o falla; no hay sustitución silenciosa, solo se cobra el que se envió y los fallos se reembolsan.
- Estado "probado" **solo** con evidencia: vídeo real + SHA-256 + QC (ffprobe) + revisión humana (`humanReviewed`).

## 6. Plan de implementación por fases

| Fase | Contenido | Estado |
|---|---|---|
| A | Catálogo, registro, adaptadores, Director, comparación, pruebas simuladas | **Hecho en copia aislada** (pendiente de tu autorización para integrarlo) |
| B | Elegir infraestructura sin coste: GPU propia/prestada o prueba de la pasarela gratuita | Necesita tu decisión |
| C | Servidor de referencia `remote_gpu`/ComfyUI con 1 modelo abierto (Wan 2.2 5B o AniSora) fuera de tu PC | **No iniciada** (Colab gratuito descartado por sus términos) |
| D | Primera prueba técnica real con `scripts/verify-engine.ts` y revisión humana del vídeo | Pendiente de B/C |
| E | Selección automática por el Director en el flujo de producción y comparación en la interfaz Studio | Pendiente (UX) |
| F | Encadenado de escenas/continuidad y planificador de escenas | Pendiente |

## 7. Primera prueba técnica viable sin pago — **PREPARADA, NO EJECUTADA**

Opción recomendada (cero gasto, la única que no necesita GPU): pasarela de terceros con CogVideoX-Flash.

1. Tú creas la cuenta (correo, sin tarjeta) y lees sus términos; yo nunca introduzco credenciales.
2. En el `.env` del Gateway (en una copia o tras integrar): `VF_VIDEO_ENGINES=openai_compat`, `OPENAI_COMPAT_VIDEO_URL`, `OPENAI_COMPAT_VIDEO_API_KEY`, `OPENAI_COMPAT_VIDEO_MODEL=cogvideox-flash`.
3. `npx tsx scripts/verify-engine.ts --engine cogvideox-flash-free` (ensayo: estado + sonda) y después `--confirm-generate` (un clip de 4 s con un prompt inocuo).
4. El script descarga el clip, ejecuta ffprobe + QC, calcula SHA-256 y escribe un informe. **Tú ves el vídeo**; si corresponde a la descripción: `--record-evidence <informe> --human-reviewed`. Solo entonces el motor pasa a "probado".

Riesgos: cuotas y términos sin publicar, pasarela de terceros, calidad baja. Esta prueba **no se ejecutó**: requiere tu cuenta y tu autorización, y la red del entorno de desarrollo no permite contactar el servicio.
Ensayo del propio script (sin modelo): contra un servidor ComfyUI **simulado** generó un informe con QC "sin alertas" y se negó a registrar evidencia sin `--human-reviewed` ni a lanzar un motor de pago sin autorización.

## 8. Datos no verificados y conflictos entre fuentes

| Motor | Campos sin verificar |
|---|---|
| Wan 2.2 | calidad medida por VFS |
| Wan 2.1 | vram, licencia |
| Wan 2.2 Animate / S2V / Wan-Dancer | vram, duracion, resolucion |
| LTX-Video 0.9.x | vram, licencia, duracion, resolucion |
| LTX-2.5 | licencia exacta, duracion maxima, vram real |
| HunyuanVideo | duracion |
| HunyuanVideo 1.5 | duracion, resolucion |
| CogVideoX | vram exacta, duracion, resolucion |
| Mochi 1 | duracion, resolucion maxima |
| Kandinsky 6.0 Video | calidad medida |
| FramePack / FramePack F1 | licencia de pesos, resolucion |
| LongCat-Video | vram, resolucion, duracion |
| LongCat-Video-Avatar 1.6 | licencia, vram |
| Ovi 1.1 | duracion, resolucion |
| SkyReels V2 | licencia, vram, resolucion |
| SkyReels V3 | terminos exactos, duracion |
| MAGI-2 Preview | duracion, resolucion |
| Open-Sora 2.0 | duracion, resolucion |
| Step-Video-T2V | duracion, resolucion |
| Stable Video Diffusion | duracion exacta, resolucion |
| AnimateDiff | vram, licencia, resolucion |
| I2VGen-XL | licencia real |
| Pyramid-Flow | repo oficial, licencia, vram, duracion |
| VideoCrafter2 | repo, licencia, vram |
| ModelScope / DAMO text-to-video 1.7B | todo salvo existencia |
| ToonCrafter | repo, licencia, vram |
| Index-AniSora | duracion, resolucion |
| HoloCine | vram, resolucion |
| JoyAI-Echo | vram, resolucion |
| SANA-Video | licencia, disponibilidad de pesos, vram |
| Hotshot-XL | todo salvo existencia |
| PIA | licencia, vram |
| Zeroscope v2 XL | todo salvo existencia |
| CogVideoX-Flash via pasarela gratuita de terceros | cuotas, terminos de uso, resolucion, duracion, continuidad del servicio |
| Wan 2.5 / 2.7 / 3.0 | estado oficial de Wan 3.0 |
| MiniMax H3 | id en OpenRouter |
| Hailuo 02 / 2.3 / video-01 | duracion, resolucion, precio |
| Kling 2.5 / 3 / 4.0 | precio por segundo |
| Seedance 1 / 1.5 / 2.0 / 2.5 | duracion, precio de otras versiones |
| Veo 3.1 | duracion, resolucion exacta |
| Gemini Omni 1.1/1.2 Flash | duracion, resolucion, precio efectivo por clip |
| Runway Gen-4.5 | precio, duracion |
| Luma Ray 3.2 / Dream Machine | precio API |
| PixVerse v4 - v6 | id exacto en Replicate |
| Vidu Q3 / Q4 | duracion, precio, especialidad real en anime |
| Grok Imagine Video | duracion, resolucion |
| HappyHorse 1.0 / 1.1 | duracion |
| Pika H3 Flex | via de API, duracion |
| Leonardo Motion 2.0 | duracion, precio |
| P-Video | id, duracion, precio |
| FLUX 3 Video | todo salvo existencia |
| VEED Fabric 1.0 | duracion, precio |
| DreamActor M2.0 | duracion, precio |

Conflictos detectados: licencia de LTX-2.x (fal dice Apache-2.0; otras fuentes, licencia comunitaria), VRAM de LTX-2.5, HunyuanVideo 1.5, CogVideoX 1.5 y Open-Sora, licencia de I2VGen-XL, estado oficial de Wan 3.0 (hospedado según Replicate/OpenRouter; una fuente comunitaria dice no anunciado), Sora 2 (descontinuado). Los enlaces a repositorios marcados "sin verificar" proceden de conocimiento general.
Protocolos: ComfyUI y `remote_gpu` se implementaron con conocimiento general de su API (la documentación de ComfyUI no pudo leerse); OpenRouter, fal.ai, WaveSpeed y la pasarela, con la documentación consultada. **Ninguno se contrastó contra el servicio real** (la red del entorno bloquea el intento de listar modelos de OpenRouter).

## 9. Fuentes

| Clave | Fuente | Consultada |
|---|---|---|
| AA | [Artificial Analysis · open-weights text-to-video leaderboard](https://artificialanalysis.ai/video/leaderboard/text-to-video/open-weights) | 2026-12-09 |
| VD | videodubber · open-source video generators list (2 Dec 2026) | 2026-12-09 |
| TC | Thunder Compute · open-source video models guide | 2026-12-09 |
| HFG | [dev.to · Top text-to-video models on Hugging Face](https://dev.to/czmilo/2026-complete-guide-top-text-to-video-models-on-huggingface-49p2) | 2026-12-09 |
| REPL | [Replicate · coleccion text-to-video](https://replicate.com/collections/text-to-video) | 2026-12-09 |
| FAL | [fal.ai · best text-to-video APIs 2026](https://fal.ai/learn/tools/best-text-to-video-apis-2026) | 2026-10-26 |
| OR | [OpenRouter · video generation API + coleccion de modelos](https://openrouter.ai/collections/video-models) | 2026-12-09 |
| HFIP | [Hugging Face Inference Providers · text-to-video](https://huggingface.co/docs/inference-providers/en/tasks/text-to-video) | 2026-11-08 |
| ANISORA | [bilibili/Index-anisora](https://github.com/bilibili/Index-anisora) | 2026-12-09 |
| HOLO | [yihao-meng/HoloCine](https://github.com/yihao-meng/HoloCine) | 2026-12-09 |
| ECHO | [jd-opensource/JoyAI-Echo](https://github.com/jd-opensource/JoyAI-Echo) | 2026-12-09 |
| SANA | [NVIDIA SANA-Video](https://nvlabs.github.io/Sana/Video) | 2026-12-10 |
| LTXG | [LTX · guia de modelos de video open source](https://ltx.io/blog/open-source-video-generation-models-guide) | 2026-12-09 |
| APIF | [Apiframe · free AI video generation API 2026](https://apiframe.ai/blog/free-ai-video-generation-api-2026) | 2026-12-09 |
| NOVAI | [dev.to · NovAI free image/video API (autor con conflicto de interes declarado)](https://dev.to/vvvvking/a-genuinely-free-ai-video-image-generation-api-no-credit-card-with-working-python-code-24n5) | 2026-12-09 |
| ZSKY | [dev.to · honest guide to free AI video generators (April 2026)](https://dev.to/zsky/the-honest-developers-guide-which-free-ai-video-generator-actually-works-in-april-2026-2478) | 2026-11-01 |
| WAN3 | [dev.to · Wan 3.0 review](https://dev.to/shisan_hua_b8097e577bfdc5/wan-30-ai-video-generator-review-open-source-features-pricing-and-how-it-compares-to-sora-37n9) | 2026-12-09 |
| SKY2 | [Decrypt · SkyReels V2](https://decrypt.co/es/316127/skyreels-v2-rompe-limites-temporales-generador-de-video-de-ia-crea-contenido-infinito-sin-degradacion/) | 2026-12-09 |
| WS | [WaveSpeedAI · documentacion y paginas de modelo](https://wavespeed.ai/docs) | 2026-12-10 |

## 10. Decisiones que necesito de ti

1. ¿Autorizas integrar este trabajo en el proyecto (diff adjunto) y, por separado, la corrección P-15 (migración 0004 y cambio de contrato 409/422)?
2. ¿Qué vía de GPU te es posible: una máquina propia/prestada con GPU, o prefieres probar primero la pasarela gratuita de terceros?
3. Jurisdicción (D2): varias licencias excluyen EE. UU./UE/Reino Unido/Corea (MiniMax H3, HunyuanVideo). El Director avisa mientras no esté definida.
4. Presupuesto (D8): ¿existe algún tope mensual para una activación futura de motores de pago?

## 11. Entradas propuestas para la documentación del proyecto (no aplicadas; el proyecto principal no se tocó)

**MASTER_PROGRESS.md / CHANGELOG.md:** "Catálogo modular de motores de vídeo (54 entradas), 5 adaptadores nuevos (comfyui, openai_compat, openrouter, fal, wavespeed), Director con ranking explicable, comparación estricta entre motores y script de verificación. Probado solo con servidores simulados: 19 pruebas nuevas, 107 en total (103 correctas, 4 pendientes conocidas). Motores conectados y probados: 0. Todo motor de pago queda desactivado con doble activación."

**TECHNICAL_DEBT.md (propuesto):**

| Id | Deuda |
|---|---|
| P-20 | Los protocolos de ComfyUI y `remote_gpu` se implementaron con conocimiento general; falta contrastarlos con un servidor real. |
| P-21 | OpenRouter, fal.ai, WaveSpeed y la pasarela compatible se implementaron según documentación pero no se han contactado; fal.ai necesita perfiles de entrada por modelo y OpenRouter imagen-a-video (`frame_images`). |
| P-22 | Replicate: los modelos añadidos desde el catálogo tienen id verificado pero esquema de entrada sin verificar. |
| P-23 | El registro de comparaciones es en memoria (se pierde al reiniciar; los trabajos persisten). |
| P-24 | Faltan vídeos de ejemplo verificados por motor y la validación de licencias/regiones (D2). |
| P-25 | Interfaz de Studio para elegir motor y comparar resultados lado a lado (hoy solo API). |
