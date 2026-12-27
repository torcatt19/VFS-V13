import { EasyRemixCard } from './resources/EasyRemixCard.tsx';
import { clearRemixSession, saveRemixSession, useRemixSession } from '../studio/remixSession';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { AlertTriangle, Clapperboard, Download, RotateCcw, X } from 'lucide-react';
import { EnginesCatalogPanel } from './resources/EnginesCatalogPanel.tsx';
import { EasyCreatePanel } from './EasyCreatePanel.tsx';
import { ScenePlanEditor } from './ScenePlanEditor.tsx';
import { GatewayVideo } from './resources/GatewayVideo.tsx';
import { TeamReport, useJobInspection } from './TeamReport.tsx';
import { cancelRenderJobM4, checkGatewayHealth, loadGatewayConfig, saveGatewayConfig, uploadLocalMediaM3, type GatewayConfig } from '../studio/gatewayClient.ts';
import {
  fetchVideoObjectUrl,
  fetchTimelineObjectUrl,
  getProduceLocalCapabilities,
  getSingleJob,
  listEngines,
  agentsPlan,
  directorProduce,
  directorRetry,
  type DirectorRequest,
  previewScenePlan,
  polishScript,
  recommendEngines,
  resolveOutputUrl,
  submitProduceLocal,
  submitSingleVideo,
  type AgentsPlanResponse,
  type PlanScene,
  type ProduceLocalCapabilities,
  type SingleJobView,
} from '../studio/enginesClient.ts';
import { qcSummary } from '../studio/enginesView.ts';
import { socialFinishFor,
  buildChoices,
  mergeAgentPlan,
  revertSuggestions,
  buildProduceLocalBody,
  applyInspectionToEdits,
  buildSceneMedia,
  stillSuggested,
  SCRIPT_MOODS,
  SCRIPT_TEMPLATES,
  SCRIPT_SUBTITLE_STYLES,
  applyPolished,
  undoPolish,
  isScriptInstructionsError,
  canSubmit,
  canSubmitScript,
  clampDuration,
  clampSplit,
  describeSceneReport,
  emptyAdvice,
  estimateScript,
  jobSettled,
  originLabel,
  placeholderCount,
  resizeEdits,
  resolveChoice,
  scriptOriginLabel,
  type CreateAspect,
  type CreateKind,
  type CreateMode,
  type EngineChoice,
  type SceneEdit,
  type ScriptMood,
  type ScriptSubtitleStyle,
} from '../studio/createVideoView.ts';
import { chip as sharedChip } from '../ui/styles.ts';
import { requestProductMode } from '../ui/ModeSwitch.tsx';
import { CharacterPicker } from './CharacterPicker.tsx';
import { BriefEditor, useBriefDraft } from './BriefEditor.tsx';
import { applyBrief, briefReady, type VideoBrief } from '../studio/videoBrief.ts';
import { readCharacterSelection, toRequestCharacter } from '../studio/characterSelection.ts';
import { hasSavedPref, loadSharedCreatePrefs, patchSharedCreatePrefs } from '../studio/sharedCreatePrefs.ts';
import { radarFormulasEnabled } from '../studio/radarV9Client.ts';
const chip = (active: boolean) => sharedChip(active);

interface Props {
  /** Cierra el panel (modo ventana). En modo `standalone` no hay botón de cierre. */
  onClose?: () => void;
  standalone?: boolean;
  initialPrompt?: string;
  initialAspect?: CreateAspect;
  /** Si se pasa, aparece «Usar en la escena activa» con la dirección absoluta del clip. */
  onUseClip?: (absoluteUrl: string) => void;
}

type Phase = 'form' | 'running' | 'done' | 'error';

const SPLIT_KEY = 'vf_create_split';


const EASY_KEY = 'vf_create_easy';

/** Entrada: la vía fácil por defecto; «Modo avanzado» abre el panel con motores y escenas. Con un prompt de partida (clip suelto) va directo al avanzado. */
export function CreateVideoPanel(props: Props) {
  // Dentro del Studio, el Modo fácil es el modo global (barra superior): este panel abre siempre el editor avanzado y su
  // botón «Modo fácil» cambia el modo de toda la aplicación. Solo la vista suelta (?vista=crear) conserva su propia vía fácil.
  const [easy, setEasy] = useState(() => {
    if (!props.standalone || props.initialPrompt || props.onUseClip) return false;
    try { return window.localStorage.getItem(EASY_KEY) !== '0'; } catch { return true; }
  });
  const go = (v: boolean) => {
    if (v && !props.standalone) { props.onClose?.(); requestProductMode('simple'); return; }
    setEasy(v);
    try { window.localStorage.setItem(EASY_KEY, v ? '1' : '0'); } catch { /* sin almacenamiento */ }
  };
  return easy
    ? <EasyCreatePanel onClose={props.onClose} standalone={props.standalone} onAdvanced={() => go(false)} />
    : <AdvancedCreateVideoPanel {...props} onEasy={() => go(true)} />;
}

function AdvancedCreateVideoPanel({ onClose, standalone = false, initialPrompt = '', initialAspect = '9:16', onUseClip, onEasy }: Props & { onEasy: () => void }) {
  const prefs0 = useRef(loadSharedCreatePrefs());
  const [tab, setTab] = useState<'crear' | 'motores'>('crear');
  const [mode, setMode] = useState<CreateMode>(initialPrompt?.trim() ? 'single' : 'script');
  const [kind, setKind] = useState<CreateKind>('t2v');
  // «Con instrucciones»: es un guion por escenas que hace el equipo a partir de lo que la persona explica.
  const [withBrief, setWithBrief] = useState(false);
  const [instructions, setInstructions] = useBriefDraft();
  const briefRun = useRef<{ req: DirectorRequest; attempt: number; fixed: boolean } | null>(null);
  const [script, setScript] = useState('');
  const [subStyle, setSubStyle] = useState<ScriptSubtitleStyle>(prefs0.current.subStyle);
  const [mood, setMood] = useState<ScriptMood>(prefs0.current.mood);
  const [withMusic, setWithMusic] = useState(prefs0.current.withMusic);
  const [withVoice, setWithVoice] = useState(prefs0.current.withVoice);
  const [visualBrief, setVisualBrief] = useState('');
  const visualBriefRef = useRef('');
  visualBriefRef.current = visualBrief;
  const [cta, setCta] = useState(prefs0.current.cta);
  const [handle, setHandle] = useState(prefs0.current.handle);
  const [planScenes, setPlanScenes] = useState<PlanScene[]>([]);
  const [planError, setPlanError] = useState<string | null>(null);
  const [pendingRewrite, setPendingRewrite] = useState(false);
  const [instructionsBlocked, setInstructionsBlocked] = useState(false);
  const [undoScript, setUndoScript] = useState<string | null>(null);
  const [polishing, setPolishing] = useState(false);
  const [polishError, setPolishError] = useState<string | null>(null);
  const [edits, setEdits] = useState<SceneEdit[]>([]);
  const [useAgents, setUseAgents] = useState(prefs0.current.useAgents);
  const [socialFinish, setSocialFinish] = useState(prefs0.current.socialFinish);
  // Informe del equipo: «Corregir con el Inspector» solo ajusta las escenas; rehacer (y gastar) lo decide la persona con «Producir».
  const [fixNote, setFixNote] = useState<string | null>(null);
  const [fixApplied, setFixApplied] = useState(false);
  // Los subtítulos cuentan como «fijados» solo si la persona los eligió (guardados a propósito).
  const [subLocked, setSubLocked] = useState(() => hasSavedPref('subStyle'));
  // Lo que sugirieron el Director y el Productor para el guion actual (null = nada: el Modo IA sigue como siempre).
  const [agentsData, setAgentsData] = useState<{ plan: AgentsPlanResponse; applied: SceneEdit[]; filled: boolean[]; key: string } | null>(null);
  const [agentsNote, setAgentsNote] = useState<string | null>(null);
  const editsRef = useRef<SceneEdit[]>([]);
  const agentsRef = useRef<typeof agentsData>(null);
  const useAgentsRef = useRef(useAgents);
  const agentsCache = useRef<{ plan: AgentsPlanResponse; key: string } | null>(null);
  const agentsReq = useRef(0);
  const planScenesRef = useRef<PlanScene[]>([]);
  const [sceneUploading, setSceneUploading] = useState(false);
  const [scriptInfo, setScriptInfo] = useState<{ scenes: number; sec: number } | null>(null);
  const [aspect, setAspect] = useState<CreateAspect>(initialAspect === '9:16' ? prefs0.current.aspect : initialAspect);
  const [duration, setDuration] = useState(5);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [imageUrl, setImageUrl] = useState('');
  const [selectedKey, setSelectedKey] = useState<'auto' | string>('auto');
  const [choices, setChoices] = useState<EngineChoice[]>([]);
  const [caps, setCaps] = useState<ProduceLocalCapabilities | null>(null);
  const remixSession = useRemixSession();
  const [advice, setAdvice] = useState<ReturnType<typeof emptyAdvice> | null>(null);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('form');
  const [job, setJob] = useState<SingleJobView | null>(null);
  const [usedChoice, setUsedChoice] = useState<EngineChoice | undefined>(undefined);
  const [message, setMessage] = useState<string | null>(null);
  const [gwUrlDraft, setGwUrlDraft] = useState(() => loadGatewayConfig().baseUrl);
  const [showConn, setShowConn] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [split, setSplit] = useState(() => {
    try {
      return clampSplit(Number(window.localStorage.getItem(SPLIT_KEY)) || 42);
    } catch {
      return 42;
    }
  });

  const intentKey = useRef<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const cfgRef = useRef<GatewayConfig>(loadGatewayConfig());
  const scriptRef = useRef(false);
  editsRef.current = edits;
  agentsRef.current = agentsData;
  useAgentsRef.current = useAgents;
  planScenesRef.current = planScenes;

  const choice = resolveChoice(choices, selectedKey);
  const effectiveDuration = clampDuration(choice, duration);
  const scriptMode = mode === 'script';
  const scriptEstimate = estimateScript(script);
  const aiAvailable = choices.some((c) => c.type === 'ai');
  const aiImageAvailable = Boolean(caps?.aiImage.available);
  const baseCheck = scriptMode ? canSubmitScript(script, online) : canSubmit(prompt, kind, imageUrl, choice);
  const submitCheck = withBrief
    ? !online ? { ok: false, reason: 'Enciende el Gateway para poder crear.' } : briefReady(instructions.brief ?? null) ? { ok: true, reason: '' } : { ok: false, reason: 'Escribe tus instrucciones y pulsa «Preparar las escenas».' }
    : scriptMode && baseCheck.ok && sceneUploading ? { ok: false, reason: 'Espera a que termine la subida del archivo.' } : scriptMode && baseCheck.ok && planError ? { ok: false, reason: planError } : baseCheck;

  useEffect(() => {
    mounted.current = true;
    promptRef.current?.focus();
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  useEffect(() => {
    if (standalone || !onClose) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [standalone, onClose]);

  // Una intención nueva (otro texto, motor, formato…) usa otra clave de idempotencia.
  useEffect(() => {
    if (phase === 'form') intentKey.current = null;
  }, [mode, kind, aspect, duration, prompt, imageUrl, selectedKey, phase, script, subStyle, mood, withMusic, withVoice, cta, handle]);

  const loadEngines = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const status = await checkGatewayHealth(loadGatewayConfig());
      if (!mounted.current) return;
      cfgRef.current = { ...loadGatewayConfig(), baseUrl: status.resolvedBaseUrl || loadGatewayConfig().baseUrl };
      setOnline(Boolean(status.online));
      if (!status.online) {
        setChoices([]);
        setCaps(null);
        setAdvice(null);
        setLoadError(status.connectionError || status.authError || 'No se pudo conectar con el Gateway.');
        return;
      }
      const cfg = cfgRef.current;
      const recs = await recommendEngines(cfg, { kind, styles: [], budget: 'free_only', onlyConnectable: true, limit: 20 });
      const list = buildChoices(recs, Boolean(status.m4?.ffmpegReady), kind);
      if (!mounted.current) return;
      setChoices(list);
      // Gateways antiguos no tienen este endpoint: sin él, la imagen IA queda deshabilitada (no se asume nada).
      void getProduceLocalCapabilities(cfg).then((c) => { if (mounted.current) setCaps(c); }).catch(() => { if (mounted.current) setCaps(null); });
      if (!list.some((c) => c.type === 'ai')) {
        const near = await recommendEngines(cfg, { kind, styles: [], budget: 'free_only', onlyConnectable: false, limit: 3 }).catch(() => []);
        const all = near.length ? await listEngines(cfg).catch(() => []) : [];
        const nearest = near.map((r) => ({ name: r.name, missing: all.find((e) => e.id === r.engineId)?.status.missing ?? [] }));
        if (mounted.current) setAdvice(emptyAdvice(nearest, Boolean(status.m4?.ffmpegReady), kind));
      } else {
        setAdvice(null);
      }
      setSelectedKey((k) => (k !== 'auto' && !list.some((c) => c.key === k) ? 'auto' : k));
    } catch (e) {
      if (mounted.current) setLoadError(e instanceof Error ? e.message : 'No se pudo leer el estado de los motores.');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [kind]);

  useEffect(() => {
    void loadEngines();
  }, [loadEngines]);

  // Recuerda tus ajustes de estilo (nunca el guion ni los archivos). subStyle y useAgents solo se guardan al elegirlos.
  useEffect(() => {
    patchSharedCreatePrefs({ mood, withMusic, withVoice, cta, handle, aspect });
  }, [mood, withMusic, withVoice, cta, handle, aspect]);

  // Director y Productor IA: piden sugerencias solo cuando cambia el guion o el ambiente (no en cada pausa al escribir).
  const ensureAgents = useCallback(async () => {
    const sc = script.trim();
    const key = `${sc}\n${mood}`;
    const prev = agentsRef.current;
    const cache = agentsCache.current;
    if (cache && cache.key === key) {
      // Mismo guion: se reutiliza lo ya pedido (sin gastar cupo).
      if (prev && prev.key === key) return;
      const m = mergeAgentPlan(editsRef.current, null, cache.plan.sceneMedia, cache.plan.suggested);
      setEdits(m.edits);
      setAgentsData({ plan: cache.plan, applied: m.applied, filled: m.filled, key });
      return;
    }
    const req = ++agentsReq.current;
    const base = prev ? revertSuggestions(editsRef.current, prev.applied, prev.filled) : editsRef.current;
    if (prev) { setEdits(base); setAgentsData(null); }
    try {
      const media = buildSceneMedia(base) ?? base.map(() => null);
      const r = await agentsPlan(cfgRef.current, {
        script: sc, visualMood: mood, aspectRatio: aspect, sceneMedia: media,
        locked: {
          ...(withMusic ? {} : { music: 'none' }),
          ...(withVoice ? {} : { voiceProvider: 'none' }),
          ...(subLocked ? { subtitleStyle: subStyle } : {}),
        },
        character: Boolean(toRequestCharacter(readCharacterSelection())), useRadarFormulas: radarFormulasEnabled(),
        ...(visualBriefRef.current.trim() ? { direction: visualBriefRef.current.trim().slice(0, 500) } : {}),
      });
      // Respuesta vieja (otro guion, otra petición o agentes apagados): se ignora.
      if (!mounted.current || req !== agentsReq.current || !useAgentsRef.current) return;
      agentsCache.current = { plan: r, key };
      // Se aplica a las ediciones de AHORA: lo que la persona tocó mientras esperaba no se pisa.
      const m = mergeAgentPlan(editsRef.current, null, r.sceneMedia, r.suggested);
      setEdits(m.edits);
      setAgentsData({ plan: r, applied: m.applied, filled: m.filled, key });
      setAgentsNote(r.agentsRun.director === 'rules' && r.agentsRun.producer === 'rules' ? 'Los agentes IA no tenían cupo o conexión: se usan las reglas de siempre.' : null);
    } catch {
      if (!mounted.current || req !== agentsReq.current) return;
      setAgentsData(null);
      setAgentsNote('El Director IA no respondió: el Modo IA sigue como siempre (sin sugerencias).');
    }
  }, [script, mood, aspect, withMusic, withVoice, subLocked, subStyle]);
  const ensureAgentsRef = useRef(ensureAgents);
  ensureAgentsRef.current = ensureAgents;

  // Apagar la casilla: las escenas que aún eran sugerencia vuelven a vacías y no viaja nada de los agentes.
  useEffect(() => {
    if (useAgents) {
      if (planScenesRef.current.length > 0) void ensureAgentsRef.current();
      return;
    }
    agentsReq.current++;
    const prev = agentsRef.current;
    if (prev) setEdits(revertSuggestions(editsRef.current, prev.applied, prev.filled));
    setAgentsData(null);
    setAgentsNote(null);
  }, [useAgents]);

  // Vista previa de las escenas del guion (con espera para no preguntar en cada tecla).
  useEffect(() => {
    if (mode !== 'script' || !online || script.trim().length < 4) {
      setPlanScenes([]);
      setPendingRewrite(false);
      setInstructionsBlocked(false);
      setPlanError(null);
      setAgentsData(null);
      setAgentsNote(null);
      agentsCache.current = null;
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const plan = await previewScenePlan(cfgRef.current, script.trim(), mood);
        if (!live || !mounted.current) return;
        setPlanScenes(plan.scenes);
        setPendingRewrite(plan.pendingRewrite === true);
        setInstructionsBlocked(false);
        setEdits(resizeEdits(editsRef.current, plan.scenes.length));
        setPlanError(null);
        editsRef.current = resizeEdits(editsRef.current, plan.scenes.length);
        if (useAgentsRef.current) void ensureAgentsRef.current();
      } catch (e) {
        if (!live || !mounted.current) return;
        setPlanScenes([]);
        setPendingRewrite(false);
        setInstructionsBlocked(isScriptInstructionsError(e));
        setPlanError(e instanceof Error ? e.message : 'No se pudo preparar el plan.');
      }
    }, 600);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [mode, online, script, mood]);

  // «Reescribir con IA»: solo a petición (nunca mientras se escribe). El editor recibe la narración limpia y se puede deshacer.
  async function rewriteWithAi() {
    if (polishing || !script.trim()) return;
    setPolishing(true);
    setPolishError(null);
    try {
      const r = await polishScript(cfgRef.current, { script: script.trim(), finishPreset: socialFinishFor(socialFinish, aspect) });
      const next = applyPolished({ script, undo: undoScript }, r.narration);
      setScript(next.script);
      setUndoScript(next.undo);
    } catch (e) {
      setPolishError(e instanceof Error ? e.message : 'No se pudo reescribir el guion.');
    } finally {
      if (mounted.current) setPolishing(false);
    }
  }
  function undoRewrite() {
    const back = undoPolish({ script, undo: undoScript });
    setScript(back.script);
    setUndoScript(back.undo);
  }

  async function pickImage(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setMessage(null);
    try {
      const asset = await uploadLocalMediaM3(cfgRef.current, file);
      if (!mounted.current) return;
      setImageUrl(asset.url);
      setUploadName(file.name);
    } catch (e) {
      if (mounted.current) setMessage(e instanceof Error ? e.message : 'No se pudo subir la imagen.');
    } finally {
      if (mounted.current) setUploading(false);
    }
  }

  function saveGateway() {
    const cfg = loadGatewayConfig();
    saveGatewayConfig({ ...cfg, baseUrl: gwUrlDraft });
    void loadEngines();
  }

  function schedulePoll(jobId: string, fails = 0, extra = 0) {
    pollTimer.current = setTimeout(async () => {
      if (!mounted.current) return;
      try {
        const j = await getSingleJob(cfgRef.current, jobId);
        if (!mounted.current) return;
        setJob(j);
        if (jobSettled(j, extra, scriptRef.current ? 0 : 4)) {
          if (j.status === 'completed') setPhase('done');
          else {
            setPhase('error');
            setMessage(j.status === 'cancelled' ? 'El trabajo se canceló.' : j.error || 'El motor no pudo generar el vídeo.');
          }
          return;
        }
        if (j.status === 'completed') setPhase('done');
        schedulePoll(jobId, 0, j.status === 'completed' ? extra + 1 : extra);
      } catch (e) {
        if (fails >= 5) {
          setPhase('error');
          setMessage(e instanceof Error ? e.message : 'Se perdió la conexión con el Gateway.');
          return;
        }
        schedulePoll(jobId, fails + 1, extra);
      }
    }, 3000);
  }

  async function generateScript() {
    if (!submitCheck.ok) return;
    if (!intentKey.current) intentKey.current = `guion_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    scriptRef.current = true;
    setFixApplied(false); setFixNote(null);
    setPhase('running');
    setMessage(null);
    setJob(null);
    setScriptInfo(null);
    setUsedChoice(undefined);
    try {
      const ad = useAgents ? agentsRef.current : null;
      const fresh = ad && ad.key === `${script.trim()}\n${mood}` && ad.plan.sceneStyle.length === planScenes.length;
      const r = await submitProduceLocal(
        cfgRef.current,
        buildProduceLocalBody(
          { script, aspect, subStyle, subLocked, mood, withVoice, withMusic, socialFinish, cta, handle, visualBrief: visualBrief.trim() || undefined, audioMode: (!withVoice ? 'sfx_only' : 'voice_and_sfx'), sceneMedia: planScenes.length === edits.length ? buildSceneMedia(edits) : undefined, character: toRequestCharacter(readCharacterSelection()), ...(remixSession.sourceRemixAssetId ? { sourceRemixAssetId: remixSession.sourceRemixAssetId, useRemixClips: remixSession.useRemixClips } : {}) },
          fresh ? { sceneStyle: ad.plan.sceneStyle, mix: ad.plan.mix } : undefined
        ),
        intentKey.current
      );
      if (!mounted.current) return;
      setJob(r.job);
      setScriptInfo({ scenes: r.scenes, sec: r.totalDurationSec });
      schedulePoll(r.job.id);
    } catch (e) {
      setPhase('error');
      setMessage(e instanceof Error ? e.message : 'No se pudo enviar el guion.');
      intentKey.current = null;
    }
  }

  /** Pone en el panel lo que pidieron las instrucciones. También al traerlas ya leídas desde el Modo fácil. */
  function applyBriefSettings(b: VideoBrief) {
    if (b.platform) setAspect(b.platform === 'horizontal' ? '16:9' : '9:16');
    if (b.subtitleStyle) setSubStyle(b.subtitleStyle);
    if (b.visualMood) setMood(b.visualMood);
    if (b.withMusic !== undefined) setWithMusic(b.withMusic);
    if (b.withVoice !== undefined) setWithVoice(b.withVoice);
    if (b.cta) setCta(b.cta);
  }

  async function generateFromBrief() {
    const brief = instructions.brief;
    if (!submitCheck.ok || !brief) return;
    scriptRef.current = true;
    setFixApplied(false); setFixNote(null); setPhase('running'); setMessage(null); setJob(null); setScriptInfo(null); setUsedChoice(undefined);
    try {
      const base = {
        text: '', purpose: brief.purpose, platform: aspect === '16:9' ? 'horizontal' as const : 'vertical' as const,
        ...(cta.trim() ? { cta: cta.trim() } : {}), ...(handle.trim() ? { handle: handle.trim() } : {}),
        subtitleStyle: subStyle, useAgents, character: toRequestCharacter(readCharacterSelection()),
        ...(socialFinishFor(socialFinish, aspect) ? { finishPreset: 'social_pro' as const } : {}),
        ...({ visualMood: mood, withMusic, withVoice, ...(visualBrief.trim() ? { studio: { direction: visualBrief.trim() } } : {}) } as Record<string, unknown>),
      } as DirectorRequest;
      // Los ajustes de este panel ya se pusieron según las instrucciones: si la persona los cambió después, mandan los del panel.
      const req = applyBrief(base, { ...brief, subtitleStyle: undefined, visualMood: undefined, withMusic: undefined, withVoice: undefined, cta: undefined });
      const r = await directorProduce(cfgRef.current, req);
      if (!mounted.current) return;
      briefRun.current = { req, attempt: r.attempt, fixed: false };
      setScriptInfo({ scenes: r.scenes, sec: r.totalDurationSec });
      schedulePoll(r.jobId);
    } catch (e) {
      if (!mounted.current) return;
      setPhase('error');
      setMessage(e instanceof Error ? e.message : 'No se pudo crear el vídeo.');
    }
  }

  async function generate() {
    if (withBrief) return generateFromBrief();
    briefRun.current = null;
    if (scriptMode) return generateScript();
    scriptRef.current = false;
    if (!submitCheck.ok || !choice) return;
    if (!intentKey.current) intentKey.current = `crea_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    setPhase('running');
    setMessage(null);
    setJob(null);
    setUsedChoice(choice);
    try {
      const j = await submitSingleVideo(
        cfgRef.current,
        {
          provider: choice.provider,
          model: choice.model,
          prompt: prompt.trim(),
          aspectRatio: aspect,
          durationSec: effectiveDuration,
          imageUrl: kind === 'i2v' ? imageUrl.trim() : undefined,
          ...(remixSession.sourceRemixAssetId ? {
            sourceRemixAssetId: remixSession.sourceRemixAssetId,
            useRemixClips: remixSession.useRemixClips,
            ...(remixSession.useRemixClips && remixSession.remixOverrides?.length ? { remixOverrides: remixSession.remixOverrides } : {}),
          } : {}),
        },
        intentKey.current
      );
      if (!mounted.current) return;
      setJob(j);
      schedulePoll(j.id);
    } catch (e) {
      setPhase('error');
      setMessage(e instanceof Error ? e.message : 'No se pudo enviar el trabajo.');
      intentKey.current = null;
    }
  }

  async function cancel() {
    if (!job) return;
    try {
      await cancelRenderJobM4(cfgRef.current, job.id);
    } catch {
      /* el sondeo mostrará el estado real */
    }
  }

  function switchMode(m: CreateMode) {
    if (m === mode) return;
    setMode(m);
    if (m === 'script') setKind('t2v');
    if (phase !== 'form') reset();
  }

  function reset() {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    intentKey.current = null;
    setFixApplied(false); setFixNote(null);
    setPhase('form');
    setJob(null);
    setMessage(null);
  }

  async function download() {
    const url = resolveOutputUrl(cfgRef.current, job?.outputUrl);
    if (!url) return;
    try {
      const blobUrl = await fetchVideoObjectUrl(cfgRef.current, url);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `viral-factory-${Date.now()}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'No se pudo descargar el clip.');
    }
  }

  async function downloadTimeline() {
    if (!job?.id) return;
    try {
      const blobUrl = await fetchTimelineObjectUrl(cfgRef.current, job.id);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `viral-factory-${job.id}.otio`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'No se pudo exportar la línea de tiempo.');
    }
  }

  // Divisor redimensionable (escritorio): ratón, táctil y teclado.
  function onSplitDown(e: PointerEvent<HTMLDivElement>) {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onSplitMove(e: PointerEvent<HTMLDivElement>) {
    if (!dragging.current || !bodyRef.current) return;
    const r = bodyRef.current.getBoundingClientRect();
    setSplit(clampSplit(((e.clientX - r.left) / r.width) * 100));
  }
  function onSplitUp() {
    dragging.current = false;
    try {
      window.localStorage.setItem(SPLIT_KEY, String(split));
    } catch {
      /* sin almacenamiento */
    }
  }
  function onSplitKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = clampSplit(split + (e.key === 'ArrowRight' ? 3 : -3));
    setSplit(next);
    try {
      window.localStorage.setItem(SPLIT_KEY, String(next));
    } catch {
      /* sin almacenamiento */
    }
  }

  const outputUrl = resolveOutputUrl(cfgRef.current, job?.outputUrl);
  const busy = phase === 'running';
  const inspected = useJobInspection(() => cfgRef.current, scriptMode && phase === 'done' && job?.status === 'completed' ? job.id : null);

  async function fixBriefRun(run: { req: DirectorRequest; attempt: number; fixed: boolean }, done: SingleJobView) {
    if (run.fixed) { setFixNote('Este vídeo ya se corrigió una vez. Si no te convence, cambia las escenas y créalo de nuevo.'); return; }
    run.fixed = true;
    setPhase('running'); setFixNote(null); setJob(null);
    try {
      const next = await directorRetry(cfgRef.current, done.id, run.req, run.attempt);
      if (!mounted.current) return;
      run.attempt = next.attempt;
      schedulePoll(next.jobId);
    } catch (e) {
      if (!mounted.current) return;
      setJob(done); setPhase('done');
      setFixNote(e instanceof Error ? e.message : 'No se pudo corregir; te queda la primera versión.');
    }
  }

  function fixWithInspector() {
    if (briefRun.current && job) { void fixBriefRun(briefRun.current, job); return; }
    const issues = inspected.inspection?.issues ?? [];
    if (planScenes.length === 0 || planScenes.length !== edits.length) {
      setFixNote('Para aplicar las correcciones abre «Plan de escenas» con este guion y vuelve a pulsar el botón.');
      return;
    }
    const r = applyInspectionToEdits(edits, issues);
    setEdits(r.edits);
    intentKey.current = null;
    if (r.changed.length === 0) {
      setFixNote(r.notes.length ? r.notes.join(' ') : 'No hay nada que pueda corregir yo solo en las escenas.');
      return;
    }
    setFixApplied(true);
    setFixNote(`Listo: pulsa Producir para rehacer el vídeo con las correcciones (escenas ${r.changed.map((i) => i + 1).join(', ')}).${r.notes.length ? ` ${r.notes.join(' ')}` : ''}`);
  }
  const aiChoices = choices.filter((c) => c.type === 'ai');
  const draftChoice = choices.find((c) => c.type === 'draft');

  const remixSection = (
    <>
                          {remixSession.sourceRemixAssetId && (
            <div data-vf-remix-chip="director-modal" className="flex flex-wrap items-center justify-between gap-2 text-xs rounded-lg border border-vf-ok/30 bg-vf-ok/10 text-vf-ok px-3 py-2 mb-2">
              <span>Video base Remix: {remixSession.sourceRemixAssetId}</span>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={remixSession.useRemixClips} onChange={(e) => saveRemixSession({ useRemixClips: e.target.checked })} />
                <span>Reutilizar clips</span>
              </label>
              <button type="button" className="underline cursor-pointer" onClick={() => clearRemixSession()}>Quitar</button>
            </div>
          )}
          <details data-vf-remix-panel="director-modal" className="rounded-xl border border-white/10 bg-vf-card/60 p-2.5 mb-3">
            <summary className="cursor-pointer text-xs font-medium select-none">
              Opcional · Reutilizar clips de un vídeo base (Video Remix)
            </summary>
            <div className="mt-2">
              <EasyRemixCard
                gatewayConfig={cfgRef.current}
                platform={aspect === '16:9' ? 'horizontal' : 'vertical'}
                initialScript={script}
                objective="Director"
                sourceRemixAssetId={remixSession.sourceRemixAssetId}
                useRemixClips={remixSession.useRemixClips}
                onChangeUseRemix={(v) => saveRemixSession({ useRemixClips: v })}
                onPrepared={(info) => {
                  saveRemixSession({
                    sourceRemixAssetId: info.sourceAssetId,
                    useRemixClips: true,
                    remixNote: `Vídeo listo (${info.fileName}): ${info.clipCount} fragmentos reales disponibles.`,
                  });
                }}
                onClear={() => clearRemixSession()}
                onApplyAdvancedOverrides={(overrides, sceneTexts, note) => {
                  saveRemixSession({ remixOverrides: overrides as Array<Record<string, unknown>>, remixNote: note });
                }}
              />
            </div>
          </details>
    </>
  );

  return (
    <div
      role={standalone ? undefined : 'dialog'}
      aria-modal={standalone ? undefined : true}
      aria-label="Crear vídeo"
      className="vf-create-screen fixed inset-0 z-[1000] flex flex-col bg-vf-bg text-vf-text"
      style={{ '--split': `${split}%` } as CSSProperties}
    >
      <header className="shrink-0 flex items-center gap-2 px-3 min-h-14 border-b border-white/10">
        <Clapperboard className="w-5 h-5 text-vf-accent" aria-hidden />
        <h1 className="text-base font-semibold flex-1 truncate">Crear vídeo</h1>
        <nav className="flex gap-1" aria-label="Secciones">
          <button type="button" className={chip(tab === 'crear')} onClick={() => setTab('crear')}>Crear</button>
          <button type="button" className={chip(tab === 'motores')} onClick={() => setTab('motores')}>Motores</button>
          <button type="button" className={chip(false)} onClick={onEasy} disabled={phase === 'running'}>Modo fácil</button>
        </nav>
        {!standalone && onClose && (
          <button type="button" onClick={onClose} aria-label="Cerrar" className="min-h-11 min-w-11 grid place-items-center rounded-lg border border-white/15 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        )}
      </header>

      {tab === 'motores' ? (
        <main className="flex-1 min-h-0 overflow-y-auto p-3">
          <div className="max-w-3xl mx-auto">
            <EnginesCatalogPanel aspect={aspect} prompt={prompt} durationSec={effectiveDuration} defaultOpen fill />
          </div>
        </main>
      ) : (
        <>
          <main ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto md:overflow-hidden flex flex-col md:flex-row">
            {/* Panel izquierdo: tres pasos encadenados */}
            <section className="p-4 space-y-5 md:overflow-y-auto md:min-h-0 md:[flex-basis:var(--split)] md:shrink-0 md:grow-0" aria-label="Qué vídeo quieres">
              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-vf-subtle">1 · ¿Qué quieres crear?</h2>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Modo de creación">
                  <button type="button" className={chip(!scriptMode)} onClick={() => { setWithBrief(false); switchMode('single'); }} disabled={busy}>Clip con IA o imagen</button>
                  <button type="button" className={chip(scriptMode && !withBrief)} onClick={() => { setWithBrief(false); if (withBrief && phase !== 'form') reset(); switchMode('script'); }} disabled={busy}>Guion → vídeo por escenas</button>
                  <button type="button" className={chip(withBrief)} onClick={() => { if (!withBrief && phase !== 'form') reset(); switchMode('script'); setWithBrief(true); if (!withBrief && instructions.brief) applyBriefSettings(instructions.brief); }} disabled={busy}>Con instrucciones</button>
                </div>
                <p className="text-xs text-vf-muted">
                  {scriptMode
                    ? useAgents
                      ? 'Trabaja tu equipo: el Director elige cada escena, el Productor la voz y la música, y el Inspector revisa el resultado.'
                      : 'Los agentes están apagados: actívalos con «Usar Director y Productor IA».'
                    : 'Un solo clip con el motor que elijas. Para que trabajen los agentes, usa «Guion → vídeo por escenas».'}
                </p>
                {!scriptMode && (
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Tipo de vídeo">
                    <button type="button" className={chip(kind === 't2v')} onClick={() => setKind('t2v')} disabled={busy}>Desde un texto</button>
                    <button type="button" className={chip(kind === 'i2v')} onClick={() => setKind('i2v')} disabled={busy}>Animar una imagen</button>
                  </div>
                )}
                {withBrief ? (
                  <BriefEditor value={instructions} getConfig={() => cfgRef.current} online={online} disabled={busy} onChange={setInstructions}
                    onUnderstood={applyBriefSettings} />
                ) : scriptMode ? (
                  <>
<label htmlFor="vf-crear-guion" className="block text-sm text-vf-subtle">Escribe tu guion (una idea por frase)</label>
                    <textarea
                      id="vf-crear-guion"
                      ref={promptRef}
                      rows={7}
                      value={script}
                      disabled={busy}
                      onChange={(e) => { setScript(e.target.value); setUndoScript(null); }}
                      placeholder="Tres errores que te hacen perder seguidores. Primero: publicas sin gancho. Segundo: tus vídeos no tienen ritmo. Tercero: nunca pides una acción al final."
                      className="w-full rounded-lg bg-vf-card border border-white/15 p-3 text-base placeholder:text-vf-faint focus:outline-none focus:border-vf-accent resize-y"
                    />
                    <p className={`text-xs ${scriptEstimate.tooLong ? 'text-vf-danger' : 'text-vf-muted'}`}>
                      {scriptEstimate.words} palabras · {scriptEstimate.chars}/2400 caracteres{scriptEstimate.words > 0 ? ` · unos ${scriptEstimate.approxSec} s de vídeo` : ''}
                    </p>
<p className="text-xs text-vf-muted">Cada frase es una escena. Ponle tu imagen o clip, stock gratuito o una toma de IA (si hay un motor conectado); sin nada de eso, la escena es texto animado. Subtítulos y música incluidos, sin claves de pago.</p>
                  </>
                ) : (
                  <>
                <label htmlFor="vf-crear-prompt" className="block text-sm text-vf-subtle">Describe el vídeo</label>
                <textarea
                  id="vf-crear-prompt"
                  ref={promptRef}
                  rows={4}
                  value={prompt}
                  disabled={busy}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Un zorro rojo camina por la nieve al amanecer, luz suave, cámara lenta…"
                  className="w-full rounded-lg bg-vf-card border border-white/15 p-3 text-base placeholder:text-vf-faint focus:outline-none focus:border-vf-accent resize-y"
                />
                  </>
                )}
                {!scriptMode && kind === 'i2v' && (
                  <div className="space-y-2">
                    <label className={`${chip(false)} inline-flex items-center`}>
                      {uploading ? 'Subiendo…' : uploadName ? `Imagen: ${uploadName}` : 'Elegir imagen del dispositivo'}
                      <input type="file" accept="image/*" className="sr-only" disabled={busy || uploading} onChange={(e) => void pickImage(e.target.files?.[0])} />
                    </label>
                    <label htmlFor="vf-crear-img" className="block text-sm text-vf-subtle">…o pega una dirección https</label>
                    <input
                      id="vf-crear-img"
                      type="url"
                      inputMode="url"
                      value={imageUrl.startsWith('/v1/') ? '' : imageUrl}
                      disabled={busy}
                      onChange={(e) => { setImageUrl(e.target.value); setUploadName(''); }}
                      placeholder="https://…"
                      className="w-full min-h-11 rounded-lg bg-vf-card border border-white/15 px-3 text-base focus:outline-none focus:border-vf-accent"
                    />
                  </div>
                )}
                <div className="flex flex-wrap gap-2" role="group" aria-label="Formato">
                  <button type="button" className={chip(aspect === '9:16')} onClick={() => setAspect('9:16')} disabled={busy}>Vertical 9:16</button>
                  <button type="button" className={chip(aspect === '16:9')} onClick={() => setAspect('16:9')} disabled={busy}>Horizontal 16:9</button>
                </div>
              </div>

              {scriptMode && (
                <>
                <div className="space-y-3">
                  <h2 className="text-sm font-semibold text-vf-subtle">2 · Estilo</h2>
                  <div className="space-y-1">
                    <p className="text-sm text-vf-subtle" id="vf-sub-lbl">Subtítulos</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-labelledby="vf-sub-lbl">
                      {SCRIPT_SUBTITLE_STYLES.map((o) => (
                        <button key={o.id} type="button" className={chip(subStyle === o.id)} onClick={() => { setSubStyle(o.id); setSubLocked(true); patchSharedCreatePrefs({ subStyle: o.id }); }} disabled={busy}>{o.label}</button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm text-vf-subtle" id="vf-mood-lbl">Ambiente visual</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-labelledby="vf-mood-lbl">
                      {SCRIPT_MOODS.map((o) => (
                        <button key={o.id} type="button" className={chip(mood === o.id)} onClick={() => setMood(o.id)} disabled={busy}>{o.label}</button>
                      ))}
                    </div>
                  </div>
                  <CharacterPicker cfg={cfgRef.current} compact disabled={busy} />
                  <label className="block text-xs text-vf-muted">Idea visual (opcional)
                    <textarea rows={2} maxLength={500} value={visualBrief} disabled={busy} onChange={(e) => setVisualBrief(e.target.value)} placeholder="Ej.: cine oscuro, lluvia, siempre el mismo hombre con abrigo gris" className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text resize-y" />
                    <span className="block mt-1">Se la pasamos al Director para las escenas que sugiere. No se lee ni se escribe en el vídeo.</span>
                  </label>
                  <label className="flex items-start gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={useAgents} onChange={(e) => { setUseAgents(e.target.checked); patchSharedCreatePrefs({ useAgents: e.target.checked }); }} disabled={busy} className="w-5 h-5 mt-0.5 accent-vf-accent" />
                    <span>Usar Director y Productor IA<span className="block text-xs text-vf-muted">Sugieren las escenas que dejes sin elegir y la voz, la música y la mezcla. Lo que elijas tú manda siempre.</span></span>
                  </label>
                  <label className="flex items-start gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={socialFinish} onChange={(e) => { setSocialFinish(e.target.checked); patchSharedCreatePrefs({ socialFinish: e.target.checked }); }} disabled={busy} className="w-5 h-5 mt-0.5 accent-vf-accent" />
                    <span>Acabado profesional para redes<span className="block text-xs text-vf-muted">Cortes más rápidos, subtítulos en la zona segura, audio a −14 LUFS y planos que llenan la pantalla. Solo en vertical 9:16.</span></span>
                  </label>
                  <label className="flex items-center gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={withMusic} onChange={(e) => setWithMusic(e.target.checked)} disabled={busy} className="w-5 h-5 accent-vf-accent" />
                    Música de fondo (pista real libre; sintética si no hay red)
                  </label>
                  <label className="flex items-start gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={withVoice} onChange={(e) => setWithVoice(e.target.checked)} disabled={busy} className="w-5 h-5 mt-0.5 accent-vf-accent" />
                    <span>Narración con la voz gratuita del sistema<span className="block text-xs text-vf-muted">En Windows usa la voz del sistema. Si no está disponible, el vídeo sale igualmente sin voz.</span></span>
                  </label>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <label htmlFor="vf-cta" className="block text-sm text-vf-subtle">Llamada a la acción (opcional)</label>
                      <input id="vf-cta" value={cta} maxLength={80} disabled={busy} onChange={(e) => setCta(e.target.value)} placeholder="Sígueme para más" className="w-full min-h-11 rounded-lg bg-vf-card border border-white/15 px-3 text-base focus:outline-none focus:border-vf-accent" />
                    </div>
                    <div>
                      <label htmlFor="vf-handle" className="block text-sm text-vf-subtle">Tu usuario (marca de agua, opcional)</label>
                      <input id="vf-handle" value={handle} maxLength={40} disabled={busy} onChange={(e) => setHandle(e.target.value)} placeholder="@tuusuario" className="w-full min-h-11 rounded-lg bg-vf-card border border-white/15 px-3 text-base focus:outline-none focus:border-vf-accent" />
                    </div>
                  </div>
                </div>

              {scriptMode && !withBrief && (
                <>
                {remixSection}
<div className="space-y-2">
                  <h2 className="text-sm font-semibold text-vf-subtle">3 · Escenas e imágenes</h2>
                  {planError && <p role="alert" className="text-sm text-vf-danger">{planError}</p>}
                  {(pendingRewrite || instructionsBlocked || undoScript !== null) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {(pendingRewrite || instructionsBlocked) && <button type="button" onClick={() => void rewriteWithAi()} disabled={busy || polishing} className="rounded-lg border border-vf-accent/60 px-3 py-1 text-sm text-vf-accent disabled:opacity-50">{polishing ? 'Reescribiendo…' : 'Reescribir con IA'}</button>}
                      {instructionsBlocked && <button type="button" onClick={() => { setInstructions({ text: script }); setWithBrief(true); }} disabled={busy} className="rounded-lg border border-vf-accent/60 px-3 py-1 text-sm text-vf-accent disabled:opacity-50">Seguir estas instrucciones</button>}
                      {undoScript !== null && <button type="button" onClick={undoRewrite} disabled={busy || polishing} className="rounded-lg border border-white/20 px-3 py-1 text-sm text-vf-subtle disabled:opacity-50">Deshacer</button>}
                      {polishError && <span role="alert" className="text-xs text-vf-danger">{polishError}</span>}
                    </div>
                  )}
                  {!planError && planScenes.length === 0 && <p className="text-sm text-vf-muted">Escribe tu guion y aquí aparecerán sus escenas.</p>}
                  {planScenes.length > 0 && pendingRewrite && <p className="text-xs text-vf-muted">Pulsa "Reescribir con IA" para pulir el guion (gancho, ritmo y cierre).</p>}
                  {planScenes.length > 0 && (
                    <ScenePlanEditor scenes={planScenes} edits={edits} onEdits={setEdits} script={script.trim()} aspect={aspect} mood={mood} disabled={busy} aiAvailable={aiAvailable} aiImageAvailable={aiImageAvailable} stickmanAvailable={Boolean(caps?.stickman?.available)} getConfig={() => cfgRef.current} onUploadingChange={setSceneUploading} suggested={agentsData ? stillSuggested(edits, agentsData.applied, agentsData.filled) : undefined} />
                  )}
                  {agentsNote && <p className="text-xs text-vf-muted">{agentsNote}</p>}
                </div>
                </>
              )}

              {!scriptMode && (<>
                {remixSection}
              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-vf-subtle">2 · Motor</h2>
                {loading && <p className="text-sm text-vf-muted">Comprobando qué motores están conectados…</p>}
                {!loading && loadError && (
                  <div role="alert" className="rounded-lg border border-vf-danger/40 bg-vf-danger/10 p-3 text-sm space-y-2">
                    <p className="flex gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden /> No hay conexión con el Gateway. {loadError}</p>
                    <button type="button" className={chip(false)} onClick={() => void loadEngines()}>Reintentar</button>
                  </div>
                )}
                {!loading && !loadError && aiChoices.length > 0 && (
                  <div className="space-y-2" role="radiogroup" aria-label="Motor de IA">
                    <label className={`flex gap-3 items-start rounded-lg border p-3 cursor-pointer ${selectedKey === 'auto' ? 'border-vf-accent bg-vf-accent/10' : 'border-white/15'}`}>
                      <input type="radio" name="motor" checked={selectedKey === 'auto'} onChange={() => setSelectedKey('auto')} disabled={busy} className="mt-0.5 w-5 h-5 shrink-0 accent-vf-accent" />
                      <span className="text-sm">
                        <b>Automático (recomendado)</b>
                        <span className="block text-vf-muted">Usará {aiChoices[0].label}: {aiChoices[0].note}.</span>
                      </span>
                    </label>
                    {aiChoices.length > 1 && (
                      <details className="rounded-lg border border-white/10 p-3">
                        <summary className="text-sm cursor-pointer min-h-8">Elegir otro motor ({aiChoices.length - 1} más)</summary>
                        <div className="mt-2 space-y-2">
                          {aiChoices.slice(1).map((c) => (
                            <label key={c.key} className={`flex gap-3 items-start rounded-lg border p-3 cursor-pointer ${selectedKey === c.key ? 'border-vf-accent bg-vf-accent/10' : 'border-white/15'}`}>
                              <input type="radio" name="motor" checked={selectedKey === c.key} onChange={() => setSelectedKey(c.key)} disabled={busy} className="mt-0.5 w-5 h-5 shrink-0 accent-vf-accent" />
                              <span className="text-sm"><b>{c.label}</b><span className="block text-vf-muted">{c.note}</span></span>
                            </label>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}
                {!loading && !loadError && aiChoices.length === 0 && advice && (
                  <div className="rounded-lg border border-white/15 bg-vf-card p-3 text-sm space-y-2">
                    <p className="font-semibold flex gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden />{advice.title}</p>
                    {advice.lines.map((l) => <p key={l} className="text-vf-subtle">{l}</p>)}
                    <button type="button" className={chip(false)} onClick={() => setTab('motores')}>Ver qué falta en cada motor</button>
                  </div>
                )}
                {!loading && !loadError && draftChoice && (
                  <label className={`flex gap-3 items-start rounded-lg border p-3 cursor-pointer ${selectedKey === draftChoice.key ? 'border-white/15 bg-vf-card' : 'border-white/15'}`}>
                    <input type="radio" name="motor" checked={selectedKey === draftChoice.key} onChange={() => setSelectedKey(draftChoice.key)} disabled={busy} className="mt-0.5 w-5 h-5 shrink-0 accent-amber-400" />
                    <span className="text-sm"><b>{draftChoice.label}</b><span className="block text-vf-muted">{draftChoice.note}</span></span>
                  </label>
                )}
              </div>

              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-vf-subtle">3 · Duración</h2>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Duración">
                  {(choice?.durations || []).map((d) => (
                    <button key={d} type="button" className={chip(effectiveDuration === d)} onClick={() => setDuration(d)} disabled={busy}>{d} s</button>
                  ))}
                  {!choice && <p className="text-sm text-vf-muted">Elige un motor para ver las duraciones posibles.</p>}
                </div>
              </div>
              </>)}

              <div>
                <button type="button" className="text-sm text-vf-muted underline cursor-pointer min-h-8" onClick={() => setShowConn((v) => !v)}>
                  Conexión con el Gateway {online ? '(conectado)' : '(sin conexión)'}
                </button>
                {showConn && (
                  <div className="mt-2 flex gap-2">
                    <input
                      aria-label="Dirección del Gateway"
                      value={gwUrlDraft}
                      onChange={(e) => setGwUrlDraft(e.target.value)}
                      inputMode="url"
                      className="flex-1 min-w-0 min-h-11 rounded-lg bg-vf-card border border-white/15 px-3 text-base"
                    />
                    <button type="button" className={chip(false)} onClick={saveGateway}>Probar</button>
                  </div>
                )}
              </div>
                </>)}
            </section>

            {/* Divisor redimensionable (solo escritorio) */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Cambiar el ancho de los paneles"
              aria-valuemin={28}
              aria-valuemax={70}
              aria-valuenow={split}
              tabIndex={0}
              onPointerDown={onSplitDown}
              onPointerMove={onSplitMove}
              onPointerUp={onSplitUp}
              onKeyDown={onSplitKey}
              className="hidden md:block w-2 shrink-0 cursor-col-resize bg-white/5 hover:bg-vf-accent/40 focus:bg-vf-accent/60 focus:outline-none touch-none"
            />

            {/* Panel derecho: resultado */}
                    <section className="p-4 md:flex-1 md:min-w-0 md:overflow-y-auto md:min-h-0 border-t md:border-t-0 md:border-l border-white/10" aria-label="Resultado" aria-live="polite">
          {phase === 'form' && (
            <p className="text-sm text-vf-muted">
              {scriptMode
                ? 'Configura el guion y las escenas para generar el vídeo en el Gateway.'
                : 'Elige prompt, formato y motor para generar el clip.'}
            </p>
          )}
          {phase === 'running' && (
            <div className="space-y-3 max-w-md">
              <p className="text-sm">
                {scriptMode ? 'Generando vídeo por escenas' : `Generando con ${usedChoice?.label || 'motor'}`}…{' '}
                {job ? `${Math.round(job.progress ?? 0)}%` : ''}
              </p>
              <div className="h-1.5 rounded bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-vf-accent transition-all"
                  style={{ width: `${Math.max(4, Math.min(100, job?.progress ?? 4))}%` }}
                />
              </div>
              <button type="button" className={chip(false)} onClick={() => void cancel()}>
                Cancelar
              </button>
            </div>
          )}
          {phase === 'done' && outputUrl && (
            <div className="space-y-3 max-w-md">
              <p className="text-xs text-vf-subtle">
                {scriptMode
                  ? scriptOriginLabel(job?.result?.sceneSources, job?.result?.aiUsed)
                  : originLabel(usedChoice)}
              </p>
              <GatewayVideo url={outputUrl} className="w-full rounded-lg bg-black max-h-[60vh]" />
              {scriptMode && job?.result?.sceneSources && job.result.sceneSources.length > 0 && (
                <ul className="space-y-1 text-xs text-vf-muted list-disc pl-4">
                  {job.result.sceneSources.map((r) => (
                    <li key={r.scene}>{describeSceneReport(r)}</li>
                  ))}
                </ul>
              )}
              {scriptMode && (
                <>
                <TeamReport
                  job={{ character: job?.result?.character, inspection: inspected.inspection, inspectionStatus: inspected.status }}
                  onFix={fixWithInspector} autoFix={false} fixNote={fixNote}
                  publishJobId={job?.status === 'completed' ? job.id : null} />
                </>)}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={chip(false)} onClick={() => void download()}>
                  <Download className="w-4 h-4 inline mr-1" aria-hidden />
                  Descargar
                </button>
                {onUseClip && (
                  <button type="button" className={chip(true)} onClick={() => onUseClip(outputUrl)}>
                    Usar en escena activa
                  </button>
                )}
                <button type="button" className={chip(false)} onClick={reset}>
                  <RotateCcw className="w-4 h-4 inline mr-1" aria-hidden />
                  Nuevo
                </button>
              </div>
            </div>
          )}
              {phase === 'error' && (
                <div role="alert" className="space-y-3 rounded-lg border border-vf-danger/40 bg-vf-danger/10 p-3">
                  <p className="text-sm">{message || 'No se pudo crear el vídeo.'}</p>
                  <button type="button" className={chip(false)} onClick={reset}>Volver a intentar</button>
                </div>
              )}
              {message && phase === 'done' && <p className="mt-2 text-sm text-vf-danger">{message}</p>}
            </section>
          </main>

          <footer className="shrink-0 border-t border-white/10 p-3 flex items-center gap-3">
            <button
              type="button"
              disabled={!submitCheck.ok || busy || (phase === 'done' && !fixApplied)}
              onClick={() => void generate()}
              className="flex-1 min-h-12 rounded-lg bg-vf-accent disabled:bg-white/10 disabled:text-vf-faint text-vf-on-accent text-base font-semibold cursor-pointer disabled:cursor-not-allowed"
            >
              {busy ? (scriptMode ? 'Produciendo…' : 'Generando…') : scriptMode ? 'Producir vídeo' : choice?.type === 'draft' ? 'Crear animación (sin IA)' : 'Crear vídeo'}
            </button>
            {!submitCheck.ok && phase === 'form' && <p className="text-xs text-vf-muted flex-1">{submitCheck.reason}</p>}
          </footer>
        </>
      )}
    </div>
  );
}



