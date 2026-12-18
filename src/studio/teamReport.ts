// «Informe del equipo»: qué hizo cada agente (IA o reglas) y qué encontró el Inspector. Lógica pura, sin React ni red.
import type { AgentNoteView } from './enginesClient.ts';

// Espejo de InspectionReport del Gateway (inspector-agent.ts). No se importa código del Gateway en el Studio.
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
  meta?: unknown[];
}
export interface AgentsRunView { director: 'ai' | 'rules'; producer: 'ai' | 'rules' }
export type TeamWho = 'Director' | 'Productor' | 'Inspector' | 'Personaje';
export interface TeamLine { who: TeamWho; source: 'IA' | 'reglas'; text: string }

const src = (v: 'ai' | 'rules' | undefined): 'IA' | 'reglas' => (v === 'ai' ? 'IA' : 'reglas');

export function teamReportLines(input: { agents?: AgentNoteView[]; agentsRun?: AgentsRunView; inspection?: InspectionReport; character?: { note?: string } }): TeamLine[] {
  const lines: TeamLine[] = [];
  const notes = input.agents ?? [];
  for (const n of notes) if (n.agent === 'director') lines.push({ who: 'Director', source: src(input.agentsRun?.director), text: n.text });
  for (const n of notes) if (n.agent === 'productor') lines.push({ who: 'Productor', source: src(input.agentsRun?.producer), text: n.text });
  const ins = input.inspection;
  if (ins) lines.push({ who: 'Inspector', source: ins.usedAi ? 'IA' : 'reglas', text: `Nota ${Math.round(ins.score)}/100 · ${ins.passed ? 'aprobado' : 'necesita ajustes'}` });
  const note = input.character?.note?.trim();
  if (note) lines.push({ who: 'Personaje', source: 'reglas', text: note });
  return lines;
}

/** ¿Corregir sin pedírselo a la persona? Solo si el vídeo no pasó, hay algo corregible, la casilla está activa y queda reintento dirigido. */
export function shouldAutoFix(inspection: InspectionReport | undefined, autoFix: boolean, targetedDone: number, max: number): boolean {
  if (!inspection || inspection.passed || !autoFix) return false;
  if (targetedDone >= max) return false;
  return inspection.issues.some((i) => i.fix !== 'none');
}
