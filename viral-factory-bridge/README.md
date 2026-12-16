# Viral Factory Bridge (Local Agent Bridge)

Servidor local, sin dependencias externas (solo Node ≥ 22), que permite a agentes de IA con **roles** trabajar
sobre proyectos autorizados de tu PC con **permisos, aprobaciones y auditoría**. No hay modo "sin restricciones".

> Estado: implementado y probado en un entorno Linux (ver `../TEST_REPORT.md`). **No validado todavía en Windows.**
> No está cerrado como fase hasta pasar la lista de comprobación de `../TEST_REPORT.md` en tu PC.

## Guía rápida de 3 pasos (Windows)

1. **Autoriza tu proyecto y emite tokens.** Doble clic en `Administrar Viral Factory Bridge.bat` y escribe, de uno en uno:
   - `init`
   - `add-project --id viral-factory-studio --root "C:\ruta\a\tu\proyecto" --write` (sin `--write` el proyecto es de solo lectura)
   - `issue-token --role owner --ttl 8h` (token humano: aprueba y audita)
   - `issue-token --role developer --project viral-factory-studio --ttl 8h` (token para el agente)

   Cada token se muestra **una sola vez**. Guárdalo en un gestor de contraseñas; no lo pegues en chats ni en Git.
2. **Arranca el Bridge.** Doble clic en `Iniciar Viral Factory Bridge.bat`. Escucha solo en `127.0.0.1:8788`.
3. **Comprueba.** En otra consola: `curl http://127.0.0.1:8788/v1/health` debe devolver `{"ok":true,...}`.

Aprobar acciones pendientes (en una consola nueva, con el token de propietario):

```
set VFB_TOKEN=<token de propietario>
node viral-factory-bridge\src\cli.mjs approvals
node viral-factory-bridge\src\cli.mjs approve <id>
node viral-factory-bridge\src\cli.mjs deny <id>
```

Verificar la integridad de la auditoría: `npm run bridge:verify-audit` (desde la raíz del proyecto).

## Modelo de seguridad (resumen)

| Capa | Qué hace |
|---|---|
| Red | Solo loopback; comprueba `Host` y `Origin`; JSON obligatorio; límite de cuerpo; timeouts. |
| Autenticación | Token `vfb1.<payload>.<HMAC>` por rol, con caducidad (máx. 7 días por defecto) y revocación. |
| Autorización | RBAC por rol + autorización de escritura por proyecto + patrones de escritura por rol. |
| Rutas | Validación estricta de rutas Windows (unidades, UNC, `..`, flujos NTFS `:`, nombres reservados, nombres 8.3), contención con `realpath`, credenciales siempre denegadas. |
| Aprobaciones | Un solo uso, ligadas a agente + proyecto + herramienta + hash de argumentos, caducan; solo el propietario decide. |
| Auditoría | Cadena de hash HMAC con sellado `.head`; verificable; no guarda secretos. |
| Secretos | Redacción por patrones y por valores exactos en toda salida; los `.env` y claves no se pueden leer ni listar. |
| Procesos | Sin shell; ejecutable absoluto; entorno filtrado (lista blanca); validación de argumentos; límites de tiempo, salida y concurrencia. |
| Git | Commit solo de rutas explícitas, hooks desactivados, analiza secretos antes de confirmar, `push` siempre con aprobación. |

### Límites conocidos (no ocultos)

- **No es un sandbox del sistema operativo.** El código del proyecto que apruebes (`npm run`, `node script.js`) se ejecuta con tus privilegios.
- Hay una ventana TOCTOU entre la comprobación de una ruta y su uso; los hardlinks no se detectan.
- En Windows el modo `0600` no se aplica: protege `viral-factory-bridge\data\` con permisos de carpeta (ACL) de tu usuario.
- Las instalaciones fuerzan `--ignore-scripts`. `ffmpeg` rechaza filtros que leen archivos (`movie=`, `subtitles=`, `textfile`…) y el demuxer `concat`.
- Probado solo con Node 22.23.5 en Linux. Rutas y `taskkill` de Windows **sin ejecutar**.

## Roles (configurables en `bridge.config.json`, clave `roles`)

| Rol | Lectura | Escritura (patrones) | Procesos | Otros |
|---|---|---|---|---|
| `owner` (humano) | sí | — | — | administra tokens, proyectos, aprobaciones, auditoría |
| `architect` (Arquitecto) | sí | `*.md`, `docs/**` | no | tareas, mensajes |
| `developer` (Desarrollador) | sí | `**` | node, npm, npx, ffmpeg, ffprobe | borrar (aprobación), instalar (aprobación), `git.commit` |
| `integrator` (Integrador) | sí | `viral-factory-*/**`, `*.md`, `*.bat`, `*.ps1`, `vite.config.ts`, `package.json`, `scripts/**`, `tools/**` | + powershell (aprobación) | `git.commit` |
| `qa` (QA) | sí | `**/*.test.*`, `tests/**`, `TEST_REPORT.md`, `reports/**` | solo `test*`, `lint*`, `check*`, `build` | — |
| `production_director` (Director de producción IA) | sí | `*.md`, `docs/**`, `producciones/**` | no | tareas, mensajes |

Ningún rol de agente tiene `git.push`, permisos de administración ni `*`. Para dar `git.push` a un rol hay que definirlo
explícitamente en la configuración, y cada push seguirá pidiendo aprobación.

## Política de aprobaciones

| Acción | ¿Necesita aprobación del propietario? |
|---|---|
| Leer, listar, buscar, consultar Git | No (según permisos del rol). |
| Escribir en el proyecto | No, si el proyecto tiene escritura autorizada y el patrón del rol lo permite. |
| Escribir archivos sensibles (`package.json`, `*.bat`, `*.ps1`, `manifest.json`, `.github/**`, `Dockerfile*`, `bridge.config.json`, `*.user.js`…) | **Sí** |
| Borrar | **Sí** (se mueve a la papelera del proyecto, no se elimina). |
| Instalar dependencias (`npm install`, `npx`) | **Sí**, siempre. |
| Ejecutar scripts (`npm run`, `node`, `powershell`) | **Sí**, salvo clases en `autoApprove` del proyecto (por defecto solo `ffmpeg` y `ffprobe`). |
| `git commit` | Configurable por proyecto (`allow` o `approval`); **sí** en ramas protegidas (`master`, `main`). |
| `git push` | **Sí**, siempre. |

Flujo: el agente llama a la herramienta → recibe `approval_required` con un `approvalId` → el propietario ejecuta `approve <id>` →
el agente repite la **misma** llamada con `"approvalId": "<id>"`. Un agente nunca puede aprobar sus propias solicitudes.

## API HTTP

Base: `http://127.0.0.1:8788`. Todas las respuestas son JSON `{ "ok": true, ... }` o `{ "ok": false, "error": { "code", "message", "details?" } }`.
Cabecera: `Authorization: Bearer <token>`. Excepto `/v1/health`, todo requiere token.

| Método y ruta | Permiso | Descripción |
|---|---|---|
| `GET /v1/health` | — | Estado del Bridge. |
| `GET /v1/whoami` | token | Rol, proyecto, caducidad y permisos efectivos. |
| `GET /v1/roles` | token | Roles y permisos. |
| `GET /v1/tools`, `GET /v1/tools/:name` | token | Registro de herramientas visible para tu rol. |
| `POST /v1/tools/:name` | según herramienta | Invoca una herramienta. Cuerpo: `{ "args": {...}, "approvalId"?: "..." }`. |
| `GET /v1/projects` | token | Proyectos visibles (el propietario ve las rutas). |
| `POST /v1/projects`, `PATCH /v1/projects/:id` | `admin.projects` | Alta o cambio de proyectos. |
| `POST /v1/tokens`, `DELETE /v1/tokens/:jti` | `admin.tokens` | Emitir o revocar tokens. |
| `GET /v1/sessions` | `admin.sessions` | Sesiones activas. |
| `GET /v1/approvals?status=pending` | token | Propietario: todas. Agente: solo las suyas. |
| `POST /v1/approvals/:id/decision` | `admin.approvals` | `{ "decision": "approve"\|"deny", "note"? }`. |
| `GET /v1/audit?limit=50`, `GET /v1/audit/verify` | `audit.read` | Registros y verificación de la cadena. |

Códigos de error: `unauthenticated`, `token_invalid`, `token_expired`, `token_revoked`, `forbidden`, `path_invalid`, `path_denied`,
`path_outside_project`, `approval_required`, `rate_limited`, `invalid_args`, `bad_request`, `too_large`, `not_found`, `conflict`,
`busy`, `timeout`, `unavailable`, `internal_error`, más `host_not_allowed` y `origin_not_allowed` (comprobaciones del servidor).

## Registro de herramientas (25)

| Herramienta | Permiso | Resumen |
|---|---|---|
| `fs.list`, `fs.read`, `fs.search` | `fs.read` | Listar, leer (≤ 1 MB) y buscar texto literal. Ocultan credenciales. |
| `fs.write` | `fs.write` | Escritura atómica con copia previa; aprobación si es sensible. |
| `fs.backup` | `fs.read` | Copia un archivo a la carpeta de copias del proyecto. |
| `fs.delete` | `fs.delete` | Mueve a la papelera del proyecto (aprobación). |
| `proc.run` | `proc.run` | Ejecuta `node`, `npm`, `npx`, `ffmpeg`, `ffprobe`, `powershell` según rol y política. |
| `proc.list`, `proc.output`, `proc.cancel` | `proc.run` | Gestión de procesos lanzados por tu rol. |
| `git.read` | `git.read` | `status`, `diff`, `log` o `branch` (rama actual); solo lectura. |
| `git.commit` | `git.commit` | Commit de rutas explícitas; bloquea si detecta secretos. |
| `git.push` | `git.push` | Push con aprobación. |
| `sys.info`, `sys.processes` | `sys.inspect` | Información del equipo y lista de procesos (PID y nombre). |
| `gateway.health` | `gateway.read` | Consulta `/v1/health` del Gateway (127.0.0.1:8787). |
| `project.info` | `project.read` | Datos del proyecto y de tu rol. |
| `task.create`, `task.list`, `task.update` | `task.write` / `task.read` | Gestión de tareas del proyecto. |
| `agent.send`, `agent.inbox`, `agent.ack` | `agent.message` | Mensajes entre roles del mismo proyecto. |
| `memory.get`, `memory.add` | `task.read` / `task.write` | Notas persistentes del proyecto. |

Los argumentos exactos de cada una se obtienen con `GET /v1/tools/:name`.

## Configuración

Copia `bridge.config.example.json` a `bridge.config.json` (está en `.gitignore`) y ajusta: `port`, `gatewayUrl`, `allowedOrigins`,
`approvalTtlSec`, `tokenMaxTtlSec`, `limits`, `executables` (rutas absolutas a `ffmpeg`, `git`, etc. si no están en el PATH) y `roles`.
Los datos (clave de firma, auditoría, proyectos, tareas) viven en `viral-factory-bridge/data/` y **no deben subirse a Git ni a ningún ZIP**.

## Pruebas

```
npm run test:bridge                      # 109 pruebas (1 omitida: Gateway real)
set VFB_TEST_REAL_GATEWAY=1 & npm run test:bridge   # incluye Gateway real (necesita Gateway compilado)
```
