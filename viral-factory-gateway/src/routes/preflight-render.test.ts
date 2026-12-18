// finishPreset 'social_pro' en produce-local: stock por relevancia + preflight antes de exportar. Sin el preset, nada cambia.
// Stock y visión SIMULADOS (ninguna red); FFmpeg real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_preflight_render_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const SCRIPT = 'Una playa al atardecer con olas tranquilas.';
const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
process.env.VF_QC_CACHE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf_qcc_')), 'qc-cache.json');

type App = Awaited<ReturnType<typeof buildGatewayApp>>['app'];
const item = (id: string, title: string, author: string) => ({ id, source: 'simulado', type: 'photo', title, width: 1080, height: 1920, duration: 0, previewUrl: '', downloadUrl: `https://images.pexels.com/${id}.png`, proxyUrl: '', author, license: 'CC0 simulada' });
const NEON = item('neon', 'Neon sci-fi corridor', 'AutorNeon');
const BEACH1 = item('beach1', 'Beach sunset waves', 'AutorPlaya1');
const BEACH2 = item('beach2', 'Sunset over the beach', 'AutorPlaya2');

const noLlm: AgentLlm = { available: () => false, vision: () => false, async json() { return null; } };
/** Visión simulada: el primer fotograma que ve es off_topic, los siguientes bien. */
function firstOffTopicLlm(): AgentLlm & { calls: number } {
  const llm = {
    calls: 0, available: () => true, vision: () => true,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: Array<{ label: string }> }) {
      llm.calls++;
      const labels = (p.images ?? []).map((i) => Number(i.label.replace('escena ', '')));
      const bad = llm.calls === 1;
      const data = p.validate({ framesSeen: labels.length, frames: labels.map((scene) => (bad ? { scene, score: 8, issues: [{ kind: 'off_topic', severity: 'high', fix: 'change_route', detail: 'no es una playa' }] } : { scene, score: 90, issues: [] })) });
      return data === null ? null : { data, meta };
    },
  };
  return llm;
}

async function setup(items: unknown[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_pfr_'));
  const png = path.join(dir, 'p.png');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:d=1', '-frames:v', '1', png]).status, 0);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string; type: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: items.length, sourcesQueried: ['simulado'], items: p.type === 'photo' ? items : [] });
  (ctx.mediaEngine as unknown as { fetchProxiedAsset: unknown }).fetchProxiedAsset = async () => ({ buffer: fs.readFileSync(png), contentType: 'image/png' });
  return app;
}
async function run(app: App, extra: Record<string, unknown>, sceneMedia: unknown = [{ kind: 'stock', query: 'beach sunset waves' }]) {
  const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: SCRIPT, aspectRatio: '9:16', music: 'none', sceneMedia, ...extra } });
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
const eventsOf = (jobId: string) => [...(activityBus as unknown as { buffers: Map<string, Array<{ jobId?: string; stage?: string; agent?: string; state?: string; seq: number }>> }).buffers.values()].flat().filter((e) => e.jobId === jobId).sort((a, b) => a.seq - b.seq);

test('sin finishPreset: la escalera y el resultado no cambian (sin preflight, sin relevancia, lo fuera de tema se usa como siempre)', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const app = await setup([NEON]);
  try {
    const job = await run(app, {});
    assert.equal(job.result.sceneSources[0].used, 'stock_photo', JSON.stringify(job.result.sceneSources));
    assert.match(job.result.sceneSources[0].credit, /AutorNeon/);
    assert.equal('preflight' in job.result, false);
    assert.equal('relevance' in job.result.sceneSources[0], false);
    assert.deepEqual(eventsOf(job.id).filter((e) => e.agent === 'inspector'), []);
  } finally { setAgentLlmForTests(null); await app.close(); }
});

test("social_pro: elige el medio pertinente, guarda su puntuación y emite el inspector antes de terminar el render", { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  const app = await setup([NEON, BEACH1]);
  try {
    const job = await run(app, { finishPreset: 'social_pro' });
    const rp = job.result.sceneSources[0];
    assert.equal(rp.used, 'stock_photo');
    assert.match(rp.credit, /AutorPlaya1/);
    assert.ok(rp.relevance.score >= 35, JSON.stringify(rp.relevance));
    assert.equal(rp.relevance.title, 'Beach sunset waves');
    const pf = job.result.preflight;
    assert.equal(pf.scenes.length, 1);
    assert.deepEqual(Object.keys(pf.scenes[0]).filter((k) => ['scene', 'ok', 'reasons', 'score'].includes(k)).sort(), ['ok', 'reasons', 'scene', 'score']);
    assert.deepEqual(pf.retried, []);
    assert.equal(pf.usedAi, false);
    const ev = eventsOf(job.id);
    const insp = ev.filter((e) => e.agent === 'inspector' && e.stage === 'inspector');
    assert.ok(insp.length >= 2 && insp[0].state === 'working', JSON.stringify(insp));
    const renderDone = ev.find((e) => e.stage === 'render' && e.state === 'done');
    assert.ok(renderDone && insp.every((e) => e.seq < renderDone.seq), 'la preflight termina antes de que el render dé por hecho el vídeo');
    // Orden de etapas: inspector working → inspector done/rules → render working (exportando) → render done.
    const seq = ev.filter((e) => (e.agent === 'inspector' || e.stage === 'render')).map((e) => `${e.agent === 'inspector' ? 'inspector' : 'render'}:${e.state}`);
    const firstInspDone = seq.findIndex((x) => x === 'inspector:done' || x === 'inspector:rules');
    assert.equal(seq[0], 'render:working');
    assert.equal(seq[1], 'inspector:working');
    assert.ok(firstInspDone > 1, seq.join(' > '));
    assert.equal(seq[firstInspDone + 1], 'render:working', 'tras la preflight el render vuelve a figurar activo');
    assert.equal(seq[seq.length - 1], 'render:done');
  } finally { setAgentLlmForTests(null); await app.close(); }
});

test('social_pro: si todo el stock está fuera de tema (y ni como respaldo ≥ 20) se descarta y baja a la tarjeta con el motivo', { skip: SKIP, timeout: 300_000 }, async () => {
  setAgentLlmForTests(noLlm);
  // Apaisado y pequeño: sin palabras en común puntúa < 20, así que ni el respaldo de «relevancia baja» lo admite.
  const app = await setup([{ ...NEON, width: 640, height: 360 }]);
  try {
    const job = await run(app, { finishPreset: 'social_pro' });
    const rp = job.result.sceneSources[0];
    assert.equal(rp.used, 'text', JSON.stringify(rp));
    assert.ok(job.result.preflight, 'la preflight también corre con tarjetas');
  } finally { setAgentLlmForTests(null); await app.close(); }
});

test('social_pro: la visión rechaza el primer medio, se re-resuelve UNA vez con el siguiente candidato', { skip: SKIP, timeout: 300_000 }, async () => {
  const llm = firstOffTopicLlm();
  setAgentLlmForTests(llm);
  const app = await setup([BEACH1, BEACH2]);
  try {
    const job = await run(app, { finishPreset: 'social_pro' });
    const pf = job.result.preflight;
    assert.deepEqual(pf.retried, [0], JSON.stringify(pf));
    assert.equal(pf.usedAi, true);
    assert.equal(pf.scenes[0].ok, true);
    const rp = job.result.sceneSources[0];
    assert.match(rp.credit, /AutorPlaya2/, 'el reemplazo es el siguiente candidato');
    assert.equal(llm.calls, 2, 'una llamada por el original y otra por el reemplazo');
  } finally { setAgentLlmForTests(null); await app.close(); }
});

test('social_pro: con el plazo vencido el export no cambia y el inspector no emite nada tras «Exportando…»', { skip: SKIP, timeout: 300_000 }, async () => {
  const slow: AgentLlm = {
    available: () => true, vision: () => true,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: Array<{ label: string }> }) {
      await new Promise((r) => setTimeout(r, 2500));
      const labels = (p.images ?? []).map((i) => Number(i.label.replace('escena ', '')));
      const data = p.validate({ framesSeen: labels.length, frames: labels.map((scene) => ({ scene, score: 5, issues: [{ kind: 'off_topic', severity: 'high', fix: 'none', detail: 'x' }] })) });
      return data === null ? null : { data, meta };
    },
  };
  setAgentLlmForTests(slow);
  process.env.VF_PREFLIGHT_DEADLINE_MS = '300';
  const app = await setup([BEACH1, BEACH2]);
  try {
    const job = await run(app, { finishPreset: 'social_pro' });
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal('preflight' in job.result, false, 'sin preflight: se exportó sin ella');
    assert.match(job.result.sceneSources[0].credit, /AutorPlaya1/, 'el medio original no fue reemplazado por una preflight tardía');
    const ev = eventsOf(job.id);
    const exporting = ev.filter((e) => e.stage === 'render' && e.state === 'working').pop();
    assert.ok(exporting);
    assert.deepEqual(ev.filter((e) => e.agent === 'inspector' && e.seq > exporting.seq), []);
    // el aviso del plazo agotado sí sale (antes de «Exportando…»): la bandera de aborto ya no lo silencia
    const timeoutMsg = ev.filter((e) => e.agent === 'inspector' && e.state === 'error' && /plazo agotado/i.test(String((e as { text?: string }).text)));
    assert.equal(timeoutMsg.length, 1, JSON.stringify(ev.filter((e) => e.agent === 'inspector')));
    assert.ok(timeoutMsg[0].seq < exporting.seq);
  } finally { delete process.env.VF_PREFLIGHT_DEADLINE_MS; setAgentLlmForTests(null); await app.close(); }
});
