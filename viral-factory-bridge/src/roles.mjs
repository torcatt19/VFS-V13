// Roles configurables y matriz de permisos. NO existe modo "sin restricciones": ningún rol obtiene
// permisos de administración, y "*" no es un permiso válido. Los roles de IA son independientes del proveedor.
import { err } from './errors.mjs';

export const AGENT_PERMISSIONS = Object.freeze([
  'project.read', 'fs.read', 'fs.write', 'fs.delete', 'proc.run', 'proc.powershell', 'install',
  'git.read', 'git.commit', 'git.push', 'sys.inspect', 'gateway.read', 'task.read', 'task.write', 'agent.message',
]);
export const ADMIN_PERMISSIONS = Object.freeze(['admin.tokens', 'admin.projects', 'admin.approvals', 'admin.sessions', 'audit.read']);
export const ALL_PERMISSIONS = Object.freeze([...AGENT_PERMISSIONS, ...ADMIN_PERMISSIONS]);

const RO = ['project.read', 'fs.read', 'git.read', 'gateway.read', 'task.read'];
const COLLAB = ['task.read', 'task.write', 'agent.message'];

/** Rol humano integrado: administra tokens, proyectos y aprobaciones; solo lectura sobre el código. */
export const OWNER_ROLE = Object.freeze({
  id: 'owner', label: 'Propietario', human: true,
  permissions: [...RO, 'sys.inspect', ...ADMIN_PERMISSIONS], write: [], deny: [], proc: { executables: [], npmScripts: [] },
});

export const DEFAULT_ROLES = Object.freeze({
  architect: {
    label: 'Arquitecto',
    description: 'Diseña y documenta. Lee todo el proyecto; escribe solo documentación. No ejecuta procesos.',
    permissions: [...RO, 'fs.write', 'sys.inspect', ...COLLAB],
    write: ['*.md', 'docs/**', '**/ARCHITECTURE.md'], deny: [], proc: { executables: [], npmScripts: [] },
  },
  developer: {
    label: 'Desarrollador',
    description: 'Implementa. Escribe código, ejecuta scripts del proyecto, propone instalaciones y borrados (con aprobación).',
    permissions: [...RO, 'fs.write', 'fs.delete', 'proc.run', 'install', 'git.commit', 'sys.inspect', ...COLLAB],
    write: ['**'], deny: [], proc: { executables: ['node', 'npm', 'npx', 'ffmpeg', 'ffprobe'], npmScripts: ['**'] },
  },
  integrator: {
    label: 'Integrador',
    description: 'Conecta Gateway, extensión y userscript. Ejecuta scripts de PowerShell del proyecto (con aprobación).',
    permissions: [...RO, 'fs.write', 'proc.run', 'proc.powershell', 'install', 'git.commit', 'sys.inspect', ...COLLAB],
    write: ['viral-factory-*/**', '*.md', '*.bat', '*.ps1', 'vite.config.ts', 'package.json', 'scripts/**', 'tools/**'],
    deny: [], proc: { executables: ['node', 'npm', 'npx', 'ffmpeg', 'ffprobe', 'powershell'], npmScripts: ['**'] },
  },
  qa: {
    label: 'QA',
    description: 'Prueba y verifica. Ejecuta solo scripts de prueba/lint/check; escribe solo pruebas e informes.',
    permissions: [...RO, 'fs.write', 'proc.run', 'sys.inspect', ...COLLAB],
    write: ['**/*.test.*', 'tests/**', '**/tests/**', 'TEST_REPORT.md', 'reports/**'], deny: [],
    proc: { executables: ['node', 'npm', 'ffmpeg', 'ffprobe'], npmScripts: ['test*', 'lint*', 'check*', 'build'], nodeOnlyTest: true },
  },
  production_director: {
    label: 'Director de producción IA',
    description: 'Supervisa la producción de contenido. Lee, coordina tareas y mensajes y redacta documentos; no ejecuta procesos.',
    permissions: [...RO, 'fs.write', ...COLLAB],
    write: ['*.md', 'docs/**', 'producciones/**'], deny: [], proc: { executables: [], npmScripts: [] },
  },
});

const ID = /^[a-z][a-z0-9_]{1,31}$/;

export function validateRole(id, def) {
  if (!ID.test(id)) throw err.badRequest(`Identificador de rol no válido: ${id}`);
  if (id === 'owner') throw err.badRequest('El rol "owner" está reservado');
  if (!def || typeof def !== 'object') throw err.badRequest(`Rol ${id}: definición no válida`);
  const perms = def.permissions;
  if (!Array.isArray(perms) || perms.length === 0) throw err.badRequest(`Rol ${id}: permissions debe ser una lista`);
  for (const p of perms) {
    if (p === '*' || p === 'admin' || p === 'unrestricted') throw err.badRequest(`Rol ${id}: no existe modo sin restricciones (${p})`);
    if (ADMIN_PERMISSIONS.includes(p)) throw err.badRequest(`Rol ${id}: los roles de agente no pueden tener permisos de administración (${p})`);
    if (!AGENT_PERMISSIONS.includes(p)) throw err.badRequest(`Rol ${id}: permiso desconocido (${p})`);
  }
  const write = def.write ?? [];
  if (perms.includes('fs.write') && write.length === 0) throw err.badRequest(`Rol ${id}: fs.write requiere "write" con al menos un patrón`);
  const proc = def.proc ?? { executables: [], npmScripts: [] };
  if (perms.includes('proc.run') && !(proc.executables || []).length) throw err.badRequest(`Rol ${id}: proc.run requiere proc.executables`);
  return {
    id, label: String(def.label || id), description: String(def.description || ''), human: false,
    permissions: [...new Set(perms)], write: [...write], deny: [...(def.deny ?? [])],
    proc: { executables: [...(proc.executables || [])], npmScripts: [...(proc.npmScripts || [])], nodeOnlyTest: !!proc.nodeOnlyTest },
  };
}

/** Combina los roles por defecto con los definidos por el usuario (los suyos tienen prioridad). */
export function buildRoles(custom = {}) {
  const roles = new Map();
  for (const [id, def] of Object.entries({ ...DEFAULT_ROLES, ...custom })) roles.set(id, validateRole(id, def));
  roles.set('owner', { ...OWNER_ROLE, proc: { ...OWNER_ROLE.proc } });
  return {
    get: (id) => roles.get(id),
    has: (id) => roles.has(id),
    ids: () => [...roles.keys()],
    agentIds: () => [...roles.keys()].filter((k) => k !== 'owner'),
    can: (id, perm) => !!roles.get(id)?.permissions.includes(perm),
    describe: () => [...roles.values()].map((r) => ({ id: r.id, label: r.label, human: r.human, permissions: r.permissions })),
  };
}
