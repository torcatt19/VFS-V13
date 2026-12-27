import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrief, naturalModality, planSceneMix } from './director.js';
import { sceneLadder } from './scene-media.js';

const ALL = { aiVideo: false, aiImage: true, stock: true };

test('Director Visual: cada plano recibe la modalidad que le va', () => {
  assert.equal(naturalModality('Una mujer camina por la ciudad al atardecer').prefer, 'stock');
  assert.equal(naturalModality('Imagina el futuro que sueñas y la energía de una idea').prefer, 'ai_image');
  assert.equal(naturalModality('El 80% de los clientes se van por esperar').prefer, 'text');
});

test('Director Visual (v14.3): sin porcentajes forzados; solo topes de cuota por vídeo', () => {
  const scenes = Array.from({ length: 10 }, (_, i) => ({ text: `La esperanza es una idea poderosa, parte ${i}` }));
  const mix = planSceneMix(scenes, ALL);
  assert.equal(mix.filter((m) => m.prefer === 'ai_image').length, 8); // tope de imágenes IA por vídeo
  assert.ok(mix.slice(8).every((m) => /tope de imágenes IA/.test(m.why)));
  const cards = planSceneMix(Array.from({ length: 10 }, () => ({ text: 'El 50% lo logra en 3 pasos' })), ALL);
  assert.ok(cards.every((m) => m.prefer === 'text'), 'las cifras se quedan como tarjeta');
});

test('Director Visual: respeta lo disponible y la escalera nunca pierde la escena', () => {
  assert.ok(planSceneMix([{ text: 'Imagina el futuro' }, { text: 'una idea' }, { text: 'magia' }], { aiVideo: false, aiImage: false, stock: true }).every((m) => m.prefer === 'stock'));
  assert.deepEqual(sceneLadder(ALL, 'stock'), ['stock', 'ai_image', 'text']);
  assert.deepEqual(sceneLadder(ALL, 'ai_image'), ['ai_image', 'stock', 'text']);
  assert.deepEqual(sceneLadder(ALL, 'text'), ['text']);
  assert.deepEqual(sceneLadder(ALL), ['stock', 'ai_image', 'text']);
});

test('Director Visual: el brief lleva la preferencia por escena y la explica', () => {
  const text = 'Una familia cocina en casa cada domingo. Imagina el futuro que sueñas para ellos. El 70% de las familias no come junta. Un padre juega con su hijo en el parque. La esperanza cambia todo.';
  const b = buildBrief({ text, purpose: 'historia' }, ALL, 1);
  const prefs = b.body.sceneMedia.map((m) => (m && 'prefer' in m ? m.prefer : undefined));
  assert.ok(prefs.includes('stock') && prefs.includes('ai_image'), JSON.stringify(prefs));
  assert.match(b.agents.find((a) => a.agent === 'director')!.text, /Mezcla por escena/);
});

test('sceneLadder: escalera híbrida unificada IA + PC incluye stickman y conserva prioridad explícita', () => {
  const withStickman = { aiVideo: false, aiImage: true, stock: true, stickman: true };
  assert.ok(sceneLadder(withStickman, undefined).includes('stickman'));
  assert.ok(sceneLadder(withStickman, 'stock').includes('stickman'));
  assert.ok(sceneLadder(withStickman, 'ai_image').includes('stickman'));
  assert.deepEqual(sceneLadder(withStickman, 'stickman'), ['stickman', 'ai_image', 'stock', 'text']);
});