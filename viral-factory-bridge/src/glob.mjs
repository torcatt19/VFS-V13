// Glob mínimo sobre rutas relativas con "/": `**` = cualquier profundidad, `*` = dentro de un segmento, `?` = un carácter.
export function globToRegExp(glob) {
  let re = '';
  const g = String(glob).replace(/\\/g, '/');
  for (let i = 0; i < g.length; i += 1) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i += 1; if (g[i + 1] === '/') { i += 1; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}
export const matchesAny = (globs, rel) => (globs || []).some((g) => globToRegExp(g).test(rel));
