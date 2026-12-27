import test from 'node:test';
import assert from 'node:assert/strict';
import { isSolemnStory } from './story-tone.js';

test('una historia de terror es seria', () => {
  assert.equal(isSolemnStory('Hay un pueblo en el que nadie puede dormir y lo más aterrador es que todos lo saben. El señor no tiene cara. A la mañana siguiente la niña había desaparecido. Se escucha su voz susurrando.'), true);
  assert.equal(isSolemnStory('The old man vanished. A ghost whispered in the dark.'), true);
});

test('un vídeo cotidiano no lo es aunque lleve alguna palabra fuerte', () => {
  for (const t of ['Pierde el miedo a hablar en público con tres trucos.', 'Una panadera abre su local a las cuatro de la mañana.', 'La guerra de precios del café: nadie murió por probar uno barato.', 'Ahorra sin miedo: tu dinero no desaparece.']) assert.equal(isSolemnStory(t), false, t);
});
