import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, thrown } from './helpers.mjs';

const code = async (fn) => (await thrown(fn))?.code ?? null;
const FALSA = ['gsk', '_', 'Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5'].join('');

test('tareas: ciclo de vida, filtros, notas y validación de responsable', async () => {
  const E = makeEnv(); const arq = E.as('architect'); const dev = E.as('developer');
  const t = await arq.call('task.create', { title: 'Diseñar el puente', description: 'Arquitectura', assignee: 'developer' });
  assert.equal(t.status, 'todo'); assert.equal(t.createdBy, 'architect');
  assert.equal((await dev.call('task.update', { id: t.id, status: 'doing', note: 'empiezo' })).status, 'doing');
  assert.equal((await dev.call('task.list', { status: 'doing' })).tasks.length, 1); assert.equal((await dev.call('task.list', { status: 'done' })).tasks.length, 0); assert.equal((await dev.call('task.list', { assignee: 'developer' })).tasks.length, 1);
  assert.equal(await code(() => arq.call('task.create', { title: 'x', assignee: 'robot' })), 'invalid_args'); assert.equal(await code(() => arq.call('task.create', { title: 'ab' })), 'invalid_args'); assert.equal(await code(() => dev.call('task.update', { id: t.id, status: 'inventado' })), 'invalid_args');
  E.cleanup();
});

test('comunicación entre agentes: envío, bandeja por rol, acuse y destinatarios válidos', async () => {
  const E = makeEnv(); const arq = E.as('architect'); const dev = E.as('developer'); const qa = E.as('qa');
  const m = await arq.call('agent.send', { to: 'developer', subject: 'Revisa el diseño', body: 'Ver ARCHITECTURE.md' });
  assert.equal((await dev.call('agent.inbox', {})).messages.length, 1); assert.equal((await qa.call('agent.inbox', {})).messages.length, 0, 'solo el destinatario lo ve');
  assert.equal((await qa.call('agent.ack', { ids: [m.id] })).acknowledged, 0, 'otro rol no puede acusar');
  assert.equal((await dev.call('agent.ack', { ids: [m.id] })).acknowledged, 1); assert.equal((await dev.call('agent.inbox', {})).messages.length, 0); assert.equal((await dev.call('agent.inbox', { unread: false })).messages.length, 1);
  assert.equal(await code(() => arq.call('agent.send', { to: 'robot', subject: 's', body: 'b' })), 'invalid_args'); assert.equal((await arq.call('agent.send', { to: 'owner', subject: 'aviso', body: 'para el humano' })).to, 'owner');
  E.cleanup();
});

test('lo que escriben los agentes (tareas, mensajes, memoria) se redacta antes de guardarse', async () => {
  const E = makeEnv(); const arq = E.as('architect'); const dev = E.as('developer');
  await arq.call('task.create', { title: 'Revisar clave', description: `la clave es ${FALSA}` }); await arq.call('memory.add', { text: `GROQ_API_KEYS=abcd1234efgh y ${FALSA}` }); await arq.call('agent.send', { to: 'developer', subject: 's', body: `usa ${FALSA}` });
  const all = JSON.stringify([await dev.call('task.list', {}), await dev.call('memory.get', {}), await dev.call('agent.inbox', {})]);
  assert.ok(!all.includes('Zq8Lm2Xp7') && !all.includes('abcd1234efgh')); assert.ok(all.includes('[REDACTADO]')); E.cleanup();
});

test('memoria del proyecto: acumula notas con rol y fecha; project.info describe el rol', async () => {
  const E = makeEnv(); const arq = E.as('architect');
  await arq.call('memory.add', { text: 'Decisión: el puente solo escucha en loopback' }); await arq.call('memory.add', { text: 'Segunda\nnota con salto' });
  const txt = (await arq.call('memory.get', {})).text; assert.match(txt, /^- \[2026-12-09 architect\] Decisión/m); assert.equal(txt.trim().split('\n').length, 2, 'los saltos de línea se aplanan');
  const info = await arq.call('project.info', {}); assert.equal(info.id, 'alpha'); assert.equal(info.role.id, 'architect'); assert.ok(info.role.permissions.includes('fs.write')); assert.deepEqual(info.protectedBranches, ['master', 'main']);
  E.cleanup();
});
