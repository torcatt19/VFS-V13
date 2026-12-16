import { err } from '../errors.mjs';
import { planExec, verifyExecPlan } from '../exec-policy.mjs';
import { resolveExecutable } from '../executables.mjs';
import { scrubEnv } from '../redact.mjs';
import { matchesAny } from '../glob.mjs';
import { backupExisting } from './common.mjs';

const READ_ONLY = new Set(['ffprobe', 'npm:read']);

export const procTools = [
  {
    name: 'proc.run', permission: 'proc.run',
    description: 'Ejecuta una herramienta permitida (node, npm, npx, ffmpeg, ffprobe, powershell -File) dentro del proyecto, sin shell, con tiempo límite. Ejecutar código del proyecto, instalar o lanzar scripts requiere aprobación salvo que el proyecto lo autorice.',
    schema: { exe: { type: 'string', required: true, enum: ['node', 'npm', 'npx', 'ffmpeg', 'ffprobe', 'powershell'] }, args: { type: 'array', items: 'string', max: 60, default: [] }, cwd: { type: 'string', default: '.' }, timeoutSec: { type: 'number', int: true, min: 1, max: 900 }, background: { type: 'boolean', default: false } },
    async prepare(a, ctx) {
      const plan = planExec({ exe: a.exe, args: a.args, cwd: a.cwd }, { project: ctx.project, role: ctx.role, can: ctx.can });
      if (!READ_ONLY.has(plan.cls) && !ctx.project.write) throw err.forbidden('El proyecto no tiene escritura autorizada: solo se permiten ffprobe y npm ls/outdated');
      let approval = null;
      if (plan.kind === 'install') approval = { reason: plan.approvalReason, summary: plan.label }; // instalar: SIEMPRE aprobación
      else if (plan.approvalReason && !matchesAny(ctx.project.autoApprove, plan.cls)) approval = { reason: plan.approvalReason, summary: plan.label };
      return { plan, approval };
    },
    auditArgs: (a) => ({ exe: a.exe, args: a.args, cwd: a.cwd, background: a.background }),
    async handler(a, ctx, { plan }) {
      const exe = resolveExecutable(plan.exe, { config: ctx.services.config });
      const extra = plan.exe === 'npm' || plan.exe === 'npx' ? { npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false', npm_config_loglevel: 'warn' } : {};
      for (const w of plan.writes) if (w.abs) backupExisting(ctx, w.abs, w.rel); // copia previa si ffmpeg va a sobrescribir
      verifyExecPlan(plan);
      const { runId, done } = ctx.services.runner.start({
        file: exe.file, args: [...exe.prefixArgs, ...plan.args], cwd: plan.cwdAbs, env: scrubEnv(process.env, extra),
        timeoutSec: a.timeoutSec, owner: { role: ctx.role.id, sub: ctx.principal.sub, project: ctx.project.id }, label: plan.label,
      });
      if (a.background) return { runId, status: 'running' };
      return done;
    },
  },
  {
    name: 'proc.list', permission: 'proc.run', description: 'Lista los procesos lanzados por el puente en este proyecto.', schema: {},
    async handler(_a, ctx) { return { processes: ctx.services.runner.list(ctx.project.id) }; },
  },
  {
    name: 'proc.output', permission: 'proc.run', description: 'Devuelve el estado y la salida (redactada) de un proceso lanzado por el puente.',
    schema: { runId: { type: 'string', required: true, pattern: /^[0-9a-f]{12}$/ } },
    async handler(a, ctx) { return ctx.services.runner.output(a.runId, ctx.project.id); },
  },
  {
    name: 'proc.cancel', permission: 'proc.run', description: 'Cancela un proceso que lanzó tu mismo rol.',
    schema: { runId: { type: 'string', required: true, pattern: /^[0-9a-f]{12}$/ } },
    async handler(a, ctx) { return ctx.services.runner.cancel(a.runId, { role: ctx.role.id, project: ctx.project.id }); },
  },
];
