// Director de producción (vía fácil). Lo externo es SIMULADO; esto prueba las decisiones, el escalado de reintentos y la integración,
// NO la calidad visual de ningún proveedor real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { buildBrief, PLATFORMS, PURPOSES, STRATEGIES } from './director.js';
import { normalizeSceneMedia } from './scene-media.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_director_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const TEXT = 'La constancia vence al talento cada semana. Publica una idea clara, no diez confusas. Hoy es el día: publica tu primer vídeo.';
const ALL = { aiVideo: true, aiImage: true, stock: true };

test('director: cada finalidad fija formato, estilo y plan; el texto con [corchetes] se rechaza', () => {
  assert.equal(PURPOSES.length, 4);
  const v = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  assert.equal(v.aspectRatio, '9:16');
  assert.equal(v.body.subtitleStyle, 'hormozi');
  const e = buildBrief({ text: TEXT, purpose: 'educar' }, ALL, 1);
  assert.equal(e.aspectRatio, '16:9', 'explicar → horizontal por defecto');
  assert.equal(buildBrief({ text: TEXT, purpose: 'educar', platform: 'vertical' }, ALL, 1).aspectRatio, '9:16', 'la plataforma elegida manda');
  assert.equal(PLATFORMS.length, 2);
  assert.throws(() => buildBrief({ text: 'Tres consejos para [tema]. Uno dos tres.', purpose: 'viral' }, ALL, 1), /corchetes/);
  assert.throws(() => buildBrief({ text: TEXT, purpose: 'otra' as never }, ALL, 1), /para qué/);
  assert.equal(v.agents.map((a) => a.agent).join(), 'guionista,director,productor,calidad');
});

test('director: el intento 1 usa la escalera "auto" con prompt en inglés y búsqueda de stock; los reintentos son cada vez más seguros', () => {
  const a1 = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  assert.ok(a1.body.sceneMedia.every((m) => m?.kind === 'auto'));
  assert.match(String(a1.body.sceneMedia[1]?.prompt), /creator/);
  assert.equal(a1.body.sceneMedia[1]?.query, 'content creator', 'publica → búsqueda corta de stock');
  assert.equal(a1.body.voiceProvider, 'auto');
  assert.deepEqual(a1.routes, ['vídeo generado por IA', 'imagen IA con movimiento', 'vídeo real de archivo', 'tarjeta animada con texto']);
  const a2 = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 2);
  assert.ok(a2.body.sceneMedia.every((m) => m?.kind === 'stock'), 'sin IA: vídeo de archivo');
  assert.equal(a2.body.voiceProvider, 'auto');
  const a3 = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 3);
  assert.ok(a3.body.sceneMedia.every((m) => m?.kind === 'text'));
  assert.equal(a3.body.voiceProvider, 'none');
  assert.equal(a3.body.music, 'none');
  assert.equal(STRATEGIES.length, 3);
  assert.ok(buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 9).strategy.attempt === 3, 'el intento se acota a 3');
});

test('director: solo promete las rutas que existen hoy y dice qué falta conectar', () => {
  const none = buildBrief({ text: TEXT, purpose: 'venta' }, { aiVideo: false, aiImage: false, stock: false }, 1);
  assert.deepEqual(none.routes, ['tarjeta animada con texto']);
  assert.ok(none.body.sceneMedia.every((m) => m?.kind === 'text'));
  assert.equal(none.upgrades.length, 3);
  const stockOnly = buildBrief({ text: TEXT, purpose: 'venta' }, { aiVideo: false, aiImage: false, stock: true }, 1);
  assert.ok(stockOnly.body.sceneMedia.every((m) => m?.kind === 'stock'));
  assert.ok(!stockOnly.routes.join(' ').includes('IA'));
});

test('director: lo que pide al Gateway pasa la validación de medios por escena (también con 15 escenas)', () => {
  const long = Array.from({ length: 15 }, (_, i) => `Escena número ${i + 1} con una frase suficientemente larga para contar.`).join(' ');
  for (const attempt of [1, 2, 3]) {
    const b = buildBrief({ text: long, purpose: 'viral' }, ALL, attempt);
    const r = normalizeSceneMedia(b.body.sceneMedia, b.plan.scenes.length);
    assert.deepEqual(r.errors, [], `intento ${attempt}`);
  }
});

function mockBrokenGpu() {
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(500); res.end('boom'); }); });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) })));
}

test('Gateway: /v1/director produce y reintenta con rutas más seguras hasta agotarlas', { skip: SKIP }, async () => {
  const gpu = await mockBrokenGpu();
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, REMOTE_GPU_URL: gpu.url, REMOTE_GPU_MODEL: 'wan-2.2' });
  const { app, ctx } = await buildGatewayApp(cfg);
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 0, sourcesQueried: ['simulado'], items: [] });
  const wait = async (id: string) => {
    let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
    for (let i = 0; i < 300 && job.status !== 'completed' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
    }
    return job;
  };
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/v1/director/presets' })).statusCode, 401);
    const presets = (await app.inject({ method: 'GET', url: '/v1/director/presets', headers: H })).json();
    assert.equal(presets.purposes.length, 4);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/director/brief', headers: H, payload: { text: 'Hola [tema]', purpose: 'viral' } })).statusCode, 400);
    const brief = (await app.inject({ method: 'POST', url: '/v1/director/brief', headers: H, payload: { text: TEXT, purpose: 'viral' } })).json();
    assert.equal(brief.ok, true);
    assert.ok(brief.routes.includes('vídeo generado por IA'));

    const usage = async () => (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account.creditsUsed as number;
    const c0 = await usage();
    const p1 = (await app.inject({ method: 'POST', url: '/v1/director/produce', headers: H, payload: { text: TEXT, purpose: 'viral', platform: 'vertical' } })).json();
    assert.equal(p1.ok, true, JSON.stringify(p1));
    assert.equal(p1.attempt, 1);
    const j1 = await wait(p1.jobId);
    assert.equal(j1.status, 'completed', j1.error);
    assert.deepEqual((j1.result.sceneSources as Array<{ used: string }>).map((s) => s.used).every((u) => u === 'text'), true, 'sin internet ni IA: todas tarjetas, y el vídeo se entrega igualmente');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: p1.jobId } })).statusCode, 409, 'un vídeo correcto no se reintenta');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: 'nope' } })).statusCode, 404);

    // Forzamos un fallo del intento 1 → intento 2 (sin IA) → fallo → intento 3 (mínimo) → fallo → agotado
    ctx.jobStore.update(p1.jobId, { status: 'failed', error: 'fallo simulado del montaje' });
    const r2 = (await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: p1.jobId } })).json();
    assert.equal(r2.attempt, 2);
    assert.match(r2.strategy, /sin IA/);
    assert.match(JSON.stringify(r2.agents), /fallo simulado/);
    assert.equal((await wait(r2.jobId)).status, 'completed');
    ctx.jobStore.update(r2.jobId, { status: 'failed', error: 'otro fallo simulado' });
    const r3 = (await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: r2.jobId } })).json();
    assert.equal(r3.attempt, 3);
    assert.match(r3.strategy, /mínima/);
    const j3 = await wait(r3.jobId);
    assert.equal(j3.status, 'completed', j3.error);
    ctx.jobStore.update(r3.jobId, { status: 'failed', error: 'tercer fallo simulado' });
    const end = await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: r3.jobId } });
    assert.equal(end.statusCode, 409);
    assert.equal(end.json().exhausted, true);
    // Reinicio simulado: un trabajo que el director "no recuerda" (creado por otra vía) se reintenta con lo que reenvía el Studio.
    const orphan = (await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: { ...H, 'idempotency-key': 'huerfano-1' }, payload: { script: TEXT, aspectRatio: '9:16', music: 'none', sceneMedia: [] } })).json();
    assert.ok(orphan.job?.id, JSON.stringify(orphan));
    assert.equal((await wait(orphan.job.id)).status, 'completed');
    ctx.jobStore.update(orphan.job.id, { status: 'failed', error: 'caída simulada' });
    const noData = await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: orphan.job.id } });
    assert.equal(noData.statusCode, 409, 'sin datos del cliente no se inventa nada');
    const viaClient = (await app.inject({ method: 'POST', url: '/v1/director/retry', headers: H, payload: { jobId: orphan.job.id, attempt: 1, input: { text: TEXT, purpose: 'viral', platform: 'vertical' } } })).json();
    assert.equal(viaClient.ok, true, JSON.stringify(viaClient));
    assert.equal(viaClient.attempt, 2);
    assert.equal((await wait(viaClient.jobId)).status, 'completed');
    assert.ok((await usage()) - c0 <= 6 * cfg.engines.render.creditCostGenerate, 'los créditos de intentos fallidos se devuelven (sin cobros dobles descontrolados)');
  } finally {
    await app.close(); await gpu.close();
  }
});

test('director: character → body.character idéntico; sin character no hay clave', () => {
  const withChar = buildBrief({ text: TEXT, purpose: 'viral', character: { id: 'char_1', mode: 'pause_side' } }, ALL, 1);
  assert.deepEqual(withChar.body.character, { id: 'char_1', mode: 'pause_side' });
  const without = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  assert.equal('character' in without.body, false);
});

test('director: sceneOverrides sustituye solo las escenas con valor; null = decide el Director; longitud distinta = se ignora', () => {
  const base = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  const n = base.body.sceneMedia.length;
  assert.ok(n >= 2);
  const overrides = Array.from({ length: n }, (_, i) => (i === 1 ? { kind: 'stock' as const, query: 'mar' } : null));
  const b = buildBrief({ text: TEXT, purpose: 'viral', sceneOverrides: overrides }, ALL, 1);
  assert.deepEqual(b.body.sceneMedia[1], { kind: 'stock', query: 'mar' });
  assert.deepEqual(b.body.sceneMedia[0], base.body.sceneMedia[0]);
  assert.equal(b.body.sceneMedia.length, n);
  const bad = buildBrief({ text: TEXT, purpose: 'viral', sceneOverrides: [{ kind: 'stock', query: 'mar' }] }, ALL, 1);
  assert.deepEqual(bad.body.sceneMedia, base.body.sceneMedia, 'otra longitud → ignorado');
});

test('director: visualMood, withMusic y withVoice de las preferencias compartidas llegan al body; omitidos = body de siempre', () => {
  const base = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  assert.equal(base.body.music, 'auto');
  assert.equal(base.body.voiceProvider, 'auto');
  const same = buildBrief({ text: TEXT, purpose: 'viral', visualMood: 'auto' }, ALL, 1);
  assert.deepEqual(same.body, base.body, 'auto/omitido = igual que hoy');
  assert.deepEqual(buildBrief({ text: TEXT, purpose: 'viral', withMusic: true, withVoice: true }, ALL, 1).body, base.body, 'true explícito no cambia nada');
  assert.equal(buildBrief({ text: TEXT, purpose: 'viral', visualMood: 'dark_moody' }, ALL, 1).body.visualMood, 'dark_moody');
  assert.equal(buildBrief({ text: TEXT, purpose: 'viral', withMusic: false }, ALL, 1).body.music, 'none');
  const noVoice = buildBrief({ text: TEXT, purpose: 'viral', withVoice: false, voice: 'femenina' }, ALL, 1);
  assert.equal(noVoice.body.voiceProvider, 'none');
  assert.equal('voiceId' in noVoice.body, false);
  const a3 = buildBrief({ text: TEXT, purpose: 'viral', withMusic: true, withVoice: true }, ALL, 3);
  assert.equal(a3.body.music, 'none', 'los reintentos mantienen sus apagados');
  assert.equal(a3.body.voiceProvider, 'none');
});
