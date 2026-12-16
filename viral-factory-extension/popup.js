'use strict';

// =============================================================================
// Viral Factory Studio MV3 — Unified Embedded Web Studio Host (popup.js)
// Runs identically inside BOTH:
//   1) Chrome Action Popup (800x600 with compact feed-sync header + full Web Studio iframe)
//   2) In-Page Floating Drawer (popup.html?mode=drawer, full-bleed inside #vr-panel)
// Connects in real time to Web Studio (:3000 / fallback :5173) & Gateway (:8787)
// with strict :8787 iframe protection and a direct Gateway (:8787) AI fallback.
// =============================================================================

(function initUnifiedStudioPopup() {
  const $ = (id) => document.getElementById(id);
  const pageParams = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const isDrawerMode = pageParams.get('mode') === 'drawer';

  const DEFAULT_STUDIO_URL = 'http://localhost:3000';
  const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:8787';
  const DEFAULT_LOCAL_TOKEN = '';

  if (isDrawerMode && document.body) {
    document.body.classList.add('drawer-mode');
  }

  let currentConfig = {
    enabled: true,
    baseUrl: DEFAULT_GATEWAY_URL,
    studioWebUrl: DEFAULT_STUDIO_URL,
    studioFallbackUrls: [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5173',
      'http://127.0.0.1:5173'
    ],
    hasLicenseToken: true,
    tokenHint: 'Ant.••••98',
    autoSyncFeed: false
  };

  let currentStatus = null;
  let currentSyncState = {
    activeFeed: null,
    activeRadarUrl: '',
    activeRadarKind: 'video',
    resolvedStudioUrl: sanitizeStudioCandidate(pageParams.get('studioUrl'), DEFAULT_GATEWAY_URL) || DEFAULT_STUDIO_URL,
    studioReachable: false,
    studioUsedFallback: false,
    syncNonce: 0
  };
  let currentActiveTab = null;
  let lastLoadedFrameUrl = '';
  let lastAppliedSyncNonce = 0;
  let toastTimer = null;
  let directVideoPollTimer = null;

  function hasChromeRuntime() {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.sendMessage);
  }

  function isGatewayPortUrl(rawUrl, gatewayBaseUrl = currentConfig.baseUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const target = new URL(rawUrl.trim());
      if (target.port === '8787') return true;
      const gw = new URL(String(gatewayBaseUrl || DEFAULT_GATEWAY_URL).trim());
      return target.origin === gw.origin;
    } catch (_) {
      return false;
    }
  }

  function sanitizeStudioCandidate(rawUrl, gatewayBaseUrl = currentConfig.baseUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
      const u = new URL(rawUrl.trim().replace(/\/+$/, ''));
      if (isGatewayPortUrl(u.toString(), gatewayBaseUrl)) return '';
      return u.origin + u.pathname.replace(/\/+$/, '');
    } catch (_) {
      return '';
    }
  }

  function send(msg) {
    return new Promise((resolve) => {
      if (!hasChromeRuntime()) {
        resolve({ ok: false, error: 'Runtime de extensión no disponible.' });
        return;
      }
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: 'Sin respuesta del service worker.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'Error enviando mensaje al service worker.' });
      }
    });
  }

  function setStatus(text, tone = 'muted') {
    const el = $('vf-status-msg');
    if (!el) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const clean = String(text || '').trim();
    if (!clean) {
      el.classList.remove('visible');
      el.textContent = '';
      return;
    }
    const colors = { ok: 'var(--vf-ok)', warn: 'var(--vf-warn)', err: 'var(--vf-danger)', muted: 'var(--vf-subtle)' };
    el.style.color = colors[tone] || colors.muted;
    el.textContent = clean;
    el.classList.add('visible');
    toastTimer = setTimeout(() => {
      el.classList.remove('visible');
    }, 3600);
  }

  function detectActiveTabSummary(url) {
    try {
      const u = new URL(url);
      const h = u.hostname.toLowerCase();
      const p = u.pathname;
      if (h.includes('youtube.com') || h === 'youtu.be' || h.includes('youtubekids.com')) {
        const isVideo = Boolean(u.searchParams.get('v')) || /^\/(shorts|live)\//.test(p) || h === 'youtu.be';
        const isChan = /^\/(@|channel\/|c\/|user\/)/.test(p);
        return { supported: true, platform: 'YouTube', kind: isVideo ? 'video' : isChan ? 'channel' : 'feed', label: isVideo ? 'Video' : isChan ? 'Canal' : 'Feed' };
      }
      if (h.includes('tiktok.com')) {
        const isVideo = /\/video\/\d+/.test(p);
        const isChan = /^\/@[^/]+\/?$/.test(p);
        return { supported: true, platform: 'TikTok', kind: isVideo ? 'video' : isChan ? 'channel' : 'feed', label: isVideo ? 'Video' : isChan ? 'Canal' : 'Feed' };
      }
      if (h.includes('instagram.com')) {
        const isVideo = /^\/(reel|reels|p)\//.test(p);
        return { supported: true, platform: 'Instagram', kind: isVideo ? 'video' : 'channel', label: isVideo ? 'Reel' : 'Perfil' };
      }
      if (h.includes('facebook.com') || h === 'fb.watch') {
        return { supported: true, platform: 'Facebook', kind: 'video', label: 'Video' };
      }
      if (h.includes('vimeo.com') || h === 'x.com' || h.includes('reddit.com')) {
        return { supported: true, platform: h.replace(/^www\./, ''), kind: 'video', label: 'Video' };
      }
      return { supported: false, platform: h.replace(/^www\./, ''), kind: 'video', label: 'Web' };
    } catch (_) {
      return { supported: false, platform: 'Navegador', kind: 'video', label: 'Inactivo' };
    }
  }

  function buildEmbedUrl(baseUrl, { radarUrl, radarKind, gatewayUrl, syncNonce } = {}) {
    const safeBase = sanitizeStudioCandidate(baseUrl, gatewayUrl) || DEFAULT_STUDIO_URL;
    const target = new URL(safeBase + '/');
    target.searchParams.set('embedded', '1');
    target.searchParams.set('surface', isDrawerMode ? 'drawer' : 'popup');
    if (gatewayUrl) {
      target.searchParams.set('gateway', String(gatewayUrl).trim().replace(/\/+$/, ''));
    }
    if (radarUrl && /^https?:\/\//i.test(String(radarUrl).trim())) {
      target.searchParams.set('radar', String(radarUrl).trim());
      if (radarKind === 'channel' || radarKind === 'video') {
        target.searchParams.set('kind', radarKind);
      }
    }
    if (syncNonce) {
      target.searchParams.set('sync', String(syncNonce));
    }
    return target.toString();
  }

  // El iframe solo puede recibir mensajes cuando YA terminó de cargar el Studio. Si se envía mientras navega, su ventana
  // todavía es la de la extensión (chrome-extension://…) y Chrome registra «target origin does not match». Por eso los
  // mensajes se guardan hasta el evento `load` del iframe y entonces se entregan (el último gana).
  let frameReady = false;
  let pendingFrameMessage = null;
  function markFrameNavigating() {
    frameReady = false;
  }
  (function bindFrameLoad() {
    const frame = $('vf-studio-iframe');
    if (!frame) return;
    frame.addEventListener('load', () => {
      frameReady = Boolean(lastLoadedFrameUrl);
      if (frameReady) void syncTokenToEmbeddedStudio();
      if (frameReady && pendingFrameMessage) {
        const msg = pendingFrameMessage;
        pendingFrameMessage = null;
        postMessageToEmbeddedStudio(msg);
      }
    });
  })();

  // El Studio de dentro de la extensión tiene su propio almacenamiento (Chrome lo separa de la pestaña :3000): se le pasa
  // el token de Ajustes al cargar, solo al origen exacto del Studio cargado. Así basta con configurarlo una vez aquí.
  async function syncTokenToEmbeddedStudio() {
    if (!hasChromeRuntime() || !frameReady) return;
    const res = await send({ type: 'VF_STUDIO_FRAME_TOKEN' });
    if (!res?.ok || !res.token) return;
    postMessageToEmbeddedStudio({ type: 'VF_STUDIO_SYNC_CONFIG', payload: { gatewayUrl: res.gatewayUrl, token: res.token } });
  }

  function postMessageToEmbeddedStudio(payload) {
    const frame = $('vf-studio-iframe');
    if (!frame?.contentWindow || !lastLoadedFrameUrl) return;
    if (!frameReady) {
      pendingFrameMessage = payload;
      return;
    }
    try {
      const targetOrigin = new URL(lastLoadedFrameUrl).origin;
      frame.contentWindow.postMessage(
        {
          source: 'viral-factory-extension',
          contractVersion: '2.1.0',
          ...payload
        },
        targetOrigin
      );
    } catch (_) {}
  }

  function notifyParentDrawer(type, detail = {}) {
    if (!isDrawerMode || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage({ source: 'VF_DRAWER_HOST', type, ...detail }, '*');
    } catch (_) {}
  }

  function renderEngineStatus(status) {
    currentStatus = status || null;
    const connected = Boolean(status?.connected);
    const dot = $('vf-gw-dot');
    const conn = $('vf-conn-label');

    if (dot) {
      dot.className = `dot ${connected && !status?.lastError ? 'ok' : connected ? 'warn' : 'err'}`;
    }
    if (conn) {
      if (connected && !status?.lastError) {
        conn.textContent = ':8787 OK';
        conn.style.color = 'var(--vf-ok)';
      } else if (connected && status?.lastError) {
        conn.textContent = 'Token';
        conn.style.color = 'var(--vf-warn)';
      } else {
        conn.textContent = ':8787 Off';
        conn.style.color = 'var(--vf-danger)';
      }
    }

    const engines = status?.engines || {};
    const labels = {
      online: 'En línea',
      degraded: 'Parcial',
      disabled: 'Desactivado',
      offline: 'Sin conexión'
    };

    document.querySelectorAll('[data-eng]').forEach((cell) => {
      const key = cell.getAttribute('data-eng');
      const info = engines[key];
      let state = 'offline';
      if (connected) {
        if (!info || info.enabled === false || info.status === 'disabled') state = 'disabled';
        else if (info.status === 'degraded') state = 'degraded';
        else if (info.status === 'online') state = 'online';
      }
      cell.className = `engine-status ${state}`;
      cell.textContent = labels[state] || 'Sin conexión';
    });

    const diagEl = $('vf-gw-diag');
    if (diagEl) {
      if (connected && !status?.lastError) {
        const plan = status?.account?.plan ? `Plan ${String(status.account.plan).toUpperCase()}` : 'Auth OK';
        const credits = typeof status?.account?.creditsRemaining === 'number' ? ` · ${status.account.creditsRemaining} cr` : '';
        diagEl.style.display = 'block';
        diagEl.style.color = 'var(--vf-ok)';
        diagEl.textContent = `Gateway :8787 conectado (${plan}${credits}).`;
      } else if (status?.lastError) {
        diagEl.style.display = 'block';
        diagEl.style.color = connected ? 'var(--vf-warn)' : 'var(--vf-danger)';
        diagEl.textContent = String(status.lastError);
      } else {
        diagEl.style.display = 'none';
      }
    }
  }

  function renderConfig(cfg) {
    if (!cfg) return;
    const sanitizedStudio = sanitizeStudioCandidate(cfg.studioWebUrl, cfg.baseUrl) || DEFAULT_STUDIO_URL;
    currentConfig = { ...currentConfig, ...cfg, studioWebUrl: sanitizedStudio };
    const urlEl = $('vf-gw-url');
    const studioEl = $('vf-studio-url');
    const offlineUrlEl = $('vf-offline-url');
    const hintEl = $('vf-token-hint');
    const autoSyncEl = $('vf-auto-sync');
    if (urlEl) urlEl.value = currentConfig.baseUrl || DEFAULT_GATEWAY_URL;
    if (studioEl) studioEl.value = currentConfig.studioWebUrl || DEFAULT_STUDIO_URL;
    if (offlineUrlEl && !offlineUrlEl.value) offlineUrlEl.value = currentConfig.studioWebUrl || DEFAULT_STUDIO_URL;
    if (hintEl) {
      hintEl.textContent = currentConfig.hasLicenseToken ? `Token ${currentConfig.tokenHint || '••••'}` : 'Sin token: pega el de LICENSE_TOKENS';
    }
    if (autoSyncEl) {
      autoSyncEl.checked = Boolean(currentConfig.autoSyncFeed);
    }
  }

  function renderActiveFeedBar(feed) {
    const titleEl = $('vf-tab-title');
    const kindEl = $('vf-tab-kind');
    const capBtn = $('vf-capture-tab');
    const directRadarInput = $('vf-direct-radar-url');

    if (!feed?.url || !/^https?:\/\//i.test(feed.url)) {
      if (kindEl) kindEl.textContent = 'Feed';
      if (titleEl) titleEl.textContent = 'Abre YouTube, TikTok o IG';
      if (capBtn) capBtn.disabled = true;
      return;
    }

    const summary = detectActiveTabSummary(feed.url);
    if (kindEl) kindEl.textContent = `${summary.platform} · ${summary.label}`;
    if (titleEl) titleEl.textContent = (feed.title || summary.platform).replace(/\s*-\s*YouTube$/i, '');
    if (capBtn) capBtn.disabled = !summary.supported;
    if (directRadarInput && !directRadarInput.value) {
      directRadarInput.value = feed.url;
    }
  }

  function showOfflineOverlay(visible, message) {
    const overlay = $('vf-offline-state');
    const titleEl = $('vf-offline-title');
    const descEl = $('vf-offline-desc');
    const offlineUrlEl = $('vf-offline-url');
    if (offlineUrlEl) {
      offlineUrlEl.value = sanitizeStudioCandidate(currentConfig.studioWebUrl) || DEFAULT_STUDIO_URL;
    }
    if (titleEl) {
      titleEl.textContent = 'Web Studio local (:3000) no detectado';
    }
    if (descEl && message) {
      descEl.textContent = message;
    }
    if (overlay) {
      overlay.classList.toggle('visible', Boolean(visible));
    }
  }

  function updateStudioFrame({ studioBaseUrl, radarUrl, radarKind, syncNonce, forceReload = false }) {
    const frame = $('vf-studio-iframe');
    if (!frame) return;

    const candidateBase = studioBaseUrl || currentSyncState.resolvedStudioUrl || currentConfig.studioWebUrl || DEFAULT_STUDIO_URL;
    if (isGatewayPortUrl(candidateBase, currentConfig.baseUrl)) {
      showOfflineOverlay(
        true,
        'El puerto :8787 corresponde al API Gateway y no debe abrirse dentro del iframe. Usa http://localhost:3000.'
      );
      return;
    }

    const resolvedBase = sanitizeStudioCandidate(candidateBase, currentConfig.baseUrl) || DEFAULT_STUDIO_URL;
    const nextUrl = buildEmbedUrl(resolvedBase, {
      radarUrl: radarUrl || '',
      radarKind: radarKind || 'video',
      gatewayUrl: currentConfig.baseUrl || DEFAULT_GATEWAY_URL,
      syncNonce: syncNonce || 0
    });

    const activeBadge = $('vf-active-studio-badge');
    if (activeBadge) {
      try {
        const u = new URL(resolvedBase);
        activeBadge.textContent = `${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
      } catch (_) {
        activeBadge.textContent = resolvedBase;
      }
    }

    showOfflineOverlay(false);

    let navigated = false;
    if (forceReload || nextUrl !== lastLoadedFrameUrl) {
      lastLoadedFrameUrl = nextUrl;
      markFrameNavigating();
      frame.src = nextUrl;
      navigated = true;
    }

    // Si el iframe acaba de navegar, la URL ya lleva ?radar=…: no se repite por mensaje (evita analizar dos veces).
    if (radarUrl && !navigated) {
      postMessageToEmbeddedStudio({
        type: 'VF_STUDIO_SYNC_RADAR',
        payload: {
          url: radarUrl,
          kind: radarKind || 'video',
          gatewayUrl: currentConfig.baseUrl || DEFAULT_GATEWAY_URL,
          syncNonce: syncNonce || Date.now()
        }
      });
    }

    notifyParentDrawer('STUDIO_LOADED', {
      resolvedUrl: resolvedBase,
      reachable: true,
      radarUrl: radarUrl || ''
    });
  }

  async function resolveAndMountStudio({ forceProbe = true, radarUrl, radarKind, syncNonce } = {}) {
    const explicitStudioUrl = sanitizeStudioCandidate(pageParams.get('studioUrl'), currentConfig.baseUrl);
    if (!hasChromeRuntime()) {
      const base = explicitStudioUrl || sanitizeStudioCandidate(currentConfig.studioWebUrl) || DEFAULT_STUDIO_URL;
      currentSyncState.resolvedStudioUrl = base;
      currentSyncState.studioReachable = true;
      updateStudioFrame({
        studioBaseUrl: base,
        radarUrl: radarUrl || pageParams.get('radar') || '',
        radarKind: radarKind || pageParams.get('kind') || 'video',
        syncNonce: syncNonce || Number(pageParams.get('sync')) || 0,
        forceReload: true
      });
      return;
    }

    const probe = await send({ type: 'VF_RESOLVE_STUDIO_URL', force: forceProbe });
    if (probe?.ok && probe.reachable && probe.resolvedUrl && !isGatewayPortUrl(probe.resolvedUrl, currentConfig.baseUrl)) {
      currentSyncState.resolvedStudioUrl = probe.resolvedUrl;
      currentSyncState.studioReachable = true;
      currentSyncState.studioUsedFallback = Boolean(probe.usedFallback);
      updateStudioFrame({
        studioBaseUrl: probe.resolvedUrl,
        radarUrl: radarUrl !== undefined ? radarUrl : currentSyncState.activeRadarUrl,
        radarKind: radarKind || currentSyncState.activeRadarKind,
        syncNonce: syncNonce || currentSyncState.syncNonce
      });
      if (probe.usedFallback) {
        setStatus(`Web Studio conectado en fallback ${probe.resolvedUrl}`, 'ok');
      }
      return;
    }

    currentSyncState.studioReachable = false;
    const msg =
      probe?.error ||
      `No se encontró Web Studio en ${DEFAULT_STUDIO_URL} ni en 127.0.0.1:3000 (:5173 respaldo).`;
    showOfflineOverlay(true, msg);
    notifyParentDrawer('STUDIO_OFFLINE', { error: msg });
  }

  async function inspectActiveTab() {
    if (isDrawerMode) {
      const tabUrl = pageParams.get('tabUrl') || '';
      const tabTitle = pageParams.get('tabTitle') || '';
      if (tabUrl) {
        currentActiveTab = { url: tabUrl, title: tabTitle };
        renderActiveFeedBar(currentActiveTab);
      }
      return;
    }

    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      currentActiveTab = tab || null;
      if (tab?.url) {
        renderActiveFeedBar({ url: tab.url, title: tab.title });
      } else if (currentSyncState.activeFeed) {
        renderActiveFeedBar(currentSyncState.activeFeed);
      }
    } catch (_) {}
  }

  function applyIncomingSyncState(nextSync) {
    if (!nextSync || typeof nextSync !== 'object') return;
    currentSyncState = { ...currentSyncState, ...nextSync };

    if (nextSync.activeFeed && !isDrawerMode) {
      currentActiveTab = nextSync.activeFeed;
      renderActiveFeedBar(nextSync.activeFeed);
    }

    const incomingNonce = Number(nextSync.syncNonce) || 0;
    if (incomingNonce > lastAppliedSyncNonce && nextSync.activeRadarUrl) {
      lastAppliedSyncNonce = incomingNonce;
      const directRadarInput = $('vf-direct-radar-url');
      if (directRadarInput) directRadarInput.value = nextSync.activeRadarUrl;

      if (currentSyncState.studioReachable) {
        updateStudioFrame({
          studioBaseUrl: nextSync.resolvedStudioUrl || currentSyncState.resolvedStudioUrl,
          radarUrl: nextSync.activeRadarUrl,
          radarKind: nextSync.activeRadarKind || 'video',
          syncNonce: incomingNonce
        });
        setStatus(`Sincronizado en Studio: ${nextSync.activeRadarTitle || nextSync.activeRadarUrl}`, 'ok');
      }
    }
  }

  async function syncCurrentFeedToStudio() {
    const sourceTab = currentActiveTab || currentSyncState.activeFeed;
    if (!sourceTab?.url || !/^https?:\/\//i.test(sourceTab.url)) {
      setStatus('Abre un video o canal de YouTube, TikTok, Instagram o Facebook.', 'warn');
      return;
    }
    const summary = detectActiveTabSummary(sourceTab.url);
    const kind = summary.kind === 'channel' ? 'channel' : 'video';
    setStatus(`Sincronizando ${summary.platform} (${summary.label}) en Studio...`, 'muted');

    const directRadarInput = $('vf-direct-radar-url');
    if (directRadarInput) directRadarInput.value = sourceTab.url;

    if (!hasChromeRuntime()) {
      updateStudioFrame({
        studioBaseUrl: currentSyncState.resolvedStudioUrl,
        radarUrl: sourceTab.url,
        radarKind: kind,
        syncNonce: Date.now()
      });
      setStatus('Enlace sincronizado en Web Studio.', 'ok');
      return;
    }

    const res = await send({
      type: 'VF_SYNC_RADAR_TO_STUDIO',
      url: sourceTab.url,
      kind,
      platform: summary.platform.toLowerCase(),
      title: sourceTab.title || '',
      openDrawer: false,
      source: isDrawerMode ? 'drawer' : 'popup'
    });
    if (!res?.ok) {
      setStatus(res?.error || 'No se pudo sincronizar el enlace.', 'err');
      return;
    }
    if (res.syncState) {
      applyIncomingSyncState(res.syncState);
    }
  }

  function toggleSettings(forceOpen) {
    const pop = $('vf-settings-popover');
    if (!pop) return;
    const next = typeof forceOpen === 'boolean' ? forceOpen : !pop.classList.contains('open');
    pop.classList.toggle('open', next);
    if (next) void loadInventory();
  }

  // Inventario único (/v1/inventory): los mismos grupos, nombres y estados que muestra el Web Studio.
  // Se pinta con textContent (nunca HTML del servidor). No consulta a ningún proveedor externo.
  const INV_READY = ['activo', 'disponible', 'configurado'];
  const INV_CLASS = { activo: 'st-ok', disponible: 'st-ok', configurado: 'st-acc', bloqueado_gasto: 'st-warn', sin_adaptador: 'st-warn', falta_configurar: 'st-off', apagado: 'st-off', no_instalado: 'st-err' };
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  async function loadInventory() {
    const box = $('vf-inventory');
    if (!box || !hasChromeRuntime()) return;
    box.replaceChildren(el('div', 'inv-meta', 'Leyendo todo lo conectado…'));
    const res = await send({ type: 'VF_GATEWAY_CALL', method: 'GET', path: '/v1/inventory' });
    const inv = res?.ok ? res.data : null;
    if (!inv || !Array.isArray(inv.groups)) {
      box.replaceChildren(el('div', 'inv-meta', res?.error || 'No se pudo leer el inventario (revisa el token).'));
      return;
    }
    const all = inv.groups.flatMap((g) => g.items || []);
    const ready = all.filter((i) => INV_READY.includes(i.state)).length;
    const head = el('div', 'inv-head');
    head.append(el('span', '', 'Todo lo conectado'), el('span', 'inv-meta', `${ready}/${all.length} listos`));
    const nodes = [head];
    for (const g of inv.groups) {
      const det = el('details');
      const sum = el('summary');
      sum.append(el('span', '', g.title), el('span', 'inv-meta', `${g.items.filter((i) => INV_READY.includes(i.state)).length}/${g.items.length}`));
      det.append(sum);
      for (const it of g.items) {
        const row = el('div', 'inv-item');
        row.title = it.detail || '';
        const top = el('div', 'inv-row');
        const keys = typeof it.keys === 'number' && it.keys > 0 ? ` · ${it.keys} clave${it.keys > 1 ? 's' : ''}` : '';
        top.append(el('span', '', it.name + keys), el('span', `inv-state ${INV_CLASS[it.state] || ''}`, inv.labels?.state?.[it.state] || it.state));
        const meta = el('div', 'inv-meta', `${inv.labels?.where?.[it.where] || it.where} · ${inv.labels?.spend?.[it.spend] || it.spend} · ${(it.modules || []).join(', ')}${it.unguardedSpend ? ' · sin control de gasto' : ''}`);
        row.append(top, meta);
        if (!INV_READY.includes(it.state) && it.detail) row.append(el('div', 'inv-meta', it.detail));
        det.append(row);
      }
      nodes.push(det);
    }
    nodes.push(el('div', 'inv-meta', `${inv.labels?.note || ''} Gasto: ${inv.budget?.allowPaid ? 'motores de pago permitidos con aprobación' : 'motores de pago bloqueados (0 USD)'}.`));
    box.replaceChildren(...nodes);
  }

  function toggleDirectPanel(forceOpen) {
    const panel = $('vf-direct-panel');
    const btn = $('vf-toggle-direct');
    if (!panel) return;
    const next = typeof forceOpen === 'boolean' ? forceOpen : !panel.classList.contains('open');
    panel.classList.toggle('open', next);
    if (btn) btn.classList.toggle('active-tab', next);
    if (next) {
      toggleSettings(false);
      loadDirectVideoModels();
    }
  }

  async function saveSettings(overrideStudioUrl) {
    const btn = $('vf-save-btn');
    const studioVal = String(overrideStudioUrl || $('vf-studio-url')?.value || $('vf-offline-url')?.value || '').trim();
    const gwVal = String($('vf-gw-url')?.value || currentConfig.baseUrl || DEFAULT_GATEWAY_URL).trim();
    const tokenInput = $('vf-gw-token');
    const rawToken = String(tokenInput?.value || '').trim();
    const autoSync = Boolean($('vf-auto-sync')?.checked);

    if (isGatewayPortUrl(studioVal, gwVal)) {
      setStatus('El puerto :8787 es del API Gateway; usa http://localhost:3000 para Web Studio.', 'err');
      showOfflineOverlay(true, 'El puerto :8787 es del API Gateway y no debe cargarse en el iframe. Conéctate a http://localhost:3000.');
      return;
    }

    const patch = {
      enabled: true,
      baseUrl: gwVal,
      studioWebUrl: studioVal || DEFAULT_STUDIO_URL,
      autoSyncFeed: autoSync
    };
    if (rawToken) patch.licenseToken = rawToken;

    if (!hasChromeRuntime()) {
      renderConfig(patch);
      updateStudioFrame({
        studioBaseUrl: patch.studioWebUrl,
        radarUrl: currentSyncState.activeRadarUrl,
        radarKind: currentSyncState.activeRadarKind,
        syncNonce: Date.now(),
        forceReload: true
      });
      toggleSettings(false);
      return;
    }

    if (btn) btn.disabled = true;
    setStatus('Guardando ajustes y verificando puertos...', 'muted');
    const res = await send({ type: 'VF_GATEWAY_SET_CONFIG', patch });
    if (btn) btn.disabled = false;

    if (!res?.ok) {
      setStatus(res?.error || 'No se pudieron guardar los ajustes.', 'err');
      return;
    }
    if (tokenInput) tokenInput.value = '';
    renderConfig(res.config);
    renderEngineStatus(res.status);
    if (res.syncState) currentSyncState = { ...currentSyncState, ...res.syncState };

    if (res.studioProbe?.reachable && !isGatewayPortUrl(res.studioProbe.resolvedUrl, gwVal)) {
      updateStudioFrame({
        studioBaseUrl: res.studioProbe.resolvedUrl,
        radarUrl: currentSyncState.activeRadarUrl,
        radarKind: currentSyncState.activeRadarKind,
        syncNonce: Date.now(),
        forceReload: true
      });
      toggleSettings(false);
      setStatus(`Studio reconectado en ${res.studioProbe.resolvedUrl}`, 'ok');
    } else {
      showOfflineOverlay(true, res.studioProbe?.error || 'Web Studio local (:3000) no responde en esa URL.');
      setStatus('Ajustes guardados. Inicia Web Studio en :3000 o usa Gateway directo (:8787).', 'warn');
    }
  }

  // ---------------------------------------------------------------------------
  // Direct Gateway (:8787) Operations (M1 Radar + M4 Multi-Motor Video IA)
  // ---------------------------------------------------------------------------
  // Proveedores que gastan créditos reales: siempre piden confirmación antes de generar.
  function isPaidProvider(provider) {
    return ['json2video', 'apiframe', 'replicate', 'fal', 'shotstack', 'wavespeed', 'openrouter', 'kling', 'runway', 'luma', 'google_veo', 'minimax', 'pixverse', 'vidu', 'krea'].includes(String(provider || '').toLowerCase());
  }

  const directModelInfo = new Map();
  async function loadDirectVideoModels() {
    const selectEl = $('vf-direct-video-model');
    if (!selectEl || !hasChromeRuntime()) return;
    const res = await send({
      type: 'VF_GATEWAY_CALL',
      method: 'GET',
      path: '/v1/render/video/models'
    });
    const models = res?.data?.models;
    if (!res?.ok || !Array.isArray(models) || !models.length) return;
    const textModels = models.filter((m) => String(m.mode || '').includes('text'));
    // Gratis primero (FFmpeg local, Hugging Face); los de pago al final y marcados.
    const list = (textModels.length ? textModels : models).slice().sort((a, b) => Number(isPaidProvider(a.provider)) - Number(isPaidProvider(b.provider)));
    selectEl.textContent = '';
    directModelInfo.clear();
    list.forEach((m) => {
      directModelInfo.set(m.id, m);
      const opt = document.createElement('option');
      opt.value = m.id;
      // Mismos datos que el Web Studio: gratis / de pago / de pago BLOQUEADO y techo de coste, según el Gateway.
      const tag = m.spend === 'pago_bloqueado' ? ` · de pago, BLOQUEADO (~$${Number(m.estimatedCostUsd || 0).toFixed(2)})` : m.spend === 'pago' || (!m.spend && isPaidProvider(m.provider)) ? ` · de pago ~$${Number(m.estimatedCostUsd || 0).toFixed(2)}` : m.spend === 'cupo_gratis' ? ' · cupo gratis' : ' · gratis';
      opt.textContent = `${m.label || m.id}${tag}${m.available === false ? ' · sin configurar' : ''}`;
      selectEl.appendChild(opt);
    });
  }

  async function runDirectIngestM1() {
    const urlInput = $('vf-direct-radar-url');
    const outEl = $('vf-direct-ingest-out');
    const targetUrl = String(urlInput?.value || currentSyncState.activeRadarUrl || currentActiveTab?.url || '').trim();
    if (!/^https?:\/\//i.test(targetUrl)) {
      setStatus('Ingresa una URL http(s) válida para analizar.', 'warn');
      return;
    }
    if (outEl) outEl.textContent = 'Analizando en Gateway M1 (/v1/ingest/extract)...';
    const res = await send({
      type: 'VF_GATEWAY_CALL',
      method: 'POST',
      path: '/v1/ingest/extract',
      body: { url: targetUrl }
    });
    if (!res?.ok) {
      if (outEl) outEl.textContent = res?.error || 'Error analizando URL en M1.';
      setStatus(res?.error || 'Error analizando URL en Gateway.', 'err');
      return;
    }
    const d = res.data || {};
    const title = d.title || d.video?.title || d.channel?.title || targetUrl;
    const promptEl = $('vf-direct-video-prompt');
    if (promptEl && !promptEl.value.trim()) {
      promptEl.value = `Escena vertical cinematográfica inspirada en: ${String(title).slice(0, 140)}, iluminación dramática, cámara fluida 4K.`;
    }
    if (outEl) {
      outEl.textContent = `OK M1: ${title}`;
      outEl.style.color = 'var(--vf-ok)';
    }
    setStatus('Metadata M1 extraída desde :8787.', 'ok');
  }

  function stopDirectVideoPolling() {
    if (directVideoPollTimer) {
      clearTimeout(directVideoPollTimer);
      directVideoPollTimer = null;
    }
  }

  async function pollDirectVideoJob(jobId, attempts = 0) {
    const statusEl = $('vf-direct-video-status');
    const resultBox = $('vf-direct-video-result');
    const player = $('vf-direct-video-player');
    const link = $('vf-direct-video-link');

    if (attempts > 45) {
      if (statusEl) statusEl.textContent = 'Tiempo de espera agotado; revisa historial en Studio :3000.';
      return;
    }
    const res = await send({
      type: 'VF_GATEWAY_CALL',
      method: 'GET',
      path: `/v1/render/jobs/${encodeURIComponent(jobId)}`
    });
    if (!res?.ok) {
      if (statusEl) statusEl.textContent = res?.error || 'Error consultando job.';
      return;
    }
    const job = res.data?.job || res.data || {};
    const state = job.status || 'queued';
    const provLabel = job.provider || 'Motor Video IA';
    const videoUrl = job.outputUrl || job.videoUrl || job.result?.videoUrl || job.result?.downloadUrl || '';

    if ((state === 'completed' || state === 'succeeded') && videoUrl) {
      if (statusEl) {
        statusEl.textContent = `Video generado con ${provLabel} ✓`;
        statusEl.style.color = 'var(--vf-ok)';
      }
      if (resultBox) resultBox.style.display = 'flex';
      if (player) player.src = videoUrl;
      if (link) link.href = videoUrl;
      setStatus('Video generado correctamente en :8787.', 'ok');
      return;
    }

    if (state === 'failed' || state === 'error' || state === 'cancelled') {
      if (statusEl) {
        statusEl.textContent = job.error || `Error en renderizado ${provLabel}.`;
        statusEl.style.color = 'var(--vf-danger)';
      }
      return;
    }

    if (statusEl) {
      statusEl.textContent = `Renderizando en ${provLabel} (${state})... #${attempts + 1}`;
      statusEl.style.color = 'var(--vf-warn)';
    }
    directVideoPollTimer = setTimeout(() => pollDirectVideoJob(jobId, attempts + 1), 2500);
  }

  async function runDirectVideoAiFal() {
    stopDirectVideoPolling();
    const model = String($('vf-direct-video-model')?.value || 'ffmpeg_local/stock-kenburns').trim();
    const [aspectRatio, durationStr] = String($('vf-direct-video-ratio')?.value || '9:16|5').split('|');
    const prompt = String($('vf-direct-video-prompt')?.value || '').trim();
    const statusEl = $('vf-direct-video-status');
    const btn = $('vf-direct-generate-video');

    if (prompt.length < 4) {
      setStatus('Escribe un prompt de al menos 4 caracteres para Video IA.', 'warn');
      return;
    }

    if (btn) btn.disabled = true;
    if (statusEl) {
      statusEl.textContent = 'Enviando a POST /v1/render/video...';
      statusEl.style.color = 'var(--vf-subtle)';
    }

    const duration = Number(durationStr) || 5;
    const resolvedProvider = model.startsWith('apiframe/')
      ? 'apiframe'
      : model.startsWith('replicate/')
      ? 'replicate'
      : model.startsWith('huggingface/')
      ? 'huggingface'
      : model.startsWith('ffmpeg_local/') || model.startsWith('ffmpeg/')
      ? 'ffmpeg_local'
      : model.startsWith('json2video/')
      ? 'json2video'
      : model.includes('/')
      ? model.split('/')[0].toLowerCase()
      : 'auto';

    let costApproval = null;
    const info = directModelInfo.get(model);
    if (info && info.spend === 'pago_bloqueado') {
      if (btn) btn.disabled = false;
      const msg = `${info.label || model} es de pago y está bloqueado (presupuesto 0 USD: VF_ALLOW_PAID_VIDEO_ENGINES=0). No se ha enviado nada.`;
      if (statusEl) statusEl.textContent = msg;
      setStatus(msg, 'warn');
      return;
    }
    if (isPaidProvider(resolvedProvider)) {
      const cap = Math.max(0.01, Math.ceil(Number(info?.estimatedCostUsd || 1) * 1.2 * 100) / 100);
      const ok = window.confirm(`El motor ${resolvedProvider} cobra por uso (gasta créditos reales). Tope máximo para esta generación: ${cap.toFixed(2)} USD. ¿Generar?`);
      if (ok) costApproval = { provider: resolvedProvider, maxUsd: cap };
      if (!ok) {
        if (btn) btn.disabled = false;
        if (statusEl) statusEl.textContent = 'Cancelado: no se gastaron créditos.';
        return;
      }
    }

    const res = await send({
      type: 'VF_GATEWAY_CALL',
      method: 'POST',
      path: '/v1/render/video',
      idempotencyKey: `vf-ext-vid-${Date.now()}`,
      body: {
        ...(costApproval ? { costApproval } : {}),
        provider: resolvedProvider,
        model,
        prompt,
        aspectRatio: aspectRatio || '9:16',
        durationSec: duration,
        duration
      }
    });

    if (btn) btn.disabled = false;

    if (!res?.ok) {
      const errText = res?.error || 'Falló POST /v1/render/video (revisa tu token y motores activos en :8787).';
      if (statusEl) {
        statusEl.textContent = errText;
        statusEl.style.color = 'var(--vf-danger)';
      }
      setStatus(errText, 'err');
      return;
    }

    const data = res.data || {};
    const jobId = data.job?.id || data.jobId || data.job?.jobId || data.id;
    const directUrl = data.job?.outputUrl || data.videoUrl || data.job?.videoUrl;

    if (directUrl) {
      const resultBox = $('vf-direct-video-result');
      const player = $('vf-direct-video-player');
      const link = $('vf-direct-video-link');
      if (resultBox) resultBox.style.display = 'flex';
      if (player) player.src = directUrl;
      if (link) link.href = directUrl;
      if (statusEl) {
        statusEl.textContent = 'Video generado ✓';
        statusEl.style.color = 'var(--vf-ok)';
      }
      return;
    }

    if (jobId) {
      if (statusEl) statusEl.textContent = `Job ${jobId} en cola (${resolvedProvider})...`;
      pollDirectVideoJob(jobId, 0);
    } else {
      if (statusEl) statusEl.textContent = 'Solicitud aceptada en Gateway :8787.';
    }
  }

  // ---------------------------------------------------------------------------
  // Event Bindings
  // ---------------------------------------------------------------------------
  $('vf-capture-tab')?.addEventListener('click', syncCurrentFeedToStudio);
  $('vf-toggle-direct')?.addEventListener('click', () => toggleDirectPanel());
  $('vf-close-direct')?.addEventListener('click', () => toggleDirectPanel(false));
  $('vf-open-direct-from-offline')?.addEventListener('click', () => toggleDirectPanel(true));
  $('vf-direct-sync-btn')?.addEventListener('click', syncCurrentFeedToStudio);
  $('vf-direct-load-models')?.addEventListener('click', loadDirectVideoModels);
  $('vf-direct-ingest-btn')?.addEventListener('click', runDirectIngestM1);
  $('vf-direct-generate-video')?.addEventListener('click', runDirectVideoAiFal);

  $('vf-toggle-settings')?.addEventListener('click', () => toggleSettings());
  $('vf-close-settings')?.addEventListener('click', () => toggleSettings(false));
  $('vf-offline-settings')?.addEventListener('click', () => toggleSettings(true));
  $('vf-save-btn')?.addEventListener('click', () => saveSettings());
  // El botón «token local por defecto» se retiró: el token antiguo quedó expuesto y ya no es válido.
  void DEFAULT_LOCAL_TOKEN;

  $('vf-connect-3000')?.addEventListener('click', () => {
    if ($('vf-studio-url')) $('vf-studio-url').value = DEFAULT_STUDIO_URL;
    if ($('vf-offline-url')) $('vf-offline-url').value = DEFAULT_STUDIO_URL;
    saveSettings(DEFAULT_STUDIO_URL);
  });

  $('vf-reload-frame')?.addEventListener('click', () => {
    toggleDirectPanel(false);
    resolveAndMountStudio({
      forceProbe: true,
      radarUrl: currentSyncState.activeRadarUrl,
      radarKind: currentSyncState.activeRadarKind,
      syncNonce: Date.now()
    });
  });

  $('vf-retry-studio')?.addEventListener('click', async () => {
    const customUrl = String($('vf-offline-url')?.value || '').trim();
    if (isGatewayPortUrl(customUrl, currentConfig.baseUrl)) {
      setStatus('No uses :8787 en el iframe del Studio. Cambiando a http://localhost:3000...', 'warn');
      await saveSettings(DEFAULT_STUDIO_URL);
      return;
    }
    if (customUrl && customUrl !== currentConfig.studioWebUrl) {
      await saveSettings(customUrl);
      return;
    }
    setStatus('Buscando Web Studio local (:3000 / respaldo :5173)...', 'muted');
    await resolveAndMountStudio({ forceProbe: true });
  });

  document.querySelectorAll('[data-studio-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-studio-preset');
      if (!preset) return;
      if ($('vf-studio-url')) $('vf-studio-url').value = preset;
      if ($('vf-offline-url')) $('vf-offline-url').value = preset;
      saveSettings(preset);
    });
  });

  $('vf-refresh-btn')?.addEventListener('click', async () => {
    const btn = $('vf-refresh-btn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Verificando...';
    }
    const res = await send({ type: 'VF_GATEWAY_HEALTH' });
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Refrescar motores';
    }
    if (res?.ok) {
      renderEngineStatus(res.status);
      void loadInventory();
      setStatus(res.status?.lastError || 'Motores M1–M4 actualizados.', res.status?.lastError ? 'warn' : 'ok');
    } else {
      setStatus(res?.error || 'Gateway (:8787) sin conexión.', 'err');
    }
  });

  $('vf-validate-keys-btn')?.addEventListener('click', async () => {
    const btn = $('vf-validate-keys-btn');
    const listEl = $('vf-provider-checks');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Verificando...';
    }
    const res = await send({ type: 'VF_GATEWAY_VALIDATE_PROVIDERS' });
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Verificar llaves reales';
    }
    if (!res?.ok) {
      setStatus(res?.error || 'No se pudieron verificar las llaves.', 'err');
      return;
    }
    const providers = Array.isArray(res.data?.providers) ? res.data.providers : [];
    const activeCount = providers.filter((p) => p.status === 'active').length;
    const configuredCount = providers.filter((p) => p.configured).length;
    if (listEl) {
      listEl.textContent = '';
      listEl.style.display = 'flex';
      providers
        .filter((p) => p.configured)
        .slice(0, 8)
        .forEach((p) => {
          const row = document.createElement('div');
          row.style.display = 'flex';
          row.style.justifyContent = 'space-between';
          row.style.gap = '6px';
          const name = document.createElement('span');
          name.textContent = p.label || p.id;
          const st = document.createElement('span');
          st.textContent = p.messageEs || p.status;
          st.style.color = p.status === 'active' ? 'var(--vf-ok)' : p.status === 'quota_exceeded' ? 'var(--vf-warn)' : 'var(--vf-danger)';
          row.append(name, st);
          listEl.appendChild(row);
        });
    }
    setStatus(`Llaves verificadas: ${activeCount}/${configuredCount} activas.`, activeCount > 0 ? 'ok' : 'warn');
  });

  $('vf-open-studio')?.addEventListener('click', async () => {
    const activeUrl =
      currentSyncState.activeRadarUrl ||
      (currentActiveTab?.url && detectActiveTabSummary(currentActiveTab.url).supported ? currentActiveTab.url : '');
    const res = await send({
      type: 'VF_OPEN_WEB_STUDIO',
      radarUrl: activeUrl,
      radarKind: currentSyncState.activeRadarKind || 'video'
    });
    if (!res?.ok) setStatus(res?.error || 'No se pudo abrir la pestaña del Studio.', 'err');
  });

  // Listen to parent drawer commands (when running inside #vr-panel iframe)
  window.addEventListener('message', (ev) => {
    if (!ev.data || typeof ev.data !== 'object' || ev.data.source !== 'VF_DRAWER_PARENT') return;
    if (ev.data.type === 'VF_DRAWER_SYNC_RADAR' && ev.data.url) {
      const nonce = Number(ev.data.syncNonce) || Date.now();
      lastAppliedSyncNonce = nonce;
      currentSyncState.activeRadarUrl = ev.data.url;
      currentSyncState.activeRadarKind = ev.data.kind === 'channel' ? 'channel' : 'video';
      currentSyncState.syncNonce = nonce;
      const directRadarInput = $('vf-direct-radar-url');
      if (directRadarInput) directRadarInput.value = ev.data.url;
      updateStudioFrame({
        studioBaseUrl: currentSyncState.resolvedStudioUrl,
        radarUrl: ev.data.url,
        radarKind: currentSyncState.activeRadarKind,
        syncNonce: nonce
      });
      setStatus(`Feed sincronizado: ${ev.data.title || ev.data.url}`, 'ok');
    } else if (ev.data.type === 'VF_DRAWER_TOGGLE_SETTINGS') {
      toggleSettings();
    } else if (ev.data.type === 'VF_DRAWER_TOGGLE_DIRECT') {
      toggleDirectPanel();
    } else if (ev.data.type === 'VF_DRAWER_RELOAD_STUDIO') {
      toggleDirectPanel(false);
      resolveAndMountStudio({ forceProbe: true, syncNonce: Date.now() });
    }
  });

  // Real-time storage + runtime sync across popup and all in-page drawers
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.vf_gateway_status?.newValue) {
        renderEngineStatus(changes.vf_gateway_status.newValue);
      }
      if (changes.vf_sync_state?.newValue) {
        applyIncomingSyncState(changes.vf_sync_state.newValue);
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg.type !== 'string') return false;
      if (msg.type === 'VF_ENGINE_STATUS_UPDATE' && msg.status) {
        renderEngineStatus(msg.status);
      } else if (msg.type === 'VF_SYNC_STATE_UPDATE' && msg.syncState) {
        applyIncomingSyncState(msg.syncState);
      }
      return false;
    });
  }

  // Initial Hydration
  async function loadInitial() {
    await inspectActiveTab();

    if (!hasChromeRuntime()) {
      renderConfig(currentConfig);
      await resolveAndMountStudio({ forceProbe: false });
      return;
    }

    const res = await send({ type: 'VF_GATEWAY_GET_CONFIG' });
    if (res?.ok) {
      renderConfig(res.config);
      renderEngineStatus(res.status);
      if (res.syncState) {
        currentSyncState = { ...currentSyncState, ...res.syncState };
        lastAppliedSyncNonce = Number(res.syncState.syncNonce) || 0;
        if (!currentActiveTab && res.syncState.activeFeed) {
          currentActiveTab = res.syncState.activeFeed;
          renderActiveFeedBar(res.syncState.activeFeed);
        }
      }
    }

    const initialRadar = pageParams.get('radar') || currentSyncState.activeRadarUrl || '';
    const initialKind = pageParams.get('kind') || currentSyncState.activeRadarKind || 'video';
    await resolveAndMountStudio({
      forceProbe: true,
      radarUrl: initialRadar,
      radarKind: initialKind,
      syncNonce: currentSyncState.syncNonce
    });

    send({ type: 'VF_GATEWAY_HEALTH' }).then((hRes) => {
      if (hRes?.ok && hRes.status) renderEngineStatus(hRes.status);
    });
  }

  loadInitial();
})();
