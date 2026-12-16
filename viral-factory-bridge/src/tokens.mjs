// Tokens de acceso por rol: "vfb1.<payload>.<firma HMAC-SHA256>". Caducan, se pueden revocar y van ligados a un proyecto.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const B64U = /^[A-Za-z0-9_-]+$/;

/** Lee o crea la clave de firma (32 bytes aleatorios) con permisos restringidos. Nunca se imprime. */
export function ensureSecret(dataDir, name = 'bridge.secret') {
  const file = path.join(dataDir, name);
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    const hex = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
    throw new Error('Clave de firma corrupta: bórrala y vuelve a ejecutar init (los tokens existentes dejarán de valer)');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const secret = crypto.randomBytes(32);
  fs.writeFileSync(file, secret.toString('hex'), { mode: 0o600, flag: 'wx' });
  return secret;
}

export function createTokenService({ secret, clock = () => Date.now(), maxTtlSec = 7 * 24 * 3600, revokedFile = null }) {
  if (!Buffer.isBuffer(secret) || secret.length < 32) throw new Error('Clave de firma demasiado corta');
  const revoked = new Map();
  if (revokedFile) {
    try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(revokedFile, 'utf8')))) revoked.set(k, v); } catch { /* primera ejecución */ }
  }
  const persist = () => {
    if (!revokedFile) return;
    const now = clock() / 1000;
    for (const [k, exp] of revoked) if (exp < now) revoked.delete(k); // las caducadas ya no hace falta recordarlas
    const tmp = `${revokedFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(revoked)), { mode: 0o600 });
    fs.renameSync(tmp, revokedFile);
  };
  const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest();

  return {
    issue({ sub, role, project = null, ttlSec }) {
      if (!Number.isInteger(ttlSec) || ttlSec < 1) throw err.badRequest('ttlSec debe ser un entero ≥ 1');
      if (ttlSec > maxTtlSec) throw err.badRequest(`ttlSec máximo: ${maxTtlSec}`);
      const now = Math.floor(clock() / 1000);
      const claims = { v: 1, jti: crypto.randomBytes(12).toString('hex'), sub: String(sub).slice(0, 64), role, project, iat: now, exp: now + ttlSec };
      const payload = b64u(JSON.stringify(claims));
      const token = `vfb1.${payload}.${b64u(sign(`vfb1.${payload}`))}`;
      return { token, claims };
    },
    verify(token) {
      if (typeof token !== 'string' || token.length > 2048) throw err.tokenInvalid();
      const parts = token.split('.');
      if (parts.length !== 3 || parts[0] !== 'vfb1' || !B64U.test(parts[1]) || !B64U.test(parts[2])) throw err.tokenInvalid();
      const given = Buffer.from(parts[2], 'base64url');
      const expected = sign(`vfb1.${parts[1]}`);
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw err.tokenInvalid();
      let c;
      try { c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw err.tokenInvalid(); }
      if (!c || c.v !== 1 || typeof c.jti !== 'string' || typeof c.role !== 'string' || !Number.isInteger(c.exp) || !Number.isInteger(c.iat)) throw err.tokenInvalid();
      if (c.exp - c.iat > maxTtlSec) throw err.tokenInvalid();
      if (Math.floor(clock() / 1000) >= c.exp) throw err.tokenExpired();
      if (revoked.has(c.jti)) throw err.tokenRevoked();
      return c;
    },
    revoke(jti, exp) {
      revoked.set(String(jti), Number.isInteger(exp) ? exp : Math.floor(clock() / 1000) + maxTtlSec);
      persist();
    },
    isRevoked: (jti) => revoked.has(jti),
  };
}
