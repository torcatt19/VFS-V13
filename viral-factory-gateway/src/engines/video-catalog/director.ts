// Gancho para el Director Audiovisual: dado un tipo de escena, estilos, calidad y presupuesto, ordena los motores
// DEL CATALOGO y devuelve el motor + modelo concretos con las razones. Es determinista y explicable; no llama a ningun motor.
// El Director sigue teniendo la ultima palabra: el usuario puede elegir manualmente cualquier motor (ver compare.ts).
import type { GatewayConfig } from '../../core/config.js';
import type { EngineRegistry } from './registry.js';
import type { CatalogEntry, EngineRoute, EngineState, GenKind, QualityTier, Specialty } from './types.js';

export interface DirectorRequest {
  kind: GenKind;
  styles: Specialty[];
  quality?: 'draft' | 'standard' | 'premium';
  /** free_only (por defecto, presupuesto 0 USD): excluye cualquier via de pago. */
  budget?: 'free_only' | 'allow_paid';
  commercialUse?: boolean;
  needsAudio?: boolean;
  /** Jurisdiccion del usuario, para excluir licencias con restriccion regional. Sin dato = no se filtra, pero se avisa. */
  userRegion?: 'US' | 'EU' | 'UK' | 'KR' | 'OTHER';
  /** Por defecto true: solo motores utilizables hoy. false = ranking de lo que convendria conectar. */
  onlyConnectable?: boolean;
  limit?: number;
}

export interface Recommendation {
  engineId: string;
  name: string;
  score: number;
  state: EngineState;
  route?: { via: string; paid: boolean; model?: string };
  reasons: string[];
  warnings: string[];
}

const TIER_POINTS: Record<QualityTier, number> = { S: 5, A: 4, B: 3, C: 2, D: 1 };
const STATE_POINTS: Record<EngineState, number> = { verified_generation: 6, connected_no_video: 4, configured: 3, ready_to_connect: 1, researched: 0 };
const REGION_EXCLUDED: Record<string, string[]> = {
  'minimax-h3': ['US', 'EU', 'UK', 'KR'],
  hunyuanvideo: ['EU', 'UK', 'KR'],
  'hunyuanvideo-1.5': ['EU', 'UK', 'KR'],
};

/** Id de modelo que entiende RenderEngine.createVideoGenerationJob para una via del catalogo. */
export function modelForRoute(entry: CatalogEntry, route: EngineRoute, config: GatewayConfig): string | undefined {
  const v = config.videoEngines;
  switch (route.via) {
    case 'comfyui': return 'comfyui/workflow';
    case 'remote_gpu': return 'remote_gpu/default';
    case 'hf_space': return route.modelId;
    case 'stickman': return route.modelId;
    case 'replicate': return route.modelId ? `replicate/${route.modelId}` : undefined;
    case 'apiframe': return route.modelId;
    case 'openai_compat': return v.compatModel ? `openai_compat/${v.compatModel}` : undefined;
    case 'openrouter': return route.modelIdVerified && route.modelId ? `openrouter/${route.modelId}` : v.openrouterModel ? `openrouter/${v.openrouterModel}` : undefined;
    case 'fal': return route.modelIdVerified && route.modelId ? `fal/${route.modelId}` : v.falModel ? `fal/${v.falModel}` : undefined;
    case 'wavespeed': return route.modelIdVerified && route.modelId ? `wavespeed/${route.modelId}` : v.wavespeedModel ? `wavespeed/${v.wavespeedModel}` : undefined;
    case 'kling': case 'runway': case 'luma': case 'google_veo': case 'minimax': case 'pixverse': case 'vidu': case 'krea':
      return route.modelId ? `${route.via}/${route.modelId}` : undefined;
    default: return undefined;
  }
}

export function recommendEngines(registry: EngineRegistry, config: GatewayConfig, req: DirectorRequest): Recommendation[] {
  const quality = req.quality || 'standard';
  const freeOnly = (req.budget || 'free_only') === 'free_only';
  const onlyConnectable = req.onlyConnectable !== false;
  const qFactor = quality === 'premium' ? 1.5 : quality === 'draft' ? 0.5 : 1;
  const out: Recommendation[] = [];
  const ev = registry.statuses();
  const byId = new Map(ev.map((s) => [s.id, s]));

  for (const entry of registry.catalog) {
    const reasons: string[] = [];
    const warnings: string[] = [];
    const kindOk = entry.kinds.includes(req.kind) || (req.kind === 't2v' && entry.kinds.includes('multishot'));
    if (!kindOk) continue;
    if (entry.maturity === 'discontinued') continue;
    if (req.commercialUse && entry.commercialUse === 'no') continue;
    if (req.userRegion && REGION_EXCLUDED[entry.id]?.includes(req.userRegion)) continue;
    const options = registry.routeOptions(entry, freeOnly);
    const best = options[0];
    const status = byId.get(entry.id)!;
    const state: EngineState = best ? (status.state === 'verified_generation' ? 'verified_generation' : best.s.state) : 'researched';
    if (onlyConnectable && !(state === 'configured' || state === 'connected_no_video' || state === 'verified_generation')) continue;
    if (freeOnly && !best && !entry.availability.some((a) => a === 'open_source' || a === 'free_model' || a === 'api_free_quota')) continue;

    const match = req.styles.filter((s) => entry.specialties.includes(s));
    let score = match.length * 3 + TIER_POINTS[entry.tier] * qFactor + STATE_POINTS[state];
    if (match.length) reasons.push(`Especialidades coincidentes: ${match.join(', ')}.`);
    reasons.push(`Calidad estimada ${entry.tier} (estimacion editorial, no medida por VFS).`);
    if (entry.maturity === 'production') score += 2;
    else if (entry.maturity === 'stable') score += 1;
    else if (entry.maturity === 'legacy') score -= 2;
    if (req.needsAudio) {
      if (entry.nativeAudio) { score += 2; reasons.push('Genera audio nativo.'); }
      else warnings.push('No genera audio nativo: habra que usar TTS/musica aparte.');
    }
    if (best && !best.r.paid) { score += 1; reasons.push('Via sin coste por llamada para el Gateway.'); }
    if (entry.commercialUse === 'conditional') warnings.push('Licencia con condiciones: revisar antes de uso comercial.');
    if (REGION_EXCLUDED[entry.id] && !req.userRegion) warnings.push(`Licencia con exclusion regional (${REGION_EXCLUDED[entry.id].join('/')}) y la jurisdiccion del usuario aun no esta definida (D2).`);
    if (!match.length) warnings.push('Ninguna de las especialidades pedidas figura en este motor.');

    out.push({
      engineId: entry.id, name: entry.name, score: Number(score.toFixed(2)), state,
      route: best ? { via: best.r.via, paid: best.r.paid, model: modelForRoute(entry, best.r, config) } : undefined,
      reasons, warnings,
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, req.limit && req.limit > 0 ? req.limit : 8);
}
