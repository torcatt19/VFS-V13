# Herramientas y skills de GitHub en VFS — v14.5 (11-dic-2026)

Presupuesto: 0 USD. `VF_ALLOW_PAID_VIDEO_ENGINES=0` sin cambiar. No se tocó el `.env`.

**Tu PC:** Windows sin administrador, sin GPU dedicada (gráfica integrada), con Node y FFmpeg. **No tiene el Visual C++ Redistributable**, y ya decidiste no instalarlo.

## 1. Evaluación de los 15 repositorios

| Repositorio | Licencia (leída del repo) | Decisión | Por qué |
|---|---|---|---|
| yt-dlp | Unlicense (dominio público) | **Ya estaba** (Radar) | VFS solo lee metadatos y subtítulos. No se descargan vídeos de YouTube para reutilizarlos: sus términos lo prohíben salvo en lo que la plataforma permite |
| internetarchive | **AGPL-3.0** | No | VFS ya busca y descarga de Internet Archive con su propio código (solo licencias reutilizables). La AGPL no aporta nada aquí |
| gallery-dl | **GPL-2.0** | No | Raspa galerías de sitios con términos y licencias variables: choca con «descargar solo lo permitido» |
| pywikibot | MIT | No | Sirve para editar wikis. Wikimedia Commons ya está en el buscador de VFS por su API |
| Blender | GPL (aplicación) | Más adelante | Necesita personajes y escenas 3D hechos, y renderizar en CPU es muy lento. Unos 350 MB |
| Manim | MIT | Más adelante | Necesita Python y librerías nativas. Sin poder instalar el runtime de C++ no está garantizado. Stickman + FFmpeg ya cubren las explicaciones |
| Remotion | Licencia propia (gratis para particulares; empresas de 4 o más personas pagan) | Más adelante | Solapa con FFmpeg y Stickman, y descarga Chrome. Revisar la licencia si VFS pasa a ser empresa |
| ComfyUI | GPL-3.0 | **Ya estaba** (adaptador) | Necesita GPU de 24 GB o más |
| Real-ESRGAN | BSD-3-Clause | **Integrado en código; instalación pendiente de tu permiso** | Versión ncnn-vulkan (funciona con gráfica integrada). Ver el punto 3 |
| Practical-RIFE | MIT | Sustituido por rife-ncnn-vulkan (MIT) | El original necesita PyTorch y GPU. Ver el punto 3 |
| whisperX | BSD-2-Clause | No en local | Necesita PyTorch y GPU. whisper.cpp para Windows necesita el runtime de C++ |
| Demucs | MIT | No | Necesita PyTorch. Sus Spaces de Hugging Face están caídos (11-dic-2026) |
| LivePortrait | MIT (código) | No por ahora | Space oficial en marcha, pero usa modelos de InsightFace de **uso no comercial**. Además mueve la cara según un vídeo guía, no según la voz |
| MuseTalk | MIT (código) | No | Necesita GPU. Su Space es Docker y no estaba disponible |
| SadTalker | Apache-2.0 con excepciones de terceros | No | Space oficial con error de compilación; en local necesita GPU |

## 2. Sistema genérico de herramientas (el patrón de Stickman, generalizado)

Archivos:
- `engines/tools/registry.ts`: manifiestos.
- `engines/tools/runner.ts`: ejecución controlada.
- `routes/tools.ts`: rutas del Gateway.

**Cada manifiesto declara:**
- licencia y si permite uso comercial;
- capacidades y agentes que la usan;
- requisitos de CPU, RAM, GPU, disco y red;
- coste, entradas válidas y salida;
- cuándo usarla y cuándo no;
- instrucciones y evidencia (real, simulada o sin probar).

**Endpoints:**
- `GET /v1/tools?capability=…&agent=…&available=true`: descubrir.
- `GET /v1/tools/:id`: ficha completa y las instrucciones originales del repositorio, si está instalado (Stickman: `autopilot-runtime.md`).
- `POST /v1/tools/:id/run`: lanza un trabajo normal del Gateway; se consulta con `GET /v1/render/jobs/:id`.

**Seguridad:**
- Solo se ejecutan herramientas declaradas en el código del Gateway, nunca manifiestos ni ejecutables de fuera.
- Las entradas se validan contra el manifiesto. Los archivos solo pueden venir de la carpeta de subidas del Gateway.
- Los procesos locales corren **sin shell**, en una carpeta temporal propia, con entorno mínimo y límite de tiempo.
- Los resultados se guardan como recurso del proyecto, con su procedencia.

**Integración:**
- **Agente de calidad en `produce-local`:** si un clip de vídeo IA va a menos de 24 fps, lo suaviza; si una imagen IA es pequeña, la amplía.
- **Director:** sus notas dicen qué herramientas usará.
- **Inventario:** grupo «Herramientas y skills (GitHub)» en el Studio y la extensión.

## 3. Herramientas

| Herramienta | Capacidad | Estado | Evidencia |
|---|---|---|---|
| Stickman Video Director | Animación de palitos | Integrado (v14.4) | Real en Linux |
| **FFmpeg minterpolate** | Suavizar movimiento (16 → 30 fps) | **Integrado y activo**; lo usa el agente de calidad con los clips de vídeo IA | **Real** en Linux: 16 → 30 fps verificado con ffprobe |
| **Adquisición de medios** | Buscar y descargar con licencia, procedencia y sin duplicados | **Integrado** | Simulado (las fuentes no son accesibles desde mi entorno). En tu PC usa tus claves reales de Pixabay, Coverr y Unsplash |
| **Whisper** (Space oficial openai/whisper) | Transcribir audio o vídeo a texto | **Integrado** | API leída del Space real; falta una transcripción real desde el Gateway |
| RIFE (rife-ncnn-vulkan, v4.6) | Suavizar con IA | Código listo; **no instalado** | No pude probarlo (abajo) |
| Real-ESRGAN (ncnn-vulkan) | Ampliar imágenes con IA | Código listo; **no instalado** | No pude probarlo (abajo) |

**Decisión tuya (RIFE y Real-ESRGAN):**
- Sus zips oficiales para Windows funcionan sin el Visual C++ Redistributable. Usan Vulkan, que viene con el controlador de gráficos, y traen dentro `vcomp140.dll`, una DLL de Microsoft (OpenMP).
- Usarla es poner una DLL de Microsoft junto al programa, lo que se parece a lo que pediste no hacer. Por eso **no instalé nada**.
- Si lo autorizas, preparo `Instalar RIFE y Real-ESRGAN.bat`:
  - Descarga los zips oficiales de GitHub: `realesrgan-ncnn-vulkan-20220424-windows.zip` (45 MB) y `rife-ncnn-vulkan-20221029-windows.zip` (431 MB).
  - Comprueba su SHA-256 antes de usarlos.
  - Extrae solo lo necesario en `vendor\tools\`.

**Prueba bloqueada:** quise ejecutar el binario oficial de Real-ESRGAN para Linux en mi entorno (con Vulkan por CPU) para comprobarlo. Una comprobación automática de seguridad lo bloqueó y no lo intenté por otra vía. Si quieres esa prueba, pídemela de forma expresa.

## 4. Pruebas

- **Herramientas:** `engines/tools/tools.test.ts`, 7 pruebas. Cubren:
  - el registro;
  - la seguridad de entradas (rutas fuera de subidas, extensiones y rangos);
  - las licencias;
  - el suavizado REAL con FFmpeg;
  - la adquisición (licencia, duración, duplicados y ficha de procedencia `.json`);
  - Whisper (simulado);
  - las rutas `/v1/tools` de punta a punta con un trabajo real.
- **Suite completa del Gateway y Studio:** ver el informe de la entrega.
