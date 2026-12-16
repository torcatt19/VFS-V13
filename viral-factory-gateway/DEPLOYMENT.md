# Guía de Despliegue — Viral Factory API Gateway

## 1. Preparación de variables de entorno

```bash
cd viral-factory-gateway
cp .env.example .env
```

Edita `.env` y completa como mínimo:
1. `ALLOWED_EXTENSION_IDS`: el ID real de tu extensión en `chrome://extensions` (ej. `abcdefghijklmnopqrstuvwxyzabcdef`).
2. `LICENSE_TOKENS`: crea tus tokens privados (`token:plan:creditos`, separados por coma).
3. `ADMIN_API_KEY` y `WEBHOOK_SECRET`: cadenas aleatorias largas (`openssl rand -hex 32`).
4. Las llaves de los motores que quieras activar (`GEMINI_API_KEYS`, `GROQ_API_KEYS`, `PEXELS_API_KEYS`, `ELEVENLABS_API_KEYS`, etc.). Puedes poner varias llaves separadas por coma para rotación automática.

---

## 2. Ejecución local para pruebas

```bash
npm install
npm run dev
```

Verifica que los 4 motores responden:

```bash
curl http://localhost:8787/v1/health
```

Prueba el Motor 1 (Ingesta + Esqueleto Viral):

```bash
curl -X POST http://localhost:8787/v1/ingest/video \
  -H "Authorization: Bearer vf_dev_replace_me" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","lang":"es"}'
```

---

## 3. Despliegue en producción con Docker (Recomendado)

El `Dockerfile` incluye **Node.js 22 + `ffmpeg` + `yt-dlp`** preinstalados para que el Motor 1 funcione en YouTube, TikTok, Instagram y Facebook sin dependencias extra.

### Opción A: VPS / Docker Compose
```bash
docker compose up -d --build
docker compose logs -f gateway
```
Coloca Caddy o Nginx con HTTPS delante apuntando a `http://127.0.0.1:8787` (ej. `https://api.tudominio.com`).

### Opción B: Railway / Render / Fly.io / Google Cloud Run
1. Sube la carpeta `viral-factory-gateway/` a tu repositorio.
2. Selecciona despliegue por **Dockerfile**.
3. Configura el puerto `8787` y pega tus variables de `.env` en el panel de *Secrets/Variables*.
4. Establece `PUBLIC_GATEWAY_URL=https://tu-url-publica` para habilitar los webhooks de Motor 4.

---

## 4. Control en caliente de motores (sin reiniciar)

Apagar o encender un motor:
```bash
curl -X PATCH https://api.tudominio.com/v1/admin/engines/media \
  -H "x-admin-key: TU_ADMIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"enabled": false, "persist": true}'
```

Limpiar cooldowns tras rotar llaves:
```bash
curl -X POST https://api.tudominio.com/v1/admin/keys/reset \
  -H "x-admin-key: TU_ADMIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"provider": "gemini"}'
```
