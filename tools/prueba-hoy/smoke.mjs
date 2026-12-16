#!/usr/bin/env node
// Prueba rápida del Gateway en TU PC (no instala ni cambia nada; solo llama al Gateway que ya esté encendido).
//   cmd:         set VF_TOKEN=<tu token>   &&   node tools\prueba-hoy\smoke.mjs
//   PowerShell:  $env:VF_TOKEN="<tu token>"; node tools\prueba-hoy\smoke.mjs
// Comprueba: salud, qué métodos hay disponibles (capacidades) y produce un vídeo de 3 escenas de TEXTO (0 USD, sin IA)
// que guarda como prueba_hoy.mp4. Imprime qué funcionó y qué no. NUNCA imprime el token.
import fs from 'node:fs';

const gw = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const token = process.env.VF_TOKEN;
if (!token) { console.error('Falta VF_TOKEN (variable de entorno con tu token del Gateway).'); process.exit(2); }
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
let failed = 0;
const ok = (m) => console.log(`  [OK]    ${m}`);
const bad = (m) => { failed++; console.log(`  [FALLO] ${m}`); };
const info = (m) => console.log(`  [INFO]  ${m}`);
const call = async (p, init) => { const r = await fetch(gw + p, { ...init, headers: { ...H, ...(init?.headers || {}) } }); return { status: r.status, json: await r.json().catch(() => ({})), res: r }; };

console.log(`Gateway: ${gw}\n1) Salud`);
try {
  const h = await call('/v1/health');
  h.status === 200 ? ok('el Gateway responde') : bad(`/v1/health devolvió HTTP ${h.status}`);
  const ff = h.json?.engines?.render?.capabilities?.compositionLocalFfmpeg ?? h.json?.engines?.render?.providers?.ffmpegLocal;
  ff === true ? ok('FFmpeg listo') : info('no pude confirmar FFmpeg desde /v1/health; lo decide el paso 3 (si el vídeo se produce, FFmpeg funciona)');
} catch (e) { bad(`no se pudo conectar (${e.message}). ¿Está encendido el Gateway?`); process.exit(1); }

console.log('2) Métodos disponibles (capacidades)');
const cap = await call('/v1/render/produce-local/capabilities');
if (cap.status === 200) {
  const c = cap.json.capabilities;
  info(`Vídeo IA (GPU/servidor): ${c.aiVideo.available ? 'SÍ → ' + c.aiVideo.engines.map((e) => e.name).join(', ') : 'no conectado'}`);
  info(`Imagen IA (Cloudflare): ${c.aiImage.available ? `SÍ (${c.aiImage.remainingToday} imágenes hoy)` : 'no configurada'}`);
  info(`Stock: ${c.stock.available ? 'disponible (las fuentes sin clave necesitan Internet)' : 'no'}`);
  info(`Escalera «Automático»: ${c.ladder.join(' → ')}`);
} else bad(`capacidades: HTTP ${cap.status} (${cap.status === 401 ? 'token no válido' : cap.status === 404 ? 'este Gateway es anterior a v6' : 'revisa la ventana del Gateway'})`);

console.log('3) Producir un vídeo de prueba (3 escenas de texto, sin IA)');
const body = {
  script: 'Esta es la primera escena de prueba. Aquí va la segunda escena con otra idea. Y esta es la tercera, para cerrar.',
  aspectRatio: '9:16', visualMood: 'cinematic', music: 'auto', ctaText: 'Prueba de hoy', idempotencyKey: `smoke-${Date.now()}`,
};
const start = await call('/v1/render/produce-local', { method: 'POST', body: JSON.stringify(body) });
if (start.status !== 202) { bad(`no arrancó (HTTP ${start.status}): ${String(start.json.error || '').slice(0, 160)}`); process.exit(1); }
let job = start.json.job; const t0 = Date.now();
while (!['completed', 'failed', 'cancelled'].includes(job.status) && Date.now() - t0 < 600000) {
  await new Promise((r) => setTimeout(r, 2000));
  job = (await call(`/v1/render/jobs/${job.id}`)).json.job;
}
if (job.status !== 'completed') { bad(`terminó en «${job.status}»: ${String(job.error || '').slice(0, 200)}`); (job.logs || []).slice(-6).forEach((l) => info(l)); process.exit(1); }
ok(`vídeo producido en ${Math.round((Date.now() - t0) / 1000)} s`);
const dl = await fetch(gw + job.outputUrl, { headers: { authorization: `Bearer ${token}` } });
const buf = Buffer.from(await dl.arrayBuffer());
fs.writeFileSync('prueba_hoy.mp4', buf);
buf.length > 50_000 && buf.subarray(4, 8).toString() === 'ftyp' ? ok(`guardado prueba_hoy.mp4 (${(buf.length / 1048576).toFixed(1)} MB). Ábrelo y mira si se ve y se oye bien.`) : bad('el archivo descargado no parece un MP4 válido');
(job.result?.sceneSources || []).forEach((s) => info(`Escena ${s.scene}: ${s.used}${s.fallbackReason ? ' (' + s.fallbackReason + ')' : ''}`));
console.log(failed ? `\nResultado: ${failed} fallo(s). Copia este texto (sin tu token) y envíamelo.` : '\nResultado: todo OK en esta prueba básica.');
process.exit(failed ? 1 : 0);
