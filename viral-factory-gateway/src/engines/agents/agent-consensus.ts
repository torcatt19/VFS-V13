export type ConsensusDecision = 'approve' | 'refine_prompt' | 'use_keyframe_25d' | 'fallback_stock';

export interface SceneConsensusInput {
  sceneIndex: number;
  narration: string;
  requestedKind: string;
  prompt?: string;
  query?: string;
  previousSceneSummary?: string;
  aspectRatio: string;
  maxRounds?: number;
}

export interface AgentAdvice {
  from: 'director' | 'inspector' | 'editor';
  score: number; // 0-100
  concerns: string[];
  advice: string;
}

export interface SceneConsensusResult {
  approved: boolean;
  rounds: number;
  decision: ConsensusDecision;
  finalPrompt: string;
  finalQuery: string;
  coherenceScore: number;
  notes: string[];
  history: AgentAdvice[];
}

export interface ConsensusLlm {
  json<T>(prompt: string): Promise<T | null>;
}

/**
 * Protocolo de consenso acotado (máx. 1-2 rondas) entre Director e Inspector.
 * Evita el ping-pong infinito: ambos evalúan la escena, se dan consejos concretos
 * y acuerdan la mejor versión ANTES de gastar GPU en renderizar.
 */
export async function negotiateSceneConsensus(
  input: SceneConsensusInput,
  llm?: ConsensusLlm,
): Promise<SceneConsensusResult> {
  const maxRounds = Math.max(1, Math.min(2, input.maxRounds ?? 2));
  let currentPrompt = (input.prompt || input.narration || '').trim();
  let currentQuery = (input.query || '').trim();
  const history: AgentAdvice[] = [];
  const notes: string[] = [];

  // Sin LLM disponible: aprobación rápida con nota para no bloquear el render.
  if (!llm) {
    return {
      approved: true,
      rounds: 0,
      decision: 'approve',
      finalPrompt: currentPrompt,
      finalQuery: currentQuery,
      coherenceScore: 70,
      notes: ['Consenso automático: LLM no disponible en esta pasada.'],
      history,
    };
  }

  let bestScore = 0;
  let lastDecision: ConsensusDecision = 'approve';

  for (let round = 1; round <= maxRounds; round++) {
    const evalPrompt = [
      'Actúa como una mesa conjunta entre el DIRECTOR VISUAL y el INSPECTOR DE CALIDAD de Viral Studio Factory.',
      'En lugar de pasarse tareas a ciegas, evalúen juntos la escena, compartan un consejo breve y decidan la mejor acción.',
      `Escena #${input.sceneIndex + 1} (${input.aspectRatio}). Tipo pedido: ${input.requestedKind}.`,
      `Narración: "${input.narration}"`,
      input.previousSceneSummary ? `Escena anterior (continuidad): "${input.previousSceneSummary}"` : '',
      `Prompt actual: "${currentPrompt}"`,
      currentQuery ? `Query de archivo actual: "${currentQuery}"` : '',
      'Si mejoras el prompt: en inglés, una sola acción física, conserva TAL CUAL la descripción de los personajes que ya trae y no pidas texto, relojes ni carteles.',
      'Devuelve SOLO JSON válido con esta forma:',
      '{',
      '  "directorScore": 0-100,',
      '  "inspectorScore": 0-100,',
      '  "concerns": ["..."],',
      '  "directorAdvice": "consejo breve para coherencia/narrativa",',
      '  "inspectorAdvice": "consejo breve para realismo/composición",',
      '  "decision": "approve" | "refine_prompt" | "use_keyframe_25d" | "fallback_stock",',
      '  "refinedPrompt": "prompt mejorado si aplica",',
      '  "refinedQuery": "query mejorada si aplica"',
      '}',
    ].filter(Boolean).join('\n');

    const res = await llm.json<{
      directorScore?: number;
      inspectorScore?: number;
      concerns?: string[];
      directorAdvice?: string;
      inspectorAdvice?: string;
      decision?: ConsensusDecision;
      refinedPrompt?: string;
      refinedQuery?: string;
    }>(evalPrompt).catch(() => null);

    if (!res) {
      notes.push(`Ronda ${round}: sin respuesta del LLM; se conserva la mejor propuesta.`);
      break;
    }

    const dScore = Math.max(0, Math.min(100, Number(res.directorScore) || 75));
    const iScore = Math.max(0, Math.min(100, Number(res.inspectorScore) || 75));
    const avg = Math.round((dScore + iScore) / 2);
    const concerns = Array.isArray(res.concerns) ? res.concerns.map(String).slice(0, 4) : [];

    history.push(
      { from: 'director', score: dScore, concerns, advice: String(res.directorAdvice || '').trim() },
      { from: 'inspector', score: iScore, concerns, advice: String(res.inspectorAdvice || '').trim() },
    );

    if (res.refinedPrompt && res.refinedPrompt.trim().length > 8) {
      currentPrompt = res.refinedPrompt.trim();
    }
    if (res.refinedQuery && res.refinedQuery.trim().length > 2) {
      currentQuery = res.refinedQuery.trim();
    }

    bestScore = Math.max(bestScore, avg);
    lastDecision = res.decision || 'approve';

    if (lastDecision === 'approve' || avg >= 82) {
      notes.push(`Consenso aprobado en ronda ${round} (coherencia ${avg}/100).`);
      return {
        approved: true,
        rounds: round,
        decision: lastDecision === 'refine_prompt' ? 'approve' : lastDecision,
        finalPrompt: currentPrompt,
        finalQuery: currentQuery,
        coherenceScore: avg,
        notes,
        history,
      };
    }

    notes.push(`Ronda ${round}: ajuste mutuo aplicado (${lastDecision}, coherencia ${avg}/100).`);
  }

  // Salida anti-bucle: tras maxRounds se aprueba el mejor acuerdo alcanzado.
  notes.push(`Límite anti-bucle (${maxRounds} rondas) alcanzado: se avanza con el mejor acuerdo.`);
  return {
    approved: true,
    rounds: maxRounds,
    decision: lastDecision,
    finalPrompt: currentPrompt,
    finalQuery: currentQuery,
    coherenceScore: bestScore || 75,
    notes,
    history,
  };
}