# TECHNICAL_DEBT

Prioridad: **S** seguridad · **E** estabilidad · **M** mantenimiento. Estos puntos no bloquean las fases; la rotación se difirió por decisión del usuario.

## Seguridad
| Id | Descripción | Acción propuesta |
|---|---|---|
| S-1 | Posible clave de Groq (`gsk_…`, 56 caracteres) en el userscript versionado `public/assets/aistudio/viral-factory-universal-v9.7__1_.user_83f5797a.js`, ya publicado en GitHub y copiado a `dist/`. **No verificado si está activa.** | Rotar y retirar del historial cuando se haga la fase de rotación. |
| S-2 | Token de licencia en un comentario de `viral-factory-gateway/.env.example` y como valor por defecto en `scripts/startup-verify.mjs` (ya publicado). | Rotar; sustituir por marcador. |
| S-3 | `.env` real no rotado; `.env_34a39447` sigue en `public/` en el PC. | Ejecutar `npm run quarantine` (simulación primero) y rotar. |
| S-4 | Visibilidad del repositorio desconocida. | Comprobar si es privado antes de nada. |
| S-5 | Gateway y Vite escuchan en `0.0.0.0`. | Enlazar a `127.0.0.1` si no se necesita acceso LAN. |
| S-6 | Extensión con `host_permissions https://*/*`. | Acotar a los dominios necesarios. |
| S-7 | El Gateway responde 500 (no 403) a orígenes CORS no permitidos. | Corregir código de estado. |
| S-8 | `Apagar Viral Factory.bat` mata cualquier proceso en 3000/8787. | Limitar a procesos del proyecto. |

## Bridge (límites conocidos)
- B-1 Sin sandbox del SO: el código aprobado corre con privilegios del usuario.
- B-2 TOCTOU entre comprobación de ruta y uso; hardlinks no detectados.
- B-3 En Windows el modo `0600` se ignora: proteger `data\` con ACL.
- B-4 Instalaciones con `--ignore-scripts` forzado; filtros de ffmpeg que leen archivos y demuxer `concat` rechazados; nombres 8.3 rechazados.
- B-5 La capa léxica de contención es redundante con `realpath` (defensa en profundidad).
- B-6 Prueba con Gateway real es opt-in (el Gateway carga su `.env`).
- B-7 Solo probado en Linux con Node 22.23.5; sin conexión no loopback real.
- B-8 (N2) La huella no cubre cambios hechos por procesos ajenos al puente entre la última comprobación y la carga real de los archivos (ventana de milisegundos; se detectan a posteriori con `changedDuringRun`). Cierre: N3 (aislamiento del SO).
- B-9 (N2) No se hashea el contenido de `node_modules` (solo `node_modules/.package-lock.json`): un paquete instalado modificado a mano no se detecta. Cierre: instalaciones solo con aprobación + N3, o hash de paquetes críticos.
- B-10 (N2) Análisis de importaciones por texto, no un analizador completo: una expresión regular con comillas puede ocultar un `import` de la línea; `import()`/`require()` con argumento no literal solo se cuentan como advertencia. Compensación: el escaneo cubre TODO el código del proyecto, no solo lo alcanzable.
- B-11 (N2) Proyectos con enlaces simbólicos/junctions o con más de 20 000 archivos de código se rechazan (no se ejecutan hasta resolverlo). En Windows el escaneo con antivirus activo puede ser notablemente más lento que lo medido en Linux (sin medir en Windows).
- B-12 (N2) La autoaprobación de código queda desactivada por defecto; reactivarla (`allowCodeAutoApprove`) es decisión del propietario tras N1 y N3.
- B-13 (N2) La guardia de ejecución es solo del proceso del puente (en memoria): se pierde si el puente se reinicia mientras corre un hijo.

## Estabilidad y mantenimiento
| Id | Descripción |
|---|---|
| E-1 | `npm install` en la raíz da ERESOLVE (esbuild ^0.25 frente a vite 8); se usó `--legacy-peer-deps`. |
| E-2 | 2 pruebas del Gateway fallan en Linux (exportación real: `aac … NaN/Inf`, FFmpeg 6.1.1). **Sin verificar con FFmpeg 9.1.** |
| E-3 | Archivos accidentales vacíos en el PC: `cd`, `tsc`, `viral-factory-gateway@1.0.0`. |
| E-4 | Dos instalaciones de Node; referencias residuales a `:5173`. |
| M-1 | `index.html` con título "My Google AI Studio App". |
| M-2 | Inconsistencias de README (Fal.ai/Pexels). |
| M-3 | Opción `--bypass-lock` en `Encender Viral Factory.bat` (inofensiva). |

## Fase 4b (añadido)

| # | Tema |
|---|---|
| P-1 | **Parcialmente resuelto.** Las operaciones de las rutas ya no responden "correcto" sin confirmación de PostgreSQL (barrera + fail-closed). Siguen en escritura diferida con reintento los cambios hechos por el servidor sin petición (progreso de render en segundo plano); pasan a `await` al mover los renders a la cola (4b-4 restante). Un `503` por fallo de confirmación es de resultado indeterminado (se confirmará al volver la base). |
| P-2 | Las rutas existentes (render, ingest) aún ejecutan en proceso; la cola durable está lista, probada y sin usar por ellas. |
| P-3 | El `licenseId` (`lic_N_<últimos 4 caracteres del token>`) se guarda como `slug` del workspace; ya se guardaba en el JSON. Revela 4 caracteres del token: cambiar a un identificador opaco antes de usuarios externos. |
| P-4 | Los 12 archivos locales del Bridge (endurecimiento npm) siguen sin commit; la vinculación del contenido de `node archivo.js` a la aprobación sigue pendiente (propuesta separada). |
| P-5 | PostgreSQL local en Windows sin validar (instalación, `pg` en Node 26, rutas, `pg_dump`). |
| P-6 | El event log es inmutable frente a UPDATE/DELETE/TRUNCATE desde SQL de aplicación (triggers), pero el **propietario de la tabla o un superusuario puede quitar el trigger**. Defensa completa: que el Gateway use un rol sin propiedad (REVOKE) — pendiente, requiere separar rol de migraciones y rol de ejecución. |
| P-7 | Sin RLS (seguridad por filas): el aislamiento por workspace se apoya en claves foráneas, consultas con `workspace_id` y pruebas. `PgStateStore` escribe varios workspaces en una transacción con un único rol; RLS se evaluará en la Fase 9 (usuarios y roles). |
| P-8 | Cola: entrega "al menos una vez". Los manejadores deben ser idempotentes con `ctx.idempotencyKey`. Un efecto externo sin clave de idempotencia propia (p. ej. un pago) puede duplicarse si el proceso muere entre el efecto y `complete()`. |
| P-9 | `recoverAllRunning()` (arranque de un solo nodo) asume un único Gateway. Con varios procesos hay que usar solo `recoverExpired()`. |
| P-10 | Los eventos de elementos importados desde el JSON llevan la fecha de la importación (el JSON no guarda el momento original de cada cambio). |
| P-11 | Eventos `agent.*` reservados: el Gateway aún no tiene runtime de agentes; solo existe el vocabulario. |
| P-12 | `security.denied` es de mejor esfuerzo y limitado en frecuencia (1 por tipo cada 10 s): no es un registro completo de ataques. |
| P-13 | Restaurar un respaldo (`db:restore`) reemplaza los objetos del respaldo: se pierde lo escrito después. Para volver a un punto anterior no hay *point-in-time recovery* (WAL) — fuera de alcance local. |
| P-14 | **Paginación de `GET /v1/events` y commits tardíos.** Los `id` del event log se asignan al `INSERT`, no al `COMMIT`. Si una transacción larga con un `id` menor confirma **después** de que un cliente ya avanzó su cursor (`nextAfter`) más allá de ese `id`, ese evento no aparece en las páginas siguientes de ese cliente (demostrado con un experimento y registrado como prueba `todo` E8). En el Gateway actual cada lote es una transacción corta y escribe en serie desde un solo proceso, por lo que el riesgo es bajo; crece con varios procesos o transacciones largas. Arreglo propuesto: serializar los `INSERT` de eventos con `pg_advisory_xact_lock` (cuidando bloqueos cruzados) o paginar por instantánea (`xmin`/`pg_snapshot`). No corregido: fuera del alcance del cierre. |
| P-15 | **Idempotencia de las rutas que crean trabajos.** Diagnóstico en `PROPUESTA_P15_IDEMPOTENCIA.md`. **Corrección preparada y probada en copia aislada (`INFORME_P15_PREPARACION.md`, diff aparte); NO aplicada: espera tu aprobación.** `idempotency-p15.test.ts` en este árbol sigue con T1/T2 como `todo`. Demostrado con adaptador simulado (`test/db/idempotency-p15.test.ts`): dos peticiones simultáneas con la misma `Idempotency-Key` cobran y envían **dos veces**; una clave reutilizada con cuerpo distinto devuelve en silencio el trabajo anterior; el Studio genera una clave nueva por pulsación; un `id` de proyecto inválido se sustituye en silencio. Además, el reintento a ciegas de una creación sin `id` ni clave tras un 503 indeterminado puede duplicar. |
| P-16 | `npm install` (y `npm ci`) del Web Studio falla con ERESOLVE en una instalación limpia: `esbuild ^0.25` frente al peer opcional `^0.27 \|\| ^0.28` de `vite 8.4.1`. Con `--legacy-peer-deps` funciona. **Análisis hecho (`INFORME_VITE_ESBUILD_P16.md`)**: con el lock idéntico, `legacy-peer-deps` instala, compila y da el mismo bundle; quitar el `esbuild` directo (sin uso) también, pero cambia el lock. `Encender Viral Factory.bat` ya usa `npm ci --legacy-peer-deps` (sin Windows probado). Quitar/subir `esbuild` sigue pendiente de autorización. |
| P-17 | El export del proyecto de ejemplo del Studio falla: sus escenas usan rutas de desarrollo (`/src/assets/…`) que el Gateway rechaza (`URL de recurso inválida`). **Corregido en el Studio** (`hostLocalMediaForExport`: sube los recursos locales con el endpoint existente antes de exportar; 4 pruebas; exportación real del ejemplo verificada con Chromium en Linux: 16 s, 1080×1920, H.264+AAC). Pendiente de validar en Windows. |
| P-18 | **Motor audiovisual sin generación real de vídeo.** Ningún motor gratuito sin claves genera movimiento; `ffmpeg_local/stock-kenburns` sin entrada produce un fondo liso; `produce-auto` busca metraje de stock, no genera. Faltan: modelo generativo local/abierto, continuidad entre planos, Scene Planner. Ver `ESTADO_REAL_VFS.md`. No declarar funcional hasta ver un vídeo generado desde una descripción. **Avance:** conector `remote_gpu` (motor intercambiable, solo probado con servidor simulado), QC de clips (`clip-qc.ts`) y diseño en `MOTOR_VIDEO_INTERCAMBIABLE.md`. Hardware del usuario: GT 710 2 GiB: sin generación local. Límite del QC: no distingue zoom sobre imagen fija de movimiento real (`todo`). |
| P-19 | Sin runtime de agentes: los roles del Bridge (architect, integrator, production_director…) existen como permisos, tareas y mensajería, pero nada ejecuta un modelo contra ellos ni hay monitor. |
| P-30 | `ffmpeg_local` declara 1:1 pero produce 9:16 si se pide 1:1. `produce-local` rechaza 1:1 (400); el panel solo ofrece 9:16 y 16:9. |
| P-31 | El Gateway reencamina en silencio una petición `provider:'fal'` con un modelo de `json2video` a `ffmpeg_local`. El userscript 3.1.0 ya manda el proveedor correcto; el Gateway debería rechazar la combinación. Sin corregir (cambia el contrato). |
| P-32 | Solapamiento de subtítulos entre grupos de palabras consecutivos. **Corregido** (`nextChunkStart`) con prueba de regresión (fallaba sin el arreglo). |
| P-33 | `produce-local` con voz: solo está probada en Linux la **caída a «sin voz»** (la voz gratuita `local_windows` solo existe en Windows). El camino con voz real no se ha ejecutado. |
| P-34 | Sin voz, los subtítulos repetían el texto de la tarjeta. **Corregido** en `produce-local` (`hideSubtitles` en escenas de texto sin voz; prueba de regresión). Con voz real los subtítulos siguen la voz. |
| P-35 | Velocidad de `produce-local`: ~70 s para 22 s de vídeo (6 escenas de texto) en 2 núcleos de Linux; las tarjetas se generan ahora de 2 en 2, pero la mejora medida fue solo del ~4 % (72,4 s → 69,5 s) porque el límite es la CPU. En tu PC dependerá de la CPU; sin medir. La duración mostrada en el panel es una estimación. |
| P-36 | **Resuelto en Linux (causa raíz hallada):** `loudnorm` sobre silencio digital puro devolvía NaN/Inf y el AAC abortaba la exportación (la prueba E2E «Audiovisual Production Flow» usa un WAV mudo). Ahora se mezcla ruido de −94 dBFS (inaudible) antes de normalizar voz y música. Corrección de una nota anterior: la otra prueba que falla («Long-form 8-scene») NO era este error: necesita internet (`cdn.pixabay.com`) y falla solo en mi sandbox sin red; en la base falla igual. Sin validar en Windows. |
| P-37 | Una escena sin medio es texto animado sobre fondo de color. Para tener imagen real hay que dar un medio por escena (tu imagen/clip, stock/archivo público o IA). **El editor de escenas del Studio y `sceneMedia` ya lo permiten**; la calidad visual depende de lo que aportes. Sin selección automática inteligente de imágenes por significado (el stock busca con el texto de la escena o tu consulta). |
| P-38 | **Corregido:** `ffmpeg_local/cinematic-card` buscaba stock en silencio si había red (sustitución silenciosa). Ahora solo `stock-kenburns` lo hace (documentado en su descripción). |
| P-39 | Stock e IA en `produce-local` solo están probados con proveedores **simulados** (sin red en mi entorno). Pexels/Pixabay/NASA/Wikimedia reales y un motor de IA real (GPU) sin probar; la licencia/atribución de lo descargado es responsabilidad de quien publica (el Gateway guarda la autoría en `attributions`). |
| P-40 | El editor de escenas conserva lo elegido por **posición**: si reescribes el guion y cambia el orden de frases, una imagen subida puede quedar en otra escena. Revisa la lista antes de producir. |
| P-41 | `produce-local` no acepta una narración propia (audio subido); solo voz del sistema (`local_windows` en Windows) u otros proveedores de voz del Gateway. |
| P-42 | **Resuelto (blur-fit, Linux):** una imagen o clip con otra orientación que el vídeo (p. ej. foto vertical en 16:9) se muestra entera sobre una copia desenfocada de sí misma, sin recortar. Verificado en sandbox (test + inspección visual); sin validar en Windows. |
| P-43 | La barra de progreso superior de `produce-local` está activada por defecto y solo se puede quitar con `progressBar:false` en la API; el Studio aún no tiene casilla para ello. |
| P-44 | La normalización de música/voz (`loudnorm`) se probó con voz **simulada** (ruido modulado) y música sintética, no con una voz TTS real (Edge/Windows). Los niveles medidos (voz −15,7 LUFS; cama ≈ −26 LUFS) valen para esas señales. |
| P-45 | El respaldo entre motores de IA y el reparto por especialidades solo se probaron con servidores **simulados** (`tools/sim-engines/`); su «salida» es ilustración procedural, no IA. El Gateway etiqueta esas escenas como «Generado por IA» porque no distingue un servidor falso de uno real. Ningún motor del catálogo está conectado y probado con un modelo real (P-18). |
| P-46 | El ranking de motores de `tools/sim-engines/ranking_top10.md` es un criterio mío (nivel, madurez, ruta gratuita, licencia), no una medición de calidad; las licencias condicionadas (LTX-2.5, HunyuanVideo, MiniMax) requieren revisión antes de uso comercial (D2). |
| P-47 | El adaptador de Cloudflare (`image-gen-cloudflare.ts`) sigue el protocolo `POST …/ai/run/@cf/black-forest-labs/flux-1-schnell` con Bearer y respuesta `{result:{image:base64}}` **de memoria**; la documentación no se pudo leer y la API real nunca se llamó. Si el formato difiere, falla con un mensaje claro y la escena cae al siguiente método. Primera prueba real: con tu cuenta propia y 1 imagen. |
| P-48 | El cupo diario de imágenes es un contador **local en memoria** (se reinicia con el Gateway); la fuente de verdad es Cloudflare (HTTP 429). Las cifras de la capa gratuita (10.000 neuronas/día ≈ 57 imágenes) vienen de terceros en el informe de investigación y pueden cambiar. |
| P-49 | El 2.5D usa **pseudo-profundidad** (bordes + peso central), no un modelo de profundidad: separa bien un sujeto central y mal escenas planas o con varios sujetos. Depth Anything V2 Small (ONNX) queda como mejora opcional sin implementar. FLUX devuelve 1024×1024: en 16:9 se recorta ≈44 % de la altura y se amplía (más blando). |
| P-50 | `ai_image` es una **imagen animada**, no vídeo generado por IA; así se etiqueta. Licencia de uso comercial de las imágenes de Cloudflare/FLUX sin revisar (D2). Pixeles de las pruebas: ilustración procedural, no FLUX. |
| P-51 | Modo `auto`: el escalón de vídeo IA puede tardar hasta 15 min por escena si tu GPU es lenta (máx. 4 escenas de vídeo IA por vídeo en `auto`). No hay forma de forzar «empezar en imagen IA» desde el Studio (el backend sí admite `planLadder(caps, 'ai_image')`, sin exponer). |
| P-52 | `tools/kaggle-worker/` genera un cuaderno de Kaggle **sin ejecutar nunca**: tiempos por clip, `bfloat16` en T4, memoria con `enable_model_cpu_offload`, versión de `diffusers` y licencia del modelo sin comprobar. Los prompts por escena salen en español salvo que se editen. Es una ruta manual (tú corres el cuaderno y descargas el zip), no un motor conectado al Gateway en vivo. |
| P-53 | Los prompts de `generative-pack.ts` salen de un **diccionario de palabras clave**, no de una traducción ni de un modelo: pueden ser genéricos o equivocados (marcados «revisar»). Hay que editarlos antes de gastar tiempo de GPU. |
| P-54 | El cuaderno generado (`buildKaggleNotebook`) nunca se ejecutó: modelo `Lightricks/LTX-Video`, `diffusers`, memoria y tiempos por clip sin medir. Kaggle exige cuenta verificada, GPU activada e Internet activado. |
| P-55 | `generative/import` está limitado por el cuerpo JSON de 28 MB del Gateway (el .zip admitido en el Studio es ≤ 20 MB); para más, dividir por tandas. El acabado (ping-pong, escalado, `hqdn3d`, `unsharp`) cuesta CPU en tu PC y no se midió en Windows. |
| P-56 | La marca «generado por IA» se apoya en el nombre `gen_<hex>.mp4` creado por el importador del Gateway; no es una firma criptográfica. Basta para el uso local de un solo usuario, no para un servicio con terceros. |
| P-57 | El «director» y sus «agentes» son reglas, no IA: no escriben el guion (el usuario aporta el texto; hay un ejemplo por finalidad) ni juzgan la calidad estética. El control de calidad solo detecta clips negros, vacíos o congelados. |
| P-58 | Los reintentos (`/v1/director/retry`) guardan el estado en memoria del Gateway: si se reinicia a mitad de una producción, el Studio no puede encadenar el siguiente intento y muestra el error. |
| P-59 | La estrategia 1 solo mejora el resultado si hay GPU conectada, cupo de Cloudflare o Internet para stock. Sin nada de eso el vídeo sale tipográfico (el informe lo dice y lista qué conectar). La ruta Kaggle sigue siendo manual (Modo avanzado): no se puede automatizar sin API gratuita. |
| P-60 | El mapa tema→búsqueda de stock (`stockQueryFor`) es un diccionario pequeño en español; escenas sin tema usan el texto literal, que puede dar resultados pobres en Pexels/Pixabay. |
| P-61 | `text-gen-cloudflare.ts` usa el protocolo de Cloudflare Workers AI (Llama 3.1 8B) de memoria, sin verificar con su documentación, y solo se probó contra un servidor simulado. La calidad del guion depende del modelo; por eso siempre se muestra para editar. |
| P-62 | La plantilla de respaldo de «Solo tengo una idea» es genérica (misma estructura para cualquier tema); sirve para no bloquear, no como guion final. |
| P-63 | «Otra toma» depende de que el stock devuelva más de una opción y, con IA, de que el prompt variado produzca algo distinto; no garantiza una imagen visiblemente diferente. Rehacer vuelve a producir todo el vídeo (no hay caché por escena). |
| P-64 | El género de la voz solo se garantiza con Edge TTS (Internet); con el respaldo de Windows manda la voz instalada. Marca: no hay logo ni colores (el montaje no los soporta). Se guarda en `localStorage` de un navegador: no viaja entre equipos. |
