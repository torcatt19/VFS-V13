import test from 'node:test';
import assert from 'node:assert/strict';
import { aiTakeOrder, createAiSceneBudget, keyAiScenes, maxAiScenes, settleFailedAiJob } from './ai-scene-budget.js';

const specs = (s: string) => [...s].map((c) => ({ kind: c === 'a' ? 'ai' : 'stock' }));

test('keyAiScenes: primera, última y el resto repartidas; el tope se puede cambiar', () => {
  assert.deepEqual([...keyAiScenes([])], []);
  assert.deepEqual([...keyAiScenes(specs('sss'))], []);
  assert.deepEqual([...keyAiScenes(specs('a'))], [0]);
  assert.deepEqual([...keyAiScenes(specs('asa'))], [0, 2]);
  assert.deepEqual([...keyAiScenes(specs('aaaaaaaa'), 3)], [0, 3, 7]);
  assert.deepEqual([...keyAiScenes(specs('aaaaaaaa'), 6)], [0, 1, 2, 4, 5, 7]);
  assert.deepEqual([...keyAiScenes(specs('aaa'), 1)], [0]);
  assert.deepEqual([maxAiScenes({}), maxAiScenes({ VF_AI_VIDEO_SCENES: '2' }), maxAiScenes({ VF_AI_VIDEO_SCENES: '99' }), maxAiScenes({ VF_AI_VIDEO_SCENES: '0' })], [8, 2, 12, 0]);
});

test('presupuesto: tope por escena y por vídeo, motores fallidos y escenas no clave', () => {
  const b = createAiSceneBudget(specs('asaa'), { sceneMs: 100, videoMs: 150 });
  assert.match(b.refuse(1)!, /reservado/);
  assert.equal(b.refuse(0), undefined);
  assert.equal(b.waitMs(0), 100);
  b.spend(0, 100, 'lento');
  assert.match(b.refuse(0)!, /agotado/);
  assert.equal(b.isDead('lento'), true);
  assert.equal(b.isDead('otro'), false);
  assert.equal(b.waitMs(2), 50, 'queda lo del vídeo, no los 100 de la escena');
  b.spend(2, 50);
  assert.match(b.refuse(3)!, /agotado/);
});

test('settleFailedAiJob: un solo reembolso en cada caso, y cancela lo que sigue en marcha', async () => {
  const run = async (job: { status: string; creditsRefunded?: boolean } | undefined, cancelFails = false) => {
    let refunds = 0;
    let cancels = 0;
    await settleFailedAiJob({
      get: () => job,
      cancel: async (j) => { cancels++; if (cancelFails) throw new Error('red'); j.status = 'cancelled'; j.creditsRefunded = true; refunds++; },
      refund: () => { refunds++; },
    });
    return { refunds, cancels };
  };
  assert.deepEqual(await run(undefined), { refunds: 1, cancels: 0 }, 'falló el envío');
  assert.deepEqual(await run({ status: 'failed', creditsRefunded: true }), { refunds: 1 - 1, cancels: 0 }, 'el hijo ya devolvió');
  assert.deepEqual(await run({ status: 'processing' }), { refunds: 1, cancels: 1 }, 'se agotó la espera');
  assert.deepEqual(await run({ status: 'processing' }, true), { refunds: 1, cancels: 1 }, 'la cancelación falla');
  assert.deepEqual(await run({ status: 'completed' }), { refunds: 1, cancels: 0 }, 'terminó sin archivo');
});

test('rescate: una escena de archivo que no encaja puede usar vídeo IA, dentro del tope y del tiempo', () => {
  const b = createAiSceneBudget(specs('as'), { sceneMs: 100, videoMs: 100 });
  assert.match(b.refuse(1)!, /reservado/);
  assert.equal(b.rescue(1), true);
  assert.equal(b.refuse(1), undefined);
  b.spend(0, 100);
  assert.equal(b.rescue(1), false, 'sin tiempo no se rescata');
  const full = createAiSceneBudget(specs('a'.repeat(8) + 's'));
  assert.equal(full.rescue(8), false, 'tope de tomas alcanzado');
});

test('anyScene: cualquier escena puede intentarlo, pero la espera total del vídeo tiene tope', () => {
  const b = createAiSceneBudget(specs('sas'), { sceneMs: 100, videoMs: 120, anyScene: true });
  assert.deepEqual([0, 1, 2].map((i) => b.refuse(i)), [undefined, undefined, undefined]);
  b.spend(0, 100);
  assert.equal(b.waitMs(1), 20);
  b.spend(1, 20);
  assert.match(b.refuse(2)!, /agotado/);
});

test('reparto de tomas: primera, última y siempre la más alejada; una continuación va detrás de la suya', () => {
  assert.deepEqual(aiTakeOrder([]), []);
  assert.deepEqual(aiTakeOrder([4]), [4]);
  assert.deepEqual(aiTakeOrder([0, 1, 2, 3, 4, 5, 6, 7, 8]), [0, 8, 4, 2, 6, 1, 3, 5, 7]);
  assert.deepEqual(aiTakeOrder([0, 1, 6, 7], (i) => i === 7), [0, 6, 7, 1]);
  assert.deepEqual(aiTakeOrder([3, 5], (i) => i === 3), [3, 5], 'si la anterior no es una toma, no espera a nadie');
  const b = createAiSceneBudget(specs('aaaaaaaaaa'));
  b.assign([9, 0, 4]);
  assert.equal(b.refuse(9), undefined);
  assert.match(b.refuse(1)!, /reservado/);
});
