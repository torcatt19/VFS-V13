import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'node:test';
import { createBridge } from '../src/bridge.mjs';

// Si un test falla a mitad, el entorno (y sus procesos hijos) se limpia igualmente.
const live = new Set();
afterEach(() => { for (const e of [...live]) e.cleanup(); });

export const tmp = (p = 'vfb-') => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
export const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
export const w = (root, rel, content = 'x') => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); return f; };

export function makeClock(start = Date.parse('2026-12-09T12:00:00Z')) {
  let now = start;
  const clock = () => now;
  clock.advance = (ms) => { now += ms; };
  return clock;
}

/** Entorno completo: puente + dos proyectos independientes (alpha escribible, beta solo lectura). */
export function makeEnv({ config = {}, writeAlpha = true, projectOpts = {} } = {}) {
  const base = tmp();
  const dataDir = path.join(base, 'data');
  const alpha = path.join(base, 'alpha'); const beta = path.join(base, 'beta');
  fs.mkdirSync(alpha); fs.mkdirSync(beta);
  w(alpha, 'package.json', JSON.stringify({ name: 'alpha', scripts: { test: 'node --test', lint: 'node -e 0', build: 'node build.js', deploy: 'node deploy.js' } }));
  w(alpha, 'src/app.js', 'export const a = 1;\n'); w(alpha, 'README.md', '# Alpha\n');
  w(beta, 'package.json', '{"name":"beta","scripts":{}}'); w(beta, 'src/b.js', 'export const b = 2;\n');
  const clock = makeClock();
  const bridge = createBridge({ dataDir, clock, config: { limits: { rateCapacity: 10000, rateRefillPerSec: 1000, ...(config.limits || {}) }, ...config, limits: { rateCapacity: 10000, rateRefillPerSec: 1000, ...(config.limits || {}) } }, grantOptions: { home: '/nonexistent-home' } });
  bridge.addProject('t', { id: 'alpha', root: alpha, write: writeAlpha, ...projectOpts });
  bridge.addProject('t', { id: 'beta', root: beta, write: false });
  const principal = (role, project = 'alpha', ttlSec = 3600) => {
    const t = bridge.issueToken('t', { role, project, ttlSec });
    return { token: t.token, claims: t.claims, principal: bridge.authenticate(t.token) };
  };
  const as = (role, project = 'alpha') => {
    const { principal: p, token } = principal(role, project);
    return { p, token, call: (tool, args = {}, extra = {}) => bridge.invoke(p, tool, { args, ...extra }) };
  };
  const ownerToken = (ttlSec = 3600) => bridge.tokens.issue({ sub: 'owner', role: 'owner', project: null, ttlSec }).token;
  const owner = () => bridge.authenticate(ownerToken());
  const env = { base, dataDir, alpha, beta, clock, bridge, principal, as, owner, ownerToken, cleanup: () => { live.delete(env); bridge.close(); rm(base); } };
  live.add(env);
  return env;
}

/** Ejecuta fn y devuelve el error lanzado (o null). */
export async function thrown(fn) { try { await fn(); return null; } catch (e) { return e; } }

/**
 * Raíces que NUNCA se pueden autorizar como proyecto, válidas para la plataforma en la que corre la prueba.
 * En Windows las rutas POSIX (/etc, /usr/lib) no son peligrosas: se resuelven en la unidad actual y simplemente no existen.
 * No necesitan existir: el control de concesión se aplica antes de comprobar la carpeta.
 */
export function dangerousRoots(platform = process.platform) {
  if (platform === 'win32') {
    const drive = path.win32.parse(process.env.SystemRoot || 'C:\\Windows').root || 'C:\\';
    return [drive, path.win32.join(drive, 'Windows'), path.win32.join(drive, 'Windows', 'System32'), path.win32.join(drive, 'Program Files')];
  }
  return ['/', '/etc', '/usr/lib', '/root'];
}
