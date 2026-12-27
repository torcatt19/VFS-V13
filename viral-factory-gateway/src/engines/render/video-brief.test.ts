import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefToScenes, completeVisuals, interpretBrief, judgeText, parseBrief, parseBriefScenes, parseLabeledBrief, validateBriefText } from './video-brief.js';
import { planLocalProduction } from './local-production.js';
import { normalizeSceneMedia } from './scene-media.js';
import type { AgentLlm } from '../agents/types.js';

const ORDER = 'Haz un vídeo de 20 segundos sobre un faro. Que se vea el mar de noche y luego un pescador subiendo. Que diga "Nadie sube al faro después de las tres". Tono de misterio y termina preguntando.';
const answer = {
  title: 'El faro', purpose: 'historia', format: 'vertical', durationSec: 20, voice: null, narrator: null, music: true, subtitleStyle: null, mood: 'dark_moody', cta: null, direction: 'Misterio, luz fría',
  scenes: [
    { say: 'Nadie sube al faro después de las tres', show: 'el mar de noche con un faro', queries: ['lighthouse night sea', 'night ocean'], prompt: 'a lighthouse over a dark sea', source: 'real' },
    { say: 'Un pescador lo intentó. Nunca explicó lo que vio.', show: 'un pescador sube la escalera', queries: ['man climbing stairs'], prompt: 'a fisherman climbing a spiral staircase', source: 'auto' },
    { say: '¿Tú subirías?', show: 'la puerta del faro entreabierta', queries: ['old door open'], prompt: 'a half-open door', source: 'ia' },
  ],
  notes: [],
};
const llm = (raw: unknown): AgentLlm => ({ available: () => true, vision: () => false, async json(p) { const d = p.validate(raw); return d ? { data: d, meta: { provider: 'x', model: 'x', ms: 1, repaired: false } } : null; } });

test('instrucciones libres: separa lo que se dice, lo que se ve y los ajustes', async () => {
  const b = (await interpretBrief(llm(answer), ORDER))!;
  assert.equal(b.source, 'ia');
  assert.deepEqual([b.purpose, b.platform, b.durationSec, b.visualMood, b.withMusic, b.voice, b.withVoice], ['historia', undefined, 20, 'dark_moody', undefined, undefined, undefined]);
  assert.equal(b.scenes[0].say, 'Nadie sube al faro después de las tres.');
  assert.match(b.notes.join(' '), /Pediste 20 s/);
});

test('solo cuentan los ajustes que la persona pidió', () => {
  const p = (text: string, extra: object = {}) => parseBrief({ ...answer, voice: 'masculina', subtitleStyle: 'gaming', music: false, narrator: true, cta: '¿Tú subirías?', ...extra }, text)!;
  const a = p('Vídeo de un faro, tono de misterio, sin música alegre');
  assert.deepEqual([a.platform, a.voice, a.subtitleStyle, a.withMusic, a.cta], [undefined, undefined, undefined, undefined, undefined], 'sin música ALEGRE no es sin música, y el cierre dicho no se repite');
  assert.deepEqual(a.scenes.map((s) => s.source), ['auto', 'auto', 'auto']);
  const b = p('Vídeo vertical con voz de hombre, imágenes reales y sin música.');
  assert.deepEqual([b.platform, b.voice, b.withMusic, b.scenes[0].source], ['vertical', 'masculina', false, 'real']);
  assert.match(p('Un personaje que me hable moviendo la boca').notes.join(' '), /moviendo la boca/);
  assert.match(p('Que diga «Esta frase no aparece en el plan»').notes.join(' '), /no quedó tal cual/);
});

test('cifras y promesas inventadas: se avisan, y las que dijo la persona no', () => {
  const plan = { ...answer, scenes: [{ say: 'Esta miel es 100% natural y sin aditivos.', show: 'x' }, { say: 'Te llega en 48 horas a casa.', show: 'y' }] };
  const n = parseBrief(plan, 'Vende mi miel, llega en 48 horas')!.notes.join(' ');
  assert.match(n, /100%.*sin aditivos/);
  assert.doesNotMatch(n, /48/);
});

test('«texto en pantalla» no se busca como imagen: queda el fondo', () => {
  const b = parseBrief({ ...answer, scenes: [{ say: 'Pídela ahora en mi tienda de siempre.', show: 'Texto en pantalla: «Pídela», fondo de una mesa con miel', queries: ['text screen'] }] }, 'Vende mi miel')!;
  assert.deepEqual([b.scenes[0].show, b.scenes[0].queries], ['una mesa con miel', undefined]);
});

test('una escena solo de letras exige que la persona la pidiera', () => {
  const scenes = [{ say: 'Pídela ahora en mi tienda de siempre.', show: 'Texto en pantalla: «Pídela», mientras se muestra el tarro de miel.', source: 'texto' }];
  const free = parseBrief({ ...answer, scenes }, 'Vende mi miel')!.scenes[0];
  assert.deepEqual([free.source, free.show], ['auto', 'el tarro de miel.']);
  assert.equal(parseBrief({ ...answer, scenes }, 'Vende mi miel y acaba con un texto grande')!.scenes[0].source, 'texto');
});

test('escenas de una palabra: comparten toma y se avisa de las imágenes que no salen', () => {
  const scenes = ['Uno.', 'Dos.', 'Tres.', 'Cuatro.'].map((say, i) => ({ say, show: `imagen ${'ABCD'[i]}`, source: 'auto' as const }));
  const r = briefToScenes(scenes);
  assert.equal(r.sceneOverrides.length + r.lost.length, 4);
  assert.equal(briefToScenes([{ say: 'Todos dormían en la casa.', show: 'casa', source: 'auto' }, { say: 'Nadie lo notó.', show: 'sombra', source: 'auto' }, { say: 'La puerta seguía abierta.', show: 'puerta', source: 'auto' }]).lost.length, 0);
  const b = parseBrief({ ...answer, scenes: [...scenes, { say: 'Y aquí termina la cuenta de hoy.', show: 'final' }] }, 'Cuenta hasta cuatro')!;
  assert.match(b.notes.join(' '), /Sin imagen propia: escenas? \d/);
});

test('duración: si se queda corto, pide una segunda vuelta y se queda con la mejor', async () => {
  const long = { ...answer, scenes: answer.scenes.map((s) => ({ ...s, say: `${s.say} Y allí arriba la luz se encendió sola mientras nadie miraba el mar` })) };
  let n = 0;
  const two: AgentLlm = { ...llm(null), async json(p) { const d = p.validate(n++ ? long : answer); return d ? { data: d, meta: { provider: 'x', model: 'x', ms: 1, repaired: false } } : null; } };
  const b = (await interpretBrief(two, ORDER))!;
  assert.equal(n, 2);
  assert.match(b.scenes[0].say, /se encendió sola/);
  assert.equal(b.notes.length, 0);
});

test('una orden colada en lo hablado invalida el plan, salvo que la persona la escribiera entre comillas', () => {
  const bad = { ...answer, scenes: [{ say: 'Mostrar un amanecer con primeros planos.', show: 'amanecer' }, ...answer.scenes] };
  assert.equal(parseBrief(bad, ORDER), null);
  assert.ok(parseBrief(bad, 'Que diga «Mostrar un amanecer con primeros planos.» y ya'));
});

test('cada imagen pedida llega a su escena aunque el montaje parta la frase en dos', () => {
  const scenes = parseBriefScenes(answer.scenes);
  const { text, sceneOverrides } = briefToScenes(scenes);
  const plan = planLocalProduction(text).scenes;
  assert.equal(sceneOverrides.length, plan.length);
  const at = (re: RegExp) => sceneOverrides[plan.findIndex((p) => re.test(p.text))]!;
  assert.deepEqual([at(/Nadie sube/).kind, at(/Nadie sube/).query], ['stock', 'lighthouse night sea']);
  assert.match(at(/lo intentó/).show!, /pescador/);
  assert.match(at(/Nunca explicó/).show!, /pescador/);
  assert.deepEqual([at(/lo intentó/).variant, at(/Nunca explicó/).variant], [undefined, 1], 'la misma imagen, otra toma');
  const norm = normalizeSceneMedia(sceneOverrides, plan.length);
  assert.deepEqual(norm.errors, []);
  assert.match(norm.specs[0].show!, /mar de noche/);
});

test('escenas: sin frase no hay escena, «texto» es tarjeta y sin imagen decide el Director', () => {
  const s = parseBriefScenes([{ say: 'Primera frase de la historia', show: '' }, { say: '', show: 'una luna llena' }, { say: 'Segunda frase con cifras', show: 'x', source: 'texto' }, { say: 'Tercera frase sin imagen alguna', source: 'inventado' }, null, 'x']);
  assert.deepEqual(s.map((x) => [x.show, x.source]), [['una luna llena', 'auto'], ['x', 'texto'], ['', 'auto']]);
  assert.deepEqual(briefToScenes(s).sceneOverrides.map((m) => m?.kind ?? null), ['auto', 'text', null]);
});

test('muchas escenas: nunca se descuadran', () => {
  const scenes = parseBriefScenes(Array.from({ length: 15 }, (_, i) => ({ say: `Frase número ${i} de prueba. Y otra más ${i} para partirla.`, show: `imagen ${i}` })));
  const { text, sceneOverrides } = briefToScenes(scenes);
  const plan = planLocalProduction(text).scenes;
  assert.equal(plan.length, sceneOverrides.length);
  plan.forEach((p, i) => assert.ok(p.text.includes(` ${sceneOverrides[i]!.show!.split(' ')[1]} `), `${p.text} | ${sceneOverrides[i]!.show}`));
});

test('sin IA: entiende las etiquetas, y sin ellas lo dice', async () => {
  const b = parseLabeledBrief('Tono: misterio\nEscena 1\nSe ve: un faro\nVoz: Nadie sube al faro.\nEscena 2: \nVoz: Yo subí una noche.\nSe ve: una escalera')!;
  assert.deepEqual(b.scenes.map((s) => [s.say, s.show]), [['Nadie sube al faro.', 'un faro'], ['Yo subí una noche.', 'una escalera']]);
  assert.match(b.direction!, /misterio/);
  assert.equal(await interpretBrief(null, ORDER), null);
  assert.equal(validateBriefText('corto').ok, false);
});

test('lo cambiado a mano se traduce, y lo demás no se toca', async () => {
  const scenes = parseBriefScenes([{ say: 'Una frase para probar', show: 'un gato dormido' }, answer.scenes[0]]);
  const out = await completeVisuals(llm({ items: [{ queries: ['sleeping cat'], prompt: 'a sleeping cat' }] }), scenes);
  assert.deepEqual([out[0].queries, out[0].show, out[1]], [['sleeping cat'], 'un gato dormido', scenes[1]]);
  assert.match(judgeText('Una frase', 'un gato'), /un gato/);
  assert.equal(judgeText('Una frase'), 'Una frase');
});
