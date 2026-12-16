import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoles, AGENT_PERMISSIONS, ADMIN_PERMISSIONS, validateRole } from '../src/roles.mjs';
import { createApprovals, argsHash } from '../src/approvals.mjs';
import { makeClock, thrown } from './helpers.mjs';

test('existen los cinco roles pedidos más el propietario humano', () => {
  const r = buildRoles();
  assert.deepEqual(r.agentIds().sort(), ['architect', 'developer', 'integrator', 'production_director', 'qa']);
  assert.ok(r.has('owner')); assert.equal(r.get('owner').human, true); assert.equal(r.get('architect').label, 'Arquitecto'); assert.equal(r.get('production_director').label, 'Director de producción IA');
});

test('separación de permisos por rol (matriz)', () => {
  const r = buildRoles();
  const exp = { architect: { 'fs.write': true, 'proc.run': false, install: false, 'git.push': false }, developer: { 'proc.run': true, install: true, 'fs.delete': true, 'git.push': false }, integrator: { 'proc.powershell': true, 'proc.run': true, 'git.push': false }, qa: { 'proc.run': true, install: false, 'fs.delete': false, 'git.commit': false }, production_director: { 'proc.run': false, 'fs.write': true, install: false } };
  for (const [role, m] of Object.entries(exp)) for (const [p, v] of Object.entries(m)) assert.equal(r.can(role, p), v, `${role} ${p}`);
  for (const id of r.agentIds()) { assert.equal(r.can(id, 'git.push'), false, `${id} no tiene push por defecto`); for (const a of ADMIN_PERMISSIONS) assert.equal(r.can(id, a), false, `${id} no administra`); }
  for (const a of ADMIN_PERMISSIONS) assert.equal(r.can('owner', a), true);
  for (const p of ['fs.write', 'fs.delete', 'proc.run', 'install', 'git.commit', 'git.push']) assert.equal(r.can('owner', p), false, `el propietario no ejecuta/escribe: ${p}`);
});

test('NO existe modo sin restricciones: comodines, admin y permisos desconocidos se rechazan', () => {
  for (const p of ['*', 'admin', 'unrestricted', 'root', 'admin.tokens']) assert.throws(() => validateRole('mi_rol', { permissions: [p] }), /sin restricciones|administración|desconocido/);
  assert.throws(() => validateRole('mi_rol', { permissions: ['fs.write'] }), /write/);
  assert.throws(() => validateRole('mi_rol', { permissions: ['proc.run'] }), /executables/);
  assert.throws(() => validateRole('owner', { permissions: ['fs.read'] }), /reservado/);
  assert.throws(() => validateRole('Mal Rol', { permissions: ['fs.read'] }), /Identificador/);
  assert.ok(!AGENT_PERMISSIONS.includes('*'));
});

test('roles configurables: se añaden roles propios y se sobrescriben los de fábrica', () => {
  const r = buildRoles({ auditor: { label: 'Auditor', permissions: ['fs.read', 'git.read'] }, qa: { label: 'QA estricto', permissions: ['fs.read'] } });
  assert.ok(r.has('auditor')); assert.equal(r.can('auditor', 'fs.read'), true); assert.equal(r.can('auditor', 'fs.write'), false);
  assert.equal(r.get('qa').label, 'QA estricto'); assert.equal(r.can('qa', 'proc.run'), false);
});

const req = { sub: 'dev@alpha', role: 'developer' };
const mk = (clock = makeClock(), events = []) => ({ clock, events, ap: createApprovals({ clock, ttlSec: 600, onEvent: (t) => events.push(t) }) });

test('aprobación: solicitar → decidir → consumir una sola vez', async () => {
  const { ap, events } = mk(); const args = { path: 'package.json', content: 'x' };
  const a = ap.request({ requester: req, project: 'alpha', tool: 'fs.write', args, reason: 'sensible', summary: 's' });
  assert.equal(a.status, 'pending');
  assert.equal((await thrown(() => ap.consume(a.id, { requester: req, project: 'alpha', tool: 'fs.write', args }))).code, 'forbidden', 'pendiente no sirve');
  ap.decide(a.id, { decision: 'approve', by: 'owner' });
  assert.equal(ap.consume(a.id, { requester: req, project: 'alpha', tool: 'fs.write', args }).status, 'consumed');
  assert.equal((await thrown(() => ap.consume(a.id, { requester: req, project: 'alpha', tool: 'fs.write', args }))).code, 'forbidden', 'un solo uso');
  assert.deepEqual(events, ['approval.requested', 'approval.approved', 'approval.consumed']);
});

test('aprobación ligada a agente, proyecto, herramienta y argumentos exactos', async () => {
  const { ap } = mk(); const args = { path: 'package.json', content: 'A' };
  const a = ap.request({ requester: req, project: 'alpha', tool: 'fs.write', args, reason: 'r' }); ap.decide(a.id, { decision: 'approve', by: 'owner' });
  const casos = { 'otros argumentos': { requester: req, project: 'alpha', tool: 'fs.write', args: { ...args, content: 'B' } }, 'otro proyecto': { requester: req, project: 'beta', tool: 'fs.write', args }, 'otra herramienta': { requester: req, project: 'alpha', tool: 'fs.delete', args }, 'otro agente': { requester: { sub: 'qa@alpha', role: 'qa' }, project: 'alpha', tool: 'fs.write', args } };
  for (const [n, c] of Object.entries(casos)) assert.equal((await thrown(() => ap.consume(a.id, c))).code, 'forbidden', n);
  assert.equal(ap.consume(a.id, { requester: req, project: 'alpha', tool: 'fs.write', args }).status, 'consumed', 'los intentos fallidos no la gastan');
});

test('aprobación: caduca, se puede denegar, no se auto-aprueba y se deduplican solicitudes', async () => {
  const { ap, clock } = mk(); const args = { x: 1 };
  const a = ap.request({ requester: req, project: 'alpha', tool: 't', args, reason: 'r' });
  assert.equal(ap.request({ requester: req, project: 'alpha', tool: 't', args, reason: 'r' }).id, a.id, 'misma solicitud, mismo id');
  assert.equal((await thrown(() => ap.decide(a.id, { decision: 'approve', by: req.sub }))).code, 'forbidden', 'auto-aprobación');
  ap.decide(a.id, { decision: 'approve', by: 'owner' }); clock.advance(601_000);
  assert.equal((await thrown(() => ap.consume(a.id, { requester: req, project: 'alpha', tool: 't', args }))).code, 'forbidden'); assert.equal(ap.get(a.id).status, 'expired');
  const b = ap.request({ requester: req, project: 'alpha', tool: 't', args: { x: 2 }, reason: 'r' }); ap.decide(b.id, { decision: 'deny', by: 'owner' });
  assert.equal((await thrown(() => ap.consume(b.id, { requester: req, project: 'alpha', tool: 't', args: { x: 2 } }))).code, 'forbidden');
  assert.equal((await thrown(() => ap.decide(b.id, { decision: 'approve', by: 'owner' }))).code, 'conflict', 'ya decidida');
  assert.equal(argsHash({ a: 1, b: 2 }), argsHash({ b: 2, a: 1 }), 'hash independiente del orden de claves');
});
