// Preflight de calidad ANTES de exportar (acabado `social_pro`): con los medios ya resueltos revisa cada escena
//  1) técnica (assessClip: negro, estático, ilegible) en los clips que están en disco,
//  2) opcional, visión: 1 fotograma central contra la frase (lotes de 2, ≤ 4 llamadas por vídeo, misma validación framesSeen que el Inspector),
//  3) un único re-resolve selectivo por escena que falla (lo decide quien llama: siguiente candidato → variante+1 → siguiente ruta).
// Los resultados se guardan en data/qc-cache.json (clave sha256(mediaUrl + frase), 7 días). Nunca bloquea el render: solo informa.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LabeledImageInput } from '../ai/router.js';
import type { ClipQcReport } from '../render/clip-qc.js';
import { buildVisionValidator, type MediaProbe, type VisionFrame } from './inspector-agent.js';
import type { AgentLlm, AgentTrace } from './types.js';

const GATEWAY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const QC_CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
export const QC_CACHE_MAX = 2000;
export const PREFLIGHT_MAX_VISION_CALLS = 4;
const VISION_BATCH = 2;
/** Una escena con visión por debajo de esto se considera fuera de tema. */
const MIN_VISION_SCORE = 40;
const BLOCKING_FLAGS = new Set(['unreadable', 'no_video_stream', 'too_short', 'mostly_black', 'static', 'green_screen', 'dark_flash']);
/** Nota de una escena que la visión debía mirar y no miró: ni aprobada ni suspendida. */
export const UNREVIEWED_SCORE = 50;
/** Versión del criterio: al cambiarlo, las notas guardadas con el criterio anterior dejan de valer. */
const QC_RULES = 'v4|';

export const qcKey = (mediaUrl: string, sceneText: string): string => crypto.createHash('sha256').update(`${QC_RULES}${mediaUrl}${sceneText}`).digest('hex');

export interface QcCacheEntry { at: number; ok: boolean; reasons: string[]; score: number; vision: boolean; freeSide?: 'left' | 'right' | 'none' }

/** Caché persistente acotada: escritura atómica (tmp + rename), TTL y tope de entradas (se expulsan las más antiguas). */
export class QcCache {
  private map: Map<string, QcCacheEntry> | null = null;
  private dirty = false;
  constructor(private readonly file: string = path.join(GATEWAY_ROOT, 'data', 'qc-cache.json'), private readonly opts: { ttlMs?: number; max?: number; now?: () => number } = {}) {}
  private now(): number { return (this.opts.now ?? Date.now)(); }
  private load(): Map<string, QcCacheEntry> {
    if (this.map) return this.map;
    const m = new Map<string, QcCacheEntry>();
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { entries?: Record<string, QcCacheEntry> };
      for (const [k, v] of Object.entries(raw.entries ?? {})) {
        if (v && typeof v.at === 'number' && typeof v.ok === 'boolean' && Array.isArray(v.reasons) && Number.isFinite(v.score)) m.set(k, { at: v.at, ok: v.ok, reasons: v.reasons.map(String), score: v.score, vision: !!v.vision });
      }
    } catch { /* sin caché o ilegible: se empieza vacía */ }
    this.map = m;
    return m;
  }
  get(key: string): QcCacheEntry | undefined {
    const m = this.load();
    const e = m.get(key);
    if (!e) return undefined;
    if (this.now() - e.at > (this.opts.ttlMs ?? QC_CACHE_TTL_MS)) { m.delete(key); this.dirty = true; return undefined; }
    return e;
  }
  set(key: string, e: Omit<QcCacheEntry, 'at'>): void {
    const m = this.load();
    m.delete(key);
    m.set(key, { ...e, at: this.now() });
    const max = this.opts.max ?? QC_CACHE_MAX;
    while (m.size > max) { const oldest = m.keys().next().value as string | undefined; if (oldest === undefined) break; m.delete(oldest); }
    this.dirty = true;
  }
  /** Guarda en disco si hubo cambios; un fallo de escritura nunca rompe el render. */
  flush(): void {
    if (!this.dirty || !this.map) return;
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: Object.fromEntries(this.map) }));
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch { try { fs.rmSync(tmp, { force: true }); } catch { /* nada */ } }
  }
}

let defaultCache: QcCache | null = null;
/** Caché compartida del proceso. `VF_QC_CACHE_FILE` cambia el archivo (los tests no tocan data/). */
export function getDefaultQcCache(): QcCache { return (defaultCache ??= new QcCache(process.env.VF_QC_CACHE_FILE || undefined)); }

export interface PreflightSceneInput {
  /** 0-based, igual que el Inspector. */
  index: number;
  text: string;
  durationSec: number;
  kind: 'text' | 'image' | 'video';
  /** URL del medio. */
  url?: string;
  /** URL estable para la clave de la caché (p. ej. la del stock original: la copia local cambia en cada descarga). Por defecto, `url`. */
  cacheUrl?: string;
  /** Archivo local si el medio está en disco; sin él (solo remoto) la escena no se revisa. */
  file?: string | null;
  /** Foto o imagen fija: no se mide movimiento. */
  isImage?: boolean;
  /** Relevancia 0-100 del ranking (undefined = no medida): decide qué escenas pasan primero a visión. */
  relevance?: number;
  /** false = medio del usuario o tarjeta: se revisa y se informa, pero no se re-resuelve. */
  retryable?: boolean;
}

export interface PreflightSceneResult { /** Banderas medidas en el clip (el Inspector final no las repite). */ flags?: string[]; freeSide?: 'left' | 'right' | 'none'; scene: number; ok: boolean; reasons: string[]; score: number; /** La visión validó esta escena (la inspección posterior no la reenvía). */ visionChecked?: boolean; /** La visión debía revisarla y no llegó a responder. */ unreviewed?: boolean }
export interface PreflightResult { scenes: PreflightSceneResult[]; retried: number[]; usedAi: boolean; visionCalls: number; notes: string[] }

export interface PreflightDeps {
  llm: AgentLlm;
  assessClip: (file: string, opts: { ffmpegBin?: string; timeoutMs?: number }) => Promise<ClipQcReport>;
  probe: Pick<MediaProbe, 'frameJpeg'>;
  cache?: QcCache;
  ffmpegBin?: string;
  env?: NodeJS.ProcessEnv;
  trace?: AgentTrace;
  maxVisionCalls?: number;
  /** El vídeo es 9:16: la visión juzga el recorte central que se verá, no el clip entero. */
  vertical?: boolean;
  /** Tiempo máximo de extracción de un fotograma (por defecto 15 s). */
  frameTimeoutMs?: number;
  /** Si `aborted` pasa a true (plazo global vencido) no se inicia más trabajo. */
  abort?: { aborted: boolean };
  say?: (state: 'working' | 'done' | 'rules' | 'error', text: string) => void;
  /** Un único intento por escena que falla: devuelve el medio nuevo (ya aplicado por quien llama) o null. */
  reResolve?: (index: number, reasons: string[]) => Promise<PreflightSceneInput | null>;
}

/** El motivo como lo lee una persona en la Sala de control. */
export function plainReason(reason?: string): string {
  const [code, ...rest] = (reason ?? '').split(':');
  const detail = rest.join(':').trim();
  if (code === 'off_topic') return detail || 'la imagen no va con la frase';
  if (code === 'artifact') return detail || 'la imagen tiene defectos';
  if (code === 'black') return 'la imagen sale en negro';
  if (code === 'low_motion' || code === 'arranque_sin_movimiento') return 'el clip casi no se mueve';
  return 'la imagen no pasa el control';
}

interface Pending { input: PreflightSceneInput; tech: { reasons: string[]; ok: boolean; clipSec?: number; flags?: string[] }; res: PreflightSceneResult }

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** Plazo global: si vence, `runPreflight` deja de iniciar trabajo y quien llama sigue sin preflight. */
export async function runPreflightWithDeadline(scenes: PreflightSceneInput[], deps: PreflightDeps, ms = 120_000): Promise<{ result: PreflightResult } | { timedOut: true }> {
  const abort = deps.abort ?? { aborted: false };
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<{ timedOut: true }>((resolve) => { timer = setTimeout(() => { abort.aborted = true; resolve({ timedOut: true }); }, ms); });
  try {
    return await Promise.race([runPreflight(scenes, { ...deps, abort }).then((result) => ({ result })), deadline]);
  } finally { if (timer) clearTimeout(timer); }
}

const clamp = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

async function technical(input: PreflightSceneInput, deps: PreflightDeps): Promise<{ reasons: string[]; ok: boolean; score: number; clipSec?: number; flags?: string[]; remote?: boolean }> {
  if (input.kind === 'text') return { reasons: [], ok: true, score: 100 };
  if (!input.file) return { reasons: ['remote_not_checked'], ok: true, score: 100, remote: true };
  if (input.isImage || input.kind === 'image') return { reasons: [], ok: true, score: 100 };
  let report: ClipQcReport;
  try { report = await deps.assessClip(input.file, { ffmpegBin: deps.ffmpegBin, timeoutMs: 60_000 }); } catch { return { reasons: ['qc_unavailable'], ok: true, score: 100 }; }
  const blocking = report.flags.filter((f) => BLOCKING_FLAGS.has(f));
  const soft = report.flags.filter((f) => !BLOCKING_FLAGS.has(f));
  const clipSec = report.metrics?.durationSec;
  const flags = [...report.flags];
  // Los primeros segundos deciden si la gente se queda: la escena 1 no puede ser una imagen casi quieta.
  if (input.index === 0 && soft.includes('low_motion')) return { reasons: ['arranque_sin_movimiento', ...blocking, ...soft], ok: false, score: 0, clipSec, flags };
  if (blocking.length) return { reasons: [...blocking, ...soft], ok: false, score: 0, clipSec, flags };
  return { reasons: soft, ok: true, score: soft.length ? 80 : 100, clipSec, flags };
}

function visionPrompt(): string {
  return 'Eres el control de calidad previo de un vídeo corto vertical. Recibes un fotograma por escena (etiquetado "escena N") y la frase que se narra encima. '
    + 'Juzga SOLO lo que ves: ¿la imagen ilustra de forma razonable la frase? '
    + 'Responde SOLO JSON: {"framesSeen":<cuántas imágenes recibiste>,"frames":[{"scene":<número>,"score":0-100,"issues":[{"kind":"off_topic|black|artifact|unreadable_text|static","severity":"low|medium|high","fix":"change_route|new_prompt|bump_variant|none","detail":"frase corta"}]}]}. '
    + 'score alto = la imagen encaja con la frase; off_topic: no tiene relación con lo que se dice (otro tema, otro lugar, un objeto al azar); black: casi negro; artifact: deformaciones graves. '
    + 'Marca SIEMPRE como artifact high: la misma persona repetida varias veces en la imagen, una imagen partida en paneles o collage (NO lo es un plano centrado con franjas borrosas: es un encuadre normal), una pantalla verde o azul de croma sin rellenar, una marca comercial o logotipo muy visible que la frase no nombra, o marcas de agua de bancos de imágenes. '
    + 'La gente lo ve un segundo en el móvil: si no se reconoce de un vistazo qué es (demasiado oscuro, demasiado recortado, borroso), es off_topic medium con score menor de 40, aunque el tema sea correcto. '
    + 'Si la frase describe un estado (lleno, vacío, de noche, mucha gente) y la imagen muestra lo contrario, es off_topic medium con score menor de 40. '
    + 'Añade a cada frame "freeSide":"left|right|none": a qué lado del tercio inferior cabe un personaje pequeño sin tapar caras, manos, texto ni el objeto principal; none si en ninguno. '
    + 'Sin problemas, issues vacío. No inventes nada que no se vea.';
}

/** Interpreta el resultado de visión de una escena: fuera de tema o negro grave = falla. */
function judgeVision(f: VisionFrame): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  let fail = false;
  for (const it of f.issues) {
    if (it.kind === 'off_topic' && it.severity !== 'low') { fail = true; reasons.push(`off_topic${it.detail ? `: ${it.detail}` : ''}`.slice(0, 120)); }
    else if (it.kind === 'black' && it.severity === 'high') { fail = true; reasons.push('black'); }
    else if (it.kind === 'artifact' && it.severity === 'high') { fail = true; reasons.push(`artifact${it.detail ? `: ${it.detail}` : ''}`.slice(0, 120)); }
  }
  if (!fail && f.score < MIN_VISION_SCORE) { fail = true; reasons.push(`low_vision_score:${f.score}`); }
  return { ok: !fail, reasons };
}

export async function runPreflight(scenes: PreflightSceneInput[], deps: PreflightDeps): Promise<PreflightResult> {
  const env = deps.env ?? process.env;
  const maxCalls = deps.maxVisionCalls ?? PREFLIGHT_MAX_VISION_CALLS;
  // Vertical y horizontal ven recortes distintos del mismo clip: no comparten nota.
  const cacheText = (text: string) => (deps.vertical ? `9:16|${text}` : text);
  const visionWanted = env.VF_INSPECTOR_VISION !== 'off' && deps.llm.available() && deps.llm.vision();
  const notes: string[] = [];
  const results = new Map<number, PreflightSceneResult>();
  let calls = 0;
  let usedAi = false;
  const say = (state: Parameters<NonNullable<PreflightDeps['say']>>[0], text: string) => { if (deps.abort?.aborted) return; try { deps.say?.(state, text); } catch { /* el aviso nunca rompe la preflight */ } };

  /** Paso técnico + caché de una escena. Devuelve lo que falta por hacer con visión (si algo). */
  const stage = async (input: PreflightSceneInput): Promise<Pending | null> => {
    if (deps.abort?.aborted) return null;
    const keyUrl = input.cacheUrl ?? input.url;
    const key = keyUrl ? qcKey(keyUrl, cacheText(input.text)) : undefined;
    const hit = key ? deps.cache?.get(key) : undefined;
    // Un acierto de caché sirve si ya trae visión, o si hoy no hay visión que pedir, o si la escena ya falló.
    if (hit && (hit.vision || !visionWanted || !hit.ok)) {
      results.set(input.index, { scene: input.index, ok: hit.ok, reasons: hit.reasons, score: hit.score, ...(hit.vision ? { visionChecked: true } : {}), ...(hit.freeSide ? { freeSide: hit.freeSide } : {}) });
      return null;
    }
    const t = await technical(input, deps);
    if (deps.abort?.aborted) return null;
    const res: PreflightSceneResult = { scene: input.index, ok: t.ok, reasons: t.reasons, score: t.score, ...(t.flags ? { flags: t.flags } : {}) };
    results.set(input.index, res);
    const needsVision = t.ok && !!input.file && input.kind !== 'text' && visionWanted;
    // Solo se cachea lo definitivo: un fallo técnico (negro, estático, ilegible, error de ffmpeg) puede ser pasajero.
    if (!needsVision) { if (key && !t.remote && t.ok && !t.reasons.includes('qc_unavailable')) deps.cache?.set(key, { ok: true, reasons: res.reasons, score: res.score, vision: false }); if (t.remote) notes.push(`escena ${input.index + 1}: medio solo remoto, sin revisar`); return null; }
    return { input, tech: { reasons: t.reasons, ok: t.ok, clipSec: t.clipSec, flags: t.flags }, res };
  };

  /** Una llamada de visión para ≤ 2 escenas. Devuelve false si se agotó el cupo. */
  const visionBatch = async (batch: Pending[]): Promise<boolean> => {
    if (calls >= maxCalls || !batch.length || deps.abort?.aborted) return false;
    const images: LabeledImageInput[] = [];
    const usable: Pending[] = [];
    for (const p of batch) {
      const dur = Math.max(0.1, Math.min(p.input.durationSec || 0, p.tech.clipSec ?? Infinity));
      const t = p.input.isImage || p.input.kind === 'image' ? 0 : Math.round((dur / 2) * 1000) / 1000;
      try {
        const jpg = await withTimeout(deps.probe.frameJpeg(p.input.file as string, t, 384, deps.vertical), deps.frameTimeoutMs ?? 15_000);
        images.push({ label: `escena ${p.input.index}`, base64: jpg.toString('base64'), mimeType: 'image/jpeg' });
        usable.push(p);
      } catch { notes.push(`escena ${p.input.index + 1}: no se pudo extraer el fotograma`); }
    }
    if (!usable.length) return true;
    calls++;
    const nums = usable.map((p) => p.input.index);
    const list = usable.map((p) => `- escena ${p.input.index}: «${p.input.text.slice(0, 380)}»`).join('\n');
    let out: Awaited<ReturnType<AgentLlm['json']>> | null = null;
    try {
      out = await deps.llm.json<VisionFrame[]>({ system: visionPrompt(), user: `Hay ${usable.length} fotograma(s), uno por escena.\nFrases:\n${list}`, images, validate: buildVisionValidator(new Set(nums)), timeoutMs: 30000, trace: deps.trace });
    } catch { out = null; }
    if (!out) { notes.push(`visión: lote de escenas ${nums.map((n) => n + 1).join(', ')} sin respuesta válida`); return true; }
    usedAi = true;
    for (const f of out.data as VisionFrame[]) {
      const p = usable.find((u) => u.input.index === f.scene);
      if (!p) continue;
      const j = judgeVision(f);
      const res: PreflightSceneResult = { scene: f.scene, ok: j.ok, reasons: [...p.tech.reasons, ...j.reasons], score: f.score, visionChecked: true, ...(p.tech.flags ? { flags: p.tech.flags } : {}), ...(f.freeSide ? { freeSide: f.freeSide } : {}) };
      results.set(f.scene, res);
      // Definitivo = aprobado, o fuera de tema juzgado por visión (no se cachean negro/artefacto por si es un fallo pasajero).
      if (!res.reasons.includes('qc_unavailable') && (res.ok || res.reasons.some((x) => x.startsWith('off_topic') || x.startsWith('low_vision_score'))) && (p.input.cacheUrl ?? p.input.url)) deps.cache?.set(qcKey((p.input.cacheUrl ?? p.input.url) as string, cacheText(p.input.text)), { ok: res.ok, reasons: res.reasons, score: res.score, vision: true, ...(res.freeSide ? { freeSide: res.freeSide } : {}) });
    }
    return true;
  };

  const startedAt = Date.now();
  // Espera corta: lo que aquí se gaste se le quita a buscar recambio para las escenas malas.
  let retryWaitMs = Math.min(deps.llm?.visionRetryWaitMs ?? 0, 12_000);
  const unseen = (p: Pending) => !results.get(p.input.index)?.visionChecked;
  const runVision = async (pending: Pending[]) => {
    // Primero lo más dudoso: relevancia más baja o desconocida (medios sin texto).
    const sorted = [...pending].sort((a, b) => (a.input.relevance ?? -1) - (b.input.relevance ?? -1));
    const size = deps.llm?.visionBatch ?? VISION_BATCH;
    for (let k = 0; k < sorted.length; k += size) {
      if (!(await visionBatch(sorted.slice(k, k + size)))) { notes.push(`visión: tope de ${maxCalls} llamadas; ${sorted.length - k} escena(s) sin revisar con visión`); break; }
    }
    // Un solo reintento si la IA no respondió (cupo por minuto) y queda tiempo de sobra dentro del plazo global.
    const missed = sorted.filter(unseen);
    if (missed.length && retryWaitMs > 0 && calls < maxCalls && !deps.abort?.aborted && Date.now() - startedAt < 20_000) {
      const wait = retryWaitMs;
      retryWaitMs = 0;
      await new Promise((r) => setTimeout(r, wait));
      await visionBatch(missed.slice(0, size));
    }
    // Lo que nadie miró no se da por perfecto.
    for (const p of pending.filter(unseen)) {
      const r = results.get(p.input.index);
      if (r?.ok) results.set(p.input.index, { ...r, score: Math.min(r.score, UNREVIEWED_SCORE), reasons: [...r.reasons, 'sin_revisar'], unreviewed: true });
    }
  };

  say('working', `Preflight: revisando ${scenes.length} escenas antes de exportar`);
  // Fase técnica: de 4 en 4 (FFmpeg ya usa varios hilos).
  const pending: Pending[] = [];
  for (let i = 0; i < scenes.length && !deps.abort?.aborted; i += 4) {
    const chunk = await Promise.all(scenes.slice(i, i + 4).map((s) => stage(s)));
    for (const p of chunk) if (p) pending.push(p);
  }
  await runVision(pending);

  // Re-resolve selectivo: UN intento por escena que falla, en orden de escena; lo nuevo se revisa una sola vez y no se reintenta.
  const retried: number[] = [];
  if (deps.reResolve) {
    for (const s of scenes) {
      const r = results.get(s.index);
      if (deps.abort?.aborted) break;
      if (!r || r.ok || s.retryable === false || s.kind === 'text') continue;
      say('working', `Escena ${s.index + 1}: ${plainReason(r.reasons[0])}; busco otra`);
      let alt: PreflightSceneInput | null = null;
      try { alt = await deps.reResolve(s.index, r.reasons); } catch { alt = null; }
      if (deps.abort?.aborted) break;
      if (!alt || alt.kind === 'text') { r.reasons = [...r.reasons, 'no_alternative']; continue; }
      retried.push(s.index);
      const p = await stage(alt);
      if (p) await runVision([p]);
    }
  }
  if (!deps.abort?.aborted) deps.cache?.flush();
  const out = scenes.map((s) => results.get(s.index) ?? { scene: s.index, ok: true, reasons: [], score: 100 });
  const bad = out.filter((r) => !r.ok).length;
  const blind = out.filter((r) => r.unreviewed).length;
  say(usedAi ? 'done' : 'rules', `Preflight (${usedAi ? 'IA' : 'reglas'}): ${out.length - bad - blind}/${out.length} escenas bien${blind ? `, ${blind} sin revisar` : ''}${retried.length ? `, ${retried.length} re-resuelta(s)` : ''}`);
  return { scenes: out.map((r) => ({ ...r, score: clamp(r.score) })), retried, usedAi, visionCalls: calls, notes };
}
