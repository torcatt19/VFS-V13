// Validador mínimo de argumentos (sin dependencias). Rechaza campos desconocidos y tipos erróneos.
import { err } from './errors.mjs';

export function validateArgs(schema, args, label = 'args') {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw err.invalidArgs(`${label} debe ser un objeto`);
  const out = {};
  for (const k of Object.keys(args)) if (!(k in schema)) throw err.invalidArgs(`Campo desconocido: ${k}`);
  for (const [name, rule] of Object.entries(schema)) {
    let v = args[name];
    if (v === undefined) {
      if (rule.required) throw err.invalidArgs(`Falta el campo obligatorio: ${name}`);
      if (rule.default !== undefined) out[name] = rule.default;
      continue;
    }
    const t = rule.type;
    if (t === 'string') {
      if (typeof v !== 'string') throw err.invalidArgs(`${name} debe ser texto`);
      if (v.length > (rule.max ?? 4096)) throw err.invalidArgs(`${name} excede ${rule.max ?? 4096} caracteres`);
      if (rule.min !== undefined && v.length < rule.min) throw err.invalidArgs(`${name} es demasiado corto`);
      if (rule.pattern && !rule.pattern.test(v)) throw err.invalidArgs(`${name} tiene un formato no válido`);
      if (v.includes('\0')) throw err.invalidArgs(`${name} contiene caracteres no permitidos`);
    } else if (t === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw err.invalidArgs(`${name} debe ser un número`);
      if (rule.int && !Number.isInteger(v)) throw err.invalidArgs(`${name} debe ser entero`);
      if (rule.min !== undefined && v < rule.min) throw err.invalidArgs(`${name} debe ser ≥ ${rule.min}`);
      if (rule.max !== undefined && v > rule.max) throw err.invalidArgs(`${name} debe ser ≤ ${rule.max}`);
    } else if (t === 'boolean') {
      if (typeof v !== 'boolean') throw err.invalidArgs(`${name} debe ser booleano`);
    } else if (t === 'array') {
      if (!Array.isArray(v)) throw err.invalidArgs(`${name} debe ser una lista`);
      if (v.length > (rule.max ?? 100)) throw err.invalidArgs(`${name} tiene demasiados elementos`);
      for (const it of v) {
        if (rule.items === 'string' && (typeof it !== 'string' || it.length > (rule.itemMax ?? 2048) || it.includes('\0'))) throw err.invalidArgs(`${name} solo admite textos válidos`);
      }
    } else if (t === 'object') {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) throw err.invalidArgs(`${name} debe ser un objeto`);
    }
    if (rule.enum && !rule.enum.includes(v)) throw err.invalidArgs(`${name} debe ser uno de: ${rule.enum.join(', ')}`);
    out[name] = v;
  }
  return out;
}
