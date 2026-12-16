import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, thrown, w } from './helpers.mjs';

const FALSA = ['gsk', '_', 'Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5'].join('');
const code = async (fn) => (await thrown(fn))?.code ?? null;

test('fs.write: escritura atómica con copia previa FUERA del proyecto; sin temporales', async () => {
  const E = makeEnv(); const dev = E.as('developer');
  const r1 = await dev.call('fs.write', { path: 'src/nuevo.js', content: 'export const n = 1;\n', createDirs: true });
  assert.equal(r1.bytes, 20); assert.equal(r1.backup, null); assert.equal(fs.readFileSync(path.join(E.alpha, 'src/nuevo.js'), 'utf8'), 'export const n = 1;\n');
  const r2 = await dev.call('fs.write', { path: 'src/nuevo.js', content: 'export const n = 2;\n' });
  assert.ok(r2.backup && r2.backup.startsWith('backups/')); const bk = path.join(E.dataDir, 'projects', 'alpha', r2.backup);
  assert.equal(fs.readFileSync(bk, 'utf8'), 'export const n = 1;\n', 'la copia conserva la versión anterior');
  assert.ok(!bk.startsWith(E.alpha), 'la copia no está dentro del proyecto');
  assert.deepEqual(fs.readdirSync(path.join(E.alpha, 'src')).filter((f) => f.includes('vfb-tmp')), []);
  assert.equal(await code(() => dev.call('fs.write', { path: 'carpeta-nueva/x.js', content: 'x' })), 'not_found', 'sin createDirs no crea carpetas');
  E.cleanup();
});

test('fs.write: rutas protegidas, fuera del proyecto y credenciales en el contenido se rechazan', async () => {
  const E = makeEnv(); const dev = E.as('developer');
  for (const [p, c] of [['.env', 'path_denied'], ['viral-factory-gateway/.env', 'path_denied'], ['.git/config', 'path_denied'], ['node_modules/x/i.js', 'path_denied'], ['../fuera.txt', 'path_invalid'], ['C:\\Windows\\x.txt', 'path_outside_project'], ['src/CON', 'path_invalid'], ['src/a:b', 'path_invalid']]) assert.equal(await code(() => dev.call('fs.write', { path: p, content: 'x' })), c, p);
  assert.equal(await code(() => dev.call('fs.write', { path: 'src/k.js', content: `const k = "${FALSA}";` })), 'forbidden');
  assert.ok(!fs.existsSync(path.join(E.alpha, 'src/k.js')), 'no se escribió nada');
  E.cleanup();
});

test('fs.write: el proyecto debe estar autorizado para escritura y el rol debe poder escribir esa ruta', async () => {
  const E = makeEnv({ writeAlpha: false });
  assert.equal(await code(() => E.as('developer').call('fs.write', { path: 'src/a.js', content: 'x' })), 'forbidden', 'proyecto sin escritura');
  E.bridge.updateProject('t', 'alpha', { write: true });
  assert.equal((await E.as('developer').call('fs.write', { path: 'src/a.js', content: 'x' })).bytes, 1);
  assert.equal(await code(() => E.as('architect').call('fs.write', { path: 'src/a.js', content: 'x' })), 'forbidden', 'arquitecto no escribe código');
  assert.equal((await E.as('architect').call('fs.write', { path: 'docs/ARQ.md', content: '# a', createDirs: true })).bytes, 3);
  assert.equal(await code(() => E.as('qa').call('fs.write', { path: 'src/a.js', content: 'x' })), 'forbidden', 'qa no escribe código');
  assert.equal((await E.as('qa').call('fs.write', { path: 'tests/a.test.js', content: 'x', createDirs: true })).bytes, 1);
  assert.equal(await code(() => E.as('production_director').call('fs.write', { path: 'src/a.js', content: 'x' })), 'forbidden');
  assert.equal((await E.as('production_director').call('fs.write', { path: 'guion.md', content: 'x' })).bytes, 1);
  E.cleanup();
});

test('fs.write: archivo sensible → aprobación del propietario, un solo uso y ligada al contenido exacto', async () => {
  const E = makeEnv(); const dev = E.as('developer'); const args = { path: 'package.json', content: '{"name":"alpha","version":"2"}' };
  const e1 = await thrown(() => dev.call('fs.write', args)); assert.equal(e1.code, 'approval_required'); const id = e1.details.approvalId; assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(E.alpha, 'package.json'), 'utf8')).version, undefined, 'no se escribió sin aprobar');
  assert.equal(await code(() => dev.call('fs.write', args, { approvalId: id })), 'forbidden', 'pendiente aún no sirve');
  E.bridge.decideApproval('owner', id, { decision: 'approve' });
  assert.equal(await code(() => dev.call('fs.write', { ...args, content: '{"name":"otro"}' }, { approvalId: id })), 'forbidden', 'contenido distinto');
  assert.equal(await code(() => E.as('integrator').call('fs.write', args, { approvalId: id })), 'forbidden', 'otro agente');
  assert.equal((await dev.call('fs.write', args, { approvalId: id })).path, 'package.json');
  assert.equal(JSON.parse(fs.readFileSync(path.join(E.alpha, 'package.json'), 'utf8')).version, '2');
  assert.equal(await code(() => dev.call('fs.write', args, { approvalId: id })), 'forbidden', 'un solo uso');
  E.cleanup();
});

test('fs.write: conflicto por sha256 y protección contra reescribir secretos que se vieron redactados', async () => {
  const E = makeEnv(); const dev = E.as('developer');
  const rd = await dev.call('fs.read', { path: 'src/app.js' });
  await dev.call('fs.write', { path: 'src/app.js', content: 'cambio externo\n' });
  assert.equal(await code(() => dev.call('fs.write', { path: 'src/app.js', content: 'mio', expectedSha256: rd.sha256 })), 'conflict');
  w(E.alpha, 'src/userscript.js', `const k = "${FALSA}";\n`);
  const r = await dev.call('fs.read', { path: 'src/userscript.js' }); assert.equal(r.redacted, true); assert.ok(!r.content.includes(FALSA)); assert.ok(r.content.includes('[REDACTADO]'));
  assert.equal(await code(() => dev.call('fs.write', { path: 'src/userscript.js', content: r.content })), 'conflict', 'escribirlo destruiría la clave original');
  assert.ok(fs.readFileSync(path.join(E.alpha, 'src/userscript.js'), 'utf8').includes(FALSA), 'el original sigue intacto');
  E.cleanup();
});

test('fs.read / fs.list / fs.search: ocultan credenciales y rutas privadas, y limitan tamaño', async () => {
  const E = makeEnv(); const qa = E.as('qa');
  w(E.alpha, '.env', 'GROQ_API_KEYS=zzzz1234abcd\n'); w(E.alpha, 'public/assets/.env_34a39447', 'X=1'); w(E.alpha, 'viral-factory-gateway/data/gateway-state.json', '{}'); w(E.alpha, 'node_modules/p/i.js', 'palabraunica'); w(E.alpha, 'src/doc.txt', 'palabraunica en doc\n'); w(E.alpha, 'big.txt', 'a'.repeat(1_500_000)); fs.writeFileSync(path.join(E.alpha, 'bin.dat'), Buffer.from([0, 1, 2, 0, 255]));
  for (const p of ['.env', 'public/assets/.env_34a39447', 'viral-factory-gateway/data/gateway-state.json']) assert.equal(await code(() => qa.call('fs.read', { path: p })), 'path_denied', p);
  const l = await qa.call('fs.list', { path: '.' }); assert.ok(!l.entries.some((e) => e.path === '.env')); assert.ok(l.hidden >= 1); assert.ok(l.entries.some((e) => e.path === 'src'));
  const deep = await qa.call('fs.list', { path: '.', depth: 3 }); assert.ok(!deep.entries.some((e) => /\.env_|gateway-state|data\//.test(e.path)), 'nada protegido aparece ni en profundidad');
  const s = await qa.call('fs.search', { query: 'palabraunica' }); assert.deepEqual(s.matches.map((m) => m.path), ['src/doc.txt'], 'ignora node_modules');
  const big = await qa.call('fs.read', { path: 'big.txt' }); assert.equal(big.truncated, true); assert.ok(big.content.length <= 1024 * 1024);
  assert.equal((await qa.call('fs.read', { path: 'bin.dat' })).binary, true);
  assert.equal(await code(() => qa.call('fs.read', { path: 'src' })), 'invalid_args'); assert.equal(await code(() => qa.call('fs.read', { path: 'no-existe.txt' })), 'not_found');
  assert.equal(await code(() => qa.call('fs.read', { path: '../beta/src/b.js' })), 'path_invalid');
  E.cleanup();
});

test('fs.delete: siempre aprobación; mueve a papelera recuperable; no borra la raíz ni credenciales', async () => {
  const E = makeEnv(); const dev = E.as('developer'); w(E.alpha, 'src/sobra.js', 'contenido importante');
  const e = await thrown(() => dev.call('fs.delete', { path: 'src/sobra.js' })); assert.equal(e.code, 'approval_required'); assert.match(e.details.summary, /papelera/);
  assert.ok(fs.existsSync(path.join(E.alpha, 'src/sobra.js')), 'sigue ahí hasta aprobar');
  E.bridge.decideApproval('owner', e.details.approvalId, { decision: 'approve' });
  const r = await dev.call('fs.delete', { path: 'src/sobra.js' }, { approvalId: e.details.approvalId });
  assert.ok(!fs.existsSync(path.join(E.alpha, 'src/sobra.js'))); assert.equal(r.recoverable, true);
  assert.equal(fs.readFileSync(path.join(E.dataDir, 'projects', 'alpha', r.movedTo), 'utf8'), 'contenido importante', 'recuperable desde la papelera');
  assert.equal(await code(() => dev.call('fs.delete', { path: '.' })), 'forbidden'); assert.equal(await code(() => dev.call('fs.delete', { path: '.env' })), 'path_denied');
  assert.equal(await code(() => E.as('architect').call('fs.delete', { path: 'README.md' })), 'forbidden', 'sin permiso fs.delete');
  assert.equal(await code(() => E.as('qa').call('fs.delete', { path: 'README.md' })), 'forbidden');
  E.cleanup();
});

test('fs.backup copia un archivo a la carpeta privada del proyecto', async () => {
  const E = makeEnv(); const r = await E.as('qa').call('fs.backup', { path: 'README.md' });
  assert.equal(fs.readFileSync(path.join(E.dataDir, 'projects', 'alpha', r.backup), 'utf8'), '# Alpha\n'); assert.equal(await code(() => E.as('qa').call('fs.backup', { path: '.env' })), 'path_denied'); E.cleanup();
});
