// Servidor HTTP del puente. SOLO escucha en loopback, rechaza Host/Origin ajenos (anti DNS-rebinding y CSRF desde
// páginas web), exige JSON y token Bearer, y limita cuerpo, tiempo y frecuencia. No habilita CORS.
import http from 'node:http';
import { BridgeError, err, toPublicError } from './errors.mjs';
import { createRateLimiter } from './limits.mjs';

const LOOPBACK_ADDR = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const VERSION = '0.1.0';

export function assertLoopbackHost(host) {
  if (host === 'localhost') return '127.0.0.1';
  if (host === '127.0.0.1' || host === '::1') return host;
  throw new Error(`El puente solo puede escuchar en 127.0.0.1 o ::1 (recibido: ${host})`);
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) { reject(err.tooLarge('Cuerpo demasiado grande')); return; } // sin leer nada
    const chunks = []; let n = 0; let failed = false;
    req.on('data', (c) => { if (failed) return; n += c.length; if (n > max) { failed = true; chunks.length = 0; reject(err.tooLarge('Cuerpo demasiado grande')); } else chunks.push(c); });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', () => reject(err.badRequest('Error leyendo la solicitud')));
  });
}

export async function startServer(bridge, { host = '127.0.0.1', port = 8788, allowedOrigins = [] } = {}) {
  const bindHost = assertLoopbackHost(host);
  const failLimiter = createRateLimiter({ capacity: 20, refillPerSec: 0.2 });
  let boundPort = port;
  const hostOk = (h) => { if (!h) return false; const l = h.toLowerCase(); return [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`].includes(l); };

  const need = (p, perm) => { if (!bridge.roles.can(p.role, perm)) throw err.forbidden(`Falta el permiso ${perm}`); };

  async function route(req, url, body, principal) {
    const m = req.method; const p = url.pathname;
    let g;
    if (m === 'GET' && p === '/v1/whoami') return { principal: { sub: principal.sub, role: principal.role, project: principal.project, exp: principal.exp }, permissions: bridge.roles.get(principal.role).permissions };
    if (m === 'GET' && p === '/v1/roles') return { roles: bridge.roles.describe() };
    if (m === 'GET' && p === '/v1/tools') return { tools: bridge.describeTools(principal) };
    if (m === 'POST' && (g = /^\/v1\/tools\/([A-Za-z0-9._-]{1,60})$/.exec(p))) return { result: await bridge.invoke(principal, g[1], body) };
    if (m === 'GET' && p === '/v1/projects') {
      const all = bridge.projects.list().map((x) => ({ id: x.id, name: x.name, write: x.write, ...(bridge.roles.can(principal.role, 'admin.projects') ? { root: x.root, repo: x.repo } : {}) }));
      return { projects: principal.project ? all.filter((x) => x.id === principal.project) : all };
    }
    if (m === 'POST' && p === '/v1/projects') { need(principal, 'admin.projects'); return { project: bridge.addProject(principal.sub, body) }; }
    if (m === 'PATCH' && (g = /^\/v1\/projects\/([a-z0-9-]{2,41})$/.exec(p))) { need(principal, 'admin.projects'); return { project: bridge.updateProject(principal.sub, g[1], body) }; }
    if (m === 'POST' && p === '/v1/tokens') { need(principal, 'admin.tokens'); const t = bridge.issueToken(principal.sub, body); return { token: t.token, claims: t.claims }; }
    if (m === 'DELETE' && (g = /^\/v1\/tokens\/([0-9a-f]{24})$/.exec(p))) { need(principal, 'admin.tokens'); return bridge.revokeToken(principal.sub, g[1]); }
    if (m === 'GET' && p === '/v1/sessions') { need(principal, 'admin.sessions'); return { sessions: bridge.sessions.list() }; }
    if (m === 'GET' && p === '/v1/approvals') return { approvals: bridge.listApprovals(principal, { status: url.searchParams.get('status') || undefined }) };
    if (m === 'POST' && (g = /^\/v1\/approvals\/([0-9a-f]{16})\/decision$/.exec(p))) { need(principal, 'admin.approvals'); return { approval: bridge.decideApproval(principal.sub, g[1], body) }; }
    if (m === 'GET' && p === '/v1/audit') { need(principal, 'audit.read'); return { records: bridge.audit.tail(Math.min(Number(url.searchParams.get('limit')) || 50, 500)) }; }
    if (m === 'GET' && p === '/v1/audit/verify') { need(principal, 'audit.read'); return { verification: bridge.audit.verify() }; }
    throw err.notFound('Ruta desconocida');
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body, extra = {}) => {
      const data = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
      res.end(data);
    };
    try {
      if (!LOOPBACK_ADDR.has(req.socket.remoteAddress || '')) { req.socket.destroy(); return; }
      if (!hostOk(req.headers.host)) throw err.forbidden('Host no permitido', { code: 'host_not_allowed' });
      if (req.headers.origin && !allowedOrigins.includes(req.headers.origin)) throw err.forbidden('Origin no permitido', { code: 'origin_not_allowed' });
      const url = new URL(req.url, `http://127.0.0.1:${boundPort}`);
      if (req.method === 'GET' && url.pathname === '/v1/health') return send(200, { ok: true, service: 'viral-factory-bridge', version: VERSION });
      if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) throw new BridgeError('method_not_allowed', 'Método no permitido', { status: 405 });
      let body = {};
      if (req.method !== 'GET') {
        const raw = await readBody(req, bridge.limits.maxBodyBytes);
        if (raw.length) {
          if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new BridgeError('unsupported_media_type', 'Content-Type debe ser application/json', { status: 415 });
          try { body = JSON.parse(raw.toString('utf8')); } catch { throw err.badRequest('JSON no válido'); }
          if (body === null || typeof body !== 'object' || Array.isArray(body)) throw err.badRequest('El cuerpo debe ser un objeto JSON');
        }
      }
      const ah = String(req.headers.authorization || '');
      const mm = /^Bearer\s+(\S+)$/.exec(ah);
      let principal;
      try {
        if (!mm) throw err.unauthenticated();
        principal = bridge.authenticate(mm[1], { ua: req.headers['user-agent'] });
      } catch (e) {
        failLimiter.take(req.socket.remoteAddress || 'x'); // limita la fuerza bruta
        bridge.auditAuthFailure({ code: e.code, path: url.pathname.slice(0, 80) });
        throw e;
      }
      const out = await route(req, url, body, principal);
      send(200, { ok: true, ...out });
    } catch (e) {
      const { status, body } = toPublicError(e);
      const extra = e.code === 'rate_limited' ? { 'retry-after': String(e.details?.retryAfterSec ?? 1) } : {};
      if (e.code === 'too_large') { // responder primero y cerrar la conexión después (no seguimos leyendo el cuerpo)
        send(status, body, { ...extra, connection: 'close' });
        res.once('finish', () => req.socket.destroy());
      } else send(status, body, extra);
    }
  });
  server.headersTimeout = 10000; server.requestTimeout = 30000; server.maxHeaderSize = 16384; server.keepAliveTimeout = 5000;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bindHost, () => {
      boundPort = server.address().port;
      resolve({ server, host: bindHost, port: boundPort, close: () => new Promise((r) => { bridge.close(); server.closeAllConnections?.(); server.close(() => r()); }) });
    });
  });
}
