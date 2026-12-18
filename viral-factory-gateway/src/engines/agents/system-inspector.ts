// «Estado del equipo»: comprueba qué piezas funcionan (FFmpeg, voces, IA, personajes, Radar, cupo) y lo explica en llano.
// Solo lee: no cobra créditos ni llama a proveedores externos (la explicación con IA gasta como mucho 1 llamada de cupo).
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redactSecrets } from '../../core/security.js';
import { resolveFfprobeBin } from '../../core/config.js';
import type { AgentLlm } from './types.js';

export interface SystemCheckItem {
  id: 'ffmpeg' | 'ffprobe' | 'voices' | 'stock' | 'ai_text' | 'ai_vision' | 'ai_image' | 'ai_video' | 'characters' | 'radar' | 'quota';
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  fix?: string;
}

export interface SystemCheckDeps {
  /** GET interno (app.inject con la autorización de la petición) que devuelve el JSON, o null si falla. */
  inject: (url: string) => Promise<unknown>;
  llm: AgentLlm;
  gatewayDir: string;
  ffmpegBin: string;
  /** ¿La licencia tiene al menos una referencia ✓ del Radar? */
  radarHasReferences?: () => boolean;
}

type Health = { id: string; status?: string; detail?: string; howTo?: string };

const clean = (s: unknown, max = 300): string => redactSecrets(String(s ?? '')).slice(0, max);

function binVersion(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(bin, ['-version'], { timeout: 5000, shell: false, windowsHide: true }, (err) => resolve(!err));
    } catch { resolve(false); }
  });
}

async function characterItem(gatewayDir: string): Promise<SystemCheckItem> {
  try {
    const mod = (await import(pathToFileURL(path.join(gatewayDir, 'contextual-overlay.mjs')).href)) as {
      loadCharacterCatalog?: (dir: string) => unknown;
    };
    if (typeof mod.loadCharacterCatalog !== 'function') throw new Error('sin loadCharacterCatalog');
    const { dir: charDir, characters } = mod.loadCharacterCatalog(gatewayDir) as { dir: string; characters: Array<{ id?: string; file?: string }> };
    if (!characters.length) return { id: 'characters', status: 'warn', detail: 'No hay personajes disponibles en el catálogo.', fix: 'Añade un personaje PNG desde «Personaje» en el modo fácil.' };
    const byFile = new Map<string, string[]>();
    for (const c of characters) {
      const f = path.resolve(charDir, String(c.file ?? ''));
      byFile.set(f, [...(byFile.get(f) ?? []), String(c.id ?? '?')]);
    }
    const dups = [...byFile.entries()].filter(([, ids]) => ids.length > 1);
    if (dups.length) {
      const list = dups.map(([f, ids]) => `${path.basename(f)} ← ${ids.join(', ')}`).join('; ');
      return { id: 'characters', status: 'warn', detail: clean(`${characters.length} personajes, pero hay imágenes repetidas bajo varios id: ${list}.`, 500), fix: 'Quita las entradas repetidas del catálogo (assets/characters/manifest.json) y deja un solo id por imagen.' };
    }
    return { id: 'characters', status: 'ok', detail: `${characters.length} personaje(s) disponibles, sin repetidos.` };
  } catch (err) {
    return { id: 'characters', status: 'warn', detail: clean(`No se pudo leer el catálogo de personajes: ${err instanceof Error ? err.message : 'error'}`), fix: 'Revisa assets/characters/manifest.json y contextual-overlay.mjs.' };
  }
}

export async function collectSystemCheck(deps: SystemCheckDeps): Promise<SystemCheckItem[]> {
  const items: SystemCheckItem[] = [];
  const add = (i: SystemCheckItem): void => { items.push({ id: i.id, status: i.status, detail: clean(i.detail), ...(i.fix ? { fix: clean(i.fix) } : {}) }); };

  const [ffOk, probeOk, healthRaw] = await Promise.all([
    binVersion(deps.ffmpegBin),
    binVersion(resolveFfprobeBin(deps.ffmpegBin)),
    deps.inject('/v1/director/health').catch(() => null),
  ]);
  const hItems: Health[] = Array.isArray((healthRaw as { items?: unknown } | null)?.items) ? ((healthRaw as { items: Health[] }).items) : [];
  const h = (id: string): Health | undefined => hItems.find((x) => x?.id === id);
  const fromHealth = (id: SystemCheckItem['id'], hid: string, label: string): SystemCheckItem => {
    const x = h(hid);
    if (!x) return { id, status: 'warn', detail: `${label}: no se pudo comprobar.`, fix: 'Reinicia el Gateway y vuelve a actualizar.' };
    return { id, status: x.status === 'ok' ? 'ok' : 'warn', detail: String(x.detail ?? label), ...(x.status !== 'ok' && x.howTo ? { fix: String(x.howTo) } : {}) };
  };

  add(ffOk
    ? { id: 'ffmpeg', status: 'ok', detail: 'FFmpeg responde: se pueden montar vídeos.' }
    : { id: 'ffmpeg', status: 'fail', detail: 'No encuentro FFmpeg: sin él no se puede crear ningún vídeo.', fix: 'Revisa FFMPEG_BIN en el .env del Gateway (ruta a ffmpeg.exe) y reinicia.' });
  add(probeOk
    ? { id: 'ffprobe', status: 'ok', detail: 'FFprobe responde: el Inspector puede medir el vídeo.' }
    : { id: 'ffprobe', status: 'fail', detail: 'No encuentro FFprobe: el Inspector no podrá medir duración ni sonoridad.', fix: 'Pon ffprobe.exe junto a ffmpeg.exe (misma carpeta bin) y reinicia el Gateway.' });
  add(fromHealth('voices', 'voz', 'Voz'));
  add(fromHealth('stock', 'archivo', 'Vídeos de archivo'));

  const llm = deps.llm;
  add(llm.available()
    ? { id: 'ai_text', status: 'ok', detail: 'IA de texto conectada: el Director y el Productor pueden trabajar.' }
    : { id: 'ai_text', status: 'warn', detail: 'Sin IA de texto: los agentes usan reglas.', fix: 'Pon CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_API_TOKEN en el .env del Gateway (o una clave de Groq/OpenRouter).' });
  add(llm.vision()
    ? { id: 'ai_vision', status: 'ok', detail: 'IA con visión: el Inspector puede mirar fotogramas.' }
    : { id: 'ai_vision', status: 'warn', detail: 'Sin IA con visión: el Inspector revisa solo con reglas y mediciones.', fix: 'Conecta Groq u OpenRouter (modelo con visión) en el .env del Gateway.' });
  add(fromHealth('ai_image', 'imagen_ia', 'Imágenes IA'));
  add(fromHealth('ai_video', 'video_ia', 'Vídeo IA'));
  add(await characterItem(deps.gatewayDir));

  let hasRefs = false;
  try { hasRefs = !!deps.radarHasReferences?.(); } catch { hasRefs = false; }
  add(hasRefs
    ? { id: 'radar', status: 'ok', detail: 'El Radar tiene referencias ✓ que los agentes pueden usar.' }
    : { id: 'radar', status: 'warn', detail: 'El Radar no tiene referencias ✓ para esta licencia.', fix: 'En el Radar, guarda clips en la biblioteca y márcalos con ✓ para que el Director los use como fórmula.' });

  let left: number | undefined;
  try { left = deps.llm.quota?.(); } catch { left = undefined; }
  if (typeof left === 'number') {
    add(left <= 0
      ? { id: 'quota', status: 'fail', detail: 'El cupo diario de IA de texto está agotado.', fix: 'Espera al reinicio diario o sube CLOUDFLARE_AI_DAILY_TEXTS; mientras tanto los agentes usan reglas.' }
      : left <= 5
        ? { id: 'quota', status: 'warn', detail: `Quedan ${left} llamadas de IA de texto hoy.`, fix: 'Reserva el cupo para los vídeos importantes.' }
        : { id: 'quota', status: 'ok', detail: `Quedan ${left} llamadas de IA de texto hoy.` });
  } else {
    add({ id: 'quota', status: 'warn', detail: 'Sin datos de cupo todav\u00eda.', fix: 'Conecta la IA de texto de Cloudflare para poder medir el cupo diario.' });
  }
  return items;
}

const LABELS: Record<SystemCheckItem['id'], string> = {
  ffmpeg: 'Montaje (FFmpeg)', ffprobe: 'Medición (FFprobe)', voices: 'Voces', stock: 'Vídeos de archivo',
  ai_text: 'IA de texto', ai_vision: 'IA con visión', ai_image: 'Imágenes IA', ai_video: 'Vídeo IA',
  characters: 'Personajes', radar: 'Radar', quota: 'Cupo de IA',
};

function rulesSummary(items: SystemCheckItem[]): string {
  const okN = items.filter((i) => i.status === 'ok').length;
  let out = `${okN} de ${items.length} funcionan.`;
  let first = true;
  for (const i of items.filter((x) => x.status !== 'ok' && x.fix)) {
    const piece = redactSecrets(`${LABELS[i.id] ?? i.id}: ${i.fix}`);
    const next = `${out}${first ? ' Para mejorar: ' : ' · '}${piece}`;
    if (next.length > 600) break; // por arreglos completos, nunca a mitad de frase
    out = next; first = false;
  }
  return out;
}

export async function explainSystemCheck(llm: AgentLlm, items: SystemCheckItem[], licenseId = 'system'): Promise<{ summary: string; source: 'ai' | 'rules' }> {
  const rules = (): { summary: string; source: 'rules' } => ({ summary: rulesSummary(items), source: 'rules' });
  if (!llm.available()) return rules();
  try {
    const r = await llm.json<{ summary: string }>({
      system: 'Eres el Guardián del equipo de producción de vídeo. Resume en español llano, en 2 a 4 frases, qué funciona y qué falta. Menciona lo primero que conviene arreglar. No inventes datos ni muestres claves.',
      user: JSON.stringify(items.map((i) => ({ id: i.id, status: i.status, detail: i.detail, fix: i.fix }))),
      validate: (raw) => {
        const s = (raw as { summary?: unknown } | null)?.summary;
        return typeof s === 'string' && s.trim() ? { summary: redactSecrets(s.trim()).slice(0, 600) } : null;
      },
      timeoutMs: 20_000,
      trace: { agent: 'guardian', licenseId },
    });
    if (!r) return rules();
    return { summary: r.data.summary, source: 'ai' };
  } catch { return rules(); }
}

/** Raíz del Gateway (no process.cwd()). */
export const gatewayRootDir = (): string => fileURLToPath(new URL('../../../', import.meta.url));
