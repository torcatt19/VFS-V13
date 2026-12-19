import test from 'node:test';
import assert from 'node:assert/strict';
import { runDirectorAgent, directorPlanToBody, type DirectorPlanV2 } from './director-agent.js';
import type { AgentLlm } from './types.js';
import { normalizeSceneMedia } from '../render/scene-media.js';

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
  // La búsqueda viaja también con la ruta IA: si el motor falla, la escena sigue por vídeo de archivo.
  assert.deepEqual(body.sceneMedia[0], { kind: 'ai', prompt: 'vp', query: 'q', queries: ['q'], variant: 2 });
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
  assert.equal(plan?.scenes[0].route, 'ai');
});

test('el prompt pide JSON y prohibe copiar el Radar', async () => {
  let seen = '';
  const llm: AgentLlm = { available: () => true, vision: () => false, async json(p) { seen = p.system + p.user; return null; } };
  await runDirectorAgent(llm, base({ radarBlock: 'ref' }));
  assert.match(seen, /JSON/);
  assert.match(seen, /No copies texto/);
  assert.match(seen, /ref/);
});

test('el Director puede pedir una escena dibujada a propósito (route text + drawing)', async () => {
  const fake = { available: () => true, vision: () => false, json: async ({ validate }: { validate: (r: unknown) => unknown }) => ({ data: validate({ scenes: [{ route: 'stock', drawing: 'network', stockQuery: 'playa' }, { route: 'text', drawing: 'growth' }, { route: 'text', drawing: 'inventado' }] }), meta: { provider: 'f', model: 'm', ms: 1, repaired: false } }) };
  const plan = await runDirectorAgent(fake as never, { sceneTexts: ['Una playa', 'Las ventas suben', 'Algo'], purpose: 'viral', platform: 'vertical', caps: { aiVideo: false, aiImage: false, stock: true, stickman: false }, attempt: 1, radarBlock: '', character: false });
  assert.ok(plan);
  const body = directorPlanToBody(plan!, { sceneMedia: [{ kind: 'auto' }, { kind: 'auto' }, { kind: 'auto' }] }, ['Una playa', 'Las ventas suben', 'Algo']);
  assert.equal(body.sceneMedia[0].kind, 'stock');
  assert.equal(body.sceneMedia[0].prompt, undefined);
  assert.equal(body.sceneMedia[1].prompt, '[dibujo:growth] Las ventas suben');
  assert.equal(body.sceneMedia[2].prompt, undefined);
});

test('topes de escenas dibujadas: máximo 2 maquetas 3D, nunca seguidas, y no más de un tercio dibujadas aunque la IA lo pida', async () => {
  const bl = { environment: 'city', camera: 'wide', lighting: 'daylight', animation: 'none', style: 'cinematic', objects: [] };
  const caps = { aiVideo: false, aiImage: true, stock: true, blender: true };
  const texts = Array.from({ length: 6 }, (_, i) => `Frase ${i}`);
  const all = (await runDirectorAgent(fakeLlm({ scenes: texts.map(() => sc({ route: 'blender', blenderScene: bl })) }), base({ sceneTexts: texts, caps }))) as DirectorPlanV2;
  assert.deepEqual(all.scenes.map((s) => s.route), ['auto', 'blender', 'auto', 'blender', 'auto', 'auto'], 'la escena 1 nunca es un dibujo');
  assert.ok(all.scenes.every((s) => s.route === 'blender' || !s.blenderScene));
  const drawn = (await runDirectorAgent(fakeLlm({ scenes: texts.map(() => sc({ route: 'text', drawing: 'growth' })) }), base({ sceneTexts: texts, caps }))) as DirectorPlanV2;
  assert.equal(drawn.scenes.filter((s) => s.route === 'text').length, 2);
  // Sin stock ni IA no hay alternativa: se respetan.
  const none = (await runDirectorAgent(fakeLlm({ scenes: texts.map(() => sc({ route: 'text' })) }), base({ sceneTexts: texts, caps: { aiVideo: false, aiImage: false, stock: false } }))) as DirectorPlanV2;
  assert.ok(none.scenes.every((s) => s.route === 'text'));
});

test('stockQueries: se recorta a 3, quita vacias y duplicadas, y la primera es stockQuery', async () => {
  const plan = (await runDirectorAgent(fakeLlm({ scenes: [
    sc({ stockQuery: 'glass of water', stockQueries: ['  ', 'Glass of Water', 'person drinking water', 'close up water pour', 'extra fourth', 5, null] }),
    sc({ stockQuery: 'a', stockQueries: [] }),
    sc({ stockQuery: 'b', stockQueries: 'no es lista' }),
    sc({ stockQuery: 'c' }),
  ] }), base())) as DirectorPlanV2;
  assert.deepEqual(plan.scenes[0].stockQueries, ['glass of water', 'person drinking water', 'close up water pour']);
  assert.deepEqual(plan.scenes[1].stockQueries, ['a']);
  assert.deepEqual(plan.scenes[2].stockQueries, ['b']);
  assert.deepEqual(plan.scenes[3].stockQueries, ['c']);
});

test('stockQueries sin stockQuery: la primera lista pasa a ser stockQuery; sin nada, lista vacia', async () => {
  const plan = (await runDirectorAgent(fakeLlm({ scenes: [sc({ stockQuery: '', stockQueries: ['x y', 'z w'] }), sc({ stockQuery: '' }), sc(), sc()] }), base())) as DirectorPlanV2;
  assert.equal(plan.scenes[0].stockQuery, 'x y');
  assert.deepEqual(plan.scenes[0].stockQueries, ['x y', 'z w']);
  assert.deepEqual(plan.scenes[1].stockQueries, []);
});

test('directorPlanToBody lleva queries (y query = la primera) a sceneMedia', async () => {
  const plan = (await runDirectorAgent(fakeLlm({ scenes: [
    sc({ stockQuery: 'q1', stockQueries: ['q1', 'q2', 'q3'] }),
    sc({ route: 'auto', stockQuery: 'solo', stockQueries: ['solo'] }),
    sc({ route: 'text' }), sc(),
  ] }), base())) as DirectorPlanV2;
  const { sceneMedia } = directorPlanToBody(plan, { sceneMedia: [] });
  assert.equal(sceneMedia[0].query, 'q1');
  assert.deepEqual(sceneMedia[0].queries, ['q1', 'q2', 'q3']);
  assert.deepEqual(sceneMedia[1].queries, ['solo']);
  assert.equal(sceneMedia[2].queries, undefined);
});

test('la escena 1 nunca es un dibujo si hay recursos reales', async () => {
  const fake = { available: () => true, vision: () => false, json: async ({ validate }: { validate: (r: unknown) => unknown }) => ({ data: validate({ scenes: [{ route: 'text', drawing: 'stickman_think' }, { route: 'text', drawing: 'growth' }, { route: 'stock' }] }), meta: { provider: 'f', model: 'm', ms: 1, repaired: false } }) };
  const ask = (stock: boolean) => runDirectorAgent(fake as never, { sceneTexts: ['a', 'b', 'c'], purpose: 'viral', platform: 'vertical', caps: { aiVideo: false, aiImage: false, stock, stickman: false }, attempt: 1, radarBlock: '', character: false });
  assert.deepEqual((await ask(true))?.scenes.map((s) => s.route), ['auto', 'text', 'stock']);
  assert.equal((await ask(false))?.scenes[0].route, 'text', 'sin recursos reales se respeta');
});

test('personajes que se repiten: misma descripción en todas sus escenas y vídeo IA si lo hay', async () => {
  const look = 'elderly man with a long white beard, navy wool coat, yellow rain hat';
  const raw = { characters: [{ id: 'Farero', look: `${look}.` }, { id: 'extra', look: 'tall woman in a red dress' }], scenes: [
    { route: 'stock', visualPrompt: 'climbs a spiral staircase', cast: ['farero'] },
    { route: 'stock', visualPrompt: 'waves crash on rocks', cast: [] },
    { route: 'text', drawing: 'growth', visualPrompt: 'lights the beacon', cast: ['farero', 'extra', 'nadie'] },
  ] };
  const ask = (aiVideo: boolean) => runDirectorAgent(fakeLlm(raw), base({ sceneTexts: ['a', 'b', 'c'], caps: { aiVideo, aiImage: true, stock: true } })) as Promise<DirectorPlanV2>;
  const plan = await ask(true);
  assert.deepEqual(plan.scenes.map((s) => s.route), ['ai', 'stock', 'ai']);
  assert.equal(plan.scenes[0].visualPrompt, `${look}. climbs a spiral staircase`);
  assert.equal(plan.scenes[1].visualPrompt, 'waves crash on rocks');
  assert.equal(plan.scenes[2].visualPrompt, `${look}. lights the beacon`, 'quien sale una sola vez no se añade');
  assert.deepEqual((await ask(false)).scenes.map((s) => s.route), ['stock', 'stock', 'text'], 'sin motor de vídeo IA no se fuerza');
});

test('vídeo IA como motor principal, sin quitar sitio a los apoyos elegidos a propósito', async () => {
  const scenes = [{ route: 'stock', visualPrompt: 'a' }, { route: 'auto', visualPrompt: 'b' }, { route: 'ai_image', visualPrompt: 'c' }, { route: 'text', drawing: 'growth', visualPrompt: 'd' }];
  const caps = { aiVideo: true, aiImage: true, stock: true };
  const texts = ['1', '2', '3', '4'];
  const plan = await runDirectorAgent(fakeLlm({ scenes }), base({ sceneTexts: texts, caps })) as DirectorPlanV2;
  assert.deepEqual(plan.scenes.map((s) => s.route), ['stock', 'ai', 'ai', 'text']);
  const allStock = await runDirectorAgent(fakeLlm({ scenes: texts.map((v) => ({ route: 'stock', visualPrompt: v })) }), base({ sceneTexts: texts, caps })) as DirectorPlanV2;
  assert.deepEqual(allStock.scenes.map((s) => s.route), ['ai', 'stock', 'stock', 'stock'], 'como mínimo el gancho');
  const noAi = await runDirectorAgent(fakeLlm({ scenes }), base({ sceneTexts: texts, caps: { ...caps, aiVideo: false } })) as DirectorPlanV2;
  assert.ok(noAi.scenes.every((s) => s.route !== 'ai'), 'sin motor, cuentan la historia los apoyos');
});

test('la ficha de personajes viaja del plan a la producción', async () => {
  const look = 'small rusty robot with round glowing blue eyes';
  const raw = { characters: [{ id: 'robot', look }], scenes: [{ route: 'ai', visualPrompt: 'sits', cast: ['robot'] }, { route: 'ai', visualPrompt: 'stands', cast: ['robot'] }] };
  const plan = await runDirectorAgent(fakeLlm(raw), base({ sceneTexts: ['a', 'b'], caps: { aiVideo: true, aiImage: true, stock: true } })) as DirectorPlanV2;
  const { sceneMedia } = directorPlanToBody(plan, { sceneMedia: [{ kind: 'auto' }, { kind: 'auto' }] });
  assert.deepEqual(normalizeSceneMedia(sceneMedia, 2).specs.map((s) => s.cast), [[{ id: 'robot', look }], [{ id: 'robot', look }]]);
});

test('otra época o mundo imaginado: nunca vídeo de archivo de hoy', async () => {
  const scenes = [{ route: 'ai', setting: 'past', visualPrompt: 'a' }, { route: 'stock', setting: 'past', visualPrompt: 'b' }, { route: 'stock', setting: 'today', visualPrompt: 'c' }, { route: 'text', drawing: 'growth', setting: 'concept', visualPrompt: 'd' }];
  const plan = await runDirectorAgent(fakeLlm({ scenes }), base({ sceneTexts: ['1', '2', '3', '4'], caps: { aiVideo: true, aiImage: true, stock: true } })) as DirectorPlanV2;
  assert.deepEqual(plan.scenes.map((s) => s.route), ['ai', 'ai', 'stock', 'text']);
  assert.equal(directorPlanToBody(plan, { sceneMedia: Array.from({ length: 4 }, () => ({ kind: 'auto' as const })) }).sceneMedia[2].prompt, 'c', 'el archivo lleva la descripción por si hay que rescatarlo');
});

const aiScenes = (n: number, setting: string, over: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => ({ route: 'ai', setting, visualPrompt: `plano ${i}`, stockQuery: `phone hand ${i}`, cast: ['joven'], ...over }));
const directed = async (scenes: unknown[], caps = { aiVideo: true, aiImage: true, stock: true }) => runDirectorAgent(fakeLlm({ characters: [{ id: 'joven', look: 'young man in a white t-shirt and blue jeans' }], scenes }), base({ sceneTexts: scenes.map((_, i) => `frase ${i}`), caps })) as Promise<DirectorPlanV2>;

test('variedad: un guion de hoy con protagonista en las 15 escenas no sale todo con IA', async () => {
  const plan = await directed(aiScenes(15, 'today'));
  const routes = plan.scenes.map((s) => s.route);
  assert.equal(routes.filter((r) => r === 'ai').length, 8);
  assert.equal(routes.filter((r) => r === 'stock').length, 7);
  assert.equal(routes[0], 'ai', 'el gancho sigue con el motor principal');
  assert.ok(!/stock,stock,stock/.test(routes.join()), `los apoyos se reparten: ${routes.join()}`);
  assert.ok(plan.scenes.every((s) => s.route !== 'stock' || !s.cast), 'el archivo no lleva ficha de personaje');
});

test('variedad: las cifras pasan antes a dibujo, y una historia de otra época conserva sus tomas', async () => {
  const mixed = await directed(aiScenes(6, 'today').map((s, i) => (i === 3 ? { ...s, setting: 'concept' } : s)));
  assert.equal(mixed.scenes[3].route, 'text');
  assert.equal(mixed.scenes.filter((s) => s.route === 'ai').length, 3);
  assert.ok((await directed(aiScenes(6, 'past'))).scenes.every((s) => s.route === 'ai'));
  const long = await directed(aiScenes(12, 'past'));
  assert.equal(long.scenes.filter((s) => s.route === 'ai').length, 8, 'nunca más del tope');
  assert.ok(long.scenes.every((s) => s.route === 'ai' || s.route === 'ai_image'), 'y jamás archivo de hoy');
});

test('continuidad: solo entre dos tomas IA seguidas, sin cadenas de tres', async () => {
  const plan = await directed(aiScenes(5, 'past', { continues: true }));
  assert.deepEqual(plan.scenes.map((s) => !!s.continues), [false, true, false, true, false]);
  const { sceneMedia } = directorPlanToBody(plan, { sceneMedia: plan.scenes.map(() => ({ kind: 'auto' as const })) });
  assert.deepEqual(normalizeSceneMedia(sceneMedia, 5).specs.map((s) => !!s.continues), [false, true, false, true, false]);
});
