import { useEffect, useState } from 'react';
import { Radio, Square, Radar, Sparkles, BrainCircuit, Wand2 } from 'lucide-react';
import type { EditorMode, StudioProject, StudioStep } from '../../studio/types.ts';
import { formatTimecode } from '../../studio/validators.ts';
import { RadarV9LibraryPanel } from './RadarV9LibraryPanel.tsx';

interface RetentionBeatItem {
  phase: string;
  timeRange: string;
  purpose: string;
  editorDirection: string;
}

interface LiveRadarPayload {
  url?: string;
  title?: string;
  author?: string;
  caption?: string;
  durationSec?: number;
  cutPaceSec?: number;
  hookWindowSec?: number;
  editingStyle?: string;
  retentionBeats?: RetentionBeatItem[];
  copilotSuggestions?: string[];
}

interface StepRadarPanelProps {
  project: StudioProject;
  editorMode: EditorMode;
  syncedRadarUrl?: string;
  busyAction: string | null;
  onRunRadar: (url: string) => Promise<void>;
  onGenerateConceptPipeline: (advanceToStep2?: boolean) => Promise<void>;
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onStepChange: (step: StudioStep) => void;
}

export function StepRadarPanel({
  project,
  editorMode,
  syncedRadarUrl,
  busyAction,
  onRunRadar,
  onGenerateConceptPipeline,
  onUpdateProject,
  onStepChange,
}: StepRadarPanelProps) {
  const [radarUrlInput, setRadarUrlInput] = useState(
    syncedRadarUrl || project.radar?.url || ''
  );
  const [isRadarActive, setIsRadarActive] = useState(false);
  const [liveSummary, setLiveSummary] = useState('');
  const [copilotTips, setCopilotTips] = useState<string[]>([]);

  useEffect(() => {
    if (syncedRadarUrl) setRadarUrlInput(syncedRadarUrl);
  }, [syncedRadarUrl]);

  useEffect(() => {
    if (project.radar?.url) setRadarUrlInput(project.radar.url);
  }, [project.radar?.url]);

  const applyCapturedDna = (data: LiveRadarPayload | null | undefined) => {
    if (!data) return;
    const author = data.author || '@creador_feed';
    const caption = (data.caption || data.title || 'Video analizado en el feed').slice(0, 220);
    const durationSec = Number(data.durationSec || 0);
    const cutPaceSec = Number(data.cutPaceSec || 2.5);
    const editingStyle =
      data.editingStyle ||
      `Gancho en 0-3s · Cortes cada ~${cutPaceSec}s · Estructura dinámica para retención`;
    const beats =
      Array.isArray(data.retentionBeats) && data.retentionBeats.length > 0
        ? data.retentionBeats
        : [
            {
              phase: 'Gancho (0-3s)',
              timeRange: '0-3s',
              purpose: 'Captar atención inicial',
              editorDirection: 'Plano principal inmediato + gancho claro',
            },
            {
              phase: 'Desarrollo',
              timeRange: '3-15s',
              purpose: 'Sostener retención',
              editorDirection: `Cortes o cambios visuales cada ~${cutPaceSec}s`,
            },
            {
              phase: 'Cierre',
              timeRange: '15s+',
              purpose: 'Remate y llamada a la acción',
              editorDirection: 'Cierre directo y claro',
            },
          ];

    const tips =
      Array.isArray(data.copilotSuggestions) && data.copilotSuggestions.length > 0
        ? data.copilotSuggestions
        : [editingStyle];

    const targetUrl = (data.url || radarUrlInput || window.location.href || '').trim();
    if (targetUrl) setRadarUrlInput(targetUrl);

    const pacingMode: StudioProject['pacing'] =
      cutPaceSec <= 2.2 ? 'fast' : cutPaceSec >= 3.2 ? 'slow' : 'balanced';

    const generationPrompt = [
      `Generar un video original con estructura y edición inspirada en ${author}.`,
      `Tema observado: ${caption}.`,
      `Patrón de edición: ${editingStyle}.`,
      `Copiloto de edición: ${tips.join(' | ')}.`,
      'Crear guion y escenas propias sin copiar literalmente, manteniendo gancho fuerte y buen ritmo.'
    ].join(' ');

    onUpdateProject({
      title: `ADN ${author}`,
      pacing: pacingMode,
      aiInstruction: generationPrompt,
      radar: {
        url: targetUrl,
        kind: 'video',
        title: caption,
        author,
        sourceDurationSec: durationSec,
        hookFormula: editingStyle,
        avgCutSec: cutPaceSec,
        viralSkeleton: {
          formatName: 'ADN de Edición Real (M1)',
          hookType: 'radar_continuo_feed',
          hookVerbalPattern: caption.slice(0, 140),
          hookVisualPattern: editingStyle,
          estimatedCutPaceSec: cutPaceSec,
          whyItWorks: editingStyle,
          reusableFormula: 'Gancho inicial -> ritmo de cortes medido -> desarrollo con apoyo visual -> cierre',
          retentionBeats: beats,
          suggestedIdeas: [
            `Crear video similar al ritmo de ${author} (~ ${cutPaceSec}s/corte)`,
            `Aplicar mapa de retención y copiloto de edición a un tema propio`
          ],
        },
        suggestedAngles: [
          `Crear video similar al ritmo de ${author} (~ ${cutPaceSec}s/corte)`,
          `Aplicar mapa de retención y copiloto de edición a un tema propio`
        ],
        peakMoments: [],
      },
    });

    setCopilotTips(tips);
    setLiveSummary(`${author} · ${editingStyle}`);
  };

  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as LiveRadarPayload;
      applyCapturedDna(detail);
    };
    window.addEventListener('vf:live-dna-captured', handler);
    return () => window.removeEventListener('vf:live-dna-captured', handler);
  }, []);

  const handleToggleRadar = () => {
    const w = window as unknown as {
      __VF_LIVE_FEED_RADAR__?: {
        start?: (opts?: { intervalMs?: number }) => void;
        stop?: () => LiveRadarPayload;
      };
    };

    if (!isRadarActive) {
      setIsRadarActive(true);
      setLiveSummary('Radar activo: minimizando VFS, enfocando video con lupa y recorriendo el feed...');
      w.__VF_LIVE_FEED_RADAR__?.start?.({ intervalMs: 3600 });
    } else {
      const last = w.__VF_LIVE_FEED_RADAR__?.stop?.();
      setIsRadarActive(false);
      applyCapturedDna(last);
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <label htmlFor="vf-radar-url" className="block text-vf-xs font-semibold text-vf-text">
            Radar y ADN Viral (M1)
          </label>
          <button
            type="button"
            onClick={handleToggleRadar}
            className="h-7 px-2.5 rounded-md border border-vf-accent/50 bg-vf-accent/15 hover:bg-vf-accent/25 text-vf-accent text-vf-2xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            {isRadarActive ? <Square className="w-3 h-3" /> : <Radio className="w-3 h-3" />}
            {isRadarActive ? 'Dejar de analizar' : 'Iniciar radar de feed en vivo'}
          </button>
        </div>

        <div className="flex gap-1.5">
          <input
            id="vf-radar-url"
            type="url"
            value={radarUrlInput}
            onChange={(e) => setRadarUrlInput(e.target.value)}
            placeholder="Enlace manual opcional"
            className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
          />
          <button
            type="button"
            disabled={busyAction === 'radar'}
            onClick={() => onRunRadar(radarUrlInput)}
            className="h-8 px-3 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Radar className="w-3.5 h-3.5" />
            {busyAction === 'radar' ? 'Escaneando...' : 'Analizar'}
          </button>
        </div>

        <p className="text-vf-xs text-vf-muted mt-1.5">
          {liveSummary || 'Al iniciar, minimiza VFS, rodea cada video con un marco y una lupa y guarda su ADN real hasta que pulses Dejar de analizar.'}
        </p>
      </div>

      {project.radar && (
        <div className="border-t border-white/[0.08] pt-3 space-y-2.5">
          <div className="min-w-0">
            <p className="text-vf-sm font-semibold text-white leading-snug">{project.radar.title}</p>
            <p className="text-vf-xs text-vf-muted mt-0.5">
              {project.radar.author} · Duración:{' '}
              <span className="font-mono text-vf-accent tabular-nums">
                {formatTimecode(project.radar.sourceDurationSec)}
              </span>{' '}
              · Corte ~<span className="font-mono text-white">{project.radar.avgCutSec}s</span>
            </p>
          </div>

          <div className="p-2.5 rounded-md bg-vf-card border border-white/[0.08] space-y-1.5">
            <p className="text-vf-2xs font-mono uppercase tracking-wider text-vf-muted">
              ADN de edición extraído
            </p>
            <p className="text-vf-sm text-vf-text">{project.radar.hookFormula}</p>
            {project.aiInstruction && (
              <p className="text-vf-xs text-vf-accent pt-1 border-t border-white/[0.06] flex items-start gap-1.5">
                <BrainCircuit className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>Guía activa para generar video: {project.aiInstruction}</span>
              </p>
            )}
          </div>

          {copilotTips.length > 0 && (
            <div className="p-2.5 rounded-md bg-vf-panel border border-white/[0.08] space-y-1">
              <p className="text-vf-xs font-semibold text-vf-subtle flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-vf-accent" />
                Copiloto de edición (sugerencias del radar)
              </p>
              {copilotTips.map((tip, idx) => (
                <p key={idx} className="text-vf-xs text-vf-muted">
                  · {tip}
                </p>
              ))}
            </div>
          )}

          <button
            type="button"
            disabled={busyAction === 'script'}
            onClick={() => onGenerateConceptPipeline(true)}
            className="w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {busyAction === 'script'
              ? 'Generando video/guion con ADN...'
              : 'Generar guion y escenas con este ADN (M1 → M2)'}
          </button>

          {editorMode === 'pro' &&
            project.radar.viralSkeleton &&
            project.radar.viralSkeleton.retentionBeats.length > 0 && (
              <div className="space-y-1">
                <p className="text-vf-xs font-semibold text-vf-subtle">Mapa de retención</p>
                {project.radar.viralSkeleton.retentionBeats.map((b, idx) => (
                  <div
                    key={idx}
                    className="px-2 py-1.5 rounded bg-vf-panel border border-white/[0.06] text-vf-xs"
                  >
                    <span className="font-mono text-vf-accent mr-1.5">{b.timeRange}</span>
                    <span className="font-semibold text-vf-text">{b.phase}:</span>{' '}
                    <span className="text-vf-muted">{b.editorDirection}</span>
                  </div>
                ))}
              </div>
            )}

          <div className="space-y-1.5">
            <p className="text-vf-xs font-semibold text-vf-subtle">Ángulos listos para guion</p>
            {project.radar.suggestedAngles.map((angle, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  onUpdateProject({ aiInstruction: angle });
                  onStepChange(2);
                }}
                className="w-full text-left px-2.5 py-2 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.08] text-vf-sm text-vf-text transition-colors cursor-pointer"
              >
                {angle}
              </button>
            ))}
          </div>
        </div>
      )}

      <RadarV9LibraryPanel onUpdateProject={onUpdateProject} onStepChange={onStepChange} />
    </div>
  );
}
