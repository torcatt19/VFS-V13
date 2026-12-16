import { useCallback, useEffect, useRef, useState } from 'react';
import { Clapperboard, Download, RefreshCw, RotateCcw, Settings2, Sparkles, X } from 'lucide-react';
import { GatewayVideo } from './resources/GatewayVideo.tsx';
import { MyVideosPanel } from './resources/MyVideosPanel.tsx';
import { checkGatewayHealth, gwFetch, loadGatewayConfig, type GatewayConfig } from '../studio/gatewayClient.ts';
import {
  directorProduce,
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
  type SingleJobView,
} from '../studio/enginesClient.ts';
import { AGENT_LABELS, BRAND_KEY, EMPTY_BRAND, STATUS_LABEL, brandToRequestFields, bumpVariant, canCreateEasy, easyHeadline, joinSceneTexts, nextStep, parseBrand, variantsFor, type BrandProfile } from '../studio/easyCreateView.ts';
import { describeSceneReport } from '../studio/createVideoView.ts';
import { button, optionCard } from '../ui/styles.ts';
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
  const [inputMode, setInputMode] = useState<'text' | 'idea'>('text');
  const [idea, setIdea] = useState('');
  // Duración pedida en unas instrucciones pegadas («de 30 segundos»): el guion se escribe a esa medida.
  const [ideaSec, setIdeaSec] = useState<number | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [scriptNote, setScriptNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [health, setHealth] = useState<DirectorHealth | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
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
      const r = await directorScript(cfgRef.current, idea.trim(), purpose, ideaSec);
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
  const check = canCreateEasy(text, purpose, online);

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

  async function create(over?: { text: string; variants?: number[]; voice?: 'auto' | 'femenina' | 'masculina'; purpose?: string; platform?: 'vertical' | 'horizontal'; freeOnly?: boolean }) {
    const useText = (over?.text ?? text).trim();
    const usePurpose = over?.purpose ?? purpose;
    const usePlatform = over?.platform ?? platform;
    if (!usePurpose || !canCreateEasy(useText, usePurpose, online).ok) return;
    cancelled.current = false;
    setPhase('running'); setMessage(null); setJob(null); keptRef.current = null;
    try {
      const fields = brandToRequestFields(brand);
      const req: DirectorRequest = { text: useText, purpose: usePurpose, platform: usePlatform, ...fields, ...(over?.voice && over.voice !== 'auto' ? { voice: over.voice } : {}), ...(over?.variants ? { variants: over.variants } : {}), ...(!over?.freeOnly && allowPaid && videoBudget > 0 ? { videoBudgetUsd: videoBudget } : {}), ...(visualStyle === 'stickman' && stickmanReady ? { visualStyle: 'stickman' as const } : {}) };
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
        // Lo pegado eran órdenes («Hazme un vídeo de 30 s sobre…»): no se narra; se pasa a «Solo tengo una idea» con la idea lista.
        setPhase('form'); setInputMode('idea');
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
      const result = await directorScript(cfgRef.current, selectedIdea, 'viral', 35);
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
        <div className="max-w-2xl mx-auto p-4 space-y-6">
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
                </div>
                {inputMode === 'text' ? (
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
              </section>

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

              {allowPaid && (
                <label className="block rounded-xl border border-vf-warn/40 bg-vf-warn/10 p-3 text-sm space-y-1">
                  <span className="font-medium">Presupuesto para vídeo IA de pago (USD, total del vídeo)</span>
                  <input type="number" min={0} max={50} step={0.5} value={videoBudget} onChange={(e) => setVideoBudget(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} className="w-32 rounded-vf border border-white/15 bg-vf-card px-2 py-1" />
                  <span className="block text-xs text-vf-muted">0 = solo motores gratis. El Director nunca supera este total; cada escena usa el techo de coste del motor.</span>
                </label>
              )}
              <details className="rounded-xl border border-white/10 p-3 text-sm" aria-label="Mi marca">
                <summary className="cursor-pointer min-h-8 font-medium">Mi marca <span className="text-xs text-vf-muted">(se guarda en este navegador y se aplica a todos tus vídeos)</span></summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-vf-muted">Tu @usuario
                    <input value={brand.handle} maxLength={40} onChange={(e) => updateBrand({ handle: e.target.value.replace(/\s/g, '') })} placeholder="@tuusuario" className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text focus:outline-none focus:border-vf-accent" />
                  </label>
                  <label className="text-xs text-vf-muted">Llamada a la acción final
                    <input value={brand.cta} maxLength={80} onChange={(e) => updateBrand({ cta: e.target.value })} placeholder={current?.cta ?? 'Sígueme para más'} className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text focus:outline-none focus:border-vf-accent" />
                  </label>
                  <label className="text-xs text-vf-muted">Estilo de subtítulos
                    <select value={brand.subtitleStyle} onChange={(e) => updateBrand({ subtitleStyle: e.target.value as BrandProfile['subtitleStyle'] })} className="mt-1 w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm text-vf-text">
                      <option value="auto">Automático según para qué es</option><option value="hormozi">Grandes y dinámicos</option><option value="minimalist">Limpios y discretos</option><option value="gaming">Llamativos</option><option value="cinema">Elegantes tipo cine</option>
                    </select>
                  </label>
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
                  <p className="text-xs text-vf-faint">Suele tardar de uno a dos minutos. Puedes dejar esta pantalla abierta.</p>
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
              {editTexts.length > 0 && (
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
