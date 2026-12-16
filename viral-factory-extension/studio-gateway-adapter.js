'use strict';

// =============================================================================
// Viral Factory Studio — Gateway Adapter Layer (studio-gateway-adapter.js)
// Adapter Pattern: routes AI, Whisper, Stock Media, TTS, Motor 1 Ingest,
// and real-time Embedded Web Studio sync through the authenticated API Gateway (:8787).
// =============================================================================

(function initStudioGatewayAdapter(globalScope) {
  const MAX_WHISPER_BASE64_BYTES = 14 * 1024 * 1024;
  const recentIngests = [];

  function getBridge() {
    if (typeof window !== 'undefined' && window.__VF_MV3_BRIDGE__) return window.__VF_MV3_BRIDGE__;
    if (globalScope && globalScope.__VF_MV3_BRIDGE__) return globalScope.__VF_MV3_BRIDGE__;
    return null;
  }

  function fnv1aHash(str) {
    let h = 0x811c9dc5;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  function classifyIngestUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || '').trim());
    } catch (_) {
      return { valid: false, platform: 'web', kind: 'video', normalizedUrl: '' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, platform: 'web', kind: 'video', normalizedUrl: '' };
    }
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname;
    const platform = /youtubekids\.com/.test(host)
      ? 'youtube_kids'
      : /(youtube\.com|youtu\.be)/.test(host)
      ? 'youtube'
      : /tiktok\.com/.test(host)
      ? 'tiktok'
      : /instagram\.com/.test(host)
      ? 'instagram'
      : /(facebook\.com|fb\.watch|fb\.com)/.test(host)
      ? 'facebook'
      : /vimeo\.com/.test(host)
      ? 'vimeo'
      : 'web';

    let kind = 'video';
    if (platform === 'youtube' || platform === 'youtube_kids') {
      const hasVideo =
        Boolean(parsed.searchParams.get('v')) ||
        /^\/(shorts|live|embed)\/[a-zA-Z0-9_-]{6,15}/.test(path) ||
        (host === 'youtu.be' && /^\/[a-zA-Z0-9_-]{6,15}/.test(path));
      const isChannel = /^\/(@[a-zA-Z0-9._-]+|channel\/UC[a-zA-Z0-9_-]+|c\/[a-zA-Z0-9._-]+|user\/[a-zA-Z0-9._-]+)/.test(path);
      if (!hasVideo && isChannel) kind = 'channel';
    } else if (platform === 'tiktok') {
      if (/^\/@[a-zA-Z0-9._-]+\/?$/.test(path)) kind = 'channel';
    } else if (platform === 'instagram') {
      if (/^\/[a-zA-Z0-9._]{2,30}\/?$/.test(path) && !/^\/(reel|reels|p|explore|direct|stories)\b/.test(path)) {
        kind = 'channel';
      }
    }

    return {
      valid: true,
      platform,
      kind,
      normalizedUrl: parsed.toString()
    };
  }

  function buildEmbeddedStudioUrl(studioBaseUrl, opts = {}) {
    let rawBase = String(studioBaseUrl || 'http://localhost:3000').trim().replace(/\/+$/, '');
    try {
      const check = new URL(rawBase);
      const port = check.port || (check.protocol === 'https:' ? '443' : '80');
      const gwOrigin = opts.gatewayUrl ? new URL(String(opts.gatewayUrl).trim()).origin : '';
      if (port === '8787' || (gwOrigin && check.origin === gwOrigin)) {
        rawBase = 'http://localhost:3000';
      }
    } catch (_) {
      rawBase = 'http://localhost:3000';
    }
    const target = new URL(rawBase + '/');
    if (opts.embedded !== false) {
      target.searchParams.set('embedded', '1');
    }
    if (opts.surface) {
      target.searchParams.set('surface', String(opts.surface));
    }
    if (opts.gatewayUrl) {
      target.searchParams.set('gateway', String(opts.gatewayUrl).trim().replace(/\/+$/, ''));
    }
    if (opts.radarUrl && /^https?:\/\//i.test(String(opts.radarUrl).trim())) {
      target.searchParams.set('radar', String(opts.radarUrl).trim());
      if (opts.radarKind === 'channel' || opts.radarKind === 'video') {
        target.searchParams.set('kind', opts.radarKind);
      }
    }
    if (opts.syncNonce) {
      target.searchParams.set('sync', String(opts.syncNonce));
    }
    return target.toString();
  }

  function mapViralSkeletonToStudioDna(skeleton, meta) {
    if (!skeleton || typeof skeleton !== 'object') return null;
    const beats = Array.isArray(skeleton.retentionBeats) ? skeleton.retentionBeats : [];
    return {
      nombre_formato: skeleton.formatName || meta?.title || 'Formato Viral Ingerido',
      categoria: 'educativo',
      gancho: {
        tipo: skeleton.hookType || 'curiosidad',
        patron_verbal: skeleton.hookVerbalPattern || '',
        patron_visual: skeleton.hookVisualPattern || '',
        segundos: Number(skeleton.estimatedCutPaceSec) || 2.5
      },
      estructura: beats.map((b) => ({
        bloque: b.phase || 'Bloque',
        seg: b.timeRange || '0-3s',
        que_pasa: b.purpose || b.editorDirection || ''
      })),
      ritmo_seg_por_plano: Number(skeleton.estimatedCutPaceSec) || 2.0,
      estilo_texto_pantalla: 'Subtítulos dinámicos de alto contraste',
      estilo_edicion: beats[0]?.editorDirection || 'Cortes rápidos guiados por retención',
      emocion_principal: 'curiosidad',
      disparadores: ['guardado', 'compartido', 'comentario'],
      por_que_funciono: skeleton.whyItWorks || '',
      como_replicarlo: skeleton.reusableFormula || '',
      errores_a_evitar: 'Evitar introducciones lentas antes del segundo 2.',
      ideas_derivadas: Array.isArray(skeleton.suggestedIdeas) ? skeleton.suggestedIdeas : [],
      puntaje_replicabilidad: 88
    };
  }

  function mapIngestedVideoToVisualRecord(ingested) {
    const meta = ingested?.metadata || {};
    const transcript = ingested?.transcript || {};
    const segments = Array.isArray(transcript.segments) ? transcript.segments : [];
    const hookText = segments
      .filter((s) => Number(s.start) < 3.5)
      .map((s) => s.text)
      .join(' ')
      .trim() || String(transcript.fullText || '').slice(0, 220);

    const views = Number(meta.views) || 0;
    const likes = Number(meta.likes) || 0;
    const comments = Number(meta.comments) || 0;
    const duration = Number(meta.durationSec) || 0;
    const paceSec = Number(ingested?.viralSkeleton?.estimatedCutPaceSec) || 2.0;
    const estCuts = duration > 0 ? Math.max(3, Math.round(duration / Math.max(0.8, paceSec))) : 8;
    const computedScore = views > 0
      ? Math.min(99, Math.max(60, Math.round(62 + Math.log10(views + 10) * 5.2 + (likes / Math.max(1, views)) * 120)))
      : 86;

    const videoId = ingested?.videoId || `gw_${fnv1aHash(ingested?.url || Date.now())}`;
    const platform = ingested?.platform || 'youtube';

    return {
      uid: `${platform}_${videoId}`,
      id: videoId,
      platform,
      author: meta.author || platform,
      caption: meta.title || ingested?.url || 'Video ingerido',
      url: ingested?.url || '',
      storyboardDataUrl: meta.thumbnailUrl || '',
      metaMatched: true,
      viralScore: computedScore,
      playCount: views,
      likes,
      comments,
      duration,
      selectedForCoEditor: true,
      editMetrics: {
        cutsCount: estCuts,
        avgShotSec: Number(paceSec.toFixed(1)),
        paceLabel: paceSec <= 1.6 ? 'Ultra rápido' : paceSec <= 2.4 ? 'Dinámico' : 'Narrativo'
      },
      transcript: transcript.fullText
        ? {
            text: String(transcript.fullText).slice(0, 4000),
            hook: hookText.slice(0, 260),
            language: transcript.language || 'es',
            source: transcript.source || 'gateway',
            segments
          }
        : null,
      dna: mapViralSkeletonToStudioDna(ingested?.viralSkeleton, meta),
      peakClips: Array.isArray(ingested?.peakClips) ? ingested.peakClips : [],
      viralSkeleton: ingested?.viralSkeleton || null,
      ingestSource: 'gateway_motor_1',
      ingestedAt: new Date().toISOString()
    };
  }

  function mapChannelSummaryToVisualRecords(channelData) {
    const videos = Array.isArray(channelData?.videos) ? channelData.videos : [];
    const platform = channelData?.platform || 'youtube';
    const channelName = channelData?.channel?.name || channelData?.channel?.handle || platform;
    return videos.map((v) => {
      const ratio = Number(v.outlierRatio) || 1;
      const score = Math.min(99, Math.max(55, Math.round(65 + ratio * 10)));
      return {
        uid: `${platform}_${v.videoId}`,
        id: v.videoId,
        platform,
        author: channelName,
        caption: v.title || v.url,
        url: v.url,
        storyboardDataUrl: v.thumbnailUrl || '',
        metaMatched: true,
        viralScore: score,
        playCount: Number(v.views) || 0,
        duration: Number(v.durationSec) || 0,
        outlierRatio: ratio,
        isOutlier: Boolean(v.isOutlier),
        selectedForCoEditor: Boolean(v.isOutlier),
        editMetrics: { cutsCount: 8, avgShotSec: 2.0, paceLabel: v.isOutlier ? 'Outlier Viral' : 'Estándar' },
        ingestSource: 'gateway_motor_1_channel'
      };
    });
  }

  async function blobToBase64(blob) {
    const ab = await blob.arrayBuffer();
    if (ab.byteLength > MAX_WHISPER_BASE64_BYTES) {
      throw new Error('Clip demasiado pesado para enviar en JSON base64 (>14MB).');
    }
    const bytes = new Uint8Array(ab);
    const chunk = 0x8000;
    let bin = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToUint8Array(b64) {
    const bin = atob(b64 || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function safeParseJsonText(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return null;
    try {
      return JSON.parse(txt);
    } catch (_) {
      const cleaned = txt.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      try {
        return JSON.parse(cleaned);
      } catch (_) {
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start >= 0 && end > start) {
          return JSON.parse(cleaned.slice(start, end + 1));
        }
        return null;
      }
    }
  }

  const adapter = {
    version: '2.1.0',
    contractVersion: '2.1.0',
    hash: fnv1aHash,
    classifyIngestUrl,
    buildEmbeddedStudioUrl,
    mapViralSkeletonToStudioDna,
    mapIngestedVideoToVisualRecord,
    mapChannelSummaryToVisualRecords,

    isActive() {
      const b = getBridge();
      return Boolean(b?.gateway?.isEnabled && b.gateway.isEnabled());
    },

    shouldFallbackToLocal() {
      const b = getBridge();
      return !b?.gateway?.shouldFallbackToLocal || b.gateway.shouldFallbackToLocal();
    },

    getEngineStatus() {
      const b = getBridge();
      return b?.gateway?.getCachedStatus ? b.gateway.getCachedStatus() : null;
    },

    getRecentIngests() {
      return [...recentIngests];
    },

    async syncRadarToStudio({ url, kind, title, platform, openDrawer = true, source = 'adapter' } = {}) {
      const b = getBridge();
      const classified = classifyIngestUrl(url);
      if (!classified.valid) {
        throw new Error('URL inválida para sincronizar con Web Studio.');
      }
      const targetKind = kind === 'channel' || kind === 'video' ? kind : classified.kind;
      if (b?.syncRadarToStudio) {
        return b.syncRadarToStudio({
          url: classified.normalizedUrl,
          kind: targetKind,
          title: title || '',
          platform: platform || classified.platform,
          openDrawer,
          source
        });
      }
      return {
        ok: true,
        url: classified.normalizedUrl,
        kind: targetKind,
        platform: classified.platform
      };
    },

    // -------------------------------------------------------------------------
    // Motor 2 Adapter: Multi-LLM Completion + Vision
    // -------------------------------------------------------------------------
    async completeAI({ promptText, labeledImages = [], preferredProvider, model, onStatus }) {
      const b = getBridge();
      if (!b?.gateway?.aiComplete) throw new Error('Gateway bridge no disponible.');
      const images = (labeledImages || [])
        .filter((img) => img && img.base64)
        .slice(0, 6)
        .map((img) => ({
          label: String(img.label || 'Frame'),
          base64: String(img.base64),
          mimeType: img.mimeType || 'image/jpeg'
        }));

      onStatus?.(`API Gateway (Motor 2 IA · ${images.length} img)...`);
      const data = await b.gateway.aiComplete({
        prompt: promptText,
        images,
        responseFormat: 'json',
        preferredProvider: preferredProvider || undefined,
        model: model || undefined
      });

      const parsedJson = data?.parsedJson ?? data?.json ?? safeParseJsonText(data?.text);
      if (!parsedJson || typeof parsedJson !== 'object') {
        throw new Error('Motor 2 (Gateway IA) devolvió una respuesta JSON vacía o inválida.');
      }

      return {
        result: parsedJson,
        provider: `gateway:${data.provider || 'auto'}`,
        model: data.model || 'router',
        usage: data.usage || { inputTokens: 0, outputTokens: 0 }
      };
    },

    // -------------------------------------------------------------------------
    // Motor 2 Adapter: Whisper Transcription
    // -------------------------------------------------------------------------
    async transcribeRecord({ record, downloadBlobFn, onProgress }) {
      const b = getBridge();
      if (!b?.gateway?.aiTranscribe) throw new Error('Gateway bridge no disponible.');
      if (!record?.videoUrl) return null;

      onProgress?.(`Motor 2 (Gateway Whisper): transcribiendo @${record.author || 'clip'}...`);
      let payload;
      if (typeof downloadBlobFn === 'function') {
        const blob = await downloadBlobFn(record.videoUrl);
        const audioBase64 = await blobToBase64(blob);
        payload = { audioBase64, mimeType: blob.type || 'video/mp4' };
      } else {
        payload = { mediaUrl: record.videoUrl };
      }

      const data = await b.gateway.aiTranscribe(payload);
      const segments = Array.isArray(data?.segments) ? data.segments : [];
      const hook = data?.hook || segments.filter((s) => Number(s.start) < 3.2).map((s) => s.text).join(' ').trim();
      return {
        text: String(data?.text || '').trim().slice(0, 2400),
        hook: String(hook || '').slice(0, 260),
        language: data?.language || '',
        segments
      };
    },

    // -------------------------------------------------------------------------
    // Motor 4 Adapter: Unified TTS (Edge Neural / Windows Local / Gemini / OpenAI / ElevenLabs)
    // -------------------------------------------------------------------------
    async fetchVoices() {
      const b = getBridge();
      if (!b?.gateway?.listVoices) return null;
      const voices = await b.gateway.listVoices();
      if (!Array.isArray(voices) || !voices.length) return null;
      return voices.map((v) => ({
        voice_id: v.id || v.voice_id,
        name: v.provider ? `${v.name} [${v.provider}]` : v.name,
        provider: v.provider || 'auto'
      }));
    },

    async synthesizeVoice({ text, provider, voiceConfig, decodeAudioFn, pcm16ToBufferFn, estimateTimingsFn, splitWordsFn, onStatus }) {
      const b = getBridge();
      if (!b?.gateway?.tts) throw new Error('Gateway bridge no disponible.');
      const mappedProvider = ['edge_tts', 'local_windows', 'gemini', 'openai', 'elevenlabs'].includes(provider)
        ? provider
        : 'auto';
      const voiceId =
        mappedProvider === 'edge_tts'
          ? voiceConfig?.edgeVoiceId || voiceConfig?.voiceId
          : mappedProvider === 'local_windows'
          ? voiceConfig?.localVoiceId || voiceConfig?.voiceId
          : mappedProvider === 'elevenlabs'
          ? voiceConfig?.elevenVoiceId
          : mappedProvider === 'gemini'
          ? voiceConfig?.geminiVoice
          : voiceConfig?.voiceId;

      onStatus?.(`API Gateway (Motor 4 Voz · ${mappedProvider})...`);
      const res = await b.gateway.tts({
        text,
        provider: mappedProvider,
        voiceId,
        rate: typeof voiceConfig?.rate === 'number' ? voiceConfig.rate : undefined,
        style: voiceConfig?.style || undefined,
        model: mappedProvider === 'gemini' ? voiceConfig?.geminiTtsModel : voiceConfig?.elevenModel
      });

      if (!res?.audioBase64) {
        throw new Error('Motor 4 (Gateway TTS) no devolvió audio.');
      }

      const bytes = base64ToUint8Array(res.audioBase64);
      const mime = String(res.mimeType || 'audio/mpeg');
      let buffer;
      if (/pcm|L16/i.test(mime) && typeof pcm16ToBufferFn === 'function') {
        const rate = Number((mime.match(/rate=(\d+)/) || [])[1]) || 24000;
        buffer = pcm16ToBufferFn(bytes, rate);
      } else {
        buffer = await decodeAudioFn(bytes.buffer);
      }

      const wordsList = typeof splitWordsFn === 'function' ? splitWordsFn(text) : String(text || '').trim().split(/\s+/).filter(Boolean);
      const aligned =
        Array.isArray(res.words) && res.words.length >= wordsList.length * 0.75
          ? res.words
          : estimateTimingsFn(wordsList, buffer);

      return {
        buffer,
        words: aligned,
        engine: `Gateway · ${String(res.provider || mappedProvider).toUpperCase()}`
      };
    },

    // -------------------------------------------------------------------------
    // Motor 3 Adapter: Unified Media Search + SSRF-Safe Anti-CORS Proxy
    // -------------------------------------------------------------------------
    async searchMedia({ query, type = 'all', aspect = '9:16', sources, limit = 16 }) {
      const b = getBridge();
      if (!b?.gateway?.mediaSearch) throw new Error('Gateway bridge no disponible.');
      const data = await b.gateway.mediaSearch({ query, type, aspect, sources, limit });
      const items = Array.isArray(data?.items) ? data.items : [];
      return items.map((it) => ({
        id: it.id,
        source: it.source || 'Gateway',
        kind: it.type === 'photo' ? 'image' : it.type === 'audio' ? 'audio' : 'video',
        title: it.title || it.id,
        url: it.downloadUrl || it.previewUrl || '',
        proxyUrl: it.proxyUrl || '',
        thumb: it.previewUrl || '',
        width: Number(it.width) || 0,
        height: Number(it.height) || 0,
        duration: Number(it.duration) || 0
      }));
    },

    async downloadProxiedBlob(url) {
      const b = getBridge();
      if (!b?.gateway?.mediaProxyBlob) throw new Error('Gateway media proxy no disponible.');
      return b.gateway.mediaProxyBlob(url);
    },

    // -------------------------------------------------------------------------
    // Motor 1 Adapter: Reverse-Engineering Ingest (Video & Channel)
    // -------------------------------------------------------------------------
    async ingestUrl({ url, lang = 'es', forceKind, limit = 12, onStatus }) {
      const b = getBridge();
      if (!b?.gateway?.ingestVideo || !b?.gateway?.ingestChannel) {
        throw new Error('Gateway Motor 1 no disponible.');
      }
      const classified = classifyIngestUrl(url);
      if (!classified.valid) {
        throw new Error('URL inválida. Incluye https://');
      }
      const kind = forceKind === 'channel' || forceKind === 'video' ? forceKind : classified.kind;

      if (kind === 'channel') {
        onStatus?.(`Motor 1 (Gateway): analizando canal ${classified.platform.toUpperCase()} y detectando outliers...`);
        const channelData = await b.gateway.ingestChannel(classified.normalizedUrl, { limit });
        const records = mapChannelSummaryToVisualRecords(channelData);
        const entry = { kind: 'channel', receivedAt: new Date().toISOString(), channelData, records };
        recentIngests.unshift(entry);
        if (recentIngests.length > 20) recentIngests.pop();
        return entry;
      }

      onStatus?.(`Motor 1 (Gateway): extrayendo transcripción, picos y Esqueleto Viral (${classified.platform.toUpperCase()})...`);
      const videoData = await b.gateway.ingestVideo(classified.normalizedUrl, { lang, extractSkeleton: true });
      const record = mapIngestedVideoToVisualRecord(videoData);
      const entry = { kind: 'video', receivedAt: new Date().toISOString(), videoData, record };
      recentIngests.unshift(entry);
      if (recentIngests.length > 20) recentIngests.pop();
      return entry;
    },

    // -------------------------------------------------------------------------
    // Contract 2.1.0: Creative Concept Pipeline, Real AI Video & Dual Export
    // -------------------------------------------------------------------------
    async generateConceptFromRecord({ record, topic, category = 'storytelling', aspectRatio = '9:16', aiInstruction, styleAnchor, onStatus }) {
      const b = getBridge();
      if (!b?.gateway?.generatePipelineConcept) {
        throw new Error('Pipeline creativo no disponible en este bridge.');
      }
      onStatus?.('Motor 2 (Pipeline creativo): transformando ADN viral en escenas...');
      return b.gateway.generatePipelineConcept({
        topic: topic || record?.caption || 'Video viral original',
        category,
        aspectRatio,
        aiInstruction,
        styleAnchor,
        viralSkeleton: record?.viralSkeleton || null,
        referenceTitle: record?.caption,
        referenceTranscriptExcerpt: record?.transcript?.text ? String(record.transcript.text).slice(0, 600) : undefined
      });
    },

    async listVideoModels() {
      const b = getBridge();
      if (!b?.gateway?.listVideoModels) return [];
      return b.gateway.listVideoModels();
    },

    async generateVideoClip(params, idempotencyKey) {
      const b = getBridge();
      if (!b?.gateway?.generateVideoClip) {
        throw new Error('Generación de Video IA (JSON2Video) no disponible en este bridge.');
      }
      return b.gateway.generateVideoClip(params, idempotencyKey);
    },

    async generateImageClip({ prompt, aspectRatio = '9:16', styleAnchor, model = 'replicate/black-forest-labs/flux-schnell', idempotencyKey }) {
      const b = getBridge();
      if (!b?.gateway?.createRenderJob) {
        throw new Error('Generación visual no disponible en este bridge.');
      }
      const resolvedProvider = String(model || '').startsWith('replicate/')
        ? 'replicate'
        : String(model || '').startsWith('huggingface/')
        ? 'huggingface'
        : 'json2video';
      return b.gateway.createRenderJob(
        {
          provider: resolvedProvider,
          model,
          styleAnchor,
          payload: {
            prompt,
            image_size: aspectRatio === '16:9' ? 'landscape_16_9' : 'portrait_16_9',
            num_images: 1
          }
        },
        idempotencyKey
      );
    },

    async produceAutoVideo(payload, idempotencyKey) {
      const b = getBridge();
      if (!b?.gateway?.call) {
        throw new Error('Producción automática M4 no disponible en este bridge.');
      }
      const res = await b.gateway.call('/v1/render/produce-auto', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `ext_auto_${Date.now().toString(36)}`,
        timeout: 240000
      });
      return res?.data || res;
    },

    async exportProject(payload, idempotencyKey) {
      const b = getBridge();
      if (!b?.gateway?.exportStudioProject) {
        throw new Error('Exportador M4 no disponible en este bridge.');
      }
      return b.gateway.exportStudioProject(payload, idempotencyKey);
    },

    async getRenderJob(jobId) {
      const b = getBridge();
      if (!b?.gateway?.getRenderJob) {
        throw new Error('Consulta de trabajos M4 no disponible en este bridge.');
      }
      return b.gateway.getRenderJob(jobId);
    },

    async listRenderJobs(limit = 30) {
      const b = getBridge();
      if (!b?.gateway?.listRenderJobs) return [];
      return b.gateway.listRenderJobs(limit);
    },

    async cancelRenderJob(jobId) {
      const b = getBridge();
      if (!b?.gateway?.cancelRenderJob) {
        throw new Error('Cancelación de trabajos M4 no disponible en este bridge.');
      }
      return b.gateway.cancelRenderJob(jobId);
    },

    async listAssets() {
      const b = getBridge();
      if (!b?.gateway?.listAssets) return [];
      return b.gateway.listAssets();
    },

    async getAccountLedger() {
      const b = getBridge();
      if (!b?.gateway?.getAccountLedger) return [];
      return b.gateway.getAccountLedger();
    },

    async pollRenderJobUntilComplete(jobId, opts = {}) {
      const intervalMs = Math.max(50, Number(opts.intervalMs) || 2500);
      const timeoutMs = Math.max(500, Number(opts.timeoutMs) || 180000);
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const res = await this.getRenderJob(jobId);
        const job = res?.job || res;
        opts.onProgress?.(job);
        if (job?.status === 'completed' || job?.status === 'failed' || job?.status === 'cancelled') {
          return job;
        }
        await new Promise((r) => setTimeout(r, intervalMs));
      }
      throw new Error(`Tiempo de espera agotado esperando trabajo ${jobId}.`);
    }
  };

  if (typeof window !== 'undefined') window.__VF_GATEWAY_ADAPTER__ = adapter;
  if (globalScope) globalScope.__VF_GATEWAY_ADAPTER__ = adapter;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = adapter;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
