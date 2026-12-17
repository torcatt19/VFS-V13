import test from 'node:test';
import assert from 'node:assert/strict';
import { applySceneStyle, sanitizeAudioMix } from './scene-style.js';
import { buildLocalFfmpegArgs } from './ffmpeg-local.js';

const baseOf = (i: number, image: boolean) => ({
  transition: i % 2 === 0 ? ('fade' as const) : ('whip' as const),
  ...(image ? { motion: 'zoom_in' as const } : {}),
  sfxTag: i === 0 ? ('boom' as const) : i % 2 === 0 ? ('pop' as const) : ('none' as const),
});

test('applySceneStyle: sin estilo devuelve los valores de hoy', () => {
  const r0 = applySceneStyle(0, baseOf(0, true));
  assert.equal(r0.transition, 'fade');
  assert.equal(r0.sfxTag, 'boom');
  assert.equal(r0.motion, 'zoom_in');
  assert.deepEqual(r0.applied, []);
  assert.equal(applySceneStyle(1, baseOf(1, false)).transition, 'whip');
  assert.equal(applySceneStyle(1, baseOf(1, false)).sfxTag, 'none');
  assert.equal(applySceneStyle(2, baseOf(2, false)).sfxTag, 'pop');
});

test('applySceneStyle: aplica transición y sfx pedidos', () => {
  const r = applySceneStyle(0, baseOf(0, false), { transition: 'zoom', sfx: 'whoosh' });
  assert.equal(r.transition, 'zoom');
  assert.equal(r.sfxTag, 'whoosh');
  assert.equal(r.applied.length, 2);
});

test('applySceneStyle: motion solo si la escena es imagen', () => {
  const img = applySceneStyle(0, baseOf(0, true), { motion: 'pan_right' });
  assert.equal(img.motion, 'pan_right');
  const vid = applySceneStyle(0, baseOf(0, false), { motion: 'pan_right' });
  assert.equal(vid.motion, undefined);
  assert.ok(vid.applied.some((a) => /motion/.test(a) && /ignor/.test(a)));
});

test('applySceneStyle: valores fuera de catálogo se ignoran', () => {
  const r = applySceneStyle(1, baseOf(1, false), { transition: 'bogus' as never, sfx: 'zzz' as never });
  assert.equal(r.transition, 'whip');
  assert.equal(r.sfxTag, 'none');
});

test('sanitizeAudioMix: recorta rangos e ignora no numéricos', () => {
  assert.deepEqual(sanitizeAudioMix({ loudnessTarget: -30, musicDuckDb: -50 }), { loudnessTarget: -20, musicDuckDb: -18 });
  assert.deepEqual(sanitizeAudioMix({ loudnessTarget: -5, musicDuckDb: 6 }), { loudnessTarget: -12, musicDuckDb: 0 });
  assert.deepEqual(sanitizeAudioMix({ loudnessTarget: '-14' as never, musicDuckDb: NaN }), {});
  assert.equal(sanitizeAudioMix(undefined), undefined);
  assert.equal(sanitizeAudioMix('x' as never), undefined);
});

function argsOf(extra: Record<string, unknown>): string[] {
  return buildLocalFfmpegArgs({
    inputFiles: [
      { filePath: 'a.mp4', kind: 'video', durationSec: 4, kenBurns: false, caption: '' },
      { filePath: 'b.mp4', kind: 'video', durationSec: 4, kenBurns: false, caption: '' },
    ],
    audioVoicePath: 'v.wav',
    audioMusicPath: 'm.wav',
    musicVolume: 0.16,
    aspectRatio: '9:16',
    subtitleStyle: 'hormozi',
    watermarkHandle: '',
    outputPath: 'out.mp4',
    ...extra,
  } as Parameters<typeof buildLocalFfmpegArgs>[0]);
}

test('audioMix: loudnessTarget -14 cambia el loudnorm de la voz', () => {
  const a = argsOf({ audioMix: { loudnessTarget: -14 } }).join(' ');
  assert.match(a, /loudnorm=I=-14:TP=-1\.5:LRA=11/);
  assert.doesNotMatch(a, /loudnorm=I=-16:TP=-1\.5:LRA=11/);
});

test('audioMix: sin audioMix (o con defectos) los argumentos son idénticos a los de antes', () => {
  const none = argsOf({});
  assert.match(none.join(' '), /loudnorm=I=-16:TP=-1\.5:LRA=11/);
  assert.deepEqual(argsOf({ audioMix: undefined }), none);
  assert.deepEqual(argsOf({ audioMix: {} }), none);
  assert.deepEqual(argsOf({ audioMix: { loudnessTarget: -16, musicDuckDb: 0 } }), none);
  const onlyMusic = argsOf({ audioVoicePath: undefined });
  assert.deepEqual(argsOf({ audioVoicePath: undefined, audioMix: { musicDuckDb: 0 } }), onlyMusic);
});

test('audioMix: musicDuckDb baja la cama (con y sin voz)', () => {
  const lufs = (a: string[], re: RegExp) => Number(a.join(' ').match(re)![1]);
  const bedRe = /loudnorm=I=(-?\d+(?:\.\d+)?):TP=-3:LRA=7/;
  assert.ok(lufs(argsOf({ audioMix: { musicDuckDb: -6 } }), bedRe) < lufs(argsOf({}), bedRe));
  const soloRe = /loudnorm=I=(-?\d+(?:\.\d+)?):TP=-1\.5:LRA=7/;
  const s0 = argsOf({ audioVoicePath: undefined });
  const s1 = argsOf({ audioVoicePath: undefined, audioMix: { musicDuckDb: -6 } });
  assert.ok(lufs(s1, soloRe) < lufs(s0, soloRe));
});
