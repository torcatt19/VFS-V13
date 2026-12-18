# ARCHITECTURE — Viral Factory Studio

## Componentes y puertos

```
Navegador ──► Web Studio (Vite, :3000) ──► API Gateway (Fastify, :8787, contrato 2.1.0)
                  │                              ├─ M1 ingesta  ├─ M2 multi-LLM  ├─ M3 medios  └─ M4 render (FFmpeg)
Extensión MV3 / Userscript ───────────────────────┘
Agentes de IA ──► Local Agent Bridge (:8788, solo 127.0.0.1) ──► proyectos autorizados del PC
                                              └──► gateway.health → Gateway (:8787)
```

El Bridge es independiente: no se importa desde la web ni el Gateway, y solo habla con el Gateway por HTTP (`/v1/health`).

## Protección de credenciales (Fase 2)

- `tools/guard/secret-rules.mjs`: única fuente de reglas (nombres `.env*`, extensiones `.pem/.key/.pfx/.p12/.kdbx/.ppk/.token/.secret`, señuelos con sufijo hexadecimal). Mantiene `.env.example`.
- `vite-plugin.mjs`: en desarrollo responde 404 (incluidas variantes codificadas) y `server.fs.deny`; en `vite build` elimina de `dist/` lo que coincida y lo registra. No borra archivos ajenos al build.
- `tools/backup`: manifiesto con SHA-256, verificación (faltantes, sobrantes, alterados, manifiesto manipulado), prueba de restauración; excluye credenciales.
- `tools/maintenance/quarantine.mjs`: mueve (no borra) a `../_cuarentena_credenciales/<fecha>/`; simulación por defecto.

## Local Agent Bridge (Fase 3)

Carpeta `viral-factory-bridge/` (≈1 900 líneas de código, sin dependencias; Node ≥ 22).

| Módulo | Responsabilidad |
|---|---|
| `server.mjs` | HTTP loopback, comprobación de Host/Origin, límites de cuerpo y tiempo, rutas `/v1`. |
| `bridge.mjs` | Orquestación: autenticar → permiso → proyecto → validar → aprobación → manejador → auditoría → redacción. |
| `tokens.mjs`, `sessions.mjs` | Tokens `vfb1` firmados por HMAC con caducidad y revocación; sesiones. |
| `roles.mjs` | Roles configurables; sin `*` ni modo ilimitado; permisos de administración solo para `owner`. |
| `pathguard.mjs` | Validación de rutas Windows y contención con `realpath`; credenciales siempre denegadas. |
| `projects.mjs` | Registro de proyectos, sin solapes, raíces prohibidas, escritura autorizada por proyecto. |
| `approvals.mjs` | Aprobaciones de un solo uso ligadas a agente, proyecto, herramienta y hash de argumentos. |
| `audit.mjs` | Cadena de hash HMAC + `.head`; verificación; recuperación de línea parcial. |
| `redact.mjs` | Redacción por patrones y valores exactos; tiempo lineal. |
| `exec-policy.mjs`, `process-runner.mjs`, `executables.mjs` | Planificación y ejecución sin shell, entorno filtrado, tiempo y salida acotados. |
| `limits.mjs` | Cubo de fichas por token y límites de concurrencia. |
| `tools/*.mjs` | 25 herramientas: fs, proc, git, sys/gateway, tareas, mensajes, memoria. |
| `cli.mjs` | Administración local del propietario. |

Datos en `viral-factory-bridge/data/` (clave, auditoría, tareas): nunca en Git ni en ZIP.

## Decisiones

1. Sin dependencias para reducir superficie de ataque y facilitar el uso en Windows.
2. El propietario es un rol humano distinto de los roles de agente; un agente no puede aprobarse a sí mismo.
3. Las aprobaciones se ligan al hash de los argumentos: aprobar una acción no autoriza otra distinta.
4. El borrado es siempre un movimiento a papelera del proyecto.

## Limitaciones de seguridad (aceptadas y documentadas)

Sin sandbox del sistema operativo; el código aprobado corre con tus privilegios; TOCTOU entre comprobación y uso; hardlinks no detectados; `0600` no aplica en Windows. Detalle en `TECHNICAL_DEBT.md`.

## Persistencia (Fase 4b)

Dos modos, elegidos por `DATABASE_URL`: **JSON/memoria** (por defecto, como antes) o **PostgreSQL** (`src/core/db/`). El resto del Gateway usa la misma API síncrona de `PersistentStateStore`; `PgStateStore` la hereda y lee de memoria. Las escrituras van a PostgreSQL en una transacción por lote (estado + eventos juntos). Las **peticiones que modifican datos no se responden hasta que PostgreSQL confirma** (`onSend` + `confirm()`); si no confirma → `503 persistence_unavailable`; mientras la base rechaza escrituras → fail-closed. Tablas con `workspace_id` (un `licenseId` = un workspace). Event log de solo añadir (triggers contra UPDATE/DELETE/TRUNCATE) y cola durable (`work_queue`: `FOR UPDATE SKIP LOCKED`, lease, token de vallado `attempts`, reintentos con espera, `dead`, recuperación) disponibles para el Automation Engine y el Command Center. Migraciones versionadas con checksum, `down`, bloqueo consultivo y respaldo verificado antes de migrar/revertir con datos (`db:backup`, `db:verify-backup`, `db:restore`). **`down()` verifica antes el checksum de cada migración a revertir** contra el código actual: si no coincide (el `down()` del código ya no corresponde a lo que se aplicó) o la base tiene una versión que el código no conoce, se rechaza **todo** el lote sin abrir ninguna transacción ni crear respaldo (`planDown()` lo comprueba sin escribir; el CLI `db:rollback` lo llama antes del respaldo).

### Significado de un `503` en una operación que modifica datos (Fase 4b)

El cuerpo y la cabecera `x-vf-outcome` dicen qué pasó; el cliente no debe adivinarlo:

| Respuesta | `outcome` | Qué garantiza | Qué debe hacer el cliente |
|---|---|---|---|
| `503 persistence_unavailable` con `outcome: "not_applied"` (barrera `onRequest`: la base está rechazando escrituras) | `not_applied` | La operación **no se ejecutó**: no cambió memoria ni base. | Reintentar cuando la base vuelva. Es seguro. |
| `503 persistence_unavailable` con `outcome: "indeterminate"` (la operación sí se ejecutó en memoria y PostgreSQL no llegó a confirmar) | `indeterminate` | **Puede** guardarse más tarde (el almacén reintenta) o perderse si el proceso se reinicia antes. Nunca se informa como guardada. | No darla por hecha: comprobar el estado. Reintentar solo si la operación es idempotente (p. ej. `PUT`/creación con `id` propio, o `Idempotency-Key`). |

Un reintento a ciegas de una creación **sin `id` ni clave de idempotencia** puede duplicar el elemento si el primer intento acabó guardándose (probado: P3 en `persistence-503.test.ts`; deuda P-1). Con `id` propio o clave de idempotencia no hay duplicado ni pérdida (P2, P5). Se mantiene este comportamiento a propósito: la alternativa (revertir en memoria lo ya ejecutado) no es posible de forma segura para efectos externos y no se cambia sin una fase propia. `isDegraded()` se mantiene en `true` durante todo el intento de reintento (antes se abría un hueco en el que entraban escrituras nuevas).

## Equipo de agentes IA de producción

Tres agentes mejoran cada vídeo y caen a las reglas de siempre cuando no hay IA. Viven en `viral-factory-gateway/src/engines/agents/` como funciones puras con el cliente de IA inyectado (`AgentLlm`); `produce-local` nunca llama a un agente: recibe `character`, `sceneStyle` y `audioMix` ya decididos.

| Agente | Qué decide | Presupuesto | Sin IA |
|---|---|---|---|
| Director | ruta de cada escena (IA / stock / propio), estilo de escena, subtítulos, personaje y su posición | 1 llamada (+1 de reparación) | reglas actuales |
| Productor | voz, ambiente y mezcla de audio (`audioMix`: loudness, bajada de música) | 1 (+1) | mezcla por reglas |
| Inspector | revisa el vídeo ya terminado (fotogramas, volumen, banderas de clips), puntúa y propone arreglos | ≤ 8 llamadas de visión, en lotes de ≤ 2 fotogramas | informe por reglas |

- Proveedores: `VF_AGENT_PROVIDERS` (Cloudflare, Groq, OpenRouter). La visión usa Groq/OpenRouter.
- Cada informe dice si actuó «IA» o «reglas». Si el cupo se agota a mitad (Director sí, Productor no), el vídeo sale con el plan del Director y la mezcla por reglas.
- Personaje: se dibuja antes del filtro `ass` (debajo de los subtítulos), su caja nunca entra en la banda de subtítulos y no aparece en escenas < 3,2 s. Si su PNG falta o FFmpeg falla, se reintenta una vez sin personaje y el informe lo dice; el render nunca falla por esto.
- Las rutas solo añaden campos; las respuestas y los 4xx existentes no cambian.

### Rutas (todas con `Authorization: Bearer`, 0 créditos salvo producir)

| Ruta | Uso |
|---|---|
| `POST /v1/agents/plan` | Director + Productor para el Modo IA (sugerencias, `sceneStyle`, `audioMix`) |
| `POST /v1/agents/inspect/:jobId` | Inspector. Guarda `result.inspection` y la devuelve guardada salvo `?force=1` |
| `POST /v1/director/retry` | Reintento dirigido (arregla solo las escenas señaladas; 409 «ya se corrigió» si se repite; límite persistido en `job.result`) |
| `GET /v1/agents/system-check` | «Estado del equipo»: Guardián, caché 60 s (`?refresh=1` la salta) |
| `GET /v1/agents/activity` y `/activity/stream` | Sala de control: actividad en vivo (SSE solo con cabecera `Authorization`, ping 15 s; el Studio usa `fetch` y vuelve al sondeo si falla) |
| `GET /api/characters/:id/image` | Miniatura del personaje |

### Variables (todas opcionales)

| Variable | Defecto | Efecto |
|---|---|---|
| `VF_AGENTS` | `auto` | `off` = reglas actuales, ningún agente corre |
| `VF_AGENT_PROVIDERS` | `cloudflare,groq,openrouter` | orden de proveedores de los agentes |
| `VF_INSPECTOR_VISION` | `auto` | visión del Inspector |
| `VF_INSPECTOR_MIN_SCORE` | `70` | nota mínima para aprobar |
| `VF_INSPECTOR_MAX_RETRIES` | `1` | arreglos automáticos por vídeo |
| `VF_INSPECTOR_TRANSCRIBE` | `off` | `on` transcribe el audio para comparar con el guion |

### Qué pasa sin IA

Sin cupo, sin proveedor de visión o con `VF_AGENTS=off`: el comportamiento es exactamente el anterior (reglas), `agentsRun` marca cada agente como `rules`, y el Inspector (si se llama) devuelve un informe por reglas (`usedAi: false`).
