# MASTER_PROGRESS — Viral Factory Studio

Última actualización: 2026-12-09 · Rama de trabajo: `fase2-estabilizacion` (base `34ebb0b` de `master`, **sin push**).

## Estado de las fases

| Fase | Estado | Qué falta para cerrarla |
|---|---|---|
| 0 — Auditoría inicial | Realizada (no se repite) | — |
| 1 — Respaldo | Preparado; verificación local pendiente | Ejecutar `Respaldar Viral Factory.bat` y `npm run backup:verify` en el PC |
| 2 — Estabilización | **Implementada y probada en Linux. NO cerrada** | Validación en Windows (ver `TEST_REPORT.md`, sección "Pendiente en tu PC") |
| 3 — Local Agent Bridge | **Implementado y probado en Linux. NO cerrada** | Validación en Windows (rutas, `taskkill`, PowerShell, ACL de `data/`, Node ≥ 22) |

Criterio aplicado: ninguna fase se marca cerrada si requiere validación en Windows que no se ha podido ejecutar.

## Fase 2 — hecho (todo en la copia de trabajo; el original del PC no se ha tocado)

- Guarda de secretos compartida (`tools/guard/`): reglas únicas, plugin de Vite que impide servir y publicar credenciales (`dist/` limpio, `fs.deny`), `.env.example` conservado.
- Respaldo verificable en Node (`tools/backup/`): manifiesto con hashes, detección de faltantes, sobrantes, alterados, manifiesto manipulado; prueba de restauración.
- Mantenimiento (`tools/maintenance/`): `check-project`, `verify-ffmpeg` (usa el FFmpeg existente, no instala nada), `quarantine` (simulación por defecto, mueve y no borra).
- `vite.config.ts` corregido; `.bat` limpiados (sin marcas de bloque de código), `generar-voz.bat/.ps1`, `Respaldar Viral Factory.bat`, `.gitattributes`, `.env.example` sin BOM/mojibake.
- Pruebas: `npm run test:tools` → 30/30. Regresión idéntica a la línea base (ver `TEST_REPORT.md`).

## Fase 3 — hecho

- Paquete independiente `viral-factory-bridge/` (sin dependencias): servidor local, API, registro de 25 herramientas, sesiones, RBAC, aprobaciones, auditoría encadenada, redacción de secretos, límites, gestión de tareas y mensajes entre agentes, integración con el Gateway (`gateway.health`).
- Pruebas: `npm run test:bridge` → 109 (108 OK, 1 omitida opt-in), más pruebas de mutación (28 protecciones rotas una a una).
- Documentación: `viral-factory-bridge/README.md`, `ARCHITECTURE.md`.

## Fase 4b — Fundación (cerrada con limitaciones)
- Reconciliación de hashes: `34ebb0b` = commit inicial (`master` y `origin/master`); `1afa20c` = punta de `fase2-estabilizacion` en el PC tras `git am` del parche; árbol idéntico (`9e780f9b`) al de `58c335f` de la copia en la nube. Los 12 archivos locales del Bridge del PC coinciden con la base usada (11 solo difieren en saltos de línea CRLF).
- Implementado y probado contra PostgreSQL 16 (Linux): migraciones, event log, cola con recuperación y vallado, persistencia de estado con confirmación antes de responder, auditoría, respaldo verificable, importación verificada, `/v1/events`. 48/48 pruebas.
- **No validado en Windows ni contra PostgreSQL de Windows.** Pendiente en tu PC: instalar PostgreSQL local, `npm install`, `npm run db:migrate`, `npm run test:db` con `VF_TEST_DATABASE_URL` (guía de validación entregada aparte).
- **Punto de reanudación (2026-12-10, continuidad 2):** Gateway, Studio y Bridge arrancan en Linux; el montaje MP4 con FFmpeg local funciona y **el proyecto de ejemplo ya exporta (P-17)**; **no hay generación real de vídeo** (P-18) y no se declara funcional el motor audiovisual. Hardware del propietario: GT 710 2 GiB + Intel HD 4600 → sin generación local; la generación será un motor intercambiable (conector `remote_gpu` hecho, probado solo con servidor simulado; ver `MOTOR_VIDEO_INTERCAMBIABLE.md`). QC de clips integrado. **P-15 preparada, NO aplicada** (`INFORME_P15_PREPARACION.md` + diff aparte). **P-16 analizada, sin actualizar dependencias** (`INFORME_VITE_ESBUILD_P16.md`). Siguientes tareas: servidor de referencia para `remote_gpu` (necesita autorización), continuidad entre planos, Scene Planner, runtime de agentes (P-19), rediseño UX. Sin validar en Windows; sin commit.
- **Cierre de la revisión (2026-12-10):** migraciones (`down()` valida checksum antes de actuar), `GET /v1/events` (pruebas de paginación, >500, límites, orden, duplicados, parámetros), significado del `503` (`not_applied` / `indeterminate`, con 2 defectos reales corregidos), limpieza de recursos de prueba aunque falle una aserción (+ carrera `start`/`stop` del worker). 70 pruebas en Linux: 69 OK, 1 `todo` (P-14). Riesgos nuevos: P-14, P-15. Sigue **sin validar en Windows**; sin commit ni push.
- Pendiente 4b-4 restante: mover los renders a la cola y pasar a `await` los cambios de job en segundo plano. Bridge: vinculación del contenido de `node archivo.js` (propuesta separada). D2 (jurisdicción) y D8 (presupuesto) siguen pendientes.

## Pendiente (en orden)

1. **Tú, en el PC:** aplicar el parche en una copia, ejecutar la lista de `TEST_REPORT.md` (sección "Pendiente en tu PC") y comunicar resultados.
2. Rotación de credenciales (diferida por tu decisión): ver `TECHNICAL_DEBT.md`, ítems S-1 a S-4. La protección contra nuevas exposiciones ya está hecha.
3. Decidir si se hace push de la rama (requiere tu autorización explícita).
4. Cerrar Fases 2 y 3 solo tras la validación en Windows.

## Backlog oficial y roadmap

Estado de cada tarea: **pendiente** = registrada, sin iniciar. Registrar una tarea aquí no cambia las prioridades de la Fase 4b; el orden se revisará contigo al terminar el trabajo actual.

### BL-01 — Estándar audiovisual y motor audiovisual de alta calidad (Directiva Oficial de Producto) — **PENDIENTE, sin iniciar**

- **Objetivo:** que Viral Factory Studio sea un **estudio audiovisual versátil de alta calidad** (no solo un generador de vídeos virales), con excelencia audiovisual, consistencia, dirección creativa y calidad de producción como criterios centrales de éxito. Cada mejora debe traducirse en resultados audiovisuales perceptibles y demostrables.
- **Ámbitos que la arquitectura debe contemplar** (no significa que estén terminados): cine y ficción, documental e historia, animación 2D/3D/cartoon, terror y ciencia ficción, publicidad, contenido viral y redes, educativo y explicativo, infantil (con controles de seguridad), faceless y narrativo, motivacional.
- **Alcance — siete áreas prioritarias:** (A) Director Audiovisual inteligente; (B) Scene Planner y dirección de escenas; (C) calidad de generación (verificar disponibilidad, integración, límites y resultados reales de cada proveedor); (D) consistencia visual (personajes, vestuario, escenarios, paleta, estilo); (E) director de voces y sonido; (F) Video Composer y posproducción (FFmpeg se conserva como pieza central); (G) Quality Control audiovisual (humano + técnico + métricas).
- **Arquitectura objetivo:** un núcleo común con **perfiles especializados** (cinematográfico, documental/histórico, animación y 3D, terror y ciencia ficción, publicidad, redes sociales, infantil y educativo), no siete motores. Tres responsabilidades separadas: inteligencia creativa, motor de generación, motor de posproducción; componentes sustituibles mediante adaptadores de proveedor.
- **Entregables previstos (en este orden, primero informar qué existe y qué falta):** diagnóstico del motor actual; inventario de capacidades clasificadas (implementada y funcional / implementada no validada / parcial / solo estructura / no implementada / bloqueada por proveedor, credenciales o coste); deficiencias; arquitectura objetivo; prioridades técnicas; dependencias y restricciones; banco de pruebas; plan incremental; criterios de aceptación con demostraciones.
- **Banco de pruebas:** proyectos de referencia por género, reproducibles con cada versión del motor; dimensiones imagen, movimiento, narrativa, continuidad, voz, sonido, montaje y rendimiento; sin puntuaciones inventadas; conservar muestras antiguas y nuevas; distinguir mejoras del software de mejoras debidas a modelos externos.
- **Orden estratégico indicado en la directiva:** (1) cerrar la Fase 4b; (2) preparar la entrega ejecutable de VFS para Windows; (3) recuperar la capacidad de ejecutar y probar VFS en tu PC; (4) auditoría exclusiva del motor audiovisual; (5) banco de pruebas; (6) Director Audiovisual y Scene Planner; (7) consistencia visual y calidad de generación; (8) voces, sonido y montaje; (9) Quality Control; (10) comparar resultados y consolidar.
- **Dependencias:** cierre de la Fase 4b; validación en Windows (Fases 2, 3 y 4b) y recuperación del entorno local; FFmpeg 9.1 verificado en tu PC; disponibilidad real de proveedores de vídeo/imagen/voz (Kling 1.6 Std T2V/I2V, Kling 1.6 Pro I2V, Wan 2.1, MiniMax Video-01, ElevenLabs, Gemini, OpenAI: antecedentes del proyecto, **no** se asumen operativos); decisión D8 (presupuesto) para cualquier proveedor de pago.
- **Restricciones:** presupuesto 0 USD (soluciones locales y de código abierto; sin créditos de pago ni contratación de proveedores; los modelos gratuitos locales no se asumen equivalentes a los comerciales); sin reescritura completa del motor; sin funcionalidades duplicadas; sin declarar funcionalidad audiovisual sin pruebas reales; sin commits, push, despliegues, instalaciones locales ni acciones con coste sin autorización; no tocar credenciales ni `.env`.
- **Equilibrio de producto:** tras la entrega ejecutable de la Fase 4b, la calidad audiovisual pasa a ser una de las prioridades principales; las funciones administrativas e infraestructura no deben desplazarla indefinidamente.
- **Relación con otras tareas:** complementa y no sustituye la Fase 4b; reorganiza, cuando tú lo decidas, el orden previsto para Command Center y Automation Engine. Fuente: Directiva Oficial de Producto recibida el 2026-12-10.

### BL-02 — Sistema multiagente de Viral Factory Studio (tres agentes virtuales) — **PENDIENTE, sin iniciar**

- **Prioridad asignada:** la **siguiente gran tarea de evolución**, inmediatamente después de la tarea actualmente pendiente (BL-03: seguridad del Bridge N2, ver abajo) y respetando las prioridades ya establecidas (cierre y validación de la Fase 4b, BL-01). No se implementa ni se interrumpe el trabajo actual. El orden exacto frente a los pasos 2–10 de BL-01 se fija cuando revises el backlog.
- **Debe terminarse antes de comenzar:** BL-03 (N2 del Bridge: aprobación ligada al hash del código local, con pruebas y evidencia presentadas). Mientras BL-03 no esté implementado y validado, la aprobación automática de clases que ejecutan código sigue desactivada.

**1. System Architect** — responsable de la arquitectura, optimización y mantenimiento técnico de todo el ecosistema.
- Auditar y optimizar código, configuraciones, dependencias y estructura del proyecto.
- Inspeccionar Node.js, FFmpeg, FFprobe, códecs y herramientas audiovisuales.
- Detectar errores, incompatibilidades, cuellos de botella y problemas de rendimiento.
- Evaluar y optimizar los motores audiovisuales y sus configuraciones.
- Identificar mejoras técnicas que aumenten la calidad, estabilidad y eficiencia.
- Inspeccionar y configurar herramientas y carpetas locales mediante permisos controlados.
- Proponer soluciones técnicas fundamentadas y verificar sus resultados.

**2. System Integrator** — responsable de la integración y compatibilidad de todos los componentes.
- Integrar la aplicación web, la extensión Chrome, Tampermonkey, el API Gateway, el Bridge y los motores.
- Mantener la comunicación correcta entre módulos y servicios.
- Trabajar coordinadamente con System Architect.
- Verificar versiones, formatos, parámetros, dependencias, conexiones y contratos entre componentes.
- Detectar y resolver incompatibilidades.
- Comprobar que las optimizaciones y modificaciones del System Architect funcionen correctamente dentro del producto completo.
- Prevenir regresiones y validar las integraciones.

**3. AI Production Director** — responsable de dirigir las producciones audiovisuales y de ser el principal interlocutor inteligente del usuario.
- Interpretar las instrucciones y necesidades creativas del usuario.
- Planificar guiones, escenas, narrativa, dirección artística, fotografía, iluminación, cámara, voces, música y montaje.
- Seleccionar los motores y herramientas adecuados para cada producción.
- Coordinar a System Architect y System Integrator cuando necesite optimizaciones, reparaciones o integraciones.
- Supervisar el proceso de generación audiovisual.
- Evaluar los resultados y detectar defectos.
- Solicitar correcciones, regeneraciones o mejoras cuando la calidad no alcance el estándar establecido.
- No considerar satisfactoria una producción únicamente porque el proceso técnico haya terminado.

**4. Coordinación entre los tres agentes** (un sistema coordinado, no tres asistentes independientes):
- Comunicación y delegación de tareas entre agentes.
- Asignación de responsabilidades claras.
- Dependencias y seguimiento de tareas.
- Estados de ejecución y resultados verificables.
- Historial de actividades y decisiones.
- Permisos diferenciados según las responsabilidades de cada agente.
- Supervisión humana para operaciones sensibles o destructivas.
- Prevención de conflictos cuando dos agentes intenten modificar los mismos recursos.

**5. Monitor visual de agentes** — centro de supervisión visual en tiempo real, integrado con el ecosistema de VFS (no una herramienta aislada sin conexión con el funcionamiento real), donde el usuario observe:
- Los tres agentes y sus responsabilidades.
- Qué está haciendo cada uno.
- Tareas pendientes, en ejecución y completadas.
- Dependencias y colaboración entre agentes.
- Progreso y resultados.
- Errores, bloqueos y solicitudes de autorización.

**6. Condiciones de implementación:** revisar el estado real de los componentes existentes y reutilizar lo construido; no duplicar sistemas; no crear agentes ficticios que solo cambien de nombre; no confundir una interfaz visual con agentes funcionales. Cada agente debe tener responsabilidades, herramientas autorizadas, mecanismos de ejecución, límites de permisos y pruebas verificables. Presupuesto 0 USD: herramientas locales, software libre y componentes sin cargos externos.

**7. Orden y entregables cuando llegue su turno:** (1) auditar los componentes multiagente existentes; (2) presentar qué existe realmente y qué falta; (3) diseñar la arquitectura definitiva de los tres agentes; (4) implementar sus responsabilidades y mecanismos de coordinación; (5) integrar el monitor visual; (6) pruebas funcionales individuales y colaborativas; (7) demostrar que los agentes completan tareas reales con resultados verificables. Las funciones originales de los tres agentes no se reducen ni se sustituyen.

- **Candidatos a reutilizar (por auditar, no asumidos como suficientes):** roles y herramientas de colaboración del Bridge (arquitecto, desarrollador, integrador, QA, director; `task.*`, `agent.message`), `event_log` y `work_queue` de la Fase 4b, `/v1/events`, y `VIRAL_FACTORY_MULTI_AGENT_MASTER_SPEC.txt`. Hoy el Gateway **no** tiene un runtime de agentes (deuda P-11).
- **Fuente:** nueva tarea oficial del backlog recibida el 2026-12-10.

### BL-03 — Bridge N2: aprobación ligada al hash del código local — **IMPLEMENTADO EN LINUX; PENDIENTE DE VALIDACIÓN EN WINDOWS Y DE TU REVISIÓN**

- Aprobada por el propietario el 2026-12-10 como primera entrega de `PROPUESTA_SEGURIDAD_BRIDGE.md`. Alcance exclusivo: diseño y desarrollo de N2 (no autoriza commits, push, instalaciones locales, cambios de configuración ni de credenciales).
- Diseño y casos de prueba entregados antes de implementar (`DISENO_N2_BRIDGE.md`). Implementación: `code-integrity.mjs`, `exec-guard.mjs`, cambios en `exec-policy.mjs`, `tools/proc.mjs`, `bridge.mjs`, `approvals.mjs`.
- Evidencia (Linux, Node 22.23.5): suite completa del Bridge 158 pruebas, 157 OK, 0 fallos, 1 omitida (3 ejecuciones); 5 comprobaciones de mutación. **Windows sin validar.**
- La aprobación automática de clases que ejecutan código sigue **desactivada** (por defecto en el código; `allowCodeAutoApprove`). No se reactiva hasta que valides N2 en Windows y decidas sobre N1/N3.
- Límites declarados: `TECHNICAL_DEBT.md` B-8…B-13. Siguiente: N1 + N3 (propuesta) — no iniciados.

### Versión consolidada para PC (v2) — **IMPLEMENTADA Y PROBADA EN LINUX; PENDIENTE DE VALIDACIÓN EN WINDOWS Y DE TU REVISIÓN**

- Une, sin tocar tu repositorio: catálogo de motores de vídeo, panel «Crear vídeo», motor tipográfico + P-27/P-32, userscript 3.1.0 y **producción local de un vídeo por escenas desde un guion** (`POST /v1/render/produce-local` + modo «Guion → vídeo» del panel). Detalle en `CHANGELOG.md`; deudas P-30…P-41 en `TECHNICAL_DEBT.md`. **v2:** cada escena elige su imagen (tuya, stock/archivo público o IA conectada) con respaldo anotado; editor de escenas, plantillas y ajustes recordados en el panel.
- Evidencia (Linux, Node 22, FFmpeg 6.1.1): `tsc` Studio y Gateway sin errores; Studio 35/35; Gateway `npm test` 41 pruebas, 39 OK y 2 que ya fallaban antes (P-36); Bridge 157/158 sin fallos; `vite build` OK; vídeo real producido desde el panel (14 s, 1080×1920, H.264+AAC, control de calidad sin alertas) y descargado. Sin errores de consola ni desbordes entre 350 y 1400 px.
- **Esto NO es generación de vídeo con IA.** Son tarjetas animadas, subtítulos y música sintética con FFmpeg. P-18 (vídeo generativo real) sigue abierto; el motor audiovisual no se declara funcional hasta ver un vídeo generado por IA desde una descripción.
- **Incremento v3 (Linux, sin validar en Windows):** blur-fit para material de otra orientación (P-42), tarjetas en paralelo (mejora ~4 %, P-35 abierto) y userscript 3.2.0 con pestaña «Guion → vídeo» (selección → MP4). El vídeo **generado por IA** sigue sin verse: P-18 abierto y la IA por escena solo se probó con un servidor GPU simulado.
- **Incremento v4 (calidad de vídeo; Linux, sin validar en Windows):** tipografía animada con palabras clave, música normalizada (−32,2 → −19,7 LUFS sin voz), barra de progreso, y P-36 resuelto. La calidad con voz real y stock real sigue sin comprobarse (P-44); el vídeo generado por IA sigue sin verse (P-18).
- **Incremento v5 (simulado; Linux):** director de motores por escena con respaldo (Wan 2.2 → LTX 2.5 simulados) y `tools/sim-engines/`. Sigue sin verse un vídeo generado por IA real (P-18/P-45).
- **Incremento v6 (escalera de métodos; simulado, Linux):** escenas `ai_image` y `auto` (vídeo IA en GPU → imagen IA + 2.5D → stock → texto), adaptador de Cloudflare con cupo y `parallax.ts`, capacidades en `/v1/render/produce-local/capabilities`, dos chips nuevos en el Studio. Probado de extremo a extremo con GPU, ComfyUI y Cloudflare **simulados** (4 métodos en un MP4, 9:16 y 16:9, también desde el panel). Pendiente: probar con tu cuenta real de Cloudflare (P-47), Windows, y un vídeo generado por IA real (P-18).
- **Incremento v7 (ruta Kaggle; borrador):** `tools/kaggle-worker/` para generar clips de vídeo con IA abierta en la GPU gratuita de Kaggle e importarlos al Gateway mezclados con imagen IA, stock y texto. Lado VFS probado; el cuaderno sin ejecutar. P-18 sigue abierto hasta que se vea un clip real (P-52).
- **Incremento v8 (ruta generativa en el Studio; borrador, Linux):** rutas `/v1/render/generative/pack|import`, panel «Vídeo generativo» (prompts → cuaderno → importar .zip), etiquetado `generated` validado en el Gateway. Pruebas Linux: Gateway 6/6 nuevas, Studio 38/38, Playwright OK. **Sin clip generativo real y sin Windows: BL-01/P-18 siguen abiertos.**
- **Incremento v9 (vía fácil «Crear mi vídeo»; Linux):** Modo fácil por defecto (texto → finalidad → plataforma → un botón), director con 4 agentes (reglas), 3 niveles de reintento automático y modo avanzado preservado. Pruebas Linux: Gateway director 5/5, Studio 41/41, Playwright móvil OK. Sin Windows ni IA/stock reales: BL-01/P-18 siguen abiertos.
- **Incremento v11 (director completo; Linux):** estado del equipo, idea→guion (Cloudflare texto + plantilla), retoque con otra toma y voz, marca guardada, reintentos sin estado. Pruebas Linux: director 5/5 + extras 5/5, Studio 43/43, Playwright móvil OK. Sin Windows ni servicios reales: BL-01/P-18 siguen abiertos.

## Decisiones técnicas

- Guarda y respaldo en Node sin dependencias para que funcionen igual en Windows y Linux.
- Bridge solo loopback, sin shell, sin modo ilimitado; todo lo destructivo, de instalación o de publicación pide aprobación del propietario.
- Nada de lo validado aquí sustituye una prueba en Windows.
