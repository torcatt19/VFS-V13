import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from './types.js';

function toInt(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const text = String(v).trim();
  if (!/^-?\d{1,15}$/.test(text)) return Number.NaN; // estricto: "1.5x" o "abc" no son enteros
  return Number.parseInt(text, 10);
}

/**
 * Linea de tiempo de eventos (solo lectura). Base del Command Center.
 * Cada licencia ve unicamente los eventos de su propio workspace.
 */
export function registerEventRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;

  app.get('/v1/events', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    if (!ctx.durable) {
      return reply.code(503).send({
        ok: false,
        code: 'events_unavailable',
        error: 'La linea de tiempo de eventos requiere PostgreSQL (define DATABASE_URL en el .env del Gateway).',
      });
    }
    const q = (req.query || {}) as Record<string, string | undefined>;
    const after = toInt(q.after);
    const limit = toInt(q.limit);
    if ((q.after !== undefined && (after === undefined || !Number.isFinite(after) || after < 0)) || (q.limit !== undefined && (limit === undefined || !Number.isFinite(limit) || limit < 1))) {
      return reply.code(400).send({ ok: false, error: 'Parametros "after" y "limit" deben ser enteros positivos.' });
    }
    const ws = await ctx.durable.workspaces.resolve(rec.licenseId);
    const events = await ctx.durable.events.list({
      workspaceId: ws.id,
      after,
      limit,
      type: q.type?.slice(0, 80) || undefined,
      subjectType: q.subjectType?.slice(0, 80) || undefined,
      subjectId: q.subjectId?.slice(0, 200) || undefined,
    });
    return {
      ok: true,
      events: events.map(({ workspaceId: _w, ...e }) => e),
      nextAfter: events.length > 0 ? events[events.length - 1].id : after ?? 0,
    };
  });
}
