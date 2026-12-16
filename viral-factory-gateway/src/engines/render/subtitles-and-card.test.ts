import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildTypographicBackdrop,
  buildTypographicCardAss,
  buildKineticText,
  pickKeywordIndexes,
  buildViralAssSubtitles,
} from './ffmpeg-local.js';

/** Texto visible de la tarjeta (sin etiquetas de override). */
function plainCardText(ass: string): string {
  const line = ass.split('\n').filter((l) => l.startsWith('Dialogue: 1'))[0] || '';
  return line.split(',,0,0,0,,')[1].replace(/\{[^}]*\}/g, '');
}

function fontSizeOf(ass: string): number {
  const m = ass.match(/^Style: Card,Arial,(\d+),/m);
  assert.ok(m, 'estilo Card presente');
  return Number(m[1]);
}

test('P-26: la tarjeta tipográfica contiene el texto del prompt y la resolución pedida', () => {
  const ass = buildTypographicCardAss({ text: 'Primero la verdad', width: 1080, height: 1920, durationSec: 5 });
  assert.match(ass, /PlayResX: 1080/);
  assert.match(ass, /PlayResY: 1920/);
  assert.equal(plainCardText(ass), 'Primero la verdad');
  assert.match(ass, /\\fad\(200,450\)/);
});

test('P-26: el texto se sanea (llaves de override y saltos) y no inyecta etiquetas ASS', () => {
  const ass = buildTypographicCardAss({ text: 'Hola {\\fs300} mundo\n\\N fin', width: 1080, height: 1920, durationSec: 4 });
  const textLine = ass.split('\n').filter((l) => l.startsWith('Dialogue: 1'))[0];
  assert.equal(plainCardText(ass), 'Hola fs300 mundo N fin');
  assert.ok(!/\{\\fs300\}/.test(textLine));
});

test('P-26: texto vacío usa un título por defecto y el texto largo reduce la letra', () => {
  assert.equal(plainCardText(buildTypographicCardAss({ text: '   ', width: 1080, height: 1920, durationSec: 3 })), 'Viral Factory Studio');
  const short = fontSizeOf(buildTypographicCardAss({ text: 'Corto', width: 1080, height: 1920, durationSec: 3 }));
  const long = fontSizeOf(buildTypographicCardAss({ text: 'x'.repeat(120), width: 1080, height: 1920, durationSec: 3 }));
  assert.ok(long < short);
});

test('P-26: cada mood cambia el color de acento', () => {
  const a = buildTypographicCardAss({ text: 'a', width: 1080, height: 1920, durationSec: 3, mood: 'neon_cyber' });
  const b = buildTypographicCardAss({ text: 'a', width: 1080, height: 1920, durationSec: 3, mood: 'warm_film' });
  assert.notEqual(a, b);
});

test('P-26: el fondo animado se calcula a baja resolución y se escala al tamaño final', () => {
  const v = buildTypographicBackdrop({ width: 1080, height: 1920, durationSec: 5, mood: 'neon_cyber' });
  assert.match(v.source, /^nullsrc=s=135x240:d=5:r=30$/);
  assert.match(v.filter, /scale=1080:1920/);
  assert.match(v.filter, /geq=r='/);
  const h = buildTypographicBackdrop({ width: 1920, height: 1080, durationSec: 5 });
  assert.match(h.source, /s=240x135/);
});

test('P-27: una línea de subtítulos demasiado ancha reduce su tamaño y una corta no', () => {
  const mk = (words: string[]) =>
    buildViralAssSubtitles({
      width: 1080,
      height: 1920,
      subtitleStyle: 'hormozi',
      scenes: [{ durationSec: 3, narration: words.join(' ') }],
      voiceWords: words.map((w, i) => ({ w, start: i * 0.4, end: i * 0.4 + 0.4 })),
    });
  const wide = mk(['¿Cuántos', 'están', 'realmente']);
  const narrow = mk(['Cero.', 'No', 'hay']);
  const wideDialogue = wide.split('\n').find((l) => l.startsWith('Dialogue: 0')) || '';
  const narrowDialogue = narrow.split('\n').find((l) => l.startsWith('Dialogue: 0')) || '';
  const m = wideDialogue.match(/\{\\fs(\d+)\}/);
  assert.ok(m, 'la línea ancha lleva override \\fs');
  assert.ok(Number(m[1]) < 76, 'más pequeña que la base (76)');
  assert.ok(!/\{\\fs\d+\}/.test(narrowDialogue), 'la línea corta no se toca');
});

test('P-26: la tarjeta se renderiza de verdad con FFmpeg y no sale vacía (se omite sin ffmpeg)', (t) => {
  const probe = spawnSync('ffmpeg', ['-version']);
  if (probe.status !== 0) return t.skip('ffmpeg no disponible');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_card_test_'));
  try {
    fs.writeFileSync(path.join(dir, 'card.ass'), buildTypographicCardAss({ text: 'Prueba', width: 540, height: 960, durationSec: 2 }));
    const bd = buildTypographicBackdrop({ width: 540, height: 960, durationSec: 2 });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', bd.source, '-vf', `${bd.filter},ass=card.ass,format=yuv420p`, '-c:v', 'libx264', '-t', '2', 'out.mp4'], { cwd: dir });
    assert.ok(fs.statSync(path.join(dir, 'out.mp4')).size > 5000);
    // fotograma sin texto vs con texto: el tamaño de un PNG a t=1.2 s es mayor que el del fondo liso
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1.2', '-i', 'out.mp4', '-frames:v', '1', 'f.png'], { cwd: dir });
    assert.ok(fs.statSync(path.join(dir, 'f.png')).size > 3000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P-32: los subtítulos de grupos consecutivos no se solapan en el tiempo', () => {
  const words = 'uno dos tres cuatro cinco seis siete ocho nueve diez once doce'.split(' ').map((w, i) => ({ w, start: i * 0.5, end: i * 0.5 + 0.5 }));
  const ass = buildViralAssSubtitles({
    width: 1080,
    height: 1920,
    subtitleStyle: 'hormozi',
    scenes: [{ durationSec: 6, narration: words.map((w) => w.w).join(' ') }],
    voiceWords: words,
  });
  const toSec = (v: string) => {
    const [h, m, sc] = v.split(':');
    return Number(h) * 3600 + Number(m) * 60 + Number(sc);
  };
  const spans = ass
    .split('\n')
    .filter((l) => l.startsWith('Dialogue: 0'))
    .map((l) => l.split(',').slice(1, 3).map(toSec) as [number, number])
    .sort((a, b) => a[0] - b[0]);
  assert.ok(spans.length >= 12);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i][0] >= spans[i - 1][1] - 0.011, `solape en el evento ${i}`);
});

test('P-34: una escena con hideSubtitles no genera subtítulos y las demás sí (sin voz sincronizada)', () => {
  const ass = buildViralAssSubtitles({
    width: 1080,
    height: 1920,
    subtitleStyle: 'hormozi',
    scenes: [
      { durationSec: 3, narration: 'alfa bravo charlie', hideSubtitles: true },
      { durationSec: 3, narration: 'delta eco foxtrot' },
    ],
  });
  assert.doesNotMatch(ass, /alfa|bravo|charlie/i);
  assert.match(ass, /delta/i);
  // los subtítulos de la segunda escena empiezan después de la primera (el reloj avanza aunque se oculte)
  const first = /Dialogue: \d+,(\d+):(\d+):(\d+\.\d+)/.exec(ass);
  assert.ok(first && Number(first[2]) * 60 + Number(first[3]) >= 3, 'el primer subtítulo no empieza antes de los 3 s');
});

test('P-42: needsBlurFit solo actúa cuando la orientación difiere mucho y el tamaño se conoce', async () => {
  const { needsBlurFit } = await import('./ffmpeg-local.js');
  assert.equal(needsBlurFit(720, 1280, 1920, 1080), true); // vertical en 16:9
  assert.equal(needsBlurFit(1920, 1080, 1080, 1920), true); // horizontal en 9:16
  assert.equal(needsBlurFit(1080, 1920, 1080, 1920), false);
  assert.equal(needsBlurFit(1000, 1000, 1080, 1920), true); // cuadrada en 9:16 se difumina
  assert.equal(needsBlurFit(1920, 1000, 1920, 1080), false); // casi igual
  assert.equal(needsBlurFit(undefined, 100, 1920, 1080), false);
  assert.equal(needsBlurFit(0, 0, 1920, 1080), false);
});

test('Calidad: palabras clave (cifras o las más largas, sin relleno) y entrada palabra a palabra', () => {
  const words = 'Publica una idea clara siempre 10 veces constancia'.split(' ');
  const keys = [...pickKeywordIndexes(words)].map((i) => words[i]).sort();
  assert.deepEqual(keys, ['10', 'constancia']);
  assert.equal(pickKeywordIndexes(['Hola', 'mundo']).size, 0); // palabras cortas: sin énfasis
  assert.equal(pickKeywordIndexes(['Constancia', 'vence', 'talento']).size, 1); // ≤3 palabras: una sola
  const out = buildKineticText('Una idea clara', '&H0015CCFA', 5);
  assert.equal((out.match(/\\alpha&HFF&/g) || []).length, 3); // cada palabra entra por separado
  assert.equal(out.replace(/\{[^}]*\}/g, ''), 'Una idea clara');
  const starts = [...out.matchAll(/\\t\((\d+),/g)].map((m) => Number(m[1]));
  assert.ok(starts.every((v, i) => i === 0 || v > starts[i - 1]), 'aparecen en orden');
  assert.ok(Math.max(...starts) <= 1600, 'la entrada completa no pasa de 1,6 s');
});
