// Comunicación del puente con el Viral Factory Gateway (contrato 2.1.0). Mock local siempre; Gateway real solo si se pide.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv, thrown } from './helpers.mjs';
import { probeGateway } from '../src/tools/sys.mjs';

const code = async (fn) => (await thrown(fn))?.code ?? null;
const HEALTH = { ok: true, service: 'viral-factory-studio-gateway', version: '2.1.0', contractVersion: '2.1.0', persistenceEnabled: true, maxExportDurationSec: 300, timestamp: '2026-12-09T00:00:00Z', engines: { ingest: { enabled: true, status: 'online' }, ai: { enabled: true, status: 'degraded', configuredProviders: [] }, media: { enabled: true, status: 'online' }, render: { enabled: true, status: 'online' } } };

function mock(handler) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push({ url: req.url, headers: req.headers }); handler(req, res); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ seen, port: server.address().port, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) })));
}
const withGateway = async (t, handler) => { const m = await mock(handler); t.after(() => m.close()); return m; };
const json = (o, status = 200) => (_req, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

test('gateway.health contra un Gateway local: contrato 2.1.0, estado de motores y SIN enviar credenciales', async (t) => {
  const gw = await withGateway(t, json(HEALTH)); const E = makeEnv({ projectOpts: { gateway: { url: gw.url } } });
  const r = await E.as('qa').call('gateway.health', {});
  assert.equal(r.reachable, true); assert.equal(r.valid, true); assert.equal(r.contractVersion, '2.1.0'); assert.equal(r.version, '2.1.0'); assert.equal(r.maxExportDurationSec, 300);
  assert.deepEqual(r.engines, { ingest: 'online', ai: 'degraded', media: 'online', render: 'online' });
  assert.equal(gw.seen.length, 1); assert.equal(gw.seen[0].url, '/v1/health'); assert.ok(!('authorization' in gw.seen[0].headers), 'no se envía Authorization'); assert.ok(!('cookie' in gw.seen[0].headers));
  assert.equal((await E.as('production_director').call('gateway.health', {})).valid, true, 'cualquier rol con gateway.read puede consultarlo'); E.cleanup();
});

test('gateway.health: una respuesta que no es el Gateway no se da por válida', async (t) => {
  const E = makeEnv(); for (const [body, status] of [[{ ok: true, service: 'otro-servicio' }, 200], [{ error: 'x' }, 500]]) {
    const gw = await withGateway(t, json(body, status)); E.bridge.updateProject('owner', 'alpha', { gateway: { url: gw.url } });
    const r = await E.as('qa').call('gateway.health', {}); assert.equal(r.reachable, true); assert.notEqual(r.valid, true);
  }
  const gw2 = await withGateway(t, (_q, res) => { res.writeHead(200); res.end('<html>no json</html>'); }); E.bridge.updateProject('owner', 'alpha', { gateway: { url: gw2.url } });
  assert.equal((await E.as('qa').call('gateway.health', {})).valid, false); E.cleanup();
});

test('gateway.health: solo Gateways locales por http; nada de URLs externas, https o hosts engañosos', async () => {
  const E = makeEnv();
  for (const url of ['http://example.com', 'http://127.0.0.1.evil.com:8787', 'https://127.0.0.1:8787', 'http://192.168.1.10:8787', 'http://0.0.0.0:8787', 'file:///etc/passwd', 'ftp://127.0.0.1', 'no-es-url']) {
    E.bridge.updateProject('owner', 'alpha', { gateway: { url } }); const c = await code(() => E.as('qa').call('gateway.health', {})); assert.ok(['forbidden', 'invalid_args'].includes(c), `${url} -> ${c}`);
  }
  E.cleanup();
});

test('recuperación: Gateway caído, colgado o con redirección externa → reachable:false y el puente sigue', async (t) => {
  const E = makeEnv(); const free = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  E.bridge.updateProject('owner', 'alpha', { gateway: { url: `http://127.0.0.1:${free}` } });
  const down = await E.as('qa').call('gateway.health', {}); assert.equal(down.reachable, false); assert.equal(down.error, 'connection_failed');
  const redir = await withGateway(t, (_q, res) => { res.writeHead(302, { location: 'http://example.com/' }); res.end(); }); E.bridge.updateProject('owner', 'alpha', { gateway: { url: redir.url } });
  const rd = await E.as('qa').call('gateway.health', {}); assert.equal(rd.reachable, false, 'no se siguen redirecciones');
  assert.equal((await E.as('qa').call('fs.read', { path: 'README.md' })).path, 'README.md', 'las demás herramientas siguen operativas'); E.cleanup();
});

test('probeGateway: tiempo de espera y errores de red (con fetch simulado)', async () => {
  const hang = (_u, { signal }) => new Promise((_r, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' }))));
  const t0 = Date.now(); const r = await probeGateway('http://127.0.0.1:1', { timeoutMs: 150, fetchImpl: hang }); assert.deepEqual(r, { reachable: false, error: 'timeout' }); assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(await probeGateway('http://localhost:1', { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), { reachable: false, error: 'connection_failed' });
});

test('no filtra secretos aunque el Gateway los devuelva en su health', async (t) => {
  const falsa = ['gsk', '_', 'Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5'].join(''); const gw = await withGateway(t, json({ ...HEALTH, version: `2.1.0 ${falsa}`, apiKey: 'abcd1234efgh' })); const E = makeEnv({ projectOpts: { gateway: { url: gw.url } } });
  const r = JSON.stringify(await E.as('qa').call('gateway.health', {})); assert.ok(!r.includes('Zq8Lm2Xp7') && !r.includes('abcd1234efgh')); E.cleanup();
});

// ---- Gateway REAL (opt-in) -------------------------------------------------------------------------------
// No se ejecuta por defecto: el Gateway carga su .env, y en tu PC contiene credenciales reales. Se activa solo con
// VFB_TEST_REAL_GATEWAY=1, con el Gateway compilado (npm run build) y SIN archivo .env en su carpeta.
const gwDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'viral-factory-gateway');
const realSkip = process.env.VFB_TEST_REAL_GATEWAY !== '1' ? 'opt-in: define VFB_TEST_REAL_GATEWAY=1' : !fs.existsSync(path.join(gwDir, 'dist', 'server.js')) ? 'falta viral-factory-gateway/dist (npm run build)' : fs.existsSync(path.join(gwDir, '.env')) ? 'hay un .env real en el Gateway: no se arranca en pruebas' : false;

test('Gateway REAL: arranque sin credenciales y consulta desde el puente', { skip: realSkip }, async (t) => {
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const child = spawn(process.execPath, [path.join(gwDir, 'dist', 'server.js')], { cwd: gwDir, env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LICENSE_TOKENS: 'TOKEN_FICTICIO_SOLO_PRUEBAS', NODE_ENV: 'development' }, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  let ok = false; for (let i = 0; i < 60 && !ok; i += 1) { ok = (await probeGateway(`http://127.0.0.1:${port}`, { timeoutMs: 500 })).reachable; if (!ok) await new Promise((r) => setTimeout(r, 250)); }
  assert.ok(ok, 'el Gateway no arrancó');
  const E = makeEnv({ projectOpts: { gateway: { url: `http://127.0.0.1:${port}` } } }); const r = await E.as('integrator').call('gateway.health', {});
  assert.equal(r.valid, true); assert.equal(r.contractVersion, '2.1.0'); assert.equal(r.maxExportDurationSec, 300); assert.equal(r.engines.ingest, 'online'); E.cleanup();
});
