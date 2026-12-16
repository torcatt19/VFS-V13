// Aprobaciones: el agente pide, SOLO el propietario (humano) decide. Cada aprobación es de un solo uso,
// caduca, y queda ligada al agente, proyecto, herramienta y a los argumentos exactos (hash).
import crypto from 'node:crypto';
import { err } from './errors.mjs';

const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};
export const argsHash = (args) => crypto.createHash('sha256').update(canonical(args ?? {})).digest('hex');

export function createApprovals({ clock = () => Date.now(), ttlSec = 600, maxPendingPerAgent = 20, onEvent = () => {} } = {}) {
  const items = new Map();
  const expire = () => { const now = clock(); for (const a of items.values()) if ((a.status === 'pending' || a.status === 'approved') && a.expiresAt <= now) a.status = 'expired'; };
  const view = (a) => ({ id: a.id, status: a.status, tool: a.tool, project: a.project, role: a.requester.role, requester: a.requester.sub, reason: a.reason, summary: a.summary, createdAt: a.createdAt, expiresAt: a.expiresAt, decidedBy: a.decidedBy, note: a.note });

  return {
    request({ requester, project, tool, args, reason, summary, binding = null }) {
      expire();
      const hash = argsHash(args);
      const bindingHash = argsHash(binding);
      for (const a of items.values()) {
        if (a.status === 'pending' && a.requester.sub === requester.sub && a.project === project && a.tool === tool && a.hash === hash && a.bindingHash === bindingHash) return view(a);
      }
      const pending = [...items.values()].filter((a) => a.status === 'pending' && a.requester.sub === requester.sub).length;
      if (pending >= maxPendingPerAgent) throw err.busy('Demasiadas aprobaciones pendientes');
      const now = clock();
      const a = { id: crypto.randomBytes(8).toString('hex'), status: 'pending', requester: { sub: requester.sub, role: requester.role }, project, tool, hash, bindingHash, reason, summary, createdAt: now, expiresAt: now + ttlSec * 1000 };
      items.set(a.id, a);
      onEvent('approval.requested', view(a));
      return view(a);
    },
    decide(id, { decision, by, note }) {
      expire();
      const a = items.get(id);
      if (!a) throw err.notFound('Aprobación inexistente');
      if (a.status !== 'pending') throw err.conflict(`La aprobación ya está en estado ${a.status}`);
      if (a.requester.sub === by) throw err.forbidden('Nadie puede decidir sobre su propia solicitud');
      if (!['approve', 'deny'].includes(decision)) throw err.invalidArgs('decision debe ser approve o deny');
      a.status = decision === 'approve' ? 'approved' : 'denied';
      a.decidedBy = by; a.note = note ? String(note).slice(0, 300) : undefined; a.decidedAt = clock();
      onEvent(`approval.${a.status}`, view(a));
      return view(a);
    },
    /** Consume una aprobación vigente. Debe coincidir exactamente con la operación solicitada. */
    consume(id, { requester, project, tool, args, binding = null }) {
      expire();
      const a = items.get(id);
      if (!a) throw err.forbidden('Aprobación inexistente');
      if (a.status === 'pending') throw err.forbidden('La aprobación sigue pendiente', { approvalId: id, status: 'pending' });
      if (a.status !== 'approved') throw err.forbidden(`Aprobación no utilizable (${a.status})`, { approvalId: id, status: a.status });
      if (a.requester.sub !== requester.sub || a.project !== project || a.tool !== tool || a.hash !== argsHash(args) || a.bindingHash !== argsHash(binding)) {
        throw err.forbidden('La aprobación no corresponde a esta operación (agente, proyecto, herramienta o argumentos distintos)');
      }
      a.status = 'consumed'; a.consumedAt = clock();
      onEvent('approval.consumed', view(a));
      return view(a);
    },
    get(id) { expire(); const a = items.get(id); return a ? view(a) : null; },
    list({ sub = null, status = null } = {}) { expire(); return [...items.values()].filter((a) => (!sub || a.requester.sub === sub) && (!status || a.status === status)).map(view); },
  };
}
