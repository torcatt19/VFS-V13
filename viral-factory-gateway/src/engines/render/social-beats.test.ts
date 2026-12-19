import test from 'node:test';
import assert from 'node:assert/strict';
import { cutWhooshes, keywordBeats } from './social-beats.js';

const say = (text: string, from = 0, step = 0.4) => text.split(' ').map((w, i) => ({ w, start: from + i * step, end: from + i * step + 0.3 }));

test('keywordBeats: la cifra gana; si no hay, la palabra con contenido más larga; una por escena', () => {
  const words = [...say('Espera noventa minutos y sal a caminar al sol'), ...say('Bebe primero un vaso grande de agua fresca hoy', 4)];
  const b = keywordBeats(words, [{ durationSec: 4 }, { durationSec: 4 }]);
  assert.deepEqual(b.map((x) => [x.sceneIndex, x.word]), [[0, 'noventa'], [1, 'grande']]);
  assert.equal(words[b[1].wordIndex].w, 'grande');
});

test('keywordBeats: respeta los márgenes, las escenas muy cortas y la voz sin palabras', () => {
  assert.deepEqual(keywordBeats(say('Extraordinario'), [{ durationSec: 3 }]), [], 'primeros 0,4 s');
  assert.deepEqual(keywordBeats([{ w: 'extraordinario', start: 2.6, end: 3 }], [{ durationSec: 3 }]), [], 'últimos 0,6 s');
  assert.deepEqual(keywordBeats(say('uno extraordinario'), [{ durationSec: 0.9 }]), []);
  assert.deepEqual(keywordBeats([], [{ durationSec: 3 }]), []);
  assert.deepEqual(keywordBeats(say('y de la que no'), [{ durationSec: 4 }]), [], 'solo palabras vacías');
});

test('cutWhooshes: un barrido por corte, sin pisar efectos cercanos, nunca al final y con tope de 20', () => {
  assert.deepEqual(cutWhooshes([{ durationSec: 3 }, { durationSec: 2 }, { durationSec: 4 }], []), [2880, 4880]);
  assert.deepEqual(cutWhooshes([{ durationSec: 3 }, { durationSec: 2 }, { durationSec: 4 }], [3000]), [4880], 'el Productor ya puso uno en el primer corte');
  assert.deepEqual(cutWhooshes([{ durationSec: 3 }], []), []);
  assert.equal(cutWhooshes(Array.from({ length: 40 }, () => ({ durationSec: 1 })), [0, 500]).length, 18);
});
