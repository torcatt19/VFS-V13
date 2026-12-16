import { buildBrief } from './director.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryboardPrompt, composeImagePrompt, fallbackStoryboard, parseStoryboard, planStoryboard } from './storyboard.js';
import { CloudflareImageGenerator, clampDim, normalizeImageModel } from './image-gen-cloudflare.js';

const lines = ['Más de la mitad de lo que estudias se borra en un día.', 'No es que tengas mala memoria.'];
const good = JSON.stringify({ style: 'cinematic photography, warm tungsten light, 35mm lens, teal and amber palette', subject: 'a young woman with a green notebook', shots: [
  { i: 0, prompt: 'A notebook whose handwritten pages dissolve into golden dust in the air above a wooden desk, warm lamp light', camera: 'push', stock: 'notebook desk' },
  { i: 1, prompt: 'A young woman looking calmly at her notebook with a hopeful smile, soft window light', camera: 'drift_left' } ] });

test('parseStoryboard valida el JSON y rechaza planes sin traducir o incompletos', () => {
  const ok = parseStoryboard('Aquí va: ' + good + ' fin', 2);
  assert.ok(ok); assert.equal(ok!.shots.length, 2); assert.equal(ok!.shots[1].camera, 'drift_left');
  assert.equal(parseStoryboard(good, 3), null);
  assert.equal(parseStoryboard('no json', 2), null);
  assert.equal(parseStoryboard(good.replace('A notebook whose', 'Un cuaderno cuyas páginas'), 2), null);
});

test('composeImagePrompt repite el estilo y el motivo en cada plano', () => {
  const sb = { ...parseStoryboard(good, 2)!, source: 'ia' as const };
  for (const i of [0, 1]) { const p = composeImagePrompt(sb, i); assert.match(p, /teal and amber/); assert.match(p, /green notebook/); assert.match(p, /no text/); }
});

test('fallbackStoryboard no pide desenfoque ni profundidad de campo corta', () => {
  const sb = fallbackStoryboard(['Una ciudad despierta bajo la lluvia', 'Hola']);
  assert.equal(sb.source, 'diccionario');
  for (const s of sb.shots) assert.doesNotMatch(s.prompt, /motion blur|shallow depth/i);
});

test('planStoryboard usa la IA y cae al diccionario si falla o no hay IA', async () => {
  const fake = (out: string | Error) => ({ remaining: () => 5, planningModel: 'm', generate: async () => { if (out instanceof Error) throw out; return out; } }) as never;
  assert.equal((await planStoryboard(fake(good), lines, 'viral')).source, 'ia');
  assert.equal((await planStoryboard(fake(new Error('x')), lines, 'viral')).source, 'diccionario');
  assert.equal((await planStoryboard(fake('basura'), lines, 'viral')).source, 'diccionario');
  assert.equal((await planStoryboard(null, lines, 'viral')).source, 'diccionario');
  assert.match(buildStoryboardPrompt(lines, 'viral').system, /9:16/);
});

test('imagen klein: multipart con ancho/alto y respaldo a schnell', async () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(2000, 7)]);
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push(`${String(url).split('/ai/run/')[1]}|${init.body instanceof FormData ? `form:${(init.body as FormData).get('width')}x${(init.body as FormData).get('height')}` : 'json'}`);
    if (String(url).includes('klein') && seen.length === 1) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ success: true, result: { image: jpg.toString('base64') } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const gen = CloudflareImageGenerator.fromConfig({ accountId: 'abcdefgh12', apiToken: 'tok', baseUrl: 'https://example.invalid', dailyImages: 5, imageModel: 'flux-2-klein-4b' })!;
    const a = await gen.generate('a red apple on a table', { width: 864, height: 1536 }); // klein falla 500 → schnell
    assert.equal(a.model, 'flux-1-schnell');
    const b = await gen.generate('a red apple on a table', { width: 864, height: 1536 });
    assert.equal(b.model, 'flux-2-klein-4b'); assert.equal(b.width, 864);
    assert.deepEqual(seen, ['@cf/black-forest-labs/flux-2-klein-4b|form:864x1536', '@cf/black-forest-labs/flux-1-schnell|json', '@cf/black-forest-labs/flux-2-klein-4b|form:864x1536']);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(clampDim(5000), 1920); assert.equal(clampDim(100), 256); assert.equal(normalizeImageModel('schnell'), 'flux-1-schnell');
});

test('Biblia Visual conserva setting y continuity (en español) y llega a buildBrief().body.sceneMedia', () => {
  const bible = JSON.stringify({
    style: 'macro cinematic photography, warm morning sunlight, 50mm macro lens',
    subject: 'a tiny person in a red hoodie, one centimeter tall',
    setting: 'cocina gigante con suelo de madera y sillas enormes',
    shots: [
      { i: 0, prompt: 'The tiny person in a red hoodie looks up in awe at a giant kitchen chair', continuity: 'de pie sobre el suelo de madera soleado', camera: 'push', stock: 'kitchen floor' },
      { i: 1, prompt: 'The tiny person dodges a massive falling sneaker near the chair leg', continuity: 'misma sudadera roja junto a la pata de la silla', camera: 'drift_right', stock: 'sneaker floor' },
    ],
  });
  const parsed = parseStoryboard(bible, 2)!;
  assert.ok(parsed);
  assert.match(parsed.setting || '', /cocina gigante/);
  const brief = buildBrief(
    { text: 'Despierto midiendo un centímetro en la cocina. Esquivo una zapatilla gigante junto a la silla.', purpose: 'historia', platform: 'vertical' },
    { aiVideo: false, aiImage: true, stock: true, stickman: true },
    1,
    { ...parsed, source: 'ia' }
  );
  const autoScene = brief.body.sceneMedia[1];
  assert.equal(autoScene?.kind, 'auto');
  assert.notEqual(autoScene && 'prefer' in autoScene ? autoScene.prefer : '', 'stickman');
  const p1 = autoScene && 'prompt' in autoScene ? autoScene.prompt || '' : '';
  assert.match(p1, /Setting: cocina gigante/);
  assert.match(p1, /Continuity: misma sudadera roja/);
  assert.match(p1, /Recurring element: a tiny person in a red hoodie/);
  assert.ok(fallbackStoryboard(['Hola mundo']).setting);
});

test('parseStoryboard y composeImagePrompt mantienen compatibilidad con storyboards antiguos sin setting ni continuity', () => {
  const legacy = JSON.stringify({
    style: 'cinematic photography, soft daylight, crisp detail',
    subject: 'a red paper boat',
    shots: [
      { i: 0, prompt: 'A red paper boat floats along a sunlit rain puddle in the street', camera: 'push', stock: 'paper boat' },
    ],
  });
  const parsed = parseStoryboard(legacy, 1)!;
  assert.ok(parsed);
  assert.equal(parsed.setting, undefined);
  assert.equal(parsed.shots[0].continuity, undefined);
  const prompt0 = composeImagePrompt({ ...parsed, source: 'ia' }, 0);
  assert.match(prompt0, /Recurring element: a red paper boat/);
  assert.doesNotMatch(prompt0, /undefined/);
});