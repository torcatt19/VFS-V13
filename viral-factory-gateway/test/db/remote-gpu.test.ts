// Conector "GPU remota" (src/engines/render/remote-gpu-adapter.ts) probado contra un servidor SIMULADO en 127.0.0.1.
// NO se genera video con un modelo: el servidor simulado sirve un clip fabricado con FFmpeg (movimiento sintetico).
// Esto prueba el CONECTOR y la integracion (trabajos, QC, descarga, seguridad), no la calidad de ninguna IA.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { LOCAL_UPLOAD_DIR } from '../../src/engines/render/ffmpeg-local.js';
import { RemoteGpuVideoAdapter, validateRemoteGpuUrl } from '../../src/engines/render/remote-gpu-adapter.js';
import { track } from './helpers.js';

const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';
let hasFfmpeg = true;
try {
  execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
const SKIP = hasFfmpeg ? false : 'FFmpeg no disponible';

const TOKEN = 'vf_test_token_rgpu0000001';
const REMOTE_SECRET = 'token_remoto_de_prueba_no_real';

async function mockServer(opts: { videoPath?: string; foreignVideoUrl?: boolean; failJob?: boolean; polls?: number } = {}) {
  const seen: { method: string; url: string; auth?: string; body?: Record<string, unknown> }[] = [];
  let polls = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const entry = { method: req.method || '', url: req.url || '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined };
      seen.push(entry);
      const json = (code: number, o: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      if (req.method === 'POST' && req.url === '/v1/videos') return json(200, { id: 'sim-1', status: 'queued' });
      if (req.method === 'GET' && req.url === '/v1/videos/sim-1') {
        polls++;
        if (opts.failJob) return json(200, { status: 'failed', error: 'sin memoria de GPU (simulado)' });
        if (polls <= (opts.polls ?? 1)) return json(200, { status: 'processing', progress: 40 });
        return json(200, { status: 'completed', videoUrl: opts.foreignVideoUrl ? 'http://127.0.0.2:9/x.mp4' : '/files/sim-1.mp4' });
      }
      if (req.method === 'GET' && req.url === '/files/sim-1.mp4' && opts.videoPath) {
        res.writeHead(200, { 'content-type': 'video/mp4' });
        return fs.createReadStream(opts.videoPath).pipe(res);
      }
      if (req.method === 'DELETE' && req.url === '/v1/videos/sim-1') return json(200, { ok: true });
      json(404, { error: 'no' });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

const movingClip = () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf-rgpu-')), 'movimiento.mp4');
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=270x480:r=24', '-t', '4', '-pix_fmt', 'yuv420p', f], { stdio: 'ignore' });
  return f;
};

test('GPU remota: validacion de URL (https; http solo localhost/red privada; sin credenciales en la URL)', () => {
  assert.doesNotThrow(() => validateRemoteGpuUrl('https://gpu.ejemplo.com'));
  assert.doesNotThrow(() => validateRemoteGpuUrl('http://127.0.0.1:8000'));
  assert.doesNotThrow(() => validateRemoteGpuUrl('http://192.168.1.50:8000'));
  assert.throws(() => validateRemoteGpuUrl('http://gpu.ejemplo.com'), /https/);
  assert.throws(() => validateRemoteGpuUrl('https://user:clave@gpu.ejemplo.com'), /usuario/);
  assert.throws(() => validateRemoteGpuUrl('no es url'), /valida/);
});

test('GPU remota: sin REMOTE_GPU_URL el conector NO se registra (comportamiento anterior intacto)', async () => {
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', PORT: '8787', LICENSE_TOKENS: `${TOKEN}:pro:1000`, ADMIN_API_KEY: 'a_no_real', WEBHOOK_SECRET: 'h_no_real' });
  const g = track(await buildGatewayApp(cfg, { stateFilePath: null }));
  const adapters = (g.ctx.renderEngine as unknown as { videoAdapters: Map<string, unknown> }).videoAdapters;
  assert.equal(adapters.has('remote_gpu'), false);
});

test('GPU remota: ciclo completo contra servidor simulado (envio, estado, descarga, QC) y el token solo viaja como cabecera', { skip: SKIP }, async () => {
  const mock = await mockServer({ videoPath: movingClip() });
  try {
    const cfg = loadGatewayConfig({
      NODE_ENV: 'test', PORT: '8787', ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      LICENSE_TOKENS: `${TOKEN}:pro:1000`, ADMIN_API_KEY: 'a_no_real', WEBHOOK_SECRET: 'h_no_real', RATE_LIMIT_MAX_PER_MIN: '100000',
      FFMPEG_BIN: FFMPEG, REMOTE_GPU_URL: mock.url, REMOTE_GPU_TOKEN: REMOTE_SECRET,
    });
    const g = track(await buildGatewayApp(cfg, { stateFilePath: null }));
    const auth = { authorization: `Bearer ${TOKEN}` };
    const post = await g.app.inject({
      method: 'POST', url: '/v1/render/video', headers: { ...auth, 'idempotency-key': 'clave-rgpu-0001' },
      payload: { provider: 'remote_gpu', prompt: 'un gato caminando bajo la lluvia', styleAnchor: 'cine 35mm', duration: 4 },
    });
    assert.equal(post.statusCode, 202, post.body);
    const job = post.json().job;
    assert.equal(job.provider, 'remote_gpu');
    assert.equal(job.model, 'remote_gpu/default');
    assert.equal(post.json().estimatedCostUsd, 0);

    let cur = job;
    for (let i = 0; i < 6 && cur.status !== 'completed'; i++) {
      const r = await g.app.inject({ method: 'GET', url: `/v1/render/jobs/${job.id}`, headers: auth });
      cur = r.json().job;
    }
    assert.equal(cur.status, 'completed', JSON.stringify(cur).slice(0, 400));
    assert.match(cur.outputUrl, /^\/v1\/media\/uploads\/rgpu_sim-1\.mp4$/);
    assert.ok(fs.existsSync(path.join(LOCAL_UPLOAD_DIR, 'rgpu_sim-1.mp4')));

    // el QC se adjunta al trabajo (clip con cambio visual real -> sin alertas)
    let qc: { ok: boolean; flags: string[] } | undefined;
    for (let i = 0; i < 100 && !qc; i++) {
      await new Promise((r) => setTimeout(r, 100));
      qc = (g.ctx.jobStore.get(job.id)!.result as { qc?: { ok: boolean; flags: string[] } }).qc;
    }
    assert.ok(qc, 'result.qc presente');
    assert.equal(qc.ok, true, qc.flags.join(','));

    // el servidor remoto recibio el prompt y el token en cabecera; el token NO aparece en el trabajo ni en la respuesta
    const submit = mock.seen.find((s) => s.method === 'POST')!;
    assert.equal(submit.auth, `Bearer ${REMOTE_SECRET}`);
    assert.equal(submit.body?.prompt, 'un gato caminando bajo la lluvia');
    assert.ok(!JSON.stringify(cur).includes(REMOTE_SECRET) && !post.body.includes(REMOTE_SECRET));
  } finally {
    fs.rmSync(path.join(LOCAL_UPLOAD_DIR, 'rgpu_sim-1.mp4'), { force: true });
    await mock.close();
  }
});

test('GPU remota: si el servidor falla, el trabajo falla y se reembolsa', { skip: SKIP }, async () => {
  const mock = await mockServer({ failJob: true });
  try {
    const cfg = loadGatewayConfig({
      NODE_ENV: 'test', PORT: '8787', ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      LICENSE_TOKENS: `${TOKEN}:pro:1000`, ADMIN_API_KEY: 'a_no_real', WEBHOOK_SECRET: 'h_no_real', RATE_LIMIT_MAX_PER_MIN: '100000',
      FFMPEG_BIN: FFMPEG, REMOTE_GPU_URL: mock.url,
    });
    const g = track(await buildGatewayApp(cfg, { stateFilePath: null }));
    const auth = { authorization: `Bearer ${TOKEN}` };
    const lic = g.ctx.auth.authenticateBearer(auth.authorization)!;
    const before = g.ctx.auth.snapshot(lic).creditsRemaining;
    const post = await g.app.inject({ method: 'POST', url: '/v1/render/video', headers: auth, payload: { provider: 'remote_gpu', prompt: 'x', duration: 4 } });
    assert.equal(post.statusCode, 202, post.body);
    const r = await g.app.inject({ method: 'GET', url: `/v1/render/jobs/${post.json().job.id}`, headers: auth });
    assert.equal(r.json().job.status, 'failed');
    assert.equal(g.ctx.auth.snapshot(lic).creditsRemaining, before, 'creditos reembolsados');
  } finally {
    await mock.close();
  }
});

test('GPU remota: una videoUrl de OTRO origen se rechaza (no se descarga de hosts arbitrarios)', async () => {
  const mock = await mockServer({ foreignVideoUrl: true, polls: 0 });
  try {
    const a = new RemoteGpuVideoAdapter(mock.url);
    const sub = await a.submit({ prompt: 'x', durationSec: 4 });
    await assert.rejects(a.poll({ statusUrl: sub.statusUrl, externalJobId: sub.externalJobId }), /otro origen/);
    // y un statusUrl guardado que apunte a otro host tambien se rechaza
    await assert.rejects(a.poll({ statusUrl: 'http://127.0.0.2:9/v1/videos/x' }), /otro origen/);
  } finally {
    await mock.close();
  }
});

test('GPU remota: cancel envia DELETE al mismo origen y rechaza otros', async () => {
  const mock = await mockServer();
  try {
    const a = new RemoteGpuVideoAdapter(mock.url);
    const sub = await a.submit({ prompt: 'x', durationSec: 4 });
    assert.equal(await a.cancel(sub.cancelUrl!), true);
    assert.ok(mock.seen.some((s) => s.method === 'DELETE'));
    assert.equal(await a.cancel('http://127.0.0.2:9/v1/videos/x'), false);
  } finally {
    await mock.close();
  }
});
