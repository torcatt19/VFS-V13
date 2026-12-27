import { useCallback, useEffect, useRef, useState } from 'react';
import { Clapperboard, Download, RefreshCw, RotateCcw, Settings2, Sparkles, X } from 'lucide-react';
import { GatewayVideo } from './resources/GatewayVideo.tsx';
import { EasyRemixCard } from './resources/EasyRemixCard.tsx';
import { MyVideosPanel } from './resources/MyVideosPanel.tsx';
import { checkGatewayHealth, gwFetch, loadGatewayConfig, type GatewayConfig } from '../studio/gatewayClient.ts';
import { TeamReport, useJobInspection } from './TeamReport.tsx';
import { shouldAutoFix } from '../studio/teamReport.ts';
import { radarFormulasEnabled } from '../studio/radarV9Client.ts';
import {
  directorBrief,
  directorProduce,
  getProduceLocalCapabilities,
  instructionsHint,
  directorScript,
  getDirectorHealth,
  directorRetry,
  fetchVideoObjectUrl,
  getDirectorPresets,
  getSingleJob,
  resolveOutputUrl,
  type AgentNoteView,
  type DirectorHealth,
  type DirectorPresets,
  type DirectorRequest,
  type DirectorRun,
  type PlanScene,
  type ProduceLocalCapabilities,
  type SingleJobView,
} from '../studio/enginesClient.ts';
import { AGENT_LABELS, BRAND_KEY, EMPTY_BRAND, STATUS_LABEL, brandToRequestFields, bumpVariant, canCreateEasy, easyHeadline, joinSceneTexts, nextStep, parseBrand, variantsFor, type BrandProfile } from '../studio/easyCreateView.ts';
import { SCRIPT_MOODS, SCRIPT_SUBTITLE_STYLES, buildSceneOverrides, describeSceneReport, resizeEdits, socialFinishFor, type SceneEdit } from '../studio/createVideoView.ts';
import { PREFS_CHANGED_EVENT, hasSavedPref, loadSharedCreatePrefs, patchSharedCreatePrefs, type SharedCreatePrefs } from '../studio/sharedCreatePrefs.ts';
import { ScenePlanEditor } from './ScenePlanEditor.tsx';
import { chip } from '../ui/styles.ts';
import { button, optionCard } from '../ui/styles.ts';
import { CharacterPicker } from './CharacterPicker.tsx';
import { BriefEditor, useBriefDraft } from './BriefEditor.tsx';
import { applyBrief, briefReady } from '../studio/videoBrief.ts';
import { readCharacterSelection, toRequestCharacter } from '../studio/characterSelection.ts';
const card = optionCard;
const btn = button('secondary');

interface Props {
  onClose?: () => void;
  standalone?: boolean;
  /** Dentro del Studio (Modo fácil): sin capa a pantalla completa ni cabecera propia; la barra superior del Studio manda. */
  embedded?: boolean;
  onAdvanced: () => void;
}

type Phase = 'form' | 'running' | 'done' | 'error';


/** Vía fácil: texto + para qué es + dónde se publica + un botón. El director elige formato, rutas y reintentos. */
export function EasyCreatePanel({ onClose, standalone = false, embedded = false, onAdvanced }: Props) {
  const [presets, setPresets] = useState<DirectorPresets | null>(null);
  const [online, setOnline] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  // Presupuesto para vídeo IA de pago: solo aparece si el Gateway tiene activado el gasto (VF_ALLOW_PAID_VIDEO_ENGINES=1).
  const [allowPaid, setAllowPaid] = useState(false);
  const [videoBudget, setVideoBudget] = useState(0);
  // Estilo visual: el Director decide por escena, o todo el vídeo como animación de palitos (Stickman, si está instalado).
  const [visualStyle, setVisualStyle] = useState<'auto' | 'stickman'>('auto');
  const [purpose, setPurpose] = useState<string | null>(null);
  const [platform, setPlatform] = useState<'vertical' | 'horizontal'>('vertical');
  const [brand, setBrand] = useState<BrandProfile>(() => { try { return parseBrand(window.localStorage.getItem(BRAND_KEY)); } catch { return { ...EMPTY_BRAND }; } });
  const [inputMode, setInputMode] = useState<'text' | 'idea' | 'brief'>('text');
  const [instructions, setInstructions] = useBriefDraft();
  const [remixOverrides, setRemixOverrides] = useState<Array<{ kind: 'video'; url: string } | null> | null>(null);
  const [remixNote, setRemixNote] = useState<string | null>(null);
  const [sourceRemixAssetId, setSourceRemixAssetId] = useState<string | null>(null);
  const [useRemixClips, setUseRemixClips] = useState(true);
  const [idea, setIdea] = useState('');
  // Duración pedida en unas instrucciones pegadas («de 30 segundos»): el guion se escribe a esa medida.
  const [ideaSec, setIdeaSec] = useState<number | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [scriptNote, setScriptNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [health, setHealth] = useState<DirectorHealth | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  // Preferencias compartidas con el Modo IA (mismo almacenamiento): lo que cambias aquí se ve allí y al revés.
  const [prefs, setPrefs] = useState<SharedCreatePrefs>(() => loadSharedCreatePrefs());
  const updatePrefs = (patch: Partial<SharedCreatePrefs>) => {
    setPrefs(patchSharedCreatePrefs(patch));
  };
  // Plan de escenas visible (opcional): lo que la persona toca viaja como sceneOverrides; el resto lo decide el Director.
  const [plan, setPlan] = useState<{ text: string; scenes: PlanScene[] } | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planEdits, setPlanEdits] = useState<SceneEdit[]>([]);
  const [planTouched, setPlanTouched] = useState<boolean[]>([]);
  const [planVariants, setPlanVariants] = useState<number[]>([]);
  const [caps, setCaps] = useState<ProduceLocalCapabilities | null>(null);
  const [editTexts, setEditTexts] = useState<string[]>([]);
  const [variants, setVariants] = useState<number[]>([]);
  const [retouchVoice, setRetouchVoice] = useState<'auto' | 'femenina' | 'masculina'>('auto');
  const [phase, setPhase] = useState<Phase>('form');
  const [run, setRun] = useState<DirectorRun | null>(null);
  const [agents, setAgents] = useState<AgentNoteView[]>([]);
  const [job, setJob] = useState<SingleJobView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const reqRef = useRef<DirectorRequest | null>(null);
  const keptRef = useRef<{ job: SingleJobView; attempt: number } | null>(null);
  const cfgRef = useRef<GatewayConfig>(loadGatewayConfig());
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelled = useRef(false);
  // Informe del equipo: el Inspector mira el vídeo terminado una vez; «Corregir» hace un único reintento dirigido por vídeo.
  const MAX_TARGETED = 1;
  const [targetedDone, setTargetedDone] = useState(0);
  const [fixBusy, setFixBusy] = useState(false);
  const [fixNote, setFixNote] = useState<string | null>(null);
  const fixingRef = useRef(false);
  const autoFiredFor = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const status = await checkGatewayHealth(loadGatewayConfig());
      if (!mounted.current) return;
      cfgRef.current = { ...loadGatewayConfig(), baseUrl: status.resolvedBaseUrl || loadGatewayConfig().baseUrl };
      setOnline(Boolean(status.online));
      if (!status.online) {
        setLoadError(status.connectionError || status.authError || 'No se pudo conectar con el Gateway.');
        return;
      }
      const p = await getDirectorPresets(cfgRef.current);
      if (mounted.current) setPresets(p);
    } catch (e) {
      if (mounted.current) {
        setOnline(false);
        setLoadError(e instanceof Error ? e.message : 'No se pudo leer el estado del Gateway.');
      }
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onChange = (e: Event) => { const d = (e as CustomEvent<SharedCreatePrefs>).detail; if (d) setPrefs(d); };
    window.addEventListener(PREFS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, onChange);
  }, []);
  useEffect(() => {
    if (!online) return;
    void getProduceLocalCapabilities(cfgRef.current).then((c) => { if (mounted.current) setCaps(c); }).catch(() => { if (mounted.current) setCaps(null); });
  }, [online]);
  // Si cambia el texto, las escenas cambian: el plan visto y sus ajustes ya no valen.
  useEffect(() => { setPlan(null); setPlanError(null); setPlanEdits([]); setPlanTouched([]); setPlanVariants([]); }, [text]);

  const loadHealth = useCallback(async () => {
    setHealthBusy(true);
    try { const h = await getDirectorHealth(cfgRef.current); if (mounted.current) setHealth(h); } catch { if (mounted.current) setHealth(null); } finally { if (mounted.current) setHealthBusy(false); }
  }, []);
  useEffect(() => { if (online) void loadHealth(); }, [online, loadHealth]);
  useEffect(() => {
    if (!online) return;
    void gwFetch<{ budget?: { allowPaid?: boolean } }>(cfgRef.current, '/v1/render/video/models', { method: 'GET' }, 10000)
      .then((r) => setAllowPaid(Boolean(r.budget?.allowPaid)))
      .catch(() => setAllowPaid(false));
  }, [online]);

  const updateBrand = (patch: Partial<BrandProfile>) => {
    setBrand((b) => {
      const next = { ...b, ...patch };
      try { window.localStorage.setItem(BRAND_KEY, JSON.stringify(next)); } catch { /* sin almacenamiento */ }
      return next;
    });
  };

  async function writeScript() {
    if (!purpose || writing) return;
    setWriting(true); setScriptNote(null);
    try {
      const r = await directorScript(cfgRef.current, idea.trim(), purpose, ideaSec, { useRadarFormulas: radarFormulasEnabled() });
      if (!mounted.current) return;
      setText(r.text); setInputMode('text');
      setScriptNote({ ok: r.source === 'ia', text: r.note });
    } catch (e) {
      if (mounted.current) setScriptNote({ ok: false, text: e instanceof Error ? e.message : 'No se pudo escribir el guion.' });
    } finally { if (mounted.current) setWriting(false); }
  }

  const pickPurpose = (id: string) => {
    setPurpose(id);
    const p = presets?.purposes.find((x) => x.id === id);
    if (p) setPlatform(p.defaultPlatform);
  };

  const stickmanReady = health?.items.some((i) => i.id === 'stickman' && i.status === 'ok') ?? false;
  const check = inputMode !== 'brief' ? canCreateEasy(text, purpose, online)
    : !online ? { ok: false, reason: 'Enciende el Gateway para poder crear.' }
    : !briefReady(instructions.brief ?? null) ? { ok: false, reason: 'Escribe tus instrucciones y pulsa «Preparar las escenas».' }
    : !purpose ? { ok: false, reason: 'Elige para qué es el vídeo.' } : { ok: true, reason: '' };

  function follow(r: DirectorRun, fails = 0) {
    timer.current = setTimeout(async () => {
      if (!mounted.current || cancelled.current) return;
      try {
        const j = await getSingleJob(cfgRef.current, r.jobId);
        if (!mounted.current || cancelled.current) return;
        setJob(j);
        const step = nextStep(j, r.attempt, r.maxAttempts);
        if (step.kind === 'wait') return follow(r);
        if (step.kind === 'done') {
          setPhase('done');
          return;
        }
        if (step.kind === 'giveup') {
          const kept = keptRef.current;
          if (kept) { setPhase('done'); setJob(kept.job); setMessage('El último intento falló; te dejo la mejor versión que salió antes.'); }
          else { setPhase('error'); setMessage(`No se pudo crear el vídeo tras ${r.maxAttempts} rutas distintas: ${step.reason}`); }
          return;
        }
        // retry: guardamos el vídeo defectuoso (si completó) por si el reintento falla también
        if (j.status === 'completed') keptRef.current = { job: j, attempt: r.attempt };
        try {
          const next = await directorRetry(cfgRef.current, r.jobId, reqRef.current ?? undefined, r.attempt);
          if (!mounted.current || cancelled.current) return;
          setRun(next);
          setAgents((a) => [...a, ...next.agents.filter((n) => n.agent === 'productor').slice(0, 1)]);
          setJob(null);
          follow(next);
        } catch (e) {
          if (j.status === 'completed') { setPhase('done'); setMessage('No pude reintentar; te dejo este resultado (el control de calidad marcó algo).'); }
          else { setPhase('error'); setMessage(e instanceof Error ? e.message : 'No se pudo reintentar.'); }
        }
      } catch (e) {
        if (fails >= 5) {
          setPhase('error');
          setMessage(e instanceof Error ? e.message : 'Se perdió la conexión con el Gateway.');
          return;
        }
        follow(r, fails + 1);
      }
    }, 2500);
  }

  const textRef = useRef(text);
  textRef.current = text;

  /** «Ver plan de escenas»: opcional. Si falla, se muestra el motivo y se puede crear igualmente. */
  async function loadPlan() {
    if (!purpose || !check.ok || planBusy) return;
    const planText = text.trim();
    setPlanBusy(true); setPlanError(null);
    try {
      const r = await directorBrief(cfgRef.current, { text: planText, purpose, platform });
      if (!mounted.current || textRef.current.trim() !== planText) return;
      const texts = r.sceneTexts ?? [];
      if (texts.length === 0) throw new Error('El Gateway no devolvió las escenas. Puedes crear el vídeo igualmente: el Director las decide.');
      const each = r.totalDurationSec / texts.length;
      const scenes: PlanScene[] = texts.map((t, i) => ({ index: i, text: t, durationSec: r.sceneDurations?.[i] ?? each }));
      setPlan({ text: planText, scenes });
      setPlanEdits(resizeEdits([], scenes.length));
      setPlanTouched(scenes.map(() => false));
      setPlanVariants([]);
    } catch (e) {
      if (mounted.current) { setPlan(null); setPlanError(e instanceof Error ? e.message : 'No se pudo preparar el plan.'); }
    } finally { if (mounted.current) setPlanBusy(false); }
  }

  function onPlanEdits(next: SceneEdit[]) {
    setPlanTouched((t) => next.map((e, i) => Boolean(t[i]) || JSON.stringify(e) !== JSON.stringify(planEdits[i])));
    setPlanEdits(next);
  }

  async function create(over?: { text: string; variants?: number[]; voice?: 'auto' | 'femenina' | 'masculina'; purpose?: string; platform?: 'vertical' | 'horizontal'; freeOnly?: boolean }) {
    const brief = !over && inputMode === 'brief' ? instructions.brief : undefined;
    const useText = (over?.text ?? text).trim();
    const usePurpose = over?.purpose ?? purpose;
    const usePlatform = over?.platform ?? platform;
    if (!usePurpose || !(brief ? check.ok : canCreateEasy(useText, usePurpose, online).ok)) return;
    cancelled.current = false;
    setPhase('running'); setMessage(null); setJob(null); keptRef.current = null;
    setTargetedDone(0); setFixNote(null); autoFiredFor.current = null;
    try {
      const fields = brandToRequestFields(brand);
            const aiSyncedPrefs = loadSyncedAiModePrefs();
      const livePlan = !over && plan && plan.text === useText ? plan : null;
      const sceneOverrides = livePlan ? buildSceneOverrides(planEdits, planTouched) : (remixOverrides && remixOverrides.some(Boolean) ? remixOverrides : undefined);
      const planVariantsUsed = livePlan && planVariants.length === livePlan.scenes.length && planVariants.some((v) => v > 0) ? planVariants : undefined;
      const base: DirectorRequest = {
        text: useText,
        purpose: usePurpose,
        platform: usePlatform,
        ...fields,
        ...(aiSyncedPrefs.handle.trim() ? { handle: aiSyncedPrefs.handle.trim() } : {}),
        ...(aiSyncedPrefs.cta.trim() ? { cta: aiSyncedPrefs.cta.trim() } : {}),
        useAgents: aiSyncedPrefs.useAgents,
        ...(radarFormulasEnabled() ? { useRadarFormulas: true } : {}),
        // «Acabado profesional para redes»: solo con la preferencia activada y formato vertical (9:16).
        ...(socialFinishFor(loadSharedCreatePrefs().socialFinish, usePlatform === 'vertical' ? '9:16' : '16:9') ? { finishPreset: 'social_pro' as const } : {}),
        ...(sceneOverrides ? { sceneOverrides } : {}),
        ...(sourceRemixAssetId ? { sourceRemixAssetId, useRemixClips } : {}),
        ...(planVariantsUsed ? { variants: planVariantsUsed } : {}),
        character: toRequestCharacter(readCharacterSelection()),
        ...({
          visualMood: aiSyncedPrefs.mood,
          subtitleStyle: aiSyncedPrefs.subStyle,
          // Música y voz solo viajan si la persona las guardó a propósito: si no, el Director decide como siempre.
          ...(hasSavedPref('withMusic') ? { withMusic: aiSyncedPrefs.withMusic } : {}),
          ...(hasSavedPref('withVoice') ? { withVoice: aiSyncedPrefs.withVoice } : {}),
        } as Record<string, unknown>), ...(over?.voice && over.voice !== 'auto' ? { voice: over.voice } : {}), ...(over?.variants ? { variants: over.variants } : {}), ...(!over?.freeOnly && allowPaid && videoBudget > 0 ? { videoBudgetUsd: videoBudget } : {}), ...(visualStyle === 'stickman' && stickmanReady ? { visualStyle: 'stickman' as const } : {}) };
      const req = brief ? applyBrief(base, brief) : base;
      reqRef.current = req;
      const r = await directorProduce(cfgRef.current, req);
      if (!mounted.current) return;
      setRun(r); setAgents(r.agents);
      setEditTexts(r.sceneTexts ?? []);
      setVariants(over?.variants && over.variants.length === (r.sceneTexts?.length ?? 0) ? over.variants : []);
      follow(r);
    } catch (e) {
      const hint = instructionsHint(e);
      if (hint && mounted.current) {
        setPhase('form');
        // Lo pegado eran órdenes («Hazme un vídeo de 30 s sobre…»): no se narra; se pasa entero a «Con instrucciones» para seguirlas.
        if (!over) {
          setInputMode('brief'); setInstructions({ text: useText });
          setScriptNote({ ok: true, text: 'Esto son instrucciones, no el texto que se va a decir. Pulsa «Preparar las escenas» y las sigo.' });
          return;
        }
        setInputMode('idea');
        if (hint.idea) setIdea(hint.idea);
        setIdeaSec(hint.durationSec);
        setScriptNote({ ok: false, text: `${hint.message}${hint.durationSec ? ` Lo ajustaré a unos ${hint.durationSec} s.` : ''}` });
        return;
      }
      setPhase('error');
      setMessage(e instanceof Error ? e.message : 'No se pudo empezar.');
    }
  }

  async function surpriseMe() {
    if (!online || writing || busy) return;

    const ideas = [
      'El extraño lugar de la Tierra donde las brújulas pueden volverse locas y la ciencia intenta explicarlo.',
      'Un mensaje misterioso recibido desde el espacio y las hipótesis que despierta.',
      'El animal que parece tener superpoderes y puede sobrevivir a condiciones extremas.',
      'Una ciudad antigua que desapareció y las pistas que todavía cuentan su historia.',
      'Qué pasaría si la humanidad perdiera Internet durante siete días.',
      'El inquietante experimento científico que cambió nuestra forma de entender la memoria.',
      'Tres inventos cotidianos que nacieron de accidentes inesperados.',
      'Una historia de ciencia ficción sobre el último ser humano que despierta en la Tierra.'
    ];

    const selectedIdea = ideas[Math.floor(Math.random() * ideas.length)];
    setWriting(true);
    setIdea(selectedIdea);
    setIdeaSec(35);
    setPurpose('viral');
    setPlatform('vertical');
    setScriptNote({ ok: true, text: 'Idea seleccionada. Preparando el guion...' });

    try {
      const result = await directorScript(cfgRef.current, selectedIdea, 'viral', 35, { useRadarFormulas: radarFormulasEnabled() });
      if (!mounted.current) return;

      setText(result.text);
      setInputMode('text');
      setScriptNote({
        ok: result.source === 'ia',
        text: result.source === 'ia'
          ? `Guion generado con IA. ${result.note}`
          : `Guion de plantilla; no se pudo confirmar generación con IA. ${result.note}`
      });

      if (!canCreateEasy(result.text, 'viral', online).ok) {
        setScriptNote({ ok: false, text: 'El guion no pasó la validación. No se inició la producción.' });
        return;
      }

      await create({
        text: result.text,
        purpose: 'viral',
        platform: 'vertical',
        freeOnly: true
      });
    } catch (error) {
      if (mounted.current) {
        setScriptNote({
          ok: false,
          text: error instanceof Error ? error.message : 'No se pudo preparar el vídeo.'
        });
      }
    } finally {
      if (mounted.current) setWriting(false);
    }
  }
  function reset() {
    cancelled.current = true;
    if (timer.current) clearTimeout(timer.current);
    setPhase('form'); setJob(null); setRun(null); setAgents([]); setMessage(null); keptRef.current = null;
    setTargetedDone(0); setFixNote(null); autoFiredFor.current = null;
  }

  async function download() {
    const url = resolveOutputUrl(cfgRef.current, job?.outputUrl);
    if (!url) return;
    try {
      const blobUrl = await fetchVideoObjectUrl(cfgRef.current, url);
      const a = document.createElement('a');
      a.href = blobUrl; a.download = `viral-factory-${Date.now()}.mp4`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (e) { setMessage(e instanceof Error ? e.message : 'No se pudo descargar.'); }
  }

  const outputUrl = resolveOutputUrl(cfgRef.current, job?.outputUrl);
  const busy = phase === 'running';
  const inspected = useJobInspection(() => cfgRef.current, phase === 'done' && job?.status === 'completed' ? job.id : null);

  /** Reintento dirigido con lo que halló el Inspector. Un 409 «ya se corrigió» se muestra como aviso, no como error. */
  async function fixWithInspector() {
    if (fixingRef.current || !job || !run || phase !== 'done') return;
    if (targetedDone >= MAX_TARGETED) { setFixNote('Este vídeo ya se corrigió una vez; no lo repito para no gastar créditos. Si no te convence, créalo de nuevo.'); return; }
    fixingRef.current = true; setFixBusy(true); setFixNote(null);
    try {
      const next = await directorRetry(cfgRef.current, job.id, reqRef.current ?? undefined, run.attempt);
      if (!mounted.current) return;
      keptRef.current = { job, attempt: run.attempt };
      if (next.targeted) setTargetedDone((n) => n + 1);
      cancelled.current = false;
      setRun(next); setAgents(next.agents);
      setJob(null); setPhase('running'); setMessage(null);
      follow(next);
    } catch (e) {
      if (!mounted.current) return;
      const msg = e instanceof Error ? e.message : 'No se pudo corregir el vídeo.';
      if (/ya se corrigi/i.test(msg)) setTargetedDone(MAX_TARGETED);
      setFixNote(msg);
    } finally { fixingRef.current = false; if (mounted.current) setFixBusy(false); }
  }
  const fixRef = useRef(fixWithInspector);
  fixRef.current = fixWithInspector;
  useEffect(() => {
    if (inspected.status !== 'ready' || !inspected.jobId || autoFiredFor.current === inspected.jobId) return;
    autoFiredFor.current = inspected.jobId;
    if (shouldAutoFix(inspected.inspection, prefs.autoFix, targetedDone, MAX_TARGETED)) void fixRef.current();
  }, [inspected.status, inspected.jobId, inspected.inspection, prefs.autoFix, targetedDone]);
  const current = presets?.purposes.find((p) => p.id === purpose);

  return (
    <div role={standalone || embedded ? undefined : 'dialog'} aria-modal={standalone || embedded ? undefined : true} aria-label="Crear mi vídeo" className={`${embedded ? 'h-full' : 'fixed inset-0 z-[1000]'} flex flex-col ${embedded ? 'bg-transparent' : 'bg-vf-bg'} text-vf-text`}>
      {!embedded && <header className="shrink-0 flex items-center gap-2 px-3 min-h-14 border-b border-white/10">
        <Clapperboard className="w-5 h-5 text-vf-accent" aria-hidden />
        <h1 className="text-base font-semibold flex-1 truncate">Crear mi vídeo</h1>
        <button type="button" className={btn} onClick={onAdvanced} disabled={busy}><Settings2 className="w-4 h-4 inline mr-1" aria-hidden />Modo avanzado</button>
        {!standalone && onClose && (
          <button type="button" onClick={onClose} aria-label="Cerrar" className="min-h-11 min-w-11 grid place-items-center rounded-lg border border-white/15 cursor-pointer"><X className="w-5 h-5" /></button>
        )}
      </header>}

      <main className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-5">
          {!online && (
            <div role="alert" className="rounded-xl border border-vf-warn/40 bg-vf-warn/10 p-3 text-sm space-y-2">
              <p>{loadError ? `El Gateway no responde: ${loadError}` : 'Conectando con el Gateway…'}</p>
              <p className="text-xs text-vf-subtle">Abre «Encender Viral Factory.bat» y pulsa «Reintentar».</p>
              <button type="button" className={btn} onClick={() => void load()}>Reintentar</button>
            </div>
          )}

          {online && (
            <details className="rounded-xl border border-white/10 p-3 text-sm" aria-label="Estado de tu equipo">
              <summary className="cursor-pointer min-h-8 font-medium">Qué puede hacer tu equipo hoy{health ? <span className="text-xs text-vf-muted"> · {health.items.filter((i) => i.status === 'ok').length} de {health.items.length} listos</span> : null}</summary>
              <div className="mt-3 space-y-2">
                {health ? (
                  <>
                    <p className="text-vf-subtle">{health.summary}</p>
                    <ul className="space-y-2">
                      {health.items.map((i) => (
                        <li key={i.id} className="rounded-lg bg-vf-card p-2">
                          <span className="font-medium">{STATUS_LABEL[i.status].dot} {i.label}</span> <span className="text-xs text-vf-muted">· {STATUS_LABEL[i.status].text}</span>
                          <p className="text-xs text-vf-subtle">{i.detail}</p>
                          {i.howTo && <p className="text-xs text-vf-accent">Cómo activarlo: {i.howTo}</p>}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : <p className="text-xs text-vf-muted">{healthBusy ? 'Revisando…' : 'No se pudo leer el estado.'}</p>}
                <button type="button" className={btn} onClick={() => void loadHealth()} disabled={healthBusy}><RefreshCw className="w-4 h-4 inline mr-1" aria-hidden />Actualizar</button>
              </div>
            </details>
          )}

          {phase === 'form' && (
            <>
              <section className="space-y-2" aria-label="Tu texto">
                <h2 className="text-lg font-semibold">1 · ¿Qué quieres decir en tu vídeo?</h2>
                <div className="flex gap-2" role="radiogroup" aria-label="Cómo quieres empezar">
                  <button type="button" role="radio" aria-checked={inputMode === 'text'} className={card(inputMode === 'text')} onClick={() => setInputMode('text')}><span className="block font-medium">Tengo el texto</span></button>
                  <button type="button" role="radio" aria-checked={inputMode === 'idea'} className={card(inputMode === 'idea')} onClick={() => setInputMode('idea')}><span className="block font-medium">Solo tengo una idea</span></button>
                  <button type="button" role="radio" aria-checked={inputMode === 'brief'} className={card(inputMode === 'brief')} onClick={() => {
                    // Si las instrucciones ya se leyeron en otro modo, se recupera también lo que pedían.
                    if (inputMode !== 'brief' && instructions.brief) { setPurpose(instructions.brief.purpose); if (instructions.brief.platform) setPlatform(instructions.brief.platform); }
                    setInputMode('brief'); setScriptNote(null);
                  }}><span className="block font-medium">Con instrucciones</span></button>
                </div>
                {inputMode === 'brief' ? (
                  <>
                    {scriptNote && <p role="status" className={`text-xs ${scriptNote.ok ? 'text-vf-ok' : 'text-vf-warn'}`}>{scriptNote.text}</p>}
                    <BriefEditor value={instructions} getConfig={() => cfgRef.current} online={online} disabled={busy} purpose={purpose ?? undefined} onChange={setInstructions}
                      onUnderstood={(b) => { setScriptNote(null); setPurpose(b.purpose); if (b.platform) setPlatform(b.platform); }} />
                  </>
                ) : inputMode === 'text' ? (
                  <>
                    <textarea id="vf-easy-text" aria-label="Tu texto" rows={6} maxLength={2400} value={text} onChange={(e) => { setText(e.target.value); setScriptNote(null); }}
                      placeholder="Escribe o pega lo que se va a decir. Una o varias frases cortas, por ejemplo un consejo, una historia o tu oferta."
                      className="w-full rounded-xl bg-vf-card border border-white/15 px-3 py-3 text-base focus:outline-none focus:border-vf-accent" />
                    <div className="flex items-center justify-between text-xs text-vf-muted">
                      <span>{text.trim().length} / 2400 caracteres</span>
                      {current && <button type="button" className="underline cursor-pointer min-h-8" onClick={() => setText(current.example)}>Usar un ejemplo</button>}
                    </div>
                    {scriptNote && <p role="status" className={`text-xs ${scriptNote.ok ? 'text-vf-ok' : 'text-vf-warn'}`}>{scriptNote.text}</p>}
                  </>
                ) : (
                  <>
                    <textarea id="vf-easy-idea" aria-label="Tu idea" rows={3} maxLength={300} value={idea} onChange={(e) => setIdea(e.target.value)}
                      placeholder="Cuéntame la idea en una frase. Por ejemplo: por qué la constancia gana al talento."
                      className="w-full rounded-xl bg-vf-card border border-white/15 px-3 py-3 text-base focus:outline-none focus:border-vf-accent" />
                    <button type="button" className={`${btn} w-full`} disabled={!purpose || idea.trim().length < 8 || writing || !online} onClick={() => void writeScript()}>
                      <Sparkles className="w-4 h-4 inline mr-1" aria-hidden />{writing ? 'Escribiendo tu guion…' : 'Escribir mi guion'}
                    </button>
                    <p className="text-xs text-vf-muted">{purpose ? 'Podrás leerlo y editarlo antes de crear el vídeo.' : 'Primero elige para qué es el vídeo (paso 2).'}</p>
                    {scriptNote && <p role="alert" className="text-xs text-vf-warn">{scriptNote.text}</p>}
                  </>
                )}
                {remixNote && (remixOverrides || sourceRemixAssetId) && (
                  <div className="flex items-center justify-between gap-2 text-xs rounded-lg border border-vf-ok/30 bg-vf-ok/10 text-vf-ok px-2.5 py-1.5">
                    <span>{remixNote}</span>
                    <button type="button" className="underline cursor-pointer" onClick={() => { setRemixOverrides(null); setSourceRemixAssetId(null); setRemixNote(null); }}>Quitar vídeo/clips</button>
                  </div>
                )}
                <details className="rounded-xl border border-white/10 bg-vf-card/60 p-2.5" open={Boolean(sourceRemixAssetId || remixOverrides)}>
                  <summary className="cursor-pointer text-sm font-medium select-none">
                    Opcional · Reutilizar clips de un vídeo base (disponible en ambos modos)
                  </summary>
                  <div className="mt-2">
                    <EasyRemixCard
                      gatewayConfig={cfgRef.current}
                      platform={platform}
                      initialScript={text}
                      objective={current?.label || ''}
                      sourceRemixAssetId={sourceRemixAssetId}
                      useRemixClips={useRemixClips}
                      onChangeUseRemix={setUseRemixClips}
                      onPrepared={(info) => {
                        setSourceRemixAssetId(info.sourceAssetId);
                        setUseRemixClips(true);
                        setRemixNote(`Vídeo listo (${info.fileName}): ${info.clipCount} fragmentos reales disponibles para que el equipo decida.`);
                      }}
                      onClear={() => {
                        setSourceRemixAssetId(null);
                        setRemixNote(null);
                      }}
                      onApplyAdvancedOverrides={(overrides, sceneTexts, note) => {
                        setText(sceneTexts.join('\n'));
                        setRemixOverrides(overrides);
                        setRemixNote(note);
                        setInputMode('text');
                      }}
                    />
                  </div>
                </details>
              </section>

              {inputMode === 'text' && (
                <section className="space-y-2" aria-label="Plan de escenas">
                  <button type="button" className={btn} disabled={!check.ok || planBusy || !online} onClick={() => void loadPlan()}>
                    {planBusy ? 'Preparando el plan…' : plan ? 'Actualizar plan de escenas' : 'Ver plan de escenas'}
                  </button>
                  <p className="text-xs text-vf-muted">Opcional: mira cómo se divide tu texto y cambia lo que quieras de una escena. Las que no toques las decide el Director.</p>
                  {planError && <p role="alert" className="text-xs text-vf-warn">{planError} Puedes crear el vídeo igualmente.</p>}
                  {plan && (
                    <details className="rounded-xl border border-white/10 p-3 text-sm" aria-label="Ajustar escenas">
                      <summary className="cursor-pointer min-h-8 font-medium">Ajustar escenas <span className="text-xs text-vf-muted">· {plan.scenes.length} escenas{planTouched.some(Boolean) ? ` · ${planTouched.filter(Boolean).length} ajustadas por ti` : ''}</span></summary>
                      <div className="mt-3 space-y-2">
                        <ScenePlanEditor scenes={plan.scenes} edits={planEdits} onEdits={onPlanEdits} script={plan.text} aspect={platform === 'vertical' ? '9:16' : '16:9'} mood={prefs.mood} disabled={busy}
                          aiAvailable={Boolean(caps?.aiVideo?.available)} aiImageAvailable={Boolean(caps?.aiImage?.available)} stickmanAvailable={Boolean(caps?.stickman?.available)} getConfig={() => cfgRef.current}
                          variants={planVariants} onBumpVariant={(i) => setPlanVariants((v) => bumpVariant(v, i, plan.scenes.length))} showGenerative={false} />
                      </div>
                    </details>
                  )}
                </section>
              )}

              <section className="space-y-2" aria-label="Para qué es">
                <h2 className="text-lg font-semibold">2 · ¿Para qué es?</h2>
                <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Finalidad del vídeo">
                  {(presets?.purposes ?? []).map((p) => (
                    <button key={p.id} type="button" role="radio" aria-checked={purpose === p.id} className={card(purpose === p.id)} onClick={() => pickPurpose(p.id)}>
                      <span className="block font-medium">{p.label}</span>
                      <span className="block text-xs text-vf-muted">{p.hint}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="space-y-2" aria-label="Dónde se publica">
                <h2 className="text-lg font-semibold">3 · ¿Dónde lo vas a publicar?</h2>
                <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Plataforma">
                  {(presets?.platforms ?? []).map((p) => (
                    <button key={p.id} type="button" role="radio" aria-checked={platform === p.id} className={card(platform === p.id)} onClick={() => setPlatform(p.id)}>
                      <span className="block font-medium">{p.label}</span>
                      <span className="block text-xs text-vf-muted">{p.hint}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="space-y-2" aria-label="Estilo visual">
                <h2 className="text-lg font-semibold">Estilo visual</h2>
                <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Estilo visual">
                  <button type="button" role="radio" aria-checked={visualStyle === 'auto'} className={card(visualStyle === 'auto')} onClick={() => setVisualStyle('auto')}>
                    <span className="block font-medium">Híbrido IA + PC</span>
                    <span className="block text-xs text-vf-muted">Combina IA generativa y recursos locales del PC (Stickman, 2.5D y FFmpeg) en una sola escalera.</span>
                  </button>
                  <button type="button" role="radio" aria-checked={visualStyle === 'stickman'} disabled={!stickmanReady} className={`${card(visualStyle === 'stickman')} ${stickmanReady ? '' : 'opacity-50 cursor-not-allowed'}`} onClick={() => stickmanReady && setVisualStyle('stickman')}>
                    <span className="block font-medium">PC / Stickman + IA</span>
                    <span className="block text-xs text-vf-muted">{stickmanReady ? 'Explicativo, dibujado a mano (Stickman Video Director). Gratis, en tu PC.' : 'Falta «Instalar Stickman.bat» en la carpeta del proyecto.'}</span>
                  </button>
                </div>
              </section>

              <details className="rounded-xl border border-white/10 p-3 text-sm" aria-label="Ajustes del vídeo">
                <summary className="cursor-pointer min-h-8 font-medium">Ajustes del vídeo <span className="text-xs text-vf-muted">(los mismos que en el Modo IA)</span></summary>
                <div className="mt-3 space-y-3">
                  <div className="space-y-1">
                    <p className="text-sm text-vf-subtle" id="vf-easy-sub-lbl">Subtítulos</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-labelledby="vf-easy-sub-lbl">
                      {SCRIPT_SUBTITLE_STYLES.map((o) => <button key={o.id} type="button" aria-pressed={prefs.subStyle === o.id} className={chip(prefs.subStyle === o.id)} onClick={() => updatePrefs({ subStyle: o.id })}>{o.label}</button>)}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm text-vf-subtle" id="vf-easy-mood-lbl">Ambiente visual</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-labelledby="vf-easy-mood-lbl">
                      {SCRIPT_MOODS.map((o) => <button key={o.id} type="button" aria-pressed={prefs.mood === o.id} className={chip(prefs.mood === o.id)} onClick={() => updatePrefs({ mood: o.id })}>{o.label}</button>)}
                    </div>
                  </div>
                  <label className="flex items-center gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={prefs.withMusic} onChange={(e) => updatePrefs({ withMusic: e.target.checked })} className="w-5 h-5 accent-vf-accent" />
                    Música de fondo (sintética, sin derechos)
                  </label>
                  <label className="flex items-start gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={prefs.withVoice} onChange={(e) => updatePrefs({ withVoice: e.target.checked })} className="w-5 h-5 mt-0.5 accent-vf-accent" />
                    <span>Narración con voz<span className="block text-xs text-vf-muted">Si la voz no está disponible, el vídeo sale igualmente sin voz.</span></span>
                  </label>
                  <label className="flex items-start gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={prefs.socialFinish} onChange={(e) => updatePrefs({ socialFinish: e.target.checked })} className="w-5 h-5 mt-0.5 accent-vf-accent" />
                    <span>Acabado profesional para redes<span className="block text-xs text-vf-muted">Cortes más rápidos, subtítulos en la zona segura, audio a −14 LUFS y planos que llenan la pantalla. Solo en vertical 9:16.</span></span>
                  </label>
                  <label className="flex items-start gap-3 min-h-11 text-sm cursor-pointer">
                    <input type="checkbox" checked={prefs.useAgents} onChange={(e) => updatePrefs({ useAgents: e.target.checked })} className="w-5 h-5 mt-0.5 accent-vf-accent" />
                    <span>Mejorar con agentes IA<span className="block text-xs text-vf-muted">Apagado: el Director usa solo las reglas de siempre.</span></span>
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-xs text-vf-muted">Llamada a la acción final
                      <input value={prefs.cta} maxLength={80} onChange={(e) => updatePrefs({ cta: e.target.value })} placeholder={current?.cta ?? 'Sígueme para más'} className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text focus:outline-none focus:border-vf-accent" />
                    </label>
                    <label className="text-xs text-vf-muted">Tu @usuario (marca de agua)
                      <input value={prefs.handle} maxLength={40} onChange={(e) => updatePrefs({ handle: e.target.value.replace(/\s/g, '') })} placeholder="@tuusuario" className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text focus:outline-none focus:border-vf-accent" />
                    </label>
                  </div>
                </div>
              </details>

              <section className="space-y-2" aria-label="Personaje"><CharacterPicker cfg={cfgRef.current} disabled={busy} /></section>
              {allowPaid && (
                <label className="block rounded-xl border border-vf-warn/40 bg-vf-warn/10 p-3 text-sm space-y-1">
                  <span className="font-medium">Presupuesto para vídeo IA de pago (USD, total del vídeo)</span>
                  <input type="number" min={0} max={50} step={0.5} value={videoBudget} onChange={(e) => setVideoBudget(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} className="w-32 rounded-vf border border-white/15 bg-vf-card px-2 py-1" />
                  <span className="block text-xs text-vf-muted">0 = solo motores gratis. El Director nunca supera este total; cada escena usa el techo de coste del motor.</span>
                </label>
              )}
              <details className="rounded-xl border border-white/10 p-3 text-sm" aria-label="Mi marca">
                <summary className="cursor-pointer min-h-8 font-medium">Mi marca <span className="text-xs text-vf-muted">(se guarda en este navegador y se aplica a todos tus vídeos; @usuario, llamada a la acción y subtítulos están en «Ajustes del vídeo»)</span></summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-vf-muted">Voz
                    <select value={brand.voice} onChange={(e) => updateBrand({ voice: e.target.value as BrandProfile['voice'] })} className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text">
                      <option value="auto">Automática</option><option value="femenina">Femenina</option><option value="masculina">Masculina</option>
                    </select>
                  </label>
                </div>
                <p className="mt-2 text-xs text-vf-faint">Todavía no se pueden guardar logo ni colores: el montaje aún no los admite. La voz femenina/masculina se respeta con la voz neuronal de Edge (necesita Internet); con la voz de respaldo de Windows puede no coincidir.</p>
              </details>

            </>
          )}

          {phase !== 'form' && (
            <section aria-label="Equipo de producción" className="space-y-3">
              <h2 className="text-lg font-semibold">{busy ? 'Tu equipo está trabajando' : phase === 'done' ? 'Así se hizo' : 'Esto fue lo que pasó'}</h2>
              <ul className="space-y-2">
                {agents.map((a, i) => (
                  <li key={`${a.agent}-${i}`} className="rounded-xl border border-white/10 bg-vf-card p-3 text-sm">
                    <b>{AGENT_LABELS[a.agent].icon} {AGENT_LABELS[a.agent].name}:</b> <span className="text-vf-subtle">{a.text}</span>
                  </li>
                ))}
              </ul>
              {busy && (
                <div className="space-y-2" role="status" aria-live="polite">
                  <div className="h-2 rounded bg-white/10 overflow-hidden"><div className="h-full bg-vf-accent transition-all" style={{ width: `${Math.max(4, Math.round(job?.progress ?? 0))}%` }} /></div>
                  <p className="text-sm text-vf-subtle">Intento {run?.attempt ?? 1} de {run?.maxAttempts ?? 3} · {run?.strategy ?? 'preparando'} · {Math.round(job?.progress ?? 0)}%</p>
                  {job?.logs?.length ? <p className="text-xs text-vf-muted">{job.logs[job.logs.length - 1]}</p> : null}
                  <p className="text-xs text-vf-faint">Suele tardar unos minutos, según cuántas escenas tenga. Puedes dejar esta pantalla abierta.</p>
                </div>
              )}
            </section>
          )}

          {phase === 'done' && outputUrl && (
            <section className="space-y-3" aria-label="Resultado">
              <p className="inline-block rounded px-2 py-1 text-xs font-semibold bg-vf-ok/20 text-vf-ok">{easyHeadline(job?.result?.sceneSources, run?.attempt ?? 1)}</p>
              <GatewayVideo url={outputUrl} className="w-full rounded-xl bg-black max-h-[60vh]" />
              {message && <p className="text-sm text-vf-warn">{message}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={`${btn} border-vf-accent text-vf-accent`} onClick={() => void download()}><Download className="w-4 h-4 inline mr-1" aria-hidden />Descargar</button>
                <button type="button" className={btn} onClick={reset}><RotateCcw className="w-4 h-4 inline mr-1" aria-hidden />Crear otro</button>
              </div>
              <TeamReport
                job={{ agents, agentsRun: run?.agentsRun, character: job?.result?.character, inspection: inspected.inspection, inspectionStatus: inspected.status }}
                onFix={() => void fixWithInspector()} autoFix={prefs.autoFix} onAutoFixChange={(v) => updatePrefs({ autoFix: v })} fixBusy={fixBusy} fixNote={fixNote}
                publishJobId={job?.status === 'completed' ? job.id : null} />
              {job?.result?.sceneSources && job.result.sceneSources.length > 0 && (
                <details className="rounded-lg border border-white/10 p-3 text-xs text-vf-subtle">
                  <summary className="cursor-pointer min-h-8 text-sm">De dónde salió cada escena</summary>
                  <ul className="mt-2 space-y-1 list-disc pl-4">{job.result.sceneSources.map((r) => <li key={r.scene}>{describeSceneReport(r)}</li>)}</ul>
                </details>
              )}
              {job?.result?.music?.source === 'library' && job.result.music.credit && (
                <p className="text-xs text-vf-subtle">🎵 {job.result.music.credit}. <span className="text-vf-muted">Si la licencia es CC BY, copia este crédito en la descripción al publicar.</span></p>
              )}
              {job?.result?.music?.source === 'synthetic' && <p className="text-xs text-vf-muted">🎵 Música sintética de respaldo (no se pudo traer una pista real).</p>}
              {run && run.upgrades.length > 0 && (
                <details className="rounded-lg border border-white/10 p-3 text-xs text-vf-subtle">
                  <summary className="cursor-pointer min-h-8 text-sm"><Sparkles className="w-4 h-4 inline mr-1" aria-hidden />¿Cómo mejorar aún más la calidad?</summary>
                  <ul className="mt-2 space-y-1 list-disc pl-4">{run.upgrades.map((u) => <li key={u}>{u}</li>)}</ul>
                </details>
              )}
              {reqRef.current?.briefScenes && <button type="button" className={btn} onClick={reset}>✏️ Cambiar las escenas y rehacerlo</button>}
              {editTexts.length > 0 && !reqRef.current?.briefScenes && (
                <details className="rounded-lg border border-white/10 p-3 text-sm" aria-label="Retocar este vídeo">
                  <summary className="cursor-pointer min-h-8 font-medium">✏️ Retocar este vídeo</summary>
                  <div className="mt-3 space-y-3">
                    <p className="text-xs text-vf-muted">Cambia lo que se dice en cada escena, pide «otra toma» del vídeo de una escena o cambia la voz. Al rehacer se vuelve a producir todo el vídeo.</p>
                    {editTexts.map((t, i) => (
                      <div key={i} className="space-y-1">
                        <label htmlFor={`vf-easy-sc-${i}`} className="block text-xs text-vf-muted">Escena {i + 1}{variants[i] ? ` · otra toma ×${variants[i]}` : ''}</label>
                        <textarea id={`vf-easy-sc-${i}`} rows={2} maxLength={400} value={t} onChange={(e) => setEditTexts((a) => a.map((x, k) => (k === i ? e.target.value : x)))} className="w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm focus:outline-none focus:border-vf-accent" />
                        <button type="button" className="text-xs underline cursor-pointer min-h-8" onClick={() => setVariants((v) => bumpVariant(v, i, editTexts.length))}>Otra toma de esta escena</button>
                      </div>
                    ))}
                    <label className="block text-xs text-vf-muted">Voz
                      <select value={retouchVoice} onChange={(e) => setRetouchVoice(e.target.value as typeof retouchVoice)} className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text">
                        <option value="auto">Como en mi marca</option><option value="femenina">Femenina</option><option value="masculina">Masculina</option>
                      </select>
                    </label>
                    <button type="button" className={`${btn} border-vf-accent text-vf-accent`} onClick={() => { const joined = joinSceneTexts(editTexts); setText(joined); void create({ text: joined, variants: variantsFor(variants, editTexts.length), voice: retouchVoice }); }}>
                      <RotateCcw className="w-4 h-4 inline mr-1" aria-hidden />Rehacer con estos cambios
                    </button>
                  </div>
                </details>
              )}
              <p className="text-xs text-vf-faint">El control automático solo detecta clips vacíos, negros o congelados; la calidad visual la juzgas tú.</p>
            </section>
          )}

          {online && <MyVideosPanel gatewayConfig={cfgRef.current} refreshKey={phase === 'done' ? 1 : 0} />}

          {phase === 'error' && (
            <div role="alert" className="space-y-3 rounded-xl border border-vf-danger/40 bg-vf-danger/10 p-3">
              <p className="text-sm">{message || 'No se pudo crear el vídeo.'}</p>
              <button type="button" className={btn} onClick={reset}>Volver a intentar</button>
            </div>
          )}
        </div>
      </main>

      {phase === 'form' && (
        <footer className="shrink-0 border-t border-white/10 p-3">
          <div className="max-w-2xl mx-auto flex items-center gap-3">
            <button type="button" disabled={!online || writing || busy} onClick={() => void surpriseMe()}
              className="flex-1 min-h-12 rounded-vf-lg border border-vf-primary/50 bg-white/5 text-sm font-semibold hover:bg-white/10 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed">
              {writing ? 'Preparando...' : '✨ Sorpréndeme'}
            </button>
            <button type="button" disabled={!check.ok} onClick={() => void create()}
              className="flex-1 min-h-12 rounded-vf-lg vf-grad-primary disabled:bg-none disabled:bg-white/10 disabled:text-vf-faint text-base font-semibold shadow-[0_6px_24px_rgba(139,92,246,0.4)] cursor-pointer disabled:cursor-not-allowed">
              Crear mi vídeo
            </button>
            {!check.ok && <p className="text-xs text-vf-muted flex-1">{check.reason}</p>}
          </div>
        </footer>
      )}
    </div>
  );
}

// --- VFS AI Mode Alignment Bridge (EasyCreatePanel <-> Modo IA) ---
import { loadSyncedAiModePrefs, saveSyncedAiCharacterMode, type VfsSyncedAiPrefs } from '../studio/vfsAiPanelSync';

export function readEasyPanelAiAlignedPrefs(): VfsSyncedAiPrefs {
  return loadSyncedAiModePrefs();
}

export function updateEasyPanelCharacterMode(mode: 'auto' | 'pause_side' | 'walk_across' | 'none') {
  return saveSyncedAiCharacterMode(mode);
}

