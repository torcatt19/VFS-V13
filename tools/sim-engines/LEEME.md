# Motores de vídeo SIMULADOS (solo para probar el enrutado; NO es IA generativa)

`mockgpu.cjs` levanta dos servidores falsos en tu máquina: una GPU remota (`:9101`, hace de Wan 2.2) y un ComfyUI (`:9102`, hace de LTX 2.5).
Su «salida» la dibuja `scenegen.cjs` (Chromium + canvas + FFmpeg): ilustración animada procedural (ciudad, montañas, mar, red, gráfica, flujo).
Sirve para comprobar director de motores, reparto por escenas, descarga, QC y ensamblado. **No mide la calidad de ningún modelo real.**

Requisitos: Node, FFmpeg y `playwright` con Chromium. Variables para el Gateway (solo para esta prueba, en el entorno del proceso, no en tu `.env`):
`REMOTE_GPU_URL=http://127.0.0.1:9101 REMOTE_GPU_MODEL=wan-2.2 VF_VIDEO_ENGINES=comfyui COMFYUI_URL=http://127.0.0.1:9102 COMFYUI_WORKFLOW_FILE=<ruta>/workflow_ltx_api.json COMFYUI_WORKFLOW_MODEL=ltx-2.5`
`SIM_WAN_FAIL_NTH=3` hace fallar la 3.ª petición de «Wan» para comprobar el respaldo hacia «LTX».
Para usar un motor real basta sustituir las URL por las de tu servidor (mismo protocolo).

## v6 — Cloudflare simulado (`cfmock.cjs`)
Puerto 9103. Responde a `POST /client/v4/accounts/<id>/ai/run/@cf/black-forest-labs/flux-1-schnell` con cabecera `Authorization: Bearer SIMULATED_CF_TOKEN_not_real` y devuelve `{success:true,result:{image:<base64 JPEG>}}`. **No genera imágenes con IA**: dibuja una ilustración procedural (`scenegen.cjs`) según las palabras del prompt. Arranque (desde esta carpeta): `NODE_PATH=$(npm root -g) node cfmock.cjs`. Para el Gateway: `CLOUDFLARE_ACCOUNT_ID=simacc12345 CLOUDFLARE_API_TOKEN=SIMULATED_CF_TOKEN_not_real CLOUDFLARE_AI_BASE=http://127.0.0.1:9103`.
