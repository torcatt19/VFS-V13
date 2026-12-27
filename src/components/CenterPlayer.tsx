import { useEffect, useRef } from 'react';
import type {
  AspectRatio,
  EditorMode,
  EngineStatusMap,
  StudioProject,
  StudioScene,
  StudioStep,
  ValidationResult,
} from '../studio/types.ts';
import { StepExportPanel } from './center/StepExportPanel.tsx';
import { StepRadarPanel } from './center/StepRadarPanel.tsx';
import { StepScriptPanel } from './center/StepScriptPanel.tsx';
import { StepVisualsPanel } from './center/StepVisualsPanel.tsx';
import { StepVoiceBrandPanel } from './center/StepVoiceBrandPanel.tsx';
import { VideoPreviewStage } from './center/VideoPreviewStage.tsx';
import { useGatewayMediaUrl } from './GatewayMedia.tsx';
import type { TeamRunView } from './center/TeamResult.tsx';
import type { DirectorBriefDraft } from '../studio/directorMode.ts';

export interface VoiceOption {
  id: string;
  name: string;
  provider: string;
}

interface CenterPlayerProps {
  project: StudioProject;
  editorMode: EditorMode;
  activeStep: StudioStep;
  syncedRadarUrl?: string;
  activeScene: StudioScene | null;
  activeSceneIndex: number;
  currentTimeSec: number;
  sceneElapsedSec: number;
  isPlaying: boolean;
  validation: ValidationResult;
  engineStatus: EngineStatusMap;
  availableVoices: VoiceOption[];
  busyAction: string | null;
  exportProgress: {
    active: boolean;
    jobId?: string;
    percent: number;
    statusText: string;
    downloadUrl?: string;
    error?: string;
  };
  onTogglePlay: () => void;
  onAspectChange: (aspect: AspectRatio) => void;
  onStepChange: (step: StudioStep) => void;
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onUpdateScene: (sceneId: string, patch: Partial<StudioScene>) => void;
  onSelectScene: (sceneId: string) => void;
  onRunRadar: (url: string) => Promise<void>;
  onGenerateConceptPipeline: (advanceToStep2?: boolean) => Promise<void>;
  teamRun?: TeamRunView | null;
  onWriteScript: (idea: string) => Promise<string | null>;
  onCreateWithTeam: (draft: DirectorBriefDraft) => Promise<void>;
  onGenerateSceneFal: (scene: StudioScene) => Promise<void>;
  onOpenSceneVideoGen: (scene: StudioScene) => void;
  onSearchSceneSmartStock: (scene: StudioScene) => void;
  onSynthesizeVoice: () => Promise<void>;
  onStartExport: () => Promise<void>;
  onCancelExport?: (jobId: string) => Promise<void>;
}

const STEP_TITLES: Record<StudioStep, string> = {
  1: 'Radar y ADN Viral (M1)',
  2: 'Crear vídeo y guion',
  3: 'Escenas, Video IA y Visuales',
  4: 'Voz TTS, Subtítulos y Marca',
  5: 'Resultado y exportación',
};

export function CenterPlayer({
  project,
  editorMode,
  activeStep,
  syncedRadarUrl,
  activeScene,
  activeSceneIndex,
  currentTimeSec,
  sceneElapsedSec,
  isPlaying,
  validation,
  engineStatus,
  availableVoices,
  busyAction,
  exportProgress,
  onTogglePlay,
  onAspectChange,
  onStepChange,
  onUpdateProject,
  onUpdateScene,
  onSelectScene,
  onRunRadar,
  onGenerateConceptPipeline,
  teamRun,
  onWriteScript,
  onCreateWithTeam,
  onGenerateSceneFal,
  onOpenSceneVideoGen,
  onSearchSceneSmartStock,
  onSynthesizeVoice,
  onStartExport,
  onCancelExport,
}: CenterPlayerProps) {
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceSrc = useGatewayMediaUrl(project.audio.voicePreviewUrl).src;
  const hasRealVoice = Boolean(project.audio.voiceAudioUrl || project.audio.voicePreviewUrl);

  // Sync live HTML5 <audio> playback for synthesized M4 TTS voiceover
  useEffect(() => {
    const el = voiceAudioRef.current;
    if (!el || !project.audio.voicePreviewUrl) return;
    el.volume = Math.max(0, Math.min(1, project.audio.voiceVolume));
    if (isPlaying) {
      if (
        Math.abs(el.currentTime - currentTimeSec) > 0.35 &&
        currentTimeSec < (el.duration || 999)
      ) {
        el.currentTime = currentTimeSec;
      }
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [isPlaying, voiceSrc, project.audio.voicePreviewUrl, project.audio.voiceVolume]);

  // Keep audio playhead aligned when scrubbing while paused
  useEffect(() => {
    const el = voiceAudioRef.current;
    if (!el || !project.audio.voicePreviewUrl || isPlaying) return;
    if (Number.isFinite(el.duration) && currentTimeSec <= el.duration) {
      el.currentTime = currentTimeSec;
    }
  }, [currentTimeSec, isPlaying, project.audio.voicePreviewUrl]);

  return (
    <section className="flex-1 min-w-0 bg-vf-bg flex flex-col lg:flex-row min-h-0 overflow-hidden">
      {voiceSrc && (
        <audio ref={voiceAudioRef} src={voiceSrc} preload="auto" />
      )}

      <VideoPreviewStage
        project={project}
        activeScene={activeScene}
        activeSceneIndex={activeSceneIndex}
        currentTimeSec={currentTimeSec}
        sceneElapsedSec={sceneElapsedSec}
        isPlaying={isPlaying}
        validation={validation}
        hasRealVoice={hasRealVoice}
        onTogglePlay={onTogglePlay}
        onAspectChange={onAspectChange}
      />

      <div className="w-full lg:w-[356px] xl:w-[390px] shrink-0 bg-vf-panel flex flex-col min-h-0">
        <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <div>
            <p className="text-vf-2xs font-mono uppercase tracking-wider text-vf-accent">
              Paso {activeStep} de 5 · {editorMode === 'pro' ? 'Modo Pro' : 'Modo Guiado'}
            </p>
            <h2 className="text-vf-base font-bold text-white">{STEP_TITLES[activeStep]}</h2>
          </div>

          <div className="flex items-center gap-1">
            {activeStep > 1 && (
              <button
                type="button"
                onClick={() => onStepChange((activeStep - 1) as StudioStep)}
                className="h-7 px-2 rounded border border-white/[0.1] text-vf-xs text-vf-subtle hover:bg-white/[0.05] cursor-pointer"
              >
                Atrás
              </button>
            )}
            {activeStep < 5 && (
              <button
                type="button"
                onClick={() => onStepChange((activeStep + 1) as StudioStep)}
                className="h-7 px-2.5 rounded bg-vf-accent/15 border border-vf-accent/35 text-vf-xs font-semibold text-vf-accent hover:bg-vf-accent/25 cursor-pointer"
              >
                Siguiente
              </button>
            )}
          </div>
        </div>

        {/* Al cambiar de paso, empezar a crear o terminar, el panel vuelve arriba: ahí está lo que importa. */}
        <div key={`${activeStep}-${exportProgress.active}-${exportProgress.downloadUrl ?? ''}`} className="flex-1 overflow-y-auto p-3.5 space-y-3.5 min-h-0">
          {activeStep === 1 && (
            <StepRadarPanel
              project={project}
              editorMode={editorMode}
              syncedRadarUrl={syncedRadarUrl}
              busyAction={busyAction}
              onRunRadar={onRunRadar}
              onGenerateConceptPipeline={onGenerateConceptPipeline}
              onUpdateProject={onUpdateProject}
              onStepChange={onStepChange}
            />
          )}

          {activeStep === 2 && (
            <StepScriptPanel
              project={project}
              editorMode={editorMode}
              activeScene={activeScene}
              engineStatus={engineStatus}
              busyAction={busyAction}
              onUpdateProject={onUpdateProject}
              onUpdateScene={onUpdateScene}
              onSelectScene={onSelectScene}
              onGenerateConceptPipeline={onGenerateConceptPipeline}
              onAspectChange={onAspectChange}
              onWriteScript={onWriteScript}
              onCreateWithTeam={onCreateWithTeam}
            />
          )}

          {activeStep === 3 && activeScene && (
            <StepVisualsPanel
              project={project}
              editorMode={editorMode}
              activeScene={activeScene}
              activeSceneIndex={activeSceneIndex}
              busyAction={busyAction}
              onUpdateProject={onUpdateProject}
              onUpdateScene={onUpdateScene}
              onGenerateSceneFal={onGenerateSceneFal}
              onOpenSceneVideoGen={onOpenSceneVideoGen}
              onSearchSceneSmartStock={onSearchSceneSmartStock}
            />
          )}

          {activeStep === 4 && (
            <StepVoiceBrandPanel
              project={project}
              availableVoices={availableVoices}
              hasRealVoice={hasRealVoice}
              busyAction={busyAction}
              onUpdateProject={onUpdateProject}
              onSynthesizeVoice={onSynthesizeVoice}
            />
          )}

          {activeStep === 5 && (
            <StepExportPanel
              project={project}
              validation={validation}
              engineStatus={engineStatus}
              hasRealVoice={hasRealVoice}
              exportProgress={exportProgress}
              teamRun={teamRun}
              onUpdateProject={onUpdateProject}
              onStartExport={onStartExport}
              onCancelExport={onCancelExport}
            />
          )}
        </div>
      </div>
    </section>
  );
}
