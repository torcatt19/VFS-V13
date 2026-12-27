import { useState } from 'react';
import { Activity, Download, Film, Puzzle, Users } from 'lucide-react';
import type { EditorMode, StudioProject, StudioStep } from '../studio/types.ts';
import { ProjectLibraryMenu } from './ProjectLibraryMenu.tsx';
import { ModeSwitch } from '../ui/ModeSwitch.tsx';
import { TeamStatusPanel } from './TeamStatusPanel.tsx';
import { QuotaMonitor } from './QuotaMonitor.tsx';

interface TopBarProps {
  projects: StudioProject[];
  activeProjectId: string;
  projectTitle: string;
  onTitleChange: (title: string) => void;
  onSelectProject: (id: string) => void;
  onCreateProject: () => void;
  onDuplicateProject: () => void;
  onSaveProjectNow: () => void;
  onDeleteProject: (id: string) => void;
  activeStep: StudioStep;
  onStepChange: (step: StudioStep) => void;
  editorMode: EditorMode;
  onEditorModeChange: (mode: EditorMode) => void;
  activeJobsCount: number;
  onFocusJobs: () => void;
  gatewayOnline: boolean;
  canExport: boolean;
  onOpenPopupPreview: () => void;
  onQuickExport: () => void;
}

const STEPS: Array<{ id: StudioStep; label: string }> = [
  { id: 1, label: 'Radar' },
  { id: 2, label: 'Crear' },
  { id: 3, label: 'Visuales' },
  { id: 4, label: 'Voz y marca' },
  { id: 5, label: 'Resultado' },
];

export function TopBar({
  projects,
  activeProjectId,
  projectTitle,
  onTitleChange,
  onSelectProject,
  onCreateProject,
  onDuplicateProject,
  onSaveProjectNow,
  onDeleteProject,
  activeStep,
  onStepChange,
  editorMode,
  onEditorModeChange,
  activeJobsCount,
  onFocusJobs,
  gatewayOnline,
  canExport,
  onOpenPopupPreview,
  onQuickExport,
}: TopBarProps) {
  const [teamOpen, setTeamOpen] = useState(false);
  return (
    <header className="relative z-30 h-14 shrink-0 bg-gradient-to-r from-vf-panel via-vf-panel to-vf-card/80 border-b border-white/10 px-4 flex items-center justify-between gap-3 backdrop-blur-md" data-vfs-polish="VFS_TOPBAR_POLISHED">
      {/* Zone 1: Brand + Multi-Project Library + Editable Project Title */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-md bg-vf-accent/15 border border-vf-accent/35 flex items-center justify-center text-vf-accent">
            <Film className="w-4 h-4" />
          </div>
          <span className={`hidden ${editorMode === 'pro' ? '2xl:inline' : 'xl:inline'} text-vf-base font-bold tracking-tight text-white whitespace-nowrap`}>
            VIRAL FACTORY <span className="text-vf-accent">STUDIO</span>
          </span>
        </div>

        <ProjectLibraryMenu
          projects={projects}
          activeProjectId={activeProjectId}
          onSelectProject={onSelectProject}
          onCreateProject={onCreateProject}
          onDuplicateProject={onDuplicateProject}
          onSaveProjectNow={onSaveProjectNow}
          onDeleteProject={onDeleteProject}
        />

        <span className="hidden 2xl:inline text-white/20 select-none">/</span>

        <label htmlFor="vf-project-title" className="sr-only">
          Título del proyecto
        </label>
        <input
          id="vf-project-title"
          type="text"
          value={projectTitle}
          onChange={(e) => onTitleChange(e.target.value)}
          placeholder="Nombre de tu video..."
          className="bg-transparent text-vf-base font-medium text-vf-text hover:bg-white/[0.04] focus:bg-vf-card focus:outline-none focus:ring-1 focus:ring-vf-accent/50 rounded px-2 py-1 hidden 2xl:block w-[210px] truncate transition-colors"
        />
      </div>

      {/* Zone 2: 5-Step Guided Workflow Rail */}
      <nav aria-label="Flujo de edición paso a paso" className={`${editorMode === 'pro' ? 'flex' : 'hidden'} items-center shrink-0 h-full gap-0.5`}>
        {STEPS.map((step) => {
          const isActive = activeStep === step.id;
          return (
            <button
              key={step.id}
              type="button"
              title={step.label}
              aria-label={`Paso ${step.id}: ${step.label}`}
              onClick={() => onStepChange(step.id)}
              className={`relative h-full px-2.5 text-vf-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                isActive ? 'text-vf-accent' : 'text-vf-muted hover:text-vf-text'
              }`}
            >
              {step.id}<span className={isActive ? '' : 'hidden min-[1400px]:inline'}>. {step.label}</span>
              {isActive && (
                <span className="absolute bottom-0 left-2 right-2 h-[2px] bg-vf-accent" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Simple/Pro Switch + Active Jobs + Extension Preview + Primary Export CTA */}
      <div className="flex items-center gap-2 shrink-0">
        <QuotaMonitor online={gatewayOnline} />
        <button
          type="button"
          onClick={() => setTeamOpen(true)}
          title="Estado del equipo: qué funciona y qué falta (Gateway, FFmpeg, IA, personajes)"
          className="h-8 px-2.5 rounded-md border border-white/[0.1] bg-vf-card hover:bg-vf-raised text-vf-sm font-medium text-vf-text flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <span className={`inline-block w-2 h-2 rounded-full ${gatewayOnline ? 'bg-emerald-400' : 'bg-red-500'}`} aria-hidden />
          <Users className="w-3.5 h-3.5 text-vf-accent" />
          <span className="hidden xl:inline">Equipo</span>
        </button>

        <ModeSwitch mode={editorMode} onChange={onEditorModeChange} />

        {activeJobsCount > 0 && (
          <button
            type="button"
            onClick={onFocusJobs}
            title="Ver cola de generación IA en curso"
            className="h-8 px-2.5 rounded-md border border-vf-accent/35 bg-vf-accent/10 hover:bg-vf-accent/20 text-vf-xs font-mono font-semibold text-vf-accent flex items-center gap-1.5 cursor-pointer"
          >
            <Activity className="w-3.5 h-3.5 animate-pulse" />
            <span>{activeJobsCount} IA</span>
          </button>
        )}

        {editorMode === 'pro' && (<button
          type="button"
          onClick={onOpenPopupPreview}
          title="Vista previa de la extensión de Chrome de Viral Factory"
          className="h-8 px-2.5 rounded-md border border-white/[0.1] bg-vf-card hover:bg-vf-raised text-vf-sm font-medium text-vf-text flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Puzzle className="w-3.5 h-3.5 text-vf-accent" />
          <span className="hidden xl:inline">Extensión</span>
        </button>)}

        {editorMode === 'pro' && (<button
          type="button"
          onClick={onQuickExport}
          title={
            canExport
              ? gatewayOnline
                ? 'Ir a exportación final (Gateway :8787 listo)'
                : 'Revisar vista previa y opciones de exportación'
              : 'Hay validaciones pendientes antes de exportar'
          }
          className={`h-8 px-3.5 rounded-md text-vf-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
            canExport
              ? 'bg-vf-accent hover:bg-vf-accent-strong text-vf-on-accent'
              : 'bg-vf-danger/20 border border-vf-danger/40 text-vf-danger hover:bg-vf-danger/30'
          }`}
        >
          <Download className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">Exportar</span>
        </button>)}
      </div>
      {teamOpen && <TeamStatusPanel onClose={() => setTeamOpen(false)} />}
    </header>
  );
}
