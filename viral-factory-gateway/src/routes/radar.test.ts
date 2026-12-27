import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { RadarV9Store, buildFormulaPromptBlock } from './radar.js';

const AUTH = { authorization: 'Bearer vf_test_token_123' };

function cfg() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: 'vf_test_token_123:pro:100',
    ADMIN_API_KEY: 'super_admin_secret_456',
  });
}

const clip = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  platform: 'IG',
  author: '@creador',
  url: 'https://www.instagram.com/reel/abc/',
  caption: '¿Por qué nadie te cuenta este truco?',
  durationSec: 24,
  currentTimeSec: 3,
  useAsReference: true,
  createdAt: 1000,
  refUpdatedAt: 1000,
  dna: {
    hookType: 'Curiosidad',
    structure: 'Gancho (3s) -> Desarrollo -> Remate',
    cutPaceSec: 2,
    whyItWorks: 'Apertura rápida',
    storyboard: [{ scene: 1, timeRange: '0-3s', shot: 'Plano', action: 'Gancho', purpose: 'Retener' }],
    transcript: 'hola',
  },
  ...extra,
});

test('Radar v9: requiere licencia, sincroniza, marca ✓, publica referencias y limpia', async () => {
  const { app } = await buildGatewayApp(cfg());
  try {
    const noAuth = await app.inject({ method: 'GET', url: '/v1/radar/v9/state' });
    assert.equal(noAuth.statusCode, 401);

    const sync = await app.inject({
      method: 'POST',
      url: '/v1/radar/v9/sync',
      headers: AUTH,
      payload: {
        source: 'extension',
        scan: { mode: 'Profundo: ver clips + ADN', byPlatform: { IG: 2, TT: 0, YT: 0, FB: 0, Web: 0 } },
        library: [clip('a'), clip('b', { useAsReference: false, createdAt: 2000 })],
      },
    });
    assert.equal(sync.statusCode, 200);
    const s1 = sync.json();
    assert.equal(s1.state.library.length, 2);
    assert.equal(s1.state.formulaReferences.references.length, 1);
    assert.match(s1.promptBlock, /FÓRMULAS VIRALES/);

    const patch = await app.inject({
      method: 'PATCH',
      url: '/v1/radar/v9/library/b',
      headers: AUTH,
      payload: { useAsReference: true },
    });
    assert.equal(patch.statusCode, 200);
    assert.equal(patch.json().state.formulaReferences.references.length, 2);

    // Un envío antiguo de la extensión no pisa el ✓ más reciente del Studio.
    await app.inject({
      method: 'POST',
      url: '/v1/radar/v9/sync',
      headers: AUTH,
      payload: { library: [clip('b', { useAsReference: false, refUpdatedAt: 1500, createdAt: 2000 })] },
    });
    const refs = await app.inject({ method: 'GET', url: '/v1/radar/v9/formula-references', headers: AUTH });
    assert.equal(refs.json().formulaSummary.length, 2);

    const missing = await app.inject({ method: 'PATCH', url: '/v1/radar/v9/library/zzz', headers: AUTH, payload: {} });
    assert.equal(missing.statusCode, 404);

    const cleared = await app.inject({ method: 'DELETE', url: '/v1/radar/v9/state', headers: AUTH });
    assert.equal(cleared.json().state.library.length, 0);
  } finally {
    await app.close();
  }
});

test('Radar v9: persiste en archivo JSON y lo recarga', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-v9-'));
  const file = path.join(dir, 'radar-v9-state.json');
  const a = new RadarV9Store(file);
  a.sync('lic1', { library: [clip('x')] });
  const b = new RadarV9Store(file);
  assert.equal(b.get('lic1').library[0].id, 'x');
  assert.equal(b.get('otra').library.length, 0);
  assert.equal(buildFormulaPromptBlock([]), '');
  fs.rmSync(dir, { recursive: true, force: true });
});
