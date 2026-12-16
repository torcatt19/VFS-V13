# TEST_REPORT — Fases 2 y 3

Fecha: 2026-12-09. Entorno: **contenedor Linux en la nube** (Node 22.23.5, npm 10.9.9, git 2.43, ffmpeg/ffprobe 6.1.1). **Nada de esto se ha ejecutado en tu PC con Windows.** Solo se declaran como pasadas las pruebas realmente ejecutadas.

## 1. Ejecutadas y superadas (Linux)

| Prueba | Resultado |
|---|---|
| `npm run test:tools` (guarda 10, respaldo 13, mantenimiento 7) | 30/30 |
| `npx tsc --noEmit` (web) | código 0 |
| `npx vite build` | correcto; `check-project`: correcto |
| `npm run test:bridge` | 109 pruebas: 108 OK, 0 fallos, 1 omitida (Gateway real, opt-in) |
| `VFB_TEST_REAL_GATEWAY=1` (Gateway compilado sin `.env`) | 7/7 en `gateway.test.mjs`, sin procesos huérfanos |
| Extensión (línea base y después) | 7/7 |
| Validadores web (línea base y después) | 10/10 |
| Gateway `tsc` | código 0 |
| Gateway `src/gateway.test.ts` (línea base y después) | 17 OK / **2 fallan** (pruebas 11 y 17: exportación real con FFmpeg, `aac … NaN/Inf`). Igual antes y después de mis cambios. Probable diferencia FFmpeg 6.1.1 frente a 9.1; **sin verificar** |

Comprobaciones manuales reales (Linux):
- Respaldo sobre el árbol real (119 archivos): crear, verificar y probar restauración, correcto. 6 mutaciones (archivo faltante, byte alterado, archivo sobrante, sobrante en raíz, manifiesto manipulado, hash ausente) → cada una detectada con código 1; copia sin mutar → código 0.
- Vite: señuelo `.env_senuelo` eliminado de `dist/` con mensaje; 404 en desarrollo para el señuelo y variantes codificadas; 200 para un archivo inocuo.
- Gateway compilado y arrancado con token falso y sin claves de proveedores: `/v1/health` 200 (contrato 2.1.0); preflight CORS desde :3000 correcto; origen ajeno → 500 (preexistente).
- Studio con Chromium sin interfaz: renderiza, llama a `/v1/health` (200) y `/v1/account/usage` (401 sin licencia).
- Bridge de extremo a extremo con el CLI real y HTTP (directorio de datos temporal, proyecto de prueba con `.env` falso): `init`, `add-project`, `issue-token`, `start`; lectura permitida; `.env` → `path_denied`; escritura sensible → `approval_required`; el agente no puede autoaprobarse; el propietario aprueba y el reintento funciona con copia previa; `Host` falso rechazado; auditoría íntegra (15 registros); 0 apariciones del valor falso en la auditoría.

### Cobertura de las pruebas exigidas del Bridge
Rutas válidas e inválidas (`pathguard`), carpetas autorizadas y no autorizadas (`bridge-fs`, proyectos), redacción de secretos (`redact`, incluido rendimiento lineal), tokens válidos y caducados (`tokens`), separación de roles (`roles-approvals`, `bridge-core`), auditoría y cadena de hash con manipulación, empalme y recuperación (`audit`), control de permisos y aprobaciones, recuperación de errores (`server`, `bridge-proc`), comunicación con el Gateway (`gateway`), política de ejecución (`exec-policy`), Git con remoto local (`bridge-git`), colaboración (`bridge-collab`).

### Pruebas de mutación
28 protecciones del Bridge rotas una a una: 26 detectadas de inmediato; 1 equivalente (contención léxica, redundante con `realpath`); 1 hueco real (enlace `prev` de la auditoría) → se añadió prueba y ahora se detecta. Una mutación (instalar sin aprobación) solo se detecta por tiempo de espera del archivo de pruebas. Código restaurado idéntico tras cada mutación.

## 2. No ejecutado aquí (requiere tu PC)

Procedimiento reproducible, en una **copia** del proyecto, con Node del PC:

1. `npm run test:tools` y `npm run test:bridge` (esperado: 30/30 y 108 OK + 1 omitida; **no está verificado**).
2. `npm run check:project` y `npm run check:ffmpeg` (debe localizar el FFmpeg 9.1 existente).
3. `npm run backup` y `npm run backup:verify`; probar a alterar un archivo de la copia y comprobar que falla.
4. Doble clic en `Encender Viral Factory.bat`; comprobar `http://localhost:3000` y `http://127.0.0.1:8787/v1/health`; luego `Apagar Viral Factory.bat`.
5. `generar-voz.bat` con una entrada de prueba (puede usar créditos si hay clave de proveedor: no ejecutar sin decidirlo).
6. `Administrar Viral Factory Bridge.bat` → `init`, `add-project`, `issue-token`; `Iniciar Viral Factory Bridge.bat`; `curl http://127.0.0.1:8788/v1/health`.
7. En el Bridge: ejecutar un `proc.run` y cancelarlo (verifica `taskkill`), un `powershell`, y comprobar permisos ACL de `viral-factory-bridge\data\`.
8. Gateway `npm test` con FFmpeg 9.1: ver si las 2 pruebas de exportación pasan.

## 3. Diferencias nube frente a PC
Sistema de archivos y rutas (Linux frente a Windows: unidades, UNC, flujos NTFS, 8.3, mayúsculas), `taskkill` frente a señales, resolución de `npm`/`npx`/PowerShell, modo `0600` frente a ACL, FFmpeg 6.1.1 frente a 9.1, Node 22.23.5 frente a v26 portable, ejecución de `.bat`/`.ps1`.

## Fase 4b — pruebas (Linux, Node 22.23.5, PostgreSQL 16.15; **no Windows**)

| Suite | Resultado |
|---|---|
| `npm run test:db` (`VF_TEST_DATABASE_URL`) | **48 de 48 OK**, 3 ejecuciones seguidas (migrador 5, event log 5, cola 10, estado 9, Gateway+PostgreSQL 4, confirmación 3, endurecimiento 7, respaldo/importación 4, modo JSON 1) |
| `npm run test:db` sin `VF_TEST_DATABASE_URL` | 48 pruebas: 4 OK, 44 **omitidas** (no se dan por pasadas) |
| `npm test` (Gateway, sin base) | 17 OK, 2 fallos (los mismos 2 de E-2, idénticos al estado anterior; FFmpeg 6.1.1) |
| `npx tsc --noEmit` | sin errores |
| Mutación | quitar el vallado de `complete()` hace fallar la prueba del worker zombi; desactivar la barrera `confirm()` hace fallar 2 pruebas de C1 (ambos restaurados) |
| Servidor real | arranque con `DATABASE_URL`, `POST /v1/projects` (fila en BD en el instante del `200`), `GET /v1/events`, `SIGTERM` limpio; 0 cadenas de conexión o tokens en el log |
| CLI `db:*` | `migrate` (base nueva), `status`, `backup`, `verify-backup`, `rollback` sin `--yes` (rechazado), `rollback --yes` (con respaldo previo verificado), `rollback` sin `pg_dump` (cancelado sin tocar nada) |

Sin `VF_TEST_DATABASE_URL` las pruebas de base de datos se **omiten**. La matriz A1–A15/C1–C8 con la evidencia está en el informe final de la fase.

### Cierre de la revisión de 4b (Linux, Node 22.23.5, PostgreSQL 16.15; **no Windows**)

| Suite | Resultado |
|---|---|
| `npm run test:db` | **70 pruebas: 69 OK, 0 fallidas, 0 omitidas, 1 `todo`** (E8 = riesgo P-14, fallo esperado y documentado), 3 ejecuciones seguidas (~22 s cada una) |
| `npm run test:db` sin `VF_TEST_DATABASE_URL` | 70 pruebas: 5 OK, **65 omitidas** (no se dan por pasadas) |
| `npm test` (`src/gateway.test.ts`, sin base) | 17 OK, 2 fallos: los mismos 2 de siempre (FFmpeg 6.1.1, `aac … NaN/Inf`), idénticos al estado anterior a 4b |
| `npx tsc --noEmit` | sin errores (solo cubre `src/`; las pruebas no se comprueban con tipos) |
| Mutación (se rompe el código, la prueba debe fallar; luego se restaura) | sin comprobar checksum en `down()` → 4 pruebas fallan; sin tope de 500 / `nextAfter` mal / `ORDER BY DESC` / `parseInt` laxo / `id >= cursor` → fallan E1, E2, E3, E5 o E6 según el caso; `isDegraded()` original → falla H3; sin la guarda de `start()` → falla la prueba de la carrera del worker |
| Limpieza tras aserción fallida | `cleanup.test.ts` lanza un proceso que falla a propósito con app, worker y pool abiertos: 0 conexiones filtradas y termina solo; la variante sin registro de recursos sí filtra (el detector funciona) |

**Continuidad 1 (recuperación de VFS):** `npm run test:db` **74 pruebas: 71 OK, 0 fallan, 0 omitidas, 3 `todo`** (P-14 y las dos de P-15, esperadas); sin `VF_TEST_DATABASE_URL`: 7 OK, 65 omitidas, 2 `todo`. Herramientas: 34/34 (incluye 4 del validador de entorno). `tsc --noEmit` de la raíz: 0 errores. Gateway y Web Studio arrancados y ejercitados con Chromium (ver `ESTADO_REAL_VFS.md`). Nada de esto es validación en Windows.

**Continuidad 2 (Linux, Node 22.23.5, PostgreSQL 16.15; no Windows):** `npm run test:db` **88 pruebas: 84 OK, 0 fallan, 0 omitidas, 4 `todo`** (P-14, límite del QC, P-15 T1 y T2 — estas dos pasan en el diff aparte de P-15); sin `VF_TEST_DATABASE_URL`: 20 OK, 65 omitidas, 3 `todo`. Nuevas: `clip-qc.test.ts` (7 + 1 `todo`), `remote-gpu.test.ts` (6, servidor simulado). `src/gateway.test.ts` 17 OK y los 2 fallos conocidos de FFmpeg 6.1.1. Studio: 14/14 (incluye 4 de `hostMedia.test.ts`). Herramientas: 34/34. `tsc --noEmit` raíz y Gateway: 0 errores. Mutaciones (restauradas): sin el enganche del QC → falla la prueba integrada; sin la comprobación de origen del conector → falla su prueba. Exportación real del proyecto de ejemplo con Chromium: 16 s, 1080×1920, H.264+AAC (montaje de imágenes con voz, subtítulos y marca; **no es generación**). Diff de P-15 aplicado sobre este árbol: 97 pruebas, 94 OK, 0 fallan, 2 `todo`.

Ninguno de estos resultados es validación en Windows.


## Bridge N2 — pruebas (Linux, Node 22.23.5; **no Windows**)

| Suite | Resultado |
|---|---|
| `node --test "viral-factory-bridge/test/*.test.mjs"` | **158 pruebas: 157 OK, 0 fallos, 1 omitida** (la misma omitida de siempre), 3 ejecuciones seguidas. Antes de N2: 116 (115 OK, 1 omitida) |
| `test/code-integrity.test.mjs` (U1–U18 + 2 auxiliares) | 20 de 20 OK |
| `test/bridge-n2.test.mjs` (I1–I19 + 3 auxiliares) | 22 de 22 OK |
| Mutación (se desactiva cada defensa y deben fallar pruebas) | sin comprobación inmediata → fallan I13, I16; aprobación sin la huella → fallan I2–I9 e I18 (10 pruebas); sin guardia → falla I14; sin comprobación posterior → fallan I13b, I15; autoaprobación sin interruptor → falla I16. Todo restaurado (0 marcas `MUT`) |
| Rendimiento (I19) | 3 001 archivos / 0,7 MB: 26–61 ms por cálculo completo según la ejecución (varias ejecuciones; p. ej. 61/42/33 ms) en este Linux, con el disco en caché; todo el repositorio (149 archivos de código, 2,1 MB): 11–38 ms; **en Windows sin medir** |

La evidencia detallada (TAP) y el informe de N2 se entregan aparte.
