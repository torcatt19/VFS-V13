#!/usr/bin/env node
// CLI de administración LOCAL. Quien puede leer data/bridge.secret es el propietario: por eso los tokens
// de propietario solo se emiten aquí. Uso: node src/cli.mjs <init|start|issue-token|add-project|list-projects|verify-audit|roles|approvals|approve|deny>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge } from './bridge.mjs';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');

function parse(argv) {
  const flags = {}; const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; flags[k] = v; } else rest.push(argv[i]);
  }
  return { flags, rest };
}
const ttl = (v, d) => { if (!v) return d; const m = /^(\d+)(s|m|h|d)?$/.exec(String(v)); if (!m) throw new Error('--ttl inválido (ej. 30m, 8h, 2d)'); return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2] || 's']; };

function loadConfig(flags) {
  const file = flags.config ? path.resolve(flags.config) : path.join(pkgRoot, 'bridge.config.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`No se pudo leer ${file}: ${e.message}`); }
}

async function main() {
  const { flags, rest } = parse(process.argv.slice(2));
  const cmd = rest[0];
  const config = loadConfig(flags);
  const dataDir = path.resolve(flags.data || process.env.VFB_DATA_DIR || config.dataDir || path.join(pkgRoot, 'data'));
  const mk = () => createBridge({ dataDir, config });

  switch (cmd) {
    case 'init': {
      const b = mk(); b.close();
      console.log(`Datos del puente listos en: ${dataDir}\nLa clave de firma está en data/bridge.secret (no la compartas ni la subas a Git).\nSiguiente paso: add-project y issue-token.`);
      return 0;
    }
    case 'add-project': {
      if (!flags.id || !flags.root) throw new Error('Uso: add-project --id <id> --root <carpeta> [--name <nombre>] [--write] [--repo <url>] [--git-commit allow|approval]');
      const b = mk();
      const p = b.addProject('owner@cli', { id: flags.id, root: path.resolve(String(flags.root)), name: flags.name, write: !!flags.write, repo: flags.repo, gitCommit: flags['git-commit'] });
      b.close(); console.log(`Proyecto autorizado: ${p.id} -> ${p.root} (escritura: ${p.write ? 'sí' : 'no'})`); return 0;
    }
    case 'list-projects': {
      const b = mk(); for (const p of b.projects.list()) console.log(`${p.id}\t${p.root}\twrite=${p.write}\tgitCommit=${p.gitCommit}`); b.close(); return 0;
    }
    case 'roles': { const b = mk(); for (const r of b.roles.describe()) console.log(`${r.id.padEnd(22)} ${r.label}: ${r.permissions.join(', ')}`); b.close(); return 0; }
    case 'issue-token': {
      if (!flags.role) throw new Error('Uso: issue-token --role <rol|owner> [--project <id>] [--ttl 8h] [--sub nombre]');
      const b = mk();
      let out;
      if (flags.role === 'owner') {
        out = b.tokens.issue({ sub: String(flags.sub || 'owner'), role: 'owner', project: null, ttlSec: ttl(flags.ttl, 8 * 3600) });
        b.audit.append({ actor: 'owner@cli', role: 'owner', action: 'token.issue', targetRole: 'owner', jti: out.claims.jti, exp: out.claims.exp });
      } else out = b.issueToken('owner@cli', { role: String(flags.role), project: String(flags.project || ''), ttlSec: ttl(flags.ttl, 8 * 3600), sub: flags.sub && String(flags.sub) });
      b.close();
      console.error(`Token ${flags.role}${flags.project ? ` para ${flags.project}` : ''} (caduca ${new Date(out.claims.exp * 1000).toISOString()}). Se muestra UNA vez:`);
      console.log(out.token); return 0;
    }
    case 'verify-audit': {
      const b = mk(); const v = b.audit.verify(); b.close();
      console.log(v.ok ? `Auditoría ÍNTEGRA: ${v.count} registros` : `Auditoría ALTERADA en el registro ${v.brokenAt}: ${v.reason}`); return v.ok ? 0 : 1;
    }
    case 'approvals': case 'approve': case 'deny': {
      // Cliente HTTP local para el propietario: lista y decide aprobaciones del puente en marcha.
      // El token de propietario se lee de VFB_TOKEN (mejor que --token: no queda en el historial de la consola).
      const token = process.env.VFB_TOKEN || (typeof flags.token === 'string' ? flags.token : '');
      if (!token) throw new Error('Falta el token de propietario: define VFB_TOKEN (emítelo con: issue-token --role owner)');
      const base = `http://127.0.0.1:${Number(flags.port || config.port || 8788)}`;
      const call = async (method, p2, body) => {
        let res; try { res = await fetch(base + p2, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); } catch { throw new Error(`No se pudo conectar con el puente en ${base} (¿está en marcha?)`); }
        const j = await res.json().catch(() => ({})); if (!j.ok) throw new Error(`${j.error?.code || res.status}: ${j.error?.message || 'error'}`); return j;
      };
      if (cmd === 'approvals') {
        const { approvals } = await call('GET', '/v1/approvals?status=pending');
        if (!approvals.length) console.log('No hay aprobaciones pendientes.');
        for (const a of approvals) console.log(`${a.id}  [${a.role}@${a.project}]  ${a.tool}\n    ${a.summary || ''}\n    motivo: ${a.reason}\n    caduca: ${new Date(a.expiresAt).toISOString()}`);
        return 0;
      }
      const id = rest[1]; if (!/^[0-9a-f]{16}$/.test(id || '')) throw new Error(`Uso: ${cmd} <id de 16 caracteres> [--note "texto"]`);
      const { approval } = await call('POST', `/v1/approvals/${id}/decision`, { decision: cmd === 'approve' ? 'approve' : 'deny', note: typeof flags.note === 'string' ? flags.note : undefined });
      console.log(`Aprobación ${approval.id}: ${approval.status}`); return 0;
    }
    case 'start': {
      const b = mk();
      const s = await startServer(b, { host: String(flags.host || config.host || '127.0.0.1'), port: Number(flags.port || config.port || 8788), allowedOrigins: config.allowedOrigins || [] });
      console.log(`Viral Factory Bridge escuchando en http://${s.host}:${s.port} (solo local). Ctrl+C para detener.`);
      const stop = async () => { await s.close(); process.exit(0); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
      return null;
    }
    default:
      console.log('Comandos: init | add-project | list-projects | roles | issue-token | verify-audit | start | approvals | approve <id> | deny <id>'); return cmd ? 2 : 0;
  }
}

main().then((c) => { if (c !== null) process.exit(c); }).catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
