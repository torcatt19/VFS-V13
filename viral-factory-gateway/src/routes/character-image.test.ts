// GET /api/characters/:id/image: solo sirve PNG del catálogo (nunca rutas arbitrarias).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { registerCharacterRoutes } from '../../character-routes.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-char-'));
  const cdir = path.join(dir, 'assets', 'characters');
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, 'a.png'), PNG);
  fs.writeFileSync(path.join(dir, 'secreto.txt'), 'no');
  fs.writeFileSync(path.join(cdir, 'manifest.json'), JSON.stringify({ characters: [
    { id: 'a', name: 'A', file: 'a.png', mode: 'auto', enabled: true },
    { id: 'gone', name: 'G', file: 'gone.png', enabled: true },
    { id: 'off', name: 'O', file: 'a.png', enabled: false },
    { id: 'evil', name: 'E', file: '../../secreto.txt', enabled: true },
  ] }));
  const app = Fastify();
  registerCharacterRoutes(app, dir);
  return app;
}

test('sirve el PNG del catálogo con content-type image/png', async () => {
  const app = await setup();
  const r = await app.inject({ method: 'GET', url: '/api/characters/a/image' });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers['content-type']), /image\/png/);
  assert.deepEqual(r.rawPayload, PNG);
});

test('id desconocido, archivo ausente o desactivado → 404', async () => {
  const app = await setup();
  for (const id of ['nope', 'gone', 'off']) {
    const r = await app.inject({ method: 'GET', url: `/api/characters/${id}/image` });
    assert.equal(r.statusCode, 404, id);
  }
});

test('un file del manifiesto fuera de la carpeta de personajes no se sirve', async () => {
  const app = await setup();
  const r = await app.inject({ method: 'GET', url: '/api/characters/evil/image' });
  assert.equal(r.statusCode, 404);
  assert.doesNotMatch(r.body, /^no$/);
});
