import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalFfmpegArgs } from './ffmpeg-local.js';

function graphOf(extra: Record<string, unknown>): string {
  const args = buildLocalFfmpegArgs({
    inputFiles: [
      { filePath: 'a.mp4', kind: 'video', durationSec: 4, kenBurns: false, caption: '' },
      { filePath: 'b.mp4', kind: 'video', durationSec: 4, kenBurns: false, caption: '' },
    ],
    musicVolume: 0.16,
    aspectRatio: '9:16',
    subtitleStyle: 'hormozi',
    watermarkHandle: '',
    outputPath: 'out.mp4',
    ...extra,
  } as Parameters<typeof buildLocalFfmpegArgs>[0]);
  const i = args.indexOf('-filter_complex');
  assert.ok(i >= 0);
  return args[i + 1];
}

function lufsOf(graph: string, re: RegExp): number {
  const m = graph.match(re);
  assert.ok(m, 'loudnorm presente');
  return Number(m[1]);
}

test('Calidad de audio: sin voz la música se normaliza a un nivel audible (antes ≈ −32 LUFS)', () => {
  const g = graphOf({ audioMusicPath: 'm.wav' });
  const lufs = lufsOf(g, /loudnorm=I=(-?\d+(?:\.\d+)?):TP=-1\.5/);
  assert.ok(lufs >= -22 && lufs <= -18, `objetivo ${lufs}`);
  const loud = lufsOf(graphOf({ audioMusicPath: 'm.wav', musicVolume: 0.4 }), /loudnorm=I=(-?\d+(?:\.\d+)?):TP=-1\.5/);
  assert.ok(loud > lufs, 'subir el volumen de música sube el objetivo');
});

test('Calidad de audio: con voz, la cama musical queda ≈10 dB bajo la voz (−16 LUFS) y se baja al hablar', () => {
  const g = graphOf({ audioVoicePath: 'v.wav', audioMusicPath: 'm.wav' });
  const bed = lufsOf(g, /loudnorm=I=(-?\d+(?:\.\d+)?):TP=-3:LRA=7/);
  assert.ok(bed <= -24 && bed >= -28, `cama ${bed}`);
  assert.match(g, /sidechaincompress/);
});

test('Barra de progreso: solo si se pide, sin comas sin escapar y con la duración total', () => {
  assert.ok(!/pbar/.test(graphOf({ audioMusicPath: 'm.wav' })));
  const g = graphOf({ audioMusicPath: 'm.wav', progressBar: true });
  assert.match(g, /color=c=0x22D3EE:s=1080x8/);
  assert.match(g, /overlay=x='-w\+w\*t\/8\.00':y=0/);
  assert.match(g, /\[vout\]/);
});

test('P-36: voz y música llevan un ruido de −94 dBFS antes de loudnorm (el silencio digital daba NaN en AAC)', () => {
  const g = graphOf({ audioVoicePath: 'v.wav', audioMusicPath: 'm.wav' });
  assert.equal((g.match(/anoisesrc=r=44100:a=0\.00002/g) || []).length, 2);
  assert.ok(g.indexOf('anoisesrc') < g.indexOf('loudnorm'));
});
