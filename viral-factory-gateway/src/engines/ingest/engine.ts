import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GatewayConfig } from '../../core/config.js';
import type { TtlCache } from '../../core/cache.js';
import { assertAllowedIngestUrl } from '../../core/security.js';
import type { AiRouterEngine, TranscriptSegment } from '../ai/router.js';

const execFileAsync = promisify(execFile);

export type IngestPlatform =
  | 'youtube'
  | 'youtube_kids'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'vimeo';

export interface ClassifiedUrl {
  platform: IngestPlatform;
  kind: 'video' | 'channel';
  normalizedUrl: string;
  videoId?: string;
  channelHandle?: string;
  channelId?: string;
}

export interface PeakClipSuggestion {
  id: string;
  start: number;
  end: number;
  duration: number;
  title: string;
  hookScore: number;
  reason: string;
  transcriptExcerpt: string;
}

export interface ViralSkeleton {
  formatName: string;
  hookType: string;
  hookVerbalPattern: string;
  hookVisualPattern: string;
  estimatedCutPaceSec: number;
  retentionBeats: Array<{
    phase: string;
    timeRange: string;
    purpose: string;
    editorDirection: string;
  }>;
  whyItWorks: string;
  reusableFormula: string;
  suggestedIdeas: string[];
  suggestedScriptSeed: {
    topic: string;
    hook: string;
    cta: string;
    durationSec: number;
    scenes: Array<{
      orden: number;
      bloque: string;
      locucion_es: string;
      texto_en_pantalla: string;
      efecto_camara: string;
      transicion: string;
      duracion: number;
    }>;
  };
}

export interface IngestedVideoResult {
  cached: boolean;
  platform: IngestPlatform;
  url: string;
  videoId: string;
  metadata: {
    title: string;
    author: string;
    channelId?: string;
    channelUrl?: string;
    durationSec: number;
    views: number;
    likes: number;
    comments: number;
    thumbnailUrl: string;
    publishedAt?: string;
    hashtags: string[];
    description: string;
  };
  transcript: {
    source: 'youtube_captions' | 'yt_dlp_subtitles' | 'whisper' | 'unavailable';
    language: string;
    fullText: string;
    segments: TranscriptSegment[];
  };
  peakClips: PeakClipSuggestion[];
  viralSkeleton: ViralSkeleton;
}

export interface ChannelVideoSummary {
  videoId: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  views: number;
  durationSec: number;
  publishedAt?: string;
  outlierRatio: number;
  isOutlier: boolean;
}

export interface IngestedChannelResult {
  cached: boolean;
  platform: IngestPlatform;
  channelUrl: string;
  channelName: string;
  channelId?: string;
  medianViews: number;
  topPatterns: string[];
  videos: ChannelVideoSummary[];
}

export function classifySocialUrl(rawUrl: string): ClassifiedUrl {
  const parsed = assertAllowedIngestUrl(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  if (host.includes('youtubekids.com') || host.includes('youtube.com') || host === 'youtu.be') {
    const platform: IngestPlatform = host.includes('youtubekids.com') ? 'youtube_kids' : 'youtube';
    const watchId = parsed.searchParams.get('v');
    const shortMatch = pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{6,15})/);
    const youtuBeMatch = host === 'youtu.be' ? pathname.match(/^\/([A-Za-z0-9_-]{6,15})/) : null;
    const videoId = watchId || shortMatch?.[1] || youtuBeMatch?.[1];
    if (videoId) {
      return {
        platform,
        kind: 'video',
        normalizedUrl: `https://www.youtube.com/watch?v=${videoId}`,
        videoId,
      };
    }

    const handleMatch = pathname.match(/^\/(@[A-Za-z0-9._-]+)/);
    const channelIdMatch = pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]+)/);
    const customMatch = pathname.match(/^\/(?:c|user)\/([A-Za-z0-9._-]+)/);
    return {
      platform,
      kind: 'channel',
      normalizedUrl: parsed.toString(),
      channelHandle: handleMatch?.[1] || customMatch?.[1],
      channelId: channelIdMatch?.[1],
    };
  }

  if (host.includes('tiktok.com')) {
    const vidMatch = pathname.match(/\/video\/(\d{8,24})/);
    const handleMatch = pathname.match(/^\/(@[A-Za-z0-9._]+)/);
    if (vidMatch || host.startsWith('vm.') || host.startsWith('vt.')) {
      return {
        platform: 'tiktok',
        kind: 'video',
        normalizedUrl: parsed.toString(),
        videoId: vidMatch?.[1],
        channelHandle: handleMatch?.[1],
      };
    }
    return {
      platform: 'tiktok',
      kind: 'channel',
      normalizedUrl: parsed.toString(),
      channelHandle: handleMatch?.[1],
    };
  }

  if (host.includes('instagram.com')) {
    const reelMatch = pathname.match(/^\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
    if (reelMatch) {
      return {
        platform: 'instagram',
        kind: 'video',
        normalizedUrl: `https://www.instagram.com/reel/${reelMatch[1]}/`,
        videoId: reelMatch[1],
      };
    }
    const profileMatch = pathname.match(/^\/([A-Za-z0-9._]+)\/?/);
    return {
      platform: 'instagram',
      kind: 'channel',
      normalizedUrl: parsed.toString(),
      channelHandle: profileMatch?.[1] ? `@${profileMatch[1]}` : undefined,
    };
  }

  if (host.includes('facebook.com') || host === 'fb.watch') {
    const isVideo = host === 'fb.watch' || /\/(?:reel|watch|videos)\b/i.test(pathname);
    return {
      platform: 'facebook',
      kind: isVideo ? 'video' : 'channel',
      normalizedUrl: parsed.toString(),
      videoId: parsed.searchParams.get('v') || pathname.match(/\/(?:reel|videos)\/(\d+)/)?.[1],
    };
  }

  return {
    platform: 'vimeo',
    kind: /\/\d+/.test(pathname) ? 'video' : 'channel',
    normalizedUrl: parsed.toString(),
    videoId: pathname.match(/\/(\d+)/)?.[1],
  };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseYouTubeTimedTextXml(xml: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const regex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const start = Number.parseFloat(match[1]) || 0;
    const dur = Number.parseFloat(match[2] || '2.5') || 2.5;
    const text = decodeXmlEntities(match[3].replace(/<[^>]+>/g, ' '));
    if (text) {
      segments.push({
        start: Number(start.toFixed(2)),
        end: Number((start + dur).toFixed(2)),
        text,
      });
    }
  }
  return segments;
}

const HOOK_TRIGGER_PATTERNS: Array<{ re: RegExp; weight: number; label: string }> = [
  { re: /\?/, weight: 14, label: 'pregunta directa de retención' },
  { re: /\b(\d+|uno|dos|tres|cinco|diez|top|secretos?|errores?|claves?|steps?|mistakes?|secrets?)\b/i, weight: 16, label: 'estructura de lista / número concreto' },
  { re: /\b(nunca|jamás|nadie|mentira|cuidado|deja de|stop|never|nobody|secret|truth|verdad)\b/i, weight: 18, label: 'gatillo de curiosidad o ruptura de creencia' },
  { re: /\b(mira|escucha|espera|aquí|fíjate|watch|look|here is|this is why|por eso)\b/i, weight: 12, label: 'llamado de atención visual' },
  { re: /\b(dinero|ventas|viral|millones|gratis|rápido|hoy|ahora|free|money|fast|today)\b/i, weight: 11, label: 'alto valor percibido / urgencia' },
];

export function detectPeakClips(
  segments: TranscriptSegment[],
  durationSec: number,
  maxClips = 4
): PeakClipSuggestion[] {
  if (!segments.length) {
    const total = Math.max(15, Math.round(durationSec || 30));
    const clipLen = Math.min(25, total);
    return [
      {
        id: 'clip_intro_hook',
        start: 0,
        end: clipLen,
        duration: clipLen,
        title: 'Bloque de apertura (Gancho 0–25s)',
        hookScore: 76,
        reason: 'Segmento inicial con mayor probabilidad de gancho visual (sin subtítulos disponibles).',
        transcriptExcerpt: '',
      },
    ];
  }

  // Group segments into sliding ~18-30s windows
  const windows: Array<{
    start: number;
    end: number;
    text: string;
    score: number;
    reasons: string[];
  }> = [];

  for (let i = 0; i < segments.length; i++) {
    const start = segments[i].start;
    let end = segments[i].end;
    const texts: string[] = [];
    let j = i;
    while (j < segments.length && segments[j].end - start <= 28) {
      texts.push(segments[j].text);
      end = segments[j].end;
      j++;
    }
    const winDur = Math.max(1, end - start);
    if (winDur < 6 && i < segments.length - 1) continue;

    const joined = texts.join(' ').trim();
    const wordCount = joined.split(/\s+/).filter(Boolean).length;
    const wordsPerSec = wordCount / winDur;

    let score = 52;
    const reasons: string[] = [];
    if (i === 0) {
      score += 12;
      reasons.push('apertura inmediata del video');
    }
    if (wordsPerSec >= 2.2 && wordsPerSec <= 4.2) {
      score += 10;
      reasons.push(`ritmo verbal óptimo (${wordsPerSec.toFixed(1)} pal/s)`);
    }
    for (const rule of HOOK_TRIGGER_PATTERNS) {
      if (rule.re.test(joined)) {
        score += rule.weight;
        reasons.push(rule.label);
      }
    }

    windows.push({
      start: Number(start.toFixed(1)),
      end: Number(end.toFixed(1)),
      text: joined,
      score: Math.min(99, score),
      reasons: reasons.slice(0, 3),
    });
  }

  windows.sort((a, b) => b.score - a.score);

  const selected: PeakClipSuggestion[] = [];
  for (const w of windows) {
    if (selected.length >= maxClips) break;
    const overlaps = selected.some((s) => !(w.end <= s.start + 3 || w.start >= s.end - 3));
    if (overlaps) continue;
    const firstSentence = w.text.split(/[.!?]/)[0]?.trim() || w.text.slice(0, 68);
    selected.push({
      id: `clip_${selected.length + 1}_${Math.round(w.start)}s`,
      start: w.start,
      end: w.end,
      duration: Number((w.end - w.start).toFixed(1)),
      title: firstSentence.slice(0, 72),
      hookScore: w.score,
      reason: w.reasons.length ? w.reasons.join(' · ') : 'Alta densidad narrativa reutilizable',
      transcriptExcerpt: w.text.slice(0, 320),
    });
  }

  return selected.sort((a, b) => a.start - b.start);
}

export function computeChannelOutliers(
  rawVideos: Array<{
    videoId: string;
    title: string;
    url: string;
    thumbnailUrl: string;
    views: number;
    durationSec: number;
    publishedAt?: string;
  }>
): { medianViews: number; videos: ChannelVideoSummary[] } {
  if (!rawVideos.length) return { medianViews: 0, videos: [] };
  const sortedViews = rawVideos.map((v) => v.views).sort((a, b) => a - b);
  const mid = Math.floor(sortedViews.length / 2);
  const median =
    sortedViews.length % 2 === 0
      ? Math.round((sortedViews[mid - 1] + sortedViews[mid]) / 2)
      : sortedViews[mid];
  const safeMedian = Math.max(1, median);

  const videos: ChannelVideoSummary[] = rawVideos
    .map((v) => {
      const ratio = Number((v.views / safeMedian).toFixed(2));
      return {
        ...v,
        outlierRatio: ratio,
        isOutlier: ratio >= 1.8 && v.views >= 1000,
      };
    })
    .sort((a, b) => b.outlierRatio - a.outlierRatio || b.views - a.views);

  return { medianViews: median, videos };
}

export class IngestEngine {
  constructor(
    private readonly config: GatewayConfig,
    private readonly cache: TtlCache<unknown>,
    private readonly aiEngine: AiRouterEngine
  ) {}

  getHealth(): { enabled: boolean; status: 'online' | 'disabled' } {
    return {
      enabled: this.config.engines.ingest.enabled,
      status: this.config.engines.ingest.enabled ? 'online' : 'disabled',
    };
  }

  private async fetchYouTubeDirect(videoId: string, preferredLang = 'es'): Promise<{
    metadata: IngestedVideoResult['metadata'];
    segments: TranscriptSegment[];
    transcriptLang: string;
  }> {
    let title = `YouTube Video ${videoId}`;
    let author = 'youtube_creator';
    let channelId: string | undefined;
    let durationSec = 0;
    let views = 0;
    let likes = 0;
    let comments = 0;
    let description = '';
    const thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    let segments: TranscriptSegment[] = [];
    let transcriptLang = preferredLang;

    // 1) Fast oEmbed
    try {
      const oe = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (oe.ok) {
        const d = (await oe.json()) as { title?: string; author_name?: string };
        if (d.title) title = d.title;
        if (d.author_name) author = d.author_name;
      }
    } catch {
      // ignore oEmbed failure and continue
    }

    // 2) Watch page player response for real metadata + native captions
    try {
      const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=${encodeURIComponent(preferredLang)}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': `${preferredLang},en;q=0.8`,
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const playerMatch = html.match(/ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\});\s*(?:var\s|window\[|<\/script>)/);
        if (playerMatch?.[1]) {
          const player = JSON.parse(playerMatch[1]) as {
            videoDetails?: {
              title?: string;
              author?: string;
              channelId?: string;
              lengthSeconds?: string;
              viewCount?: string;
              shortDescription?: string;
            };
            captions?: {
              playerCaptionsTracklistRenderer?: {
                captionTracks?: Array<{ baseUrl?: string; languageCode?: string }>;
              };
            };
          };
          const vd = player.videoDetails;
          if (vd) {
            title = vd.title || title;
            author = vd.author || author;
            channelId = vd.channelId;
            durationSec = Number.parseInt(vd.lengthSeconds || '0', 10) || 0;
            views = Number.parseInt(vd.viewCount || '0', 10) || 0;
            description = vd.shortDescription || '';
          }
          const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
          const picked =
            tracks.find((t) => (t.languageCode || '').startsWith(preferredLang)) ||
            tracks.find((t) => (t.languageCode || '').startsWith('en')) ||
            tracks[0];
          if (picked?.baseUrl) {
            transcriptLang = picked.languageCode || preferredLang;
            const capRes = await fetch(picked.baseUrl, { signal: AbortSignal.timeout(10_000) });
            if (capRes.ok) {
              const xml = await capRes.text();
              segments = parseYouTubeTimedTextXml(xml);
            }
          }
        }
      }
    } catch {
      // fall through to optional YouTube Data API or yt-dlp
    }

    // 3) Optional YouTube Data API v3 enrichment
    if (this.config.youtubeDataApiKey) {
      try {
        const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(this.config.youtubeDataApiKey)}`;
        const apiRes = await fetch(apiUrl, { signal: AbortSignal.timeout(8000) });
        if (apiRes.ok) {
          const data = (await apiRes.json()) as {
            items?: Array<{
              snippet?: { title?: string; channelTitle?: string; channelId?: string; description?: string; publishedAt?: string };
              statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
            }>;
          };
          const item = data.items?.[0];
          if (item?.snippet) {
            title = item.snippet.title || title;
            author = item.snippet.channelTitle || author;
            channelId = item.snippet.channelId || channelId;
            description = item.snippet.description || description;
          }
          if (item?.statistics) {
            views = Number.parseInt(item.statistics.viewCount || String(views), 10) || views;
            likes = Number.parseInt(item.statistics.likeCount || '0', 10) || likes;
            comments = Number.parseInt(item.statistics.commentCount || '0', 10) || comments;
          }
        }
      } catch {
        // non-fatal
      }
    }

    const hashtags = Array.from(new Set((`${title} ${description}`.match(/#[\wáéíóúñÁÉÍÓÚÑ0-9_]+/g) || []).slice(0, 12)));
    return {
      metadata: {
        title,
        author,
        channelId,
        channelUrl: channelId ? `https://www.youtube.com/channel/${channelId}` : undefined,
        durationSec,
        views,
        likes,
        comments,
        thumbnailUrl,
        hashtags,
        description: description.slice(0, 1200),
      },
      segments,
      transcriptLang,
    };
  }

  private async runYtDlpJson(args: string[]): Promise<Record<string, unknown> | null> {
    if (!this.config.engines.ingest.enableYtDlpFallback) return null;
    try {
      const { stdout } = await execFileAsync(this.config.ytDlpBin, args, {
        shell: false,
        timeout: this.config.ingestTimeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      });
      return JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private buildDeterministicSkeleton(
    metadata: IngestedVideoResult['metadata'],
    peakClips: PeakClipSuggestion[],
    segments: TranscriptSegment[],
    lang: string
  ): ViralSkeleton {
    const firstClip = peakClips[0];
    const openingText =
      segments
        .filter((s) => s.start < 4)
        .map((s) => s.text)
        .join(' ')
        .trim() || metadata.title;
    const isEn = lang.startsWith('en');
    const hookText = openingText.slice(0, 90);
    // M1 ingest analyzes videos of ANY duration without time cuts; export cap (300s) is applied only at export time.
    const fullDur = Math.max(0, Math.round(metadata.durationSec || 0));

    return {
      formatName: isEn ? `Reverse-Engineered Blueprint · ${metadata.author}` : `Esqueleto Viral · ${metadata.author}`,
      hookType: /\?/.test(hookText) ? 'pregunta_directa' : /\d/.test(hookText) ? 'lista_concreta' : 'afirmacion_impacto',
      hookVerbalPattern: hookText,
      hookVisualPattern: isEn
        ? 'Immediate close-up with bold 3-word caption and punch-in zoom on second 0.'
        : 'Plano cerrado inmediato con texto de 3 palabras en zona segura y punch-zoom en el segundo 0.',
      estimatedCutPaceSec: 2.2,
      retentionBeats: [
        {
          phase: '0–3s Gancho',
          timeRange: '0.0s - 3.0s',
          purpose: 'Detener el scroll con tensión inmediata o promesa clara.',
          editorDirection: 'Punch zoom + SFX boom + subtítulo de impacto.',
        },
        {
          phase: '3–12s Contexto / Prueba',
          timeRange: '3.0s - 12.0s',
          purpose: 'Demostrar por qué importa usando el momento pico detectado.',
          editorDirection: 'Cortes cada 2–3s alternando B-roll y primer plano.',
        },
        {
          phase: '12–24s Desarrollo / Giro',
          timeRange: '12.0s - 24.0s',
          purpose: 'Entregar el valor concreto o contraste real del video.',
          editorDirection: 'Transición whip o zoom suave con texto de respaldo.',
        },
        {
          phase: 'Cierre y CTA',
          timeRange: 'Bloque final',
          purpose: 'Cerrar el loop del gancho y pedir acción específica.',
          editorDirection: 'Zoom-out limpio + CTA configurado por el creador.',
        },
      ],
      whyItWorks: firstClip
        ? `Concentra su mayor densidad de retención en "${firstClip.title}" (${firstClip.reason}).`
        : 'Combina apertura directa sin saludos con ritmo visual corto y cierre orientado a interacción.',
      reusableFormula: 'Gancho en 0–3s sin introducción -> bloques de prueba concreta (cortes 2–3s) -> giro accionable -> CTA limpio.',
      suggestedIdeas: peakClips.length
        ? peakClips.slice(0, 3).map((c) => `Adaptar momento pico: ${c.title}`)
        : [`Desglose visual de "${metadata.title.slice(0, 56)}"`],
      suggestedScriptSeed: {
        topic: metadata.title,
        hook: hookText,
        cta: '',
        durationSec: fullDur > 0 ? Math.min(300, fullDur) : 30,
        scenes: [],
      },
    };
  }

  private async enrichSkeletonWithAi(
    metadata: IngestedVideoResult['metadata'],
    segments: TranscriptSegment[],
    peakClips: PeakClipSuggestion[],
    fallback: ViralSkeleton,
    lang: string
  ): Promise<ViralSkeleton> {
    if (!this.aiEngine.hasAnyProvider()) return fallback;
    const excerpt = segments
      .slice(0, 40)
      .map((s) => `[${s.start}s] ${s.text}`)
      .join('\n')
      .slice(0, 3200);

    const prompt = `Eres un estratega de ingeniería inversa viral para YouTube Shorts, TikTok y Reels.
Analiza este video real y genera un "Esqueleto Viral" 100% reutilizable para el editor Viral Factory.
IDIOMA DE RESPUESTA: ${lang.startsWith('en') ? 'English (US)' : 'Español latino neutro'}.
METADATOS: ${JSON.stringify({ title: metadata.title, author: metadata.author, views: metadata.views, durationSec: metadata.durationSec, hashtags: metadata.hashtags })}
MOMENTOS PICO DETECTADOS: ${JSON.stringify(peakClips)}
TRANSCRIPCIÓN CON TIMESTAMPS:
${excerpt || '(sin transcripción; infiere desde título, hashtags y duración)'}

Devuelve EXCLUSIVAMENTE JSON válido con esta estructura exacta:
{
  "formatName": "nombre corto del formato",
  "hookType": "pregunta_directa|afirmacion_polemica|resultado_primero|curiosidad|dolor|lista_concreta",
  "hookVerbalPattern": "plantilla reutilizable con [variables]",
  "hookVisualPattern": "qué debe verse en el segundo 0-2",
  "estimatedCutPaceSec": 1.8,
  "retentionBeats": [{"phase":"0-3s Gancho","timeRange":"0s-3s","purpose":"","editorDirection":""}],
  "whyItWorks": "2 frases directas",
  "reusableFormula": "fórmula paso a paso",
  "suggestedIdeas": ["idea 1", "idea 2", "idea 3"],
  "suggestedScriptSeed": {
    "topic": "tema adaptado listo para producir",
    "hook": "gancho <= 12 palabras",
    "cta": "CTA corto",
    "durationSec": 22,
    "scenes": [{"orden":1,"bloque":"Gancho","locucion_es":"","texto_en_pantalla":"","efecto_camara":"punch_zoom","transicion":"snap_cut","duracion":3.2}]
  }
}`;

    try {
      const res = await this.aiEngine.complete({
        prompt,
        responseFormat: 'json',
        temperature: 0.7,
        maxTokens: 2500,
      });
      const parsed = res.parsedJson as Partial<ViralSkeleton> | undefined;
      if (!parsed || !parsed.formatName || !parsed.suggestedScriptSeed?.scenes?.length) {
        return fallback;
      }
      return {
        ...fallback,
        ...parsed,
        retentionBeats: Array.isArray(parsed.retentionBeats) && parsed.retentionBeats.length
          ? parsed.retentionBeats
          : fallback.retentionBeats,
        suggestedIdeas: Array.isArray(parsed.suggestedIdeas) && parsed.suggestedIdeas.length
          ? parsed.suggestedIdeas
          : fallback.suggestedIdeas,
        suggestedScriptSeed: {
          ...fallback.suggestedScriptSeed,
          ...parsed.suggestedScriptSeed,
        },
      };
    } catch {
      return fallback;
    }
  }

  async ingestVideo(params: {
    url: string;
    lang?: string;
    extractSkeleton?: boolean;
  }): Promise<IngestedVideoResult> {
    if (!this.config.engines.ingest.enabled) {
      throw new Error('Motor 1 (Ingesta) está desactivado en el servidor.');
    }

    const classified = classifySocialUrl(params.url);
    if (classified.kind === 'channel') {
      throw new Error('El enlace parece ser un canal/perfil. Usa POST /v1/ingest/channel.');
    }

    const lang = (params.lang || 'es').toLowerCase();
    const cacheKey = `ingest:video:${classified.normalizedUrl}:${lang}:${params.extractSkeleton !== false}`;
    const hit = this.cache.get(cacheKey) as IngestedVideoResult | undefined;
    if (hit) {
      return { ...hit, cached: true };
    }

    let metadata: IngestedVideoResult['metadata'] = {
      title: 'Video capturado',
      author: classified.channelHandle?.replace(/^@/, '') || classified.platform,
      durationSec: 0,
      views: 0,
      likes: 0,
      comments: 0,
      thumbnailUrl: '',
      hashtags: [],
      description: '',
    };
    let segments: TranscriptSegment[] = [];
    let transcriptSource: IngestedVideoResult['transcript']['source'] = 'unavailable';
    let transcriptLang = lang;
    let videoId = classified.videoId || `vid_${Date.now()}`;

    if ((classified.platform === 'youtube' || classified.platform === 'youtube_kids') && classified.videoId) {
      const yt = await this.fetchYouTubeDirect(classified.videoId, lang);
      metadata = yt.metadata;
      segments = yt.segments;
      transcriptLang = yt.transcriptLang;
      if (segments.length > 0) transcriptSource = 'youtube_captions';
    } else if (classified.platform === 'tiktok') {
      try {
        const oe = await fetch(
          `https://www.tiktok.com/oembed?url=${encodeURIComponent(classified.normalizedUrl)}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (oe.ok) {
          const d = (await oe.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
          if (d.title) metadata.title = d.title;
          if (d.author_name) metadata.author = d.author_name;
          if (d.thumbnail_url) metadata.thumbnailUrl = d.thumbnail_url;
        }
      } catch {
        // fallback to yt-dlp
      }
    }

    // Fallback or enrichment via yt-dlp (TikTok, IG, FB, or YouTube missing metadata/captions)
    if (metadata.durationSec === 0 || segments.length === 0) {
      const dump = await this.runYtDlpJson([
        '--dump-single-json',
        '--no-warnings',
        '--skip-download',
        '--no-playlist',
        '--',
        classified.normalizedUrl,
      ]);
      if (dump) {
        videoId = String(dump.id || videoId);
        metadata = {
          title: String(dump.title || metadata.title),
          author: String(dump.uploader || dump.channel || metadata.author),
          channelId: dump.channel_id ? String(dump.channel_id) : metadata.channelId,
          channelUrl: dump.channel_url ? String(dump.channel_url) : metadata.channelUrl,
          durationSec: Number(dump.duration) || metadata.durationSec,
          views: Number(dump.view_count) || metadata.views,
          likes: Number(dump.like_count) || metadata.likes,
          comments: Number(dump.comment_count) || metadata.comments,
          thumbnailUrl: String(dump.thumbnail || metadata.thumbnailUrl),
          publishedAt: dump.upload_date ? String(dump.upload_date) : metadata.publishedAt,
          hashtags: Array.from(
            new Set(
              `${String(dump.title || '')} ${String(dump.description || '')}`.match(/#[\wáéíóúñÁÉÍÓÚÑ0-9_]+/g) ||
                metadata.hashtags
            )
          ).slice(0, 12),
          description: String(dump.description || metadata.description).slice(0, 1200),
        };
      }
    }

    const peakClips = detectPeakClips(segments, metadata.durationSec, 4);
    const deterministic = this.buildDeterministicSkeleton(metadata, peakClips, segments, lang);
    const viralSkeleton =
      params.extractSkeleton !== false
        ? await this.enrichSkeletonWithAi(metadata, segments, peakClips, deterministic, lang)
        : deterministic;

    const result: IngestedVideoResult = {
      cached: false,
      platform: classified.platform,
      url: classified.normalizedUrl,
      videoId,
      metadata,
      transcript: {
        source: transcriptSource,
        language: transcriptLang,
        fullText: segments.map((s) => s.text).join(' ').trim(),
        segments,
      },
      peakClips,
      viralSkeleton,
    };

    this.cache.set(cacheKey, result, this.config.ingestCacheTtlMs);
    return result;
  }

  async ingestChannel(params: { url: string; limit?: number }): Promise<IngestedChannelResult> {
    if (!this.config.engines.ingest.enabled) {
      throw new Error('Motor 1 (Ingesta) está desactivado en el servidor.');
    }

    const classified = classifySocialUrl(params.url);
    const limit = Math.min(
      this.config.engines.ingest.maxChannelVideos,
      Math.max(1, params.limit || 10)
    );
    const cacheKey = `ingest:channel:${classified.normalizedUrl}:${limit}`;
    const hit = this.cache.get(cacheKey) as IngestedChannelResult | undefined;
    if (hit) return { ...hit, cached: true };

    let channelName = classified.channelHandle || classified.channelId || classified.platform;
    let channelId = classified.channelId;
    const rawVideos: Array<{
      videoId: string;
      title: string;
      url: string;
      thumbnailUrl: string;
      views: number;
      durationSec: number;
      publishedAt?: string;
    }> = [];

    // Fast path for YouTube channels: resolve channelId from HTML + read Atom RSS feed
    if (classified.platform === 'youtube' || classified.platform === 'youtube_kids') {
      if (!channelId) {
        try {
          const res = await fetch(classified.normalizedUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36' },
            signal: AbortSignal.timeout(10_000),
          });
          if (res.ok) {
            const html = await res.text();
            channelId =
              html.match(/"channelId":"(UC[A-Za-z0-9_-]{20,})"/)?.[1] ||
              html.match(/channel_id=(UC[A-Za-z0-9_-]{20,})/)?.[1];
            const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/);
            if (titleMatch?.[1]) channelName = decodeXmlEntities(titleMatch[1]);
          }
        } catch {
          // fallback to yt-dlp
        }
      }

      if (channelId) {
        try {
          const rssRes = await fetch(
            `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
            { signal: AbortSignal.timeout(10_000) }
          );
          if (rssRes.ok) {
            const xml = await rssRes.text();
            const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
            for (const entry of entries.slice(0, limit)) {
              const vid = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
              const title = decodeXmlEntities(entry.match(/<title>([^<]+)<\/title>/)?.[1] || '');
              const views = Number.parseInt(entry.match(/views="(\d+)"/)?.[1] || '0', 10) || 0;
              const publishedAt = entry.match(/<published>([^<]+)<\/published>/)?.[1];
              if (vid) {
                rawVideos.push({
                  videoId: vid,
                  title,
                  url: `https://www.youtube.com/watch?v=${vid}`,
                  thumbnailUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
                  views,
                  durationSec: 0,
                  publishedAt,
                });
              }
            }
          }
        } catch {
          // fallback to yt-dlp
        }
      }
    }

    // Fallback via yt-dlp flat-playlist (TikTok, YouTube Shorts tab, etc.)
    if (rawVideos.length === 0) {
      const dump = await this.runYtDlpJson([
        '--flat-playlist',
        '--dump-single-json',
        '--no-warnings',
        '--playlist-end',
        String(limit),
        '--',
        classified.normalizedUrl,
      ]);
      if (dump) {
        channelName = String(dump.channel || dump.uploader || dump.title || channelName);
        const entries = Array.isArray(dump.entries) ? (dump.entries as Array<Record<string, unknown>>) : [];
        for (const e of entries.slice(0, limit)) {
          const vid = String(e.id || '');
          if (!vid) continue;
          rawVideos.push({
            videoId: vid,
            title: String(e.title || 'Sin título'),
            url: String(
              e.webpage_url ||
                e.url ||
                (classified.platform === 'youtube' ? `https://www.youtube.com/watch?v=${vid}` : classified.normalizedUrl)
            ),
            thumbnailUrl:
              Array.isArray(e.thumbnails) && e.thumbnails[0]
                ? String((e.thumbnails[0] as { url?: string }).url || '')
                : classified.platform === 'youtube'
                  ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
                  : '',
            views: Number(e.view_count) || 0,
            durationSec: Number(e.duration) || 0,
            publishedAt: e.upload_date ? String(e.upload_date) : undefined,
          });
        }
      }
    }

    const { medianViews, videos } = computeChannelOutliers(rawVideos);
    const topPatterns: string[] = [];
    const outlierCount = videos.filter((v) => v.isOutlier).length;
    if (outlierCount > 0) {
      topPatterns.push(`${outlierCount} video(s) superan 1.8x la mediana del canal (${medianViews.toLocaleString()} vistas).`);
    }
    const numberTitles = videos.filter((v) => /\d+/.test(v.title)).length;
    if (numberTitles >= Math.ceil(videos.length * 0.4) && videos.length > 0) {
      topPatterns.push('Uso recurrente de números concretos en los títulos ganadores.');
    }
    const questionTitles = videos.filter((v) => /\?/.test(v.title)).length;
    if (questionTitles >= 2) {
      topPatterns.push('Títulos basados en preguntas abiertas para disparar curiosidad.');
    }
    if (!topPatterns.length) {
      topPatterns.push('Selecciona cualquier video de la lista para extraer su transcripción y Esqueleto Viral.');
    }

    const result: IngestedChannelResult = {
      cached: false,
      platform: classified.platform,
      channelUrl: classified.normalizedUrl,
      channelName,
      channelId,
      medianViews,
      topPatterns,
      videos,
    };

    this.cache.set(cacheKey, result, this.config.ingestCacheTtlMs);
    return result;
  }
}
