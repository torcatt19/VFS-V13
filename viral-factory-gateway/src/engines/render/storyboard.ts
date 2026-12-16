// «Director de arte»: convierte cada frase del guion en un plano visual CONCRETO (prompt de imagen en inglés) con un estilo
// y un motivo comunes a todo el vídeo, para que las imágenes cuenten lo que dice el texto y se vean como una sola pieza.
// Antes (v11) los prompts salían de un diccionario de 20 palabras clave: «No es que tengas mala memoria» no encajaba en nada y
// FLUX inventaba una escena al azar. Ahora un modelo de texto (Llama 3.3 70B en Cloudflare, gratis con cupo) planifica los planos.
// Si la IA de texto no está o falla, se usa el diccionario (`buildVisualPrompt`) y el resultado queda etiquetado `source:'diccionario'`.
// ESTADO: lógica pura probada con respuestas simuladas; la llamada real a Cloudflare se prueba en el PC del usuario.
import { buildVisualPrompt, stockQueryFor } from './generative-pack.js';
import type { CloudflareTextGenerator } from './text-gen-cloudflare.js';

export type CameraMove = 'push' | 'pull' | 'drift_left' | 'drift_right';
export interface Shot { prompt: string; camera?: CameraMove; stock?: string; continuity?: string }
export interface Storyboard {
  style: string;
  subject: string;
  setting?: string;
  shots: Shot[];
  source: 'ia' | 'diccionario';
  model?: string;
  note?: string;
}

const PURPOSE_STYLE_HINT: Record<string, string> = {
  viral: 'bold, high-contrast, scroll-stopping, cinematic photography with a strong single focal subject',
  venta: 'clean, bright, premium commercial photography, optimistic, product/benefit focused',
  educar: 'clear, friendly editorial look, uncluttered compositions that make the idea easy to understand',
  historia: 'emotional cinematic photography, warm natural light, intimate human moments',
};

export function buildStoryboardPrompt(lines: string[], purposeId: string): { system: string; user: string } {
  const hint = PURPOSE_STYLE_HINT[purposeId] || PURPOSE_STYLE_HINT.viral;
  const system = [
    'You are the art director of a short vertical (9:16) video studio. You receive numbered narration lines in Spanish.',
    'Return ONLY valid JSON, no markdown: {"style":"...","subject":"...","setting":"...","shots":[{"i":0,"prompt":"...","continuity":"...","camera":"push|pull|drift_left|drift_right","stock":"..."}]}',
    `"style": ONE English sentence, the visual style shared by every shot (medium, palette, lighting, lens). Direction: ${hint}.`,
    '"subject": ONE English sentence naming a recurring character or motif that can appear in several shots (concrete: age, clothing, object), or "none".',
    '"setting": ONE sentence describing the main recurring environment (location, lighting, scale cues), or "none".',
    '"continuity": 6-15 words stating what visual element, position or prop carries over from the previous shot (for shot 0, establish the opening state).',
    'One shot per line, same order and count. "prompt": 25-45 English words describing ONE clear, sharp, well-lit image that DEPICTS the idea of that line.',
    'Abstract ideas need a concrete visual metaphor (e.g. forgetting = pages of a notebook dissolving into dust; growth = a seedling breaking through concrete).',
    'Never use generic walking crowds, random silhouettes, capes, or stock cliches. Compose for a vertical frame with the main subject centred. Everything in sharp focus.',
    'No text, letters, numbers, logos, watermarks or screens with writing in the image. No violence, nudity or real people by name.',
    '"stock": 2-3 English words to search stock footage for that line.',
  ].join('\n');
  const user = lines.map((t, i) => `${i}: ${t}`).join('\n');
  return { system, user };
}

const CAMERAS: CameraMove[] = ['push', 'drift_left', 'pull', 'drift_right'];
const FORBID = /\b(nsfw|nude|naked|gore|blood)\b/gi;
const clean = (v: unknown, max: number): string => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').replace(FORBID, '').trim().slice(0, max);

/** Extrae y valida el JSON del modelo. Devuelve null si falta algo esencial (el llamador usa el diccionario). */
export function parseStoryboard(raw: string, n: number): Pick<Storyboard, 'style' | 'subject' | 'setting' | 'shots'> | null {
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let j: { style?: unknown; subject?: unknown; setting?: unknown; shots?: unknown };
  try { j = JSON.parse(raw.slice(a, b + 1)); } catch { return null; }
  if (!Array.isArray(j.shots) || j.shots.length < n) return null;
  const style = clean(j.style, 220);
  if (style.length < 10) return null;
  const subjectRaw = clean(j.subject, 220);
  const subject = /^none$/i.test(subjectRaw) ? '' : subjectRaw;
  const settingRaw = clean(j.setting, 220);
  const setting = settingRaw && !/^none$/i.test(settingRaw) ? settingRaw : '';
  const shots: Shot[] = [];
  for (let i = 0; i < n; i++) {
    const s = (j.shots as Array<Record<string, unknown>>).find((x) => Number(x?.i) === i) ?? (j.shots as Array<Record<string, unknown>>)[i];
    const prompt = clean(s?.prompt, 420);
    if (prompt.length < 15 || /[áéíóúñ¿¡]/i.test(prompt)) return null; // vacío o sin traducir al inglés
    const cam = String(s?.camera || '') as CameraMove;
    const stock = clean(s?.stock, 40);
    const continuity = clean(s?.continuity, 160);
    shots.push({ prompt, camera: CAMERAS.includes(cam) ? cam : CAMERAS[i % CAMERAS.length], ...(stock && !/[áéíóúñ]/i.test(stock) ? { stock } : {}), ...(continuity ? { continuity } : {}) });
  }
  return { style, subject, ...(setting ? { setting } : {}), shots };
}

/** Plan de respaldo sin IA: el diccionario de v11, pero con descripción nítida (sin «profundidad de campo corta» ni «motion blur»). */
export function fallbackStoryboard(lines: string[], note?: string): Storyboard {
  return {
    style: 'cinematic photography, natural lighting, sharp focus, crisp detail, rich colour',
    subject: '',
    setting: 'coherent real-world environment with consistent natural lighting and clean framing',
    shots: lines.map((t, i) => ({ prompt: buildVisualPrompt(t, i).prompt.replace(/,?\s*(slow|gentle|handheld)[^,]*(,|$)/gi, '').replace(/shallow depth of field,?\s*/gi, '').replace(/motion blur,?\s*/gi, ''), camera: CAMERAS[i % CAMERAS.length], ...(stockQueryFor(t) ? { stock: stockQueryFor(t) } : {}) })),
    source: 'diccionario',
    note,
  };
}

/** Prompt final de imagen para el plano `i`. El estilo y el motivo van en TODOS los planos para dar coherencia. */
export function composeImagePrompt(sb: Storyboard, i: number): string {
  const shot = sb.shots[i];
  if (!shot) return sb.style;
  const parts = [shot.prompt.replace(/[.\s]+$/, ''), shot.continuity && sb.source === 'ia' ? `Continuity: ${shot.continuity.replace(/[.\s]+$/, '')}` : '', sb.subject && sb.source === 'ia' ? `Recurring element: ${sb.subject.replace(/[.\s]+$/, '')}` : '', sb.setting ? `Setting: ${sb.setting.replace(/[.\s]+$/, '')}` : '', `Style: ${sb.style.replace(/[.\s]+$/, '')}`, 'Vertical composition, sharp focus, no text, no watermark'];
  return parts.filter(Boolean).join('. ').slice(0, 900);
}

export async function planStoryboard(gen: CloudflareTextGenerator | null | undefined, lines: string[], purposeId: string): Promise<Storyboard> {
  if (!gen) return fallbackStoryboard(lines, 'IA de texto no conectada');
  if (gen.remaining() <= 0) return fallbackStoryboard(lines, 'cupo diario de planificación agotado');
  try {
    const { system, user } = buildStoryboardPrompt(lines, purposeId);
    const model = gen.planningModel;
    const out = await gen.generate(system, user, { model, maxTokens: 1700, temperature: 0.5, timeoutMs: 60_000, systemMax: 3000, userMax: 2500 });
    const parsed = parseStoryboard(out, lines.length);
    if (!parsed) return fallbackStoryboard(lines, 'la IA devolvió un plan que no se pudo validar');
    return { ...parsed, source: 'ia', model };
  } catch (err) {
    return fallbackStoryboard(lines, (err instanceof Error ? err.message : 'fallo de la IA de texto').slice(0, 120));
  }
}
