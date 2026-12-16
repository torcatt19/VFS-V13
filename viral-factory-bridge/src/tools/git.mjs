import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { err } from '../errors.mjs';
import { resolveInProject } from '../pathguard.mjs';
import { resolveExecutable } from '../executables.mjs';
import { scrubEnv, containsSecret } from '../redact.mjs';

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/;
const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;

// Git se ejecuta con hooks desactivados (un hook es código arbitrario) y sin comandos externos de diff/textconv.
function gitBase(ctx) {
  const hooks = path.join(ctx.services.projects.privateDir(ctx.project.id), 'empty-hooks');
  fs.mkdirSync(hooks, { recursive: true });
  return ['-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'protocol.ext.allow=never', '--no-optional-locks'];
}

async function git(ctx, args, { timeoutSec = 60, raw = false } = {}) {
  const exe = resolveExecutable('git', { config: ctx.services.config });
  const { done } = ctx.services.runner.start({
    file: exe.file, args: [...gitBase(ctx), ...args], cwd: ctx.project.root,
    env: scrubEnv(process.env, { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GCM_INTERACTIVE: 'never' }),
    timeoutSec, owner: { role: ctx.role.id, sub: ctx.principal.sub, project: ctx.project.id }, label: `git ${args[0]}`, rawOutput: raw,
  });
  return done;
}
const currentBranch = async (ctx) => { const r = await git(ctx, ['rev-parse', '--abbrev-ref', 'HEAD']); return r.exitCode === 0 ? r.stdout.trim() : null; };

export const gitTools = [
  {
    name: 'git.read', permission: 'git.read', description: 'Consulta Git del proyecto (solo lectura): status, diff, log o branch.',
    schema: { op: { type: 'string', required: true, enum: ['status', 'diff', 'log', 'branch'] }, path: { type: 'string' }, maxCount: { type: 'number', int: true, min: 1, max: 100, default: 20 } },
    async handler(a, ctx) {
      let p = [];
      if (a.path) p = ['--', resolveInProject(ctx.project, a.path, { mode: 'read' }).rel || '.'];
      const argv = { status: ['status', '--porcelain=v1', '-b'], diff: ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--stat', '-p', ...p], log: ['log', '--oneline', '--no-color', `-n${a.maxCount}`, ...p], branch: ['rev-parse', '--abbrev-ref', 'HEAD'] }[a.op];
      const r = await git(ctx, argv);
      if (r.exitCode !== 0) throw err.conflict(`git ${a.op} falló`, { stderr: r.stderr.slice(0, 400) });
      return { op: a.op, output: r.stdout, truncated: r.truncated };
    },
  },
  {
    name: 'git.commit', permission: 'git.commit', description: 'Confirma cambios de rutas EXPLÍCITAS (nunca -a). En ramas protegidas, o si el proyecto lo exige, pide aprobación. Rechaza commits que añadan credenciales.',
    schema: { message: { type: 'string', required: true, min: 3, max: 500 }, paths: { type: 'array', items: 'string', required: true, max: 50 } },
    auditArgs: (a) => ({ message: a.message.slice(0, 120), paths: a.paths }),
    async prepare(a, ctx) {
      if (!ctx.project.write) throw err.forbidden('El proyecto no tiene escritura autorizada');
      if (!a.paths.length) throw err.invalidArgs('paths no puede estar vacío');
      const rels = a.paths.map((p) => resolveInProject(ctx.project, p, { mode: 'read' }).rel || '.');
      const br = await currentBranch(ctx);
      if (!br) throw err.conflict('No es un repositorio Git o no se pudo leer la rama');
      const prot = ctx.project.protectedBranches.includes(br);
      const approval = (ctx.project.gitCommit === 'approval' || prot) ? { reason: prot ? `Commit en la rama protegida ${br}` : 'El proyecto exige aprobación para commits', summary: `commit en ${br}: ${a.message.slice(0, 80)}` } : null;
      return { rels, branch: br, approval };
    },
    async handler(a, ctx, { rels, branch }) {
      const add = await git(ctx, ['add', '--', ...rels]);
      if (add.exitCode !== 0) throw err.conflict('git add falló', { stderr: add.stderr.slice(0, 300) });
      // salida CRUDA: si se redactara antes de examinarla, la detección de credenciales nunca encontraría nada
      const diff = await git(ctx, ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--', ...rels], { raw: true });
      const added = diff.stdout.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
      if (containsSecret(added)) {
        await git(ctx, ['reset', '-q', '--', ...rels]);
        throw err.forbidden('El commit añadiría algo con forma de credencial: se canceló y se deshizo el add', { code: 'secret_in_commit' });
      }
      const c = await git(ctx, ['commit', '-m', a.message, '--', ...rels]);
      if (c.exitCode !== 0) throw err.conflict('git commit falló', { stderr: c.stderr.slice(0, 300), stdout: c.stdout.slice(0, 300) });
      const h = await git(ctx, ['rev-parse', '--short', 'HEAD']);
      return { branch, commit: h.stdout.trim(), paths: rels };
    },
  },
  {
    name: 'git.push', permission: 'git.push', description: 'Publica la rama en un remoto. SIEMPRE requiere aprobación. No admite --force ni refspecs.',
    schema: { remote: { type: 'string', default: 'origin', pattern: REMOTE }, branch: { type: 'string', required: true, pattern: BRANCH } },
    async prepare(a, ctx) {
      if (a.branch.includes('..') || a.branch.startsWith('-')) throw err.invalidArgs('Nombre de rama no válido');
      const prot = ctx.project.protectedBranches.includes(a.branch);
      return { approval: { reason: prot ? `Push a la rama protegida ${a.branch}` : 'Todo push requiere aprobación', summary: `push ${a.remote} ${a.branch}` } };
    },
    async handler(a, ctx) {
      const remotes = await git(ctx, ['remote']);
      if (!remotes.stdout.split(/\r?\n/).includes(a.remote)) throw err.notFound('Remoto desconocido');
      const r = await git(ctx, ['push', a.remote, `refs/heads/${a.branch}:refs/heads/${a.branch}`], { timeoutSec: 120 });
      if (r.exitCode !== 0) throw err.conflict('git push falló', { stderr: r.stderr.slice(0, 400) });
      return { pushed: true, remote: a.remote, branch: a.branch, output: (r.stderr || r.stdout).slice(0, 600) };
    },
  },
];
