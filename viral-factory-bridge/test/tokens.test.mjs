import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createTokenService, ensureSecret } from '../src/tokens.mjs';
import { tmp, rm, makeClock, thrown } from './helpers.mjs';

const mk = (clock = makeClock(), extra = {}) => createTokenService({ secret: crypto.randomBytes(32), clock, ...extra });

test('token válido: se verifica y conserva rol, proyecto y caducidad', () => {
  const clock = makeClock(); const s = mk(clock);
  const { token, claims } = s.issue({ sub: 'dev1', role: 'developer', project: 'alpha', ttlSec: 600 });
  assert.match(token, /^vfb1\.[\w-]+\.[\w-]+$/);
  const c = s.verify(token);
  assert.equal(c.role, 'developer'); assert.equal(c.project, 'alpha'); assert.equal(c.sub, 'dev1'); assert.equal(c.jti, claims.jti); assert.equal(c.exp - c.iat, 600);
});

test('token expirado: vale justo antes y se rechaza justo al caducar', async () => {
  const clock = makeClock(); const s = mk(clock);
  const { token } = s.issue({ sub: 'x', role: 'qa', project: 'alpha', ttlSec: 60 });
  clock.advance(59_000); assert.equal(s.verify(token).role, 'qa');
  clock.advance(1_000); assert.equal((await thrown(() => s.verify(token))).code, 'token_expired');
  clock.advance(86_400_000); assert.equal((await thrown(() => s.verify(token))).code, 'token_expired');
});

test('firma manipulada, payload alterado, clave distinta y formatos raros se rechazan', async () => {
  const s = mk(); const other = mk();
  const { token } = s.issue({ sub: 'x', role: 'qa', project: 'alpha', ttlSec: 600 });
  const [v, p, sig] = token.split('.');
  const elevated = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), role: 'owner', project: null })).toString('base64url');
  const casos = { 'rol elevado con la firma original': `${v}.${elevated}.${sig}`, 'firma truncada': `${v}.${p}.${sig.slice(0, -2)}`, 'firma vacía': `${v}.${p}.`, 'sin partes': 'vfb1', 'prefijo distinto': `vfb2.${p}.${sig}`, 'caracteres inválidos': `${v}.${p}.${sig}!`, 'vacío': '', 'otra clave': other.issue({ sub: 'x', role: 'qa', project: 'alpha', ttlSec: 600 }).token };
  for (const [n, t] of Object.entries(casos)) assert.equal((await thrown(() => s.verify(t)))?.code, 'token_invalid', n);
  for (const t of [undefined, null, 5, {}, 'x'.repeat(5000)]) assert.equal((await thrown(() => s.verify(t)))?.code, 'token_invalid');
});

test('revocación: efectiva de inmediato y persistente tras reinicio', async () => {
  const dir = tmp(); const secret = crypto.randomBytes(32); const clock = makeClock(); const f = path.join(dir, 'revoked.json');
  const a = createTokenService({ secret, clock, revokedFile: f });
  const { token, claims } = a.issue({ sub: 'x', role: 'qa', project: 'alpha', ttlSec: 600 });
  a.verify(token); a.revoke(claims.jti, claims.exp);
  assert.equal((await thrown(() => a.verify(token))).code, 'token_revoked');
  const b = createTokenService({ secret, clock, revokedFile: f }); // "reinicio"
  assert.equal((await thrown(() => b.verify(token))).code, 'token_revoked');
  rm(dir);
});

test('TTL: mínimo 1 s, máximo configurable', async () => {
  const s = mk(makeClock(), { maxTtlSec: 3600 });
  for (const bad of [0, -5, 1.5, 3601, NaN, '60']) assert.equal((await thrown(() => s.issue({ sub: 'x', role: 'qa', project: 'a', ttlSec: bad }))).code, 'bad_request', String(bad));
  assert.ok(s.issue({ sub: 'x', role: 'qa', project: 'a', ttlSec: 3600 }).token);
});

test('clave de firma: se crea con 32 bytes aleatorios, se reutiliza y no se sobrescribe', () => {
  const dir = tmp(); const a = ensureSecret(dir); const b = ensureSecret(dir);
  assert.equal(a.length, 32); assert.ok(a.equals(b));
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'bridge.secret')).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(dir, 'bridge.secret'), 'corrupta');
  assert.throws(() => ensureSecret(dir), /corrupta/);
  rm(dir);
});
