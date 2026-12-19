// ==UserScript==
// @name         Viral Factory Studio — Movable Panel & Gateway Bridge (Contract 2.1.0)
// @namespace    https://viralfactory.studio/
// @version      2.2.1
// @description  Conecta Tampermonkey con Viral Factory API Gateway (:8787) y Web Studio (:3000) con panel flotante movible, estado en vivo :8787 OK, sincronización de feed y generación de Video IA (Fal.ai).
// @author       Viral Factory Studio
// @match        *://www.youtube.com/*
// @match        *://m.youtube.com/*
// @match        *://youtu.be/*
// @match        *://www.tiktok.com/*
// @match        *://www.instagram.com/*
// @match        *://www.facebook.com/*
// @match        *://fb.watch/*
// @match        *://vimeo.com/*
// @match        *://x.com/*
// @match        *://www.reddit.com/*
// @connect      localhost
// @connect      127.0.0.1
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @run-at       document-idle
// ==/UserScript==

(function initViralFactoryUserscriptBridge() {
  'use strict';

  const CONTRACT_VERSION = '2.1.0';
  const STORAGE_KEY = 'vf_studio_gateway_bridge_v2';
  const UI_STATE_KEY = 'vf_tm_floating_ui_v1';

  const DEFAULT_CONFIG = {
    baseUrl: 'http://127.0.0.1:8787',
    studioWebUrl: 'http://localhost:3000',
    studioFallbackUrls: [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5173',
      'http://127.0.0.1:5173'
    ],
    licenseToken: '', // sin token por defecto: el antiguo quedó expuesto. Se configura en Ajustes.
    enabled: true
  };

  function isGatewayPortUrl(rawUrl, gatewayBaseUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const target = new URL(rawUrl.trim());
      if (target.port === '8787') return true;
      if (gatewayBaseUrl) {
        const gw = new URL(String(gatewayBaseUrl).trim());
        if (target.origin === gw.origin) return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function sanitizeStudioUrl(rawUrl, gatewayBaseUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return DEFAULT_CONFIG.studioWebUrl;
    try {
      const parsed = new URL(rawUrl.trim().replace(/\/+$/, ''));
      if (isGatewayPortUrl(parsed.toString(), gatewayBaseUrl)) return DEFAULT_CONFIG.studioWebUrl;
      return parsed.origin + parsed.pathname.replace(/\/+$/, '');
    } catch (_) {
      return DEFAULT_CONFIG.studioWebUrl;
    }
  }

  function normalizeLoadedConfig(raw) {
    const merged = { ...DEFAULT_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) };
    merged.licenseToken = String(merged.licenseToken || '').trim().replace(/^bearer\s+/i, '').split(':')[0].trim();
    if (merged.licenseToken === 'vf_dev_local_token' || merged.licenseToken === 'Ant.1998') {
      merged.licenseToken = DEFAULT_CONFIG.licenseToken;
    }
    merged.studioWebUrl = sanitizeStudioUrl(merged.studioWebUrl, merged.baseUrl);
    if (!merged.baseUrl || !/^https?:\/\//i.test(merged.baseUrl)) {
      merged.baseUrl = DEFAULT_CONFIG.baseUrl;
    }
    return merged;
  }

  function readSafeStorage() {
    try {
      if (typeof GM_getValue === 'function') {
        const raw = GM_getValue(STORAGE_KEY, null);
        if (raw && typeof raw === 'object') return normalizeLoadedConfig(raw);
        if (typeof raw === 'string' && raw.trim()) {
          return normalizeLoadedConfig(JSON.parse(raw));
        }
      }
    } catch (_) {}
    try {
      if (typeof localStorage !== 'undefined') {
        const local = localStorage.getItem(STORAGE_KEY);
        if (local) return normalizeLoadedConfig(JSON.parse(local));
      }
    } catch (_) {}
    return { ...DEFAULT_CONFIG };
  }

  function writeSafeStorage(patch) {
    const current = readSafeStorage();
    const next = normalizeLoadedConfig({ ...current, ...(patch || {}) });
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(STORAGE_KEY, next);
      }
    } catch (_) {}
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
    } catch (_) {}
    return next;
  }

  function validateGatewayUrl(rawUrl) {
    const parsed = new URL(String(rawUrl || '').trim().replace(/\/+$/, ''));
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      throw new Error('Gateway URL debe ser HTTPS o http://127.0.0.1:8787');
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }

  function buildUrl(baseUrl, path, query) {
    const cleanBase = validateGatewayUrl(baseUrl);
    if (!String(path || '').startsWith('/v1/') || String(path).includes('..')) {
      throw new Error('Ruta Gateway inválida; debe iniciar con /v1/.');
    }
    const target = new URL(`${cleanBase}${path}`);
    if (query && typeof query === 'object') {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') {
          target.searchParams.set(String(k), String(v));
        }
      }
    }
    return target.toString();
  }

  function requestGateway(path, opts = {}) {
    const cfg = readSafeStorage();
    const url = buildUrl(cfg.baseUrl, path, opts.query);
    const method = (opts.method || 'GET').toUpperCase();
    const headers = {};
    if (opts.requireAuth !== false && cfg.licenseToken) {
      headers['Authorization'] = `Bearer ${cfg.licenseToken}`;
    }
    if (opts.idempotencyKey) {
      headers['Idempotency-Key'] = String(opts.idempotencyKey);
    }
    if (opts.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
    }

    const bodyText =
      opts.body !== undefined && method !== 'GET' && method !== 'HEAD'
        ? JSON.stringify(opts.body)
        : undefined;

    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method,
          url,
          headers,
          data: bodyText,
          timeout: opts.timeout || 60000,
          onload(res) {
            let parsed = {};
            try {
              parsed = res.responseText ? JSON.parse(res.responseText) : {};
            } catch (_) {
              parsed = { raw: res.responseText };
            }
            if (res.status < 200 || res.status >= 300 || parsed?.ok === false) {
              reject(new Error(parsed?.error || `Gateway HTTP ${res.status}`));
              return;
            }
            resolve(parsed);
          },
          onerror() {
            reject(new Error('No se pudo conectar con Viral Factory Gateway (:8787).'));
          },
          ontimeout() {
            reject(new Error('Tiempo de espera agotado contactando el Gateway.'));
          }
        });
      });
    }

    return fetch(url, { method, headers, body: bodyText }).then(async (res) => {
      const parsed = await res.json().catch(() => ({}));
      if (!res.ok || parsed?.ok === false) {
        throw new Error(parsed?.error || `Gateway HTTP ${res.status}`);
      }
      return parsed;
    });
  }

  const client = {
    contractVersion: CONTRACT_VERSION,
    getConfig: readSafeStorage,
    setConfig: writeSafeStorage,

    health() {
      return requestGateway('/v1/health', { method: 'GET', requireAuth: false, timeout: 8000 });
    },

    accountUsage() {
      return requestGateway('/v1/account/usage', { method: 'GET', timeout: 8000 });
    },

    ingestVideo(url, opts = {}) {
      return requestGateway('/v1/ingest/video', {
        method: 'POST',
        body: { url, lang: opts.lang || 'es', extractSkeleton: opts.extractSkeleton !== false },
        timeout: 90000
      });
    },

    ingestChannel(url, opts = {}) {
      return requestGateway('/v1/ingest/channel', {
        method: 'POST',
        body: { url, limit: opts.limit || 12 },
        timeout: 90000
      });
    },

    generateConcept(payload) {
      return requestGateway('/v1/pipeline/concept', {
        method: 'POST',
        body: payload,
        timeout: 60000
      });
    },

    completeAI(payload) {
      return requestGateway('/v1/ai/complete', {
        method: 'POST',
        body: payload,
        timeout: 90000
      });
    },

    searchMedia(params) {
      const normalizedType = params?.type === 'image' ? 'photo' : (params?.type || 'all');
      return requestGateway('/v1/media/search', {
        method: 'GET',
        query: {
          q: params?.query || params?.q || '',
          type: normalizedType,
          aspect: params?.aspect || '9:16',
          limit: params?.limit || 16
        }
      });
    },

    synthesizeVoice(payload) {
      return requestGateway('/v1/render/tts', {
        method: 'POST',
        body: payload,
        timeout: 120000
      });
    },

    listVideoModels() {
      return requestGateway('/v1/render/video/models', { method: 'GET' });
    },

    generateVideoClip(payload, idempotencyKey) {
      return requestGateway('/v1/render/video', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `tm_vid_${Date.now().toString(36)}`
      });
    },

    exportProject(payload, idempotencyKey) {
      return requestGateway('/v1/render/export', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `tm_exp_${Date.now().toString(36)}`,
        timeout: 90000
      });
    },

    getJob(jobId) {
      return requestGateway(`/v1/render/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' });
    },

    listJobs(limit = 30) {
      return requestGateway('/v1/render/jobs', { method: 'GET', query: { limit } });
    },

    cancelJob(jobId) {
      return requestGateway(`/v1/render/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
    },

    listAssets() {
      return requestGateway('/v1/render/assets', { method: 'GET' });
    },

    getAccountLedger() {
      return requestGateway('/v1/account/ledger', { method: 'GET' });
    },

    openWebStudio(radarUrl) {
      const cfg = readSafeStorage();
      const safeStudio = sanitizeStudioUrl(cfg.studioWebUrl, cfg.baseUrl);
      const target = new URL(validateGatewayUrl(safeStudio));
      const candidate = radarUrl || (typeof location !== 'undefined' ? location.href : '');
      if (/^https?:\/\//i.test(candidate)) {
        target.searchParams.set('radar', candidate);
      }
      target.searchParams.set('gateway', cfg.baseUrl || DEFAULT_CONFIG.baseUrl);
      if (typeof GM_openInTab === 'function') {
        GM_openInTab(target.toString(), { active: true });
      } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(target.toString(), '_blank', 'noopener,noreferrer');
      }
      return target.toString();
    }
  };

  if (typeof window !== 'undefined') {
    window.__VF_GATEWAY_CLIENT__ = client;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = client;
  }

  // ---------------------------------------------------------------------------
  // Movable Floating Menu UI (Tampermonkey) — Only runs in browser DOM when
  // the MV3 extension drawer is not already active on the page.
  // ---------------------------------------------------------------------------
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  function loadUiState() {
    try {
      if (typeof GM_getValue === 'function') {
        const raw = GM_getValue(UI_STATE_KEY, null);
        if (raw && typeof raw === 'object') return raw;
        if (typeof raw === 'string' && raw.trim()) return JSON.parse(raw);
      }
    } catch (_) {}
    try {
      const local = window.localStorage.getItem(UI_STATE_KEY);
      if (local) return JSON.parse(local);
    } catch (_) {}
    return {};
  }

  function saveUiState(patch) {
    const next = { ...loadUiState(), ...(patch || {}) };
    try {
      if (typeof GM_setValue === 'function') GM_setValue(UI_STATE_KEY, next);
    } catch (_) {}
    try {
      window.localStorage.setItem(UI_STATE_KEY, JSON.stringify(next));
    } catch (_) {}
    return next;
  }

  function detectPageFeedContext() {
    const url = location.href;
    const h = location.hostname.toLowerCase();
    const p = location.pathname;
    let platform = 'Web';
    let kind = 'video';
    if (h.includes('youtube.com') || h === 'youtu.be') {
      platform = 'YouTube';
      kind = /^\/(@|channel\/|c\/|user\/)/.test(p) ? 'channel' : 'video';
    } else if (h.includes('tiktok.com')) {
      platform = 'TikTok';
      kind = /^\/@[^/]+\/?$/.test(p) ? 'channel' : 'video';
    } else if (h.includes('instagram.com')) {
      platform = 'Instagram';
      kind = /^\/(reel|reels|p)\//.test(p) ? 'video' : 'channel';
    } else if (h.includes('facebook.com') || h === 'fb.watch') {
      platform = 'Facebook';
    }
    const title = (document.title || '').replace(/\s*-\s*YouTube$/i, '').trim() || platform;
    return { url, platform, kind, title };
  }

  function clampBox(rect, minW = 380, minH = 340) {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const width = Math.min(vw - 24, Math.max(minW, Number(rect?.width) || Math.min(920, vw - 48)));
    const height = Math.min(vh - 24, Math.max(minH, Number(rect?.height) || Math.min(680, vh - 80)));
    const maxLeft = Math.max(12, vw - width - 12);
    const maxTop = Math.max(12, vh - height - 12);
    const left = Math.round(Math.min(maxLeft, Math.max(12, Number.isFinite(Number(rect?.left)) ? Number(rect.left) : vw - width - 20)));
    const top = Math.round(Math.min(maxTop, Math.max(12, Number.isFinite(Number(rect?.top)) ? Number(rect.top) : Math.max(20, vh - height - 68))));
    return { left, top, width, height };
  }

  function clampFab(pos) {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const left = Math.round(Math.min(vw - 175, Math.max(10, Number.isFinite(Number(pos?.left)) ? Number(pos.left) : vw - 190)));
    const top = Math.round(Math.min(vh - 46, Math.max(10, Number.isFinite(Number(pos?.top)) ? Number(pos.top) : vh - 56)));
    return { left, top };
  }

  let uiInitialized = false;
  let healthTimer = null;
  let pollJobTimer = null;

  function mountTampermonkeyPanel(forceShow = false) {
    // Avoid duplicating UI if Chrome MV3 extension companion is active on this page
    if (
      !forceShow &&
      (document.getElementById('vr-fab') ||
        document.getElementById('vr-panel') ||
        window.__VF_MV3_BRIDGE__ ||
        window.__VF_STUDIO_COMPANION_LOADED__)
    ) {
      return;
    }
    if (uiInitialized && document.getElementById('vf-tm-panel')) return;
    const root = document.body || document.documentElement;
    if (!root) return;
    uiInitialized = true;

    const uiState = loadUiState();
    let cfg = readSafeStorage();
    let activeTabMode = uiState.view === 'direct' ? 'direct' : 'studio';
    let isOpen = Boolean(forceShow || uiState.open);
    let isMax = Boolean(uiState.maximized);

    if (!document.getElementById('vf-tm-css')) {
      const style = document.createElement('style');
      style.id = 'vf-tm-css';
      style.textContent = `
        #vf-tm-fab {
          position: fixed; z-index: 2147483642; display: inline-flex; align-items: center; gap: 8px;
          padding: 7px 12px; border-radius: 10px; background: #151924; color: #f3f5f8;
          border: 1px solid rgba(255,255,255,0.18); box-shadow: 0 14px 34px rgba(0,0,0,0.6);
          font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          cursor: grab; user-select: none; touch-action: none;
        }
        #vf-tm-fab:hover { border-color: #5e6ad2; background: #1d2332; }
        #vf-tm-fab .dot { width: 7px; height: 7px; border-radius: 50%; background: #5e6ad2; }
        #vf-tm-fab .tag { background: rgba(94,106,210,0.2); color: #c7d2fe; padding: 2px 6px; border-radius: 5px; font: 600 10.5px/1.1 monospace; }
        #vf-tm-panel {
          position: fixed; z-index: 2147483643; display: none; flex-direction: column; overflow: hidden;
          background: #090b10; color: #f3f5f8; border: 1px solid rgba(255,255,255,0.18);
          border-radius: 12px; box-shadow: 0 26px 72px rgba(0,0,0,0.85);
          font: 400 12.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        #vf-tm-panel.open { display: flex; }
        #vf-tm-panel * { box-sizing: border-box; }
        #vf-tm-panel .tm-top {
          height: 44px; display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 0 10px; background: #0f121a; border-bottom: 1px solid rgba(255,255,255,0.09);
          cursor: grab; user-select: none; flex-shrink: 0;
        }
        #vf-tm-panel.dragging .tm-top { cursor: grabbing; }
        #vf-tm-panel.interacting iframe { pointer-events: none; }
        #vf-tm-panel .tm-left, #vf-tm-panel .tm-right { display: flex; align-items: center; gap: 6px; min-width: 0; }
        #vf-tm-panel .tm-mark {
          width: 24px; height: 24px; border-radius: 6px; background: #5e6ad2; color: #fff;
          display: inline-flex; align-items: center; justify-content: center; font: 700 11px/1 sans-serif; flex-shrink: 0;
        }
        #vf-tm-panel .tm-feed {
          max-width: 210px; padding: 4px 8px; border-radius: 7px; background: #151924;
          border: 1px solid rgba(255,255,255,0.08); color: #b9c2d3; font-size: 11px;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        #vf-tm-panel .tm-pill {
          display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 7px;
          background: #151924; border: 1px solid rgba(255,255,255,0.08); font: 500 11px/1.2 monospace; color: #b9c2d3;
        }
        #vf-tm-panel .tm-dot { width: 6px; height: 6px; border-radius: 50%; background: #828ca0; }
        #vf-tm-panel .tm-dot.ok { background: #22c55e; }
        #vf-tm-panel .tm-dot.warn { background: #f59e0b; }
        #vf-tm-panel .tm-dot.err { background: #ef4444; }
        #vf-tm-panel button {
          border: 1px solid rgba(255,255,255,0.16); background: #151924; color: #f3f5f8;
          border-radius: 7px; padding: 5px 8px; font: 600 11px/1.2 sans-serif; cursor: pointer; white-space: nowrap;
        }
        #vf-tm-panel button:hover { background: #1e2434; }
        #vf-tm-panel button.pri { background: #5e6ad2; border-color: #5e6ad2; color: #fff; }
        #vf-tm-panel button.active { background: rgba(94,106,210,0.22); border-color: #5e6ad2; color: #e0e7ff; }
        #vf-tm-panel .tm-body { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
        #vf-tm-frame { width: 100%; height: 100%; border: 0; flex: 1; background: #090b10; }
        #vf-tm-direct, #vf-tm-settings {
          position: absolute; inset: 0; overflow-y: auto; padding: 14px; display: none; flex-direction: column; gap: 10px;
          background: #0b0d14;
        }
        #vf-tm-direct.open, #vf-tm-settings.open { display: flex; }
        #vf-tm-panel .tm-card {
          background: #151924; border: 1px solid rgba(255,255,255,0.1); border-radius: 10px;
          padding: 12px; display: flex; flex-direction: column; gap: 8px;
        }
        #vf-tm-panel input, #vf-tm-panel textarea, #vf-tm-panel select {
          width: 100%; background: #080a0f; color: #f3f5f8; border: 1px solid rgba(255,255,255,0.16);
          border-radius: 7px; padding: 7px 9px; font: 400 12px/1.3 sans-serif;
        }
        #vf-tm-panel .tm-resize {
          position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; cursor: nwse-resize; z-index: 15;
          background: linear-gradient(135deg, transparent 50%, rgba(165,180,252,0.5) 50%);
        }
        #vf-tm-banner {
          display: none; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 12px;
          background: #1a1525; border-bottom: 1px solid rgba(245,158,11,0.35); font-size: 11.5px; color: #fde68a;
        }
        #vf-tm-banner.visible { display: flex; }
      `;
      (document.head || document.documentElement).appendChild(style);
    }

    const fab = document.createElement('button');
    fab.id = 'vf-tm-fab';
    fab.type = 'button';
    fab.title = 'Viral Factory Studio (Arrastrar para mover · Alt+R para abrir/cerrar)';
    fab.innerHTML = '<span class="dot"></span><span>Viral Factory</span><span class="tag" id="vf-tm-fab-tag">TM</span>';
    const fabPos = clampFab(uiState);
    fab.style.left = `${fabPos.left}px`;
    fab.style.top = `${fabPos.top}px`;

    const panel = document.createElement('section');
    panel.id = 'vf-tm-panel';
    if (isOpen) panel.classList.add('open');

    const box = clampBox(uiState);
    panel.style.left = `${isMax ? 10 : box.left}px`;
    panel.style.top = `${isMax ? 10 : box.top}px`;
    panel.style.width = `${isMax ? (window.innerWidth - 20) : box.width}px`;
    panel.style.height = `${isMax ? (window.innerHeight - 20) : box.height}px`;

    panel.innerHTML = `
      <header class="tm-top" data-tm-drag="1">
        <div class="tm-left">
          <span class="tm-mark">VF</span>
          <strong style="font-size:12.5px;white-space:nowrap;">Viral Factory</strong>
          <span id="vf-tm-feed" class="tm-feed">Detectando...</span>
        </div>
        <div class="tm-right">
          <button id="vf-tm-sync" class="pri" type="button">Sincronizar feed</button>
          <span class="tm-pill" title="Estado Gateway (:8787)"><span id="vf-tm-gw-dot" class="tm-dot"></span><span id="vf-tm-gw-txt">:8787</span></span>
          <button id="vf-tm-tab-studio" type="button" title="Ver Web Studio (:3000)">Studio :3000</button>
          <button id="vf-tm-tab-direct" type="button" title="Control directo Gateway (:8787) + Fal.ai Video IA">Fal.ai (:8787)</button>
          <button id="vf-tm-tab-settings" type="button">Ajustes</button>
          <button id="vf-tm-open-tab" type="button" title="Abrir http://localhost:3000 en pestaña nueva">↗</button>
          <button id="vf-tm-max" type="button" title="Maximizar">⛶</button>
          <button id="vf-tm-close" type="button" title="Minimizar">✕</button>
        </div>
      </header>
      <div id="vf-tm-banner">
        <span>Si la web bloquea el iframe de http://localhost:3000 (CSP) o :3000 está apagado, usa "Fal.ai (:8787)" o abre :3000 en otra pestaña.</span>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          <button id="vf-tm-connect-3000" class="pri" type="button">Conectar :3000</button>
          <button id="vf-tm-switch-direct" type="button">Usar :8787 directo</button>
        </div>
      </div>
      <div class="tm-body">
        <iframe id="vf-tm-frame" title="Viral Factory Web Studio"></iframe>
        <div id="vf-tm-direct">
          <div class="tm-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong>M1 · Sincronizar e Ingestar URL actual (:8787)</strong>
              <button id="vf-tm-ingest-btn" type="button">Analizar en M1</button>
            </div>
            <input id="vf-tm-radar-url" type="text" placeholder="https://www.youtube.com/watch?v=..." />
            <div id="vf-tm-ingest-status" style="font-size:11.5px;color:#b9c2d3;">${cfg.licenseToken ? 'Listo para analizar.' : 'Falta el token de licencia: configúralo en Ajustes.'}</div>
          </div>
          <div class="tm-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong>M4 · Generación de Video (JSON2Video v2 via POST /v1/render/video)</strong>
              <button id="vf-tm-load-models" type="button">Actualizar modelos</button>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select id="vf-tm-video-model">
                <option value="json2video/v2/text-to-video">JSON2Video v2 · Texto / Prompt</option>
                <option value="json2video/v2/full-hd">JSON2Video v2 · Full HD</option>
              </select>
              <select id="vf-tm-video-ratio">
                <option value="9:16|5">9:16 Vertical · 5s</option>
                <option value="16:9|5">16:9 Horizontal · 5s</option>
                <option value="1:1|5">1:1 Cuadrado · 5s</option>
              </select>
            </div>
            <textarea id="vf-tm-video-prompt" rows="3" placeholder="Describe la escena o texto para JSON2Video..."></textarea>
            <div style="display:flex;align-items:center;gap:8px;">
              <button id="vf-tm-gen-video" class="pri" type="button">Generar Video (JSON2Video)</button>
              <span id="vf-tm-video-status" style="font-size:11.5px;color:#b9c2d3;">Listo (:8787)</span>
            </div>
            <video id="vf-tm-video-player" controls playsinline style="display:none;width:100%;max-height:240px;border-radius:8px;background:#000;"></video>
          </div>
        </div>
        <div id="vf-tm-settings">
          <div class="tm-card">
            <strong>Ajustes Tampermonkey &amp; Gateway (:8787)</strong>
            <label style="font-size:11px;color:#b9c2d3;">URL Web Studio (nunca usar :8787 aquí)</label>
            <input id="vf-tm-cfg-studio" type="text" />
            <label style="font-size:11px;color:#b9c2d3;">URL API Gateway</label>
            <input id="vf-tm-cfg-gw" type="text" />
            <label style="font-size:11px;color:#b9c2d3;">Token de Licencia (LICENSE_TOKENS en .env)</label>
            <input id="vf-tm-cfg-token" type="text" />
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button id="vf-tm-save-cfg" class="pri" type="button">Guardar y reconectar</button>
              <button id="vf-tm-preset-3000" type="button">Usar :3000 + Gateway local</button>
            </div>
          </div>
        </div>
      </div>
      <div class="tm-resize" data-tm-resize="1" title="Redimensionar"></div>
    `;

    root.appendChild(fab);
    root.appendChild(panel);

    const frame = document.getElementById('vf-tm-frame');
    const directEl = document.getElementById('vf-tm-direct');
    const settingsEl = document.getElementById('vf-tm-settings');
    const bannerEl = document.getElementById('vf-tm-banner');

    function updateFeedUI() {
      const ctx = detectPageFeedContext();
      const feedBadge = document.getElementById('vf-tm-feed');
      const radarIn = document.getElementById('vf-tm-radar-url');
      if (feedBadge) feedBadge.textContent = `${ctx.platform} · ${ctx.title.slice(0, 32)}`;
      if (radarIn && (!radarIn.value || radarIn.dataset.auto === '1')) {
        radarIn.value = ctx.url;
        radarIn.dataset.auto = '1';
      }
      return ctx;
    }

    function buildStudioFrameSrc(radarUrl) {
      cfg = readSafeStorage();
      const safeStudio = sanitizeStudioUrl(cfg.studioWebUrl, cfg.baseUrl);
      const u = new URL(safeStudio + '/');
      u.searchParams.set('embedded', '1');
      u.searchParams.set('surface', 'userscript');
      u.searchParams.set('gateway', cfg.baseUrl || DEFAULT_CONFIG.baseUrl);
      if (cfg.licenseToken) u.searchParams.set('token', cfg.licenseToken);
      if (radarUrl && /^https?:\/\//i.test(radarUrl)) u.searchParams.set('radar', radarUrl);
      u.searchParams.set('sync', String(Date.now()));
      return u.toString();
    }

    function setView(mode) {
      activeTabMode = mode;
      saveUiState({ view: mode === 'direct' ? 'direct' : 'studio' });
      directEl.classList.toggle('open', mode === 'direct');
      settingsEl.classList.toggle('open', mode === 'settings');
      frame.style.display = mode === 'studio' ? 'block' : 'none';
      document.getElementById('vf-tm-tab-studio').classList.toggle('active', mode === 'studio');
      document.getElementById('vf-tm-tab-direct').classList.toggle('active', mode === 'direct');
      document.getElementById('vf-tm-tab-settings').classList.toggle('active', mode === 'settings');
      if (mode === 'studio') {
        const ctx = updateFeedUI();
        if (!frame.src) frame.src = buildStudioFrameSrc(ctx.url);
        bannerEl.classList.add('visible');
      } else {
        bannerEl.classList.remove('visible');
      }
    }

    async function refreshGatewayHealth() {
      const dot = document.getElementById('vf-tm-gw-dot');
      const txt = document.getElementById('vf-tm-gw-txt');
      try {
        await client.health();
        try {
          await client.accountUsage();
          if (dot) dot.className = 'tm-dot ok';
          if (txt) {
            txt.textContent = ':8787 OK';
            txt.style.color = '#86efac';
          }
        } catch (_) {
          if (dot) dot.className = 'tm-dot warn';
          if (txt) {
            txt.textContent = ':8787 Token';
            txt.style.color = '#fcd34d';
          }
        }
      } catch (_) {
        if (dot) dot.className = 'tm-dot err';
        if (txt) {
          txt.textContent = ':8787 Off';
          txt.style.color = '#fca5a5';
        }
      }
    }

    function setOpen(nextOpen) {
      isOpen = Boolean(nextOpen);
      panel.classList.toggle('open', isOpen);
      saveUiState({ open: isOpen });
      const tag = document.getElementById('vf-tm-fab-tag');
      if (tag) tag.textContent = isOpen ? 'Activo' : 'TM';
      if (isOpen) {
        setView(activeTabMode);
        refreshGatewayHealth();
      }
    }

    // Draggable FAB
    let fabDrag = null;
    fab.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const r = fab.getBoundingClientRect();
      fab.dataset.justDragged = '0';
      fabDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ox: r.left, oy: r.top, moved: false };
      try { fab.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    fab.addEventListener('pointermove', (ev) => {
      if (!fabDrag || ev.pointerId !== fabDrag.id) return;
      const dx = ev.clientX - fabDrag.sx;
      const dy = ev.clientY - fabDrag.sy;
      if (!fabDrag.moved && Math.hypot(dx, dy) >= 5) fabDrag.moved = true;
      if (fabDrag.moved) {
        const next = clampFab({ left: fabDrag.ox + dx, top: fabDrag.oy + dy });
        fab.style.left = `${next.left}px`;
        fab.style.top = `${next.top}px`;
      }
    });
    const stopFabDrag = (ev) => {
      if (!fabDrag || ev.pointerId !== fabDrag.id) return;
      try { fab.releasePointerCapture(fabDrag.id); } catch (_) {}
      if (fabDrag.moved) {
        fab.dataset.justDragged = '1';
        saveUiState({ fabLeft: parseInt(fab.style.left, 10), fabTop: parseInt(fab.style.top, 10) });
      }
      fabDrag = null;
    };
    fab.addEventListener('pointerup', stopFabDrag);
    fab.addEventListener('pointercancel', stopFabDrag);
    fab.addEventListener('click', () => {
      if (fab.dataset.justDragged === '1') {
        fab.dataset.justDragged = '0';
        return;
      }
      setOpen(!isOpen);
    });

    // Draggable Panel
    const dragHeader = panel.querySelector('[data-tm-drag="1"]');
    let panelDrag = null;
    dragHeader?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || ev.target?.closest?.('button')) return;
      if (isMax) {
        isMax = false;
        saveUiState({ maximized: false });
      }
      const r = panel.getBoundingClientRect();
      panelDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ox: r.left, oy: r.top, w: r.width, h: r.height };
      panel.classList.add('dragging', 'interacting');
      try { dragHeader.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
    });
    dragHeader?.addEventListener('pointermove', (ev) => {
      if (!panelDrag || ev.pointerId !== panelDrag.id) return;
      const clamped = clampBox({
        left: panelDrag.ox + (ev.clientX - panelDrag.sx),
        top: panelDrag.oy + (ev.clientY - panelDrag.sy),
        width: panelDrag.w,
        height: panelDrag.h
      });
      panel.style.left = `${clamped.left}px`;
      panel.style.top = `${clamped.top}px`;
    });
    const stopPanelDrag = (ev) => {
      if (!panelDrag || ev.pointerId !== panelDrag.id) return;
      try { dragHeader.releasePointerCapture(panelDrag.id); } catch (_) {}
      panel.classList.remove('dragging', 'interacting');
      saveUiState({ left: parseInt(panel.style.left, 10), top: parseInt(panel.style.top, 10) });
      panelDrag = null;
    };
    dragHeader?.addEventListener('pointerup', stopPanelDrag);
    dragHeader?.addEventListener('pointercancel', stopPanelDrag);

    // Resizable Panel
    const resizeHandle = panel.querySelector('[data-tm-resize="1"]');
    let panelResize = null;
    resizeHandle?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || isMax) return;
      const r = panel.getBoundingClientRect();
      panelResize = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, left: r.left, top: r.top, w: r.width, h: r.height };
      panel.classList.add('interacting');
      try { resizeHandle.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
    });
    resizeHandle?.addEventListener('pointermove', (ev) => {
      if (!panelResize || ev.pointerId !== panelResize.id) return;
      const clamped = clampBox({
        left: panelResize.left,
        top: panelResize.top,
        width: panelResize.w + (ev.clientX - panelResize.sx),
        height: panelResize.h + (ev.clientY - panelResize.sy)
      });
      panel.style.width = `${clamped.width}px`;
      panel.style.height = `${clamped.height}px`;
    });
    const stopPanelResize = (ev) => {
      if (!panelResize || ev.pointerId !== panelResize.id) return;
      try { resizeHandle.releasePointerCapture(panelResize.id); } catch (_) {}
      panel.classList.remove('interacting');
      saveUiState({ width: parseInt(panel.style.width, 10), height: parseInt(panel.style.height, 10) });
      panelResize = null;
    };
    resizeHandle?.addEventListener('pointerup', stopPanelResize);
    resizeHandle?.addEventListener('pointercancel', stopPanelResize);

    // Panel Actions
    document.getElementById('vf-tm-close').addEventListener('click', () => setOpen(false));
    document.getElementById('vf-tm-max').addEventListener('click', () => {
      isMax = !isMax;
      saveUiState({ maximized: isMax });
      if (isMax) {
        panel.style.left = '10px';
        panel.style.top = '10px';
        panel.style.width = `${window.innerWidth - 20}px`;
        panel.style.height = `${window.innerHeight - 20}px`;
      } else {
        const b = clampBox(loadUiState());
        panel.style.left = `${b.left}px`;
        panel.style.top = `${b.top}px`;
        panel.style.width = `${b.width}px`;
        panel.style.height = `${b.height}px`;
      }
    });
    document.getElementById('vf-tm-open-tab').addEventListener('click', () => client.openWebStudio(location.href));
    document.getElementById('vf-tm-connect-3000').addEventListener('click', () => {
      cfg = writeSafeStorage({ studioWebUrl: 'http://localhost:3000' });
      frame.src = buildStudioFrameSrc(location.href);
      setView('studio');
    });
    document.getElementById('vf-tm-switch-direct').addEventListener('click', () => setView('direct'));
    document.getElementById('vf-tm-tab-studio').addEventListener('click', () => setView('studio'));
    document.getElementById('vf-tm-tab-direct').addEventListener('click', () => setView('direct'));
    document.getElementById('vf-tm-tab-settings').addEventListener('click', () => {
      cfg = readSafeStorage();
      document.getElementById('vf-tm-cfg-studio').value = cfg.studioWebUrl;
      document.getElementById('vf-tm-cfg-gw').value = cfg.baseUrl;
      document.getElementById('vf-tm-cfg-token').value = cfg.licenseToken;
      setView('settings');
    });

    document.getElementById('vf-tm-sync').addEventListener('click', () => {
      const ctx = updateFeedUI();
      if (activeTabMode === 'studio' && frame.contentWindow) {
        try {
          frame.contentWindow.postMessage(
            {
              source: 'viral-factory-extension',
              contractVersion: CONTRACT_VERSION,
              type: 'VF_STUDIO_SYNC_RADAR',
              payload: { url: ctx.url, kind: ctx.kind, gatewayUrl: cfg.baseUrl, syncNonce: Date.now() }
            },
            '*'
          );
        } catch (_) {}
      }
      if (!frame.src) frame.src = buildStudioFrameSrc(ctx.url);
    });

    document.getElementById('vf-tm-save-cfg').addEventListener('click', () => {
      const nextStudio = sanitizeStudioUrl(document.getElementById('vf-tm-cfg-studio').value, document.getElementById('vf-tm-cfg-gw').value);
      const nextGw = document.getElementById('vf-tm-cfg-gw').value.trim() || DEFAULT_CONFIG.baseUrl;
      const nextTok = document.getElementById('vf-tm-cfg-token').value.trim() || DEFAULT_CONFIG.licenseToken;
      cfg = writeSafeStorage({ studioWebUrl: nextStudio, baseUrl: nextGw, licenseToken: nextTok });
      frame.src = buildStudioFrameSrc(location.href);
      refreshGatewayHealth();
      setView('studio');
    });
    document.getElementById('vf-tm-preset-3000').addEventListener('click', () => {
      document.getElementById('vf-tm-cfg-studio').value = 'http://localhost:3000';
      document.getElementById('vf-tm-cfg-gw').value = 'http://127.0.0.1:8787';
    });

    document.getElementById('vf-tm-ingest-btn').addEventListener('click', async () => {
      const st = document.getElementById('vf-tm-ingest-status');
      const url = document.getElementById('vf-tm-radar-url').value.trim();
      st.textContent = 'Analizando en Gateway M1...';
      try {
        const res = await requestGateway('/v1/ingest/extract', { method: 'POST', body: { url } });
        const title = res?.title || res?.video?.title || url;
        st.textContent = `OK M1: ${title}`;
        st.style.color = '#86efac';
        const promptEl = document.getElementById('vf-tm-video-prompt');
        if (promptEl && !promptEl.value.trim()) {
          promptEl.value = `Escena vertical cinematográfica inspirada en: ${String(title).slice(0, 140)}, iluminación dramática.`;
        }
      } catch (err) {
        st.textContent = err?.message || 'Error en M1.';
        st.style.color = '#fca5a5';
      }
    });

    document.getElementById('vf-tm-load-models').addEventListener('click', async () => {
      const sel = document.getElementById('vf-tm-video-model');
      try {
        const res = await client.listVideoModels();
        if (Array.isArray(res?.models) && res.models.length) {
          const textModels = res.models.filter((m) => String(m.mode || '').includes('text'));
          const list = textModels.length ? textModels : res.models;
          sel.innerHTML = '';
          list.forEach((m) => {
            const opt = document.createElement('option');
            opt.value = m.id;
            opt.textContent = `${m.label || m.id} (${m.provider || 'json2video'})`;
            sel.appendChild(opt);
          });
        }
      } catch (_) {}
    });

    document.getElementById('vf-tm-gen-video').addEventListener('click', async () => {
      if (pollJobTimer) clearTimeout(pollJobTimer);
      const model = document.getElementById('vf-tm-video-model').value;
      const [aspectRatio, durationStr] = String(document.getElementById('vf-tm-video-ratio').value || '9:16|5').split('|');
      const prompt = document.getElementById('vf-tm-video-prompt').value.trim();
      const statusEl = document.getElementById('vf-tm-video-status');
      const player = document.getElementById('vf-tm-video-player');
      if (prompt.length < 4) {
        statusEl.textContent = 'Escribe un prompt de al menos 4 caracteres.';
        statusEl.style.color = '#fcd34d';
        return;
      }
      statusEl.textContent = 'Enviando a POST /v1/render/video...';
      statusEl.style.color = '#b9c2d3';
      try {
        const duration = Number(durationStr) || 5;
        const res = await client.generateVideoClip({
          provider: 'json2video',
          model,
          prompt,
          aspectRatio,
          durationSec: duration,
          duration
        });
        const jobId = res?.job?.id || res?.jobId || res?.job?.jobId || res?.id;
        const directOutput = res?.job?.outputUrl || res?.videoUrl || res?.job?.videoUrl;
        if (directOutput) {
          player.style.display = 'block';
          player.src = directOutput;
          statusEl.textContent = 'Video JSON2Video generado ✓';
          statusEl.style.color = '#86efac';
          return;
        }
        if (jobId) {
          const poll = async (attempt = 0) => {
            if (attempt > 45) return;
            try {
              const jr = await client.getJob(jobId);
              const job = jr?.job || jr;
              const vUrl = job?.outputUrl || job?.videoUrl || job?.result?.videoUrl || job?.result?.downloadUrl;
              if ((job?.status === 'completed' || job?.status === 'succeeded') && vUrl) {
                player.style.display = 'block';
                player.src = vUrl;
                statusEl.textContent = 'Video JSON2Video generado ✓';
                statusEl.style.color = '#86efac';
                return;
              }
              if (job?.status === 'failed' || job?.status === 'cancelled') {
                statusEl.textContent = job?.error || 'Error Fal.ai.';
                statusEl.style.color = '#fca5a5';
                return;
              }
              statusEl.textContent = `Renderizando Fal.ai (${job?.status || 'queued'})... #${attempt + 1}`;
              pollJobTimer = setTimeout(() => poll(attempt + 1), 2500);
            } catch (e) {
              statusEl.textContent = e?.message || 'Error consultando job.';
            }
          };
          poll(0);
        }
      } catch (err) {
        statusEl.textContent = err?.message || 'Error generando video.';
        statusEl.style.color = '#fca5a5';
      }
    });

    updateFeedUI();
    if (isOpen) {
      setOpen(true);
    }
    refreshGatewayHealth();
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = setInterval(refreshGatewayHealth, 12000);
  }

  // Only register DOM hooks in real browser environments
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Viral Factory: Abrir/Cerrar Panel Flotante', () => {
      mountTampermonkeyPanel(true);
      const panel = document.getElementById('vf-tm-panel');
      if (panel) {
        const next = !panel.classList.contains('open');
        panel.classList.toggle('open', next);
        saveUiState({ open: next });
      }
    });
    GM_registerMenuCommand('Viral Factory: Abrir Web Studio (:3000)', () => {
      client.openWebStudio(location.href);
    });
  }

  window.addEventListener('keydown', (ev) => {
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === 'r') {
      if (!document.getElementById('vr-panel')) {
        mountTampermonkeyPanel(true);
      }
    }
  });

  // Delay slightly to let MV3 content scripts mount first so we avoid duplicate floating buttons
  setTimeout(() => mountTampermonkeyPanel(false), 650);
})();

// --- VFS Character Manager Loader ---
(() => {
  if (document.getElementById("vfs-character-ui-script")) return;
  const s = document.createElement("script");
  s.id = "vfs-character-ui-script";
  s.src = "http://127.0.0.1:8787/vfs-character-ui.js";
  s.onerror = () => {
    // Fallback local si el servidor no expone /vfs-character-ui.js aun
    window.VFS_CHARACTER_FALLBACK = true;
  };
  (document.head || document.documentElement).appendChild(s);
})();
