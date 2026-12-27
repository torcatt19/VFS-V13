import { useCallback, useEffect, useMemo, useState } from 'react';
import { BottomTimeline } from './components/BottomTimeline.tsx';
import { CenterPlayer, type VoiceOption } from './components/CenterPlayer.tsx';
import { LeftResourcesPanel } from './components/LeftResourcesPanel.tsx';
import { PaidActionConfirmModal } from './components/PaidActionConfirmModal.tsx';
import { PopupPreviewModal } from './components/PopupPreviewModal.tsx';
import { RightCopilotPanel } from './components/RightCopilotPanel.tsx';
import { TopBar } from './components/TopBar.tsx';
import { useGatewayJobs } from './hooks/useGatewayJobs.ts';
import { useProjectLibrary } from './hooks/useProjectLibrary.ts';
import { useStudioPlayback } from './hooks/useStudioPlayback.ts';
import { estimateClientActionCost, type ClientCostEstimate } from './studio/costEstimator.ts';
import { EasyCreatePanel } from './components/EasyCreatePanel.tsx';
import { PRODUCT_MODE_EVENT } from './ui/ModeSwitch.tsx';
import {
  cancelRenderJobM4,
  checkGatewayHealth,
  generateConceptAndScenesPipeline,
  ingestRadarUrl,
  listRenderJobsM4,
  listVideoModelsM4,
  listVoicesM4,
  loadGatewayConfig,
  normalizeLicenseToken,
  pollRenderJob,
  fetchProducedScenes,
  saveGatewayConfig,
  searchMediaM3,
  startStudioExportJob,
  submitAiVideoJobM4,
  findAutoVisualAssetM3,
  synthesizeScenesVoiceM4,
  uploadLocalMediaM3,
  validateProvidersLive,
  type GatewayConfig,
  type LiveProviderValidationResponse,
} from './studio/gatewayClient.ts';
import {
  CATEGORY_PRESETS,
  STUDIO_LOCAL_MEDIA_LIBRARY,
  STYLE_ANCHOR_PRESETS,
  VERIFIED_FAL_VIDEO_MODELS,
} from './studio/presets.ts';
import type {
  ActiveStudioJob,
  CategoryId,
  CopilotMessage,
  CopilotQuickActionId,
  EditorMode,
  EngineStatusMap,
  MediaAsset,
  MediaTabId,
  SceneOverlay,
  StudioProject,
  StudioScene,
  StudioStep,
  VideoGenerationParams,
  VideoModelSpec,
} from './studio/types.ts';
import {
  applyCopilotQuickEdit,
  computeTotalDuration,
  formatTimecode,
  validateProjectForExport,
} from './studio/validators.ts';
import { useRadarV9 } from './hooks/useRadarV9.ts';
import { ControlRoom } from './components/agents/ControlRoom.tsx';
import { directorProduce, directorRetry, directorScript, inspectJob, instructionsHint, interpretBrief } from './studio/enginesClient.ts';
import { applyBrief, type VideoBrief } from './studio/videoBrief.ts';
import { ideaWithTone, purposeForCategory, teamRequest, type DirectorBriefDraft } from './studio/directorMode.ts';
import { readCharacterSelection, toRequestCharacter } from './studio/characterSelection.ts';
import type { TeamRunView } from './components/center/TeamResult.tsx';
import { loadSharedCreatePrefs } from './studio/sharedCreatePrefs.ts';
import { radarFormulasEnabled, skeletonFromReference, withFormulaBlock } from './studio/radarV9Client.ts';

const INITIAL_ENGINE_STATUS: EngineStatusMap = {
  online: false,
  checkedAt: null,
  contractVersion: '2.1.0',
  persistenceEnabled: false,
  m1: { ok: false, label: 'YouTube + yt-dlp' },
  m2: { ok: false, label: 'Multi-LLM', activeProviders: [] },
  m3: { ok: false, label: 'Pexels · Pixabay · Unsplash · Coverr', activeProviders: [] },
  m4: {
    ok: false,
    label: 'JSON2Video / Apiframe / Replicate / HF · FFmpeg Local',
    cloudReady: false,
    ffmpegReady: true,
    falVideoReady: false,
    ttsReady: false,
    activeVideoProviders: [],
  },
};

const DEFAULT_VOICES: VoiceOption[] = [
  { id: 'es-MX-DaliaNeural', name: 'Dalia (Español México · Edge Neural $0)', provider: 'edge_tts' },
  { id: 'es-ES-AlvaroNeural', name: 'Álvaro (Español España · Edge Neural $0)', provider: 'edge_tts' },
  { id: 'es-AR-TomasNeural', name: 'Tomás (Español Argentina · Edge Neural $0)', provider: 'edge_tts' },
  { id: 'en-US-AndrewNeural', name: 'Andrew (Inglés US · Edge Neural $0)', provider: 'edge_tts' },
  { id: 'Microsoft Helena Desktop', name: 'Helena (Español · Windows $0)', provider: 'local_windows' },
  { id: 'Microsoft Zira Desktop', name: 'Zira (Inglés · Windows $0)', provider: 'local_windows' },
  { id: 'Puck', name: 'Puck (Enérgica)', provider: 'gemini' },
  { id: 'Charon', name: 'Charon (Documental)', provider: 'gemini' },
  { id: 'nova', name: 'Nova (OpenAI)', provider: 'openai' },
];

function loadSavedEditorMode(): EditorMode {
  try {
    // Enlace directo a un modo (lo usan la extensión y los accesos directos): ?modo=facil | ?modo=director
    const q = new URLSearchParams(window.location.search).get('modo');
    if (q === 'facil') return 'simple';
    if (q === 'director') return 'pro';
    return window.localStorage.getItem('vf_editor_mode') === 'pro' ? 'pro' : 'simple';
  } catch {
    return 'simple';
  }
}

export default function App() {
  const [gatewayConfig, setGatewayConfig] = useState<GatewayConfig>(() => loadGatewayConfig());
  const [engineStatus, setEngineStatus] = useState<EngineStatusMap>(INITIAL_ENGINE_STATUS);
  const [providerCheck, setProviderCheck] = useState<LiveProviderValidationResponse | null>(null);
  const [checkingProviders, setCheckingProviders] = useState(false);

  const {
    projects,
    project,
    setProject,
    selectProject,
    createNewProject,
    duplicateActiveProject,
    saveActiveProjectNow,
    deleteProject,
    syncFromGateway,
  } = useProjectLibrary(gatewayConfig, engineStatus.online);

  // Radar y ADN Viral (v9): referencias ✓ aprendidas en la extensión, compartidas vía Gateway :8787.
  const radarV9 = useRadarV9(gatewayConfig);

  /** Proyecto con las fórmulas del Radar aplicadas para "2. Cerebro" (concepto/guion) y "3. Fábrica 0" (producción). */
  function projectWithRadarFormulas(base: typeof project): typeof project {
    const block = radarV9.effectivePromptBlock;
    if (!block) return base;
    const firstRef = radarV9.activeRefs[0];
    // Solo para esta petición (no se guarda en el proyecto): si no hay esqueleto propio, se usa el de la 1.ª referencia ✓.
    const radar = base.radar
      ? base.radar.viralSkeleton || !firstRef
        ? base.radar
        : { ...base.radar, viralSkeleton: skeletonFromReference(firstRef) }
      : firstRef
        ? {
            url: firstRef.url,
            kind: 'video' as const,
            title: firstRef.caption.slice(0, 140),
            author: firstRef.author,
            sourceDurationSec: firstRef.durationSec,
            hookFormula: firstRef.dna?.structure || '',
            avgCutSec: Number(firstRef.dna?.cutPaceSec) || 2.5,
            transcriptExcerpt: firstRef.dna?.transcript?.slice(0, 600) || undefined,
            viralSkeleton: skeletonFromReference(firstRef),
            suggestedAngles: [],
            peakMoments: [],
          }
        : base.radar;
    return { ...base, radar, aiInstruction: withFormulaBlock(base.aiInstruction, block) };
  }

  const [editorMode, setEditorMode] = useState<EditorMode>(() => loadSavedEditorMode());
  const [activeStep, setActiveStep] = useState<StudioStep>(2);
  const [activeMediaTab, setActiveMediaTab] = useState<MediaTabId>('video_ai');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [popupModalOpen, setPopupModalOpen] = useState(false);
  const [teamRun, setTeamRun] = useState<TeamRunView | null>(null);
  // En pantallas normales el copiloto empieza plegado: con cuatro columnas no cabía la vista previa.
  const [copilotOpen, setCopilotOpen] = useState(() => window.innerWidth >= 1600);
  const [stockQueryOverride, setStockQueryOverride] = useState<string | undefined>(undefined);
  const [syncedRadarUrl, setSyncedRadarUrl] = useState<string | undefined>(undefined);

  const [pendingPaidAction, setPendingPaidAction] = useState<{
    estimate: ClientCostEstimate;
    run: () => Promise<void>;
  } | null>(null);

  const [videoModels, setVideoModels] = useState<VideoModelSpec[]>(VERIFIED_FAL_VIDEO_MODELS);
  const [availableVoices, setAvailableVoices] = useState<VoiceOption[]>(DEFAULT_VOICES);
  const [activeJobs, setActiveJobs] = useState<ActiveStudioJob[]>([]);

  const [exportProgress, setExportProgress] = useState<{
    active: boolean;
    jobId?: string;
    percent: number;
    statusText: string;
    downloadUrl?: string;
    error?: string;
  }>({ active: false, percent: 0, statusText: '' });

  const [copilotMessages, setCopilotMessages] = useState<CopilotMessage[]>([
    {
      id: 'cp-welcome',
      role: 'assistant',
      text: 'Listo para pulir tu video. Usa los botones de arriba o escríbeme qué escena quieres acortar, acelerar o cambiar.',
    },
  ]);

  const validation = useMemo(() => validateProjectForExport(project), [project]);
  const totalDurationSec = useMemo(() => computeTotalDuration(project.scenes), [project.scenes]);
  const runningJobsCount = useMemo(
    () => activeJobs.filter((j) => j.status === 'queued' || j.status === 'processing').length,
    [activeJobs]
  );

  const {
    activeSceneId,
    setActiveSceneId,
    activeScene,
    activeSceneIndex,
    sceneElapsedSec,
    isPlaying,
    setIsPlaying,
    currentTimeSec,
    setCurrentTimeSec,
    selectSceneAndSeek,
  } = useStudioPlayback(project.scenes, totalDurationSec);

  const showNotice = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setNotice({ text, kind });
  }, []);

  const updateProject = useCallback(
    (patch: Partial<StudioProject>) => {
      setProject((prev) => ({ ...prev, ...patch }));
    },
    [setProject]
  );

  const updateScene = useCallback(
    (sceneId: string, patch: Partial<StudioScene>) => {
      setProject((prev) => ({
        ...prev,
        scriptSource:
          patch.narration !== undefined && prev.scriptSource === 'none'
            ? 'manual_edited'
            : prev.scriptSource,
        scenes: prev.scenes.map((s) => (s.id === sceneId ? { ...s, ...patch } : s)),
      }));
    },
    [setProject]
  );

  useGatewayJobs({
    activeJobs,
    setActiveJobs,
    gatewayConfig,
    activeSceneId,
    onUpdateScene: updateScene,
    onNotice: showNotice,
  });

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4800);
    return () => clearTimeout(t);
  }, [notice]);

  // Cualquier módulo puede pedir cambiar de modo con requestProductMode() (ui/ModeSwitch.tsx).
  useEffect(() => {
    const onMode = (e: Event) => {
      const m = (e as CustomEvent<EditorMode>).detail;
      if (m === 'simple' || m === 'pro') handleEditorModeChange(m);
    };
    window.addEventListener(PRODUCT_MODE_EVENT, onMode);
    return () => window.removeEventListener(PRODUCT_MODE_EVENT, onMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleEditorModeChange(mode: EditorMode) {
    setEditorMode(mode);
    try {
      window.localStorage.setItem('vf_editor_mode', mode);
    } catch {
      // ignore storage errors
    }
  }

  function requestPaidConfirmation(estimate: ClientCostEstimate, run: () => Promise<void>) {
    if (!estimate.isPaid) {
      void run();
      return;
    }
    setPendingPaidAction({ estimate, run });
  }

  async function hydrateFromGateway(cfg: GatewayConfig) {
    const status = await checkGatewayHealth(cfg);
    setEngineStatus(status);

    const effectiveCfg: GatewayConfig =
      status.resolvedBaseUrl && status.resolvedBaseUrl !== cfg.baseUrl
        ? { ...cfg, baseUrl: status.resolvedBaseUrl }
        : cfg;

    if (effectiveCfg.baseUrl !== cfg.baseUrl) {
      setGatewayConfig(effectiveCfg);
      saveGatewayConfig(effectiveCfg);
    }

    if (!status.online || status.authOk === false) return status;

    const [modelsRes, voicesRes, jobsRes] = await Promise.allSettled([
      listVideoModelsM4(effectiveCfg),
      listVoicesM4(effectiveCfg),
      listRenderJobsM4(effectiveCfg),
      syncFromGateway(effectiveCfg),
    ]);

    if (modelsRes.status === 'fulfilled' && modelsRes.value.length > 0) {
      setVideoModels(modelsRes.value);
    }
    if (voicesRes.status === 'fulfilled' && voicesRes.value.length > 0) {
      setAvailableVoices(voicesRes.value);
    }
    if (jobsRes.status === 'fulfilled' && jobsRes.value.length > 0) {
      setActiveJobs((prev) => {
        const prevMap = new Map(prev.map((j) => [j.id, j]));
        return jobsRes.value.map((j) => ({
          ...j,
          sceneId: prevMap.get(j.id)?.sceneId,
        }));
      });
    }
    return status;
  }

  function announceGatewayStatus(st: EngineStatusMap) {
    if (!st.online) {
      showNotice(
        st.connectionError || 'Gateway local :8787 sin respuesta.',
        'error'
      );
      return;
    }
    if (st.authOk === false) {
      showNotice(
        st.authError || 'Token Bearer rechazado (401). Verifica LICENSE_TOKENS en .env.',
        'error'
      );
      return;
    }
    const planLabel = st.plan ? ` · Plan ${st.plan.toUpperCase()}` : '';
    const creditsLabel =
      typeof st.creditsRemaining === 'number' ? ` · ${st.creditsRemaining} cr` : '';
    showNotice(
      `Gateway :8787 conectado (v${st.contractVersion || '2.1.0'}${planLabel}${creditsLabel})`,
      'info'
    );
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const radarFromExtension = params.get('radar');
    void hydrateFromGateway(gatewayConfig);
    if (radarFromExtension) {
      setSyncedRadarUrl(radarFromExtension);
      setActiveStep(1);
      showNotice(`URL recibida desde extensión/bridge: ${radarFromExtension}`);
    }

    function handleExtensionMessage(ev: MessageEvent) {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.source !== 'viral-factory-extension') return;
      if (ev.data.type === 'VF_STUDIO_SYNC_RADAR' && ev.data.payload?.url) {
        const nextUrl = String(ev.data.payload.url).trim();
        if (/^https?:\/\//i.test(nextUrl)) {
          setSyncedRadarUrl(nextUrl);
          setActiveStep(1);
          showNotice(`Feed sincronizado en vivo: ${nextUrl}`);
        }
      } else if (ev.data.type === 'VF_STUDIO_SYNC_CONFIG' && ev.data.payload?.gatewayUrl) {
        // Configuración (dirección + token) que envía la extensión al Studio que lleva dentro. Solo se acepta si viene de
        // la ventana que contiene a este Studio y es una página de extensión, y si la dirección es local o HTTPS:
        // así ninguna web puede desviar el token a otro servidor.
        const fromParentExtension =
          window.parent !== window && ev.source === window.parent && /^chrome-extension:\/\//.test(String(ev.origin || ''));
        if (!fromParentExtension) return;
        const nextBase = String(ev.data.payload.gatewayUrl).trim().replace(/\/+$/, '');
        if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/i.test(nextBase)) return;
        const current = loadGatewayConfig();
        const nextToken = normalizeLicenseToken(ev.data.payload?.token) || current.token;
        if (nextBase !== current.baseUrl || nextToken !== current.token) {
          const updatedCfg = { baseUrl: nextBase, token: nextToken };
          setGatewayConfig(updatedCfg);
          saveGatewayConfig(updatedCfg);
          void hydrateFromGateway(updatedCfg);
          showNotice('Conexión con el Gateway recibida desde la extensión.');
        }
      }
    }

    window.addEventListener('message', handleExtensionMessage);
    return () => window.removeEventListener('message', handleExtensionMessage);
    // Run initial auto-discovery once on mount; explicit user changes call hydrateFromGateway directly
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleValidateProvidersLive() {
    setCheckingProviders(true);
    try {
      const result = await validateProvidersLive(gatewayConfig);
      setProviderCheck(result);
      showNotice(
        `Llaves verificadas: ${result.summary.healthy} activas de ${result.summary.totalConfigured} configuradas.`,
        result.summary.failed > 0 ? 'error' : 'info'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sin conexión';
      const isAuth = /401|token|licencia|bearer/i.test(msg);
      showNotice(
        isAuth
          ? `Error de llave del Gateway (401): verifica el Token Bearer en el panel Gateway :8787 (${msg}).`
          : `Conecta primero tu Gateway local en :8787 para verificar las llaves reales (${msg}).`,
        'error'
      );
    } finally {
      setCheckingProviders(false);
    }
  }

  function handleCategorySelect(categoryId: CategoryId) {
    const preset = CATEGORY_PRESETS.find((c) => c.id === categoryId);
    if (!preset) return;
    setProject((prev) => ({
      ...prev,
      category: preset.id,
      aspect: preset.defaultAspect,
      styleAnchorId: preset.defaultStyleAnchorId,
      subtitleStyle: preset.defaultSubtitleStyle,
      aiInstruction: preset.defaultAiInstruction,
      ctaScreenText: preset.defaultCta,
    }));
    showNotice(`Plantilla "${preset.label}" aplicada (${preset.defaultAspect})`);
  }

  function getResolvedStyleAnchorPrompt(): string {
    if (project.customStyleAnchor.trim()) return project.customStyleAnchor.trim();
    return (
      STYLE_ANCHOR_PRESETS.find((s) => s.id === project.styleAnchorId)?.promptSuffix ||
      STYLE_ANCHOR_PRESETS[0].promptSuffix
    );
  }

  async function handleRunRadar(url: string) {
    if (!url.trim()) return;
    setBusyAction('radar');
    try {
      const radar = await ingestRadarUrl(gatewayConfig, url.trim());
      updateProject({ radar });
      showNotice(
        `Radar M1 completado (${formatTimecode(radar.sourceDurationSec)} analizados sin recorte). Listo para pasar a M2.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error de red';
      showNotice(
        `Conecta tu Gateway local en http://localhost:8787 para escanear URLs reales (${msg}).`,
        'error'
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateConceptPipeline(advanceToStep2 = false) {
    setBusyAction('script');
    try {
      const result = await generateConceptAndScenesPipeline(gatewayConfig, projectWithRadarFormulas(project));
      setProject((prev) => ({
        ...prev,
        title: result.conceptTitle || prev.title,
        ctaScreenText: result.ctaScreenText || prev.ctaScreenText,
        scriptSource: 'm2',
        scenes: result.scenes,
      }));
      setActiveSceneId(result.scenes[0].id);
      setCurrentTimeSec(0);
      if (advanceToStep2) setActiveStep(2);
      showNotice(
        `M2 generó ${result.scenes.length} escenas (${result.provider}). Buscando clips MP4 reales en M3...`
      );

      // Await M3 B-roll assignment so dynamic MP4 clips replace placeholder stills before proceeding
      const searches = await Promise.allSettled(
        result.scenes.map(async (sc) => {
          const query = sc.smartStockQuery || sc.visualPrompt;
          const vidRes = await searchMediaM3(gatewayConfig, query, 'video', project.aspect).catch(() => ({
            items: [] as MediaAsset[],
          }));
          if (vidRes.items.length > 0) return vidRes.items;
          const imgRes = await searchMediaM3(gatewayConfig, query, 'image', project.aspect).catch(() => ({
            items: [] as MediaAsset[],
          }));
          return imgRes.items;
        })
      );

      const usedUrls = new Set<string>();
      const patchById = new Map<string, { url: string; kind: 'video' | 'image'; source: string }>();
      let videoClipsAssigned = 0;
      searches.forEach((res, idx) => {
        if (res.status !== 'fulfilled' || res.value.length === 0) return;
        const scene = result.scenes[idx];
        const picked = res.value.find((it) => !usedUrls.has(it.url)) || res.value[0];
        if (picked?.url) {
          usedUrls.add(picked.url);
          const kind = picked.kind === 'video' ? 'video' : 'image';
          if (kind === 'video') videoClipsAssigned++;
          patchById.set(scene.id, {
            url: picked.url,
            kind,
            source: `M3 · ${picked.source}`,
          });
        }
      });

      if (patchById.size > 0) {
        setProject((prev) => ({
          ...prev,
          scenes: prev.scenes.map((sc) => {
            const hit = patchById.get(sc.id);
            return hit
              ? { ...sc, mediaUrl: hit.url, mediaKind: hit.kind, mediaSource: hit.source }
              : sc;
          }),
        }));
        showNotice(
          `Listo: ${result.scenes.length} escenas (${result.provider}) · ${videoClipsAssigned} clips MP4 y ${patchById.size - videoClipsAssigned} visuales M3 asignados.`
        );
      } else {
        showNotice(
          `Concepto y ${result.scenes.length} escenas generadas por M2 (${result.provider}).`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sin conexión';
      showNotice(
        `No se pudo generar el guion con M2 en :8787 (${msg}). Nunca se usan plantillas de relleno.`,
        'error'
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function pollExportToFinalUrl(jobId: string, initialDownloadUrl?: string) {
    if (initialDownloadUrl) {
      const finalUrl = initialDownloadUrl.startsWith('http')
        ? initialDownloadUrl
        : `${gatewayConfig.baseUrl}${initialDownloadUrl}`;
      setExportProgress({
        active: false,
        jobId,
        percent: 100,
        statusText: 'Exportación MP4 completada',
        downloadUrl: finalUrl,
      });
      return;
    }

    // El Gateway corta solo lo que se queda parado, así que aquí se espera a que termine (hasta 70 min). Un corte de red breve no cuenta.
    const giveUpAt = Date.now() + 70 * 60_000;
    let misses = 0;
    for (let attempt = 0; Date.now() < giveUpAt; attempt++) {
      await new Promise((r) => setTimeout(r, attempt < 60 ? 1500 : 3000));
      const st = await pollRenderJob(gatewayConfig, jobId).catch((err: unknown) => { if (++misses >= 8) throw err; return null; });
      if (!st) continue;
      misses = 0;
      if (st.status === 'completed') {
        const finalUrl = st.downloadUrl?.startsWith('http')
          ? st.downloadUrl
          : st.downloadUrl
            ? `${gatewayConfig.baseUrl}${st.downloadUrl}`
            : undefined;
        setExportProgress({
          active: false,
          jobId,
          percent: 100,
          statusText: 'Exportación MP4 completada',
          downloadUrl: finalUrl,
        });
        return;
      }
      if (st.status === 'failed' || st.status === 'cancelled') {
        throw new Error(st.error || 'Renderizado detenido');
      }
      setExportProgress({
        active: true,
        jobId,
        percent: Math.min(95, st.progress || 50 + attempt * 3),
        statusText: 'Procesando escenas, subtítulos y mezcla de audio...',
      });
    }
    setExportProgress({
      active: false,
      jobId,
      percent: 95,
      statusText: 'Trabajo sigue en progreso en tu Gateway :8787',
    });
  }

  /** Sigue un vídeo hecho por el equipo de agentes: si falla, prueba la ruta de respaldo; al terminar, el Inspector lo revisa y corrige una vez. */
  async function followTeamProduction(firstJobId: string, firstAttempt: number): Promise<{ jobId: string; note: string; inspection?: TeamRunView['inspection'] }> {
    let jobId = firstJobId;
    let attempt = firstAttempt;
    for (;;) {
      try {
        await pollExportToFinalUrl(jobId);
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/cancel|detenido/i.test(msg)) throw err;
        const next = await directorRetry(gatewayConfig, jobId, undefined, attempt).catch(() => null);
        if (!next) throw err;
        jobId = next.jobId; attempt = next.attempt;
      }
    }
    const report = await inspectJob(gatewayConfig, jobId).catch(() => null);
    if (!report) return { jobId, note: 'El Inspector no estaba disponible.' };
    const fixable = !report.passed && report.issues.some((i) => i.fix !== 'none');
    if (!fixable || !loadSharedCreatePrefs().autoFix) return { jobId, inspection: report, note: report.passed ? 'El Inspector lo dio por bueno.' : 'El Inspector encontró avisos: están en el informe.' };
    try {
      const fixed = await directorRetry(gatewayConfig, jobId, undefined, attempt);
      await pollExportToFinalUrl(fixed.jobId);
      const second = await inspectJob(gatewayConfig, fixed.jobId).catch(() => undefined);
      return { jobId: fixed.jobId, inspection: second, note: 'El Inspector corrigió las escenas con problemas.' };
    } catch {
      await pollExportToFinalUrl(jobId); // la corrección no salió: se queda el vídeo que ya estaba terminado
      return { jobId, inspection: report, note: 'El Inspector no pudo corregirlo: te queda la primera versión.' };
    }
  }

  async function handleWriteScript(idea: string): Promise<string | null> {
    setBusyAction('script');
    try {
      const r = await directorScript(gatewayConfig, ideaWithTone(idea, project), purposeForCategory(project.category), project.targetDurationSec || 55, { useRadarFormulas: radarFormulasEnabled() });
      showNotice(r.source === 'ia' ? 'Guion escrito. Revísalo y pulsa «Crear vídeo».' : 'No hay IA de texto ahora mismo: te dejo una plantilla para completar.', r.source === 'ia' ? 'info' : 'error');
      return r.text;
    } catch (err) {
      showNotice(`No se pudo escribir el guion: ${err instanceof Error ? err.message : 'sin conexión'}`, 'error');
      return null;
    } finally {
      setBusyAction(null);
    }
  }

  /** «Crear vídeo»: el mismo equipo y la misma ruta que el Modo fácil, con los ajustes de este proyecto. */
  async function handleCreateWithTeam(draft: DirectorBriefDraft) {
    setBusyAction('produce_auto');
    setActiveStep(5);
    setTeamRun(null);
    const progress = (percent: number, statusText: string, jobId?: string) => setExportProgress({ active: true, percent, statusText, jobId });
    const writeFrom = async (idea: string, sec?: number): Promise<string> => {
      progress(5, 'Escribiendo el guion…');
      const r = await directorScript(gatewayConfig, ideaWithTone(idea, project), purposeForCategory(project.category), sec || project.targetDurationSec || 55, { useRadarFormulas: radarFormulasEnabled() });
      if (r.source !== 'ia') throw new Error('Ahora mismo no hay ninguna IA de texto disponible para escribir el guion. Pega tu propio texto en «Tengo el guion».');
      return r.text;
    };
    const ask = (script: string, brief?: VideoBrief) => {
      const prefs = loadSharedCreatePrefs();
      const req = teamRequest(project, script, { useAgents: prefs.useAgents, socialFinish: prefs.socialFinish, character: toRequestCharacter(readCharacterSelection()) }, {
        ctas: [...CATEGORY_PRESETS.map((c) => c.defaultCta), 'Guarda este flujo para tu próximo video.'],
        handles: ['@creadorstudio'],
      });
      return directorProduce(gatewayConfig, brief ? { ...applyBrief(req, brief), purpose: brief.purpose } : req);
    };
    try {
      const brief = draft.kind === 'brief' ? draft.brief : undefined;
      let title = brief?.title;
      let script = draft.kind === 'idea' ? await writeFrom(draft.text) : draft.text;
      progress(10, 'El equipo está planificando las escenas…');
      const run = await ask(script, brief).catch(async (err) => {
        // Se pegaron órdenes («hazme un vídeo sobre…») en lugar del texto a decir: se siguen; si no se pueden separar, se escribe el guion a partir de ellas.
        const hint = instructionsHint(err);
        if (!hint) throw err;
        const read = draft.kind === 'script' ? await interpretBrief(gatewayConfig, draft.text, purposeForCategory(project.category)).catch(() => null) : null;
        if (read) { title = read.title; return ask(script, read); }
        script = await writeFrom(hint.idea || draft.text, hint.durationSec);
        return ask(script);
      });
      progress(15, 'El equipo está produciendo tu vídeo…', run.jobId);
      setTeamRun({ jobId: run.jobId, agents: run.agents, agentsRun: run.agentsRun });
      const done = await followTeamProduction(run.jobId, run.attempt);
      setTeamRun({ jobId: done.jobId, agents: run.agents, agentsRun: run.agentsRun, inspection: done.inspection });
      // El vídeo ya está: si no se pueden traer sus escenas al editor, no es un fallo de producción.
      const tl = await fetchProducedScenes(gatewayConfig, done.jobId).catch(() => null);
      if (tl?.scenes.length) {
        setProject((prev) => ({
          ...prev,
          title: title || script.trim().split(/[.!?…\n]/)[0].trim().slice(0, 80) || prev.title,
          scriptSource: 'm2',
          scenes: tl.scenes,
          audio: tl.voiceAudioUrl
            ? { ...prev.audio, voiceAudioUrl: tl.voiceAudioUrl, voicePreviewUrl: tl.voiceAudioUrl.startsWith('http') ? tl.voiceAudioUrl : `${gatewayConfig.baseUrl}${tl.voiceAudioUrl}`, voiceDurationSec: tl.totalDurationSec, voiceWords: undefined }
            : prev.audio,
        }));
        setActiveSceneId(tl.scenes[0].id);
        setCurrentTimeSec(0);
      }
      showNotice(`Vídeo listo. ${done.note}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sin conexión';
      setExportProgress({ active: false, percent: 0, statusText: 'No se pudo crear el vídeo', error: msg });
      showNotice(`No se pudo crear el vídeo: ${msg}`, 'error');
    } finally {
      setBusyAction(null);
    }
  }

  async function executeGenerateAiVideo(params: VideoGenerationParams) {
    if (!activeScene) return;
    setBusyAction('video_ai');
    try {
      const job = await submitAiVideoJobM4(gatewayConfig, {
        ...params,
        styleAnchor: getResolvedStyleAnchorPrompt(),
        aspectRatio: project.aspect,
        sceneId: activeScene.id,
        projectId: project.id,
      });
      setActiveJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      if (job.status === 'completed' && job.outputUrl) {
        updateScene(activeScene.id, {
          mediaUrl: job.outputUrl,
          mediaKind: 'video',
          mediaSource: `Video IA · ${job.provider}`,
        });
        showNotice(`Clip MP4 generado y aplicado a Escena ${activeSceneIndex + 1}`);
      } else {
        showNotice(`Clip de Video IA en cola (${job.provider} · ${job.model}). Se aplicará automáticamente al finalizar.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error';
      showNotice(
        `No se pudo iniciar Video IA (${msg}). Revisa tu Gateway :8787 (JSON2Video, Apiframe, Replicate, HuggingFace o FFmpeg).`,
        'error'
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateAiVideo(params: VideoGenerationParams) {
    const estimate = estimateClientActionCost({
      action: 'video_generation',
      provider: params.provider,
      model: params.model,
      durationSec: params.durationSec,
    });
    // Si la persona confirma el coste, la aprobación viaja con la petición; el Gateway vuelve a comprobarla (y además exige
    // VF_ALLOW_PAID_VIDEO_ENGINES=1). Tope = estimado + 20 % de margen.
    const approved = estimate.isPaid
      ? { ...params, costApproval: { provider: (params.provider && params.provider !== 'auto' ? params.provider : params.model.split('/')[0] || 'json2video').toLowerCase(), maxUsd: Math.max(0.01, Math.ceil(estimate.estimatedUsd * 1.2 * 100) / 100) } }
      : params;
    requestPaidConfirmation(estimate, () => executeGenerateAiVideo(approved));
  }

  async function handleGenerateFalVisual(promptText: string) {
    if (!activeScene) return;
    setBusyAction('fal');
    try {
      const { smartQuery, asset } = await findAutoVisualAssetM3(
        gatewayConfig,
        promptText || activeScene.smartStockQuery || activeScene.visualPrompt,
        project.aspect
      );
      if (asset) {
        updateScene(activeScene.id, {
          mediaUrl: asset.url,
          mediaKind: asset.kind === 'video' ? 'video' : 'image',
          mediaSource: `M3 · ${asset.source}`,
          smartStockQuery: smartQuery || activeScene.smartStockQuery,
        });
        showNotice(`Visual "${asset.title}" (${asset.source}) aplicado a Escena ${activeSceneIndex + 1}`);
        return;
      }
      const fallback = STUDIO_LOCAL_MEDIA_LIBRARY[activeSceneIndex % STUDIO_LOCAL_MEDIA_LIBRARY.length];
      updateScene(activeScene.id, {
        mediaUrl: fallback.url,
        mediaKind: 'image',
        mediaSource: fallback.source,
      });
      showNotice(`No hubo coincidencias M3 para "${smartQuery}"; se aplicó visual del estudio.`);
    } catch {
      const fallback = STUDIO_LOCAL_MEDIA_LIBRARY[activeSceneIndex % STUDIO_LOCAL_MEDIA_LIBRARY.length];
      updateScene(activeScene.id, {
        mediaUrl: fallback.url,
        mediaKind: 'image',
        mediaSource: fallback.source,
      });
      showNotice(
        `Visual del estudio aplicado a Escena ${activeSceneIndex + 1} (conecta :8787 para stock HD M3 en vivo).`
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function executeSynthesizeVoice() {
    const validScenes = project.scenes
      .filter((s) => s.narration.trim().length > 0)
      .map((s) => ({ id: s.id, narration: s.narration.trim() }));
    if (validScenes.length === 0) {
      showNotice('Escribe al menos una frase en el guion antes de sintetizar la voz.', 'error');
      return;
    }

    setBusyAction('tts');
    try {
      const res = await synthesizeScenesVoiceM4(gatewayConfig, {
        scenes: validScenes,
        provider:
          (project.audio.voiceProvider as
            | 'auto'
            | 'edge_tts'
            | 'local_windows'
            | 'gemini'
            | 'openai'
            | 'elevenlabs') || 'auto',
        voiceId: project.audio.voiceId,
        projectId: project.id,
      });

      const timingById = new Map(res.sceneTimings.map((t) => [t.id, t]));
      setProject((prev) => ({
        ...prev,
        scenes: prev.scenes.map((s) => {
          const t = timingById.get(s.id);
          return t ? { ...s, durationSec: t.durationSec } : s;
        }),
        audio: {
          ...prev.audio,
          voiceProvider: res.provider,
          voiceAudioUrl: res.audioUrl,
          voicePreviewUrl: res.previewUrl,
          voiceDurationSec: res.totalDurationSec,
          voiceWords: res.words,
        },
      }));
      showNotice(
        `Voz sincronizada por escena con ${res.provider} (${res.totalDurationSec.toFixed(1)}s exactos). Dale a Reproducir.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sin conexión';
      showNotice(
        `No se pudo sintetizar voz TTS en :8787 (${msg}). Usa Edge TTS Neural ($0), Voz Local Windows (Helena/Zira) o configura Gemini / OpenAI en .env.`,
        'error'
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSynthesizeVoice() {
    const fullNarration = project.scenes
      .map((s) => s.narration.trim())
      .filter(Boolean)
      .join(' ');
    if (!fullNarration) {
      showNotice('Escribe al menos una frase en el guion antes de sintetizar la voz.', 'error');
      return;
    }
    const ttsPaidActive = availableVoices.some(
      (v) => v.provider === 'elevenlabs' || v.provider === 'openai'
    );
    const estimate = estimateClientActionCost({
      action: 'tts',
      provider: project.audio.voiceProvider,
      textChars: fullNarration.length,
      ttsPaidActive: project.audio.voiceProvider === 'elevenlabs' || project.audio.voiceProvider === 'openai' ? ttsPaidActive : false,
    });
    requestPaidConfirmation(estimate, executeSynthesizeVoice);
  }

  async function executeStartExport() {
    setExportProgress({
      active: true,
      percent: 15,
      statusText: 'Enviando proyecto validado al motor M4 (:8787)...',
    });

    try {
      // Nube sin llaves configuradas → exportación local gratis (evita el error de Shotstack).
      const mode = project.renderMode === 'cloud' && !engineStatus.m4.cloudReady ? 'ffmpeg_local' : project.renderMode;
      const job = await startStudioExportJob(gatewayConfig, project, mode);
      setExportProgress({
        active: true,
        jobId: job.jobId,
        percent: 45,
        statusText: `Renderizando vía ${job.target === 'cloud' ? 'Nube (Shotstack/Cloudinary)' : 'FFmpeg Local Gratis'}...`,
      });
      await pollExportToFinalUrl(job.jobId, job.downloadUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sin conexión';
      setExportProgress({
        active: false,
        percent: 0,
        statusText: 'Exportación detenida',
        error: /fetch|conexi|network|ECONNREFUSED|Sin conexión|Failed/i.test(msg)
          ? `No hay conexión con el Gateway (:8787). Ábrelo con «Encender Viral Factory.bat». Detalle: ${msg}`
          : `No se pudo exportar: ${msg}`,
      });
    }
  }

  async function handleStartExport() {
    const check = validateProjectForExport(project);
    if (!check.ok) {
      setActiveStep(5);
      showNotice(check.issues[0].message, 'error');
      return;
    }
    const estimate = estimateClientActionCost({
      action: 'composition_export',
      durationSec: check.totalDurationSec,
      renderMode: project.renderMode,
      cloudReady: engineStatus.m4.cloudReady,
    });
    requestPaidConfirmation(estimate, executeStartExport);
  }

  async function handleCancelJob(jobId: string) {
    try {
      await cancelRenderJobM4(gatewayConfig, jobId);
      setActiveJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, status: 'cancelled' } : j))
      );
      if (exportProgress.jobId === jobId) {
        setExportProgress({
          active: false,
          percent: 0,
          statusText: 'Exportación cancelada (créditos devueltos)',
        });
      }
      showNotice('Trabajo cancelado y créditos reembolsados.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error';
      showNotice(`No se pudo cancelar el trabajo: ${msg}`, 'error');
    }
  }

  async function handleSearchStockM3(
    query: string,
    kind: 'image' | 'video' | 'gif' | 'audio'
  ): Promise<MediaAsset[]> {
    setBusyAction('stock');
    try {
      const res = await searchMediaM3(gatewayConfig, query, kind, project.aspect);
      showNotice(`M3 buscó "${res.smartQuery}" · ${res.items.length} resultados`);
      return res.items;
    } catch {
      showNotice(
        'Gateway :8787 desconectado: mostrando visuales locales del estudio.',
        'info'
      );
      return kind === 'gif' ? [] : STUDIO_LOCAL_MEDIA_LIBRARY;
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUploadFile(file: File) {
    if (!activeScene) return;
    const localObjectUrl = URL.createObjectURL(file);
    const kind = file.type.startsWith('video/')
      ? 'video'
      : file.type.startsWith('audio/')
        ? 'audio'
        : 'image';

    if (kind === 'audio') {
      updateProject({
        audio: { ...project.audio, musicTrackTitle: file.name, musicTrackUrl: localObjectUrl },
      });
    } else {
      updateScene(activeScene.id, {
        mediaUrl: localObjectUrl,
        mediaKind: kind,
        mediaSource: 'Archivo propio',
      });
    }

    if (engineStatus.online) {
      try {
        const uploaded = await uploadLocalMediaM3(gatewayConfig, file);
        if (uploaded.kind === 'audio') {
          updateProject({
            audio: { ...project.audio, musicTrackTitle: file.name, musicTrackUrl: uploaded.url },
          });
        } else {
          updateScene(activeScene.id, {
            mediaUrl: uploaded.url,
            mediaKind: uploaded.kind === 'video' ? 'video' : 'image',
            mediaSource: 'Subido al Gateway',
          });
        }
        showNotice(`Archivo "${file.name}" subido al Gateway :8787`);
        return;
      } catch {
        // Keep local object URL for live editing
      }
    }
    showNotice(`Archivo "${file.name}" cargado en Escena ${activeSceneIndex + 1}`);
  }

  function handleAddScene() {
    const idx = project.scenes.length;
    const fallbackAsset = STUDIO_LOCAL_MEDIA_LIBRARY[idx % STUDIO_LOCAL_MEDIA_LIBRARY.length];
    const newScene: StudioScene = {
      id: `sc-${Date.now()}`,
      order: idx + 1,
      title: `Escena ${idx + 1}`,
      narrativeGoal: 'Desarrollo · Profundizar argumento con corte visual',
      narration: 'Describe aquí la idea clave de esta escena con lenguaje directo.',
      visualPrompt: 'estudio creador luces oscuras',
      smartStockQuery: 'creator studio dark',
      videoMotionPrompt: 'Slow smooth camera pan across dark creator desk',
      durationSec: 3.5,
      mediaKind: 'image',
      mediaUrl: fallbackAsset.url,
      mediaSource: fallbackAsset.source,
      motion: idx % 2 === 0 ? 'zoom_in' : 'pan_right',
      sfxTag: 'whoosh',
      overlay: null,
    };
    setProject((prev) => ({ ...prev, scenes: [...prev.scenes, newScene] }));
    setActiveSceneId(newScene.id);
    showNotice(`Escena ${idx + 1} añadida a la línea de tiempo`);
  }

  function handleDeleteScene(sceneId: string) {
    if (project.scenes.length <= 1) return;
    setProject((prev) => {
      const next = prev.scenes
        .filter((s) => s.id !== sceneId)
        .map((s, idx) => ({ ...s, order: idx + 1 }));
      return { ...prev, scenes: next };
    });
  }

  function handleMoveScene(sceneId: string, direction: -1 | 1) {
    setProject((prev) => {
      const idx = prev.scenes.findIndex((s) => s.id === sceneId);
      const target = idx + direction;
      if (idx < 0 || target < 0 || target >= prev.scenes.length) return prev;
      const copy = [...prev.scenes];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return { ...prev, scenes: copy.map((s, i) => ({ ...s, order: i + 1 })) };
    });
  }

  function handleAdjustSceneDuration(sceneId: string, deltaSec: number) {
    setProject((prev) => ({
      ...prev,
      scenes: prev.scenes.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              durationSec: Math.max(1, Math.min(60, Number((s.durationSec + deltaSec).toFixed(1)))),
            }
          : s
      ),
    }));
  }

  function handleCopilotQuickAction(actionId: CopilotQuickActionId) {
    const styleIds = STYLE_ANCHOR_PRESETS.map((s) => s.id);
    const { project: updated, summary } = applyCopilotQuickEdit(project, actionId, styleIds);
    setProject(updated);
    setCopilotMessages((prev) => [
      ...prev,
      {
        id: `cp-${Date.now()}`,
        role: 'assistant',
        text: 'Ajuste ejecutado directamente sobre tus escenas.',
        appliedSummary: summary,
      },
    ]);
  }

  function handleCopilotPrompt(text: string) {
    const lower = text.toLowerCase();
    const userMsg: CopilotMessage = { id: `u-${Date.now()}`, role: 'user', text };

    let action: CopilotQuickActionId = 'faster_pace';
    if (lower.includes('intro') || lower.includes('corta')) action = 'shorten_intro';
    else if (lower.includes('estilo') || lower.includes('anime') || lower.includes('cine'))
      action = 'change_style';
    else if (lower.includes('gancho') || lower.includes('hook') || lower.includes('intensa'))
      action = 'stronger_hook';
    else if (lower.includes('sfx') || lower.includes('sonido') || lower.includes('audio'))
      action = 'add_sfx_cuts';

    const styleIds = STYLE_ANCHOR_PRESETS.map((s) => s.id);
    const { project: updated, summary } = applyCopilotQuickEdit(project, action, styleIds);
    setProject(updated);
    setCopilotMessages((prev) => [
      ...prev,
      userMsg,
      {
        id: `a-${Date.now() + 1}`,
        role: 'assistant',
        text: 'He aplicado tu indicación manteniendo la coherencia visual y el límite de 5 minutos.',
        appliedSummary: summary,
      },
    ]);
  }

  return (
    <div className="h-screen w-full overflow-hidden text-vf-text flex flex-col">
      <TopBar
        projects={projects}
        activeProjectId={project.id}
        projectTitle={project.title}
        onTitleChange={(title) => updateProject({ title })}
        onSelectProject={(id) => {
          selectProject(id);
          setCurrentTimeSec(0);
          setIsPlaying(false);
          showNotice('Proyecto abierto desde tu biblioteca.');
        }}
        onCreateProject={() => {
          const fresh = createNewProject();
          setCurrentTimeSec(0);
          setIsPlaying(false);
          showNotice(`Proyecto "${fresh.title}" creado.`);
        }}
        onDuplicateProject={() => {
          const copy = duplicateActiveProject();
          setCurrentTimeSec(0);
          showNotice(`Proyecto duplicado: "${copy.title}"`);
        }}
        onSaveProjectNow={() => {
          void saveActiveProjectNow().then(({ syncedGateway }) => {
            showNotice(
              syncedGateway
                ? 'Proyecto guardado en navegador y sincronizado con Gateway :8787.'
                : 'Proyecto guardado en tu biblioteca local.'
            );
          });
        }}
        onDeleteProject={(id) => {
          deleteProject(id);
          showNotice('Proyecto eliminado de la biblioteca.');
        }}
        activeStep={activeStep}
        onStepChange={setActiveStep}
        editorMode={editorMode}
        onEditorModeChange={handleEditorModeChange}
        activeJobsCount={runningJobsCount}
        onFocusJobs={() => setActiveMediaTab('video_ai')}
        gatewayOnline={engineStatus.online}
        canExport={validation.ok}
        onOpenPopupPreview={() => setPopupModalOpen(true)}
        onQuickExport={() => setActiveStep(5)}
      />

      {notice && (
        <div
          role="status"
          className={`fixed top-[60px] left-1/2 -translate-x-1/2 z-40 px-3.5 py-2 rounded-md border text-vf-sm font-medium shadow-xl ${
            notice.kind === 'error'
              ? 'bg-vf-danger/15 border-vf-danger/45 text-vf-danger'
              : 'bg-vf-panel border-vf-accent/35 text-vf-text'
          }`}
        >
          {notice.text}
        </div>
      )}

      {editorMode === 'simple' ? (
        // MODO FÁCIL: una sola vista enfocada. Usa el mismo director, Gateway y biblioteca que el Modo director.
        <div className="flex-1 min-h-0">
          <EasyCreatePanel embedded onAdvanced={() => handleEditorModeChange('pro')} />
        </div>
      ) : (<>
      <main className="flex-1 flex min-h-0 overflow-hidden">
        <LeftResourcesPanel
          project={project}
          editorMode={editorMode}
          activeScene={activeScene}
          activeTab={activeMediaTab}
          onTabChange={setActiveMediaTab}
          onCategorySelect={handleCategorySelect}
          onStyleAnchorChange={(styleAnchorId) => updateProject({ styleAnchorId })}
          onApplyMediaToActiveScene={(asset) => {
            if (!activeScene) return;
            updateScene(activeScene.id, {
              mediaUrl: asset.url,
              mediaKind: asset.kind === 'video' ? 'video' : 'image',
              mediaSource: asset.source,
            });
            showNotice(`Visual "${asset.title}" asignado a Escena ${activeSceneIndex + 1}`);
          }}
          onApplyOverlayToActiveScene={(overlay: SceneOverlay | null) => {
            if (!activeScene) return;
            updateScene(activeScene.id, { overlay });
            showNotice(overlay ? `Overlay "${overlay.label}" añadido` : 'Overlay eliminado de la escena');
          }}
          onApplySfxToActiveScene={(sfxTag) => {
            if (!activeScene) return;
            updateScene(activeScene.id, { sfxTag });
            showNotice(`SFX "${sfxTag.toUpperCase()}" aplicado en Escena ${activeSceneIndex + 1}`);
          }}
          onApplyMusicTrack={(musicTrackTitle, musicTrackUrl) =>
            updateProject({ audio: { ...project.audio, musicTrackTitle, musicTrackUrl } })
          }
          onGenerateAiVideo={handleGenerateAiVideo}
          onGenerateFalVisual={handleGenerateFalVisual}
          onSearchStockM3={handleSearchStockM3}
          onUploadFile={handleUploadFile}
          videoModels={videoModels}
          activeJobs={activeJobs}
          onCancelJob={handleCancelJob}
          onApplyJobOutputToScene={(job) => {
            if (!activeScene || !job.outputUrl) return;
            const isVideo = job.kind === 'video_generation';
            updateScene(activeScene.id, {
              mediaUrl: job.outputUrl,
              mediaKind: isVideo ? 'video' : 'image',
              mediaSource: isVideo ? `Video IA · ${job.provider}` : `Img IA · ${job.provider}`,
            });
            showNotice(`Resultado "${job.label}" aplicado a Escena ${activeSceneIndex + 1}`);
          }}
          stockQueryOverride={stockQueryOverride}
          busyAction={busyAction}
          gatewayConfig={gatewayConfig}
          engineStatus={engineStatus}
          providerCheck={providerCheck}
          checkingProviders={checkingProviders}
          onSaveGatewayConfig={(cfg) => {
            const cleanCfg: GatewayConfig = {
              baseUrl: cfg.baseUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:8787',
              token: cfg.token.trim(),
            };
            setGatewayConfig(cleanCfg);
            saveGatewayConfig(cleanCfg);
            try {
              window.localStorage.setItem('vf_gateway_autoconnect', 'true');
            } catch {
              // ignore storage errors
            }
            void hydrateFromGateway(cleanCfg).then(announceGatewayStatus);
          }}
          onRefreshHealth={() => {
            void hydrateFromGateway(gatewayConfig).then(announceGatewayStatus);
          }}
          onValidateProvidersLive={handleValidateProvidersLive}
        />

        <CenterPlayer
          project={project}
          editorMode={editorMode}
          activeStep={activeStep}
          syncedRadarUrl={syncedRadarUrl}
          activeScene={activeScene}
          activeSceneIndex={activeSceneIndex}
          currentTimeSec={currentTimeSec}
          sceneElapsedSec={sceneElapsedSec}
          isPlaying={isPlaying}
          validation={validation}
          engineStatus={engineStatus}
          availableVoices={availableVoices}
          busyAction={busyAction}
          exportProgress={exportProgress}
          onTogglePlay={() => setIsPlaying((p) => !p)}
          onAspectChange={(aspect) => updateProject({ aspect })}
          onStepChange={setActiveStep}
          onUpdateProject={updateProject}
          onUpdateScene={updateScene}
          onSelectScene={selectSceneAndSeek}
          onRunRadar={handleRunRadar}
          onGenerateConceptPipeline={handleGenerateConceptPipeline}
          teamRun={teamRun}
          onWriteScript={handleWriteScript}
          onCreateWithTeam={handleCreateWithTeam}
          onGenerateSceneFal={(scene) => handleGenerateFalVisual(scene.visualPrompt)}
          onOpenSceneVideoGen={() => setActiveMediaTab('video_ai')}
          onSearchSceneSmartStock={(scene) => {
            setActiveMediaTab('stock_m3');
            setStockQueryOverride(`${scene.smartStockQuery || scene.visualPrompt}`);
          }}
          onSynthesizeVoice={handleSynthesizeVoice}
          onStartExport={handleStartExport}
          onCancelExport={handleCancelJob}
        />

        {!copilotOpen ? (
          <button type="button" onClick={() => setCopilotOpen(true)} title="Abrir el copiloto de edición" className="w-8 shrink-0 bg-vf-panel border-l border-white/[0.08] text-vf-xs text-vf-subtle hover:text-white hover:bg-vf-raised cursor-pointer [writing-mode:vertical-rl]">Copiloto de edición</button>
        ) : (
          <RightCopilotPanel
            onClose={() => setCopilotOpen(false)}
            messages={copilotMessages}
            busy={busyAction !== null}
            onQuickAction={handleCopilotQuickAction}
            onSendPrompt={handleCopilotPrompt}
          />
        )}
      </main>

      <BottomTimeline
        project={project}
        editorMode={editorMode}
        activeSceneId={activeScene?.id || ''}
        currentTimeSec={currentTimeSec}
        onSelectScene={setActiveSceneId}
        onScrubToTime={(sec) => setCurrentTimeSec(sec)}
        onAddScene={handleAddScene}
        onDeleteScene={handleDeleteScene}
        onMoveScene={handleMoveScene}
        onAdjustSceneDuration={handleAdjustSceneDuration}
      />
      </>)}

      <PopupPreviewModal
        open={popupModalOpen}
        engineStatus={engineStatus}
        onClose={() => setPopupModalOpen(false)}
        onRadarCapturedFromPopup={(url) => {
          setActiveStep(1);
          void handleRunRadar(url);
        }}
      />

      <PaidActionConfirmModal
        estimate={pendingPaidAction?.estimate || null}
        projectTitle={project.title}
        onCancel={() => setPendingPaidAction(null)}
        onConfirm={() => {
          const action = pendingPaidAction;
          setPendingPaidAction(null);
          if (action) void action.run();
        }}
      />
      <ControlRoom />
    </div>
  );
}
