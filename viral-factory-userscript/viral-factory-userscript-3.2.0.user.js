// ==UserScript==
// @name         Viral Factory Studio — Panel Flotante + Gateway Bridge (v3.2)
// @namespace    https://viralfactory.studio/
// @version      3.2.0
// @description  Panel flotante movible de Viral Factory en cualquier página: estado :8787, feed actual, Video IA (proveedor según el modelo), Studio :3000 y ajustes. Posición y estado se guardan.
// @author       Viral Factory Studio
// @match        *://www.youtube.com/*
// @match        *://m.youtube.com/*
// @match        *://youtu.be/*
// @match        *://www.tiktok.com/*
// @match        *://www.instagram.com/*
// @match        *://www.facebook.com/*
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
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function initViralFactoryUserscript() {
  'use strict';

  const CONTRACT_VERSION = '2.1.0';
  const STORAGE_KEY = 'vf_studio_gateway_bridge_v3';
  const LEGACY_STORAGE_KEYS = ['vf_studio_gateway_bridge_v2'];
  const UI_KEY = 'vf_userscript_ui_v1';
  const GATEWAY_PORT = '8787';
  const LEGACY_TOKENS = ['vf_dev_local_token'];

  const DEFAULT_CONFIG = {
    baseUrl: 'http://127.0.0.1:8787',
    studioWebUrl: 'http://localhost:3000',
    studioFallbackUrls: [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5173',
      'http://127.0.0.1:5173'
    ],
    licenseToken: 'Ant.1998',
    enabled: true
  };

  function gmGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const raw = GM_getValue(key, null);
        if (raw && typeof raw === 'object') return raw;
        if (typeof raw === 'string' && raw.trim()) return JSON.parse(raw);
      }
    } catch (_) {}
    return fallback;
  }

  function gmSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, value);
    } catch (_) {}
  }

  function isGatewayLikeUrl(raw) {
    try {
      return new URL(String(raw || '').trim()).port === GATEWAY_PORT;
    } catch (_) {
      return false;
    }
  }

  function readSafeStorage() {
    let stored = gmGet(STORAGE_KEY, null);
    if (!stored) {
      for (const k of LEGACY_STORAGE_KEYS) {
        const legacy = gmGet(k, null);
        if (legacy) { stored = legacy; break; }
      }
    }
    const merged = { ...DEFAULT_CONFIG, ...(stored || {}) };
    // Migrations: old token, old :5173 default, or a Studio URL that points at the Gateway.
    if (!merged.licenseToken || LEGACY_TOKENS.includes(String(merged.licenseToken).trim())) {
      merged.licenseToken = DEFAULT_CONFIG.licenseToken;
    }
    if (isGatewayLikeUrl(merged.studioWebUrl) || /:5173\/?$/.test(String(merged.studioWebUrl || ''))) {
      merged.studioWebUrl = DEFAULT_CONFIG.studioWebUrl;
    }
    return merged;
  }

  function writeSafeStorage(patch) {
    const next = { ...readSafeStorage(), ...(patch || {}) };
    if (isGatewayLikeUrl(next.studioWebUrl)) next.studioWebUrl = DEFAULT_CONFIG.studioWebUrl;
    gmSet(STORAGE_KEY, next);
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

    // Fallback for test/Node environments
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

    /** Descarga un MP4 del Gateway con el token (P-29): una ruta relativa o del mismo origen NO se abre con href directo. */
    async downloadOutput(outputUrl, fileName) {
      const cfg = readSafeStorage();
      const base = validateGatewayUrl(cfg.baseUrl);
      const raw = String(outputUrl || '').trim();
      if (!raw) throw new Error('El trabajo no tiene archivo de salida.');
      let target;
      if (raw.startsWith('/')) {
        if (!raw.startsWith('/v1/') || raw.includes('..')) throw new Error('Ruta de salida inválida.');
        target = base + raw;
      } else {
        const u = new URL(raw);
        if (u.origin !== new URL(base).origin) {
          // URL externa pública (CDN del proveedor): se abre tal cual, sin enviar el token
          if (typeof GM_openInTab === 'function') GM_openInTab(u.toString(), { active: true });
          else if (typeof window !== 'undefined' && window.open) window.open(u.toString(), '_blank', 'noopener');
          return { external: true, url: u.toString() };
        }
        target = u.toString();
      }
      const headers = cfg.licenseToken ? { Authorization: `Bearer ${cfg.licenseToken}` } : {};
      const blob = await new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === 'function') {
          GM_xmlhttpRequest({
            method: 'GET', url: target, headers, responseType: 'blob', timeout: 180000,
            onload(res) {
              if (res.status < 200 || res.status >= 300) return reject(new Error(`Gateway HTTP ${res.status}`));
              resolve(res.response instanceof Blob ? res.response : new Blob([res.response], { type: 'video/mp4' }));
            },
            onerror() { reject(new Error('No se pudo descargar el vídeo del Gateway.')); },
            ontimeout() { reject(new Error('Tiempo de espera agotado descargando el vídeo.')); }
          });
        } else {
          fetch(target, { headers }).then(async (r) => { if (!r.ok) throw new Error(`Gateway HTTP ${r.status}`); resolve(await r.blob()); }).catch(reject);
        }
      });
      const blobUrl = URL.createObjectURL(blob);
      if (typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = blobUrl; a.download = fileName || 'viral-factory.mp4'; a.style.display = 'none';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      }
      return { external: false, bytes: blob.size, blobUrl };
    },

    /** Guion -> vídeo por escenas con FFmpeg local ($0, sin IA de pago). Nunca se envían claves. */
    produceFromScript(payload, idempotencyKey) {
      return requestGateway('/v1/render/produce-local', {
        method: 'POST',
        body: payload,
        idempotencyKey: idempotencyKey || `us_script_${Date.now().toString(36)}`,
        timeout: 60000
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

    getAccountUsage() {
      return requestGateway('/v1/account/usage', { method: 'GET', timeout: 8000 });
    },

    getAccountLedger() {
      return requestGateway('/v1/account/ledger', { method: 'GET' });
    },

    openWebStudio(radarUrl, resolvedBase, kind) {
      const cfg = readSafeStorage();
      let base = resolvedBase || cfg.studioWebUrl;
      if (isGatewayLikeUrl(base)) base = DEFAULT_CONFIG.studioWebUrl;
      const target = new URL(validateGatewayUrl(base) + '/');
      const candidate = radarUrl || (typeof location !== 'undefined' ? location.href : '');
      if (/^https?:\/\//i.test(candidate)) {
        target.searchParams.set('radar', candidate);
        if (kind === 'channel' || kind === 'video') target.searchParams.set('kind', kind);
      }
      if (typeof GM_openInTab === 'function') {
        GM_openInTab(target.toString(), { active: true });
      } else if (typeof window !== 'undefined' && window.open) {
        window.open(target.toString(), '_blank', 'noopener');
      }
      return target.toString();
    }
  };


  // ---------------------------------------------------------------------------
  // Studio reachability probe (never treats the Gateway / JSON 404 as "Studio")
  // ---------------------------------------------------------------------------
  function probeStudio(url) {
    return new Promise((resolve) => {
      if (typeof GM_xmlhttpRequest !== 'function' || isGatewayLikeUrl(url)) return resolve(false);
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 2500,
        onload(res) {
          const headers = String(res.responseHeaders || '').toLowerCase();
          resolve(res.status >= 200 && res.status < 400 && headers.includes('text/html'));
        },
        onerror() { resolve(false); },
        ontimeout() { resolve(false); }
      });
    });
  }

  async function resolveStudioUrl() {
    const cfg = readSafeStorage();
    const list = [cfg.studioWebUrl, ...(cfg.studioFallbackUrls || []), ...DEFAULT_CONFIG.studioFallbackUrls];
    const seen = new Set();
    for (const raw of list) {
      let u;
      try { u = validateGatewayUrl(raw); } catch (_) { continue; }
      if (seen.has(u) || isGatewayLikeUrl(u)) continue;
      seen.add(u);
      if (await probeStudio(u + '/')) return u;
    }
    return '';
  }

  // ---------------------------------------------------------------------------
  // Floating draggable panel (Shadow DOM so host-page CSS cannot break it)
  // ---------------------------------------------------------------------------
  function mountPanel() {
    if (typeof document === 'undefined' || document.getElementById('vf-userscript-host')) return;

    const ui = { open: false, fab: null, rect: null, tab: 'feed', ...(gmGet(UI_KEY, {}) || {}) };
    const saveUi = () => gmSet(UI_KEY, ui);

    const host = document.createElement('div');
    host.id = 'vf-userscript-host';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483646;top:0;left:0;width:0;height:0;';
    (document.body || document.documentElement).appendChild(host);
    const root = host.attachShadow({ mode: 'open' });

    root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif; }
  .fab { position: fixed; right: 18px; bottom: 18px; display: inline-flex; align-items: center; gap: 8px;
    padding: 9px 14px; border-radius: 999px; background: #0f1320; color: #e6edf7; border: 1px solid rgba(34,211,238,.45);
    box-shadow: 0 8px 28px rgba(0,0,0,.45); cursor: grab; user-select: none; touch-action: none; font-size: 12px; font-weight: 600; }
  .fab .dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
  .fab .dot.ok { background: #22c55e; } .fab .dot.err { background: #ef4444; }
  .panel { position: fixed; display: none; flex-direction: column; width: 440px; height: 560px; min-width: 340px; min-height: 360px;
    max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); resize: both; overflow: hidden; background: #0b0d12; color: #e6edf7;
    border: 1px solid rgba(255,255,255,.12); border-radius: 12px; box-shadow: 0 20px 60px rgba(0,0,0,.6); font-size: 12px; }
  .panel.open { display: flex; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; background: #12162200;
    background: linear-gradient(180deg,#151a28,#10131d); cursor: grab; user-select: none; border-bottom: 1px solid rgba(255,255,255,.08); }
  .top.dragging { cursor: grabbing; }
  .mark { background: linear-gradient(135deg,#22d3ee,#a78bfa); color: #05070b; font-weight: 800; border-radius: 6px; padding: 2px 6px; }
  .title { font-weight: 700; font-size: 12px; }
  .pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 999px; background: rgba(255,255,255,.06); font-size: 11px; }
  .pill .dot { width: 7px; height: 7px; border-radius: 50%; background: #64748b; }
  .pill .dot.ok { background: #22c55e; } .pill .dot.err { background: #ef4444; }
  button { font: inherit; color: #e6edf7; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.12); border-radius: 7px; padding: 5px 9px; cursor: pointer; }
  button:hover { background: rgba(255,255,255,.13); }
  button.pri { background: #22d3ee; color: #05070b; border-color: #22d3ee; font-weight: 700; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .tabs { display: flex; gap: 4px; padding: 6px 8px; border-bottom: 1px solid rgba(255,255,255,.06); }
  .tabs button.active { background: rgba(34,211,238,.18); border-color: rgba(34,211,238,.5); }
  .body { flex: 1; min-height: 0; overflow: auto; padding: 10px; display: none; flex-direction: column; gap: 8px; }
  .body.active { display: flex; }
  .body.studio { padding: 0; }
  label { display: flex; flex-direction: column; gap: 4px; color: #9fb0c8; font-size: 11px; }
  input, select, textarea { font: inherit; color: #e6edf7; background: #151a28; border: 1px solid rgba(255,255,255,.12); border-radius: 7px; padding: 6px 8px; width: 100%; }
  textarea { min-height: 70px; resize: vertical; }
  .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .card { background: #12162200; background: #111522; border: 1px solid rgba(255,255,255,.08); border-radius: 8px; padding: 8px; word-break: break-word; }
  .muted { color: #8696ad; } .err { color: #fca5a5; } .ok { color: #86efac; }
  iframe { width: 100%; height: 100%; border: 0; background: #090b10; flex: 1; }
  .shield { position: absolute; inset: 0; display: none; z-index: 5; } .panel.interacting .shield { display: block; }
  .job { display: flex; flex-direction: column; gap: 2px; }
  a { color: #67e8f9; }
</style>
<button class="fab" id="fab" title="Viral Factory (arrastra para mover · clic para abrir)"><span class="dot" id="fabDot"></span>Viral Factory</button>
<section class="panel" id="panel" aria-label="Viral Factory Studio">
  <div class="shield" id="shield"></div>
  <header class="top" id="top">
    <div class="row"><span class="mark">VF</span><span class="title">Viral Factory</span>
      <span class="pill" id="pill" title="Estado del Gateway"><span class="dot" id="pillDot"></span><span id="pillTxt">:8787 …</span></span></div>
    <div class="row" data-nodrag="1">
      <button id="btnTab" title="Abrir Web Studio en una pestaña (http://localhost:3000)">Studio :3000</button>
      <button id="btnMin" title="Minimizar">—</button>
    </div>
  </header>
  <nav class="tabs" data-nodrag="1">
    <button data-tab="feed">Feed</button><button data-tab="video">Video IA</button><button data-tab="script">Guion → vídeo</button><button data-tab="studio">Studio</button><button data-tab="settings">Ajustes</button>
  </nav>

  <div class="body" data-body="feed">
    <div class="card"><div class="muted">Página / feed actual</div><div id="feedTitle">—</div><div class="muted" id="feedUrl" style="font-size:10px"></div></div>
    <div class="row"><button class="pri" id="btnSync">Sincronizar feed</button><button id="btnOpenRadar">Abrir en Studio</button></div>
    <div class="card" id="feedOut"><span class="muted">Pulsa "Sincronizar feed" para analizar el video/canal actual con el motor M1.</span></div>
  </div>

  <div class="body" data-body="video">
    <label>Motor / modelo<select id="vModel"><option value="">Cargando modelos…</option></select></label>
    <label>Prompt<textarea id="vPrompt" placeholder="Describe el clip de video…"></textarea></label>
    <label>Imagen de referencia (URL · solo modelos image-to-video)<input id="vImage" placeholder="https://…" /></label>
    <div class="row">
      <label style="flex:1">Duración (s)<input id="vDur" type="number" min="2" max="10" value="5" /></label>
      <label style="flex:1">Formato<select id="vAspect"><option value="9:16">9:16</option><option value="16:9">16:9</option><option value="1:1">1:1</option></select></label>
    </div>
    <div class="row"><button class="pri" id="btnGen">Generar clip</button><button id="btnJobs">Actualizar cola</button></div>
    <div id="vMsg" class="muted"></div>
    <div id="jobs"></div>
  </div>

  <div class="body" data-body="script">
    <div class="muted">Convierte un texto (por ejemplo, la selección de esta página) en un vídeo por escenas con tu motor local FFmpeg. Gratis, sin IA de pago. Cada escena sale como tarjeta de texto salvo que añadas imagen o stock en Web Studio.</div>
    <label>Guion (3 a 12 frases cortas)<textarea id="gScript" placeholder="Pega aquí tu guion o selecciona texto en la página y pulsa «Usar selección»…" style="min-height:110px"></textarea></label>
    <div class="row"><button id="gSel">Usar selección</button><span class="muted" id="gCount"></span></div>
    <div class="row">
      <label style="flex:1">Formato<select id="gAspect"><option value="9:16">9:16 vertical</option><option value="16:9">16:9 horizontal</option></select></label>
      <label style="flex:1">Voz<select id="gVoice"><option value="auto">Automática ($0: Edge o Windows)</option><option value="none">Sin voz</option></select></label>
    </div>
    <div class="row"><button class="pri" id="gGo">Producir vídeo</button><button id="gDl" style="display:none">Descargar MP4</button></div>
    <div id="gMsg" class="muted"></div>
  </div>

  <div class="body studio" data-body="studio">
    <div id="studioNote" class="card" style="margin:10px"></div>
    <iframe id="studioFrame" title="Viral Factory Web Studio" allow="clipboard-read; clipboard-write; autoplay" style="display:none"></iframe>
  </div>

  <div class="body" data-body="settings">
    <label>API Gateway<input id="sGw" placeholder="http://127.0.0.1:8787" /></label>
    <label>Web Studio<input id="sStudio" placeholder="http://localhost:3000" /></label>
    <label>Token de licencia<input id="sToken" type="password" placeholder="Ant.1998" /></label>
    <div class="row"><button class="pri" id="sSave">Guardar y verificar</button><button id="sDefaults">Valores por defecto</button></div>
    <div id="sMsg" class="muted"></div>
  </div>
</section>`;

    const $ = (id) => root.getElementById(id);
    const panel = $('panel');
    const fab = $('fab');

    const vp = () => ({ w: window.innerWidth, h: window.innerHeight });
    const clampRect = (r) => {
      const { w, h } = vp();
      const width = Math.min(Math.max(340, r.width || 440), w - 16);
      const height = Math.min(Math.max(360, r.height || 560), h - 16);
      return {
        width, height,
        left: Math.min(Math.max(8, r.left ?? w - width - 18), Math.max(8, w - width - 8)),
        top: Math.min(Math.max(8, r.top ?? h - height - 70), Math.max(8, h - height - 8))
      };
    };
    const applyRect = (r) => {
      const c = clampRect(r || {});
      panel.style.left = c.left + 'px'; panel.style.top = c.top + 'px';
      panel.style.width = c.width + 'px'; panel.style.height = c.height + 'px';
      return c;
    };
    const applyFab = (p) => {
      if (!p) return;
      const { w, h } = vp();
      fab.style.left = Math.min(Math.max(8, p.left), Math.max(8, w - fab.offsetWidth - 8)) + 'px';
      fab.style.top = Math.min(Math.max(8, p.top), Math.max(8, h - fab.offsetHeight - 8)) + 'px';
      fab.style.right = 'auto'; fab.style.bottom = 'auto';
    };

    function setOpen(open) {
      ui.open = !!open; saveUi();
      panel.classList.toggle('open', ui.open);
      fab.style.display = ui.open ? 'none' : 'inline-flex';
      if (ui.open) { applyRect(ui.rect); showTab(ui.tab); refreshJobs(); }
    }

    // ---- drag (panel header) ----
    const top = $('top'); let drag = null;
    top.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || ev.target.closest('[data-nodrag]')) return;
      const r = panel.getBoundingClientRect();
      drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, l: r.left, t: r.top, w: r.width, h: r.height };
      panel.classList.add('interacting'); top.classList.add('dragging');
      try { top.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
    });
    top.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      ui.rect = applyRect({ left: drag.l + ev.clientX - drag.sx, top: drag.t + ev.clientY - drag.sy, width: drag.w, height: drag.h });
    });
    const endDrag = () => { if (!drag) return; drag = null; panel.classList.remove('interacting'); top.classList.remove('dragging'); saveUi(); };
    top.addEventListener('pointerup', endDrag); top.addEventListener('pointercancel', endDrag);

    // ---- drag (FAB) ----
    let fdrag = null, fmoved = false;
    fab.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const r = fab.getBoundingClientRect();
      fdrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, l: r.left, t: r.top }; fmoved = false;
      try { fab.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    fab.addEventListener('pointermove', (ev) => {
      if (!fdrag || ev.pointerId !== fdrag.id) return;
      const dx = ev.clientX - fdrag.sx, dy = ev.clientY - fdrag.sy;
      if (!fmoved && Math.abs(dx) + Math.abs(dy) < 5) return;
      fmoved = true; applyFab({ left: fdrag.l + dx, top: fdrag.t + dy });
    });
    const endFab = () => {
      if (!fdrag) return;
      fdrag = null;
      if (fmoved) { const r = fab.getBoundingClientRect(); ui.fab = { left: Math.round(r.left), top: Math.round(r.top) }; saveUi(); }
    };
    fab.addEventListener('pointerup', endFab); fab.addEventListener('pointercancel', endFab);
    fab.addEventListener('click', () => { if (fmoved) { fmoved = false; return; } setOpen(true); });
    $('btnMin').addEventListener('click', () => setOpen(false));

    // persist size after native CSS resize
    if (typeof ResizeObserver === 'function') {
      let t = null;
      new ResizeObserver(() => {
        if (!ui.open) return;
        clearTimeout(t);
        t = setTimeout(() => { const r = panel.getBoundingClientRect(); ui.rect = clampRect({ left: r.left, top: r.top, width: r.width, height: r.height }); saveUi(); }, 250);
      }).observe(panel);
    }
    window.addEventListener('resize', () => { if (ui.open) applyRect(ui.rect); if (ui.fab) applyFab(ui.fab); });

    // ---- tabs ----
    function showTab(name) {
      ui.tab = name; saveUi();
      root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
      root.querySelectorAll('[data-body]').forEach((b) => b.classList.toggle('active', b.dataset.body === name));
      if (name === 'studio') mountStudioFrame();
      if (name === 'settings') fillSettings();
    }
    root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

    // ---- status ----
    async function refreshStatus() {
      try {
        const health = await client.health();
        let extra = '';
        try {
          const u = await client.getAccountUsage();
          const credits = u?.account?.creditsRemaining ?? u?.usage?.creditsRemaining ?? u?.creditsRemaining;
          if (typeof credits === 'number') extra = ` · ${credits} cr`;
        } catch (_) {}
        $('pillDot').className = 'dot ok'; $('fabDot').className = 'dot ok';
        $('pillTxt').textContent = ':8787 OK' + extra;
        $('pill').title = 'API Gateway conectado' + (health?.version ? ` (v${health.version})` : '');
      } catch (err) {
        $('pillDot').className = 'dot err'; $('fabDot').className = 'dot err';
        $('pillTxt').textContent = ':8787 Off';
        $('pill').title = String(err?.message || 'Gateway desconectado');
      }
    }

    // ---- feed ----
    const classifyKind = () => (/\/(@[^/]+|channel\/|c\/|user\/)/.test(location.pathname) && !/watch|shorts/.test(location.pathname) ? 'channel' : 'video');
    function refreshFeed() {
      const title = (document.title || '').replace(/\s*-\s*YouTube$/i, '').trim();
      $('feedTitle').textContent = `${location.hostname.replace(/^www\./, '')} · ${classifyKind() === 'channel' ? 'Canal' : 'Video'} — ${title.slice(0, 80)}`;
      $('feedUrl').textContent = location.href;
    }
    let lastHref = location.href;
    setInterval(() => { if (location.href !== lastHref) { lastHref = location.href; refreshFeed(); } }, 1000);

    async function syncFeed() {
      const btn = $('btnSync'); btn.disabled = true; btn.textContent = 'Analizando…';
      const out = $('feedOut');
      try {
        const kind = classifyKind();
        const res = kind === 'channel' ? await client.ingestChannel(location.href) : await client.ingestVideo(location.href);
        const d = res?.data || res?.video || res?.channel || res;
        const title = d?.title || d?.name || document.title;
        out.innerHTML = `<div class="ok">Sincronizado ✓</div><div>${esc(String(title).slice(0, 120))}</div><div class="muted">Se abrirá en el Studio con el radar ya cargado.</div>`;
        openStudioTab(location.href, kind);
      } catch (err) {
        out.innerHTML = `<span class="err">${esc(err?.message || 'No se pudo sincronizar el feed.')}</span>`;
      } finally {
        btn.disabled = false; btn.textContent = 'Sincronizar feed';
      }
    }
    $('btnSync').addEventListener('click', syncFeed);
    $('btnOpenRadar').addEventListener('click', () => openStudioTab(location.href, classifyKind()));
    $('btnTab').addEventListener('click', () => openStudioTab(location.href, classifyKind()));

    async function openStudioTab(radarUrl, kind) {
      const resolved = (await resolveStudioUrl()) || DEFAULT_CONFIG.studioWebUrl;
      client.openWebStudio(radarUrl, resolved, kind);
    }

    // ---- video IA ----
    // Metadatos por modelo (proveedor real, disponibilidad): evita enviar siempre provider 'fal' (P-28)
    let modelMeta = {};
    async function loadModels() {
      const sel = $('vModel');
      try {
        const res = await client.listVideoModels();
        const models = res?.models || res?.data?.models || [];
        modelMeta = {};
        models.forEach((m) => { const id = m.id || m.model; if (id) modelMeta[id] = m; });
        const ok = models.filter((m) => m.available !== false);
        const off = models.filter((m) => m.available === false);
        const opt = (m, disabled) => {
          const id = m.id || m.model;
          const free = m.provider === 'ffmpeg_local' ? ' · local, sin coste' : '';
          return `<option value="${escAttr(id)}"${disabled ? ' disabled' : ''}>${esc((m.label || m.name || id) + free + (disabled ? ' (sin configurar)' : ''))}</option>`;
        };
        sel.innerHTML = models.length
          ? ok.map((m) => opt(m, false)).join('') + off.map((m) => opt(m, true)).join('')
          : '<option value="">Sin modelos disponibles</option>';
      } catch (err) {
        sel.innerHTML = `<option value="">${esc(err?.message || 'Gateway sin respuesta')}</option>`;
      }
    }
    async function generate() {
      const model = $('vModel').value, prompt = $('vPrompt').value.trim();
      const msg = $('vMsg');
      if (!model || !prompt) { msg.className = 'err'; msg.textContent = 'Elige un modelo y escribe un prompt.'; return; }
      const meta = modelMeta[model] || {};
      const provider = meta.provider || String(model).split('/')[0];
      if (meta.available === false) { msg.className = 'err'; msg.textContent = 'Ese motor no está configurado en el Gateway.'; return; }
      if (meta.requiresImageUrl && !($('vImage').value || '').trim()) { msg.className = 'err'; msg.textContent = 'Ese modelo necesita una imagen de referencia (URL).'; return; }
      const btn = $('btnGen'); btn.disabled = true; msg.className = 'muted'; msg.textContent = `Enviando a ${provider}…`;
      try {
        const res = await client.generateVideoClip({
          provider, model, prompt,
          aspectRatio: $('vAspect').value,
          durationSec: Number($('vDur').value) || 5,
          ...(($('vImage').value || '').trim() ? { imageUrl: $('vImage').value.trim() } : {})
        });
        const job = res?.job || res;
        msg.className = 'ok'; msg.textContent = `Clip en cola (${job?.id || 'job'}).`;
        refreshJobs();
      } catch (err) {
        msg.className = 'err'; msg.textContent = err?.message || 'No se pudo iniciar Video IA.';
      } finally { btn.disabled = false; }
    }
    async function refreshJobs() {
      if (!ui.open) return;
      try {
        const res = await client.listJobs(8);
        const jobs = res?.jobs || res?.data?.jobs || [];
        $('jobs').innerHTML = jobs.length ? jobs.map((j) => `
          <div class="card job"><div><b>${esc(j.model || j.kind || 'job')}</b> · ${esc(j.status)} ${typeof j.progress === 'number' ? Math.round(j.progress) + '%' : ''}</div>
          ${j.outputUrl ? `<div><button data-dl="${escAttr(j.id)}" data-url="${escAttr(j.outputUrl)}">Descargar MP4</button></div>` : ''}
          ${j.error ? `<div class="err">${esc(j.error)}</div>` : ''}</div>`).join('') : '<div class="muted">Sin trabajos recientes.</div>';
      } catch (_) {}
    }
    $('jobs').addEventListener('click', async (ev) => {
      const b = ev.target.closest && ev.target.closest('[data-dl]'); if (!b) return;
      const msg = $('vMsg'); b.disabled = true;
      try {
        const r = await client.downloadOutput(b.dataset.url, `viral-factory-${b.dataset.dl}.mp4`);
        msg.className = 'ok'; msg.textContent = r.external ? 'Abierto en una pestaña nueva.' : `Vídeo descargado (${Math.round((r.bytes || 0) / 1024)} KB).`;
      } catch (err) { msg.className = 'err'; msg.textContent = err?.message || 'No se pudo descargar.'; }
      finally { b.disabled = false; }
    });
    // ---- Guion -> vídeo (producción local por escenas) ----
    const scriptState = { jobId: '', outputUrl: '', timer: null };
    function getSelectionText() {
      try { return String(window.getSelection ? window.getSelection().toString() : '').trim(); } catch (_) { return ''; }
    }
    function updateScriptCount() {
      const t = $('gScript').value.trim();
      const n = t ? t.split(/(?<=[.!?¡¿])\s+|\n+/).filter((x) => x.trim().length > 1).length : 0;
      $('gCount').textContent = t ? `${t.length} caracteres · ~${n} frases` : '';
    }
    async function pollScriptJob() {
      const msg = $('gMsg');
      try {
        const res = await client.getJob(scriptState.jobId);
        const j = res?.job || res;
        const st = String(j?.status || '');
        if (st === 'completed' && j.outputUrl) {
          scriptState.outputUrl = j.outputUrl;
          msg.className = 'ok'; msg.textContent = 'Vídeo listo. Pulsa «Descargar MP4».';
          $('gDl').style.display = ''; $('gGo').disabled = false; return;
        }
        if (st === 'failed' || st === 'cancelled') {
          msg.className = 'err'; msg.textContent = j?.error || `El trabajo terminó como «${st}».`;
          $('gGo').disabled = false; return;
        }
        msg.className = 'muted';
        msg.textContent = `Produciendo… ${typeof j?.progress === 'number' ? Math.round(j.progress) + '%' : ''} ${j?.progressNote || ''}`.trim();
      } catch (err) {
        msg.className = 'err'; msg.textContent = err?.message || 'No se pudo consultar el trabajo.';
        $('gGo').disabled = false; return;
      }
      scriptState.timer = setTimeout(pollScriptJob, 2500);
    }
    async function produceScript() {
      const msg = $('gMsg'); const script = $('gScript').value.trim();
      if (!script) { msg.className = 'err'; msg.textContent = 'Escribe o selecciona un guion primero.'; return; }
      clearTimeout(scriptState.timer); $('gDl').style.display = 'none'; scriptState.outputUrl = '';
      $('gGo').disabled = true; msg.className = 'muted'; msg.textContent = 'Enviando al Gateway…';
      try {
        const voice = $('gVoice').value;
        const res = await client.produceFromScript({
          script, aspectRatio: $('gAspect').value, voiceProvider: voice,
          title: (document.title || 'Vídeo').slice(0, 80)
        });
        const job = res?.job || res; scriptState.jobId = job?.id;
        if (!scriptState.jobId) throw new Error('El Gateway no devolvió un id de trabajo.');
        pollScriptJob();
      } catch (err) {
        msg.className = 'err'; msg.textContent = err?.message || 'No se pudo iniciar la producción.'; $('gGo').disabled = false;
      }
    }
    $('gSel').addEventListener('click', () => {
      const t = getSelectionText(); const msg = $('gMsg');
      if (!t) { msg.className = 'err'; msg.textContent = 'No hay texto seleccionado en la página. Selecciónalo y vuelve a pulsar.'; return; }
      $('gScript').value = t; updateScriptCount(); msg.className = 'muted'; msg.textContent = 'Selección copiada al guion.';
    });
    $('gScript').addEventListener('input', updateScriptCount);
    $('gGo').addEventListener('click', produceScript);
    $('gDl').addEventListener('click', async () => {
      const msg = $('gMsg'); $('gDl').disabled = true;
      try {
        const r = await client.downloadOutput(scriptState.outputUrl, `viral-factory-${scriptState.jobId}.mp4`);
        msg.className = 'ok'; msg.textContent = `Vídeo descargado (${Math.round((r.bytes || 0) / 1024)} KB).`;
      } catch (err) { msg.className = 'err'; msg.textContent = err?.message || 'No se pudo descargar.'; }
      finally { $('gDl').disabled = false; }
    });
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Viral Factory: Convertir selección en vídeo', () => {
        const t = getSelectionText(); if (t) { $('gScript').value = t; updateScriptCount(); }
        setOpen(true); showTab('script');
      });
    }

    $('btnGen').addEventListener('click', generate);
    $('btnJobs').addEventListener('click', refreshJobs);

    // ---- studio iframe (never the gateway) ----
    let frameUrl = '';
    async function mountStudioFrame(force) {
      const note = $('studioNote'), frame = $('studioFrame');
      note.innerHTML = '<span class="muted">Buscando Web Studio local…</span>'; frame.style.display = 'none';
      const base = await resolveStudioUrl();
      if (!base) {
        note.innerHTML = `<div class="err">Web Studio local no detectado.</div>
          <div class="muted" style="margin:6px 0">Inicia "Encender Viral Factory.bat" y conecta.</div>
          <div class="row"><button class="pri" id="btnConnect3000">Conectar a http://localhost:3000</button><button id="btnRetry">Reintentar</button></div>`;
        note.querySelector('#btnConnect3000').addEventListener('click', () => { writeSafeStorage({ studioWebUrl: 'http://localhost:3000' }); mountStudioFrame(true); });
        note.querySelector('#btnRetry').addEventListener('click', () => mountStudioFrame(true));
        return;
      }
      const cfg = readSafeStorage();
      const u = new URL(base + '/');
      u.searchParams.set('embedded', '1'); u.searchParams.set('surface', 'drawer');
      u.searchParams.set('gateway', validateGatewayUrl(cfg.baseUrl));
      if (/^https?:\/\//i.test(location.href)) { u.searchParams.set('radar', location.href); u.searchParams.set('kind', classifyKind()); }
      note.innerHTML = `<span class="muted">Studio conectado en ${esc(base)}. Si la página bloquea el marco (CSP), usa </span><button id="btnTab2">Abrir en pestaña</button>`;
      note.querySelector('#btnTab2').addEventListener('click', () => openStudioTab(location.href, classifyKind()));
      if (force || frameUrl !== u.toString()) { frameUrl = u.toString(); frame.src = frameUrl; }
      frame.style.display = 'block';
    }

    // ---- settings ----
    function fillSettings() {
      const c = readSafeStorage();
      $('sGw').value = c.baseUrl; $('sStudio').value = c.studioWebUrl; $('sToken').value = '';
      $('sToken').placeholder = c.licenseToken ? 'Token guardado (' + c.licenseToken.slice(0, 3) + '••••)' : 'Ant.1998';
    }
    $('sSave').addEventListener('click', async () => {
      const msg = $('sMsg');
      try {
        const patch = { baseUrl: validateGatewayUrl($('sGw').value), studioWebUrl: validateGatewayUrl($('sStudio').value) };
        if (isGatewayLikeUrl(patch.studioWebUrl)) throw new Error('Esa URL es la del Gateway (:8787). El Web Studio es http://localhost:3000.');
        const tok = $('sToken').value.trim(); if (tok) patch.licenseToken = tok;
        writeSafeStorage(patch);
        msg.className = 'muted'; msg.textContent = 'Verificando…';
        await refreshStatus(); await loadModels();
        msg.className = 'ok'; msg.textContent = 'Ajustes guardados.';
      } catch (err) { msg.className = 'err'; msg.textContent = err?.message || 'Ajustes inválidos.'; }
    });
    $('sDefaults').addEventListener('click', () => {
      writeSafeStorage({ baseUrl: DEFAULT_CONFIG.baseUrl, studioWebUrl: DEFAULT_CONFIG.studioWebUrl, licenseToken: DEFAULT_CONFIG.licenseToken });
      fillSettings(); refreshStatus(); loadModels();
      $('sMsg').className = 'ok'; $('sMsg').textContent = 'Valores por defecto restaurados (:8787 · :3000 · Ant.1998).';
    });

    // ---- helpers ----
    function esc(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
    function escAttr(v) { return esc(v); }

    // ---- boot ----
    if (ui.fab) setTimeout(() => applyFab(ui.fab), 0);
    refreshFeed(); refreshStatus(); loadModels();
    setInterval(refreshStatus, 15000);
    setInterval(refreshJobs, 5000);
    setOpen(ui.open);

    window.__VF_PANEL__ = { open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!ui.open) };
  }

  // ---------------------------------------------------------------------------
  // Remount guard for SPA hosts that wipe <body> children
  // ---------------------------------------------------------------------------
  function startRemountGuard() {
    if (typeof MutationObserver !== 'function' || !document.documentElement) return;
    let pending = false;
    new MutationObserver(() => {
      if (pending || document.getElementById('vf-userscript-host')) return;
      pending = true;
      setTimeout(() => { pending = false; mountPanel(); }, 150);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  if (typeof window !== 'undefined') {
    window.__VF_GATEWAY_CLIENT__ = client;
  }

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Viral Factory: Mostrar / ocultar panel', () => window.__VF_PANEL__?.toggle());
    GM_registerMenuCommand('Viral Factory: Abrir página actual en Studio Web', () => {
      resolveStudioUrl().then((u) => client.openWebStudio(location.href, u || DEFAULT_CONFIG.studioWebUrl));
    });
  }

  if (typeof document !== 'undefined') {
    mountPanel();
    startRemountGuard();
    document.addEventListener('keydown', (ev) => {
      if (ev.altKey && !ev.shiftKey && (ev.key === 'r' || ev.key === 'R')) { ev.preventDefault(); window.__VF_PANEL__?.toggle(); }
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = client;
  }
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
