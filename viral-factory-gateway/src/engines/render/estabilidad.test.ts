import test from 'node:test';
import assert from 'node:assert/strict';
import { modelName } from '../../core/config.js';
import { buildViralAssSubtitles } from './ffmpeg-local.js';
import { CloudflareImageGenerator } from './image-gen-cloudflare.js';
import { wordsFromAlignment } from './tts-engine.js';

test('ElevenLabs: las letras con su tiempo se convierten en palabras exactas', () => {
  const text = 'Hola, tú.';
  const a = { characters: [...text], character_start_times_seconds: [...text].map((_, i) => i / 10), character_end_times_seconds: [...text].map((_, i) => (i + 1) / 10) };
  assert.deepEqual(wordsFromAlignment(a), [{ w: 'Hola,', start: 0, end: 0.5 }, { w: 'tú.', start: 0.6, end: 0.9 }]);
  assert.deepEqual(wordsFromAlignment(null), []);
  assert.deepEqual(wordsFromAlignment({ ...a, character_end_times_seconds: [1] }), [], 'una respuesta que no cuadra no se usa');
});

test('modelos del .env: una clave pegada en su sitio no se usa ni se muestra', () => {
  const said: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => { said.push(m); };
  try {
    assert.equal(modelName({ X_MODEL: 'sk-ant-abcdef1234567890' }, 'X_MODEL', 'bueno'), 'bueno');
    assert.equal(modelName({ Y_MODEL: 'google/gemini-2.0-flash-exp:free' }, 'Y_MODEL', 'bueno'), 'google/gemini-2.0-flash-exp:free');
    assert.equal(modelName({}, 'Z_MODEL', 'bueno'), 'bueno');
  } finally { console.warn = warn; }
  assert.equal(said.length, 1);
  assert.doesNotMatch(said[0], /abcdef/);
});

test('Cloudflare: tras un 429 no insiste en cada escena', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 429 }); }) as typeof fetch;
  try {
    const g = new CloudflareImageGenerator({ accountId: 'cuenta_prueba', apiToken: 'x', dailyLimit: 50 });
    assert.equal(g.remaining(), 50);
    await assert.rejects(g.generate('un faro de noche'), /429/);
    assert.equal(g.remaining(), 0);
    await assert.rejects(g.generate('un faro de noche'), /hace poco/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = real; }
});

test('subtítulos de cine y minimalista en vertical: la letra no se encoge y no se pierde ninguna palabra', () => {
  const said = 'algunas personas que sobreviven a un paro cardíaco cuentan que conservaron recuerdos extremadamente vívidos durante la reanimación'.split(' ');
  const voiceWords = said.map((w, i) => ({ w, start: i * 0.4, end: i * 0.4 + 0.35 }));
  for (const subtitleStyle of ['cinema', 'minimalist'] as const) {
    const lines = buildViralAssSubtitles({ width: 1080, height: 1920, subtitleStyle, scenes: [{ durationSec: 8, narration: said.join(' ') }], voiceWords }).split('\n').filter((l) => /^Dialogue: 0,.*,Main,/.test(l));
    assert.ok(lines.every((l) => !/\\fs\d/.test(l)), lines.join('\n'));
    assert.equal(lines.map((l) => l.split(',,').pop()!.trim()).join(' '), said.join(' '));
  }
});
