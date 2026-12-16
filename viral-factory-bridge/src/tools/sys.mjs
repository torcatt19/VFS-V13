import os from 'node:os';
import { err } from '../errors.mjs';
import { resolveExecutable } from '../executables.mjs';
import { scrubEnv } from '../redact.mjs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export async function probeGateway(urlStr, { timeoutMs = 3000, fetchImpl = fetch } = {}) {
  let u; try { u = new URL(urlStr); } catch { throw err.invalidArgs('URL de Gateway no válida'); }
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) throw err.forbidden('Solo se consulta un Gateway local (http://127.0.0.1 o localhost)');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(new URL('/v1/health', u), { signal: ctl.signal, redirect: 'error', headers: { accept: 'application/json' } }); // sin Authorization
    const j = await res.json().catch(() => null);
    if (!j) return { reachable: true, httpStatus: res.status, valid: false };
    const engines = {}; for (const [k, v] of Object.entries(j.engines || {})) engines[k] = v && v.status;
    return { reachable: true, httpStatus: res.status, valid: j.service === 'viral-factory-studio-gateway', service: j.service, version: j.version, contractVersion: j.contractVersion, persistenceEnabled: j.persistenceEnabled, maxExportDurationSec: j.maxExportDurationSec, engines };
  } catch (e) {
    return { reachable: false, error: e.name === 'AbortError' ? 'timeout' : 'connection_failed' };
  } finally { clearTimeout(t); }
}

export const sysTools = [
  {
    name: 'sys.info', permission: 'sys.inspect', description: 'Información del equipo (SO, CPU, memoria, Node, FFmpeg disponibles). Sin variables de entorno ni nombres de usuario.', schema: {},
    async handler(_a, ctx) {
      const cpus = os.cpus();
      const tools = {};
      for (const n of ['ffmpeg', 'ffprobe', 'git']) { try { resolveExecutable(n, { config: ctx.services.config }); tools[n] = true; } catch { tools[n] = false; } }
      return { platform: process.platform, arch: process.arch, release: os.release(), node: process.version, cpuCount: cpus.length, cpuModel: cpus[0]?.model, totalMemMB: Math.round(os.totalmem() / 1048576), freeMemMB: Math.round(os.freemem() / 1048576), uptimeSec: Math.round(os.uptime()), loadavg: os.loadavg().map((x) => Math.round(x * 100) / 100), tools };
    },
  },
  {
    name: 'sys.processes', permission: 'sys.inspect', description: 'Lista procesos del sistema (solo PID y nombre; sin línea de comandos).',
    schema: { filter: { type: 'string', max: 60 } },
    async handler(a, ctx) {
      const win = process.platform === 'win32';
      const file = win ? 'tasklist' : 'ps'; const args = win ? ['/FO', 'CSV', '/NH'] : ['-eo', 'pid=,comm='];
      const { done } = ctx.services.runner.start({ file, args, cwd: ctx.project.root, env: scrubEnv(process.env), timeoutSec: 15, owner: { role: ctx.role.id, sub: ctx.principal.sub, project: ctx.project.id }, label: 'sys.processes' });
      const r = await done;
      const rows = r.stdout.split(/\r?\n/).filter(Boolean).map((l) => {
        if (win) { const m = /^"([^"]+)","(\d+)"/.exec(l); return m ? { pid: Number(m[2]), name: m[1] } : null; }
        const m = /^\s*(\d+)\s+(.+)$/.exec(l); return m ? { pid: Number(m[1]), name: m[2].trim() } : null;
      }).filter(Boolean).filter((p) => !a.filter || p.name.toLowerCase().includes(a.filter.toLowerCase()));
      return { count: rows.length, processes: rows.slice(0, 300) };
    },
  },
  {
    name: 'gateway.health', permission: 'gateway.read', description: 'Comprueba el estado del Viral Factory Gateway local (GET /v1/health, sin credenciales).', schema: {},
    async handler(_a, ctx) {
      const url = ctx.project.gateway?.url || ctx.services.config.gatewayUrl || 'http://127.0.0.1:8787';
      return { url, ...(await probeGateway(url, { fetchImpl: ctx.services.fetchImpl })) };
    },
  },
];
