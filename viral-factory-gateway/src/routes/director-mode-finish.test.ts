// Modo director (produce-auto): con el acabado para redes elige los clips mirándolos; sin él, como siempre. Todo lo externo, simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import { parseStudioChoices, studioBody } from '../engines/render/director.js';
import type { AgentLlm } from '../engines/agents/types.js';

const TOKEN = 'vf_director_finish_tok';
const clip = (id: string, title: string) => ({ id, source: 'simulado', type: 'video', title, width: 1080, height: 1920, duration: 8, previewUrl: `https://images.pexels.com/${id}.jpg`, downloadUrl: `https://videos.pexels.com/${id}.mp4`, proxyUrl: '', author: 'a', license: 'CC0' });
const DOG = clip('dog', 'Dog drinking water bowl');
const GLASS = clip('glass', 'Person drinking glass water kitchen');
const LIE = clip('lie', 'La falsa plandemia water');

async function produce(extra: Record<string, unknown>, find?: (query: string) => unknown[], video?: 'ok' | 'falla') {
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, ...(video ? { REMOTE_GPU_URL: 'http://127.0.0.1:9', REMOTE_GPU_MODEL: 'wan-2.2' } : {}) }));
  const seen = { prompt: '', rate: undefined as unknown, project: undefined as Record<string, unknown> | undefined, looks: 0, takes: [] as Array<Record<string, unknown>>, credits: 0 };
  const c = ctx as unknown as Record<string, Record<string, unknown>>;
  c.aiEngine.complete = async (p: { prompt: string }) => { seen.prompt = p.prompt; return { provider: 'sim', model: 'm', text: '', parsedJson: { conceptTitle: 'Agua', scenes: [{ narration: extra.__long ? 'Bebe un vaso grande de agua. '.repeat(100) : 'Bebe un vaso grande de agua', visualPrompt: 'dog water bowl', visualQueries: ['person drinking glass water', 7, ''], videoPrompt: 'A woman drinks a glass of water in a bright kitchen, slow push in', durationSec: 4 }] } }; };
  c.mediaEngine.search = async (p: { query: string; type: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 1, sourcesQueried: ['sim'], items: find ? (p.type === 'video' ? find(p.query) : []) : p.type !== 'video' ? [] : /glass/.test(p.query) ? [GLASS] : [LIE, DOG] });
  c.renderEngine.synthesizeSceneBatch = async (p: { rate?: number; scenes: Array<{ id: string }> }) => { seen.rate = p.rate; return { provider: 'edge_tts', mimeType: 'audio/mpeg', audioUrl: '/v1/media/uploads/v.mp3', totalDurationSec: 3, totalDurationMs: 3000, sceneTimings: p.scenes.map((s) => ({ id: s.id, durationSec: 3 })), words: [] }; };
  c.renderEngine.createStudioExportJob = async (_l: string, project: Record<string, unknown>) => { seen.project = project; return { job: { id: 'j1', status: 'queued' }, idempotentHit: false }; };
  const jobStore = ctx.jobStore;
  c.renderEngine.createVideoGenerationJob = async (licenseId: string, p: Record<string, unknown>, o: { creditCost?: number }) => {
    seen.takes.push(p);
    const job = jobStore.create({ engine: 'render', kind: 'video_generation', provider: 'remote_gpu', model: 'm', licenseId, creditCost: o.creditCost } as never);
    jobStore.update(job.id, { status: 'processing' });
    return { job: jobStore.get(job.id)!, idempotentHit: false };
  };
  c.renderEngine.refreshJob = async (j: { id: string }) => jobStore.update(j.id, video === 'ok' ? { status: 'completed', outputUrl: '/v1/media/uploads/toma.mp4' } : { status: 'failed', error: 'sin cupo' });
  // La visión solo acepta el vaso; las miniaturas no hacen falta porque el selector real se prueba aparte.
  c.mediaEngine.fetchProxiedAsset = async () => { throw new Error('sin red'); };
  try {
    const used = async () => (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: { authorization: `Bearer ${TOKEN}` } })).json().account.creditsUsed as number;
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-auto', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, payload: { topic: 'Beber agua', aspectRatio: '9:16', ...extra } });
    assert.equal(res.statusCode, 202, res.body);
    seen.credits = await used();
    return { seen, scenes: res.json().scenes as Array<{ mediaUrl: string }> };
  } finally { setAgentLlmForTests(null); await app.close(); }
}

const llm = { available: () => true, vision: () => true, canUse: () => true, async json() { return null; } } as unknown as AgentLlm;

test('Modo director con acabado: pide búsquedas extra, voz ágil y exporta con social_pro; nunca usa un título prohibido', async () => {
  setAgentLlmForTests(llm);
  const { seen, scenes } = await produce({ finishPreset: 'social_pro' });
  assert.match(seen.prompt, /visualQueries/);
  assert.match(seen.prompt, /MISMO idioma que el Tema/);
  assert.equal(seen.rate, 1.08);
  assert.equal(seen.project?.finishPreset, 'social_pro');
  assert.equal(scenes.length, 1);
  assert.notEqual(scenes[0].mediaUrl, LIE.downloadUrl);
});

test('Modo director sin acabado o en horizontal: petición de siempre, salvo la lista prohibida', async () => {
  for (const extra of [{}, { finishPreset: 'social_pro', aspectRatio: '16:9' }]) {
    const { seen, scenes } = await produce(extra);
    assert.doesNotMatch(seen.prompt, /visualQueries/);
    assert.equal(seen.rate, undefined);
    assert.equal(seen.project?.finishPreset, undefined);
    assert.equal(scenes[0].mediaUrl, DOG.downloadUrl);
  }
});

test('Modo director: si una escena solo encuentra títulos prohibidos, usa un clip del tema en vez de tumbar el vídeo', async () => {
  for (const extra of [{}, { finishPreset: 'social_pro' }]) {
    const { scenes } = await produce(extra, (q) => (q === 'Beber agua' ? [LIE, GLASS] : [LIE]));
    assert.equal(scenes[0].mediaUrl, GLASS.downloadUrl);
  }
});

test('Modo director: el arranque es una toma de vídeo IA entera; si el motor falla, queda el clip de archivo y no se cobra la toma', async () => {
  setAgentLlmForTests(llm);
  const ok = await produce({ finishPreset: 'social_pro' }, undefined, 'ok');
  assert.equal(ok.seen.takes.length, 1);
  assert.match(String(ok.seen.takes[0].prompt), /drinks a glass of water/);
  assert.equal(ok.scenes[0].mediaUrl, '/v1/media/uploads/toma.mp4');
  assert.equal((ok.seen.project?.scenes as Array<{ continuous?: boolean }>)[0].continuous, true);
  setAgentLlmForTests(llm);
  const bad = await produce({ finishPreset: 'social_pro' }, undefined, 'falla');
  assert.equal(bad.seen.takes.length, 1);
  assert.notEqual(bad.scenes[0].mediaUrl, '/v1/media/uploads/toma.mp4');
  setAgentLlmForTests(llm);
  const none = await produce({ finishPreset: 'social_pro' });
  assert.equal(bad.seen.credits, none.seen.credits, 'la toma fallida no cuesta nada');
  assert.ok(ok.seen.credits > none.seen.credits);
  const plain = await produce({}, undefined, 'ok');
  assert.equal(plain.seen.takes.length, 0, 'sin el acabado, como siempre');
});

test('Modo director con agentes: el guion va al mismo equipo que el Modo fácil, respeta lo elegido y no cobra dos veces', async () => {
  setAgentLlmForTests(llm);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  const c = ctx as unknown as Record<string, Record<string, unknown>>;
  let scripts = 0;
  c.aiEngine.complete = async () => { scripts++; return { provider: 'sim', model: 'm', text: '', parsedJson: { conceptTitle: 'Agua', ctaScreenText: 'Síguenos', scenes: ['Bebe un vaso grande de agua al despertar', 'Tu cuerpo lo agradece durante todo el día'].map((narration) => ({ narration, visualPrompt: 'person drinking water' })) } }; };
  const bodies: Array<Record<string, any>> = [];
  let refuse = false;
  app.addHook('preHandler', async (req, reply) => {
    if (req.url !== '/v1/render/produce-local') return;
    bodies.push(req.body as Record<string, any>);
    if (refuse) return reply.code(400).send({ ok: false, error: 'no' });
    const job = ctx.jobStore.create({ engine: 'render', kind: 'composition_export', provider: 'ffmpeg_local', licenseId: ctx.auth.authenticateBearer(`Bearer ${TOKEN}`)!.licenseId } as never);
    return reply.code(202).send({ ok: true, job });
  });
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  const payload = { topic: 'Beber agua', category: 'tutoriales', aspectRatio: '9:16', finishPreset: 'social_pro', useAgents: true, voiceProvider: 'edge_tts', voiceId: 'es-MX-DaliaNeural', subtitleStyle: 'cinema', musicAudioUrl: 'music://dark-pulse', musicVolume: 0.1, watermarkEnabled: true, watermarkHandle: '@yo', watermarkPosition: 'bottom_left', idempotencyKey: 'misma-peticion-1' };
  try {
    const first = await app.inject({ method: 'POST', url: '/v1/render/produce-auto', headers, payload });
    assert.equal(first.statusCode, 202, first.body);
    const out = first.json();
    assert.ok(out.byAgents && out.job.id);
    const b = bodies[0];
    assert.match(b.script, /vaso grande de agua/);
    assert.equal(b.finishPreset, 'social_pro');
    assert.equal(b.voiceId, 'es-MX-DaliaNeural');
    assert.equal(b.voiceProvider, 'edge_tts');
    assert.equal(b.subtitleStyle, 'cinema');
    assert.equal(b.musicVolume, 0.1);
    assert.equal(b.musicAudioUrl, undefined, 'la pista sintética por defecto no bloquea la música real');
    assert.equal(b.watermarkHandle, '@yo');
    assert.equal(b.watermarkPosition, 'bottom_left');
    const again = await app.inject({ method: 'POST', url: '/v1/render/produce-auto', headers, payload });
    assert.equal(again.json().job.id, out.job.id);
    assert.equal(scripts, 1);
    assert.equal(bodies.length, 1);
    const used = (await app.inject({ method: 'GET', url: '/v1/account/usage', headers })).json().account.creditsUsed;
    assert.equal(used, ctx.config.engines.ai.creditCostComplete, 'aquí solo queda el guion: el resto lo cobra la producción');
  } finally { refuse = true; setAgentLlmForTests(null); await app.close(); }
});

test('Modo director con agentes: si el equipo no puede aceptar el guion, produce como siempre', async () => {
  setAgentLlmForTests(llm);
  // Un guion que no cabe en la producción compartida (2400 caracteres).
  const { seen, scenes } = await produce({ finishPreset: 'social_pro', useAgents: true, __long: true });
  assert.ok(seen.project);
  assert.equal(scenes.length, 1);
});

test('Lo elegido en el Modo director no enciende la voz ni la música apagadas, y lo inválido no viaja', () => {
  assert.deepEqual(parseStudioChoices({ voiceProvider: 'raro', musicAudioUrl: 'C:/secreto.mp3', musicVolume: 9 }), { musicVolume: 1 });
  assert.equal(parseStudioChoices('x'), undefined);
  assert.deepEqual(studioBody({ voiceId: 'v', musicVolume: 0.2, watermarkPosition: 'top_left' }, { voiceProvider: 'none', music: 'none' }), { watermarkPosition: 'top_left' });
});
