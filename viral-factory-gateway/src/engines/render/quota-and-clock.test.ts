import test from 'node:test';
import assert from 'node:assert/strict';
import { countedQuota, parseQuotaNotice, videoQuota, visionQuota } from './quota-monitor.js';
import { hideClockFace, spokenTimes } from './story-clock.js';
import { buildViralAssSubtitles } from './ffmpeg-local.js';

const ERR = 'Wan 2.2: You have exceeded your Pro ZeroGPU quota (105s requested vs. 56s left). Try again in 19:05:22. Add credits to keep using ZeroGPU.';
const job = (iso: string, over: object = {}) => ({ provider: 'hf_space', status: 'completed', createdAt: iso, updatedAt: iso, ...over });
const at = (iso: string) => Date.parse(iso);

test('cupo de vídeo: lee el aviso de Hugging Face, y al pasar la hora lo da por renovado', () => {
  assert.deepEqual(parseQuotaNotice(ERR), { leftSec: 56, retryMs: 68_722_000, pro: true });
  assert.equal(parseQuotaNotice('(60s requested vs. -60s left). Try again in 0:00:00. Authenticate with a Hugging Face token'), null);
  const jobs = [job('2026-12-19T11:40:00.000Z'), job('2026-12-19T11:42:30.000Z', { status: 'failed', error: ERR })];
  const out = videoQuota(jobs, at('2026-12-20T02:00:00Z'));
  assert.deepEqual([out.level, out.left, out.resetAt], ['low', 0, '2026-12-20T06:47:52.000Z']);
  const full = videoQuota(jobs, at('2026-12-20T07:00:00Z'));
  assert.deepEqual([full.level, full.left, full.limit, full.approx], ['ok', 35, 35, true]);
  const some = videoQuota([...jobs, job('2026-12-20T08:00:00.000Z'), job('2026-12-20T08:02:00.000Z')], at('2026-12-20T09:00:00Z'));
  assert.deepEqual([some.left, some.resetAt], [33, '2026-12-21T08:00:00.000Z']);
  assert.equal(videoQuota([...jobs, job('2026-12-20T08:00:00.000Z')], at('2026-12-21T09:00:00Z')).left, 35, 'la tanda siguiente vuelve entera');
  assert.equal(videoQuota([]).level, 'unknown');
});

test('cupos contados y visión', () => {
  assert.equal(countedQuota('image', 'Imágenes', 'imágenes', 50, 50).level, 'ok');
  assert.equal(countedQuota('image', 'Imágenes', 'imágenes', 3, 50).level, 'low');
  assert.equal(countedQuota('text', 'Textos', 'textos', 0, 30).level, 'low');
  assert.equal(countedQuota('text', 'Textos', 'textos', undefined, 30).level, 'unknown');
  assert.deepEqual([visionQuota(true).level, visionQuota(false).level, visionQuota(undefined).level], ['ok', 'low', 'unknown'], 'la barra orienta: no bloquea ningún motor');
});

test('relojes: nunca se pide una esfera con hora; lo demás no cambia', () => {
  const a = hideClockFace('Close-up of an antique grandfather clock stopped at exactly 3:00, warm lamp light, slow push in');
  assert.match(a, /pendulum/);
  assert.doesNotMatch(a, /3:00|stopped|grandfather|clock face/i);
  assert.match(a, /warm lamp light, slow push in/);
  assert.doesNotMatch(hideClockFace('A man looks at his wristwatch showing 2:59'), /2:59|wristwatch/);
  for (const same of ['People watch the sunset from a hill', 'An old man walks down a corridor']) assert.equal(hideClockFace(same), same);
});

test('relojes: la hora exacta se escribe en pantalla cuando se dice, y un formato 9:16 no es una hora', () => {
  const words = 'detenido exactamente a las 3:00 formato 9:16 marca las 2:59 apagan'.split(' ').map((w, i) => ({ w, start: i, end: i + 0.8 }));
  assert.deepEqual(spokenTimes(words).map((x) => x.label), ['3:00', '2:59']);
  assert.deepEqual(spokenTimes([{ w: 'a', start: 0, end: 1 }, { w: 'las 3:00', start: 1, end: 2 }, { w: 'formato 9:16', start: 3, end: 4 }]).map((x) => [x.label, x.start]), [['3:00', 1]], 'la voz de Edge une «las 3:00»');
  const ass = buildViralAssSubtitles({ width: 1920, height: 1080, subtitleStyle: 'hormozi', scenes: [{ durationSec: 11, narration: 'x' }], voiceWords: words });
  const stamps = ass.split('\n').filter((l) => /,Hora,/.test(l) && l.startsWith('Dialogue'));
  assert.equal(stamps.length, 2);
  assert.match(stamps[0], /3:00$/);
});
