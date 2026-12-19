// Prueba REAL de un motor de vídeo a través del Gateway encendido. Gasta cupo de GPU: sin --si solo explica lo que haría.
// Uso: node scripts/probar-motor.mjs hf_space/wan2.2-lightning-i2v [--si] [--segundos 3] [--prompt "..."] [--formato 9:16]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const model = args.find((a) => a.startsWith('hf_space/'));
if (!model) { console.error('Indica un motor, por ejemplo: hf_space/wan2.2-lightning-i2v'); process.exit(1); }
const seconds = Math.max(1, Math.min(10, Number(opt('segundos', 3)) || 3));
const prompt = opt('prompt', 'A woman in a red coat walks along a rainy city street at night, natural steps, the camera slowly pulls back, cinematic, realistic');
const base = `http://127.0.0.1:${process.env.PORT || 8787}`;
// La llave se lee con el mismo código que usa el Gateway (hay que haberlo compilado).
const { loadGatewayConfig } = await import('../dist/core/config.js');
const token = loadGatewayConfig().licenses[0]?.token || '';
console.log(`Motor: ${model}\nDuración: ${seconds} s\nDescripción: ${prompt}`);
if (!args.includes('--si')) { console.log('\nNO se ha generado nada. Añade --si para hacerlo: gastará cupo de GPU de Hugging Face.'); process.exit(0); }

const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
const t0 = Date.now();
const res = await fetch(`${base}/v1/render/video`, { method: 'POST', headers, body: JSON.stringify({ provider: 'hf_space', model, prompt, aspectRatio: opt('formato', '9:16'), durationSec: seconds, duration: seconds, idempotencyKey: `prueba-${t0}` }) }).catch(() => null);
if (!res) { console.error('El Gateway no responde: abre «Encender Viral Factory.bat».'); process.exit(1); }
const first = await res.json();
if (!first.job) { console.error('El Gateway lo rechazó:', first.error || res.status); process.exit(1); }
let job = first.job;
while (!['completed', 'failed', 'cancelled'].includes(job.status) && Date.now() - t0 < 600_000) {
  await new Promise((r) => setTimeout(r, 2000));
  job = (await (await fetch(`${base}/v1/render/jobs/${job.id}`, { headers })).json()).job;
}
const took = Math.round((Date.now() - t0) / 1000);
if (job.status !== 'completed') { console.error(`\nNO FUNCIONÓ (${took} s): ${job.error || job.status}`); process.exit(2); }
const out = path.join(ROOT, 'data', 'promo', `prueba-${model.split('/')[1]}-${t0}.mp4`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.from(await (await fetch(base + job.outputUrl, { headers })).arrayBuffer()));
console.log(`\nMP4 real en ${took} s, hecho por ${job.model}:\n${out}\nMíralo antes de darlo por bueno.`);
