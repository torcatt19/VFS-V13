// Registro de proyectos. Cada proyecto es un universo aparte: raíz propia, datos privados propios
// (tareas, mensajes, memoria, copias, papelera), repositorio y configuración propios. Nada se comparte.
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';
import { forbiddenGrantReason, isInside } from './pathguard.mjs';

const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const DEFAULT_AUTO_APPROVE = ['ffmpeg', 'ffprobe']; // el resto de ejecuciones de código del proyecto pide aprobación

export function createProjectRegistry({ dataDir, clock = () => Date.now(), grantOptions = {} }) {
  const file = path.join(dataDir, 'projects.json');
  fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  let projects = {};
  try { projects = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* primera ejecución */ }
  const save = () => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(projects, null, 2)); fs.renameSync(tmp, file); };
  const privateDir = (id) => path.join(dataDir, 'projects', id);

  const normalize = (p) => ({ ...p, deny: p.deny ?? [], protectedBranches: p.protectedBranches ?? ['master', 'main'], autoApprove: p.autoApprove ?? DEFAULT_AUTO_APPROVE, gitCommit: p.gitCommit ?? 'allow', write: !!p.write });

  return {
    privateDir,
    add(def) {
      if (!def || !ID.test(def.id || '')) throw err.badRequest('id de proyecto no válido (minúsculas, números y guiones; 2-41 caracteres)');
      if (projects[def.id]) throw err.conflict(`El proyecto ${def.id} ya existe`);
      if (typeof def.root !== 'string' || !path.isAbsolute(def.root)) throw err.badRequest('root debe ser una ruta absoluta');
      const why = forbiddenGrantReason(def.root, grantOptions);
      if (why) throw err.pathDenied(why);
      let real;
      try { real = fs.realpathSync.native(def.root); if (!fs.statSync(real).isDirectory()) throw new Error('no dir'); } catch { throw err.badRequest('La raíz del proyecto no existe o no es una carpeta'); }
      const why2 = forbiddenGrantReason(real, grantOptions);
      if (why2) throw err.pathDenied(why2);
      for (const other of Object.values(projects)) {
        if (isInside(other.root, real) || isInside(real, other.root)) throw err.conflict(`La raíz se solapa con el proyecto ${other.id}: los proyectos no pueden compartir carpetas`);
      }
      const autoDeny = [];
      const realData = fs.realpathSync.native(dataDir);
      if (isInside(real, realData)) { const rel = path.relative(real, realData).split(path.sep).join('/'); autoDeny.push(rel, `${rel}/**`); }
      const p = normalize({
        id: def.id, name: String(def.name || def.id).slice(0, 80), root: real, repo: def.repo ? String(def.repo).slice(0, 200) : null,
        write: !!def.write, gitCommit: def.gitCommit === 'approval' ? 'approval' : 'allow',
        deny: [...autoDeny, ...(Array.isArray(def.deny) ? def.deny.map(String) : [])],
        autoApprove: Array.isArray(def.autoApprove) ? def.autoApprove.map(String) : undefined,
        protectedBranches: Array.isArray(def.protectedBranches) ? def.protectedBranches.map(String) : undefined,
        gateway: def.gateway ? { url: String(def.gateway.url) } : null,
        createdAt: new Date(clock()).toISOString(),
      });
      projects[p.id] = p; save();
      fs.mkdirSync(privateDir(p.id), { recursive: true });
      return p;
    },
    get(id) { const p = projects[id]; return p ? normalize(p) : null; },
    require(id) { const p = this.get(id); if (!p) throw err.notFound(`Proyecto desconocido: ${id}`); return p; },
    list() { return Object.values(projects).map(normalize); },
    update(id, patch) {
      const p = this.require(id);
      const allowed = ['name', 'write', 'gitCommit', 'autoApprove', 'protectedBranches', 'deny', 'repo', 'gateway'];
      for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw err.invalidArgs(`Campo no modificable: ${k}`);
      projects[id] = { ...p, ...patch }; save();
      return normalize(projects[id]);
    },
    remove(id) { this.require(id); delete projects[id]; save(); }, // no borra archivos: solo deja de estar autorizado
  };
}
