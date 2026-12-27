// Elegir el clip de stock MIRÁNDOLO: una llamada de visión (Gemini, gratis) con las miniaturas de los mejores candidatos.
// Solo decide; no descarga clips. Si algo falta (sin Gemini, sin cupo, ninguna miniatura) devuelve null y el llamador sigue como siempre.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafeBinaryPath } from '../../core/security.js';
import type { AgentLlm } from '../agents/types.js';

const execFileAsync = promisify(execFile);

export interface PickCandidate { id: string; previewUrl: string; title: string }
export interface VisualPick { id: string | null; score: number; reason: string; checked: string[] }

export const MAX_PICK_CANDIDATES = 4;
export const MIN_PICK_SCORE = 60;
const MAX_THUMB_BYTES = 3 * 1024 * 1024;
const THUMB_TIMEOUT_MS = 5_000;
/** Límites de descarga de una miniatura (para `fetchProxiedAsset`). */
export const THUMB_LIMITS = { maxBytes: MAX_THUMB_BYTES, timeoutMs: THUMB_TIMEOUT_MS, imageOnly: true } as const;
const VISION_TIMEOUT_MS = 12_000;

const SYSTEM = [
  'Eres el editor visual de un vídeo corto. Recibes una frase de la narración y varias miniaturas numeradas (panel 1, panel 2…).',
  'Pregunta: ¿qué panel cuenta esta frase a alguien que la oye? Debe MOSTRAR lo que dice la frase (la acción, el objeto y el lugar), no solo compartir una palabra.',
  'Rechaza animales, objetos o lugares que solo comparten una palabra con la frase (p. ej. un acuario o un perro bebiendo de un cuenco para "bebe un vaso de agua"). Rechaza también imágenes con texto grande, marcas de agua, logotipos o pantallas de interfaz.',
  'Si recibes la historia completa, el panel debe poder pertenecer a ESE vídeo: mismo tipo de lugar, época, hora del día y tono. Rechaza lo que parezca de otro vídeo (luces de neón o un metro moderno en un pueblo antiguo, una escena alegre en un relato de terror, un cuadro o dibujo en una historia realista).',
  'Si la frase dice una hora concreta, rechaza cualquier panel con un reloj que marque otra.',
  'Si la frase es abstracta (una sensación, un plazo, un resultado), acepta la imagen que mejor evoque esa idea con personas o situaciones reales (p. ej. alguien activo y contento para "notarás la energía"); no exijas que se vea literalmente.',
  'Responde SOLO con JSON: {"best":1-N o 0,"score":0-100,"reason":"motivo breve en español"}. best 0 si ningún panel sirve. score = lo bien que el panel elegido cuenta la frase.',
].join('\n');

function validate(count: number) {
  return (raw: unknown): { best: number; score: number; reason: string } | null => {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    const best = Number(o.best);
    const score = Number(o.score);
    if (!Number.isInteger(best) || best < 0 || best > count || !Number.isFinite(score)) return null;
    return { best, score: Math.max(0, Math.min(100, Math.round(score))), reason: typeof o.reason === 'string' ? o.reason.slice(0, 200) : '' };
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** null = no se pudo mirar (sin Gemini, sin cupo, ninguna miniatura): el llamador sigue con su orden. id null = ninguna sirve. */
export async function pickByLooking(
  deps: { llm: AgentLlm; fetchImage: (url: string) => Promise<Buffer>; toJpeg: (b: Buffer) => Promise<Buffer>; timeoutMs?: number; thumbTimeoutMs?: number },
  narration: string,
  candidates: PickCandidate[],
  /** Guion completo: sin él solo se juzga la frase suelta y se cuelan imágenes de otro ambiente. */
  story?: string,
): Promise<VisualPick | null> {
  try {
    if (deps.llm.canUse && !deps.llm.canUse('gemini', true)) return null;
    const thumbMs = deps.thumbTimeoutMs ?? THUMB_TIMEOUT_MS;
    const slice = candidates.slice(0, MAX_PICK_CANDIDATES);
    const loaded = await Promise.all(slice.map(async (c) => {
      try {
        if (!c.previewUrl) return null;
        const raw = await withTimeout(deps.fetchImage(c.previewUrl), thumbMs);
        if (!raw || raw.length === 0 || raw.length > MAX_THUMB_BYTES) return null;
        const jpg = await withTimeout(deps.toJpeg(raw), thumbMs);
        return jpg && jpg.length > 0 ? { id: c.id, jpg } : null;
      } catch { return null; }
    }));
    const valid = loaded.filter((x): x is { id: string; jpg: Buffer } => x !== null);
    if (!valid.length) return null;
    const res = await deps.llm.json({
      system: SYSTEM,
      user: `${story && story.trim() !== narration.trim() ? `Historia completa (contexto): «${story.slice(0, 1200)}»\n` : ''}Frase de la narración: «${narration.slice(0, 420)}»\nHay ${valid.length} paneles. ¿Cuál la cuenta mejor?`,
      validate: validate(valid.length),
      images: valid.map((v, i) => ({ label: `panel ${i + 1}`, base64: v.jpg.toString('base64'), mimeType: 'image/jpeg' })),
      providers: ['gemini'],
      timeoutMs: deps.timeoutMs ?? VISION_TIMEOUT_MS,
    });
    if (!res) return null;
    const { best, score, reason } = res.data;
    const checked = valid.map((v) => v.id);
    if (best === 0 || score < MIN_PICK_SCORE) return { id: null, score, reason, checked };
    return { id: valid[best - 1].id, score, reason, checked };
  } catch { return null; }
}

const isPhoto = (b: Buffer): boolean =>
  (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 4).toString('latin1') === '\x89PNG' || (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP');

/** Convierte cualquier miniatura (JPEG, PNG, WebP) a un JPEG pequeño con FFmpeg; lanza si no es una imagen válida (p. ej. SVG). */
export function createToJpeg(ffmpegBin?: string): (b: Buffer) => Promise<Buffer> {
  return async (b) => {
    if (!isPhoto(b)) throw new Error('la miniatura no es JPEG, PNG ni WebP');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-thumb-'));
    try {
      const inp = path.join(dir, 'in.bin');
      const out = path.join(dir, 'out.jpg');
      fs.writeFileSync(inp, b);
      await execFileAsync(assertSafeBinaryPath(ffmpegBin || 'ffmpeg'), ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file', '-i', inp, '-frames:v', '1', '-vf', 'scale=384:682:force_original_aspect_ratio=decrease', '-q:v', '4', out], { shell: false, timeout: 15_000 });
      return fs.readFileSync(out);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}
