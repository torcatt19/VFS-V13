# PROJECT_CONTEXT — Viral Factory Studio

Proyecto independiente. No mezclar con otros proyectos (otro `.env`, otras claves, otra documentación).

- **Repositorio:** `https://github.com/torcatt19/Viral-Factory-Studio` · rama `master` (commit `34ebb0b`) · trabajo en `fase2-estabilizacion`.
- **Ruta en el PC:** `C:\Users\LIDER2\Desktop\Nueva carpeta (3)\Viral Studio Factory`.
- **Componentes:** Web Studio (React/Vite/Tailwind, :3000) · API Gateway (Fastify, :8787, contrato 2.1.0; motores M1 ingesta, M2 multi-LLM, M3 medios, M4 render con FFmpeg) · extensión Chrome MV3 · userscript Tampermonkey · (nuevo) Local Agent Bridge (:8788).
- **Node:** portable en `...\Nueva carpeta\node-v26.14.0-win-x64` y `C:\Program Files\nodejs`. **FFmpeg 9.1** ya instalado en `...\ffmpeg-9.1-essentials_build\bin`: no se reinstala ni se copia.
- **A preservar:** puerto 8787, arquitectura web, MV3, Tampermonkey, integración FFmpeg, configuraciones `vf9_config` y `vfs_byok_config_v1`, `localStorage vf_studio_project_v2`, proveedores de IA, flujo de producción, exportaciones hasta 300 s.
- **Reglas:** no tocar `.env` ni credenciales; no borrar originales; no push sin autorización; no consumir créditos de API sin aprobación; no marcar pruebas como pasadas sin ejecutarlas.
- **Documentos:** `MASTER_PROGRESS.md`, `ARCHITECTURE.md`, `CHANGELOG.md`, `TECHNICAL_DEBT.md`, `TEST_REPORT.md`, `viral-factory-bridge/README.md`.
- **Estado:** Fase 2 y Fase 3 implementadas y probadas en Linux; pendientes de validación en Windows.
