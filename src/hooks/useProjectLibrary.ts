import { useCallback, useEffect, useState } from 'react';
import {
  createInitialStudioProject,
  loadSavedStudioProject,
  saveStudioProject,
  STUDIO_LOCAL_MEDIA_LIBRARY,
} from '../studio/presets.ts';
import {
  deleteProjectGateway,
  listProjectsGateway,
  saveProjectGateway,
  type GatewayConfig,
} from '../studio/gatewayClient.ts';
import type { StudioProject } from '../studio/types.ts';

const PROJECTS_LIBRARY_KEY = 'vf_studio_projects_v2';
const ACTIVE_PROJECT_ID_KEY = 'vf_studio_active_project_id_v2';

function sanitizeProjectForStorage(project: StudioProject): StudioProject {
  const fallback = createInitialStudioProject();
  const safeScenes = (project.scenes || []).map((s, idx) => {
    const safeUrl =
      typeof s.mediaUrl === 'string' && s.mediaUrl && !s.mediaUrl.startsWith('blob:')
        ? s.mediaUrl
        : STUDIO_LOCAL_MEDIA_LIBRARY[idx % STUDIO_LOCAL_MEDIA_LIBRARY.length].url;
    return {
      ...fallback.scenes[Math.min(idx, fallback.scenes.length - 1)],
      ...s,
      order: idx + 1,
      mediaUrl: safeUrl,
      mediaKind: safeUrl.startsWith('blob:') ? ('image' as const) : (s.mediaKind || 'image'),
    };
  });

  return {
    ...fallback,
    ...project,
    watermark: { ...fallback.watermark, ...(project.watermark || {}) },
    audio: {
      ...fallback.audio,
      ...(project.audio || {}),
      voicePreviewUrl:
        project.audio?.voicePreviewUrl &&
        !project.audio.voicePreviewUrl.startsWith('blob:') &&
        project.audio.voicePreviewUrl.length < 180_000
          ? project.audio.voicePreviewUrl
          : undefined,
    },
    scenes: safeScenes.length > 0 ? safeScenes : fallback.scenes,
  };
}

function loadInitialLibrary(): { projects: StudioProject[]; activeId: string } {
  const legacySingle = loadSavedStudioProject();
  if (typeof window === 'undefined') {
    return { projects: [legacySingle], activeId: legacySingle.id };
  }

  try {
    const raw = window.localStorage.getItem(PROJECTS_LIBRARY_KEY);
    const savedActiveId = window.localStorage.getItem(ACTIVE_PROJECT_ID_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { projects?: StudioProject[] };
      if (Array.isArray(parsed.projects) && parsed.projects.length > 0) {
        const cleaned = parsed.projects.map(sanitizeProjectForStorage);
        const foundActive = cleaned.find((p) => p.id === savedActiveId) || cleaned[0];
        return { projects: cleaned, activeId: foundActive.id };
      }
    }
  } catch {
    // Fallback to legacy single project seamlessly
  }

  return { projects: [legacySingle], activeId: legacySingle.id };
}

function persistLibrary(projects: StudioProject[], activeId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanList = projects.map(sanitizeProjectForStorage);
    window.localStorage.setItem(
      PROJECTS_LIBRARY_KEY,
      JSON.stringify({ schemaVersion: 2, updatedAt: new Date().toISOString(), projects: cleanList })
    );
    window.localStorage.setItem(ACTIVE_PROJECT_ID_KEY, activeId);
    const active = cleanList.find((p) => p.id === activeId) || cleanList[0];
    if (active) {
      saveStudioProject(active);
    }
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function useProjectLibrary(gatewayConfig: GatewayConfig, gatewayOnline: boolean) {
  const [libraryState, setLibraryState] = useState<{
    projects: StudioProject[];
    activeId: string;
  }>(() => loadInitialLibrary());

  const activeProject =
    libraryState.projects.find((p) => p.id === libraryState.activeId) ||
    libraryState.projects[0];

  useEffect(() => {
    persistLibrary(libraryState.projects, libraryState.activeId);
  }, [libraryState]);

  const setProject = useCallback(
    (updater: StudioProject | ((prev: StudioProject) => StudioProject)) => {
      setLibraryState((prev) => {
        const current =
          prev.projects.find((p) => p.id === prev.activeId) || prev.projects[0];
        const nextProject =
          typeof updater === 'function' ? updater(current) : updater;
        const exists = prev.projects.some((p) => p.id === nextProject.id);
        const nextProjects = exists
          ? prev.projects.map((p) => (p.id === nextProject.id ? nextProject : p))
          : [nextProject, ...prev.projects];
        return {
          projects: nextProjects,
          activeId: nextProject.id,
        };
      });
    },
    []
  );

  const selectProject = useCallback((projectId: string): StudioProject | null => {
    let selected: StudioProject | null = null;
    setLibraryState((prev) => {
      const match = prev.projects.find((p) => p.id === projectId);
      if (!match) return prev;
      selected = match;
      return { ...prev, activeId: match.id };
    });
    return selected;
  }, []);

  const createNewProject = useCallback((): StudioProject => {
    const base = createInitialStudioProject();
    const id = `proj-${Date.now().toString(36)}`;
    const count = libraryState.projects.length + 1;
    const fresh: StudioProject = {
      ...base,
      id,
      title: `Nuevo video #${count}`,
      radar: null,
      audio: {
        ...base.audio,
        voiceAudioUrl: undefined,
        voicePreviewUrl: undefined,
        voiceDurationSec: undefined,
        voiceWords: undefined,
      },
      scenes: base.scenes.slice(0, 2).map((s, idx) => ({
        ...s,
        id: `sc-${Date.now().toString(36)}-${idx + 1}`,
        order: idx + 1,
        title: idx === 0 ? 'Gancho inicial' : 'Desarrollo principal',
      })),
    };
    setLibraryState((prev) => ({
      projects: [fresh, ...prev.projects],
      activeId: fresh.id,
    }));
    if (gatewayOnline) {
      void saveProjectGateway(gatewayConfig, fresh).catch(() => {});
    }
    return fresh;
  }, [gatewayConfig, gatewayOnline, libraryState.projects.length]);

  const duplicateActiveProject = useCallback((): StudioProject => {
    const id = `proj-${Date.now().toString(36)}`;
    const copy: StudioProject = {
      ...activeProject,
      id,
      title: `${activeProject.title} (Copia)`,
      scenes: activeProject.scenes.map((s, idx) => ({
        ...s,
        id: `sc-${Date.now().toString(36)}-${idx + 1}`,
        order: idx + 1,
      })),
    };
    setLibraryState((prev) => ({
      projects: [copy, ...prev.projects],
      activeId: copy.id,
    }));
    if (gatewayOnline) {
      void saveProjectGateway(gatewayConfig, copy).catch(() => {});
    }
    return copy;
  }, [activeProject, gatewayConfig, gatewayOnline]);

  const saveActiveProjectNow = useCallback(async (): Promise<{ syncedGateway: boolean }> => {
    persistLibrary(libraryState.projects, libraryState.activeId);
    if (!gatewayOnline) {
      return { syncedGateway: false };
    }
    try {
      await saveProjectGateway(gatewayConfig, activeProject);
      return { syncedGateway: true };
    } catch {
      return { syncedGateway: false };
    }
  }, [activeProject, gatewayConfig, gatewayOnline, libraryState]);

  const deleteProject = useCallback(
    (projectId: string) => {
      setLibraryState((prev) => {
        if (prev.projects.length <= 1) return prev;
        const nextList = prev.projects.filter((p) => p.id !== projectId);
        const nextActive =
          prev.activeId === projectId ? nextList[0].id : prev.activeId;
        return { projects: nextList, activeId: nextActive };
      });
      if (gatewayOnline) {
        void deleteProjectGateway(gatewayConfig, projectId).catch(() => {});
      }
    },
    [gatewayConfig, gatewayOnline]
  );

  const syncFromGateway = useCallback(
    async (cfg: GatewayConfig) => {
      try {
        const { fullProjects } = await listProjectsGateway(cfg);
        if (fullProjects.length === 0) return;
        setLibraryState((prev) => {
          const map = new Map<string, StudioProject>();
          for (const p of prev.projects) map.set(p.id, p);
          for (const remote of fullProjects) {
            if (!map.has(remote.id)) {
              map.set(remote.id, sanitizeProjectForStorage(remote));
            }
          }
          return {
            projects: Array.from(map.values()),
            activeId: prev.activeId,
          };
        });
      } catch {
        // Local library remains authoritative if Gateway projects are empty/unreachable
      }
    },
    []
  );

  return {
    projects: libraryState.projects,
    project: activeProject,
    setProject,
    selectProject,
    createNewProject,
    duplicateActiveProject,
    saveActiveProjectNow,
    deleteProject,
    syncFromGateway,
  };
}
