import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assessClip } from './clip-qc.js';
import { chromaMatch, selectStock } from './stock-selection.js';

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const skip = spawnSync(FF, ['-version']).status === 0 ? false : 'sin FFmpeg';

test('QC de color: croma y tramos negros se marcan; follaje, rojo y oscuridad continua no', { skip, timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_color_'));
  const flagsOf = async (name: string, lavfi: string) => {
    const f = path.join(dir, `${name}.mp4`);
    assert.equal(spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', lavfi, '-pix_fmt', 'yuv420p', f]).status, 0, name);
    return (await assessClip(f, { ffmpegBin: FF })).flags;
  };
  try {
    const noise = 'noise=alls=30:allf=t';
    assert.ok((await flagsOf('croma', `color=c=0x604030:s=180x320:d=4,${noise},drawbox=x=40:y=60:w=100:h=160:color=0x18c350:t=fill`)).includes('green_screen'));
    assert.ok(!(await flagsOf('follaje', `color=c=0x4f7a35:s=180x320:d=4,${noise}`)).includes('green_screen'));
    assert.ok((await flagsOf('tapado', `color=c=0x909090:s=180x320:d=5,${noise},drawbox=color=black:t=fill:enable='between(t,1,2.4)'`)).includes('dark_flash'));
    assert.ok(!(await flagsOf('noche', `color=c=0x080810:s=180x320:d=4,${noise},drawbox=x=80:y=140:w=30:h=30:color=white:t=fill`)).includes('dark_flash'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('stock: los vídeos de croma se descartan siempre, con su motivo', () => {
  assert.ok(chromaMatch('smartphone, green screen, chroma key, hand'));
  assert.ok(chromaMatch('Teléfono con pantalla verde'));
  assert.equal(chromaMatch('green forest, computer screen'), undefined);
  const item = (id: string, title: string) => ({ id, title, type: 'video', downloadUrl: `https://x.test/${id}.mp4` });
  const r = selectStock([item('a', 'smartphone green screen hand'), item('b', 'smartphone hand table')], (i) => ({ title: i.title, width: 1080, height: 1920 }), ['smartphone'], '9:16', { socialPro: true });
  assert.deepEqual(r.ranked.map((x) => x.item.id), ['b']);
  assert.equal(r.rejections[0].reason, 'croma');
});
