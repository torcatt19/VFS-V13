import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_UPLOAD_DIR, runLocalFfmpegRender } from './ffmpeg-local.js';
import { localMusicUrl, MUSIC_SCHEME, MusicLibrary } from '../media/music-library.js';

const lib = new MusicLibrary({ enabled: false });

test('pista de reserva: se abre por su nombre y no deja salir de su carpeta', () => {
  assert.ok(localMusicUrl('ambient-pad-01.mp3').startsWith(MUSIC_SCHEME));
  assert.ok(fs.existsSync(lib.resolveLocal(localMusicUrl('ambient-pad-01.mp3'))));
  assert.throws(() => lib.resolveLocal(localMusicUrl('../../.env')));
  assert.throws(() => lib.resolveLocal(localMusicUrl('..\\..\\x.mp3')));
  assert.throws(() => lib.resolveLocal(localMusicUrl('no-existe.mp3')));
});

for (const broken of [false, true]) test(`FFmpeg real: en las pausas de la voz suena la música (${broken ? 'pista que no se abre: sintética y aviso' : 'pista de reserva'})`, { timeout: 200_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  const id = `mus-${process.pid}-${broken}`;
  const clip = path.join(LOCAL_UPLOAD_DIR, `${id}.mp4`);
  const voice = path.join(LOCAL_UPLOAD_DIR, `${id}.wav`);
  const music = path.join(LOCAL_UPLOAD_DIR, `${id}.mp3`);
  let out = '';
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=8', '-pix_fmt', 'yuv420p', clip]);
    // Voz simulada con un silencio total entre los segundos 3 y 5.
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.1*sin(2*PI*220*t)*(lt(t,3)+gt(t,5))':d=8:s=48000", voice]);
    fs.copyFileSync(lib.resolveLocal(localMusicUrl('ambient-pad-01.mp3')), music);
    const r = await runLocalFfmpegRender({
      ffmpegBin: 'ffmpeg', jobId: id, watermarkHandle: '', onProgress: () => undefined,
      project: { aspectRatio: '16:9', voiceAudioUrl: 'voz', musicAudioUrl: 'musica', musicVolume: 0.15, scenes: [{ url: 'clip', durationSec: 8, narration: 'una prueba corta' }] } as never,
      resolveMediaToFile: async (url) => { if (url === 'musica' && broken) throw new Error('no se abre'); return url === 'voz' ? voice : url === 'musica' ? music : clip; },
    });
    out = r.outputFile;
    assert.equal(r.musicFallback ?? false, broken);
    const v = spawnSync('ffmpeg', ['-hide_banner', '-ss', '3.6', '-t', '1', '-i', out, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const db = Number(/mean_volume: (-?[\d.]+)/.exec(v)?.[1]);
    t.diagnostic(`nivel en la pausa: ${db} dB`);
    assert.ok(db > -50, `la pausa está muda: ${db} dB`);
  } finally { for (const f of [clip, voice, music, out]) if (f) fs.rmSync(f, { force: true }); }
});
