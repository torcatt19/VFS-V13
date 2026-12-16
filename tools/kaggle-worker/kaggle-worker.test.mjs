// Pruebas del lado VFS (generador de cuaderno e importador). NO prueban el cuaderno en Kaggle: no se ha ejecutado en ninguna GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildNotebook, buildScenes, framesFor, sizeFor } from './make_notebook.mjs';
import { buildSceneMedia, clipNumber } from './import_clips.mjs';

test('medidas válidas para LTX-Video: múltiplos de 32 y fotogramas 8k+1, con tope', () => {
  for (const a of ['9:16', '16:9']) { const { width, height } = sizeFor(a); assert.equal(width % 32, 0); assert.equal(height % 32, 0); }
  for (const d of [1, 3, 4.2, 5, 8, 9, 20]) { const f = framesFor(d); assert.equal((f - 1) % 8, 0, `d=${d} f=${f}`); assert.ok(f >= 49 && f <= 161); }
});

test('buildScenes numera, nombra clip_NN.mp4 y deja el prompt editable', () => {
  const s = buildScenes([{ text: 'Una ciudad de noche', durationSec: 4 }, { text: 'Amanecer', durationSec: 6 }], '16:9');
  assert.deepEqual(s.map((x) => x.file), ['clip_01.mp4', 'clip_02.mp4']);
  assert.equal(s[0].width, 832);
  assert.match(s[0].visual, /Una ciudad de noche/);
});

test('el cuaderno es JSON de nbformat 4, el código Python es sintácticamente válido y las escenas con comillas/acentos no lo rompen', () => {
  const scenes = buildScenes([{ text: 'Dijo "hola" — ¡qué día! \\ ñ', durationSec: 5 }], '9:16');
  const nb = buildNotebook(scenes);
  assert.equal(nb.nbformat, 4);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs_nb_'));
  const py = nb.cells.filter((c) => c.cell_type === 'code').map((c) => c.source.join('').split('\n').filter((l) => !l.startsWith('!')).join('\n')).join('\n\n');
  fs.writeFileSync(path.join(dir, 'nb.py'), py);
  const r = spawnSync('python3', ['-c', `import ast,sys; t=ast.parse(open(sys.argv[1]).read()); ns={}; exec(compile(ast.parse(open(sys.argv[1]).read().split('import torch')[0]),'x','exec'),ns); print(len(ns['SCENES']), ns['SCENES'][0]['text'])`, path.join(dir, 'nb.py')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 Dijo "hola"/);
});

test('el importador asigna cada clip a su escena y deja el resto en modo auto', () => {
  assert.equal(clipNumber('clip_03.mp4'), 3);
  assert.equal(clipNumber('otro.mp4'), null);
  assert.deepEqual(buildSceneMedia(3, new Map([[1, '/v1/media/uploads/a.mp4'], [3, '/v1/media/uploads/c.mp4']])), [{ kind: 'video', url: '/v1/media/uploads/a.mp4' }, { kind: 'auto' }, { kind: 'video', url: '/v1/media/uploads/c.mp4' }]);
});
