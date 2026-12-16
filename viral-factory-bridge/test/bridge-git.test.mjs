import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeEnv, thrown, w, tmp } from './helpers.mjs';
import { resolveExecutable } from '../src/executables.mjs';

const hasGit = (() => { try { resolveExecutable('git'); return true; } catch { return false; } })();
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const code = async (fn) => (await thrown(fn))?.code ?? null;
const FALSA = ['gsk', '_', 'Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5'].join('');

function repo(E, branch = 'feature') {
  g(E.alpha, 'init', '-q', '-b', 'master'); g(E.alpha, 'config', 'user.name', 't'); g(E.alpha, 'config', 'user.email', 't@t');
  w(E.alpha, '.gitignore', '.env*\n'); g(E.alpha, 'add', '-A'); g(E.alpha, 'commit', '-q', '-m', 'base'); if (branch !== 'master') g(E.alpha, 'checkout', '-q', '-b', branch);
}

test('git.read: status, log, diff y rama; no accede a credenciales', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv(); repo(E); const qa = E.as('qa');
  w(E.alpha, 'src/app.js', 'export const a = 2;\n');
  assert.match((await qa.call('git.read', { op: 'status' })).output, /## feature/); assert.match((await qa.call('git.read', { op: 'status' })).output, /app\.js/);
  assert.equal((await qa.call('git.read', { op: 'branch' })).output.trim(), 'feature'); assert.match((await qa.call('git.read', { op: 'log' })).output, /base/);
  assert.equal(await code(() => qa.call('git.read', { op: 'diff', path: '.env' })), 'path_denied'); assert.equal(await code(() => qa.call('git.read', { op: 'diff', path: '.git/config' })), 'path_denied');
  E.cleanup();
});

test('git.read: el diff sale redactado si el contenido tiene credenciales', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv(); w(E.alpha, 'src/k.js', `const k = "${FALSA}";\nconst z = 1;\n`); repo(E); w(E.alpha, 'src/k.js', `const k = "${FALSA}";\nconst z = 2;\n`);
  const d = await E.as('qa').call('git.read', { op: 'diff' }); assert.ok(d.output.includes('const z = 2')); assert.ok(!d.output.includes('Zq8Lm2Xp7')); E.cleanup();
});

test('git.commit: rama no protegida se confirma sin aprobar; rutas explícitas y respeta .gitignore/credenciales', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv(); repo(E); const dev = E.as('developer'); w(E.alpha, 'src/nuevo.js', 'export const n = 1;\n'); w(E.alpha, 'src/otro.js', 'export const o = 1;\n');
  const r = await dev.call('git.commit', { message: 'feat: nuevo', paths: ['src/nuevo.js'] }); assert.equal(r.branch, 'feature'); assert.match(r.commit, /^[0-9a-f]{7,}$/);
  assert.match(g(E.alpha, 'log', '-1', '--name-only', '--format=%s'), /feat: nuevo[\s\S]*src\/nuevo\.js/); assert.ok(!g(E.alpha, 'log', '-1', '--name-only').includes('otro.js'), 'solo las rutas pedidas');
  assert.equal(await code(() => dev.call('git.commit', { message: 'mensaje ok', paths: ['.env'] })), 'path_denied'); assert.equal(await code(() => dev.call('git.commit', { message: 'mensaje ok', paths: [] })), 'invalid_args');
  assert.equal(await code(() => E.as('qa').call('git.commit', { message: 'mensaje ok', paths: ['src/otro.js'] })), 'forbidden');
  E.cleanup();
});

test('git.commit: en rama protegida o con gitCommit=approval pide aprobación', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv(); repo(E, 'master'); const dev = E.as('developer'); w(E.alpha, 'src/n.js', 'x\n');
  const e = await thrown(() => dev.call('git.commit', { message: 'cambio', paths: ['src/n.js'] })); assert.equal(e.code, 'approval_required'); assert.match(e.details.reason, /protegida master/);
  assert.equal(g(E.alpha, 'rev-list', '--count', 'HEAD').trim(), '1', 'no se confirmó nada');
  E.bridge.decideApproval('owner', e.details.approvalId, { decision: 'approve' });
  assert.equal((await dev.call('git.commit', { message: 'cambio', paths: ['src/n.js'] }, { approvalId: e.details.approvalId })).branch, 'master'); assert.equal(g(E.alpha, 'rev-list', '--count', 'HEAD').trim(), '2');
  g(E.alpha, 'checkout', '-q', '-b', 'otra'); E.bridge.updateProject('owner', 'alpha', { gitCommit: 'approval' }); w(E.alpha, 'src/m.js', 'y\n');
  assert.equal(await code(() => dev.call('git.commit', { message: 'otro', paths: ['src/m.js'] })), 'approval_required', 'configurable por proyecto');
  E.cleanup();
});

test('git.commit: rechaza añadir credenciales y deshace el add', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv(); repo(E); const dev = E.as('developer'); w(E.alpha, 'src/k.js', `const k = "${FALSA}";\n`);
  const e = await thrown(() => dev.call('git.commit', { message: 'sube clave', paths: ['src/k.js'] })); assert.equal(e.code, 'forbidden'); assert.equal(e.details.code, 'secret_in_commit');
  assert.equal(g(E.alpha, 'rev-list', '--count', 'HEAD').trim(), '1'); assert.equal(g(E.alpha, 'diff', '--cached', '--name-only').trim(), '', 'nada quedó en el índice'); E.cleanup();
});

test('los hooks de Git NO se ejecutan (son código arbitrario)', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv(); repo(E); const hook = path.join(E.alpha, '.git', 'hooks', 'pre-commit'); fs.writeFileSync(hook, `#!/bin/sh\necho ejecutado > "${path.join(E.alpha, 'hook-ejecutado.txt')}"\n`, { mode: 0o755 });
  w(E.alpha, 'src/h.js', 'x\n'); await E.as('developer').call('git.commit', { message: 'prueba hook', paths: ['src/h.js'] });
  assert.ok(!fs.existsSync(path.join(E.alpha, 'hook-ejecutado.txt')), 'el hook no debe correr'); E.cleanup();
});

test('git.push: ningún rol por defecto; con permiso, SIEMPRE aprobación; sin force ni refspecs', { skip: !hasGit && 'git no disponible' }, async () => {
  const E = makeEnv({ config: { roles: { releaser: { label: 'Release', permissions: ['fs.read', 'git.read', 'git.push'] } } } });
  repo(E); const bare = path.join(tmp('vfb-bare-'), 'remoto.git'); fs.mkdirSync(bare); g(bare, 'init', '-q', '--bare'); g(E.alpha, 'remote', 'add', 'origin', bare);
  assert.equal(await code(() => E.as('developer').call('git.push', { branch: 'feature' })), 'forbidden', 'developer no tiene git.push');
  const rel = E.as('releaser');
  for (const bad of ['+feature', 'a..b', '-f', 'feature:master', 'x y', '']) assert.equal(await code(() => rel.call('git.push', { branch: bad })), 'invalid_args', JSON.stringify(bad));
  const e = await thrown(() => rel.call('git.push', { branch: 'feature' })); assert.equal(e.code, 'approval_required');
  assert.throws(() => g(bare, 'rev-parse', '--verify', 'refs/heads/feature'), 'no se publicó sin aprobar');
  E.bridge.decideApproval('owner', e.details.approvalId, { decision: 'approve' });
  assert.equal((await rel.call('git.push', { branch: 'feature' }, { approvalId: e.details.approvalId })).pushed, true); assert.ok(g(bare, 'rev-parse', '--verify', 'refs/heads/feature').trim());
  const m = await thrown(() => rel.call('git.push', { branch: 'master' })); assert.match(m.details.reason, /protegida master/);
  assert.equal(await code(() => rel.call('git.push', { remote: 'inexistente', branch: 'feature' })), 'approval_required');
  E.cleanup();
});
