// Herramientas y skills (v14.5): descubrir, leer instrucciones, ejecutar de forma controlada y recuperar el resultado.
// Lo usan el Director, los agentes, el Studio y la extensión: misma licencia, mismos trabajos (/v1/render/jobs/:id).
import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import { readToolDocs, TOOL_MANIFESTS, toolById, type AgentRole, type ToolCapability } from '../engines/tools/registry.js';
import type { RouteDeps } from './types.js';

export function registerToolRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const runner = ctx.toolRunner;

  const view = (id: string) => {
    const t = toolById(id)!;
    const st = runner.status(t);
    const { inputs, ...rest } = t;
    return { ...rest, inputs, status: st.available ? 'disponible' : 'no_disponible', ...(st.reason ? { statusNote: st.reason } : {}) };
  };

  /** Descubrir: ?capability=interpolate_video · ?agent=calidad · ?available=true */
  app.get('/v1/tools', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const q = (req.query || {}) as { capability?: string; agent?: string; available?: string };
    const list = TOOL_MANIFESTS
      .filter((t) => !q.capability || t.capabilities.includes(q.capability as ToolCapability))
      .filter((t) => !q.agent || t.agents.includes(q.agent as AgentRole))
      .map((t) => view(t.id))
      .filter((t) => q.available !== 'true' || t.status === 'disponible');
    return { ok: true, tools: list, budget: '0 USD: ninguna herramienta de este registro cobra.' };
  });

  /** Ficha completa: capacidades, licencia, requisitos, entradas, cuándo usarla y las instrucciones originales si están instaladas. */
  app.get('/v1/tools/:id', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!toolById(id)) return reply.code(404).send({ ok: false, error: 'Herramienta no encontrada.' });
    return { ok: true, tool: view(id), docs: readToolDocs(toolById(id)!) };
  });

  /** Ejecutar: valida entradas contra el manifiesto y crea un trabajo; consulta GET /v1/render/jobs/:id. */
  app.post('/v1/tools/:id/run', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { id } = req.params as { id: string };
    if (!toolById(id)) return reply.code(404).send({ ok: false, error: 'Herramienta no encontrada.' });
    try {
      const job = runner.start(id, ((req.body || {}) as { inputs?: Record<string, unknown> }).inputs || {}, rec.licenseId);
      return reply.code(202).send({ ok: true, job });
    } catch (err) {
      return reply.code(400).send({ ok: false, error: redactSecrets(err instanceof Error ? err.message : 'Entrada inválida.') });
    }
  });
}
