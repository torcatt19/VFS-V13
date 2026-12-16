import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBridge } from '../src/bridge.mjs';
import { makeEnv, thrown, tmp, rm, w, dangerousRoots } from './helpers.mjs';

const code = async (fn) => (await thrown(fn))?.code ?? null;

test('separación de roles: cada rol solo ve y usa sus herramientas', async () => {
  const E = makeEnv();
  const names = (role) => E.bridge.describeTools(E.principal(role).principal).map((t) => t.name);
  assert.ok(!names('architect').includes('proc.run')); assert.ok(names('developer').includes('proc.run')); assert.ok(!names('qa').includes('fs.delete')); assert.ok(!names('production_director').includes('git.commit'));
  assert.ok(names('developer').includes('git.commit')); assert.ok(!names('developer').includes('git.push'), 'nadie tiene push por defecto');
  assert.equal(await code(() => E.as('architect').call('proc.run', { exe: 'node', args: ['--test'] })), 'forbidden');
  assert.equal(await code(() => E.as('production_director').call('fs.delete', { path: 'README.md' })), 'forbidden');
  assert.equal(await code(() => E.as('qa').call('git.commit', { message: 'x', paths: ['README.md'] })), 'forbidden');
  assert.equal(await code(() => E.as('developer').call('git.push', { branch: 'x' })), 'forbidden');
  assert.equal(await code(() => E.as('developer').call('no.existe', {})), 'not_found');
  const o = E.owner(); assert.equal(await code(() => E.bridge.invoke(o, 'fs.write', { project: 'alpha', args: { path: 'a.txt', content: 'x' } })), 'forbidden', 'el propietario tampoco escribe por el puente');
  assert.equal((await E.bridge.invoke(o, 'fs.read', { project: 'alpha', args: { path: 'README.md' } })).path, 'README.md');
  E.cleanup();
});

test('rechaza un approvalId cuando la operaci?n no requiere aprobaci?n', async () => {
  const E = makeEnv();
  const dev = E.as('developer');

  const normal = await dev.call('fs.read', { path: 'README.md' });
  assert.equal(normal.path, 'README.md');

  const rejected = await thrown(() =>
    dev.call('fs.read', { path: 'README.md' }, { approvalId: 'approval-ficticia' })
  );

  assert.ok(rejected, 'un approvalId inesperado debe rechazarse');
  assert.equal(rejected.code, 'forbidden');

  E.cleanup();
});

test('validación estricta de argumentos: campos desconocidos, tipos y límites', async () => {
  const E = makeEnv(); const dev = E.as('developer');
  assert.equal(await code(() => dev.call('fs.read', { path: 'a', extra: 1 })), 'invalid_args'); assert.equal(await code(() => dev.call('fs.read', {})), 'invalid_args');
  assert.equal(await code(() => dev.call('fs.read', { path: 5 })), 'invalid_args'); assert.equal(await code(() => dev.call('fs.read', { path: 'a\0b' })), 'invalid_args');
  assert.equal(await code(() => dev.call('proc.run', { exe: 'cmd', args: [] })), 'invalid_args'); assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: 'x' })), 'invalid_args');
  assert.equal(await code(() => dev.call('fs.search', { query: 'a' })), 'invalid_args', 'consulta demasiado corta');
  E.cleanup();
});

test('aislamiento: un token pertenece a UN proyecto y los datos de cada proyecto no se mezclan', async () => {
  const E = makeEnv(); const a = E.as('developer', 'alpha'); const b = E.as('developer', 'beta');
  const mism = await thrown(() => a.call('fs.read', { path: 'src/b.js' }, { project: 'beta' })); assert.equal(mism.code, 'forbidden'); assert.equal(mism.details.code, 'project_mismatch');
  assert.equal(await code(() => a.call('fs.read', { path: '../beta/src/b.js' })), 'path_invalid');
  assert.equal(await code(() => a.call('fs.read', { path: path.join(E.beta, 'src', 'b.js') })), 'path_outside_project');
  assert.equal((await b.call('fs.read', { path: 'src/b.js' })).path, 'src/b.js');
  const arq = E.as('architect', 'alpha'); const t = await arq.call('task.create', { title: 'Tarea solo de alpha' });
  await arq.call('memory.add', { text: 'decisión de alpha' }); await arq.call('agent.send', { to: 'developer', subject: 's', body: 'solo para alpha' });
  assert.deepEqual((await b.call('task.list', {})).tasks, [], 'beta no ve tareas de alpha'); assert.equal((await b.call('memory.get', {})).text, ''); assert.deepEqual((await b.call('agent.inbox', {})).messages, []);
  assert.equal((await a.call('task.list', {})).tasks[0].id, t.id); assert.equal((await a.call('agent.inbox', {})).messages.length, 1);
  assert.equal(await code(() => a.call('task.update', { id: 999 })), 'not_found');
  assert.ok(fs.existsSync(path.join(E.dataDir, 'projects', 'alpha', 'tasks.json'))); assert.ok(!fs.existsSync(path.join(E.dataDir, 'projects', 'beta', 'tasks.json')));
  E.cleanup();
});

test('registro de proyectos: sin solapes, sin raíces peligrosas, y un proyecto retirado invalida sus tokens', async () => {
  const E = makeEnv(); fs.mkdirSync(path.join(E.alpha, 'sub'));
  assert.equal(await code(() => E.bridge.addProject('t', { id: 'hijo', root: path.join(E.alpha, 'sub') })), 'conflict', 'dentro de otro proyecto');
  assert.equal(await code(() => E.bridge.addProject('t', { id: 'padre', root: E.base })), 'conflict', 'contiene otros proyectos');
  assert.equal(await code(() => E.bridge.addProject('t', { id: 'alpha', root: E.alpha })), 'conflict', 'id duplicado');
  for (const root of dangerousRoots()) assert.equal(await code(() => E.bridge.addProject('t', { id: 'peligro', root })), 'path_denied', root);
  assert.equal(await code(() => E.bridge.addProject('t', { id: 'peligro', root: 'relativa' })), 'bad_request'); assert.equal(await code(() => E.bridge.addProject('t', { id: 'X', root: E.alpha })), 'bad_request'); assert.equal(await code(() => E.bridge.addProject('t', { id: 'ghost', root: path.join(E.base, 'nada') })), 'bad_request');
  const tok = E.principal('developer', 'beta').token; E.bridge.projects.remove('beta');
  assert.equal(await code(() => E.bridge.authenticate(tok)), 'forbidden', 'token de un proyecto retirado');
  E.cleanup();
});

test('la carpeta de datos del puente dentro de un proyecto queda inaccesible para los agentes', async () => {
  const base = tmp(); const proj = path.join(base, 'proy'); fs.mkdirSync(proj); w(proj, 'a.txt', 'x');
  const bridge = createBridge({ dataDir: path.join(proj, '.puente-datos'), config: { limits: { rateCapacity: 1000 } }, grantOptions: { home: '/nada' } });
  bridge.addProject('t', { id: 'proy', root: proj, write: true });
  const tok = bridge.issueToken('t', { role: 'developer', project: 'proy', ttlSec: 600 }); const pr = bridge.authenticate(tok.token);
  for (const f of ['.puente-datos/bridge.secret', '.puente-datos/audit.jsonl', '.puente-datos/projects.json']) assert.equal(await code(() => bridge.invoke(pr, 'fs.read', { args: { path: f } })), 'path_denied', f);
  assert.equal(await code(() => bridge.invoke(pr, 'fs.write', { args: { path: '.puente-datos/audit.jsonl', content: 'x' } })), 'path_denied');
  const l = await bridge.invoke(pr, 'fs.list', { args: { path: '.' } }); assert.ok(!l.entries.some((e) => e.path.startsWith('.puente-datos')));
  bridge.close(); rm(base);
});

test('auditoría integral: registra éxitos, denegaciones, aprobaciones y administración, sin contenidos ni tokens', async () => {
  const E = makeEnv(); const dev = E.as('developer'); const SENTINELA = 'CONTENIDO_SENTINELA_12345';
  await dev.call('fs.write', { path: 'src/x.js', content: `// ${SENTINELA}\n` });
  await thrown(() => dev.call('fs.read', { path: '.env' })); await thrown(() => E.as('architect').call('proc.run', { exe: 'node', args: [] }));
  const e = await thrown(() => dev.call('fs.write', { path: 'package.json', content: '{}' })); E.bridge.decideApproval('owner', e.details.approvalId, { decision: 'approve' });
  const raw = fs.readFileSync(path.join(E.dataDir, 'audit.jsonl'), 'utf8'); const recs = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l).event);
  assert.ok(recs.some((r) => r.action === 'bridge.start')); assert.ok(recs.some((r) => r.action === 'project.add' && r.project === 'alpha'));
  assert.ok(recs.some((r) => r.action === 'token.issue' && r.targetRole === 'developer'));
  assert.ok(recs.some((r) => r.tool === 'fs.write' && r.outcome === 'ok' && r.args.bytes > 0));
  assert.ok(recs.some((r) => r.tool === 'fs.read' && r.outcome === 'error' && r.code === 'path_denied'), 'denegación registrada');
  assert.ok(recs.some((r) => r.tool === 'proc.run' && r.code === 'forbidden' && r.role === 'architect'));
  assert.ok(recs.some((r) => r.action === 'approval.requested') && recs.some((r) => r.action === 'approval.approved' && r.decidedBy === 'owner'));
  assert.ok(!raw.includes(SENTINELA), 'el contenido escrito nunca va a la auditoría'); assert.ok(!raw.includes('vfb1.'), 'ningún token en la auditoría'); assert.ok(!raw.includes(fs.readFileSync(path.join(E.dataDir, 'bridge.secret', ''), 'utf8')), 'ni la clave de firma');
  assert.equal(E.bridge.audit.verify().ok, true);
  E.cleanup();
});

test('integridad de la auditoría a través del puente: alterar un registro se detecta y tras reiniciar continúa', async () => {
  const E = makeEnv(); await E.as('qa').call('fs.read', { path: 'README.md' });
  assert.equal(E.bridge.audit.verify().ok, true);
  const b2 = createBridge({ dataDir: E.dataDir, clock: E.clock, grantOptions: { home: '/nada' } }); // reinicio
  assert.ok(b2.projects.get('alpha'), 'los proyectos persisten'); assert.equal(b2.audit.verify().ok, true); b2.close();
  const f = path.join(E.dataDir, 'audit.jsonl'); const ls = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); const r = JSON.parse(ls[3]); r.event.actor = 'intruso'; ls[3] = JSON.stringify(r); fs.writeFileSync(f, ls.join('\n') + '\n');
  const v = E.bridge.audit.verify(); assert.equal(v.ok, false); assert.equal(v.brokenAt, r.seq);
  E.cleanup();
});

test('recuperación ante errores: datos dañados o fallos no rompen el puente ni sus servicios', async () => {
  const E = makeEnv(); const arq = E.as('architect');
  await arq.call('task.create', { title: 'primera tarea' }); fs.writeFileSync(path.join(E.dataDir, 'projects', 'alpha', 'tasks.json'), '{corrupto');
  assert.deepEqual((await arq.call('task.list', {})).tasks, [], 'tareas ilegibles → vacío, sin caída'); assert.equal((await arq.call('task.create', { title: 'tras el daño' })).id, 1);
  assert.equal(await code(() => arq.call('fs.read', { path: 'src' })), 'invalid_args'); assert.equal((await arq.call('fs.read', { path: 'README.md' })).path, 'README.md');
  fs.appendFileSync(path.join(E.dataDir, 'audit.jsonl'), '{"seq":99,"parcial'); // corte de luz a mitad de escritura
  const b2 = createBridge({ dataDir: E.dataDir, clock: E.clock, grantOptions: { home: '/nada' } });
  assert.equal(b2.audit.verify().ok, false, 'el daño queda señalado'); assert.doesNotThrow(() => b2.audit.append({ actor: 'system', action: 'sigue' }), 'pero puede seguir registrando'); b2.close();
  E.cleanup();
});

test('límite de solicitudes por token', async () => {
  const E = makeEnv({ config: { limits: { rateCapacity: 3, rateRefillPerSec: 0.001 } } });
  const t = E.bridge.issueToken('t', { role: 'qa', project: 'alpha', ttlSec: 600 }).token;
  for (let i = 0; i < 3; i += 1) E.bridge.authenticate(t);
  const e = await thrown(() => E.bridge.authenticate(t)); assert.equal(e.code, 'rate_limited'); assert.ok(e.details.retryAfterSec >= 1);
  const t2 = E.bridge.issueToken('t', { role: 'qa', project: 'alpha', ttlSec: 600 }).token; assert.ok(E.bridge.authenticate(t2), 'otro token tiene su propio cubo');
  E.cleanup();
});

test('tokens: expirado, revocado y de rol retirado se rechazan al autenticar', async () => {
  const E = makeEnv(); const { token, claims } = E.principal('developer');
  assert.ok(E.bridge.authenticate(token)); E.clock.advance(3601 * 1000);
  assert.equal(await code(() => E.bridge.authenticate(token)), 'token_expired');
  const t2 = E.bridge.issueToken('t', { role: 'qa', project: 'alpha', ttlSec: 600 }); E.bridge.revokeToken('owner', t2.claims.jti);
  assert.equal(await code(() => E.bridge.authenticate(t2.token)), 'token_revoked');
  assert.equal(await code(() => E.bridge.issueToken('t', { role: 'owner', project: 'alpha' })), 'forbidden', 'tokens de propietario solo por CLI');
  assert.equal(await code(() => E.bridge.issueToken('t', { role: 'qa', project: 'inexistente' })), 'invalid_args'); assert.equal(await code(() => E.bridge.issueToken('t', { role: 'hacker', project: 'alpha' })), 'invalid_args');
  assert.ok(claims.exp > 0); E.cleanup();
});
