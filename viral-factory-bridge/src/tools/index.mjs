import { fsTools } from './fs.mjs';
import { procTools } from './proc.mjs';
import { gitTools } from './git.mjs';
import { sysTools } from './sys.mjs';
import { collabTools } from './collab.mjs';

/** Registro de herramientas: nombre → definición. Toda herramienta declara su permiso y su esquema de argumentos. */
export function buildToolRegistry(extra = []) {
  const map = new Map();
  for (const t of [...fsTools, ...procTools, ...gitTools, ...sysTools, ...collabTools, ...extra]) {
    if (!t.name || !t.permission || !t.schema || !t.handler) throw new Error(`Herramienta mal definida: ${t.name}`);
    if (map.has(t.name)) throw new Error(`Herramienta duplicada: ${t.name}`);
    map.set(t.name, t);
  }
  return { get: (n) => map.get(n), list: () => [...map.values()], names: () => [...map.keys()] };
}
