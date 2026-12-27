// Etapas 2–5 del director: guion desde una idea, estado del equipo, voz/estilo/«otra toma». Lo externo es SIMULADO:
// prueba la integración y las decisiones, NO que la API real de Cloudflare responda así ni la calidad de ningún modelo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { buildBrief, VOICE_IDS } from './director.js';
import { normalizeSceneMedia } from './scene-media.js';
import { buildScriptPrompt, cleanScript, templateScript, validateIdea } from './script-writer.js';
import { CloudflareTextError, CloudflareTextGenerator } from './text-gen-cloudflare.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_extras_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const CF_SECRET = 'SIMULATED_CF_TOKEN_not_real';
const TEXT = 'La constancia vence al talento cada semana. Publica una idea clara, no diez confusas. Hoy es el día: publica tu primer vídeo.';
const ALL = { aiVideo: false, aiImage: false, stock: true };

test('guion: valida la idea, arma el pedido y limpia la respuesta del modelo', () => {
  assert.equal(validateIdea('hola').ok, false);
  assert.equal(validateIdea('x'.repeat(301)).ok, false);
  const v = validateIdea('  por qué fallan   los emprendedores ');
  assert.ok(v.ok && v.idea === 'por qué fallan los emprendedores');
  const p = buildScriptPrompt('por qué fallan los emprendedores', 'educar');
  assert.match(p.system, /español/);
  assert.match(p.system, /No inventes cifras/);
  assert.match(p.user, /por qué fallan/);
  const raw = 'Claro, aquí tienes el guion:\n**Guion:** "Muchos emprendedores fallan por una razón simple 🚀. No miden lo que importa [escena 1]. Gastan en anuncios antes de validar. Empieza pequeño y aprende rápido." #emprendimiento';
  const c = cleanScript(raw)!;
  assert.ok(c, 'se obtuvo un guion');
  assert.ok(!/[\[\]*#"🚀]/.test(c), c);
  assert.ok(!/Claro|aquí tienes/i.test(c));
  assert.equal(cleanScript('Una sola frase.'), null);
  assert.equal(cleanScript('x'), null);
  assert.ok(cleanScript('Frase número uno es larga. '.repeat(120), 300)!.length <= 300);
});

test('guion: la plantilla de respaldo existe para las 4 finalidades y no deja corchetes', () => {
  for (const p of ['viral', 'venta', 'educar', 'historia'] as const) {
    const t = templateScript('cómo ahorrar en el súper.', p);
    assert.match(t, /^Cómo ahorrar en el súper\./);
    assert.ok(!/\[|\]/.test(t));
    assert.ok(t.split('.').length >= 4);
  }
});

async function mockCloudflareText(mode: 'ok' | '429' | 'junk' = 'ok') {
  const seen = { calls: 0, auth: [] as string[], paths: [] as string[], bodies: [] as Array<{ messages?: Array<{ role: string; content: string }>; max_tokens?: number }>, mode };
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.calls++; seen.auth.push(String(req.headers.authorization || '')); seen.paths.push(String(req.url));
      try { seen.bodies.push(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { seen.bodies.push({}); }
      if (seen.mode === '429') { res.writeHead(429); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (seen.mode === 'junk') return res.end(JSON.stringify({ success: true, result: { response: 'Sí.' } }));
      res.end(JSON.stringify({ success: true, result: { response: 'Hoy empiezo con una idea sencilla. Cada paso pequeño suma. No hace falta ser perfecto para avanzar. La constancia gana siempre. Sigue adelante y verás el cambio.' } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

test('Cloudflare texto (simulado): ruta, token en cabecera, cupo con devolución y token fuera de los errores', async () => {
  const cf = await mockCloudflareText();
  try {
    const gen = new CloudflareTextGenerator({ accountId: 'acc12345abcd', apiToken: CF_SECRET, baseUrl: cf.url, dailyLimit: 2 });
    const out = await gen.generate('sistema', 'usuario');
    assert.match(out, /constancia/);
    assert.equal(cf.seen.auth[0], `Bearer ${CF_SECRET}`);
    assert.match(cf.seen.paths[0], /\/client\/v4\/accounts\/acc12345abcd\/ai\/run\/@cf\/meta\/llama/);
    assert.equal(cf.seen.bodies[0].messages?.[1].content, 'usuario');
    cf.seen.mode = '429';
    await assert.rejects(() => gen.generate('s', 'u'), (e: Error) => e instanceof CloudflareTextError && /429/.test(e.message) && !e.message.includes(CF_SECRET));
    assert.equal(gen.remaining(), 1, 'el intento fallido devuelve su cupo');
    cf.seen.mode = 'junk';
    await assert.rejects(() => gen.generate('s', 'u'), /sin texto/);
    assert.equal(CloudflareTextGenerator.fromConfig({ accountId: '', apiToken: '', baseUrl: '', dailyTexts: 5 }), undefined);
  } finally { await cf.close(); }
});

test('director: voz, estilo de subtítulos y «otra toma» (solo si no cambió el número de escenas)', () => {
  const base = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  assert.equal(base.body.voiceId, undefined);
  assert.equal(base.sceneTexts.length, 3);
  const m = buildBrief({ text: TEXT, purpose: 'viral', voice: 'masculina', subtitleStyle: 'cinema', variants: [0, 2, 0] }, ALL, 1);
  assert.equal(m.body.voiceId, VOICE_IDS.masculina);
  assert.equal(m.body.subtitleStyle, 'cinema');
  assert.equal(m.body.sceneMedia[1]?.variant, 2);
  assert.equal(m.body.sceneMedia[0]?.variant, undefined);
  assert.match(m.agents[2].text, /voz masculina/);
  assert.equal(buildBrief({ text: TEXT, purpose: 'viral', voice: 'femenina' }, ALL, 1).body.voiceId, VOICE_IDS.femenina);
  const mismatch = buildBrief({ text: TEXT, purpose: 'viral', variants: [1, 1] }, ALL, 1);
  assert.deepEqual(mismatch.body.sceneMedia.map((x) => x?.variant), base.body.sceneMedia.map((x) => x?.variant), 'número de escenas distinto → se ignoran');
  const last = buildBrief({ text: TEXT, purpose: 'viral', voice: 'masculina' }, ALL, 3);
  assert.equal(last.body.voiceId, undefined, 'en la versión mínima no hay voz');
  assert.deepEqual(normalizeSceneMedia([{ kind: 'stock', variant: 3 }, { kind: 'auto', variant: 99 }, { kind: 'stock', variant: -1 }], 3).specs.map((s) => s.variant), [3, 5, undefined]);
});

test('Gateway: /v1/director/script, /health y «otra toma» de stock (todo simulado)', { skip: SKIP }, async () => {
  const cf = await mockCloudflareText();
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, CLOUDFLARE_ACCOUNT_ID: 'acc12345abcd', CLOUDFLARE_API_TOKEN: CF_SECRET, CLOUDFLARE_AI_BASE: cf.url });
  const { app, ctx } = await buildGatewayApp(cfg);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_ex_'));
  const mp4 = path.join(dir, 'c.mp4');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=24:d=2', '-pix_fmt', 'yuv420p', mp4]).status, 0);
  const downloads: string[] = [];
  const item = (id: string, h: number) => ({ id, source: 'sim', type: 'video', title: id, width: 1080, height: h, duration: 5, previewUrl: '', downloadUrl: `https://sim.example/${id}.mp4`, proxyUrl: '', author: 'a', license: 'l' });
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 3, sourcesQueried: ['sim'], items: [item('mejor', 1920), item('segundo', 1700), item('tercero', 1500)] });
  (ctx.mediaEngine as unknown as { fetchProxiedAsset: unknown }).fetchProxiedAsset = async (u: string) => { downloads.push(u); return { buffer: fs.readFileSync(mp4), contentType: 'video/mp4' }; };
  const wait = async (id: string) => {
    let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
    for (let i = 0; i < 300 && job.status !== 'completed' && job.status !== 'failed'; i++) { await new Promise((r) => setTimeout(r, 1000)); job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job; }
    return job;
  };
  try {
    // script con IA simulada
    assert.equal((await app.inject({ method: 'POST', url: '/v1/director/script', headers: H, payload: { idea: 'hola', purpose: 'viral' } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/director/script', headers: H, payload: { idea: 'una idea suficientemente larga', purpose: 'nada' } })).statusCode, 400);
    const ia = (await app.inject({ method: 'POST', url: '/v1/director/script', headers: H, payload: { idea: 'por qué la constancia gana al talento', purpose: 'viral' } })).json();
    assert.equal(ia.source, 'ia');
    assert.match(ia.text, /constancia/);
    assert.ok(!JSON.stringify(ia).includes(CF_SECRET));
    cf.seen.mode = '429';
    const fb = (await app.inject({ method: 'POST', url: '/v1/director/script', headers: H, payload: { idea: 'por qué la constancia gana al talento', purpose: 'venta' } })).json();
    assert.equal(fb.source, 'plantilla');
    assert.match(fb.note, /plantilla/i);
    assert.match(fb.note, /429/);

    // estado del equipo
    const h = (await app.inject({ method: 'GET', url: '/v1/director/health', headers: H })).json();
    const by = Object.fromEntries(h.items.map((i: { id: string; status: string }) => [i.id, i.status]));
    assert.equal(by.montaje, 'ok');
    assert.equal(by.imagen_ia, 'ok');
    assert.equal(by.guion_ia, 'ok');
    assert.equal(by.video_ia, 'off');
    assert.ok(h.items.find((i: { id: string; howTo?: string }) => i.id === 'video_ia').howTo);
    assert.ok(!JSON.stringify(h).includes(CF_SECRET));
    assert.match(h.summary, /Hoy tu equipo puede usar/);
    assert.equal((await app.inject({ method: 'GET', url: '/v1/director/health' })).statusCode, 401);

    // «otra toma»: con variant 0 se descarga la mejor; con variant 1 se salta a la segunda
    const stockScript = 'Una escena sola sobre la ciudad de noche con luces de neón.';
    const run = async (variants?: number[]) => {
      downloads.length = 0;
      const r = (await app.inject({ method: 'POST', url: '/v1/director/produce', headers: H, payload: { text: stockScript, purpose: 'viral', platform: 'vertical', variants } })).json();
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal((await wait(r.jobId)).status, 'completed');
      return downloads.slice();
    };
    // ruta "auto" cae a stock (sin IA); el director pide `auto` con la búsqueda del tema
    const d0 = await run();
    const d1 = await run([1]);
    assert.ok(d0.length >= 1 && d1.length >= 1, `descargas ${d0} / ${d1}`);
    assert.match(d0[0], /mejor/);
    assert.match(d1[0], /segundo/, 'la otra toma no repite la misma opción');
  } finally { await app.close(); await cf.close(); }
});
