// Inspector de vídeo: mide (FFmpeg) y, si hay IA con visión, mira fotogramas clave. Sin IA devuelve solo la nota técnica.
// Convenciones: `scene` es el índice 0-based de la escena; `scene: -1` = problema del vídeo entero.
import type { LabeledImageInput } from '../ai/router.js';
import type { AgentCallMeta, AgentLlm, AgentTrace } from './types.js';

export type { AgentCallMeta } from './types.js';

export type InspectionKind = 'unreadable_text' | 'off_topic' | 'character_blocks' | 'artifact' | 'black' | 'static' | 'loudness' | 'duration';
export type InspectionSeverity = 'low' | 'medium' | 'high';
export type InspectionFix = 'change_route' | 'new_prompt' | 'bump_variant' | 'move_character' | 'none';

export interface InspectionIssue { scene: number; kind: InspectionKind; severity: InspectionSeverity; fix: InspectionFix; detail: string }
export interface InspectionReport {
  score: number;
  passed: boolean;
  issues: InspectionIssue[];
  evidence: { framesChecked: number; lufs?: number; durationSec?: number; notes?: string[] };
  usedAi: boolean;
  meta?: AgentCallMeta[];
}
export interface MediaProbe {
  /** `vertical`: recorta antes al 9:16 central, que es lo que se verá en el vídeo. */
  frameJpeg(videoPath: string, t: number, width: number, vertical?: boolean): Promise<Buffer>;
  loudness(videoPath: string): Promise<number | undefined>;
  duration(videoPath: string): Promise<number | undefined>;
}

const KINDS: InspectionKind[] = ['unreadable_text', 'off_topic', 'character_blocks', 'artifact', 'black', 'static', 'loudness', 'duration'];
const SEVERITIES: InspectionSeverity[] = ['low', 'medium', 'high'];
const FIXES: InspectionFix[] = ['change_route', 'new_prompt', 'bump_variant', 'move_character', 'none'];
/** Llamadas de visión por vídeo. Con mosaicos de 4 caben 16 escenas: todas las de un vídeo. */
const MAX_CALLS = 4;
/** Lo que resta a la nota cada problema que ve la IA: la media de muchas escenas buenas no puede tapar una mala. */
const VISION_PENALTY: Record<InspectionSeverity, number> = { high: 15, medium: 7, low: 2 };
/** Nota máxima si la visión estaba disponible pero nadie llegó a mirar ninguna imagen. */
const UNSEEN_MAX = 75;
const BATCH = 2;
/** El Studio espera 90 s la respuesta: toda la inspección (medidas, fotogramas y visión) cabe en este plazo. */
const INSPECT_BUDGET_MS = 80_000;

/** El medio de cada escena. Con más de `max` escenas: la primera, la última y el resto repartido por igual. */
export function pickKeyframeTimes(scenes: Array<{ durationSec: number }>, max = MAX_CALLS * BATCH): Array<{ scene: number; t: number }> {
  const n = scenes.length;
  if (n === 0 || max < 1) return [];
  const starts: number[] = [];
  let acc = 0;
  for (const s of scenes) { starts.push(acc); acc += Math.max(0, Number(s.durationSec) || 0); }
  const mid = (i: number) => ({ scene: i, t: Math.round((starts[i] + Math.max(0, Number(scenes[i].durationSec) || 0) / 2) * 1000) / 1000 });
  if (n <= max) return scenes.map((_, i) => mid(i));
  if (max === 1) return [mid(0)];
  const idx = new Set<number>();
  for (let k = 0; k < max; k++) idx.add(Math.round((k * (n - 1)) / (max - 1)));
  return [...idx].sort((a, b) => a - b).map(mid);
}

export function technicalScore(m: { clipFlags: string[][]; sceneKinds?: string[]; lufs?: number; durationSec?: number; expectedSec: number }): { score: number; issues: InspectionIssue[] } {
  let score = 100;
  const issues: InspectionIssue[] = [];
  m.clipFlags.forEach((flags, i) => { const isStickman = String(m.sceneKinds?.[i] || '').toLowerCase() === 'stickman';
    if (flags.includes('mostly_black') || flags.includes('unreadable')) {
      score -= 25;
      issues.push({ scene: i, kind: 'black', severity: 'high', fix: 'change_route', detail: `La escena ${i + 1} sale casi negra o ilegible (${flags.join(', ')}).` });
    } else if (flags.includes('green_screen')) {
      score -= 25;
      issues.push({ scene: i, kind: 'artifact', severity: 'high', fix: 'change_route', detail: `La escena ${i + 1} tiene una pantalla verde sin rellenar.` });
    } else if (flags.includes('dark_flash')) {
      score -= 15;
      issues.push({ scene: i, kind: 'black', severity: 'medium', fix: 'bump_variant', detail: `La escena ${i + 1} se queda casi negra a ratos.` });
    } else if (i === 0 && (flags.includes('static') || (flags.includes('low_motion') && !isStickman))) {
      score -= 25;
      issues.push({ scene: i, kind: 'static', severity: 'high', fix: 'change_route', detail: `El arranque casi no se mueve: son los segundos que deciden si la gente se queda.` });
    } else if (flags.includes('static') || (flags.includes('low_motion') && !isStickman)) {
      score -= 10;
      issues.push({ scene: i, kind: 'static', severity: 'medium', fix: 'bump_variant', detail: `La escena ${i + 1} casi no se mueve.` });
    }
  });
  if (m.lufs !== undefined && (m.lufs < -19 || m.lufs > -13)) {
    score -= 10;
    issues.push({ scene: -1, kind: 'loudness', severity: 'low', fix: 'none', detail: `Sonoridad de ${m.lufs.toFixed(1)} LUFS, fuera del rango -19 a -13.` });
  }
  if (m.durationSec !== undefined && m.expectedSec > 0 && Math.abs(m.durationSec - m.expectedSec) / m.expectedSec > 0.15) {
    score -= 10;
    issues.push({ scene: -1, kind: 'duration', severity: 'low', fix: 'none', detail: `Dura ${m.durationSec.toFixed(1)} s y se esperaban ${m.expectedSec.toFixed(1)} s.` });
  }
  return { score: Math.max(0, score), issues };
}

export interface InspectInput {
  videoPath: string;
  scenes: Array<{ text: string; durationSec: number; prompt?: string }>;
  character: boolean;
  env?: NodeJS.ProcessEnv;
  /** Plazo total de la inspección en ms (por defecto 80 s). */
  budgetMs?: number;
  /** Banderas de assessClip por escena (vacío = sin datos). */
  clipFlags?: string[][];
  /** Avisos que se copian a evidence.notes (p. ej. escenas cuyo clip no se pudo medir). */
  notes?: string[];
  trace?: AgentTrace;
  /** Escenas que la preflight (sobre el medio SIN personaje ni subtítulos) ya aprobó: sus fotogramas finales SÍ se envían a visión (composición: personaje y texto), pero off_topic/black/static ya están comprobados y no se repiten. */
  priorVision?: Array<{ scene: number; score: number }>;
  /** Solo se usa con VF_INSPECTOR_TRANSCRIBE=on: devuelve el texto que dice la voz del vídeo final. */
  transcribe?: (videoPath: string) => Promise<string | undefined>;
}

export interface VisionFrame { scene: number; score: number; issues: InspectionIssue[]; /** Dónde cabe el personaje sin tapar nada importante (lo pide la preflight). */ freeSide?: 'left' | 'right' | 'none' }

/** Valida una respuesta de visión: exige el eco `framesSeen` y solo acepta las escenas de `allowed`. Lo reutiliza la preflight. */
export function buildVisionValidator(allowed: Set<number>): (raw: unknown) => VisionFrame[] | null {
  return (raw) => {
    // El router recorta imágenes o reintenta sin ellas: sin eco correcto de framesSeen el lote se descarta.
    if (Number((raw as { framesSeen?: unknown })?.framesSeen) !== allowed.size) return null;
    const frames = (raw as { frames?: unknown })?.frames;
    if (!Array.isArray(frames)) return null;
    const out: VisionFrame[] = [];
    for (const f of frames) {
      if (!f || typeof f !== 'object') continue;
      const o = f as { scene?: unknown; score?: unknown; issues?: unknown; freeSide?: unknown };
      const freeSide = (['left', 'right', 'none'] as const).find((x) => x === o.freeSide);
      const scene = Number(o.scene);
      const score = Number(o.score);
      if (!Number.isInteger(scene) || !allowed.has(scene) || !Number.isFinite(score)) continue;
      const issues: InspectionIssue[] = [];
      for (const it of Array.isArray(o.issues) ? o.issues : []) {
        const x = (it ?? {}) as Record<string, unknown>;
        if (!KINDS.includes(x.kind as InspectionKind) || !SEVERITIES.includes(x.severity as InspectionSeverity)) continue;
        const fix = FIXES.includes(x.fix as InspectionFix) ? (x.fix as InspectionFix) : 'none';
        issues.push({ scene, kind: x.kind as InspectionKind, severity: x.severity as InspectionSeverity, fix, detail: String(x.detail ?? '').slice(0, 200) });
      }
      out.push({ scene, score: Math.min(100, Math.max(0, Math.round(score))), issues, ...(freeSide ? { freeSide } : {}) });
    }
    return out.length ? out : null;
  };
}

const norm = (s: string): string[] => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/).filter(Boolean);

export async function inspectVideo(llm: AgentLlm, input: InspectInput, probe: MediaProbe): Promise<InspectionReport> {
  const env = input.env ?? process.env;
  const deadline = Date.now() + (input.budgetMs ?? INSPECT_BUDGET_MS);
  const minScore = Number(env.VF_INSPECTOR_MIN_SCORE);
  const threshold = Number.isFinite(minScore) && env.VF_INSPECTOR_MIN_SCORE !== undefined && env.VF_INSPECTOR_MIN_SCORE !== '' ? minScore : 70;
  const expectedSec = input.scenes.reduce((a, s) => a + Math.max(0, Number(s.durationSec) || 0), 0);

  const [lufs, durationSec] = await Promise.all([
    probe.loudness(input.videoPath).catch(() => undefined),
    probe.duration(input.videoPath).catch(() => undefined),
  ]);
  const tech = technicalScore({ clipFlags: input.clipFlags ?? [], lufs, durationSec, expectedSec });
  const issues = [...tech.issues];
  const evidence: InspectionReport['evidence'] = { framesChecked: 0 };
  if (lufs !== undefined) evidence.lufs = lufs;
  if (durationSec !== undefined) evidence.durationSec = durationSec;
  if (input.notes?.length) evidence.notes = [...input.notes];

  // Transcripción (opcional): la voz del vídeo final debe decir el guion.
  if (env.VF_INSPECTOR_TRANSCRIBE === 'on' && input.transcribe) {
    let said: string | undefined;
    try { said = await input.transcribe(input.videoPath); } catch { said = undefined; }
    if (said !== undefined) {
      const script = norm(input.scenes.map((s) => s.text).join(' '));
      const heard = new Set(norm(said));
      if (script.length && script.filter((w) => heard.has(w)).length / script.length < 0.7) {
        issues.push({ scene: -1, kind: 'duration', severity: 'high', fix: 'none', detail: 'la voz no dice el guion completo' });
      }
    }
  }

  // Visión: lotes de 2 fotogramas (límite de imágenes del router), cada lote validado con el eco framesSeen.
  let usedAi = false;
  let visionMean: number | undefined;
  const meta: AgentCallMeta[] = [];
  const visionOn = env.VF_INSPECTOR_VISION !== 'off' && llm.vision();
  if (visionOn && input.scenes.length) {
    const prior = new Set((input.priorVision ?? []).map((p) => p.scene));
    const size = Math.max(1, llm.visionBatch ?? BATCH);
    const picks = pickKeyframeTimes(input.scenes, MAX_CALLS * size);
    const cap = durationSec !== undefined ? Math.max(0, durationSec - 0.1) : Infinity;
    const images: LabeledImageInput[] = [];
    for (const p of picks) {
      if (Date.now() > deadline - 15_000) break; // sin tiempo para que la visión responda
      try {
        const jpg = await probe.frameJpeg(input.videoPath, Math.min(p.t, cap), 512);
        images.push({ label: `escena ${p.scene}`, base64: jpg.toString('base64'), mimeType: 'image/jpeg' });
      } catch { /* fotograma ilegible: se omite */ }
    }
    const system = 'Eres el Inspector de calidad de un vídeo corto. Recibes un fotograma por escena y juzgas solo lo que ves. '
      + 'Responde SOLO JSON: {"framesSeen":<cuántas imágenes recibiste>,"frames":[{"scene":<número>,"score":0-100,"issues":[{"kind":"unreadable_text|off_topic|character_blocks|artifact|black|static","severity":"low|medium|high","fix":"change_route|new_prompt|bump_variant|move_character|none","detail":"frase corta"}]}]}. '
      + 'unreadable_text: texto ilegible o deformado; off_topic: la imagen no ilustra la frase, o su lugar, época, personas o ambiente no encajan con la historia completa (high si parece de otro vídeo); character_blocks: el personaje tapa lo importante o los subtítulos; artifact: manos, caras o cuerpos deformados; black: fotograma casi negro; static: imagen muerta. '
      + 'Son artifact high con fix change_route: la misma persona repetida en el mismo fotograma, una imagen partida en paneles o collage (NO lo es un plano centrado con franjas borrosas arriba y abajo o a los lados: es un encuadre normal), una pantalla verde o azul de croma sin rellenar, y una marca comercial muy visible que la frase no nombra. Si la frase dice lleno, vacío, mucha gente... y se ve lo contrario, es off_topic. '
      + 'Los subtítulos salen a propósito de 1 a 3 palabras cada vez: ver solo un trozo de la frase es CORRECTO, no lo señales; unreadable_text es solo para letras que no se pueden leer. '
      + 'Sin problemas, issues vacío. No inventes nada que no se vea.';
    const story = input.scenes.map((s) => s.text).join(' ').slice(0, 900);
    const scores: number[] = [];
    const blind: number[] = []; // escenas que nadie llegó a mirar
    if (prior.size) (evidence.notes ??= []).push(`visión: ${prior.size} escena(s) ya aprobadas en la preflight (tema, negro, estático); aquí solo se juzga la composición`);
    // El router acepta pocas imágenes por llamada (groq 2): lotes de 2 (o de 4 unidos en un mosaico), una llamada por lote (≤ 4 llamadas, 30 s cada una).
    let retryWaitMs = llm.visionRetryWaitMs ?? 0;
    for (let k = 0; k < images.length; k += size) {
      const batch = images.slice(k, k + size);
      const sceneNums = batch.map((im) => Number(im.label.replace('escena ', '')));
      const list = sceneNums.map((i) => `- escena ${i}: «${input.scenes[i].text.slice(0, 140)}»${input.scenes[i].prompt ? ` (imagen pedida: ${input.scenes[i].prompt!.slice(0, 100)})` : ''}`).join('\n');
      const user = `Hay ${batch.length} fotogramas, uno por escena (etiquetados "escena N"). ${input.character ? 'El vídeo lleva una mascota (dibujo) pegada encima de algunas escenas.' : 'Este vídeo no lleva ninguna mascota pegada encima.'} Las personas que salen en las escenas son normales y correctas: nunca las señales solo por aparecer.\nHistoria completa (contexto): «${story}»\nFrases:\n${list}`;
      let res: Awaited<ReturnType<AgentLlm['json']>> | null = null;
      // json() puede pasarse 5 s de su plazo (cambio de proveedor): se descuentan de lo que queda.
      const callMs = () => Math.min(30_000, deadline - Date.now() - 5000);
      const ask = async () => (callMs() < 3000 ? null : llm.json<VisionFrame[]>({ system, user, images: batch, validate: buildVisionValidator(new Set(sceneNums)), timeoutMs: callMs(), trace: input.trace }).catch(() => null));
      res = await ask();
      if (!res && retryWaitMs > 0 && Date.now() + retryWaitMs + 10_000 <= deadline) {
        // La revisión previa al montaje suele agotar el cupo por minuto del plan gratuito: se espera una sola vez a que se renueve.
        const wait = retryWaitMs;
        retryWaitMs = 0;
        await new Promise((r) => setTimeout(r, wait));
        res = await ask();
      }
      if (!res) { (evidence.notes ??= []).push(`visión: lote de escenas ${sceneNums.join(', ')} descartado (sin respuesta válida)`); blind.push(...sceneNums.filter((s) => !prior.has(s))); continue; }
      const frames = res.data as VisionFrame[];
      usedAi = true;
      meta.push(res.meta);
      evidence.framesChecked += frames.length;
      for (const f of frames) { scores.push(f.score); issues.push(...(prior.has(f.scene) ? f.issues.filter((i) => i.kind !== 'off_topic' && i.kind !== 'black' && i.kind !== 'static') : f.issues)); }
    }
    const unpicked = input.scenes.length - images.length;
    if (unpicked > 0) (evidence.notes ??= []).push(`${unpicked} de ${input.scenes.length} escenas no se miraron (no cabían en la revisión)`);
    if (blind.length) (evidence.notes ??= []).push(`sin revisar: escena(s) ${blind.map((s) => s + 1).join(', ')}; cuentan como 50/100, no como aprobadas`);
    if (scores.length) visionMean = (scores.reduce((x, y) => x + y, 0) + blind.length * 50) / (scores.length + blind.length);
  }

  const seen = issues.slice(tech.issues.length).filter((i) => i.scene >= 0);
  // La resta se reparte entre las escenas: a partir de 12 escenas cada fallo pesa algo menos, porque afecta a menos parte del vídeo.
  const penalty = Math.round(seen.reduce((a, i) => a + VISION_PENALTY[i.severity], 0) * Math.min(1, 12 / Math.max(1, input.scenes.length)));
  const unseen = visionOn && input.scenes.length > 0 && visionMean === undefined;
  if (unseen) (evidence.notes ??= []).push(`nadie pudo mirar las imágenes: la nota es solo técnica y no pasa de ${UNSEEN_MAX}`);
  const score = visionMean !== undefined
    ? Math.max(0, Math.min(Math.round(0.5 * tech.score + 0.5 * visionMean), tech.score - penalty))
    : unseen ? Math.min(tech.score, UNSEEN_MAX) : tech.score;
  return { score, passed: score >= threshold, issues, evidence, usedAi, ...(meta.length ? { meta } : {}) };
}
