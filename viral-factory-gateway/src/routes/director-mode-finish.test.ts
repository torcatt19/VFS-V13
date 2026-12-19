// Modo director (produce-auto): con el acabado para redes elige los clips mirándolos; sin él, como siempre. Todo lo externo, simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';

const TOKEN = 'vf_director_finish_tok';
const clip = (id: string, title: string) => ({ id, source: 'simulado', type: 'video', title, width: 1080, height: 1920, duration: 8, previewUrl: `https://images.pexels.com/${id}.jpg`, downloadUrl: `https://videos.pexels.com/${id}.mp4`, proxyUrl: '', author: 'a', license: 'CC0' });
const DOG = clip('dog', 'Dog drinking water bowl');
const GLASS = clip('glass', 'Person drinking glass water kitchen');
const LIE = clip('lie', 'La falsa plandemia water');

async function produce(extra: Record<string, unknown>, find?: (query: string) => unknown[]) {
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  const seen = { prompt: '', rate: undefined as unknown, project: undefined as Record<string, unknown> | undefined, looks: 0 };
  const c = ctx as unknown as Record<string, Record<string, unknown>>;
  c.aiEngine.complete = async (p: { prompt: string }) => { seen.prompt = p.prompt; return { provider: 'sim', model: 'm', text: '', parsedJson: { conceptTitle: 'Agua', scenes: [{ narration: 'Bebe un vaso grande de agua', visualPrompt: 'dog water bowl', visualQueries: ['person drinking glass water', 7, ''], durationSec: 4 }] } }; };
  c.mediaEngine.search = async (p: { query: string; type: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 1, sourcesQueried: ['sim'], items: find ? (p.type === 'video' ? find(p.query) : []) : p.type !== 'video' ? [] : /glass/.test(p.query) ? [GLASS] : [LIE, DOG] });
  c.renderEngine.synthesizeSceneBatch = async (p: { rate?: number; scenes: Array<{ id: string }> }) => { seen.rate = p.rate; return { provider: 'edge_tts', mimeType: 'audio/mpeg', audioUrl: '/v1/media/uploads/v.mp3', totalDurationSec: 3, totalDurationMs: 3000, sceneTimings: p.scenes.map((s) => ({ id: s.id, durationSec: 3 })), words: [] }; };
  c.renderEngine.createStudioExportJob = async (_l: string, project: Record<string, unknown>) => { seen.project = project; return { job: { id: 'j1', status: 'queued' }, idempotentHit: false }; };
  // La visión solo acepta el vaso; las miniaturas no hacen falta porque el selector real se prueba aparte.
  c.mediaEngine.fetchProxiedAsset = async () => { throw new Error('sin red'); };
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-auto', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, payload: { topic: 'Beber agua', aspectRatio: '9:16', ...extra } });
    assert.equal(res.statusCode, 202, res.body);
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
