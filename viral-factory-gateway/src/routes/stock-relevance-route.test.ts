// Task 18b: relevancia del stock en el flujo real (produce-local). Stock simulado (ninguna red); FFmpeg real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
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

async function setup(items: unknown[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_srr_'));
  const png = path.join(dir, 'p.png');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:d=1', '-frames:v', '1', png]).status, 0);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string; type: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: items.length, sourcesQueried: ['simulado'], items: p.type === 'photo' ? items : [] });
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
    // Sin el acabado profesional, el comportamiento de siempre: tarjeta con el motivo.
    assert.equal((await run(app, {}, media)).result.sceneSources[0].used, 'text');
  } finally { await cleanup(app, dir); }
});
