// Núcleo del puente: une tokens, roles, proyectos, aprobaciones, límites, herramientas y auditoría.
import crypto from 'node:crypto';
import path from 'node:path';
import { err } from './errors.mjs';
import { createRedactor } from './redact.mjs';
import { createAudit } from './audit.mjs';
import { buildRoles } from './roles.mjs';
import { createTokenService, ensureSecret } from './tokens.mjs';
import { createSessionStore } from './sessions.mjs';
import { createProjectRegistry } from './projects.mjs';
import { createApprovals } from './approvals.mjs';
import { createRateLimiter, DEFAULT_LIMITS } from './limits.mjs';
import { createProcessRunner } from './process-runner.mjs';
import { validateArgs } from './validate.mjs';
import { buildToolRegistry } from './tools/index.mjs';

const clip = (v, n = 300) => {
  if (typeof v === 'string') return v.length > n ? `${v.slice(0, n)}…(+${v.length - n})` : v;
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => clip(x, n));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, clip(x, n)]));
  return v;
};

export function createBridge({ dataDir, config = {}, clock = () => Date.now(), grantOptions, fetchImpl, extraTools = [] }) {
  if (!path.isAbsolute(dataDir)) throw new Error('dataDir debe ser absoluta');
  const secret = ensureSecret(dataDir);
  const redactor = createRedactor({ secrets: [secret.toString('hex')] });
  const audit = createAudit({ file: path.join(dataDir, 'audit.jsonl'), key: crypto.createHmac('sha256', secret).update('audit-v1').digest(), redactor, clock });
  const roles = buildRoles(config.roles);
  const limits = { ...DEFAULT_LIMITS, ...(config.limits || {}) };
  const tokens = createTokenService({ secret, clock, maxTtlSec: config.tokenMaxTtlSec ?? 7 * 24 * 3600, revokedFile: path.join(dataDir, 'revoked.json') });
  const sessions = createSessionStore({ clock, maxPerRole: config.maxSessionsPerRole ?? 8 });
  const projects = createProjectRegistry({ dataDir, clock, grantOptions });
  const rate = createRateLimiter({ capacity: limits.rateCapacity, refillPerSec: limits.rateRefillPerSec, clock });
  const runner = createProcessRunner({ limits, redactor, clock });
  const registry = buildToolRegistry(extraTools);
  const approvals = createApprovals({
    clock, ttlSec: config.approvalTtlSec ?? 600,
    onEvent: (type, a) => audit.append({ actor: a.requester ?? 'system', role: a.role, project: a.project, action: type, tool: a.tool, approvalId: a.id, summary: a.summary, decidedBy: a.decidedBy }),
  });
  const services = { config, clock, limits, projects, roles, runner, redactor, fetchImpl };

  const rec = (event) => audit.append({ ...event });

  const api = {
    audit, roles, tokens, sessions, projects, approvals, runner, registry, redactor, limits,

    /** Verifica el token, aplica límite de solicitudes y registra la sesión. */
    authenticate(token, meta = {}) {
      const c = tokens.verify(token);
      const role = roles.get(c.role);
      if (!role) throw err.tokenInvalid();
      if (!role.human) {
        if (!c.project) throw err.tokenInvalid('Token de agente sin proyecto');
        if (!projects.get(c.project)) throw err.forbidden('El proyecto del token ya no está autorizado');
      }
      rate.take(c.jti);
      sessions.touch(c, meta);
      return { sub: c.sub, role: c.role, jti: c.jti, project: c.project ?? null, exp: c.exp };
    },

    describeTools(principal) {
      return registry.list().filter((t) => roles.can(principal.role, t.permission)).map((t) => ({ name: t.name, permission: t.permission, description: t.description, args: Object.fromEntries(Object.entries(t.schema).map(([k, r]) => [k, { type: r.type, required: !!r.required }])) }));
    },

    async invoke(principal, toolName, body = {}) {
      const tool = registry.get(toolName);
      const projectId = body.project ?? principal.project ?? null;
      const base = { actor: principal.sub, role: principal.role, project: projectId, action: 'tool', tool: toolName };
      try {
        if (!tool) throw err.notFound(`Herramienta desconocida: ${String(toolName).slice(0, 60)}`);
        if (!roles.can(principal.role, tool.permission)) throw err.forbidden(`El rol ${principal.role} no tiene el permiso ${tool.permission}`);
        if (!projectId) throw err.invalidArgs('Indica el proyecto (project)');
        if (principal.project && projectId !== principal.project) throw err.forbidden('Este token pertenece a otro proyecto', { code: 'project_mismatch' });
        const project = projects.require(projectId);
        const args = validateArgs(tool.schema, body.args);
        const ctx = { principal, role: roles.get(principal.role), can: (p) => roles.can(principal.role, p), project, services };
        const prepared = tool.prepare ? await tool.prepare(args, ctx) : {};
        const approvalBinding = prepared.binding ?? prepared.plan ?? null;
        if (body.approvalId && !prepared.approval)
          throw err.forbidden('Se proporciono una aprobacion para una operacion que no la requiere');
        if (prepared.approval) {
          const reqr = { sub: principal.sub, role: principal.role };
          if (body.approvalId) approvals.consume(String(body.approvalId), { requester: reqr, project: projectId, tool: toolName, args, binding: approvalBinding });
          else {
            const a = approvals.request({ requester: reqr, project: projectId, tool: toolName, args, binding: approvalBinding, reason: prepared.approval.reason, summary: prepared.approval.summary });
            throw err.approvalRequired({ approvalId: a.id, reason: a.reason, summary: a.summary, expiresAt: new Date(a.expiresAt).toISOString() });
          }
        }
        const result = await tool.handler(args, ctx, prepared);
        rec({ ...base, args: clip(tool.auditArgs ? tool.auditArgs(args) : args), outcome: 'ok' });
        return redactor.redact(result);
      } catch (e) {
        if (e.code !== 'approval_required') rec({ ...base, args: clip(body.args ?? {}), outcome: 'error', code: e.code || 'internal_error', message: e.code ? undefined : String(e.message).slice(0, 200) });
        throw e;
      }
    },

    // ---- administración (solo propietario; el servidor comprueba el permiso antes de llamar) ----
    issueToken(by, { role, project, ttlSec = 8 * 3600, sub }) {
      const r = roles.get(role);
      if (!r) throw err.invalidArgs('Rol desconocido');
      if (r.human) throw err.forbidden('Los tokens de propietario solo se emiten en local con la CLI');
      if (!project || !projects.get(project)) throw err.invalidArgs('Indica un proyecto autorizado');
      const out = tokens.issue({ sub: sub || `${role}@${project}`, role, project, ttlSec });
      redactor.addSecret(out.token);
      rec({ actor: by, role: 'owner', action: 'token.issue', targetRole: role, project, jti: out.claims.jti, exp: out.claims.exp });
      return out;
    },
    revokeToken(by, jti) { tokens.revoke(jti); sessions.end(jti); rec({ actor: by, role: 'owner', action: 'token.revoke', jti }); return { revoked: jti }; },
    addProject(by, def) { const p = projects.add(def); rec({ actor: by, role: 'owner', action: 'project.add', project: p.id, write: p.write }); return p; },
    updateProject(by, id, patch) { const p = projects.update(id, patch); rec({ actor: by, role: 'owner', action: 'project.update', project: id, fields: Object.keys(patch) }); return p; },
    decideApproval(by, id, { decision, note }) { return approvals.decide(id, { decision, by, note }); },
    listApprovals(principal, { status } = {}) { return approvals.list({ sub: roles.can(principal.role, 'admin.approvals') ? null : principal.sub, status }); },
    revokeSession(by, jti) { return api.revokeToken(by, jti); },
    auditAuthFailure(info) { rec({ actor: 'anonymous', action: 'auth.failed', ...info }); },
    close() { runner.killAll(); },
  };
  rec({ actor: 'system', action: 'bridge.start', roles: roles.agentIds(), tools: registry.names().length });
  return api;
}
