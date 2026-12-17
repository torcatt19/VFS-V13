import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCharacterLayerFilters, subtitleBandFor } from './character-layer.js';
import { buildLocalFfmpegArgs } from './ffmpeg-local.js';

const band = { top: 1344, bottom: 1728 };

test('sin overlays no añade nada', () => {
  const r = buildCharacterLayerFilters({ overlays: [], baseLabel: '[vxf]', firstInputIndex: 5, width: 1080, height: 1920, subtitleBand: band });
  assert.deepEqual(r, { filters: [], inputs: [], outLabel: '[vxf]' });
});

test('un pause_side encadena loop+scale+overlay con enable entre inicio y fin', () => {
  const r = buildCharacterLayerFilters({ overlays: [{ assetPath: 'C:/a b/(x)/p.png', mode: 'pause_side', side: 'right', startSec: 1.2, endSec: 4.8, scalePx: 445 }], baseLabel: '[vxf]', firstInputIndex: 5, width: 1080, height: 1920, subtitleBand: band });
  assert.deepEqual(r.inputs, ['C:/a b/(x)/p.png']);
  assert.match(r.filters.join(';'), /\[5:v\].*scale=-1:445/);
  assert.match(r.filters.join(';'), /enable='between\(t,1\.2,4\.8\)'/);
  assert.equal(r.outLabel, '[vchar0]');
});

test('la caja del personaje queda por encima de la banda de subtítulos', () => {
  const r = buildCharacterLayerFilters({ overlays: [{ assetPath: 'p.png', mode: 'walk_across', side: 'left', startSec: 0, endSec: 5, scalePx: 420 }], baseLabel: '[b]', firstInputIndex: 2, width: 1080, height: 1920, subtitleBand: band });
  assert.doesNotMatch(r.filters.join(';'), /H-h-135/);
  assert.match(r.filters.join(';'), /1344-h-/);
});

test('subtitleBandFor: 9:16 y 16:9', () => {
  assert.deepEqual(subtitleBandFor(1080, 1920), { top: 1344, bottom: 1728 });
  assert.deepEqual(subtitleBandFor(1920, 1080), { top: 799, bottom: 1015 });
});

test('buildLocalFfmpegArgs dibuja el personaje antes de ass=', () => {
  const args = buildLocalFfmpegArgs({
    inputFiles: [
      { filePath: 'a.png', kind: 'image', durationSec: 4, kenBurns: false, caption: '' },
      { filePath: 'b.png', kind: 'image', durationSec: 4, kenBurns: false, caption: '' },
    ],
    audioVoicePath: 'voice.mp3',
    musicVolume: 0.16,
    aspectRatio: '9:16',
    subtitleStyle: 'hormozi',
    assFilePath: 'subtitles.ass',
    watermarkHandle: '',
    outputPath: 'out.mp4',
    characterOverlays: [{ assetPath: 'char.png', mode: 'pause_side', side: 'right', startSec: 1, endSec: 4, scalePx: 440 }],
  });
  const fc = args[args.indexOf('-filter_complex') + 1];
  const iChar = fc.indexOf('overlay=x=');
  const iAss = fc.indexOf("ass='");
  assert.ok(iChar >= 0 && iAss >= 0 && iChar < iAss);
  // índices: 2 escenas + 1 voz = 3 → el PNG es la entrada 3, tras el audio
  assert.match(fc, /\[3:v\]format=rgba/);
  assert.ok(args.indexOf('char.png') > args.indexOf('voice.mp3'));
  assert.equal(args[args.indexOf('char.png') - 1], '-i');
  assert.equal(args[args.indexOf('char.png') - 2], '1');
  assert.equal(args[args.indexOf('char.png') - 3], '-loop');
});
