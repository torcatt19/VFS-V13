// Auditoría con cadena de hashes (HMAC-SHA256). Cada registro incluye el hash del anterior:
// modificar, borrar o reordenar cualquier línea rompe la cadena y lo detecta verify().
// Un fichero "head" guarda el último hash para detectar truncados del final.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const GENESIS = '0'.repeat(64);

const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};

export function createAudit({ file, key, redactor, clock = () => Date.now() }) {
  if (!Buffer.isBuffer(key) || key.length < 16) throw new Error('Clave de auditoría no válida');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const headFile = `${file}.head`;
  const hashOf = (seq, ts, prev, event) => crypto.createHmac('sha256', key).update(`${seq}|${ts}|${prev}|${canonical(event)}`).digest('hex');

  let seq = 0;
  let prev = GENESIS;
  const loadTail = () => {
    if (!fs.existsSync(file)) return;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    // Toma el último registro legible: si el final quedó a medias (corte de luz) no reinicia la cadena;
    // verify() seguirá señalando la línea dañada como evidencia.
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try { const r = JSON.parse(lines[i]); if (Number.isInteger(r.seq) && typeof r.hash === 'string') { seq = r.seq; prev = r.hash; return; } } catch { /* siguiente */ }
    }
  };
  loadTail();

  const writeHead = () => fs.writeFileSync(headFile, JSON.stringify({ seq, hash: prev }));

  return {
    file,
    append(event) {
      // Ida y vuelta por JSON: lo que se hashea es EXACTAMENTE lo que se guarda (las propiedades undefined desaparecen).
      const safe = JSON.parse(JSON.stringify(redactor ? redactor.redact(event) : event));
      const nextSeq = seq + 1;
      const ts = new Date(clock()).toISOString();
      const hash = hashOf(nextSeq, ts, prev, safe);
      const line = `${JSON.stringify({ seq: nextSeq, ts, prev, event: safe, hash })}\n`;
      const fd = fs.openSync(file, 'a', 0o600);
      try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      seq = nextSeq; prev = hash; writeHead();
      return { seq: nextSeq, hash };
    },
    verify() {
      let lines = [];
      const exists = fs.existsSync(file);
      if (exists) lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      let expectPrev = GENESIS;
      for (let i = 0; i < lines.length; i += 1) {
        let r;
        try { r = JSON.parse(lines[i]); } catch { return { ok: false, count: i, brokenAt: i + 1, reason: 'línea ilegible' }; }
        if (r.seq !== i + 1) return { ok: false, count: i, brokenAt: i + 1, reason: 'secuencia interrumpida (registros borrados o reordenados)' };
        if (r.prev !== expectPrev) return { ok: false, count: i, brokenAt: r.seq, reason: 'enlace con el registro anterior roto' };
        if (hashOf(r.seq, r.ts, r.prev, r.event) !== r.hash) return { ok: false, count: i, brokenAt: r.seq, reason: 'contenido modificado' };
        expectPrev = r.hash;
      }
      let head = null;
      try { head = JSON.parse(fs.readFileSync(headFile, 'utf8')); } catch { /* sin head */ }
      if (head) {
        if (head.seq > lines.length) return { ok: false, count: lines.length, brokenAt: lines.length + 1, reason: exists ? 'registro truncado (faltan los últimos eventos)' : 'archivo de auditoría desaparecido' };
        if (head.seq === lines.length && head.hash !== expectPrev) return { ok: false, count: lines.length, brokenAt: lines.length, reason: 'el último hash no coincide con el sellado' };
      } else if (lines.length > 0) {
        return { ok: false, count: lines.length, brokenAt: 0, reason: 'falta el archivo de sellado (.head)' };
      }
      return { ok: true, count: lines.length, lastHash: expectPrev };
    },
    tail(n = 50, filter = null) {
      if (!fs.existsSync(file)) return [];
      const recs = [];
      for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) { try { recs.push(JSON.parse(l)); } catch { /* ignorar */ } }
      const sel = filter ? recs.filter(filter) : recs;
      return sel.slice(-Math.max(1, Math.min(n, 500)));
    },
  };
}
