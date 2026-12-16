// Sesiones: una por token (jti). Permiten listar actividad, limitar concurrencia por rol y cerrar sesiones.
import { err } from './errors.mjs';

export function createSessionStore({ clock = () => Date.now(), maxPerRole = 8 } = {}) {
  const sessions = new Map();
  const prune = () => {
    const now = Math.floor(clock() / 1000);
    for (const [k, s] of sessions) if (s.exp <= now || s.closed) sessions.delete(k);
  };
  return {
    touch(claims, meta = {}) {
      prune();
      let s = sessions.get(claims.jti);
      if (!s) {
        const sameRole = [...sessions.values()].filter((x) => x.role === claims.role).length;
        if (sameRole >= maxPerRole) throw err.busy(`Demasiadas sesiones activas para el rol ${claims.role}`);
        s = { jti: claims.jti, sub: claims.sub, role: claims.role, project: claims.project, exp: claims.exp, createdAt: clock(), requests: 0 };
        sessions.set(claims.jti, s);
      }
      s.lastSeen = clock();
      s.requests += 1;
      if (meta.ua) s.client = String(meta.ua).slice(0, 80);
      return s;
    },
    end(jti) { const s = sessions.get(jti); if (s) s.closed = true; sessions.delete(jti); },
    list() { prune(); return [...sessions.values()].map(({ jti, sub, role, project, createdAt, lastSeen, requests, client }) => ({ jti, sub, role, project, createdAt, lastSeen, requests, client })); },
    get size() { prune(); return sessions.size; },
  };
}
