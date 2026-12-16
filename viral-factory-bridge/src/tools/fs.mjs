import fs from 'node:fs';
import path from 'node:path';
import { err } from '../errors.mjs';
import { resolveInProject, protectedReason } from '../pathguard.mjs';
import { containsSecret } from '../redact.mjs';
import { atomicWrite, backupExisting, isBinary, isSensitiveWrite, requireWritable, sha256, stamp } from './common.mjs';
import { matchesAny } from '../glob.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.vite']);

export const fsTools = [
  {
    name: 'fs.list', permission: 'fs.read', description: 'Lista archivos y carpetas del proyecto (oculta credenciales y rutas protegidas).',
    schema: { path: { type: 'string', default: '.' }, depth: { type: 'number', int: true, min: 1, max: 4, default: 1 } },
    async handler(a, ctx) {
      const root = resolveInProject(ctx.project, a.path, { mode: 'read' });
      const max = ctx.services.limits.maxListEntries; const entries = []; let hidden = 0;
      const walk = (dir, rel, d) => {
        let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        names.sort((x, y) => x.name.localeCompare(y.name));
        for (const e of names) {
          if (entries.length >= max) return;
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (protectedReason(r.split('/'), { mode: 'read', extraDeny: ctx.project.deny })) { hidden += 1; continue; }
          if (e.isSymbolicLink()) { entries.push({ path: r, type: 'link' }); continue; }
          if (e.isDirectory()) { entries.push({ path: r, type: 'dir' }); if (d < a.depth && !SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r, d + 1); }
          else if (e.isFile()) { let size = 0; try { size = fs.statSync(path.join(dir, e.name)).size; } catch { /* */ } entries.push({ path: r, type: 'file', size }); }
        }
      };
      if (!fs.statSync(root.abs).isDirectory()) throw err.invalidArgs('path no es una carpeta');
      walk(root.abs, root.rel, 1);
      return { entries, hidden, truncated: entries.length >= max };
    },
  },
  {
    name: 'fs.read', permission: 'fs.read', description: 'Lee un archivo de texto del proyecto (máx. 1 MB). Los secretos que contenga salen redactados.',
    schema: { path: { type: 'string', required: true }, maxBytes: { type: 'number', int: true, min: 1, max: 5 * 1024 * 1024 } },
    async handler(a, ctx) {
      const r = resolveInProject(ctx.project, a.path, { mode: 'read' });
      let st; try { st = fs.statSync(r.abs); } catch { throw err.notFound('Archivo no encontrado'); }
      if (!st.isFile()) throw err.invalidArgs('path no es un archivo');
      const cap = Math.min(a.maxBytes ?? ctx.services.limits.maxReadBytes, ctx.services.limits.maxReadBytes);
      const fd = fs.openSync(r.abs, 'r');
      let buf; try { buf = Buffer.alloc(Math.min(st.size, cap)); fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
      if (isBinary(buf)) return { path: r.rel, size: st.size, binary: true };
      const text = buf.toString('utf8');
      const hasSecrets = containsSecret(text);
      return { path: r.rel, size: st.size, sha256: st.size <= cap ? sha256(buf) : undefined, truncated: st.size > cap, redacted: hasSecrets, content: text };
    },
  },
  {
    name: 'fs.search', permission: 'fs.read', description: 'Busca un texto (literal, sin distinguir mayúsculas) en los archivos de texto del proyecto.',
    schema: { query: { type: 'string', required: true, min: 2, max: 200 }, path: { type: 'string', default: '.' }, glob: { type: 'string', max: 200 }, maxResults: { type: 'number', int: true, min: 1, max: 200, default: 50 } },
    async handler(a, ctx) {
      const lim = ctx.services.limits; const root = resolveInProject(ctx.project, a.path, { mode: 'read' });
      const q = a.query.toLowerCase(); const out = []; let files = 0; let bytes = 0; let truncated = false;
      const walk = (dir, rel) => {
        let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of names) {
          if (truncated) return;
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isSymbolicLink() || protectedReason(r.split('/'), { mode: 'read', extraDeny: ctx.project.deny })) continue;
          if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r); continue; }
          if (!e.isFile() || (a.glob && !matchesAny([a.glob], r))) continue;
          let st; try { st = fs.statSync(path.join(dir, e.name)); } catch { continue; }
          if (st.size > lim.maxReadBytes) continue;
          if (files >= lim.maxSearchFiles || bytes + st.size > lim.maxSearchBytes) { truncated = true; return; }
          files += 1; bytes += st.size;
          const buf = fs.readFileSync(path.join(dir, e.name)); if (isBinary(buf)) continue;
          buf.toString('utf8').split(/\r?\n/).some((line, i) => {
            if (line.toLowerCase().includes(q)) { out.push({ path: r, line: i + 1, text: line.slice(0, 200) }); if (out.length >= a.maxResults) { truncated = true; return true; } }
            return false;
          });
        }
      };
      walk(root.abs, root.rel);
      return { matches: out, filesScanned: files, truncated };
    },
  },
  {
    name: 'fs.write', permission: 'fs.write', description: 'Crea o reemplaza un archivo (escritura atómica, con copia previa). Requiere proyecto con escritura autorizada.',
    schema: { path: { type: 'string', required: true }, content: { type: 'string', required: true, max: 2 * 1024 * 1024 }, expectedSha256: { type: 'string', pattern: /^[0-9a-f]{64}$/ }, createDirs: { type: 'boolean', default: false } },
    auditArgs: (a) => ({ path: a.path, bytes: Buffer.byteLength(a.content), createDirs: a.createDirs }),
    async prepare(a, ctx) {
      const r = resolveInProject(ctx.project, a.path, { mode: 'write' });
      requireWritable(ctx, r.rel);
      if (Buffer.byteLength(a.content) > ctx.services.limits.maxWriteBytes) throw err.tooLarge('Contenido demasiado grande');
      if (containsSecret(a.content)) throw err.forbidden('El contenido parece incluir una credencial: no se escribe (evita nuevas exposiciones)', { code: 'secret_in_content' });
      if (fs.existsSync(r.abs)) {
        if (!fs.statSync(r.abs).isFile()) throw err.invalidArgs('path no es un archivo');
        const cur = fs.readFileSync(r.abs);
        if (a.expectedSha256 && sha256(cur) !== a.expectedSha256) throw err.conflict('El archivo cambió desde que lo leíste (sha256 distinto)');
        if (a.content.includes('[REDACTADO]') && !isBinary(cur) && containsSecret(cur.toString('utf8'))) throw err.conflict('El archivo original contiene secretos que tú viste redactados: escribirlo así los destruiría');
      }
      return { r, approval: isSensitiveWrite(r.rel) ? { reason: `Modifica un archivo sensible del proyecto (${r.rel})`, summary: `escribir ${r.rel} (${Buffer.byteLength(a.content)} bytes)` } : null };
    },
    async handler(a, ctx, { r }) {
      const dir = path.dirname(r.abs);
      if (!fs.existsSync(dir)) { if (!a.createDirs) throw err.notFound('La carpeta no existe (usa createDirs)'); resolveInProject(ctx.project, path.dirname(a.path), { mode: 'write' }); fs.mkdirSync(dir, { recursive: true }); }
      const backup = backupExisting(ctx, r.abs, r.rel);
      atomicWrite(r.abs, a.content);
      return { path: r.rel, bytes: Buffer.byteLength(a.content), sha256: sha256(Buffer.from(a.content)), backup };
    },
  },
  {
    name: 'fs.backup', permission: 'fs.read', description: 'Copia un archivo a la carpeta de copias del proyecto (fuera del proyecto).',
    schema: { path: { type: 'string', required: true } },
    async handler(a, ctx) {
      const r = resolveInProject(ctx.project, a.path, { mode: 'read' });
      if (!fs.existsSync(r.abs) || !fs.statSync(r.abs).isFile()) throw err.notFound('Archivo no encontrado');
      return { backup: backupExisting(ctx, r.abs, r.rel), path: r.rel };
    },
  },
  {
    name: 'fs.delete', permission: 'fs.delete', description: 'Mueve un archivo o carpeta a la papelera del proyecto (recuperable). SIEMPRE requiere aprobación.',
    schema: { path: { type: 'string', required: true } },
    async prepare(a, ctx) {
      const r = resolveInProject(ctx.project, a.path, { mode: 'write' });
      requireWritable(ctx, r.rel);
      if (!r.rel) throw err.forbidden('No se puede borrar la raíz del proyecto');
      if (!fs.existsSync(r.abs)) throw err.notFound('No existe');
      let n = 1; if (fs.statSync(r.abs).isDirectory()) { n = 0; const c = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { n += 1; if (e.isDirectory()) c(path.join(d, e.name)); } }; c(r.abs); }
      return { r, approval: { reason: 'Borrado de archivos', summary: `mover a la papelera ${r.rel} (${n} elemento${n === 1 ? '' : 's'})` } };
    },
    async handler(a, ctx, { r }) {
      const priv = ctx.services.projects.privateDir(ctx.project.id);
      const dest = path.join(priv, 'trash', stamp(new Date(ctx.services.clock())), ...r.rel.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.renameSync(r.abs, dest); } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        fs.cpSync(r.abs, dest, { recursive: true, errorOnExist: true }); fs.rmSync(r.abs, { recursive: true, force: false });
      }
      return { movedTo: path.relative(priv, dest).split(path.sep).join('/'), path: r.rel, recoverable: true };
    },
  },
];
