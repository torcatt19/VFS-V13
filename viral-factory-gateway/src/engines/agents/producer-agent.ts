/**
 * Agente Productor: elige voz, música, subtítulos, SFX por escena y mezcla de audio.
 * Función pura con el cliente de IA inyectado; null = usar las reglas actuales (rulesMix).
 */
import type { PurposeId } from '../render/director.js';
import type { AgentCallMeta, AgentLlm, AgentTrace, SceneStyle } from './types.js';

export interface ProductionMix {
  voiceProvider?: string;
  voiceId?: string;
  voiceRate?: number;
  subtitleStyle?: string;
  music?: string;
  musicVolume?: number;
  sfxByScene: SceneStyle['sfx'][];
  audioMix: { loudnessTarget: number; musicDuckDb: number };
  characterMode?: 'auto' | 'pause_side' | 'walk_across' | 'none';
  source: 'ai' | 'rules';
  meta?: AgentCallMeta;
}
export type LockedMix = Partial<Pick<ProductionMix, 'voiceProvider' | 'voiceId' | 'subtitleStyle' | 'music'>>;
export interface ProducerInput {
  sceneTexts: string[];
  purpose: PurposeId;
  platform: string;
  userLocked: LockedMix;
  voices: string[];
  musicMoods: string[];
  character: boolean;
  trace?: AgentTrace;
}

const SFX: NonNullable<SceneStyle['sfx']>[] = ['boom', 'whoosh', 'pop', 'riser', 'none'];
const CHAR_MODES = ['auto', 'pause_side', 'walk_across', 'none'] as const;
const num = (n: unknown): number => (typeof n === 'number' || (typeof n === 'string' && n.trim() !== '') ? Number(n) : NaN);
const clamp = (n: unknown, lo: number, hi: number, dflt: number): number => {
  const v = num(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
};
const ruleSfx = (i: number): NonNullable<SceneStyle['sfx']> => (i === 0 ? 'boom' : i % 2 === 0 ? 'pop' : 'none');

/** Los valores de hoy: -16 LUFS, música 0.16, boom en la 0, pop en pares, none en impares. */
export function rulesMix(sceneCount: number): ProductionMix {
  return {
    musicVolume: 0.16,
    sfxByScene: Array.from({ length: Math.max(0, sceneCount) }, (_, i) => ruleSfx(i)),
    audioMix: { loudnessTarget: -16, musicDuckDb: 0 },
    source: 'rules',
  };
}

function buildValidator(input: ProducerInput) {
  const n = input.sceneTexts.length;
  return (raw: unknown): ProductionMix | null => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const base = rulesMix(n);
    const am = (o.audioMix && typeof o.audioMix === 'object' ? o.audioMix : {}) as Record<string, unknown>;
    const sfxRaw = Array.isArray(o.sfxByScene) ? o.sfxByScene : [];
    const mix: ProductionMix = {
      musicVolume: clamp(o.musicVolume, 0.05, 0.35, 0.16),
      sfxByScene: base.sfxByScene.map((d, i) => (SFX.includes(sfxRaw[i] as never) ? (sfxRaw[i] as NonNullable<SceneStyle['sfx']>) : d)),
      audioMix: { loudnessTarget: clamp(am.loudnessTarget, -20, -12, -16), musicDuckDb: clamp(am.musicDuckDb, -18, 0, 0) },
      source: 'ai',
    };
    if (typeof o.voiceId === 'string' && input.voices.includes(o.voiceId)) {
      mix.voiceId = o.voiceId;
      if (typeof o.voiceProvider === 'string' && o.voiceProvider.trim()) mix.voiceProvider = o.voiceProvider.trim().slice(0, 40);
    }
    if (Number.isFinite(num(o.voiceRate))) mix.voiceRate = clamp(o.voiceRate, 0.8, 1.3, 1);
    if (typeof o.subtitleStyle === 'string' && o.subtitleStyle.trim()) mix.subtitleStyle = o.subtitleStyle.trim().slice(0, 40);
    if (typeof o.music === 'string' && input.musicMoods.includes(o.music)) mix.music = o.music;
    if (input.character && CHAR_MODES.includes(o.characterMode as never)) mix.characterMode = o.characterMode as ProductionMix['characterMode'];
    // Lo que fijó la persona manda siempre.
    const l = input.userLocked;
    if (l.voiceId !== undefined) {
      mix.voiceId = l.voiceId;
      // Un proveedor elegido por la IA para otra voz no se empareja con la voz fijada.
      mix.voiceProvider = l.voiceProvider;
    } else if (l.voiceProvider !== undefined) mix.voiceProvider = l.voiceProvider;
    if (l.subtitleStyle !== undefined) mix.subtitleStyle = l.subtitleStyle;
    if (l.music !== undefined) mix.music = l.music;
    return mix;
  };
}

const SYSTEM = [
  'Eres el Productor de un vídeo corto. Eliges voz, música, estilo de subtítulos y mezcla de audio.',
  'Responde SOLO con JSON válido, sin texto extra, con este esquema exacto:',
  '{"voiceProvider":"string","voiceId":"una de las voces dadas","voiceRate":1,"subtitleStyle":"string","music":"uno de los estados de ánimo dados","musicVolume":0.16,"sfxByScene":["boom|whoosh|pop|riser|none"],"audioMix":{"loudnessTarget":-16,"musicDuckDb":0},"characterMode":"auto|pause_side|walk_across|none"}',
  'Rangos: musicVolume 0.05-0.35, loudnessTarget -20 a -12, musicDuckDb -18 a 0. sfxByScene con una entrada por escena.',
  'Usa solo voces y músicas de las listas dadas. No copies texto de las referencias del Radar.',
].join('\n');

export async function runProducerAgent(llm: AgentLlm, input: ProducerInput): Promise<ProductionMix | null> {
  const user = [
    `Propósito: ${input.purpose}. Plataforma: ${input.platform}. Personaje: ${input.character ? 'sí' : 'no'}.`,
    `Voces disponibles: ${input.voices.join(', ') || '(ninguna)'}.`,
    `Músicas disponibles: ${input.musicMoods.join(', ') || '(ninguna)'}.`,
    `Fijado por la persona (no cambiar): ${JSON.stringify(input.userLocked)}.`,
    `Escenas (${input.sceneTexts.length}):`,
    ...input.sceneTexts.map((t, i) => `${i + 1}. ${t}`),
  ].join('\n');
  const res = await llm.json({ system: SYSTEM, user, validate: buildValidator(input), timeoutMs: 30000, trace: input.trace });
  if (!res) return null;
  return { ...res.data, meta: res.meta };
}
