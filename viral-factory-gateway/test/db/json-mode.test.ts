import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { track } from './helpers.js';

// Estas pruebas NO necesitan PostgreSQL: demuestran que el modo JSON sigue funcionando sin DATABASE_URL.
const TOKEN = 'vf_test_token_eeee5555';
const auth = { authorization: `Bearer ${TOKEN}` };
const cfg = () =>
  loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN}:pro:100`,
    ADMIN_API_KEY: 'admin_prueba_no_real',
    WEBHOOK_SECRET: 'hook_prueba_no_real',
  });

test('A13 modo JSON (sin DATABASE_URL): crear proyecto, cerrar, reabrir con el mismo archivo y leerlo; sin cabeceras ni rutas de PostgreSQL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-json-'));
  const file = path.join(dir, 'gateway-state.json');
  try {
    const g1 = track(await buildGatewayApp(cfg(), { databaseUrl: null, stateFilePath: file }));
    assert.equal(g1.ctx.durable, undefined);
    const h = (await g1.app.inject({ method: 'GET', url: '/v1/health' })).json();
    assert.equal(h.persistenceMode, 'json');
    assert.equal(h.persistenceEnabled, true);
    assert.equal(h.database, undefined);
    const r = await g1.app.inject({ method: 'POST', url: '/v1/projects', headers: auth, payload: { id: 'proy_json', title: 'En JSON', payload: { scenes: [{ durationSec: 4 }] } } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers['x-vf-persistence-pending'], undefined);
    await g1.app.close();
    assert.ok(fs.existsSync(file), 'el archivo JSON se escribio');

    const g2 = track(await buildGatewayApp(cfg(), { databaseUrl: null, stateFilePath: file }));
    const list = (await g2.app.inject({ method: 'GET', url: '/v1/projects', headers: auth })).json();
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ['proy_json']);
    assert.equal((await g2.app.inject({ method: 'GET', url: '/v1/events', headers: auth })).statusCode, 503, '/v1/events avisa de que requiere PostgreSQL');
    await g2.app.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
