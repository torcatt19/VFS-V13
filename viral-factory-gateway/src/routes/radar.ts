import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RouteDeps } from './types.js';

/**
 * Radar y ADN Viral (v9): estado compartido entre la extensión (feed en vivo), el Gateway y el Web Studio.
 * Solo guarda la fórmula estructural (gancho, estructura, ritmo de cortes, storyboard, transcripción opcional y
 * metadatos públicos del clip). Nunca descarga ni guarda vídeos de terceros.
 *
 * Persistencia: data/radar-v9-state.json (una sección por licencia). En NODE_ENV=test vive solo en memoria.
 */

export interface RadarV9Dna {
  hookType?: string;
  structure?: string;
  cutPaceSec?: number;
  whyItWorks?: string;
  storyboard?: Array<{ scene?: number; timeRange?: string; shot?: string; action?: string; purpose?: string }>;
  transcript?: string;
  extractedAt?: number;
}

export interface RadarV9Clip {
  id: string;
  platform: string;
  author: string;
  url: string;
  caption: string;
  durationSec: number;
  currentTimeSec: number;
  views?: number;
  /** Radar 10: datos reales del vídeo (si la red los dio) y cuánto rindió frente a lo normal de su cuenta. */
  likes?: number;
  comments?: number;
  takenAt?: number;
  hashtags?: string[];
  audio?: string;
  outlierScore?: number;
  outlierRatio?: number;
  outlierBasis?: string;
  dataSource?: string;
  useAsReference: boolean;
  refUpdatedAt: number;
  createdAt: number;
  dna: RadarV9Dna | null;
}

export interface RadarV9FormulaSummary {
  id: string;
  author: string;
  platform: string;
  url: string;
  hookType: string;
  structure: string;
  cutPaceSec: number;
  whyItWorks: string;
  storyboard: RadarV9Dna['storyboard'];
  transcript: string;
  views?: number;
  outlierRatio?: number;
  hashtags?: string[];
  audio?: string;
}

export interface RadarV9State {
  version: 9;
  scan: Record<string, unknown> | null;
  library: RadarV9Clip[];
  formulaReferences: { references: RadarV9Clip[]; formulaSummary: RadarV9FormulaSummary[]; updatedAt: number };
  lastDeepClip: RadarV9Clip | null;
  updatedAt: number;
  lastSource: string;
}

interface RadarV9File {
  version: 9;
  byLicense: Record<string, RadarV9State>;
}

const MAX_LIBRARY = 80;

const str = (v: unknown, max: number): string => String(v ?? '').slice(0, max);
const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function emptyRadarV9State(): RadarV9State {
  return {
    version: 9,
    scan: null,
    library: [],
    formulaReferences: { references: [], formulaSummary: [], updatedAt: 0 },
    lastDeepClip: null,
    updatedAt: 0,
    lastSource: '',
  };
}

function sanitizeDna(raw: unknown): RadarV9Dna | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const board = Array.isArray(d.storyboard) ? d.storyboard.slice(0, 12) : [];
  return {
    hookType: str(d.hookType, 160),
    structure: str(d.structure, 400),
    cutPaceSec: Math.max(0.3, Math.min(30, num(d.cutPaceSec, 2.5))),
    whyItWorks: str(d.whyItWorks, 800),
    storyboard: board.map((b, i) => {
      const s = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
      return {
        scene: num(s.scene, i + 1),
        timeRange: str(s.timeRange, 40),
        shot: str(s.shot, 240),
        action: str(s.action, 400),
        purpose: str(s.purpose, 240),
      };
    }),
    transcript: str(d.transcript, 6000),
    extractedAt: num(d.extractedAt, Date.now()),
  };
}

export function sanitizeRadarV9Clip(raw: unknown): RadarV9Clip | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const id = str(c.id, 200).trim();
  if (!id) return null;
  const url = str(c.url, 1000);
  const createdAt = num(c.createdAt, Date.now());
  return {
    id,
    platform: str(c.platform || 'Web', 12),
    author: str(c.author, 80),
    url: /^https?:\/\//i.test(url) ? url : '',
    caption: str(c.caption, 400),
    durationSec: Math.max(0, num(c.durationSec)),
    currentTimeSec: Math.max(0, num(c.currentTimeSec)),
    views: c.views !== undefined ? Math.max(0, num(c.views)) : undefined,
    ...(c.likes !== undefined ? { likes: Math.max(0, num(c.likes)) } : {}),
    ...(c.comments !== undefined ? { comments: Math.max(0, num(c.comments)) } : {}),
    ...(num(c.takenAt) > 0 ? { takenAt: num(c.takenAt) } : {}),
    ...(Array.isArray(c.hashtags) ? { hashtags: c.hashtags.map((h) => str(h, 40).toLowerCase()).filter((h) => /^#[\p{L}\p{N}_]{2,40}$/u.test(h)).slice(0, 15) } : {}),
    ...(c.audio ? { audio: str(c.audio, 80) } : {}),
    ...(c.outlierScore !== undefined ? { outlierScore: Math.max(0, Math.min(99, num(c.outlierScore))) } : {}),
    ...(num(c.outlierRatio) > 0 ? { outlierRatio: Math.min(9999, num(c.outlierRatio)) } : {}),
    ...(c.outlierBasis ? { outlierBasis: str(c.outlierBasis, 40) } : {}),
    ...(c.dataSource === 'red' || c.dataSource === 'pantalla' ? { dataSource: c.dataSource } : {}),
    useAsReference: Boolean(c.useAsReference),
    refUpdatedAt: num(c.refUpdatedAt, createdAt),
    createdAt,
    dna: sanitizeDna(c.dna),
  };
}

function sanitizeScan(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  // El resumen del feed es pequeño; se limita el tamaño serializado para no inflar el archivo.
  const json = JSON.stringify(raw);
  if (json.length > 64 * 1024) return null;
  return JSON.parse(json) as Record<string, unknown>;
}

/** Referencias activas = clips con ✓ y con ADN aprendido. */
export function computeFormulaReferences(library: RadarV9Clip[]): RadarV9State['formulaReferences'] {
  const references = library.filter((c) => c.useAsReference && c.dna);
  return {
    references,
    formulaSummary: references.map((r) => ({
      id: r.id,
      author: r.author,
      platform: r.platform,
      url: r.url,
      hookType: r.dna?.hookType || '',
      structure: r.dna?.structure || '',
      cutPaceSec: r.dna?.cutPaceSec || 2.5,
      whyItWorks: r.dna?.whyItWorks || '',
      storyboard: r.dna?.storyboard || [],
      transcript: r.dna?.transcript || '',
      ...(r.views ? { views: r.views } : {}),
      ...(r.outlierRatio ? { outlierRatio: r.outlierRatio } : {}),
      ...(r.hashtags?.length ? { hashtags: r.hashtags } : {}),
      ...(r.audio ? { audio: r.audio } : {}),
    })),
    updatedAt: Date.now(),
  };
}

/** Texto listo para añadir a la instrucción de IA de "2. Cerebro" y "3. Fábrica 0". */
export function buildFormulaPromptBlock(summary: RadarV9FormulaSummary[]): string {
  if (!summary.length) return '';
  const lines = summary.slice(0, 5).map((f, i) => {
    const board = (f.storyboard || [])
      .map((s) => `${s.timeRange || ''}: ${s.action || s.shot || ''}`.trim())
      .filter(Boolean)
      .join(' / ');
    const transcript = f.transcript ? ` · Frases clave (solo tono, no copiar): "${f.transcript.slice(0, 220)}"` : '';
    const proof = f.outlierRatio && f.outlierRatio >= 1.5 ? ` · rindió ×${f.outlierRatio} lo normal de su cuenta` : f.views ? ` · ${f.views} vistas` : '';
    return `${i + 1}) ${f.author || 'referencia'} (${f.platform})${proof}: gancho "${f.hookType}"; estructura ${f.structure}; corte cada ~${f.cutPaceSec}s; por qué funciona: ${f.whyItWorks}${board ? `; storyboard: ${board}` : ''}${transcript}`;
  });
  return [
    'FÓRMULAS VIRALES DE REFERENCIA (Radar v9, aprendidas del feed):',
    ...lines,
    ...(() => {
      const tags = [...new Set(summary.flatMap((f) => f.hashtags || []))].slice(0, 8);
      return tags.length ? [`Temas que se repiten en esas referencias (para orientar el tema, no para copiar): ${tags.join(' ')}`] : [];
    })(),
    'Usa solo la estructura, el ritmo y el tipo de gancho. Crea guion, escenas y texto 100% originales: no copies frases, marcas ni personajes de las referencias.',
  ].join('\n');
}

function mergeLibrary(current: RadarV9Clip[], incoming: RadarV9Clip[], removedIds: string[]): RadarV9Clip[] {
  const byId = new Map<string, RadarV9Clip>();
  for (const c of current) byId.set(c.id, c);
  for (const c of incoming) {
    const prev = byId.get(c.id);
    if (!prev) {
      byId.set(c.id, c);
      continue;
    }
    // El ✓ más reciente gana (puede venir de la extensión o del Studio). El ADN y la transcripción no se pierden.
    const refWinner = c.refUpdatedAt >= prev.refUpdatedAt ? c : prev;
    byId.set(c.id, {
      ...prev,
      ...c,
      useAsReference: refWinner.useAsReference,
      refUpdatedAt: refWinner.refUpdatedAt,
      dna: c.dna
        ? { ...c.dna, transcript: c.dna.transcript || prev.dna?.transcript || '' }
        : prev.dna,
    });
  }
  for (const id of removedIds) byId.delete(id);
  return Array.from(byId.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_LIBRARY);
}

export class RadarV9Store {
  private data: RadarV9File = { version: 9, byLicense: {} };

  constructor(private readonly filePath: string | null) {
    this.load();
  }

  private load(): void {
    if (!this.filePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<RadarV9File>;
      if (raw && typeof raw === 'object' && raw.byLicense && typeof raw.byLicense === 'object') {
        this.data = { version: 9, byLicense: raw.byLicense as Record<string, RadarV9State> };
      }
    } catch {
      // Sin archivo todavía (o ilegible): se empieza vacío y se creará al primer guardado.
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get(licenseId: string): RadarV9State {
    return this.data.byLicense[licenseId] || emptyRadarV9State();
  }

  sync(
    licenseId: string,
    patch: { scan?: unknown; library?: unknown[]; removedIds?: unknown[]; deepClip?: unknown; source?: unknown }
  ): RadarV9State {
    const cur = this.get(licenseId);
    const incoming = (Array.isArray(patch.library) ? patch.library : [])
      .slice(0, MAX_LIBRARY)
      .map(sanitizeRadarV9Clip)
      .filter((c): c is RadarV9Clip => Boolean(c));
    const deepClip = sanitizeRadarV9Clip(patch.deepClip);
    if (deepClip) incoming.push(deepClip);
    const removedIds = (Array.isArray(patch.removedIds) ? patch.removedIds : []).map((x) => str(x, 200));
    const library = mergeLibrary(cur.library, incoming, removedIds);
    const scan = patch.scan !== undefined ? sanitizeScan(patch.scan) ?? cur.scan : cur.scan;
    const next: RadarV9State = {
      version: 9,
      scan,
      library,
      formulaReferences: computeFormulaReferences(library),
      lastDeepClip: deepClip || cur.lastDeepClip,
      updatedAt: Date.now(),
      lastSource: str(patch.source || 'desconocido', 40),
    };
    this.data.byLicense[licenseId] = next;
    this.persist();
    return next;
  }

  setReference(licenseId: string, clipId: string, useAsReference: boolean): RadarV9State | null {
    const cur = this.get(licenseId);
    if (!cur.library.some((c) => c.id === clipId)) return null;
    const library = cur.library.map((c) =>
      c.id === clipId ? { ...c, useAsReference, refUpdatedAt: Date.now() } : c
    );
    const next: RadarV9State = {
      ...cur,
      library,
      formulaReferences: computeFormulaReferences(library),
      updatedAt: Date.now(),
      lastSource: 'studio',
    };
    this.data.byLicense[licenseId] = next;
    this.persist();
    return next;
  }

  clear(licenseId: string): RadarV9State {
    const next = { ...emptyRadarV9State(), updatedAt: Date.now(), lastSource: 'clear' };
    this.data.byLicense[licenseId] = next;
    this.persist();
    return next;
  }
}

let activeRadarStore: RadarV9Store | null = null;

/** Bloque de fórmulas activas (✓ con ADN) de una licencia, para inyectarlo en prompts de otros motores. */
export function getRadarV9PromptBlock(licenseId: string): string {
  if (!activeRadarStore) return '';
  return buildFormulaPromptBlock(activeRadarStore.get(licenseId).formulaReferences.formulaSummary);
}

/** Hashtags de las referencias activas: orientan el texto para publicar. */
export function getRadarV9Hashtags(licenseId: string): string[] {
  if (!activeRadarStore) return [];
  return [...new Set(activeRadarStore.get(licenseId).formulaReferences.formulaSummary.flatMap((f) => f.hashtags || []))].slice(0, 8);
}

export function registerRadarRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const filePath =
    ctx.config.nodeEnv === 'test'
      ? null
      : process.env.VF_RADAR_V9_STATE_FILE || path.resolve(process.cwd(), 'data', 'radar-v9-state.json');
  const store = new RadarV9Store(filePath);
  activeRadarStore = store;

  const withPrompt = (st: RadarV9State) => ({
    ok: true,
    state: st,
    promptBlock: buildFormulaPromptBlock(st.formulaReferences.formulaSummary),
  });

  app.get('/v1/radar/v9/state', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    return withPrompt(store.get(rec.licenseId));
  });

  app.post('/v1/radar/v9/sync', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as {
      scan?: unknown;
      library?: unknown[];
      removedIds?: unknown[];
      deepClip?: unknown;
      source?: unknown;
    };
    try {
      return withPrompt(store.sync(rec.licenseId, body));
    } catch (err) {
      return reply.code(500).send({ ok: false, error: `No se pudo guardar el Radar v9: ${(err as Error).message}` });
    }
  });

  app.patch('/v1/radar/v9/library/:id', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as { useAsReference?: unknown };
    const next = store.setReference(rec.licenseId, String(id), Boolean(body.useAsReference));
    if (!next) return reply.code(404).send({ ok: false, error: 'Clip no encontrado en la biblioteca del Radar.' });
    return withPrompt(next);
  });

  app.get('/v1/radar/v9/formula-references', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const st = store.get(rec.licenseId);
    return {
      ok: true,
      ...st.formulaReferences,
      promptBlock: buildFormulaPromptBlock(st.formulaReferences.formulaSummary),
    };
  });

  const clearHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    return withPrompt(store.clear(rec.licenseId));
  };
  app.delete('/v1/radar/v9/state', clearHandler);
  app.post('/v1/radar/v9/clear', clearHandler);
}
