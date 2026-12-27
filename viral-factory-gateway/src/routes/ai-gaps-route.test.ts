// La IA va donde no hay material real que cuente la frase, repartida por todo el vídeo. Motor, buscador y visión simulados; FFmpeg real.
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

const SKIP = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_ai_gaps_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const LINES = ['El anciano del pueblo camina solo.', 'La lluvia cae sobre la calle vacía.', 'Tres golpes suenan en la ventana.', 'Alguien espera sentado en la cama.'];
/** Nota que la visión da a los clips de cada frase: solo la lluvia tiene un vídeo real que convence. */
const SCORES = [90, 90, 10, 65];

for (const quota of [99, 2]) test(`IA donde falta material (${quota === 2 ? 'el cupo se acaba tras 2 tomas' : 'con cupo'})`, { skip: SKIP, timeout: 300_000 }, async () => {
  process.env.VF_QC_CACHE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf_qcg_')), 'qc-cache.json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_gaps_'));
  const mp4 = path.join(dir, 'c.mp4');
  const png = path.join(dir, 'p.png');
  // En grises: el verde del patrón lo toma la preflight por un croma y cambia el clip.
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=5,hue=s=0', '-pix_fmt', 'yuv420p', mp4]).status, 0);
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1', '-frames:v', '1', png]).status, 0);
  const stories: string[] = [];
  const llm: AgentLlm = {
    available: () => true, vision: () => true, canUse: (p, images) => p === 'gemini' && Boolean(images),
    async json<T>(p: { user: string; validate: (r: unknown) => T | null; images?: Array<{ label: string }> }) {
      if (!p.images?.length || !p.images.every((im) => /^panel \d$/.test(im.label))) return null;
      stories.push(p.user);
      const i = LINES.findIndex((l) => p.user.includes(`narración: «${l.slice(0, -1)}`));
      const data = p.validate({ best: 1, score: SCORES[i] ?? 0, reason: 'r' });
      return data === null ? null : { data, meta: { provider: 'gemini', model: 'm', ms: 1, repaired: false } };
    },
  } as AgentLlm;
  setAgentLlmForTests(llm);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, REMOTE_GPU_URL: 'http://127.0.0.1:9', REMOTE_GPU_MODEL: 'wan-2.2' }));
  const c = ctx as unknown as Record<string, Record<string, unknown>>;
  let n = 0;
  c.mediaEngine.search = async (p: { query: string; type: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 1, sourcesQueried: ['sim'], items: p.type === 'video' ? [{ id: `v${++n}`, source: 'simulado', type: 'video', title: `${p.query} clip`, width: 1920, height: 1080, duration: 8, previewUrl: `https://images.pexels.com/prev-${n}.png`, downloadUrl: `https://images.pexels.com/v${n}.mp4`, proxyUrl: '', author: 'AutorReal', license: 'CC0' }] : [] });
  c.mediaEngine.fetchProxiedAsset = async (u: string) => (u.endsWith('.mp4') ? { buffer: fs.readFileSync(mp4), contentType: 'video/mp4' } : { buffer: fs.readFileSync(png), contentType: 'image/png' });
  const take = path.join(os.tmpdir(), 'viral-factory-uploads', 'up_00000000000000bb.mp4');
  fs.mkdirSync(path.dirname(take), { recursive: true });
  fs.copyFileSync(mp4, take);
  const asked: string[] = [];
  const original = (c.renderEngine.createVideoGenerationJob as (...a: unknown[]) => Promise<unknown>).bind(ctx.renderEngine);
  c.renderEngine.createVideoGenerationJob = async (licenseId: string, p: { prompt: string; provider?: string }, o: unknown) => {
    if (p.provider === 'ffmpeg_local') return original(licenseId, p, o);
    if (asked.length >= quota) throw new Error('cupo agotado');
    asked.push(/toma(\d)/.exec(p.prompt)?.[1] ?? '?');
    const job = ctx.jobStore.create({ engine: 'render', kind: 'video_generation', provider: 'remote_gpu', licenseId } as never);
    ctx.jobStore.update(job.id, { status: 'completed', outputUrl: '/v1/media/uploads/up_00000000000000bb.mp4' });
    return { job: ctx.jobStore.get(job.id)!, idempotentHit: false };
  };
  try {
    const sceneMedia = [
      { kind: 'ai', prompt: 'toma1 old man walking', query: 'old man walking', cast: [{ id: 'anciano', look: 'old man with grey coat and white hair' }] },
      { kind: 'ai', prompt: 'toma2 rain street', query: 'rain empty street' },
      { kind: 'stock', prompt: 'toma3 window knock', query: 'window night' },
      { kind: 'ai', prompt: 'toma4 figure on bed', query: 'person sitting bed' },
    ];
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: LINES.join(' '), aspectRatio: '16:9', music: 'none', sceneReview: true, sceneMedia } });
    assert.equal(res.statusCode, 202, res.body);
    const get = async () => (await app.inject({ method: 'GET', url: `/v1/render/jobs/${res.json().job.id}`, headers: H })).json().job;
    let job = await get();
    for (let i = 0; i < 240 && !['completed', 'failed'].includes(job.status); i++) { await new Promise((r) => setTimeout(r, 1000)); job = await get(); }
    assert.equal(job.status, 'completed', `${job.error}\n${job.logs.join('\n')}`);
    const used = job.result.sceneSources.map((s: { used: string }) => s.used);
    const why = `${JSON.stringify(used)}\n${job.logs.join('\n')}`;
    assert.equal(used.length, 4, why);
    assert.equal(used[1], 'stock_video', `la lluvia ya existe en archivo: ${why}`);
    assert.equal(used[0], 'ai', why);
    assert.equal(used[3], 'ai', `el final tiene toma aunque el cupo sea corto: ${why}`);
    assert.equal(used[2], quota === 2 ? 'stock_video' : 'ai', why);
    assert.deepEqual(asked.slice(0, 3), quota === 2 ? ['1', '4'] : ['1', '4', '3'], why);
    assert.ok(stories.length && stories.every((u) => u.includes('Historia completa')), 'la visión recibe toda la historia');
  } finally { setAgentLlmForTests(null); await app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
