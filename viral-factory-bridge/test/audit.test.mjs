import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createAudit } from '../src/audit.mjs';
import { createRedactor } from '../src/redact.mjs';
import { tmp, rm, makeClock } from './helpers.mjs';

const KEY = crypto.randomBytes(32);
function fresh(n = 5) {
  const dir = tmp(); const file = path.join(dir, 'audit.jsonl'); const clock = makeClock();
  const a = createAudit({ file, key: KEY, clock, redactor: createRedactor() });
  for (let i = 1; i <= n; i += 1) { clock.advance(1000); a.append({ actor: 'dev', action: 'tool', tool: 'fs.read', n: i }); }
  return { dir, file, a, clock };
}
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
const setLines = (f, ls) => fs.writeFileSync(f, ls.join('\n') + '\n');

test('cadena íntegra: verifica N registros y cada uno enlaza con el anterior', () => {
  const { dir, file, a } = fresh(5);
  const v = a.verify(); assert.equal(v.ok, true); assert.equal(v.count, 5);
  const recs = lines(file).map((l) => JSON.parse(l));
  assert.equal(recs[0].prev, '0'.repeat(64)); for (let i = 1; i < 5; i += 1) assert.equal(recs[i].prev, recs[i - 1].hash);
  rm(dir);
});

test('detecta modificación del contenido de cualquier registro', () => {
  const { dir, file, a } = fresh(5); const ls = lines(file); const r = JSON.parse(ls[2]); r.event.actor = 'otro'; ls[2] = JSON.stringify(r); setLines(file, ls);
  const v = a.verify(); assert.equal(v.ok, false); assert.equal(v.brokenAt, 3); assert.match(v.reason, /modificado/); rm(dir);
});

test('detecta borrado de un registro intermedio y reordenación', () => {
  let { dir, file, a } = fresh(5); let ls = lines(file); ls.splice(2, 1); setLines(file, ls);
  let v = a.verify(); assert.equal(v.ok, false); assert.match(v.reason, /secuencia|enlace/); rm(dir);
  ({ dir, file, a } = fresh(5)); ls = lines(file); [ls[1], ls[2]] = [ls[2], ls[1]]; setLines(file, ls);
  v = a.verify(); assert.equal(v.ok, false); rm(dir);
});

test('detecta truncado del final y la desaparición del archivo (gracias al sello .head)', () => {
  let { dir, file, a } = fresh(5); setLines(file, lines(file).slice(0, 3));
  let v = a.verify(); assert.equal(v.ok, false); assert.match(v.reason, /truncado/); rm(dir);
  ({ dir, file, a } = fresh(5)); fs.unlinkSync(file);
  v = a.verify(); assert.equal(v.ok, false); assert.match(v.reason, /desaparecido|truncado/); rm(dir);
});

test('detecta una línea falsificada sin la clave y una línea ilegible', () => {
  const { dir, file, a } = fresh(3);
  const forged = { seq: 4, ts: new Date().toISOString(), prev: JSON.parse(lines(file)[2]).hash, event: { actor: 'x' }, hash: crypto.createHash('sha256').update('adivinado').digest('hex') };
  fs.appendFileSync(file, JSON.stringify(forged) + '\n');
  assert.equal(a.verify().ok, false);
  setLines(file, [...lines(file).slice(0, 3), '{no es json']); assert.equal(a.verify().ok, false); rm(dir);
});

test('otra clave no puede dar por buena la cadena', () => {
  const { dir, file } = fresh(3);
  const b = createAudit({ file, key: crypto.randomBytes(32), clock: makeClock() });
  assert.equal(b.verify().ok, false); rm(dir);
});

test('los secretos se redactan ANTES de escribir y el hash sigue siendo válido', () => {
  const { dir, file, a } = fresh(1); const falsa = ['gsk', '_', 'Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5'].join('');
  a.append({ actor: 'dev', note: `clave ${falsa}`, GROQ_API_KEY: 'valorquenosale123' });
  const raw = fs.readFileSync(file, 'utf8'); assert.ok(!raw.includes(falsa)); assert.ok(!raw.includes('valorquenosale123')); assert.ok(raw.includes('[REDACTADO]'));
  assert.equal(a.verify().ok, true); rm(dir);
});

test('tras reiniciar continúa la misma cadena sin romperla', () => {
  const { dir, file, clock } = fresh(3);
  const b = createAudit({ file, key: KEY, clock, redactor: createRedactor() }); b.append({ actor: 'dev', action: 'despues' });
  const v = b.verify(); assert.equal(v.ok, true); assert.equal(v.count, 4);
  assert.equal(b.tail(2).length, 2); assert.equal(b.tail(10, (r) => r.event.action === 'despues').length, 1); rm(dir);
});

test('sin archivo head y con registros, la verificación falla; sin nada, está vacía y correcta', () => {
  const { dir, file, a } = fresh(2); fs.unlinkSync(`${file}.head`); assert.equal(a.verify().ok, false); rm(dir);
  const d2 = tmp(); const e = createAudit({ file: path.join(d2, 'a.jsonl'), key: KEY }); assert.deepEqual(e.verify(), { ok: true, count: 0, lastHash: '0'.repeat(64) }); rm(d2);
});

test('eventos con propiedades undefined/null verifican bien (lo hasheado es lo guardado)', () => {
  const { dir, a } = fresh(1);
  a.append({ actor: 'dev', action: 'x', decidedBy: undefined, nota: null, lista: [1, undefined, 3], anidado: { a: undefined, b: 1 } });
  assert.equal(a.verify().ok, true); rm(dir);
});

test('un registro con firma VÁLIDA copiado de otra cadena (misma clave) se detecta por el enlace con el anterior', () => {
  const A = fresh(4);
  // Cadena B: misma clave, OTRA historia. Su registro 3 es auténtico (HMAC correcto, seq=3) pero su prev no es el de A.
  const dirB = tmp(); const B = createAudit({ file: path.join(dirB, 'audit.jsonl'), key: KEY, clock: makeClock(), redactor: createRedactor() });
  for (let i = 1; i <= 4; i += 1) B.append({ actor: 'otro', action: 'otra-historia', n: i * 100 });
  const ls = lines(A.file); ls[2] = lines(B.file)[2]; setLines(A.file, ls);
  const v = A.a.verify(); assert.equal(v.ok, false); assert.match(v.reason, /enlace/); assert.equal(v.brokenAt, 3); rm(A.dir); rm(dirB);
});
