# FICHA EJECUTABLE — FASE 4b: FUNDACIÓN DE PLATAFORMA

Rama de trabajo: `fase4b-fundacion` (local, sin commits). Base: árbol de `fase2-estabilizacion` (`1afa20c` en tu PC ≡ `58c335f` en mi copia, mismo árbol `9e780f9b`) + tus 12 archivos locales del Bridge sin commitear.
Presupuesto: **0 USD**. PostgreSQL local, sin hosting. FFmpeg sin cambios.

## 1. Problema que resuelve

Hoy el Gateway guarda todo en un JSON (`data/gateway-state.json`) y los trabajos viven en memoria. No hay historial auditable, ni cola que sobreviva a un reinicio, ni aislamiento por espacio de trabajo. Sin eso no se puede construir el Automation Engine ni el Command Center.

## 2. Decisión de diseño: estrangulamiento, no reescritura

El código actual usa `PersistentStateStore` de forma **síncrona** en ~15 sitios (auth, proyectos, render, TTS). Reescribirlo a `async` tocaría rutas que funcionan. Por eso:

- `PgStateStore` **hereda** de `PersistentStateStore`: misma API síncrona, mismos tipos. Lee de memoria y **escribe en PostgreSQL con escritura diferida** (agrupada, en orden, con `flush()` en el cierre).
- Se activa **solo** si existe `DATABASE_URL`. Sin ella, todo sigue exactamente igual (JSON). Ese es el **modo degradado**.
- Cambios en código existente: `state-store.ts` (3 miembros `private`→`protected` + `isPersistent()`), `app.ts` (composición opcional), `routes/account.ts` (salud), `routes/types.ts` (campo opcional), `package.json` (+`pg`).

**Garantía de confirmación (revisada en el cierre de 4b):** el Gateway **no responde "correcto" a una operación que modifica datos hasta que PostgreSQL haya confirmado la escritura** (barrera `onSend` + `confirm()`); si no se confirma, responde `503 persistence_unavailable`. Mientras la base rechaza escrituras, las operaciones nuevas que modifican datos se rechazan antes de ejecutarse (fail-closed) y las lecturas llevan la cabecera `x-vf-persistence-pending: 1` si hay datos sin confirmar. **Límites que siguen vigentes:** (1) un `503` por fallo de confirmación es de **resultado indeterminado**: la operación ya está en memoria y se confirmará sola cuando la base vuelva, así que el cliente debe tratarla como "pendiente" (y usar claves de idempotencia al reintentar); (2) los cambios que el servidor hace por su cuenta, sin petición (p. ej. progreso de un render en segundo plano), siguen siendo de escritura diferida con reintento y se ven en `/v1/health`; pasan a `await` cuando los renders usen la cola (4b-4 restante).

## 3. Componentes

| Componente | Archivo | Reutiliza |
|---|---|---|
| Conexión y salud | `src/core/db/pool.ts` | `redactSecrets` para errores |
| Migrador versionado up/down | `src/core/db/migrator.ts` + `migrations/` | — |
| Event log append-only | `src/core/db/event-log.ts` | `redactSecrets` |
| Cola durable | `src/core/db/work-queue.ts`, `queue-worker.ts` | patrón idempotencia de `job-store` |
| Persistencia de estado | `src/core/db/pg-state-store.ts` | hereda `PersistentStateStore` |
| Composición | `src/core/db/index.ts` (`openDurable`) | — |
| CLI | `scripts/db.ts` (`npm run db:migrate / db:status / db:rollback`) | — |
| Endpoint línea de tiempo | `GET /v1/events` (solo lectura, con licencia) | `requireLicense` |

## 4. Esquema PostgreSQL

- **0001_foundation**: `workspaces`, `app_meta`, `event_log` (inmutable por *trigger*), `work_queue`.
- **0002_studio_state**: `studio_projects`, `gateway_jobs`, `idempotency_keys`, `credit_ledger`, `media_assets`, `license_state`.
- Todas las tablas de negocio llevan `workspace_id uuid NOT NULL REFERENCES workspaces`.
- Mapeo actual: **un `licenseId` = un workspace** (`workspaces.slug = licenseId`, se crea al primer uso). Permite multi-tenant real más adelante sin cambiar tablas.
- Migraciones: `schema_migrations(version, name, checksum, applied_at)`, bloqueo consultivo (`pg_advisory_lock`) contra ejecuciones simultáneas, **checksum** para detectar migraciones editadas, `down` por migración (probado subir→bajar→subir).

## 5. Cola durable

- `enqueue` idempotente (`UNIQUE (workspace_id, idempotency_key)`), prioridad, `run_at`.
- `claim` con `FOR UPDATE SKIP LOCKED` y **lease** (`locked_until`); `heartbeat` para extenderlo.
- `complete` / `fail` **con vallado**: solo el worker que posee el lease puede cerrar el trabajo (un worker "zombi" no pisa a otro).
- Reintentos con *backoff* exponencial; al agotar `max_attempts` → `dead`. Errores `NonRetryableError` → `dead` directo.
- **Recuperación tras reinicio:** `recoverExpired()` devuelve a `queued` los `running` con lease vencido (y modo `singleNode` para reclamar de inmediato los de un proceso anterior).
- Cada transición escribe un evento (`queue.enqueued|claimed|completed|retry_scheduled|dead|recovered`).

## 6. Event log

Append-only, orden total por `id`, filtrable por `workspace_id`, `subject_type/subject_id`, `after` (cursor). Los cambios de estado de jobs y movimientos de créditos del Gateway generan eventos automáticamente al persistir. Payload pasa por `redactSecrets`.

## 7. Qué NO entra en 4b (y por qué)

- Mover los renders FFmpeg existentes a la cola: es 4b-4 (requiere tocar `render.ts`). Aquí la cola queda lista, probada y sin usar por rutas viejas.
- Autenticación por usuario y roles de producto: Fase 9.
- Hosting/gestión de PostgreSQL: fuera de presupuesto; la guía de instalación local va en la sección 9.

## 8. Pruebas y criterios de aceptación

Pruebas automáticas contra **PostgreSQL real** (variable `VF_TEST_DATABASE_URL`; sin ella se **omiten** y se informa). Criterios:

| # | Criterio | Prueba |
|---|---|---|
| A1 | Migraciones suben, son idempotentes y bajan a cero sin residuos | migrator |
| A2 | Dos migradores simultáneos no corrompen | migrator (concurrencia) |
| A3 | Migración alterada se detecta por checksum | migrator |
| A4 | `event_log` no admite UPDATE/DELETE y no guarda secretos | event-log |
| A5 | 20 trabajos, 5 reclamadores concurrentes: cada trabajo se reclama una sola vez | queue |
| A6 | Encolar con la misma clave de idempotencia no duplica | queue |
| A7 | Fallo → reintento con espera → `dead` al agotar | queue |
| A8 | Lease vencido se recupera; worker zombi no puede cerrar | queue |
| A9 | "Reinicio": proceso nuevo con pool nuevo retoma trabajos `running` huérfanos | queue |
| A10 | Proyectos, jobs, créditos, assets y licencias sobreviven a reinicio | pg-state-store |
| A11 | Aislamiento: un workspace no ve datos de otro | event-log, queue, state |
| A12 | Importación única desde el JSON existente sin modificarlo | pg-state-store |
| A13 | Sin `DATABASE_URL` el Gateway se comporta como antes (suite actual intacta) | gateway.test.ts |
| A14 | Gateway con PostgreSQL: crear proyecto, cerrar, reabrir y leerlo | integración |
| A15 | Fallo de la BD no tumba el proceso y se refleja en salud | pg-state-store |

Criterios complementarios (comportamientos exigidos después que no encajaban exactamente en A1–A15):

| # | Criterio | Prueba |
|---|---|---|
| C1 | Un `200` implica fila confirmada en PostgreSQL; con la base caída: `503`, escrituras nuevas bloqueadas, recuperación automática, cierre ordenado sin ocultar el fallo | persistence-confirm |
| C2 | Atomicidad: si falla el evento, el cambio de estado se revierte (cola y almacén de estado) | hardening |
| C3 | Efecto externo + muerte antes de `complete()`: el reintento usa la misma clave y el efecto ocurre una vez | hardening |
| C4 | Eventos de proyecto, administración y seguridad; sin secretos; una acción admin que no se puede auditar no se aplica | hardening |
| C5 | `/v1/events`: paginación sin huecos ni repetidos, límite acotado, parámetros inválidos rechazados | hardening |
| C6 | Respaldo verificado (SHA-256 + índice), alterado = rechazado, rollback destructivo + restauración recupera los datos | backup-import |
| C7 | Importación JSON verificada (IDs por licencia), repetible sin duplicados, origen intacto | backup-import |
| C8 | Base con datos y migraciones pendientes: el Gateway no arranca (hay que usar `db:migrate`, que respalda antes) | backup-import |

## 9. Cómo tendrás PostgreSQL local gratis (a validar en tu PC)

1. Instalar PostgreSQL para Windows (gratuito, instalador oficial) o usar los binarios portables; crear base `viral_factory` y usuario propio. **Aún no verificado en tu PC.**
2. En `viral-factory-gateway\.env` añadir `DATABASE_URL=postgres://usuario:clave@127.0.0.1:5432/viral_factory` (lo editas tú; yo no toco `.env`).
3. `npm install` en `viral-factory-gateway` y `npm run db:migrate`. Sin esto, el Gateway sigue en modo JSON.

## 10. Plan de entregas

4b-1 capa BD + migraciones · 4b-2 event log + cola + recuperación · 4b-3 integración opt-in en el Gateway + `/v1/events` · 4b-4 (siguiente) cola en rutas de render y `await` en ledger · Seguridad Bridge (vinculación de contenido en `node archivo.js`) en entrega propia, antes de ejecución autónoma amplia.
