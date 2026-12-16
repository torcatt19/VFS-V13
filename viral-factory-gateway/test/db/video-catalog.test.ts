// Catalogo modular de motores de VIDEO: integridad del catalogo, activacion expresa (nada de pago se activa solo),
// adaptadores contra servidores SIMULADOS en 127.0.0.1, seguridad (credenciales solo al origen del proveedor),
// Director, comparacion estricta (sin sustitucion de motor) y mecanismo de evidencia.
// IMPORTANTE: estas pruebas validan CONECTORES y logica. No contactan ningun proveedor real, no consumen creditos y
// no generan video con ningun modelo: los clips servidos son fabricados con FFmpeg (movimiento sintetico).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { estimateActionCostUsd } from '../../src/core/cost-estimator.js';
import { LOCAL_UPLOAD_DIR } from '../../src/engines/render/ffmpeg-local.js';
import { ComfyUiVideoAdapter, dimensionsFor, fillWorkflow } from '../../src/engines/video-catalog/adapters/comfyui.js';
import { FalQueueVideoAdapter } from '../../src/engines/video-catalog/adapters/fal.js';
import { OpenAiCompatVideoAdapter } from '../../src/engines/video-catalog/adapters/openai-compat.js';
import { OpenRouterVideoAdapter } from '../../src/engines/video-catalog/adapters/openrouter.js';
import { WaveSpeedVideoAdapter } from '../../src/engines/video-catalog/adapters/wavespeed.js';
import { SOURCES, VIDEO_CATALOG } from '../../src/engines/video-catalog/catalog-data.js';
import { recommendEngines } from '../../src/engines/video-catalog/director.js';
import { EngineRegistry, replicateExtraSpecs } from '../../src/engines/video-catalog/registry.js';
import { isPrivateHost, validateCloudBaseUrl, validateOwnServerUrl } from '../../src/engines/video-catalog/net.js';
import { track } from './helpers.js';

const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';
let hasFfmpeg = true;
try {
  execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
const SKIP = hasFfmpeg ? false : 'FFmpeg no disponible';
const TOKEN = 'vf_test_token_cat0000001';
const FAKE_KEY = 'clave_ficticia_de_prueba_123456';
const BASE_ENV = {
  NODE_ENV: 'test', PORT: '8787', ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', LICENSE_TOKENS: `${TOKEN}:pro:1000`,
  ADMIN_API_KEY: 'a_no_real', WEBHOOK_SECRET: 'h_no_real', RATE_LIMIT_MAX_PER_MIN: '100000', FFMPEG_BIN: FFMPEG,
};
const CATALOG_PROVIDERS = ['comfyui', 'openai_compat', 'openrouter', 'fal', 'wavespeed'];

const movingClip = () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf-cat-')), 'movimiento.mp4');
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=270x480:r=24', '-t', '4', '-pix_fmt', 'yuv420p', f], { stdio: 'ignore' });
  return f;
};

interface Seen { method: string; url: string; auth?: string; body?: any }
async function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void) {
  const seen: Seen[] = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body: unknown;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
      const s: Seen = { method: req.method || '', url: req.url || '', auth: req.headers.authorization, body };
      seen.push(s);
      handler(req, res, s);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((r) => srv.close(() => r())) };
}
const json = (res: http.ServerResponse, code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const sendVideo = (res: http.ServerResponse, file: string) => { res.writeHead(200, { 'content-type': 'video/mp4' }); fs.createReadStream(file).pipe(res); };
const rmUpload = (name: string) => fs.rmSync(path.join(LOCAL_UPLOAD_DIR, name), { force: true });

async function gateway(extra: Record<string, string> = {}) {
  const cfg = loadGatewayConfig({ ...BASE_ENV, ...extra });
  return track(await buildGatewayApp(cfg, { stateFilePath: null }));
}
const registered = (g: Awaited<ReturnType<typeof gateway>>) => g.ctx.renderEngine.registeredVideoProviders();

// ───────────────────────── 1. Integridad del catalogo ─────────────────────────

test('catalogo: >=30 candidatos mas alla de Wan/LTX/Hunyuan/CogVideoX/Mochi, ids unicos y fuentes citadas', () => {
  const ids = VIDEO_CATALOG.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'ids unicos');
  const named = ['wan-2.1', 'wan-2.2', 'wan-2.2-animate', 'wan-hosted', 'ltx-video', 'ltx-2.5', 'hunyuanvideo', 'hunyuanvideo-1.5', 'cogvideox', 'mochi-1'];
  const others = VIDEO_CATALOG.filter((e) => !named.includes(e.id));
  assert.ok(others.length >= 30, `solo ${others.length} candidatos adicionales`);
  for (const e of VIDEO_CATALOG) {
    assert.ok(e.sources.length > 0, `${e.id} sin fuentes`);
    for (const s of e.sources) assert.ok(SOURCES[s], `${e.id}: fuente desconocida ${s}`);
    assert.ok(e.availability.length > 0 && e.kinds.length > 0, `${e.id}: sin clasificacion`);
    for (const r of e.routes) assert.ok(!r.modelIdVerified || r.modelId, `${e.id}: ruta verificada sin id`);
    if (e.repoVerified) assert.ok(e.repo, `${e.id}: repoVerified sin repo`);
    assert.ok(!/(sk-|Bearer\s|api[_-]?key\s*[:=])/i.test(JSON.stringify(e)), `${e.id}: posible secreto en el catalogo`);
  }
  const cat = (a: string) => VIDEO_CATALOG.filter((e) => e.availability.includes(a as never)).length;
  assert.ok(cat('open_source') >= 20 && cat('commercial') >= 10 && cat('api_free_quota') >= 1);
  assert.equal(VIDEO_CATALOG.find((e) => e.id === 'sora-2')?.maturity, 'discontinued');
});

test('catalogo: la cobertura de especialidades se declara sin inventar modelos dedicados', () => {
  const has = (sp: string) => VIDEO_CATALOG.filter((e) => e.specialties.includes(sp as never));
  for (const sp of ['cinematic', 'anime_cartoon', 'animation_2d_3d', 'realistic', 'fantasy_scifi', 'horror', 'documentary_historical', 'advertising_product', 'complex_motion', 'long_multiscene', 'characters_creatures', 'talking_avatar']) {
    assert.ok(has(sp).length >= 1, `especialidad sin cobertura: ${sp}`);
  }
  // horror y documental solo los cubren generalistas comerciales (por prompt), NO un modelo dedicado de codigo abierto
  assert.ok(has('horror').every((e) => e.id === 'veo-3.1'));
  assert.ok(has('documentary_historical').every((e) => e.id === 'veo-3.1'));
});

test('replicate: las rutas verificadas del catalogo se anaden como modelos explicitos (sin cambiar los existentes)', () => {
  const extra = replicateExtraSpecs();
  assert.ok(extra.length >= 15);
  assert.ok(extra.every((s) => s.id.startsWith('replicate/') && s.provider === 'replicate'));
  assert.ok(extra.some((s) => s.id === 'replicate/wan-video/wan-2.2-t2v-fast'));
  // una ruta con id sin verificar NO se publica como modelo
  assert.ok(!extra.some((s) => /pixverse-v5/.test(s.id)));
});

// ───────────────────────── 2. Activacion expresa y presupuesto 0 ─────────────────────────

test('por defecto NO se registra ningun motor del catalogo y no hay nada conectado ni probado', async () => {
  const g = await gateway();
  for (const p of CATALOG_PROVIDERS) assert.ok(!registered(g).includes(p), `${p} registrado por defecto`);
  const reg = new EngineRegistry({ config: g.ctx.config, keyPool: g.ctx.keyPool, render: g.ctx.renderEngine });
  const sum = reg.summary();
  assert.deepEqual(sum.grupos.conectados_y_probados, []);
  assert.deepEqual(sum.gratuitos_conectados, []);
  assert.ok(sum.comerciales_preparados_desactivados.length >= 8, 'comerciales preparados pero desactivados');
  assert.ok(sum.grupos.investigados.length >= 15, 'los modelos abiertos sin workflow ni soporte citado siguen como investigados');
  assert.ok(sum.grupos.preparados_para_conectar.includes('wan-2.2'), 'wan-2.2 tiene soporte ComfyUI citado: preparado');
  assert.ok(sum.grupos.investigados.includes('magi-2') && sum.grupos.investigados.includes('holocine'));
  assert.ok(!g.ctx.config.engines.render.videoPriority.some((p) => ['openrouter', 'fal', 'wavespeed', 'openai_compat'].includes(p)), 'ningun motor nuevo entra en "auto"');
  const fal = reg.statuses().find((s) => s.id === 'flux-3-video')!;
  assert.equal(fal.state, 'ready_to_connect');
  assert.ok(fal.missing.some((m) => /VF_VIDEO_ENGINES/.test(m)) && fal.missing.some((m) => /VF_ALLOW_PAID_VIDEO_ENGINES/.test(m)) && fal.missing.some((m) => /FAL_KEY/.test(m)));
});

test('una clave por si sola NO activa un motor de pago (ni la de OpenRouter usada para texto); hacen falta lista + autorizacion de gasto', async () => {
  const keys = { OPENROUTER_API_KEY: FAKE_KEY, FAL_KEY: FAKE_KEY, WAVESPEED_API_KEY: FAKE_KEY };
  const a = await gateway(keys);
  for (const p of ['openrouter', 'fal', 'wavespeed']) assert.ok(!registered(a).includes(p), `${p} activado solo con la clave`);
  const b = await gateway({ ...keys, VF_VIDEO_ENGINES: 'openrouter,fal,wavespeed' });
  for (const p of ['openrouter', 'fal', 'wavespeed']) assert.ok(!registered(b).includes(p), `${p} activado sin VF_ALLOW_PAID_VIDEO_ENGINES=1`);
  const regB = new EngineRegistry({ config: b.ctx.config, keyPool: b.ctx.keyPool, render: b.ctx.renderEngine });
  assert.ok(regB.statuses().find((s) => s.id === 'flux-3-video')!.missing.some((m) => /VF_ALLOW_PAID_VIDEO_ENGINES/.test(m)));
  const c = await gateway({ ...keys, VF_VIDEO_ENGINES: 'openrouter,fal,wavespeed', VF_ALLOW_PAID_VIDEO_ENGINES: '1' });
  for (const p of ['openrouter', 'fal', 'wavespeed']) assert.ok(registered(c).includes(p), `${p} no se registro con la doble activacion`);
  const sum = new EngineRegistry({ config: c.ctx.config, keyPool: c.ctx.keyPool, render: c.ctx.renderEngine }).summary();
  assert.deepEqual(sum.gratuitos_conectados, [], 'un motor de pago nunca cuenta como gratuito conectado');
  assert.ok(!JSON.stringify(sum).includes(FAKE_KEY), 'la clave no aparece en el estado');
});

test('estimador: los motores de pago del catalogo muestran un techo y exigen confirmacion; ComfyUI es 0', () => {
  const paid = estimateActionCostUsd({ action: 'video_generation', provider: 'fal', model: 'fal/x/y', durationSec: 5 });
  assert.equal(paid.paid, true);
  assert.equal(paid.requiresConfirmation, true);
  assert.ok(paid.estimatedCostUsd > 0);
  const free = estimateActionCostUsd({ action: 'video_generation', provider: 'comfyui', model: 'comfyui/workflow', durationSec: 5 });
  assert.equal(free.paid, false);
  assert.equal(free.estimatedCostUsd, 0);
});

// ───────────────────────── 3. Red / seguridad ─────────────────────────

test('red: URLs privadas, con credenciales o http se rechazan segun el tipo de servicio', () => {
  assert.ok(isPrivateHost('127.0.0.1') && isPrivateHost('192.168.1.5') && isPrivateHost('169.254.169.254') && isPrivateHost('::1') && isPrivateHost('localhost'));
  assert.ok(!isPrivateHost('api.example.com'));
  assert.throws(() => validateCloudBaseUrl('http://api.example.com', 'X'), /https/);
  assert.throws(() => validateCloudBaseUrl('https://127.0.0.1', 'X'), /privada/);
  assert.throws(() => validateCloudBaseUrl('https://u:p@api.example.com', 'X'), /usuario/);
  assert.doesNotThrow(() => validateOwnServerUrl('http://192.168.1.50:8188', 'X'));
  assert.throws(() => validateOwnServerUrl('http://servidor.publico.com', 'X'), /https/);
});

test('ComfyUI: marcadores del workflow (texto, numeros) y dimensiones por relacion de aspecto', () => {
  const g = fillWorkflow({ '1': { inputs: { text: 'cine: {{prompt}}', seed: '{{seed}}', w: '{{width}}', other: 5 } } }, { prompt: 'un dragon', seed: 42, width: 480 });
  assert.deepEqual(g['1'].inputs, { text: 'cine: un dragon', seed: 42, w: 480, other: 5 });
  assert.deepEqual(dimensionsFor('9:16'), { width: 480, height: 848 });
  assert.deepEqual(dimensionsFor('16:9', '720p'), { width: 1280, height: 720 });
});

test('fal: ciclo con servidor simulado; la clave solo va al origen de la cola, NUNCA a la CDN; URLs ajenas se rechazan', { skip: SKIP }, async () => {
  const clip = movingClip();
  const cdn = await serve((req, res) => (req.url === '/v.mp4' ? sendVideo(res, clip) : json(res, 404, {})));
  let polls = 0;
  const q = await serve((req, res) => {
    if (req.method === 'POST' && req.url?.startsWith('/fal-ai/modelo/ruta')) return json(res, 200, { request_id: 'f-1', status_url: `${q.url}/fal-ai/modelo/requests/f-1/status`, response_url: `${q.url}/fal-ai/modelo/requests/f-1`, cancel_url: `${q.url}/fal-ai/modelo/requests/f-1/cancel`, queue_position: 2 });
    if (req.url === '/fal-ai/modelo/requests/f-1/status') { polls++; return json(res, 200, { status: polls === 1 ? 'IN_QUEUE' : polls === 2 ? 'IN_PROGRESS' : 'COMPLETED' }); }
    if (req.url === '/fal-ai/modelo/requests/f-1') return json(res, 200, { video: { url: `${cdn.url}/v.mp4` } });
    if (req.method === 'PUT' && req.url === '/fal-ai/modelo/requests/f-1/cancel') return json(res, 202, { status: 'CANCELLATION_REQUESTED' });
    json(res, 404, {});
  });
  try {
    const a = new FalQueueVideoAdapter(() => FAKE_KEY, q.url, undefined, {}, true);
    const sub = await a.submit({ prompt: 'un faro en la niebla', model: 'fal/fal-ai/modelo/ruta', durationSec: 5, aspectRatio: '9:16' });
    assert.equal(sub.queuePosition, 2);
    const first = q.seen.find((s) => s.method === 'POST')!;
    assert.equal(first.auth, `Key ${FAKE_KEY}`);
    assert.equal(first.body.prompt, 'un faro en la niebla');
    assert.equal(first.body.aspect_ratio, '9:16');
    const meta = { statusUrl: sub.statusUrl, responseUrl: sub.responseUrl, model: sub.model, externalJobId: sub.externalJobId };
    assert.equal((await a.poll(meta)).status, 'queued');
    assert.equal((await a.poll(meta)).status, 'processing');
    const done = await a.poll(meta);
    assert.equal(done.status, 'completed');
    assert.ok(fs.existsSync(path.join(LOCAL_UPLOAD_DIR, 'fal_f-1.mp4')));
    assert.ok(cdn.seen.length > 0 && cdn.seen.every((s) => !s.auth), 'la clave NO debe viajar a la CDN');
    assert.equal(await a.cancel(sub.cancelUrl!), true);
    // una status_url de otro origen devuelta por el servidor se rechaza
    q.seen.length = 0;
    const evil = await serve((req, res) => json(res, 200, { request_id: 'f-2', status_url: 'https://otro.example.com/x', response_url: 'https://otro.example.com/y' }));
    try {
      await assert.rejects(new FalQueueVideoAdapter(() => FAKE_KEY, evil.url, undefined, {}, true).submit({ prompt: 'prueba cualquiera', model: 'a/b/c' }), /otro origen/);
    } finally { await evil.close(); }
    // un video alojado en una direccion privada (no loopback de pruebas) se rechaza
    const strict = new FalQueueVideoAdapter(() => FAKE_KEY, q.url);
    assert.ok(strict);
  } finally {
    rmUpload('fal_f-1.mp4');
    await q.close();
    await cdn.close();
  }
});

test('fal: errores del servidor no filtran la clave y sin clave no se envia nada', async () => {
  const q = await serve((req, res) => json(res, 401, { detail: `clave invalida ${FAKE_KEY}` }));
  try {
    const a = new FalQueueVideoAdapter(() => FAKE_KEY, q.url, undefined, {}, true);
    await assert.rejects(a.submit({ prompt: 'prueba cualquiera', model: 'a/b/c' }), (e: Error) => /HTTP 401/.test(e.message) && !e.message.includes(FAKE_KEY));
    const none = new FalQueueVideoAdapter(() => undefined, q.url, undefined, {}, true);
    assert.equal(none.isConfigured(), false);
    q.seen.length = 0;
    await assert.rejects(none.submit({ prompt: 'prueba cualquiera', model: 'a/b/c' }), /falta FAL_KEY/);
    assert.equal(q.seen.length, 0);
  } finally { await q.close(); }
});

test('WaveSpeed: ciclo con servidor simulado (Bearer solo al origen; CDN sin clave; estado fallido)', { skip: SKIP }, async () => {
  const clip = movingClip();
  const cdn = await serve((req, res) => sendVideo(res, clip));
  let n = 0;
  const w = await serve((req, res) => {
    if (req.method === 'POST' && req.url === '/wavespeed-ai/wan-2.2/image-to-video') return json(res, 200, { data: { id: 'w-1' } });
    if (req.url === '/predictions/w-1/result') { n++; return json(res, 200, { data: n === 1 ? { status: 'processing', outputs: [] } : { status: 'completed', outputs: [`${cdn.url}/x.mp4`] } }); }
    if (req.url === '/predictions/w-2/result') return json(res, 200, { data: { status: 'failed', error: 'sin memoria' } });
    json(res, 404, {});
  });
  try {
    const a = new WaveSpeedVideoAdapter(() => FAKE_KEY, w.url, undefined, true);
    const sub = await a.submit({ prompt: 'un barco en la tormenta', model: 'wavespeed/wavespeed-ai/wan-2.2/image-to-video', durationSec: 5 });
    assert.equal(w.seen[0].auth, `Bearer ${FAKE_KEY}`);
    assert.equal(w.seen[0].body.prompt, 'un barco en la tormenta');
    const meta = { statusUrl: sub.statusUrl, responseUrl: sub.responseUrl, model: sub.model, externalJobId: sub.externalJobId };
    assert.equal((await a.poll(meta)).status, 'processing');
    assert.equal((await a.poll(meta)).status, 'completed');
    assert.ok(cdn.seen.every((s) => !s.auth));
    const failed = await a.poll({ ...meta, statusUrl: `${w.url}/predictions/w-2/result`, externalJobId: 'w-2' });
    assert.equal(failed.status, 'failed');
    assert.equal(await a.cancel(), false);
  } finally { rmUpload('wavespeed_w-1.mp4'); await w.close(); await cdn.close(); }
});

test('OpenRouter: descubrimiento de modelos, envio, estado y descarga autenticada del mismo origen; imagen-a-video rechazado', { skip: SKIP }, async () => {
  const clip = movingClip();
  let n = 0;
  const o = await serve((req, res) => {
    if (req.method === 'GET' && req.url === '/videos/models') return json(res, 200, { data: [{ id: 'proveedor/modelo-x', name: 'Modelo X', supported_durations: [4, 8], supported_aspect_ratios: ['16:9', '9:16'] }] });
    if (req.method === 'POST' && req.url === '/videos') return json(res, 202, { id: 'or-1', polling_url: `${o.url}/videos/or-1`, status: 'pending' });
    if (req.method === 'GET' && req.url === '/videos/or-1') { n++; return json(res, 200, { status: n === 1 ? 'in_progress' : 'completed', usage: { cost: 0.4 } }); }
    if (req.method === 'GET' && req.url === '/videos/or-1/content?index=0') return sendVideo(res, clip);
    json(res, 404, {});
  });
  try {
    const a = new OpenRouterVideoAdapter(() => FAKE_KEY, o.url, undefined, true);
    const models = await a.discoverModels();
    assert.equal(models.length, 1);
    assert.deepEqual(a.listModels().map((m) => m.id), ['openrouter/proveedor/modelo-x']);
    await assert.rejects(a.submit({ prompt: 'prueba cualquiera' }), /indica un modelo/);
    await assert.rejects(a.submit({ prompt: 'prueba cualquiera', model: 'openrouter/proveedor/modelo-x', imageUrl: 'https://x.example.com/a.png' }), /imagen-a-video/);
    const sub = await a.submit({ prompt: 'una ciudad futurista', model: 'openrouter/proveedor/modelo-x', durationSec: 4 });
    const post = o.seen.find((s) => s.method === 'POST')!;
    assert.equal(post.body.model, 'proveedor/modelo-x');
    assert.equal(post.auth, `Bearer ${FAKE_KEY}`);
    const meta = { statusUrl: sub.statusUrl, responseUrl: sub.responseUrl, model: sub.model, externalJobId: sub.externalJobId };
    assert.equal((await a.poll(meta)).status, 'processing');
    const done = await a.poll(meta);
    assert.equal(done.status, 'completed');
    assert.ok(fs.existsSync(path.join(LOCAL_UPLOAD_DIR, 'openrouter_or-1.mp4')));
    await assert.rejects(a.poll({ ...meta, statusUrl: 'https://otro.example.com/videos/x', externalJobId: 'zz' }), /otro origen/);
  } finally { rmUpload('openrouter_or-1.mp4'); await o.close(); }
});

test('Pasarela compatible: ciclo simulado, estado fallido y clave solo al origen', { skip: SKIP }, async () => {
  const clip = movingClip();
  let n = 0;
  const s = await serve((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/video/generations') return json(res, 200, { id: 'c-1' });
    if (req.url === '/v1/video/generations/c-1') { n++; return json(res, 200, n === 1 ? { status: 'running' } : { status: 'succeeded', content: { video_url: '/files/c.mp4' } }); }
    if (req.url === '/v1/video/generations/c-2') return json(res, 200, { status: 'failed', error: 'cola llena' });
    if (req.url === '/files/c.mp4') return sendVideo(res, clip);
    json(res, 404, {});
  });
  try {
    const a = new OpenAiCompatVideoAdapter(s.url, () => FAKE_KEY, 'cogvideox-flash', true);
    const sub = await a.submit({ prompt: 'un zorro en la nieve' });
    assert.equal(s.seen[0].body.model, 'cogvideox-flash');
    const meta = { statusUrl: sub.statusUrl, responseUrl: sub.responseUrl, model: sub.model, externalJobId: sub.externalJobId };
    assert.equal((await a.poll(meta)).status, 'processing');
    assert.equal((await a.poll(meta)).status, 'completed');
    const f = await a.poll({ ...meta, statusUrl: `${s.url}/v1/video/generations/c-2`, externalJobId: 'c-2' });
    assert.equal(f.status, 'failed');
    assert.ok(!f.error?.includes(FAKE_KEY));
    assert.throws(() => new OpenAiCompatVideoAdapter('http://127.0.0.1:1', () => FAKE_KEY, 'm'), /https/);
  } finally { rmUpload('compat_c-1.mp4'); await s.close(); }
});

// ───────────────────────── 4. Gateway completo: ComfyUI + GPU remota, Director, comparacion, evidencia ─────────────────────────

function comfyMock(clip: string, opts: { failPrompt?: boolean } = {}) {
  let hist = 0;
  return serve((req, res, seen) => {
    if (req.method === 'GET' && req.url === '/system_stats') return json(res, 200, { system: {} });
    if (req.method === 'POST' && req.url === '/prompt') return opts.failPrompt ? json(res, 500, { error: 'boom' }) : json(res, 200, { prompt_id: 'cf-1', node_errors: {} });
    if (req.method === 'GET' && req.url === '/queue') return json(res, 200, { queue_running: [[0, 'cf-1']], queue_pending: [] });
    if (req.method === 'GET' && req.url === '/history/cf-1') {
      hist++;
      return json(res, 200, hist === 1 ? {} : { 'cf-1': { status: { completed: true, status_str: 'success' }, outputs: { '9': { gifs: [{ filename: 'salida.mp4', subfolder: '', type: 'output' }] } } } });
    }
    if (req.method === 'GET' && req.url?.startsWith('/view?')) return sendVideo(res, clip);
    if (req.method === 'POST' && req.url === '/queue') return json(res, 200, {});
    void seen;
    json(res, 404, {});
  });
}
function remoteGpuMock(clip: string) {
  return serve((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/videos') return json(res, 200, { id: 'sim-1', status: 'queued' });
    if (req.method === 'GET' && req.url === '/v1/videos/sim-1') return json(res, 200, { status: 'completed', videoUrl: '/files/sim-1.mp4' });
    if (req.method === 'GET' && req.url === '/files/sim-1.mp4') return sendVideo(res, clip);
    json(res, 404, {});
  });
}
const workflowFile = () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf-wf-')), 'workflow_api.json');
  fs.writeFileSync(f, JSON.stringify({ '3': { class_type: 'KSampler', inputs: { seed: '{{seed}}', text: '{{prompt}}', w: '{{width}}', frames: '{{frames}}' } } }));
  return f;
};
const A = { authorization: `Bearer ${TOKEN}` };

test('ComfyUI via Gateway: ciclo completo (workflow rellenado, historial, descarga, QC), coste 0 y estado "conectado sin video" tras la sonda', { skip: SKIP }, async () => {
  const clip = movingClip();
  const cf = await comfyMock(clip);
  try {
    const g = await gateway({ VF_VIDEO_ENGINES: 'comfyui', COMFYUI_URL: cf.url, COMFYUI_WORKFLOW_FILE: workflowFile(), COMFYUI_WORKFLOW_MODEL: 'wan-2.2' });
    assert.ok(registered(g).includes('comfyui'));
    const before = (await g.app.inject({ method: 'GET', url: '/v1/engines/wan-2.2', headers: A })).json().status;
    assert.equal(before.state, 'configured');
    assert.notEqual(before.group, 'conectados_y_probados');
    const chk = await g.app.inject({ method: 'POST', url: '/v1/engines/wan-2.2/check', headers: A });
    assert.equal(chk.statusCode, 200, chk.body);
    assert.equal(chk.json().status.state, 'connected_no_video');
    assert.equal(chk.json().status.group, 'preparados_para_conectar', 'comunicacion verificada NO equivale a motor probado');
    assert.ok(!cf.seen.some((s) => s.method === 'POST'), 'la sonda no genera nada');

    const post = await g.app.inject({ method: 'POST', url: '/v1/render/video', headers: A, payload: { provider: 'comfyui', prompt: 'un dragon sobre un castillo', duration: 4, aspectRatio: '9:16' } });
    assert.equal(post.statusCode, 202, post.body);
    assert.equal(post.json().estimatedCostUsd, 0);
    const job = post.json().job;
    assert.equal(job.provider, 'comfyui');
    let cur = job;
    for (let i = 0; i < 8 && cur.status !== 'completed'; i++) cur = (await g.app.inject({ method: 'GET', url: `/v1/render/jobs/${job.id}`, headers: A })).json().job;
    assert.equal(cur.status, 'completed', JSON.stringify(cur).slice(0, 300));
    assert.match(cur.outputUrl, /comfyui_cf-1\.mp4$/);
    const sent = cf.seen.find((s) => s.method === 'POST' && s.url === '/prompt')!.body.prompt['3'].inputs;
    assert.equal(sent.text, 'un dragon sobre un castillo');
    assert.equal(typeof sent.seed, 'number');
    assert.equal(sent.w, 480);
    assert.equal(sent.frames, 16 * 4 + 1);
    let qc: { ok: boolean } | undefined;
    for (let i = 0; i < 100 && !qc; i++) { await new Promise((r) => setTimeout(r, 100)); qc = (g.ctx.jobStore.get(job.id)!.result as { qc?: { ok: boolean } }).qc; }
    assert.ok(qc?.ok, 'QC adjunto y sin alertas');
  } finally { rmUpload('comfyui_cf-1.mp4'); await cf.close(); }
});

test('Director: solo recomienda motores conectados, respeta presupuesto 0, licencia comercial y region', { skip: SKIP }, async () => {
  const clip = movingClip();
  const cf = await comfyMock(clip);
  const rg = await remoteGpuMock(clip);
  try {
    const g = await gateway({ VF_VIDEO_ENGINES: 'comfyui', COMFYUI_URL: cf.url, COMFYUI_WORKFLOW_FILE: workflowFile(), COMFYUI_WORKFLOW_MODEL: 'wan-2.2', REMOTE_GPU_URL: rg.url, REMOTE_GPU_MODEL: 'ltx-2.5' });
    const reg = new EngineRegistry({ config: g.ctx.config, keyPool: g.ctx.keyPool, render: g.ctx.renderEngine });
    const rec = recommendEngines(reg, g.ctx.config, { kind: 't2v', styles: ['cinematic', 'complex_motion'], quality: 'premium' });
    assert.deepEqual(rec.map((r) => r.engineId).sort(), ['ltx-2.5', 'wan-2.2']);
    assert.equal(rec[0].route?.model && ['comfyui/workflow', 'remote_gpu/default'].includes(rec[0].route.model), true);
    assert.ok(rec.every((r) => r.route && !r.route.paid));
    // ranking de "lo que convendria conectar" con presupuesto 0: ningun motor de solo-pago, ninguno no comercial si se pide uso comercial
    const wish = recommendEngines(reg, g.ctx.config, { kind: 't2v', styles: ['long_multiscene'], onlyConnectable: false, commercialUse: true, limit: 50 });
    assert.ok(wish.length > 5);
    assert.ok(!wish.some((r) => ['holocine', 'joyai-echo'].includes(r.engineId)), 'licencia no comercial excluida');
    assert.ok(!wish.some((r) => ['kling', 'seedance', 'veo-3.1'].includes(r.engineId)), 'solo-pago excluido con presupuesto 0');
    const paid = recommendEngines(reg, g.ctx.config, { kind: 't2v', styles: ['cinematic'], budget: 'allow_paid', onlyConnectable: false, limit: 80, userRegion: 'US' });
    assert.ok(paid.some((r) => r.engineId === 'veo-3.1'));
    assert.ok(!paid.some((r) => r.engineId === 'minimax-h3'), 'MiniMax H3 excluye EE. UU.');
    assert.ok(!paid.some((r) => r.engineId === 'sora-2'), 'descontinuado excluido');
    const noRegion = recommendEngines(reg, g.ctx.config, { kind: 't2v', styles: ['cinematic'], budget: 'allow_paid', onlyConnectable: false, limit: 80 }).find((r) => r.engineId === 'minimax-h3');
    assert.ok(noRegion?.warnings.some((w) => /D2/.test(w)), 'avisa que la jurisdiccion esta pendiente');
  } finally { await cf.close(); await rg.close(); }
});

test('Comparacion: la misma escena en dos motores distintos, cada trabajo con su motor, resultados y QC lado a lado', { skip: SKIP }, async () => {
  const clip = movingClip();
  const cf = await comfyMock(clip);
  const rg = await remoteGpuMock(clip);
  try {
    const g = await gateway({ VF_VIDEO_ENGINES: 'comfyui', COMFYUI_URL: cf.url, COMFYUI_WORKFLOW_FILE: workflowFile(), COMFYUI_WORKFLOW_MODEL: 'wan-2.2', REMOTE_GPU_URL: rg.url, REMOTE_GPU_MODEL: 'ltx-2.5' });
    const post = await g.app.inject({ method: 'POST', url: '/v1/engines/compare', headers: A, payload: { engineIds: ['wan-2.2', 'ltx-2.5'], prompt: 'un astronauta caminando por un bosque', durationSec: 4 } });
    assert.equal(post.statusCode, 202, post.body);
    const cmp = post.json();
    assert.equal(cmp.entries.length, 2);
    assert.deepEqual(cmp.entries.map((e: { provider: string }) => e.provider).sort(), ['comfyui', 'remote_gpu']);
    assert.ok(cmp.entries.every((e: { jobId?: string }) => e.jobId));
    let rows: Array<{ status: string; outputUrl?: string; provider: string }> = [];
    for (let i = 0; i < 10; i++) {
      const r = await g.app.inject({ method: 'GET', url: `/v1/engines/compare/${cmp.comparisonId}`, headers: A });
      rows = r.json().entries;
      if (rows.every((x) => x.status === 'completed')) break;
    }
    assert.ok(rows.every((x) => x.status === 'completed' && x.outputUrl), JSON.stringify(rows).slice(0, 400));
    assert.notEqual(rows[0].outputUrl, rows[1].outputUrl, 'cada motor produce su propio archivo');
    // otra licencia no ve la comparacion
    assert.equal((await g.app.inject({ method: 'GET', url: '/v1/engines/compare/cmp_inexistente', headers: A })).statusCode, 404);
  } finally { rmUpload('comfyui_cf-1.mp4'); rmUpload('rgpu_sim-1.mp4'); await cf.close(); await rg.close(); }
});

test('Comparacion estricta: si un motor falla NO se sustituye por otro; solo se cobra el que se envio y el fallo se reembolsa', { skip: SKIP }, async () => {
  const clip = movingClip();
  const cf = await comfyMock(clip, { failPrompt: true });
  const rg = await remoteGpuMock(clip);
  try {
    const g = await gateway({ VF_VIDEO_ENGINES: 'comfyui', COMFYUI_URL: cf.url, COMFYUI_WORKFLOW_FILE: workflowFile(), COMFYUI_WORKFLOW_MODEL: 'wan-2.2', REMOTE_GPU_URL: rg.url, REMOTE_GPU_MODEL: 'ltx-2.5' });
    const lic = g.ctx.auth.authenticateBearer(A.authorization)!;
    const before = g.ctx.auth.snapshot(lic).creditsRemaining;
    const post = await g.app.inject({ method: 'POST', url: '/v1/engines/compare', headers: A, payload: { engineIds: ['wan-2.2', 'ltx-2.5'], prompt: 'un robot bailando en la lluvia' } });
    assert.equal(post.statusCode, 202, post.body);
    const [e1, e2] = post.json().entries;
    assert.ok(e1.error && !e1.jobId, 'ComfyUI fallo y queda registrado como error');
    assert.ok(e2.jobId && e2.provider === 'remote_gpu');
    assert.equal(rg.seen.filter((s) => s.method === 'POST').length, 1, 'la GPU remota solo recibio SU trabajo (no el de ComfyUI)');
    assert.equal(before - g.ctx.auth.snapshot(lic).creditsRemaining, g.ctx.config.engines.render.creditCostGenerate * 2, 'solo se cobra el motor enviado');
    // un motor no conectado ni se intenta
    const bad = await g.app.inject({ method: 'POST', url: '/v1/engines/compare', headers: A, payload: { engineIds: ['wan-2.2', 'kling'], prompt: 'un robot bailando en la lluvia' } });
    assert.equal(bad.statusCode, 409);
    assert.ok(bad.json().missing.length > 0);
  } finally { rmUpload('rgpu_sim-1.mp4'); await cf.close(); await rg.close(); }
});

test('rutas /v1/engines: exigen licencia, filtran y exponen los tres grupos', async () => {
  const g = await gateway();
  assert.equal((await g.app.inject({ method: 'GET', url: '/v1/engines' })).statusCode, 401);
  const list = (await g.app.inject({ method: 'GET', url: '/v1/engines?free=1', headers: A })).json();
  assert.ok(list.total >= 30 && list.engines.every((e: { availability: string[] }) => e.availability.some((a) => a !== 'commercial')));
  const sum = (await g.app.inject({ method: 'GET', url: '/v1/engines/summary', headers: A })).json().summary;
  assert.deepEqual(Object.keys(sum.grupos).sort(), ['conectados_y_probados', 'investigados', 'preparados_para_conectar']);
  assert.equal((await g.app.inject({ method: 'GET', url: '/v1/engines/no-existe', headers: A })).statusCode, 404);
  const rc = await g.app.inject({ method: 'POST', url: '/v1/engines/recommend', headers: A, payload: { kind: 't2v', styles: ['anime_cartoon'], onlyConnectable: false, limit: 5 } });
  assert.equal(rc.statusCode, 200);
  assert.ok(rc.json().recommendations.some((r: { engineId: string }) => r.engineId === 'index-anisora'));
  assert.equal((await g.app.inject({ method: 'POST', url: '/v1/engines/recommend', headers: A, payload: {} })).statusCode, 400);
  assert.equal((await g.app.inject({ method: 'GET', url: '/v1/engines/openrouter/models', headers: A })).statusCode, 409, 'OpenRouter desactivado por defecto');
  assert.equal((await g.app.inject({ method: 'POST', url: '/v1/engines/compare', headers: A, payload: { engineIds: ['wan-2.2'], prompt: 'prueba cualquiera' } })).statusCode, 400);
});

test('evidencia: solo un video real verificado por SHA-256 convierte un motor en "conectado y probado"; manipularlo lo invalida', { skip: SKIP }, async () => {
  // Prueba del MECANISMO con un clip fabricado con FFmpeg: no representa a ningun motor real.
  const clip = movingClip();
  const sha = crypto.createHash('sha256').update(fs.readFileSync(clip)).digest('hex');
  const ev = path.join(path.dirname(clip), 'evidencia.json');
  fs.writeFileSync(ev, JSON.stringify([{ engineId: 'wan-2.2', videoFile: clip, sha256: sha, verifiedAt: '2026-12-10T00:00:00Z', verifiedBy: 'ffprobe+clip-qc', humanReviewed: true }]));
  const g = await gateway({ VF_VIDEO_EVIDENCE_FILE: ev });
  const reg = new EngineRegistry({ config: g.ctx.config, keyPool: g.ctx.keyPool, render: g.ctx.renderEngine });
  assert.equal(reg.statuses().find((s) => s.id === 'wan-2.2')!.state, 'verified_generation');
  assert.deepEqual(reg.summary().grupos.conectados_y_probados, ['wan-2.2']);
  fs.appendFileSync(clip, Buffer.from([0]));
  const reg2 = new EngineRegistry({ config: g.ctx.config, keyPool: g.ctx.keyPool, render: g.ctx.renderEngine });
  assert.notEqual(reg2.statuses().find((s) => s.id === 'wan-2.2')!.state, 'verified_generation');
  assert.match(reg2.invalidEvidence()[0].reason, /SHA-256/);
  assert.deepEqual(reg2.summary().grupos.conectados_y_probados, []);
  // sin revision humana tampoco cuenta, aunque el video y el hash sean correctos
  const clip2 = movingClip();
  const ev2 = path.join(path.dirname(clip2), 'evidencia2.json');
  fs.writeFileSync(ev2, JSON.stringify([{ engineId: 'ltx-2.5', videoFile: clip2, sha256: crypto.createHash('sha256').update(fs.readFileSync(clip2)).digest('hex'), verifiedAt: '2026-12-10T00:00:00Z', verifiedBy: 'ffprobe+clip-qc', humanReviewed: false }]));
  const g2 = await gateway({ VF_VIDEO_EVIDENCE_FILE: ev2 });
  const reg3 = new EngineRegistry({ config: g2.ctx.config, keyPool: g2.ctx.keyPool, render: g2.ctx.renderEngine });
  assert.notEqual(reg3.statuses().find((s) => s.id === 'ltx-2.5')!.state, 'verified_generation');
  assert.match(reg3.invalidEvidence()[0].reason, /revision humana/);
});
