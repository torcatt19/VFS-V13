'use strict';

// =============================================================================
// Viral Factory Studio MV3 — Isolated-World Bridge (window.__VF_MV3_BRIDGE__)
// Routes all Gateway (:8787) and Studio (:5173/:3000) calls cleanly via the MV3
// Service Worker (zero mixed-content / Failed to fetch errors inside host tabs).
// =============================================================================

(function initMv3Bridge() {
  if (typeof window === 'undefined') return;
  if (window.__VF_MV3_BRIDGE__ && window.__VF_MV3_BRIDGE__.version === '2.1.0-gateway') return;

  const INTERNAL_STORAGE_PREFIX = 'vf_gateway_';
  const RADAR_QUEUE_LIMIT = 200;

  const storageCache = Object.create(null);
  const changeListeners = new Set();
  const engineStatusListeners = new Set();
  const quickCaptureListeners = new Set();
  const pageContextListeners = new Set();
  const syncStateListeners = new Set();
  const radarQueue = [];

  let latestGatewayConfig = {
    enabled: true,
    baseUrl: 'http://127.0.0.1:8787',
    studioWebUrl: 'http://localhost:3000',
    studioFallbackUrls: [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5173',
      'http://127.0.0.1:5173'
    ],
    hasLicenseToken: true,
    tokenHint: 'Ant.••••98',
    fallbackToLocal: true,
    autoSyncFeed: false
  };

  let latestGatewayStatus = {
    connected: false,
    checkedAt: null,
    lastError: null,
    version: null,
    engines: {
      ingest: { enabled: false, status: 'offline' },
      ai: { enabled: false, status: 'offline' },
      media: { enabled: false, status: 'offline' },
      render: { enabled: false, status: 'offline' }
    },
    account: null
  };

  let latestSyncState = {
    activeFeed: null,
    activeRadarUrl: '',
    activeRadarKind: 'video',
    activeRadarTitle: '',
    activeRadarPlatform: 'web',
    resolvedStudioUrl: 'http://localhost:3000',
    studioReachable: false,
    studioCheckedAt: null,
    studioUsedFallback: false,
    syncNonce: 0,
    updatedAt: null
  };

  let latestPageContext = {
    url: location.href,
    platform: 'web',
    kind: 'video',
    videoId: '',
    channelHandle: '',
    title: document.title || ''
  };

  function base64ToUint8Array(b64) {
    const bin = atob(b64 || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function sendToBackground(message) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        resolve({ ok: false, error: 'Extension bridge unavailable.' });
        return;
      }
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const err = chrome.runtime.lastError;
          if (err) {
            resolve({ ok: false, error: err.message || 'Extension bridge disconnected.' });
            return;
          }
          resolve(response || { ok: false, error: 'Empty response from background.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'Extension bridge failed.' });
      }
    });
  }

  function notifyEngineStatus(status) {
    if (!status || typeof status !== 'object') return;
    latestGatewayStatus = status;
    engineStatusListeners.forEach((cb) => {
      try {
        cb(latestGatewayStatus);
      } catch (_) {}
    });
    try {
      window.dispatchEvent(new CustomEvent('vf:engine-status', { detail: latestGatewayStatus }));
    } catch (_) {}
  }

  function notifyPageContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    latestPageContext = ctx;
    pageContextListeners.forEach((cb) => {
      try {
        cb({ ...latestPageContext });
      } catch (_) {}
    });
    try {
      window.dispatchEvent(new CustomEvent('vf:page-context', { detail: { ...latestPageContext } }));
    } catch (_) {}
  }

  function notifySyncState(syncState) {
    if (!syncState || typeof syncState !== 'object') return;
    latestSyncState = { ...latestSyncState, ...syncState };
    syncStateListeners.forEach((cb) => {
      try {
        cb({ ...latestSyncState });
      } catch (_) {}
    });
    try {
      window.dispatchEvent(new CustomEvent('vf:sync-state', { detail: { ...latestSyncState } }));
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Listen for MAIN-world Radar, Live Feed Context & Quick Capture messages
  // ---------------------------------------------------------------------------
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;

    if (ev.data.source === 'VF_MV3_RADAR' && ev.data.payload) {
      if (radarQueue.length >= RADAR_QUEUE_LIMIT) radarQueue.shift();
      radarQueue.push({
        platform: typeof ev.data.platform === 'string' ? ev.data.platform : undefined,
        payload: ev.data.payload
      });
      return;
    }

    if (ev.data.source === 'VF_MV3_TOGGLE_STUDIO') {
      window.dispatchEvent(new CustomEvent('vf:command', { detail: { action: 'toggle' } }));
      return;
    }

    if (ev.data.source === 'VF_MV3_PAGE_CONTEXT' && ev.data.context && typeof ev.data.context === 'object') {
      const ctx = ev.data.context;
      const nextCtx = {
        url: typeof ctx.url === 'string' ? ctx.url : location.href,
        platform: typeof ctx.platform === 'string' ? ctx.platform : 'web',
        kind: ctx.kind === 'channel' ? 'channel' : ctx.kind === 'feed' ? 'feed' : 'video',
        videoId: typeof ctx.videoId === 'string' ? ctx.videoId : '',
        channelHandle: typeof ctx.channelHandle === 'string' ? ctx.channelHandle : '',
        title: typeof ctx.title === 'string' ? ctx.title.slice(0, 200) : document.title || ''
      };
      notifyPageContext(nextCtx);
      sendToBackground({ type: 'VF_SYNC_FEED_CONTEXT', context: nextCtx }).then((res) => {
        if (res?.ok && res.syncState) notifySyncState(res.syncState);
      });
      return;
    }

    if (ev.data.source === 'VF_MV3_QUICK_CAPTURE' && typeof ev.data.url === 'string') {
      const captureDetail = {
        url: ev.data.url,
        kind: ev.data.kind === 'channel' ? 'channel' : 'video',
        platform: typeof ev.data.platform === 'string' ? ev.data.platform : latestPageContext.platform,
        title: typeof ev.data.title === 'string' ? ev.data.title.slice(0, 200) : latestPageContext.title,
        autoAnalyze: ev.data.autoAnalyze !== false,
        source: typeof ev.data.captureSource === 'string' ? ev.data.captureSource : 'inject'
      };
      quickCaptureListeners.forEach((cb) => {
        try {
          cb(captureDetail);
        } catch (_) {}
      });
      sendToBackground({
        type: 'VF_SYNC_RADAR_TO_STUDIO',
        url: captureDetail.url,
        kind: captureDetail.kind,
        platform: captureDetail.platform,
        title: captureDetail.title,
        openDrawer: true,
        source: captureDetail.source
      }).then((res) => {
        if (res?.ok && res.syncState) notifySyncState(res.syncState);
      });
      window.dispatchEvent(
        new CustomEvent('vf:command', {
          detail: {
            action: 'sync_studio_radar',
            openDrawer: true,
            syncNonce: Date.now(),
            ...captureDetail
          }
        })
      );
    }
  });

  // ---------------------------------------------------------------------------
  // Listen for Background broadcasts (commands, engine status, live sync state)
  // ---------------------------------------------------------------------------
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg.type !== 'string') return false;

      if (msg.type === 'VF_COMMAND' && msg.detail) {
        window.dispatchEvent(new CustomEvent('vf:command', { detail: msg.detail }));
        sendResponse?.({ ok: true });
        return false;
      }

      if (msg.type === 'VF_ENGINE_STATUS_UPDATE' && msg.status) {
        notifyEngineStatus(msg.status);
        sendResponse?.({ ok: true });
        return false;
      }

      if (msg.type === 'VF_SYNC_STATE_UPDATE' && msg.syncState) {
        notifySyncState(msg.syncState);
        sendResponse?.({ ok: true });
        return false;
      }

      if (msg.type === 'VF_GET_PAGE_CONTEXT') {
        sendResponse?.({ ok: true, context: latestPageContext });
        return false;
      }

      return false;
    });
  }

  // ---------------------------------------------------------------------------
  // Hydrate chrome.storage.local & live sync state
  // ---------------------------------------------------------------------------
  const readyPromise = (async () => {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const all = await chrome.storage.local.get(null);
        for (const [k, v] of Object.entries(all || {})) {
          if (k === 'vf_sync_state' && v && typeof v === 'object') {
            latestSyncState = { ...latestSyncState, ...v };
            continue;
          }
          if (k.startsWith(INTERNAL_STORAGE_PREFIX)) continue;
          storageCache[k] = v;
        }
        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName !== 'local') return;
          for (const [k, delta] of Object.entries(changes || {})) {
            if (k === 'vf_gateway_status' && delta.newValue) {
              notifyEngineStatus(delta.newValue);
              continue;
            }
            if (k === 'vf_sync_state' && delta.newValue) {
              notifySyncState(delta.newValue);
              continue;
            }
            if (k.startsWith(INTERNAL_STORAGE_PREFIX)) continue;
            storageCache[k] = delta.newValue;
            changeListeners.forEach((cb) => {
              try {
                cb(k, delta.newValue, delta.oldValue);
              } catch (_) {}
            });
          }
        });
      }
      const gwInfo = await sendToBackground({ type: 'VF_GATEWAY_GET_CONFIG' });
      if (gwInfo?.ok) {
        if (gwInfo.config) latestGatewayConfig = gwInfo.config;
        if (gwInfo.status) notifyEngineStatus(gwInfo.status);
        if (gwInfo.syncState) notifySyncState(gwInfo.syncState);
      }
    } catch (_) {}
    return true;
  })();

  // ---------------------------------------------------------------------------
  // Gateway Client Facade (exposed on window.__VF_MV3_BRIDGE__.gateway)
  // ---------------------------------------------------------------------------
  const gatewayApi = {
    isEnabled() {
      return Boolean(latestGatewayConfig.enabled && latestGatewayConfig.hasLicenseToken);
    },

    shouldFallbackToLocal() {
      return latestGatewayConfig.fallbackToLocal !== false;
    },

    getCachedConfig() {
      return { ...latestGatewayConfig };
    },

    getCachedStatus() {
      return latestGatewayStatus;
    },

    async getConfig() {
      const res = await sendToBackground({ type: 'VF_GATEWAY_GET_CONFIG' });
      if (res?.ok) {
        if (res.config) latestGatewayConfig = res.config;
        if (res.status) notifyEngineStatus(res.status);
        if (res.syncState) notifySyncState(res.syncState);
      }
      return res;
    },

    async setConfig(patch) {
      const res = await sendToBackground({ type: 'VF_GATEWAY_SET_CONFIG', patch });
      if (res?.ok) {
        if (res.config) latestGatewayConfig = res.config;
        if (res.status) notifyEngineStatus(res.status);
        if (res.syncState) notifySyncState(res.syncState);
      }
      return res;
    },

    async refreshHealth() {
      const res = await sendToBackground({ type: 'VF_GATEWAY_HEALTH' });
      if (res?.ok && res.status) notifyEngineStatus(res.status);
      return res;
    },

    async validateProviders() {
      const res = await sendToBackground({ type: 'VF_GATEWAY_VALIDATE_PROVIDERS' });
      return res?.data || res;
    },

    async getUsage() {
      return sendToBackground({ type: 'VF_GATEWAY_USAGE' });
    },

    async call(path, opts = {}) {
      const res = await sendToBackground({
        type: 'VF_GATEWAY_CALL',
        path,
        method: opts.method || 'GET',
        query: opts.query,
        body: opts.body,
        idempotencyKey: opts.idempotencyKey,
        responseType: opts.responseType || 'json',
        timeout: opts.timeout || 90000,
        requireAuth: opts.requireAuth !== false
      });
      if (!res?.ok) {
        const err = new Error(res?.error || `Gateway error (${res?.status || 0})`);
        err.status = res?.status || 0;
        err.gatewayError = true;
        throw err;
      }
      return res;
    },

    async getAccountLedger(limit = 30) {
      const res = await this.call('/v1/account/ledger', { method: 'GET', query: { limit } });
      return res.data?.ledger || res.data?.entries || [];
    },

    async ingestVideo(url, opts = {}) {
      const res = await this.call('/v1/ingest/video', {
        method: 'POST',
        body: {
          url,
          lang: opts.lang || 'es',
          extractSkeleton: opts.extractSkeleton !== false
        },
        timeout: opts.timeout || 120000
      });
      return res.data?.data || res.data;
    },

    async ingestChannel(url, opts = {}) {
      const res = await this.call('/v1/ingest/channel', {
        method: 'POST',
        body: {
          url,
          limit: opts.limit || 12
        },
        timeout: opts.timeout || 120000
      });
      return res.data?.data || res.data;
    },

    async getIngestJob(jobId) {
      const res = await this.call(`/v1/ingest/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' });
      return res.data?.job || res.data;
    },

    async generatePipelineConcept(payload) {
      const res = await this.call('/v1/pipeline/concept', {
        method: 'POST',
        body: payload,
        timeout: payload?.timeout || 60000
      });
      return res.data?.data || res.data;
    },

    async aiProviders() {
      const res = await this.call('/v1/ai/providers', { method: 'GET' });
      return res.data?.providers || [];
    },

    async aiComplete(payload) {
      const res = await this.call('/v1/ai/complete', {
        method: 'POST',
        body: payload,
        timeout: payload?.timeout || 120000
      });
      return res.data?.data || res.data;
    },

    async aiTranscribe(payload) {
      const res = await this.call('/v1/ai/transcribe', {
        method: 'POST',
        body: payload,
        timeout: 120000
      });
      return res.data?.data || res.data;
    },

    async mediaSearch(params) {
      const res = await this.call('/v1/media/search', {
        method: 'GET',
        query: {
          q: params.query || params.q,
          type: params.type === 'image' ? 'photo' : (params.type || 'all'),
          aspect: params.aspect || '9:16',
          sources: Array.isArray(params.sources) ? params.sources.join(',') : params.sources,
          limit: params.limit || 16
        },
        timeout: 30000
      });
      return res.data?.data || res.data;
    },

    async mediaProxyBlob(targetUrl) {
      const res = await this.call('/v1/media/proxy', {
        method: 'GET',
        query: { url: targetUrl },
        responseType: 'blob',
        timeout: 120000
      });
      const bytes = base64ToUint8Array(res.responseBase64);
      return new Blob([bytes], { type: res.contentType || 'application/octet-stream' });
    },

    async listVoices() {
      const res = await this.call('/v1/render/voices', { method: 'GET' });
      return res.data?.voices || [];
    },

    async tts(payload) {
      const res = await this.call('/v1/render/tts', {
        method: 'POST',
        body: payload,
        timeout: 150000
      });
      return res.data?.data || res.data;
    },

    async listVideoModels() {
      const res = await this.call('/v1/render/video/models', { method: 'GET' });
      return res.data?.models || [];
    },

    async generateVideoClip(payload, idempotencyKey) {
      const res = await this.call('/v1/render/video', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `ext_vid_${Date.now().toString(36)}`,
        timeout: 60000
      });
      return res.data?.job || res.data;
    },

    async createRenderJob(payload, idempotencyKey) {
      const res = await this.call('/v1/render/generate', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `ext_img_${Date.now().toString(36)}`,
        timeout: 60000
      });
      return res.data?.job || res.data;
    },

    async exportStudioProject(payload, idempotencyKey) {
      const res = await this.call('/v1/render/export', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `ext_exp_${Date.now().toString(36)}`,
        timeout: 90000
      });
      return res.data?.job || res.data;
    },

    async listRenderJobs(limit = 20) {
      const res = await this.call('/v1/render/jobs', { method: 'GET', query: { limit } });
      return res.data?.jobs || [];
    },

    async getRenderJob(jobId) {
      const res = await this.call(`/v1/render/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' });
      return res.data?.job || res.data;
    },

    async cancelRenderJob(jobId) {
      const res = await this.call(`/v1/render/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
      return res.data?.job || res.data;
    },

    async listAssets(limit = 30) {
      const res = await this.call('/v1/render/assets', { method: 'GET', query: { limit } });
      return res.data?.assets || [];
    }
  };

  // ---------------------------------------------------------------------------
  // Public Bridge Surface (100% backward compatible + Embedded Studio Sync API)
  // ---------------------------------------------------------------------------
  const bridge = {
    version: '2.1.0-gateway',
    contractVersion: '2.1.0',
    ready: readyPromise,

    getValue(key, fallback) {
      if (String(key || '').startsWith(INTERNAL_STORAGE_PREFIX)) return fallback;
      return Object.prototype.hasOwnProperty.call(storageCache, key) ? storageCache[key] : fallback;
    },

    setValue(key, val) {
      if (String(key || '').startsWith(INTERNAL_STORAGE_PREFIX)) return;
      storageCache[key] = val;
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ [key]: val });
        }
      } catch (_) {}
    },

    onChange(cb) {
      if (typeof cb === 'function') changeListeners.add(cb);
      return () => changeListeners.delete(cb);
    },

    drainQueue() {
      return radarQueue.splice(0, radarQueue.length);
    },

    async request(options) {
      const res = await sendToBackground({
        type: 'VF_MV3_REQUEST',
        options: {
          method: options?.method || 'GET',
          url: options?.url || '',
          headers: options?.headers || {},
          data: typeof options?.data === 'string' ? options.data : undefined,
          responseType: options?.responseType || 'text',
          timeout: options?.timeout || 90000,
          anonymous: options?.anonymous !== false,
          stripBrowserHeaders: Boolean(options?.stripBrowserHeaders)
        }
      });
      if (!res?.ok) {
        throw new Error(res?.error || 'MV3 request failed.');
      }
      if (options?.responseType === 'arraybuffer') {
        const bytes = base64ToUint8Array(res.responseBase64);
        return { status: res.status, responseText: '', response: bytes.buffer };
      }
      if (options?.responseType === 'blob') {
        const bytes = base64ToUint8Array(res.responseBase64);
        return {
          status: res.status,
          responseText: '',
          response: new Blob([bytes], { type: res.contentType || 'application/octet-stream' })
        };
      }
      return {
        status: res.status,
        responseText: res.responseText || '',
        response: res.responseText || ''
      };
    },

    getPageContext() {
      return { ...latestPageContext };
    },

    getCachedSyncState() {
      return { ...latestSyncState };
    },

    async getSyncState() {
      const res = await sendToBackground({ type: 'VF_GET_SYNC_STATE' });
      if (res?.ok) {
        if (res.config) latestGatewayConfig = res.config;
        if (res.status) notifyEngineStatus(res.status);
        if (res.syncState) notifySyncState(res.syncState);
      }
      return res;
    },

    async resolveStudioUrl(force = true) {
      const res = await sendToBackground({ type: 'VF_RESOLVE_STUDIO_URL', force });
      if (res?.ok && res.resolvedUrl) {
        notifySyncState({
          resolvedStudioUrl: res.resolvedUrl,
          studioReachable: Boolean(res.reachable),
          studioUsedFallback: Boolean(res.usedFallback),
          studioCheckedAt: new Date().toISOString()
        });
      }
      return res;
    },

    async syncRadarToStudio({ url, kind, title, platform, openDrawer = true, source = 'bridge' } = {}) {
      const targetUrl = String(url || latestPageContext.url || location.href).trim();
      const targetKind = kind === 'channel' ? 'channel' : kind === 'video' ? 'video' : (latestPageContext.kind === 'channel' ? 'channel' : 'video');
      const res = await sendToBackground({
        type: 'VF_SYNC_RADAR_TO_STUDIO',
        url: targetUrl,
        kind: targetKind,
        title: title || latestPageContext.title || document.title || '',
        platform: platform || latestPageContext.platform || 'web',
        openDrawer: Boolean(openDrawer),
        source
      });
      if (res?.ok && res.syncState) notifySyncState(res.syncState);
      return res;
    },

    openWebStudioTab({ radarUrl, radarKind } = {}) {
      return sendToBackground({
        type: 'VF_OPEN_WEB_STUDIO',
        radarUrl: radarUrl || latestSyncState.activeRadarUrl || latestPageContext.url || '',
        radarKind: radarKind || latestSyncState.activeRadarKind || 'video'
      });
    },

    getExtensionResourceUrl(path) {
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
          return chrome.runtime.getURL(String(path || ''));
        }
      } catch (_) {}
      return '';
    },

    triggerQuickCapture(url, kind) {
      const targetUrl = url || latestPageContext.url || location.href;
      const targetKind = kind || latestPageContext.kind || 'video';
      return sendToBackground({
        type: 'VF_QUICK_CAPTURE',
        url: targetUrl,
        kind: targetKind,
        platform: latestPageContext.platform,
        title: latestPageContext.title,
        autoAnalyze: true,
        source: 'bridge'
      });
    },

    onEngineStatus(cb) {
      if (typeof cb !== 'function') return () => {};
      engineStatusListeners.add(cb);
      try {
        cb(latestGatewayStatus);
      } catch (_) {}
      return () => engineStatusListeners.delete(cb);
    },

    onPageContext(cb) {
      if (typeof cb !== 'function') return () => {};
      pageContextListeners.add(cb);
      try {
        cb({ ...latestPageContext });
      } catch (_) {}
      return () => pageContextListeners.delete(cb);
    },

    onSyncState(cb) {
      if (typeof cb !== 'function') return () => {};
      syncStateListeners.add(cb);
      try {
        cb({ ...latestSyncState });
      } catch (_) {}
      return () => syncStateListeners.delete(cb);
    },

    onQuickCapture(cb) {
      if (typeof cb !== 'function') return () => {};
      quickCaptureListeners.add(cb);
      return () => quickCaptureListeners.delete(cb);
    },

    gateway: gatewayApi
  };

  window.__VF_MV3_BRIDGE__ = bridge;
  if (typeof globalThis !== 'undefined') globalThis.__VF_MV3_BRIDGE__ = bridge;
})();
