import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, w, dangerousRoots } from './helpers.mjs';
import { boot } from './http-helper.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer, assertLoopbackHost } from '../src/server.mjs';

const abiertos = [];
// Si un test falla antes de close(), el servidor quedaría abierto y el proceso no terminaría: se cierra siempre.
afterEach(async () => { for (const c of abiertos.splice(0)) await c(); });

async function setup(opts = {}, envOpts = {}) {
  const E = makeEnv(envOpts); const S = await boot(E.bridge, opts); let cerrado = false;
  const close = async () => { if (cerrado) return; cerrado = true; await S.close(); E.cleanup(); };
  abiertos.push(close);
  return { E, S, close, owner: E.ownerToken(), agent: (r = 'developer', p = 'alpha') => E.principal(r, p).token };
}

test('solo escucha en loopback: cualquier otra dirección se rechaza', async () => {
  const E = makeEnv();
  for (const h of ['0.0.0.0', '::', '192.168.1.10', '10.0.0.5', 'example.com', '', '127.0.0.1.evil.com']) assert.throws(() => assertLoopbackHost(h), /127\.0\.0\.1/, h);
  await assert.rejects(() => startServer(E.bridge, { host: '0.0.0.0', port: 0 }), /127\.0\.0\.1|loopback|solo puede/);
  assert.equal(assertLoopbackHost('localhost'), '127.0.0.1'); assert.equal(assertLoopbackHost('::1'), '::1'); E.cleanup();
});

test('health público y mínimo; cabeceras de seguridad; sin CORS', async () => {
  const { S, close } = await setup();
  const r = await S.call('GET', '/v1/health'); assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.json).sort(), ['ok', 'service', 'version']);
  assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.headers['x-content-type-options'], 'nosniff'); assert.ok(!('access-control-allow-origin' in r.headers));
  assert.equal(S.host, '127.0.0.1'); await close();
});

test('autenticación: sin token, token falso, token expirado y revocado → 401 con errores sin filtraciones', async () => {
  const { E, S, close, agent } = await setup(); const tok = agent();
  assert.equal((await S.call('GET', '/v1/whoami')).status, 401);
  for (const bad of ['vfb1.abc.def', 'nada', 'x'.repeat(100)]) { const r = await S.call('GET', '/v1/whoami', { token: bad }); assert.equal(r.status, 401); assert.equal(r.json.error.code, 'token_invalid'); }
  assert.equal((await S.call('GET', '/v1/whoami', { token: tok })).json.principal.role, 'developer');
  const t = E.bridge.issueToken('t', { role: 'qa', project: 'alpha', ttlSec: 30 }); E.clock.advance(31_000);
  const exp = await S.call('GET', '/v1/whoami', { token: t.token }); assert.equal(exp.status, 401); assert.equal(exp.json.error.code, 'token_expired');
  const t2 = E.bridge.issueToken('t', { role: 'qa', project: 'alpha', ttlSec: 600 }); E.bridge.revokeToken('owner', t2.claims.jti);
  assert.equal((await S.call('GET', '/v1/whoami', { token: t2.token })).json.error.code, 'token_revoked');
  const txt = (await S.call('GET', '/v1/whoami', { token: 'vfb1.x.y' })).text; assert.ok(!/at |\.mjs|node_modules|\/tmp\//.test(txt), 'sin stack ni rutas internas'); await close();
});

test('Host y Origin: anti DNS-rebinding y anti solicitudes desde páginas web', async () => {
  const { S, close, agent } = await setup(); const token = agent();
  for (const host of ['evil.example', `127.0.0.1.evil.com:${S.port}`, `localhost.evil.com:${S.port}`, '127.0.0.1:9999', 'localhost']) { const r = await S.call('GET', '/v1/whoami', { token, host }); assert.equal(r.status, 403, host); assert.equal(r.json.error.details.code, 'host_not_allowed'); }
  assert.equal((await S.call('GET', '/v1/whoami', { token, host: `localhost:${S.port}` })).status, 200); assert.equal((await S.call('GET', '/v1/health', { host: 'evil.example' })).status, 403, 'ni siquiera health con Host ajeno');
  for (const origin of ['http://evil.example', 'http://localhost:3000', 'null']) { const r = await S.call('GET', '/v1/whoami', { token, headers: { origin } }); assert.equal(r.status, 403, origin); assert.equal(r.json.error.details.code, 'origin_not_allowed'); }
  assert.equal((await S.call('OPTIONS', '/v1/whoami', { headers: { origin: 'http://evil.example', 'access-control-request-method': 'GET' } })).status, 403, 'sin preflight CORS'); await close();
});

test('Origin permitido solo si el propietario lo configura explícitamente', async () => {
  const { S, close, agent } = await setup({ allowedOrigins: ['http://localhost:3000'] }); const token = agent();
  assert.equal((await S.call('GET', '/v1/whoami', { token, headers: { origin: 'http://localhost:3000' } })).status, 200); assert.equal((await S.call('GET', '/v1/whoami', { token, headers: { origin: 'http://localhost:3001' } })).status, 403); await close();
});

test('formato de solicitud: Content-Type JSON, JSON válido, objeto, tamaño máximo y métodos', async () => {
  const { S, close, agent } = await setup({}, { config: { limits: { maxBodyBytes: 2000 } } }); const token = agent('developer');
  const body = { args: { path: 'README.md' } };
  assert.equal((await S.call('POST', '/v1/tools/fs.read', { token, body })).status, 200);
  assert.equal((await S.call('POST', '/v1/tools/fs.read', { token, raw: JSON.stringify(body), headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await S.call('POST', '/v1/tools/fs.read', { token, raw: '{roto' })).status, 400); assert.equal((await S.call('POST', '/v1/tools/fs.read', { token, raw: '[1,2]' })).status, 400); assert.equal((await S.call('POST', '/v1/tools/fs.read', { token, raw: 'null' })).status, 400);
  assert.equal((await S.call('POST', '/v1/tools/fs.read', { token, body: { args: { path: 'a'.repeat(5000) } } })).status, 413);
  for (const m of ['PUT', 'OPTIONS', 'TRACE']) assert.equal((await S.call(m, '/v1/whoami', { token })).status, 405, m);
  assert.equal((await S.call('GET', '/v1/inexistente', { token })).status, 404); assert.equal((await S.call('POST', '/v1/tools/..%2f..%2fetc', { token, body })).status, 404); await close();
});

test('herramientas por HTTP: traversal y rutas protegidas se rechazan; el rol limita lo visible', async () => {
  const { E, S, close, agent } = await setup(); const dev = agent('developer'); const arq = agent('architect'); w(E.alpha, '.env', 'GROQ_API_KEYS=zzzz1234abcd');
  const call = (token, tool, args) => S.call('POST', `/v1/tools/${tool}`, { token, body: { args } });
  assert.equal((await call(dev, 'fs.read', { path: '../../etc/passwd' })).json.error.code, 'path_invalid'); assert.equal((await call(dev, 'fs.read', { path: '..\\..\\Windows\\win.ini' })).json.error.code, 'path_invalid');
  assert.equal((await call(dev, 'fs.read', { path: '.env' })).json.error.code, 'path_denied'); assert.equal((await call(dev, 'fs.read', { path: '/etc/passwd' })).json.error.code, 'path_outside_project');
  const tools = (await S.call('GET', '/v1/tools', { token: arq })).json.tools.map((t) => t.name); assert.ok(tools.includes('fs.read') && !tools.includes('proc.run'));
  assert.equal((await call(arq, 'proc.run', { exe: 'node', args: [] })).status, 403); assert.ok(!JSON.stringify((await call(dev, 'fs.list', { path: '.' })).json).includes('.env"'));
  const ok = await call(dev, 'fs.read', { path: 'README.md' }); assert.equal(ok.status, 200); assert.equal(ok.json.ok, true); assert.equal(ok.json.result.content, '# Alpha\n'); await close();
});

test('administración: solo el propietario emite tokens, autoriza proyectos y ve todo', async () => {
  const { E, S, close, owner, agent } = await setup(); const dev = agent('developer');
  assert.equal((await S.call('POST', '/v1/tokens', { token: dev, body: { role: 'qa', project: 'alpha' } })).status, 403); assert.equal((await S.call('POST', '/v1/projects', { token: dev, body: { id: 'zzz', root: E.base } })).status, 403);
  assert.equal((await S.call('GET', '/v1/sessions', { token: dev })).status, 403); assert.equal((await S.call('GET', '/v1/audit', { token: dev })).status, 403);
  const issued = await S.call('POST', '/v1/tokens', { token: owner, body: { role: 'qa', project: 'alpha', ttlSec: 600 } }); assert.equal(issued.status, 200);
  assert.equal((await S.call('GET', '/v1/whoami', { token: issued.json.token })).json.principal.role, 'qa');
  assert.equal((await S.call('POST', '/v1/tokens', { token: owner, body: { role: 'owner', project: 'alpha' } })).status, 403, 'tokens de propietario solo por CLI'); assert.equal((await S.call('POST', '/v1/tokens', { token: owner, body: { role: 'qa', project: 'alpha', ttlSec: 99999999 } })).status, 400);
  assert.equal((await S.call('POST', '/v1/projects', { token: owner, body: { id: 'peligro', root: dangerousRoots()[1] } })).json.error.code, 'path_denied');
  const pa = (await S.call('GET', '/v1/projects', { token: dev })).json.projects; assert.deepEqual(pa.map((p) => p.id), ['alpha']); assert.ok(!('root' in pa[0]), 'el agente no ve rutas absolutas');
  const po = (await S.call('GET', '/v1/projects', { token: owner })).json.projects; assert.equal(po.length, 2); assert.ok(po[0].root);
  assert.ok((await S.call('GET', '/v1/sessions', { token: owner })).json.sessions.length >= 2);
  const rv = await S.call('DELETE', `/v1/tokens/${issued.json.claims.jti}`, { token: owner }); assert.equal(rv.status, 200); assert.equal((await S.call('GET', '/v1/whoami', { token: issued.json.token })).json.error.code, 'token_revoked');
  assert.equal((await S.call('PATCH', '/v1/projects/alpha', { token: owner, body: { root: dangerousRoots()[1] } })).status, 400, 'la raíz no se cambia por PATCH'); await close();
});

test('aprobaciones por HTTP: el agente pide, no puede aprobarse; el propietario decide', async () => {
  const { S, close, owner, agent, E } = await setup(); const dev = agent('developer');
  const body = { args: { path: 'package.json', content: '{"name":"alpha","x":1}' } };
  const a = await S.call('POST', '/v1/tools/fs.write', { token: dev, body }); assert.equal(a.status, 403); assert.equal(a.json.error.code, 'approval_required'); const id = a.json.error.details.approvalId;
  assert.equal((await S.call('POST', `/v1/approvals/${id}/decision`, { token: dev, body: { decision: 'approve' } })).status, 403, 'el agente no se aprueba a sí mismo');
  assert.equal((await S.call('GET', '/v1/approvals', { token: dev })).json.approvals.length, 1); assert.equal((await S.call('GET', '/v1/approvals?status=pending', { token: owner })).json.approvals[0].id, id);
  assert.equal((await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { ...body, approvalId: id } })).status, 403, 'aún pendiente');
  const d = await S.call('POST', `/v1/approvals/${id}/decision`, { token: owner, body: { decision: 'approve', note: 'ok' } }); assert.equal(d.status, 200); assert.equal(d.json.approval.status, 'approved');
  assert.equal((await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { ...body, approvalId: id } })).status, 200); assert.match(fs.readFileSync(path.join(E.alpha, 'package.json'), 'utf8'), /"x":1/);
  const b2 = { args: { path: 'package.json', content: '{"name":"otro"}' } }; const a2 = await S.call('POST', '/v1/tools/fs.write', { token: dev, body: b2 });
  await S.call('POST', `/v1/approvals/${a2.json.error.details.approvalId}/decision`, { token: owner, body: { decision: 'deny' } });
  assert.equal((await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { ...b2, approvalId: a2.json.error.details.approvalId } })).status, 403, 'denegada'); assert.match(fs.readFileSync(path.join(E.alpha, 'package.json'), 'utf8'), /"x":1/);
  assert.equal((await S.call('POST', '/v1/approvals/ffffffffffffffff/decision', { token: owner, body: { decision: 'approve' } })).status, 404); await close();
});

test('auditoría por HTTP: lectura solo para el propietario, verificación e integridad', async () => {
  const { E, S, close, owner, agent } = await setup(); await S.call('POST', '/v1/tools/fs.read', { token: agent(), body: { args: { path: '.env' } } });
  const r = await S.call('GET', '/v1/audit?limit=5', { token: owner }); assert.equal(r.status, 200); assert.ok(r.json.records.length <= 5 && r.json.records.length >= 1); assert.ok(r.json.records.every((x) => x.hash && x.prev));
  assert.equal((await S.call('GET', '/v1/audit/verify', { token: owner })).json.verification.ok, true);
  const f = path.join(E.dataDir, 'audit.jsonl'); const ls = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); const rec = JSON.parse(ls[1]); rec.event.project = 'otro'; ls[1] = JSON.stringify(rec); fs.writeFileSync(f, `${ls.join('\n')}\n`);
  const v = await S.call('GET', '/v1/audit/verify', { token: owner }); assert.equal(v.json.verification.ok, false); assert.equal(v.json.verification.brokenAt, rec.seq); await close();
});

test('fuerza bruta: muchos tokens falsos seguidos acaban en 429', async () => {
  const { S, close } = await setup(); let last = 0; let limited = 0;
  for (let i = 0; i < 40; i += 1) { const r = await S.call('GET', '/v1/whoami', { token: `vfb1.falso${i}.firma${i}` }); last = r.status; if (r.status === 429) { limited += 1; assert.ok(r.headers['retry-after']); } }
  assert.ok(limited > 0, `se esperaba 429 (último ${last})`); await close();
});

test('límite de solicitudes por token a través de HTTP y concurrencia', async () => {
  const { S, close, agent } = await setup({}, { config: { limits: { rateCapacity: 6, rateRefillPerSec: 0.001 } } }); const t = agent('qa');
  const rs = await Promise.all(Array.from({ length: 8 }, () => S.call('GET', '/v1/whoami', { token: t }))); const st = rs.map((r) => r.status);
  assert.equal(st.filter((s) => s === 200).length, 5); assert.equal(st.filter((s) => s === 429).length, 3); await close();
});

test('CLI del propietario: lista, aprueba y deniega aprobaciones del puente en marcha (sin exponer el token en la salida)', async () => {
  const { E, S, close, owner, agent } = await setup(); const dev = agent('developer'); const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  // Asíncrono a propósito: el servidor corre en este mismo proceso y spawnSync bloquearía su bucle de eventos.
  const run = (args, token = owner) => new Promise((resolve) => {
    const c = spawn(process.execPath, [cli, ...args, '--port', String(S.port)], { env: { PATH: process.env.PATH, ...(token ? { VFB_TOKEN: token } : {}) } });
    let stdout = '', stderr = ''; c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const a = await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { args: { path: 'package.json', content: '{"a":1}' } } }); const id = a.json.error.details.approvalId;
  const l = await run(['approvals']); assert.equal(l.status, 0, l.stderr); assert.ok(l.stdout.includes(id) && l.stdout.includes('fs.write') && l.stdout.includes('developer@alpha')); assert.ok(!l.stdout.includes(owner) && !l.stderr.includes(owner));
  const ok = await run(['approve', id, '--note', 'revisado']); assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /approved/);
  assert.equal((await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { approvalId: id, args: { path: 'package.json', content: '{"a":1}' } } })).status, 200);
  const b = await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { args: { path: 'package.json', content: '{"a":2}' } } }); const d = await run(['deny', b.json.error.details.approvalId]); assert.match(d.stdout, /denied/);
  const nt = await run(['approvals'], ''); assert.equal(nt.status, 1, 'sin token no hace nada'); assert.match(nt.stderr, /VFB_TOKEN/);
  // Un agente solo ve sus propias aprobaciones y no puede decidir ninguna.
  const c = await S.call('POST', '/v1/tools/fs.write', { token: dev, body: { args: { path: 'package.json', content: '{"a":3}' } } }); const cid = c.json.error.details.approvalId;
  const as = await run(['approvals'], dev); assert.equal(as.status, 0); assert.ok(as.stdout.includes(cid));
  const ad = await run(['approve', cid], dev); assert.equal(ad.status, 1); assert.match(ad.stderr, /forbidden|admin/i);
  assert.equal(E.bridge.approvals.list({ status: 'pending' }).length, 1, 'sigue pendiente'); assert.equal((await run(['approve', 'zz'])).status, 1);
  assert.equal((await run(['deny', cid])).status, 0); assert.equal(E.bridge.approvals.list({ status: 'pending' }).length, 0); await close();
});
