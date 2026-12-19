// Clips de archivo para el Modo director (produce-auto): varias escenas a la vez, sin repetir clip y, con el acabado
// para redes, eligiendo cada uno MIRANDO las miniaturas. La lista de títulos prohibidos se aplica siempre.
import type { UnifiedMediaItem } from '../media/router.js';
import { candidateFromMediaItem } from './media-relevance.js';
import { relevanceKeywordsFor, selectStock } from './stock-selection.js';
import { MAX_PICK_CANDIDATES, type PickCandidate, type VisualPick } from './visual-picker.js';

export interface ClipScene { narration: string; /** Búsquedas en inglés, de la mejor a la peor. */ queries: string[] }
export interface PickedClip { item?: UnifiedMediaItem; visualPick?: { score: number; reason: string; query: string }; /** Nada convenció a la visión: se usa lo mejor que había. */ low?: boolean }

const PARALLEL_SCENES = 3;
const LOOK_BUDGET_MS = 90_000;
/** Miradas por vídeo: cuida el cupo gratuito diario. */
const MAX_LOOKS = 24;

export async function pickSceneClips(
  deps: {
    search: (query: string, type: 'video' | 'photo') => Promise<UnifiedMediaItem[]>;
    /** Sin visión (null) vale el orden de la búsqueda. */
    look: ((narration: string, candidates: PickCandidate[]) => Promise<VisualPick | null>) | null;
    aspect: '9:16' | '16:9';
    social: boolean;
    budgetMs?: number;
  },
  scenes: ClipScene[],
): Promise<PickedClip[]> {
  const end = Date.now() + (deps.budgetMs ?? LOOK_BUDGET_MS);
  const used = new Set<string>();
  const out: PickedClip[] = scenes.map(() => ({}));
  let looks = 0;
  let nulls = 0; // seguidos sin respuesta: con 2 se deja de mirar
  const canLook = () => deps.social && !!deps.look && nulls < 2 && looks < MAX_LOOKS && Date.now() < end;
  // Reservar es síncrono: dos escenas en paralelo nunca se quedan con el mismo clip si hay otro.
  const claim = (pool: UnifiedMediaItem[]): UnifiedMediaItem | undefined => {
    const item = pool.find((x) => !used.has(x.downloadUrl)) ?? pool[0];
    if (item) used.add(item.downloadUrl);
    return item;
  };

  const pickOne = async (sc: ClipScene): Promise<PickedClip> => {
    const queries = [...new Set(sc.queries.map((q) => q.trim()).filter(Boolean))].slice(0, 3);
    const rejected = new Set<string>();
    let fallback: UnifiedMediaItem[] = [];
    const steps = [...queries.map((q) => ({ q, type: 'video' as const })), ...queries.slice(0, 1).map((q) => ({ q, type: 'photo' as const }))];
    for (const { q, type } of steps) {
      const found = (await deps.search(q, type).catch(() => [])).filter((x) => x.type === type);
      const keywords = relevanceKeywordsFor({ text: sc.narration, directorQuery: q, engineQuery: q });
      const pool = selectStock(found, candidateFromMediaItem, keywords, deps.aspect, { socialPro: deps.social }).ranked.map((r) => r.item);
      if (!fallback.length) fallback = pool;
      const fresh = pool.filter((x) => !used.has(x.downloadUrl) && !rejected.has(x.id));
      if (!fresh.length) continue;
      if (!canLook()) return { item: claim(fresh), ...(rejected.size ? { low: true } : {}) };
      looks++;
      const pick = await deps.look!(sc.narration, fresh.slice(0, MAX_PICK_CANDIDATES).map((x) => ({ id: x.id, previewUrl: x.previewUrl || '', title: x.title || '' })));
      if (!pick) { nulls++; return { item: claim(fresh), ...(rejected.size ? { low: true } : {}) }; }
      nulls = 0;
      const chosen = fresh.find((x) => x.id === pick.id);
      if (chosen) {
        const item = claim([chosen, ...fresh.filter((x) => x !== chosen)]);
        return { item, ...(item === chosen ? { visualPick: { score: pick.score, reason: pick.reason, query: q } } : { low: true }) };
      }
      for (const id of pick.checked) rejected.add(id);
    }
    return { item: claim(fallback), low: true };
  };

  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL_SCENES, scenes.length) }, async () => {
    while (next < scenes.length) {
      const i = next++;
      out[i] = await pickOne(scenes[i]);
    }
  }));
  return out;
}
