import test from 'node:test';
import assert from 'node:assert/strict';
import { alignWords, exactVoiceWords } from './word-timing.js';

const heard = (text: string, step = 0.4) => text.split(' ').map((w, i) => ({ w, start: i * step, end: i * step + step * 0.8 }));

test('alignWords: ortografía del guion con los tiempos oídos', () => {
  const out = alignWords('¿Café? Espera, y sal.', heard('cafe espera y sal'));
  assert.deepEqual(out?.map((x) => x.w), ['¿Café?', 'Espera,', 'y', 'sal.']);
  assert.deepEqual(out?.map((x) => x.start), [0, 0.4, 0.8, 1.2000000000000002]);
});

test('alignWords: una palabra oída de otra forma («2» / «dos») recibe el hueco entre sus vecinas', () => {
  const out = alignWords('Bebe 2 vasos de agua hoy', heard('bebe dos vasos de agua hoy'))!;
  assert.equal(out.length, 6);
  assert.equal(out[1].w, '2');
  assert.ok(out[1].start >= out[0].end && out[1].end <= out[2].start, JSON.stringify(out[1]));
});

test('alignWords: palabras de más u omitidas por Whisper no desplazan al resto', () => {
  const extra = alignWords('sal a caminar al sol cada mañana', heard('eh sal a caminar bueno al sol cada mañana'))!;
  assert.equal(extra.find((x) => x.w === 'sol')!.start, 6 * 0.4);
  const missing = alignWords('sal a caminar al sol cada mañana', heard('sal caminar al sol cada mañana'))!;
  assert.equal(missing.length, 7);
  assert.equal(missing.find((x) => x.w === 'sol')!.start, 3 * 0.4);
});

test('alignWords: los tiempos nunca retroceden y toda palabra dura algo', () => {
  const out = alignWords('uno 2 3 cuatro cinco seis siete ocho nueve diez', heard('uno dos tres cuatro cinco seis siete ocho nueve diez'))!;
  out.forEach((x, i) => { assert.ok(x.end > x.start, x.w); if (i) assert.ok(x.start >= out[i - 1].start); });
});

test('alignWords: null si casa menos del 80 % o falta texto', () => {
  assert.equal(alignWords('uno dos tres cuatro cinco seis siete ocho nueve diez', heard('uno dos tres cuatro cinco seis siete otra cosa rara')), null);
  assert.equal(alignWords('', heard('hola')), null);
  assert.equal(alignWords('hola', []), null);
});

test('exactVoiceWords: usa la transcripción; fallo, silencio, retraso o desajuste -> null (se quedan los estimados)', async () => {
  const p = { audioBase64: 'AA', mimeType: 'audio/wav', script: 'Sal a caminar.' };
  const ok = await exactVoiceWords(async (r) => { assert.equal(r.wordTimestamps, true); return { words: heard('sal a caminar') }; }, p);
  assert.deepEqual(ok?.map((x) => x.w), ['Sal', 'a', 'caminar.']);
  assert.equal(await exactVoiceWords(async () => { throw new Error('429'); }, p), null);
  assert.equal(await exactVoiceWords(async () => ({}), p), null);
  assert.equal(await exactVoiceWords(async () => ({ words: heard('nada que ver') }), p), null);
  assert.equal(await exactVoiceWords(() => new Promise(() => {}), { ...p, timeoutMs: 20 }), null);
});

test('alignWords: sin hueco entre vecinas, los tiempos siguen en orden', () => {
  const ear = [{ w: 'uno', start: 0, end: 1 }, { w: 'tres', start: 1, end: 2 }, { w: 'cuatro', start: 2, end: 3 }, { w: 'cinco', start: 3, end: 4 }, { w: 'seis', start: 4, end: 5 }];
  const out = alignWords('uno 2 tres cuatro cinco seis', ear)!;
  assert.equal(out.length, 6);
  out.forEach((x, i) => { assert.ok(x.end > x.start, JSON.stringify(out)); if (i) assert.ok(x.start >= out[i - 1].end - 1e-9, JSON.stringify(out)); });
});
