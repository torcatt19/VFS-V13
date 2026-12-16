import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSecretFileName, isPublishBlockedPath, hasPublishBlockedSegment } from './secret-rules.mjs';
import { isSecretRequestPath, createSecretGuardMiddleware, assertSafePurgeTarget, purgeSecretFiles, findLeftovers } from './secret-guard.mjs';
import { secretGuardBuildPlugin } from './vite-plugin.mjs';

const tmp = (p = 'vfg-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const mk = (root, rel, content = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); return f; };
const project = () => { const r = tmp(); mk(r, 'package.json', '{}'); fs.mkdirSync(path.join(r, 'dist')); return r; };
const canLink = (() => { const b = tmp('vfg-l-'); try { fs.symlinkSync(b, path.join(b, 'x'), 'dir'); return true; } catch { return false; } finally { fs.rmSync(b, { recursive: true, force: true }); } })();

test('reglas: credenciales sí, plantillas y archivos normales no', () => {
  for (const n of ['.env', '.env.local', '.ENV', '.env_34a39447', 'a.pem', 'k.key', 'tokens.json', 'gateway-state.json', 'id_rsa', 'bridge.secret', 'firma.secret', 'bridge.config.json']) assert.equal(isSecretFileName(n), true, n);
  for (const n of ['.env.example', '.env.sample', '.env.template', 'environment.ts', '.environment', 'package.json', 'README.md', 'cert.crt', 'engines.json', 'notas.secretaria.txt', 'secret-rules.mjs']) assert.equal(isSecretFileName(n), false, n);
});

test('rutas servidas: bloquea credenciales y datos privados, incluso codificados', () => {
  const blocked = ['/.env', '/assets/aistudio/.env_34a39447', '/%2eenv', '/%252eenv', '/assets/%2E%65nv_x', '/.env?import', '/x/..\\.env', '/k/private.key',
    '/viral-factory-gateway/data/gateway-state.json', '/viral-factory-gateway/data/acceptance-output/x.mp4', '/viral-factory-bridge/data/audit/audit.jsonl',
    '/.aistudio/a.png', '/_respaldos/VSF_1/proyecto/a.txt', '/x/secrets/s.txt', '/a/.env%00.txt'];
  for (const u of blocked) assert.equal(isSecretRequestPath(u), true, u);
  const allowed = ['/', '/index.html', '/src/main.tsx', '/assets/index-CyCyI4w6.js', '/assets/aistudio/viral-factory-universal-v9.7__1_.user_83f5797a.js',
    '/@vite/client', '/node_modules/.vite/deps/react.js', '/src/studio/environment.ts', '/.env.example', '/viral-factory-gateway/.env.example',
    '/viral-factory-gateway/config/engines.json', '/viral-factory-gateway/src/core/config.ts'];
  for (const u of allowed) assert.equal(isSecretRequestPath(u), false, u);
  assert.equal(isSecretRequestPath(undefined), false);
  assert.equal(isPublishBlockedPath('viral-factory-gateway/dist/app.js'), false);
  assert.equal(hasPublishBlockedSegment('public/assets/aistudio'), false);
});

test('middleware responde 404 uniforme y deja pasar lo demás', () => {
  const mw = createSecretGuardMiddleware();
  const res = () => { const r = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } }; return r; };
  const r1 = res(); let passed = false; mw({ url: '/assets/aistudio/.env_34a39447' }, r1, () => { passed = true; });
  assert.equal(r1.statusCode, 404); assert.equal(r1.body, 'Not found'); assert.equal(passed, false);
  const r2 = res(); mw({ url: '/index.html' }, r2, () => { passed = true; }); assert.equal(passed, true); assert.equal(r2.statusCode, 200);
});

test('purga: elimina solo archivos de credenciales, conserva plantillas y archivos normales', () => {
  const root = project(); const dist = path.join(root, 'dist');
  mk(dist, 'assets/aistudio/.env_abc123', 'FICTICIO'); mk(dist, 'assets/aistudio/tool.js'); mk(dist, 'index.html');
  mk(dist, '.env.example', 'EJ=1'); mk(dist, 'viral-factory-gateway/.env.example', 'EJ=1'); mk(dist, 'viral-factory-gateway/config/engines.json', '{}'); mk(dist, 'certs/server.pem'); mk(dist, 'certs/public.crt');
  const r = purgeSecretFiles(dist, { projectRoot: root });
  assert.deepEqual(r.removed.sort(), ['assets/aistudio/.env_abc123', 'certs/server.pem']);
  for (const keep of ['assets/aistudio/tool.js', 'index.html', '.env.example', 'viral-factory-gateway/.env.example', 'viral-factory-gateway/config/engines.json', 'certs/public.crt']) assert.equal(fs.existsSync(path.join(dist, keep)), true, keep);
  assert.deepEqual(findLeftovers(dist), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('purga: NO borra directorios sensibles; los reporta y los deja intactos', () => {
  const root = project(); const dist = path.join(root, 'dist');
  mk(dist, '.aistudio/a.png'); mk(dist, 'viral-factory-gateway/data/gateway-state.json'); mk(dist, 'secrets/s.txt'); mk(dist, 'assets/index.js');
  const r = purgeSecretFiles(dist, { projectRoot: root });
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.blockedDirs.sort(), ['.aistudio/', 'secrets/', 'viral-factory-gateway/data/']);
  assert.equal(fs.existsSync(path.join(dist, '.aistudio/a.png')), true);
  assert.equal(fs.existsSync(path.join(dist, 'secrets/s.txt')), true);
  assert.equal(fs.existsSync(path.join(dist, 'viral-factory-gateway/data/gateway-state.json')), true);
  assert.deepEqual(findLeftovers(dist).sort(), ['.aistudio/', 'secrets/', 'viral-factory-gateway/data/']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('purga: dryRun informa sin borrar', () => {
  const root = project(); const dist = path.join(root, 'dist'); const f = mk(dist, 'a/.env_x');
  const r = purgeSecretFiles(dist, { projectRoot: root, dryRun: true });
  assert.deepEqual(r.wouldRemove, ['a/.env_x']); assert.deepEqual(r.removed, []); assert.equal(fs.existsSync(f), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('purga: rechaza destinos que no son exactamente <proyecto>/dist', () => {
  const root = project(); mk(root, 'src/a.ts'); mk(root, 'otra/dist/x.txt');
  assert.throws(() => assertSafePurgeTarget(root, path.join(root, 'src')), /no se llama "dist"/);
  assert.throws(() => assertSafePurgeTarget(root, path.join(root, 'otra', 'dist')), /directamente en la raíz/);
  assert.throws(() => assertSafePurgeTarget(root, root), /dist/);
  assert.throws(() => assertSafePurgeTarget(path.parse(root).root, path.join(path.parse(root).root, 'dist')));
  const sinPkg = tmp(); fs.mkdirSync(path.join(sinPkg, 'dist'));
  assert.throws(() => assertSafePurgeTarget(sinPkg, path.join(sinPkg, 'dist')), /sin package.json/);
  assert.throws(() => assertSafePurgeTarget(os.homedir(), path.join(os.homedir(), 'dist')));
  assert.equal(typeof assertSafePurgeTarget(root, path.join(root, 'dist')), 'string');
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(sinPkg, { recursive: true, force: true });
});

test('purga: dist/ como enlace simbólico se rechaza y no se toca el destino', { skip: !canLink }, () => {
  const root = tmp(); mk(root, 'package.json', '{}'); const fuera = tmp(); mk(fuera, '.env', 'NO_BORRAR');
  fs.symlinkSync(fuera, path.join(root, 'dist'), 'dir');
  assert.throws(() => purgeSecretFiles(path.join(root, 'dist'), { projectRoot: root }), /enlace simbólico/);
  assert.equal(fs.readFileSync(path.join(fuera, '.env'), 'utf8'), 'NO_BORRAR');
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(fuera, { recursive: true, force: true });
});

test('purga: no sigue enlaces dentro de dist/ ni toca archivos fuera', { skip: !canLink }, () => {
  const root = project(); const dist = path.join(root, 'dist'); const fuera = tmp(); mk(fuera, 'dato.txt', 'NO_BORRAR'); const envFuera = mk(fuera, '.env', 'NO_BORRAR_TAMPOCO');
  fs.symlinkSync(fuera, path.join(dist, 'enlace-dir'), 'dir'); fs.symlinkSync(envFuera, path.join(dist, '.env'));
  const r = purgeSecretFiles(dist, { projectRoot: root });
  assert.deepEqual(r.removed, ['.env'], 'solo se elimina el enlace con nombre de credencial');
  assert.deepEqual(r.skippedLinks, ['enlace-dir']);
  assert.equal(fs.readFileSync(path.join(fuera, 'dato.txt'), 'utf8'), 'NO_BORRAR');
  assert.equal(fs.readFileSync(envFuera, 'utf8'), 'NO_BORRAR_TAMPOCO');
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(fuera, { recursive: true, force: true });
});

test('plugin de build: limpia credenciales y FALLA (cierra en falso) si quedan directorios sensibles', () => {
  const root = project(); const dist = path.join(root, 'dist'); const logs = [];
  mk(dist, 'assets/aistudio/.env_x'); mk(dist, 'index.html');
  const plugin = secretGuardBuildPlugin({ root, log: { warn: (m) => logs.push(m) } });
  assert.equal(plugin.apply, 'build');
  plugin.closeBundle(undefined);
  assert.equal(fs.existsSync(path.join(dist, 'assets/aistudio/.env_x')), false);
  assert.equal(logs.length, 1); assert.match(logs[0], /\.env_x/); assert.equal(logs[0].includes('FICTICIO'), false);
  mk(dist, 'viral-factory-gateway/data/gateway-state.json');
  assert.throws(() => plugin.closeBundle(undefined), /Build detenido/);
  assert.equal(fs.existsSync(path.join(dist, 'viral-factory-gateway/data/gateway-state.json')), true, 'no se borra: se exige intervención');
  assert.doesNotThrow(() => plugin.closeBundle(new Error('fallo previo')), 'si el build ya falló no actúa');
  fs.rmSync(root, { recursive: true, force: true });
});
