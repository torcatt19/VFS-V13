// Escalera de métodos por escena (GPU → imagen IA + 2.5D → stock → texto), adaptador de imagen IA de Cloudflare y paralaje.
// TODO lo externo es SIMULADO (servidores locales): esto prueba la integración, el orden de respaldo, el cupo y el cobro,
// NO la calidad de ningún proveedor real ni que la API real de Cloudflare responda así.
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
import { planLadder, normalizeSceneMedia } from './scene-media.js';
import { CloudflareImageError, CloudflareImageGenerator, DailyQuota } from './image-gen-cloudflare.js';
import { buildParallaxArgs, parallaxVariantFor } from './parallax.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_ladder_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const CF_ACCOUNT = 'acc12345abcd';
const CF_SECRET = 'SIMULATED_CF_TOKEN_not_real';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vf_lad_'));
function makeJpeg(dir: string): string {
  const f = path.join(dir, 'ia.jpg');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=512x512:d=1', '-frames:v', '1', f]);
  assert.equal(r.status, 0, String(r.stderr));
  return f;
}

/** Cloudflare SIMULADO: valida ruta y cabecera Authorization; `mode` cambia la respuesta. */
async function mockCloudflare(imagePath: string) {
  const seen = { calls: 0, auth: [] as string[], paths: [] as string[], bodies: [] as unknown[], mode: 'ok' as 'ok' | '429' | 'binary' | 'junk' };
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.calls++;
      seen.auth.push(String(req.headers.authorization || ''));
      seen.paths.push(String(req.url));
      try { seen.bodies.push(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { seen.bodies.push(null); }
      if (seen.mode === '429') { res.writeHead(429, { 'content-type': 'application/json' }); return res.end('{"success":false}'); }
      if (seen.mode === 'binary') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(fs.readFileSync(imagePath)); }
      if (seen.mode === 'junk') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ success: true, result: { image: Buffer.alloc(2000, 7).toString('base64') } })); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, result: { image: fs.readFileSync(imagePath).toString('base64') } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

/** GPU remota SIMULADA que siempre falla al crear el trabajo (para probar el respaldo). */
async function mockBrokenGpu() {
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(500); res.end('boom'); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

test('planLadder: orden de más a menos ambicioso, solo con lo disponible, y siempre acaba en texto', () => {
  assert.deepEqual(planLadder({ aiVideo: true, aiImage: true, stock: true }), ['ai_video', 'ai_image', 'stock', 'text']);
  assert.deepEqual(planLadder({ aiVideo: false, aiImage: true, stock: true }), ['ai_image', 'stock', 'text']);
  assert.deepEqual(planLadder({ aiVideo: false, aiImage: false, stock: false }), ['text']);
  assert.deepEqual(planLadder({ aiVideo: true, aiImage: true, stock: true }, 'ai_image'), ['ai_image', 'stock', 'text']);
  assert.deepEqual(planLadder({ aiVideo: true, aiImage: false, stock: true }, 'ai_image'), ['stock', 'text']);
});

test('sceneMedia acepta ai_image y auto, y limita las imágenes IA por vídeo', () => {
  const ok = normalizeSceneMedia([{ kind: 'ai_image', prompt: 'un faro' }, { kind: 'auto' }], 2);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.specs[0].kind, 'ai_image');
  assert.equal(ok.specs[1].kind, 'auto');
  const many = normalizeSceneMedia(Array.from({ length: 10 }, () => ({ kind: 'ai_image' })), 10);
  assert.ok(many.errors.some((e) => /imagen IA/.test(e)));
});

test('DailyQuota: cuenta por día UTC, devuelve al fallar y se reinicia al cambiar de día', () => {
  let now = new Date('2026-12-10T10:00:00Z');
  const q = new DailyQuota(2, () => now);
  assert.equal(q.take(), true);
  assert.equal(q.take(), true);
  assert.equal(q.take(), false);
  q.refund();
  assert.equal(q.remaining(), 1);
  now = new Date('2026-12-11T00:00:01Z');
  assert.equal(q.remaining(), 2);
});

test('Cloudflare (simulado): ruta, token en cabecera, formatos de respuesta, 429, imagen inválida y token fuera de los errores', { skip: SKIP }, async () => {
  const dir = tmpDir();
  const mock = await mockCloudflare(makeJpeg(dir));
  try {
    const gen = new CloudflareImageGenerator({ accountId: CF_ACCOUNT, apiToken: CF_SECRET, baseUrl: mock.url, dailyLimit: 3, model: 'flux-1-schnell' });
    const img = await gen.generate('un faro en la tormenta');
    assert.equal(img.ext, 'jpg');
    assert.equal(mock.seen.paths[0], `/client/v4/accounts/${CF_ACCOUNT}/ai/run/@cf/black-forest-labs/flux-1-schnell`);
    assert.equal(mock.seen.auth[0], `Bearer ${CF_SECRET}`);
    assert.deepEqual(mock.seen.bodies[0], { prompt: 'un faro en la tormenta', steps: 4 });
    mock.seen.mode = 'binary';
    assert.equal((await gen.generate('otra imagen distinta')).ext, 'jpg');
    assert.equal(gen.remaining(), 1);
    mock.seen.mode = '429';
    await assert.rejects(() => gen.generate('tercera imagen'), (e: unknown) => e instanceof CloudflareImageError && e.status === 429 && !String((e as Error).message).includes(CF_SECRET));
    assert.equal(gen.quota.remaining(), 1, 'la petición fallida devuelve su cupo');
    assert.equal(gen.remaining(), 0, 'tras un 429 no se insiste durante un rato');
    (gen as unknown as { blockedUntil: number }).blockedUntil = 0; // pasa el rato de espera
    mock.seen.mode = 'junk';
    await assert.rejects(() => gen.generate('cuarta imagen'), /no es una imagen/);
    mock.seen.mode = 'ok';
    await gen.generate('quinta imagen');
    await assert.rejects(() => gen.generate('sexta imagen'), /cupo diario/);
    assert.equal(CloudflareImageGenerator.fromConfig({ accountId: '', apiToken: 'x', baseUrl: '', dailyImages: 5 }), undefined);
  } finally {
    await mock.close();
  }
});

test('Paralaje: argumentos de FFmpeg (capas, máscara, fotogramas, mapa de profundidad opcional, variantes)', () => {
  const base = { inputPath: 'in.png', outputPath: 'out.mp4', width: 720, height: 1280, durationSec: 4 };
  const a = buildParallaxArgs(base).join(' ');
  assert.match(a, /alphamerge/);
  assert.match(a, /overlay/);
  assert.match(a, /-frames:v 120/);
  assert.match(a, /edgedetect/, 'sin mapa de profundidad usa pseudo-profundidad');
  const withDepth = buildParallaxArgs({ ...base, depthPath: 'depth.png' });
  assert.ok(withDepth.includes('depth.png'));
  assert.doesNotMatch(withDepth.join(' '), /edgedetect/);
  assert.notEqual(buildParallaxArgs({ ...base, variant: 'drift_left' }).join(' '), buildParallaxArgs({ ...base, variant: 'drift_right' }).join(' '));
  assert.equal(parallaxVariantFor(0), 'push');
  assert.equal(parallaxVariantFor(-1), 'drift_right');
});

test('Gateway: capacidades y escalera auto con GPU simulada rota + imagen IA simulada con cupo 2 + stock sin resultados', { skip: SKIP }, async () => {
  const dir = tmpDir();
  const cf = await mockCloudflare(makeJpeg(dir));
  const gpu = await mockBrokenGpu();
  const cfg = loadGatewayConfig({
    NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, REMOTE_GPU_URL: gpu.url, REMOTE_GPU_MODEL: 'wan-2.2',
    CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT, CLOUDFLARE_API_TOKEN: CF_SECRET, CLOUDFLARE_AI_BASE: cf.url, CLOUDFLARE_AI_DAILY_IMAGES: '2',
  });
  const { app, ctx } = await buildGatewayApp(cfg);
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 0, sourcesQueried: ['simulado'], items: [] });
  try {
    const caps = (await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: H })).json().capabilities;
    assert.equal(caps.aiVideo.available, true);
    assert.equal(caps.aiImage.available, true);
    assert.equal(caps.aiImage.remainingToday, 2);
    assert.deepEqual(caps.ladder, ['ai_video', 'ai_image', 'stock', 'text']);
    assert.ok(!JSON.stringify(caps).includes(CF_SECRET), 'el token nunca sale en las respuestas');

    const before = (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account.creditsUsed;
    const res = await app.inject({
      method: 'POST', url: '/v1/render/produce-local', headers: { ...H, 'idempotency-key': 'ladder-1' },
      payload: {
        script: 'Primera escena en modo automático. Segunda escena en modo automático. Tercera escena en modo automático. Cuarta escena pide vídeo IA directo.',
        aspectRatio: '9:16', music: 'none', sceneMedia: [{ kind: 'auto' }, { kind: 'auto' }, { kind: 'auto' }, { kind: 'ai' }],
      },
    });
    assert.equal(res.statusCode, 202, res.body);
    let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${res.json().job.id}`, headers: H })).json().job;
    for (let i = 0; i < 300 && job.status !== 'completed' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${res.json().job.id}`, headers: H })).json().job;
    }
    assert.equal(job.status, 'completed', job.error);
    const src = job.result.sceneSources as Array<{ used: string; requested: string; attempts?: Array<{ step: string; ok: boolean }>; fallbackReason?: string }>;
    assert.deepEqual(src.map((s) => s.used), ['ai_image', 'ai_image', 'text', 'text'], JSON.stringify(src));
    assert.deepEqual(src[0].attempts?.map((a) => `${a.step}:${a.ok}`), ['ai_video:false', 'stock:false', 'ai_image:true']);
    assert.deepEqual(src[2].attempts?.map((a) => a.step), ['ai_video', 'stock'], 'sin cupo no se intenta la imagen IA');
    assert.match(String(src[2].fallbackReason), /modo automático/);
    assert.equal(job.result.aiUsed, false, 'ninguna escena fue vídeo generativo');
    assert.equal(job.result.aiImageUsed, true);
    assert.equal(cf.seen.calls, 2, 'solo 2 llamadas simuladas a Cloudflare (cupo)');
    const after = (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account.creditsUsed;
    const per = cfg.engines.render.creditCostGenerate;
    assert.equal(after - before, per, `solo se cobra el trabajo principal (${per}); los intentos IA fallidos se devolvieron`);
    assert.equal((await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: H })).json().capabilities.aiImage.remainingToday, 0);
  } finally {
    await app.close(); await cf.close(); await gpu.close();
  }
});
