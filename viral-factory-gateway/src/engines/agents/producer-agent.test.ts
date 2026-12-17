import test from 'node:test';
import assert from 'node:assert/strict';
import { runProducerAgent, rulesMix } from './producer-agent.js';
import type { AgentLlm } from './types.js';

const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
function fakeLlm(raw: unknown | null): AgentLlm {
  return {
    available: () => true,
    vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null }) {
      if (raw === null) return null;
      const data = p.validate(raw);
      return data === null ? null : { data, meta };
    },
  };
}
const input = (over: Record<string, unknown> = {}) => ({
  sceneTexts: ['a', 'b', 'c'], purpose: 'viral' as const, platform: 'vertical', userLocked: {}, voices: ['v1', 'v2'], musicMoods: ['energetic', 'calm'], character: true, ...over,
});

test('rulesMix(3) reproduce las reglas actuales', () => {
  const m = rulesMix(3);
  assert.deepEqual(m.sfxByScene, ['boom', 'none', 'pop']);
  assert.deepEqual(m.audioMix, { loudnessTarget: -16, musicDuckDb: 0 });
  assert.equal(m.musicVolume, 0.16);
  assert.equal(m.source, 'rules');
});

test('userLocked.voiceId gana al LLM', async () => {
  const mix = await runProducerAgent(fakeLlm({ voiceId: 'v2', voiceProvider: 'edge' }), input({ userLocked: { voiceId: 'x', music: 'calm' } }));
  assert.equal(mix?.voiceId, 'x');
  assert.equal(mix?.voiceProvider, undefined);
  assert.equal(mix?.music, 'calm');
  assert.equal(mix?.source, 'ai');
});

test('voz y musica desconocidas se descartan; validas se aceptan', async () => {
  const bad = await runProducerAgent(fakeLlm({ voiceId: 'zz', music: 'raro' }), input());
  assert.equal(bad?.voiceId, undefined);
  assert.equal(bad?.music, undefined);
  const ok = await runProducerAgent(fakeLlm({ voiceId: 'v1', music: 'calm' }), input());
  assert.equal(ok?.voiceId, 'v1');
  assert.equal(ok?.music, 'calm');
});

test('rangos: musicVolume 2 -> 0.35, loudness y duck acotados', async () => {
  const mix = await runProducerAgent(fakeLlm({ musicVolume: 2, audioMix: { loudnessTarget: -40, musicDuckDb: 5 } }), input());
  assert.equal(mix?.musicVolume, 0.35);
  assert.equal(mix?.audioMix.loudnessTarget, -20);
  assert.equal(mix?.audioMix.musicDuckDb, 0);
  const low = await runProducerAgent(fakeLlm({ musicVolume: 0, audioMix: { loudnessTarget: -5, musicDuckDb: -99 } }), input());
  assert.equal(low?.musicVolume, 0.05);
  assert.equal(low?.audioMix.loudnessTarget, -12);
  assert.equal(low?.audioMix.musicDuckDb, -18);
});

test('sfxByScene siempre tiene una entrada por escena', async () => {
  const mix = await runProducerAgent(fakeLlm({ sfxByScene: ['whoosh', 'nope'] }), input());
  assert.deepEqual(mix?.sfxByScene, ['whoosh', 'none', 'pop']);
});

test('llm null o basura -> null; sin personaje no hay characterMode', async () => {
  assert.equal(await runProducerAgent(fakeLlm(null), input()), null);
  assert.equal(await runProducerAgent(fakeLlm('texto'), input()), null);
  const m = await runProducerAgent(fakeLlm({ characterMode: 'walk_across' }), input({ character: false }));
  assert.equal(m?.characterMode, undefined);
  const m2 = await runProducerAgent(fakeLlm({ characterMode: 'walk_across' }), input());
  assert.equal(m2?.characterMode, 'walk_across');
});

test('null, vacio y booleanos cuentan como ausentes (defaults de rulesMix)', async () => {
  const mix = await runProducerAgent(fakeLlm({ musicVolume: null, voiceRate: '', audioMix: { loudnessTarget: true, musicDuckDb: null } }), input());
  assert.equal(mix?.musicVolume, 0.16);
  assert.equal(mix?.voiceRate, undefined);
  assert.deepEqual(mix?.audioMix, { loudnessTarget: -16, musicDuckDb: 0 });
});

test('el prompt pide JSON y prohibe copiar el Radar', async () => {
  let seen = '';
  const llm: AgentLlm = { available: () => true, vision: () => false, async json(p) { seen = p.system + p.user; return null; } };
  await runProducerAgent(llm, input());
  assert.match(seen, /JSON/);
  assert.match(seen, /No copies texto/);
});
