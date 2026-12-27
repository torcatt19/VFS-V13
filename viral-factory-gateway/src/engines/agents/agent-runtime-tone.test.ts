import test from 'node:test';
import assert from 'node:assert/strict';
import { applyProducerMix } from './agent-runtime.js';

const mix = { characterMode: 'pause_side', musicVolume: 0.16, sfxByScene: [], audioMix: { loudnessTarget: -16, musicDuckDb: 0 }, source: 'ai' };
const modeFor = (text: string, mode: 'auto' | 'walk_across') => {
  const character = { id: 'c1', mode };
  return applyProducerMix({ sceneMedia: [], character } as never, mix as never, { text, purpose: 'historia', character } as never).character?.mode;
};

test('el Productor no fija la posición de la mascota en una historia de terror: se queda en «auto» y el montaje la omite', () => {
  assert.equal(modeFor('Lo más aterrador: la niña había desaparecido. Alguien susurró detrás de ti.', 'auto'), 'auto');
  assert.equal(modeFor('Bebe agua al despertar y camina diez minutos.', 'auto'), 'pause_side');
  assert.equal(modeFor('Lo más aterrador: la niña había desaparecido. Alguien susurró detrás de ti.', 'walk_across'), 'walk_across', 'lo que eligió la persona se respeta');
});
