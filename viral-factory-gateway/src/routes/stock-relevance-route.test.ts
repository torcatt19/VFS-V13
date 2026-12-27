// Task 18b: relevancia del stock en el flujo real (produce-local). Stock simulado (ninguna red); FFmpeg real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_stock_relevance_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const SCRIPT = 'Una cafetería llena de gente a primera hora.';
process.env.VF_QC_CACHE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf_qcc_')), 'qc-cache.json');
const noLlm: AgentLlm = { available: () => false, vision: () => false, async json() { return null; } };

type App = Awaited<ReturnType<typeof buildGatewayApp>>['app'];
const item = (id: string, title: string, author: string, source = 'simulado') => ({ id, source, type: 'photo', title, width: 1080, height: 1920, duration: 0, previewUrl: '', downloadUrl: `https://images.pexels.com/${id}.png`, proxyUrl: '', author, license: 'CC0 simulada' });
const CONSPIRACY = item('plandemia', 'Cafe lleno de gente: la falsa plandemia que no quieren que veas', 'AutorConspira', 'internet_archive');
const BIRD = item('bird', 'Bird flying over a lake', 'AutorPajaro');
const CAFE = item('cafe', 'Busy cafe with people drinking coffee', 'AutorCafe');

async function setup(items: unknown[] | ((query: string) => unknown[]), searches: Array<{ query: string; type: string }> = [], videos: unknown[] = [], env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_srr_'));
  const png = path.join(dir, 'p.png');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:d=1', '-frames:v', '1', png]).status, 0);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, ...env }));
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string; type: string }) => { searches.push({ query: p.query, type: p.type }); const list = typeof items === 'function' ? items(p.query) : items; return { cached: false, query: p.query, originalQuery: p.query, total: p.type === 'photo' ? list.length : videos.length, sourcesQueried: ['simulado'], items: p.type === 'photo' ? list : [...videos] }; };
  (ctx.mediaEngine as unknown as { fetchProxiedAsset: unknown }).fetchProxiedAsset = async () => ({ buffer: fs.readFileSync(png), contentType: 'image/png' });
  return { app, dir };
}
async function run(app: App, extra: Record<string, unknown>, sceneMedia: unknown, script = SCRIPT) {
  const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script, aspectRatio: '9:16', music: 'none', sceneMedia, ...extra } });
  assert.equal(res.statusCode, 202, res.body);
  const id = res.json().job.id as string;
  let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
  for (let i = 0; i < 240 && job.status !== 'completed' && job.status !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
  }
  assert.equal(job.status, 'completed', job.error);
  return job;
}
const cleanup = async (app: App, dir: string) => { setAgentLlmForTests(null); await app.close(); fs.rmSync(dir, { recursive: true, force: true }); };

test('social_pro + escena en español: elige el stock en inglés pertinente y rechaza el de conspiración (aunque mencione café) y el pájaro', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const { app, dir } = await setup([CONSPIRACY, BIRD, CAFE]);
  try {
    const job = await run(app, { finishPreset: 'social_pro' }, [{ kind: 'stock' }]);
    const rp = job.result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.match(rp.credit, /AutorCafe/);
    assert.doesNotMatch(String(rp.credit), /relevancia baja/);
    const reasons = Object.fromEntries((rp.rejections as Array<{ id: string; reason: string }>).map((r) => [r.id, r.reason]));
    assert.equal(reasons.plandemia, 'denylist');
    assert.equal(reasons.bird, 'relevancia');
  } finally { await cleanup(app, dir); }
});

test('sin finishPreset la lista negra también aplica (seguridad): se usa el otro candidato', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const { app, dir } = await setup([CONSPIRACY, CAFE]);
  try {
    const job = await run(app, {}, [{ kind: 'stock', query: 'busy cafe people' }]);
    assert.equal(job.result.sceneSources[0].used, 'stock_photo');
    assert.match(job.result.sceneSources[0].credit, /AutorCafe/);
    assert.doesNotMatch(job.result.sceneSources[0].credit, /AutorConspira/);
  } finally { await cleanup(app, dir); }
});

test('solo hay candidatos de la lista negra: la escena no falla en silencio, el error lista el motivo', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const { app, dir } = await setup([CONSPIRACY]);
  try {
    const job = await run(app, {}, [{ kind: 'stock' }]);
    const rp = job.result.sceneSources[0];
    assert.equal(rp.used, 'text');
    assert.match(rp.fallbackReason, /Stock download failed/);
    assert.match(rp.fallbackReason, /denylist/);
    assert.doesNotMatch(rp.fallbackReason, /Errors: \s*$/);
  } finally { await cleanup(app, dir); }
});

test('social_pro: todo bajo el mínimo pero con ≥ 20 → se usa el mejor con nota «relevancia baja» en lugar de fallar', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const { app, dir } = await setup([BIRD]);
  try {
    const job = await run(app, { finishPreset: 'social_pro' }, [{ kind: 'stock' }]);
    const rp = job.result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.match(rp.credit, /relevancia baja/);
  } finally { await cleanup(app, dir); }
});

test('personaje: la ruta anota que omite el personaje en la escena dibujada ([dibujo:x]) (el reparto real de overlays se prueba en stock-selection.test.ts)', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const { app, dir } = await setup([CAFE]);
  try {
    const job = await run(app, { character: { id: 'no-importa', mode: 'auto' } }, [{ kind: 'text', prompt: '[dibujo:growth] Una cafetería llena de gente a primera hora.' }]);
    const logs = (job.logs as string[]).join('\n');
    assert.match(logs, /Personaje: omitido en escena\(s\) dibujada\(s\) 1/);
  } finally { await cleanup(app, dir); }
});

test('social_pro: si la IA de vídeo no puede con la escena, sigue por el vídeo de archivo en lugar de acabar en tarjeta', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const { app, dir } = await setup([BIRD, CAFE]);
  try {
    const media = [{ kind: 'ai', prompt: 'una cafetería llena', query: 'busy cafe people' }];
    const rp = (await run(app, { finishPreset: 'social_pro' }, media)).result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.equal(rp.requested, 'ai');
    assert.match(rp.credit, /AutorCafe/);
    assert.ok(rp.fallbackReason, 'explica por qué no se usó la IA');
    // Sin el acabado: la toma del Director (trae búsqueda) también sigue por archivo; una pedida a mano sin búsqueda, tarjeta con el motivo.
    assert.equal((await run(app, {}, media)).result.sceneSources[0].used, 'stock_photo');
    assert.equal((await run(app, {}, [{ kind: 'ai', prompt: 'una cafetería llena' }])).result.sceneSources[0].used, 'text');
  } finally { await cleanup(app, dir); }
});

// --- Tarea 2: elegir el clip mirándolo (visión simulada; ninguna red) ---
const water = (id: string, title: string, author: string) => ({ ...item(id, title, author), previewUrl: `https://images.pexels.com/prev-${id}.png` });
const DOG = water('dog', 'Dog drinking water from a bowl', 'AutorPerro');
const FISH = water('fish', 'Fish drinking water aquarium glass', 'AutorAcuario');
const GLASS = water('glass', 'Person drinking glass of water on a table', 'AutorVaso');
const POUR = water('pour', 'Water pouring into a glass close up', 'AutorChorro');
const Q = ['dog bowl drinking water', 'person drinking glass of water', 'close up water glass'];
const BY_QUERY: Record<string, unknown[]> = { [Q[0]]: [DOG, FISH], [Q[1]]: [GLASS, POUR], [Q[2]]: [POUR, GLASS] };
const byQuery = (q: string) => BY_QUERY[q] ?? [];
const WATER_SCRIPT = 'Bebe primero un vaso grande de agua.';
const waterMedia = [{ kind: 'stock', query: Q[0], queries: Q }];
type VisionCall = { providers?: string[]; labels: string[] };
function visionLlm(answers: Array<Record<string, unknown> | null>, calls: VisionCall[]): AgentLlm {
  return {
    available: () => true,
    vision: () => true,
    canUse: (provider: string, withImages: boolean) => provider === 'gemini' && withImages,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: Array<{ label: string }>; providers?: string[] }) {
      // Solo cuentan las llamadas del selector visual (paneles, Gemini); el Inspector y la preflight quedan fuera.
      if (!p.providers?.includes('gemini') || !(p.images ?? []).every((im) => /^panel \d$/.test(im.label))) return null;
      const i = calls.length;
      calls.push({ providers: p.providers, labels: (p.images ?? []).map((im) => im.label) });
      const a = answers[Math.min(i, answers.length - 1)];
      if (a === null) return null;
      const data = p.validate(a);
      return data === null ? null : { data, meta: { provider: 'gemini', model: 'm', ms: 1, repaired: false } };
    },
  };
}

test('social_pro + visión: rechaza el perro bebiendo, acepta el vaso de agua de la segunda búsqueda', { skip: SKIP, timeout: 300_000 }, async () => {
  const calls: VisionCall[] = [];
  const searches: Array<{ query: string; type: string }> = [];
  setAgentLlmForTests(visionLlm([{ best: 0, score: 90, reason: 'un perro, no una persona' }, { best: 1, score: 85, reason: 'persona bebiendo un vaso de agua' }], calls));
  const { app, dir } = await setup(byQuery, searches);
  try {
    const rp = (await run(app, { finishPreset: 'social_pro' }, waterMedia, WATER_SCRIPT)).result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.match(rp.credit, /AutorVaso/);
    assert.doesNotMatch(String(rp.credit), /relevancia baja/);
    assert.deepEqual(rp.visualPick, { score: 85, reason: 'persona bebiendo un vaso de agua', query: Q[1] });
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.providers?.length === 1 && c.providers[0] === 'gemini'));
    assert.deepEqual(calls[0].labels, ['panel 1', 'panel 2']);
    // La tercera búsqueda no se hace si la segunda ya dio algo aceptable.
    assert.ok(!searches.some((s) => s.query === Q[2]), JSON.stringify(searches));
  } finally { await cleanup(app, dir); }
});

test('social_pro + visión que rechaza las tres búsquedas: orden de hoy con nota «relevancia baja»', { skip: SKIP, timeout: 300_000 }, async () => {
  const calls: VisionCall[] = [];
  setAgentLlmForTests(visionLlm([{ best: 0, score: 90, reason: 'ninguno cuenta la frase' }], calls));
  const { app, dir } = await setup(byQuery);
  try {
    const rp = (await run(app, { finishPreset: 'social_pro' }, waterMedia, WATER_SCRIPT)).result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.match(rp.credit, /relevancia baja/);
    assert.match(rp.credit, /AutorPerro/);
    assert.equal(rp.visualPick, undefined);
    assert.equal(calls.length, 2, 'la tercera búsqueda solo trae clips ya rechazados: no se vuelve a preguntar');
  } finally { await cleanup(app, dir); }
});

test('social_pro sin visión: el resultado de hoy y una sola búsqueda (no se buscan las otras dos)', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const searches: Array<{ query: string; type: string }> = [];
  const { app, dir } = await setup(byQuery, searches);
  try {
    const rp = (await run(app, { finishPreset: 'social_pro' }, waterMedia, WATER_SCRIPT)).result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.match(rp.credit, /AutorPerro/);
    assert.equal(rp.visualPick, undefined);
    assert.ok(searches.every((s) => s.query === Q[0] || s.query === WATER_SCRIPT.replace(/\.$/, '') || s.query === WATER_SCRIPT), JSON.stringify(searches));
    assert.ok(!searches.some((s) => s.query === Q[1] || s.query === Q[2]));
  } finally { await cleanup(app, dir); }
});

test('sin finishPreset: 0 llamadas de visión aunque haya Gemini', { skip: SKIP, timeout: 300_000 }, async () => {
  const calls: VisionCall[] = [];
  setAgentLlmForTests(visionLlm([{ best: 1, score: 99, reason: 'r' }], calls));
  const { app, dir } = await setup(byQuery);
  try {
    const rp = (await run(app, {}, waterMedia, WATER_SCRIPT)).result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.equal(rp.visualPick, undefined);
    assert.equal(calls.length, 0);
  } finally { await cleanup(app, dir); }
});

test('visión sin cupo (null): tras 2 respuestas null seguidas no se vuelve a llamar en ese vídeo y las escenas siguen', { skip: SKIP, timeout: 300_000 }, async () => {
  const calls: VisionCall[] = [];
  setAgentLlmForTests(visionLlm([null], calls));
  const { app, dir } = await setup(byQuery);
  try {
    const job = await run(app, { finishPreset: 'social_pro' }, [waterMedia[0], waterMedia[0], waterMedia[0]], 'Bebe primero un vaso grande de agua. Luego respira hondo. Después empieza el día.');
    const sources = job.result.sceneSources as Array<{ used: string; visualPick?: unknown }>;
    assert.equal(sources.length, 3);
    assert.ok(sources.every((s) => s.used === 'stock_photo' && s.visualPick === undefined), JSON.stringify(sources));
    assert.equal(calls.length, 2);
  } finally { await cleanup(app, dir); }
});

test('social_pro + visión: si rechaza los vídeos, mira las fotos antes de conformarse con un vídeo malo', { skip: SKIP, timeout: 300_000 }, async () => {
  const calls: VisionCall[] = [];
  const asVideo = (x: ReturnType<typeof water>) => ({ ...x, id: `v-${x.id}`, type: 'video', duration: 6, downloadUrl: x.downloadUrl.replace('.png', '.mp4') });
  setAgentLlmForTests(visionLlm([{ best: 0, score: 90, reason: 'animales' }, { best: 1, score: 88, reason: 'vaso de agua' }], calls));
  const { app, dir } = await setup([GLASS, POUR], undefined, [asVideo(DOG), asVideo(FISH)]);
  try {
    const rp = (await run(app, { finishPreset: 'social_pro' }, [{ kind: 'stock', query: 'glass of water' }], WATER_SCRIPT)).result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo', JSON.stringify(rp));
    assert.match(rp.credit, /AutorVaso|AutorChorro/);
    assert.doesNotMatch(rp.credit, /relevancia baja/);
    assert.equal(calls.length, 2);
  } finally { await cleanup(app, dir); }
});

test('social_pro + visión: la segunda búsqueda se puntúa con sus palabras y no vuelve a enseñar lo rechazado', { skip: SKIP, timeout: 300_000 }, async () => {
  const calls: VisionCall[] = [];
  const ALARM = water('alarm', 'Alarm clock ringing in bedroom', 'AutorReloj');
  const CHART = water('chart', 'Finance chart on screen', 'AutorGrafico');
  const CHART2 = water('chart2', 'Finance chart laptop', 'AutorGrafico2');
  const qs = ['finance chart', 'alarm clock bedroom'];
  setAgentLlmForTests(visionLlm([{ best: 0, score: 90, reason: 'gráficos' }, { best: 1, score: 80, reason: 'despertador' }], calls));
  const { app, dir } = await setup((q) => (q === qs[0] ? [CHART, CHART2] : q === qs[1] ? [CHART, ALARM] : []));
  try {
    const rp = (await run(app, { finishPreset: 'social_pro' }, [{ kind: 'stock', query: qs[0], queries: qs }], 'Tu cuerpo ya se activa al levantarte.')).result.sceneSources[0];
    assert.match(String(rp.credit), /AutorReloj/, JSON.stringify(rp));
    assert.doesNotMatch(rp.credit, /relevancia baja/);
    assert.equal(rp.visualPick.query, qs[1]);
    assert.deepEqual(calls[1].labels, ['panel 1'], 'solo se enseña lo nuevo');
  } finally { await cleanup(app, dir); }
});

test('social_pro: el motor IA gratuito solo se prueba en escenas clave, un motor que falla no se repite y los créditos vuelven', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  process.env.VF_AI_VIDEO_SCENES = '3'; // menos tomas que escenas: hay que elegir las clave
  let posts = 0;
  const srv = http.createServer((req, res) => { req.resume(); res.setHeader('content-type', 'application/json'); if (req.method === 'POST') { posts++; res.end('{"id":"trabajo1","status":"queued"}'); } else res.end('{"status":"failed","error":"simulado"}'); });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const { app, dir } = await setup([CAFE, item('cafe2', 'Coffee cup in a cafe', 'AutorTaza'), item('cafe3', 'People in cafe', 'AutorGente'), item('cafe4', 'Cafe table', 'AutorMesa')], undefined, [], { REMOTE_GPU_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, REMOTE_GPU_MODEL: 'wan-2.2' });
  const credits = async () => (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account.creditsUsed as number;
  try {
    const before = await credits();
    const media = Array.from({ length: 5 }, () => ({ kind: 'ai', prompt: 'busy cafe', query: 'busy cafe people' }));
    const job = await run(app, { finishPreset: 'social_pro' }, media, 'Una cafetería llena de gente. El café sale caliente. La gente charla sin prisa. El camarero sonríe a todos. Vuelve mañana a primera hora.');
    const src = job.result.sceneSources as Array<{ used: string; fallbackReason?: string }>;
    assert.equal(src.length, 5);
    assert.ok(src.every((x) => x.used === 'stock_photo'), JSON.stringify(src));
    assert.match(String(src[1].fallbackReason), /reservado para las escenas clave/);
    assert.doesNotMatch(String(src[0].fallbackReason), /reservado/);
    assert.equal(posts, 1, 'el motor roto se prueba una sola vez en todo el vídeo');
    const per = loadGatewayConfig({ NODE_ENV: 'test' }).engines.render.creditCostGenerate;
    assert.equal((await credits()) - before, per, 'solo se cobra el vídeo: el intento IA fallido se devolvió');
  } finally { delete process.env.VF_AI_VIDEO_SCENES; srv.close(); await cleanup(app, dir); }
});

for (const sceneReview of [false, true]) test(`cupo de IA (${sceneReview ? 'con' : 'sin'} revisión): el archivo se queda real y solo gasta la escena que pide IA`, { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_leak_'));
  const png = path.join(dir, 'p.png');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:d=1', '-frames:v', '1', png]).status, 0);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, REMOTE_GPU_URL: 'http://127.0.0.1:9', REMOTE_GPU_MODEL: 'wan-2.2' }));
  const c = ctx as unknown as Record<string, Record<string, unknown>>;
  c.mediaEngine.search = async () => ({ cached: false, query: '', originalQuery: '', total: 1, sourcesQueried: ['sim'], items: [CAFE] });
  c.mediaEngine.fetchProxiedAsset = async () => ({ buffer: fs.readFileSync(png), contentType: 'image/png' });
  const asked: string[] = [];
  const models = c.renderEngine.listVideoModels as () => Array<Record<string, unknown>>;
  c.renderEngine.listVideoModels = () => [...models.call(ctx.renderEngine), { available: true, mode: 'image_to_video' }];
  // El motor simulado SÍ entrega la toma: así se vería el gasto de más (un motor que falla ya no se repite).
  const take = path.join(os.tmpdir(), 'viral-factory-uploads', 'up_00000000000000aa.mp4');
  fs.mkdirSync(path.dirname(take), { recursive: true });
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=5', '-pix_fmt', 'yuv420p', take]).status, 0);
  const original = (c.renderEngine.createVideoGenerationJob as (...a: unknown[]) => Promise<unknown>).bind(ctx.renderEngine);
  c.renderEngine.createVideoGenerationJob = async (licenseId: string, p: { prompt: string; provider?: string }, o: unknown) => {
    if (p.provider === 'ffmpeg_local') return original(licenseId, p, o);
    asked.push(p.prompt);
    const job = ctx.jobStore.create({ engine: 'render', kind: 'video_generation', provider: 'remote_gpu', licenseId } as never);
    ctx.jobStore.update(job.id, { status: 'completed', outputUrl: '/v1/media/uploads/up_00000000000000aa.mp4' });
    return { job: ctx.jobStore.get(job.id)!, idempotentHit: false };
  };
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: 'Una cafetería llena de gente a primera hora. La gente bebe café en una cafetería llena.', aspectRatio: '16:9', music: 'none', ...(sceneReview ? { sceneReview } : {}), sceneMedia: [{ kind: 'stock', query: 'busy cafe people' }, { kind: 'ai', prompt: 'busy cafe people' }] } });
    assert.equal(res.statusCode, 202, res.body);
    const id = res.json().job.id as string;
    const get = async () => (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
    let job = await get();
    for (let i = 0; i < 240 && !['completed', 'failed'].includes(job.status); i++) { await new Promise((r) => setTimeout(r, 1100)); job = await get(); }
    assert.equal(job.logs.some((l: string) => /Preflight/.test(l)), sceneReview, job.logs.join('\n'));
    assert.equal(asked.length, 1, `solo la escena que pide IA gasta una toma:\n${asked.join('\n')}`);
    assert.deepEqual(job.result.sceneSources.map((r: { used: string }) => r.used), ['stock_photo', 'ai']);
    const lines = (job.logs as string[]).filter((l) => /^Escena \d\/2:/.test(l));
    // Con revisión se busca antes el material real (sin gastar cupo) y la IA va después, a lo que falte.
    assert.match(lines[0], sceneReview ? /^Escena 1\/2/ : /^Escena 2\/2/, lines.join(' | '));
    assert.equal(asked.filter((p) => /enhanced and animated from/.test(p)).length, 0, asked.join('\n'));
  } finally { await cleanup(app, dir); }
});
