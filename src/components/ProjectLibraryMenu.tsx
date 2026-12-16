import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Copy,
  FolderOpen,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import type { StudioProject } from '../studio/types.ts';
import { computeTotalDuration, formatTimecode } from '../studio/validators.ts';

interface ProjectLibraryMenuProps {
  projects: StudioProject[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onCreateProject: () => void;
  onDuplicateProject: () => void;
  onSaveProjectNow: () => void;
  onDeleteProject: (id: string) => void;
}

export function ProjectLibraryMenu({
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
  onDuplicateProject,
  onSaveProjectNow,
  onDeleteProject,
}: ProjectLibraryMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Abrir biblioteca de proyectos"
        className="h-7 px-2 rounded-md border border-white/[0.1] bg-vf-card hover:bg-vf-raised text-vf-xs font-semibold text-vf-text flex items-center gap-1.5 transition-colors cursor-pointer"
      >
        <FolderOpen className="w-3.5 h-3.5 text-vf-accent" />
        <span className="hidden sm:inline">Proyectos</span>
        <span className="font-mono text-vf-2xs text-vf-accent">{projects.length}</span>
        <ChevronDown className="w-3 h-3 text-vf-muted" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute left-0 top-9 z-50 w-[300px] rounded-lg bg-vf-panel border border-white/[0.12] shadow-2xl overflow-hidden"
        >
          {/* Quick Actions Bar */}
          <div className="p-2 border-b border-white/[0.08] grid grid-cols-3 gap-1.5 bg-vf-panel">
            <button
              type="button"
              onClick={() => {
                onCreateProject();
                setOpen(false);
              }}
              className="h-7 px-2 rounded bg-vf-accent hover:bg-vf-accent-strong text-vf-on-accent text-vf-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Nuevo
            </button>
            <button
              type="button"
              onClick={() => {
                onDuplicateProject();
                setOpen(false);
              }}
              className="h-7 px-2 rounded bg-vf-card hover:bg-vf-raised border border-white/[0.1] text-vf-text text-vf-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
            >
              <Copy className="w-3 h-3 text-vf-accent" />
              Duplicar
            </button>
            <button
              type="button"
              onClick={() => {
                onSaveProjectNow();
                setOpen(false);
              }}
              className="h-7 px-2 rounded bg-vf-card hover:bg-vf-raised border border-white/[0.1] text-vf-text text-vf-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
            >
              <Save className="w-3 h-3 text-vf-ok" />
              Guardar
            </button>
          </div>

          {/* Saved Projects List */}
          <div className="max-h-[260px] overflow-y-auto p-1.5 space-y-1">
            {projects.map((item) => {
              const isCurrent = item.id === activeProjectId;
              const totalSec = computeTotalDuration(item.scenes);
              return (
                <div
                  key={item.id}
                  className={`group flex items-center gap-1.5 rounded-md border px-2 py-1.5 transition-colors ${
                    isCurrent
                      ? 'border-vf-accent/50 bg-vf-accent/10'
                      : 'border-transparent hover:bg-white/[0.04]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectProject(item.id);
                      setOpen(false);
                    }}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <p
                      className={`text-vf-sm font-medium truncate ${
                        isCurrent ? 'text-vf-accent' : 'text-vf-text'
                      }`}
                    >
                      {item.title || 'Proyecto sin título'}
                    </p>
                    <p className="text-vf-2xs font-mono text-vf-muted">
                      {item.scenes.length} escenas · {formatTimecode(totalSec)} · {item.aspect}
                    </p>
                  </button>

                  {projects.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteProject(item.id);
                      }}
                      title="Eliminar proyecto"
                      aria-label={`Eliminar ${item.title}`}
                      className="w-6 h-6 rounded flex items-center justify-center text-vf-faint hover:text-vf-danger hover:bg-vf-danger/15 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
