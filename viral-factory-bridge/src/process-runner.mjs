// Ejecución supervisada: sin shell, ruta absoluta, entorno depurado, tiempo límite, tope de salida, cancelación.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { err } from './errors.mjs';
import { DEFAULT_LIMITS } from './limits.mjs';

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { child.kill('SIGKILL'); }
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* ya terminó */ } }
  }
}

export function createProcessRunner({ limits = DEFAULT_LIMITS, redactor, clock = () => Date.now(), keepFinished = 50 } = {}) {
  const runs = new Map();
  const finishedOrder = [];
  const active = () => [...runs.values()].filter((r) => r.status === 'running');

  // forceRedact: la salida cruda (rawOutput) solo la recibe quien lanza el proceso en el mismo código; nunca por la API.
  const publicView = (r, withOutput = false, forceRedact = true) => ({
    runId: r.runId, status: r.status, project: r.owner.project, role: r.owner.role, label: r.label, startedAt: r.startedAt, endedAt: r.endedAt,
    exitCode: r.code, signal: r.signal, timedOut: r.timedOut, cancelled: r.cancelled, truncated: r.truncated,
    ...(withOutput ? (r.rawOutput && !forceRedact ? { stdout: r.stdout, stderr: r.stderr } : { stdout: redactor ? redactor.redactString(r.stdout) : r.stdout, stderr: redactor ? redactor.redactString(r.stderr) : r.stderr }) : {}),
  });

  return {
    start({ file, args, cwd, env, timeoutSec, owner, label, rawOutput = false }) {
      if (active().length >= limits.maxConcurrentProcesses) throw err.busy('Límite de procesos simultáneos alcanzado');
      if (active().filter((r) => r.owner.role === owner.role).length >= limits.maxProcessesPerRole) throw err.busy(`Límite de procesos simultáneos para el rol ${owner.role}`);
      const timeout = Math.min(Math.max(1, timeoutSec ?? limits.defaultTimeoutSec), limits.maxTimeoutSec) * 1000;
      const runId = crypto.randomBytes(6).toString('hex');
      const r = { runId, owner, rawOutput, label: label || '', status: 'running', startedAt: new Date(clock()).toISOString(), stdout: '', stderr: '', truncated: false, code: null, signal: null, timedOut: false, cancelled: false };
      runs.set(runId, r);
      let child;
      const done = new Promise((resolve) => {
        const finish = (patch) => {
          if (r.status !== 'running') return;
          Object.assign(r, patch, { endedAt: new Date(clock()).toISOString() });
          if (r.cancelled) r.status = 'cancelled'; else if (r.timedOut) r.status = 'timeout'; else r.status = r.code === 0 ? 'ok' : 'failed';
          finishedOrder.push(runId);
          while (finishedOrder.length > keepFinished) runs.delete(finishedOrder.shift());
          clearTimeout(timer);
          resolve(publicView(r, true, false));
        };
        let timer = null;
        try {
          child = spawn(file, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) { finish({ code: -1, stderr: `No se pudo iniciar el proceso (${e.code || 'error'})` }); return; }
        const cap = limits.maxProcessOutputBytes;
        const sink = (key) => (chunk) => {
          if (r[key].length >= cap) { r.truncated = true; return; }
          r[key] += chunk.toString('utf8');
          if (r[key].length > cap) { r[key] = r[key].slice(0, cap); r.truncated = true; }
        };
        child.stdout.on('data', sink('stdout'));
        child.stderr.on('data', sink('stderr'));
        child.on('error', (e) => finish({ code: -1, stderr: `No se pudo iniciar el proceso (${e.code || 'error'})` }));
        child.on('close', (code, signal) => finish({ code, signal }));
        timer = setTimeout(() => { r.timedOut = true; killTree(child); }, timeout);
        timer.unref?.();
        r.kill = () => killTree(child);
      });
      return { runId, done };
    },
    cancel(runId, { role, project, force = false }) {
      const r = runs.get(runId);
      if (!r || r.owner.project !== project) throw err.notFound('Proceso no encontrado');
      if (!force && r.owner.role !== role) throw err.forbidden('Solo el rol que lo inició (o el propietario) puede cancelarlo');
      if (r.status !== 'running') throw err.conflict(`El proceso ya terminó (${r.status})`);
      r.cancelled = true; r.kill?.();
      return publicView(r);
    },
    list(project) { return [...runs.values()].filter((r) => r.owner.project === project).map((r) => publicView(r)); },
    output(runId, project) { const r = runs.get(runId); if (!r || r.owner.project !== project) throw err.notFound('Proceso no encontrado'); return publicView(r, true); },
    killAll() { for (const r of active()) { r.cancelled = true; r.kill?.(); } },
    get activeCount() { return active().length; },
  };
}
