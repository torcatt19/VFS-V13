import test from 'node:test';
import assert from 'node:assert/strict';
import { runDirectorAgent, directorPlanToBody, type DirectorPlanV2 } from './director-agent.js';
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
const caps = { aiVideo: true, aiImage: true, stock: true, stickman: true };
const base = (over: Record<string, unknown> = {}) => ({
  sceneTexts: ['a', 'b', 'c', 'd'], purpose: 'viral' as const, platform: 'vertical', caps, attempt: 1, radarBlock: '', character: true, ...over,
});
const sc = (over: Record<string, unknown> = {}) => ({ route: 'stock', visualPrompt: 'p', stockQuery: 'q', motion: 'zoom_in', transition: 'cut', characterBeat: 'none', why: 'w', ...over });

test('plan valido -> source ai con meta', async () => {
  const plan = await runDirectorAgent(fakeLlm({ scenes: [sc(), sc(), sc(), sc()], style: 's', hookTreatment: 'h', pacing: 'fast' }), base());
  assert.equal(plan?.source, 'ai');
  assert.equal(plan?.scenes.length, 4);
  assert.equal(plan?.pacing, 'fast');
  assert.deepEqual(plan?.meta, meta);
});

test('3 escenas para 4 textos -> 4, la ultima auto', async () => {
  const plan = await runDirectorAgent(fakeLlm({ scenes: [sc(), sc(), sc()] }), base());
  assert.equal(plan?.scenes.length, 4);
  assert.equal(plan?.scenes[3].route, 'auto');
  assert.equal(plan?.scenes[3].characterBeat, 'none');
  assert.equal(plan?.scenes[3].transition, 'whip');
});

test('escenas de mas se recortan', async () => {
  const plan = await runDirectorAgent(fakeLlm({ scenes: Array.from({ length: 7 }, () => sc()) }), base());
  assert.equal(plan?.scenes.length, 4);
});

test('route ai sin aiVideo cae a ai_image; sin imagen a stock; sin stock a text', async () => {
  const raw = { scenes: [sc({ route: 'ai' })] };
  const one = (c: object) => runDirectorAgent(fakeLlm(raw), base({ sceneTexts: ['a'], caps: c }));
  assert.equal((await one({ aiVideo: false, aiImage: true, stock: true }))?.scenes[0].route, 'ai_image');
  assert.equal((await one({ aiVideo: false, aiImage: false, stock: true }))?.scenes[0].route, 'stock');
  assert.equal((await one({ aiVideo: false, aiImage: false, stock: false }))?.scenes[0].route, 'text');
});

test('intento 3 no permite ai/ai_image/stock; intento 2 no permite ai', async () => {
  const raw = { scenes: [sc({ route: 'ai' }), sc({ route: 'ai_image' }), sc({ route: 'stock' })] };
  const p3 = await runDirectorAgent(fakeLlm(raw), base({ sceneTexts: ['a', 'b', 'c'], attempt: 3 }));
  assert.deepEqual(p3?.scenes.map((s) => s.route), ['text', 'text', 'text']);
  const p2 = await runDirectorAgent(fakeLlm(raw), base({ sceneTexts: ['a', 'b', 'c'], attempt: 2 }));
  assert.deepEqual(p2?.scenes.map((s) => s.route), ['stock', 'stock', 'stock']);
});

test('llm null -> null; basura -> null', async () => {
  assert.equal(await runDirectorAgent(fakeLlm(null), base()), null);
  assert.equal(await runDirectorAgent(fakeLlm({ nada: 1 }), base()), null);
});

test('limites de texto y characterBeat espaciado', async () => {
  const long = 'x'.repeat(900);
  const raw = { scenes: [sc({ visualPrompt: long, stockQuery: long, characterBeat: 'enter' }), sc({ characterBeat: 'walk_across' }), sc({ characterBeat: 'pause_side' }), sc({ characterBeat: 'enter' })] };
  const plan = await runDirectorAgent(fakeLlm(raw), base());
  assert.equal(plan?.scenes[0].visualPrompt.length, 400);
  assert.equal(plan?.scenes[0].stockQuery.length, 80);
  assert.deepEqual(plan?.scenes.map((s) => s.characterBeat), ['enter', 'none', 'pause_side', 'none']);
  const noChar = await runDirectorAgent(fakeLlm(raw), base({ character: false }));
  assert.ok(noChar?.scenes.every((s) => s.characterBeat === 'none'));
});

test('directorPlanToBody conserva variant y respeta image/video/stickman', async () => {
  const plan = (await runDirectorAgent(fakeLlm({ scenes: [sc({ route: 'ai', visualPrompt: 'vp' }), sc({ route: 'stock', stockQuery: 'sq' }), sc(), sc({ route: 'text' })] }), base())) as DirectorPlanV2;
  const current = { sceneMedia: [{ kind: 'auto' as const, variant: 2 }, { kind: 'image' as const, url: '/v1/media/uploads/a.png' }, { kind: 'stickman' as const }, { kind: 'stock' as const, variant: 3 }] };
  const body = directorPlanToBody(plan, current);
  assert.deepEqual(body.sceneMedia[0], { kind: 'ai', prompt: 'vp', variant: 2 });
  assert.deepEqual(body.sceneMedia[1], current.sceneMedia[1]);
  assert.deepEqual(body.sceneMedia[2], current.sceneMedia[2]);
  assert.equal(body.sceneMedia[3].kind, 'text');
  assert.equal(body.sceneMedia[3].variant, 3);
  assert.equal(body.sceneStyle.length, 4);
  assert.equal(body.sceneStyle[0].transition, 'cut');
  assert.equal(body.sceneMedia.every((m) => m.kind !== 'stickman' || m === current.sceneMedia[2]), true);
});

test('sceneTexts vacio -> null; motion/route no string se descartan', async () => {
  assert.equal(await runDirectorAgent(fakeLlm({ scenes: [sc()] }), base({ sceneTexts: [] })), null);
  const plan = await runDirectorAgent(fakeLlm({ scenes: [sc({ motion: ['static'], route: ['ai'] })] }), base({ sceneTexts: ['a'] }));
  assert.equal(plan?.scenes[0].motion, 'zoom_in');
  assert.equal(plan?.scenes[0].route, 'auto');
});

test('el prompt pide JSON y prohibe copiar el Radar', async () => {
  let seen = '';
  const llm: AgentLlm = { available: () => true, vision: () => false, async json(p) { seen = p.system + p.user; return null; } };
  await runDirectorAgent(llm, base({ radarBlock: 'ref' }));
  assert.match(seen, /JSON/);
  assert.match(seen, /No copies texto/);
  assert.match(seen, /ref/);
});
