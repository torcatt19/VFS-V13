# Viral Studio Factory

Estudio modular para creacion, automatizacion y renderizado de videos (9:16 y 16:9) con frontend React/TypeScript, Gateway local en Node.js (:8787) con FFmpeg, extension y userscript.

## Estructura
- src/: Modo guiado (EasyCreatePanel), Modo Creador (CreateVideoPanel), editor de escenas y linea de tiempo.
- iral-factory-gateway/: Gateway local en puerto 8787 (2.1.0) con fmpeg_local, rotacion de proveedores y control de gasto.
- iral-factory-extension/ y iral-factory-userscript/: Integracion desde el navegador.

## Arranque
1. Gateway (:8787): copia iral-factory-gateway/.env.example a .env, configura tus claves y ejecuta 
pm run build y 
ode dist/server.js.
2. Frontend: ejecuta 
pm run dev (o 
pm run build para produccion).
