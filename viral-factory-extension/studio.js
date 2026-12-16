'use strict';

// =============================================================================
// Viral Factory Studio MV3 — Unified Floating Embedded Studio Shell (studio.js)
// Mounts the persistent draggable FAB (#vr-fab) and draggable/resizable floating
// window (#vr-panel) hosting the Web Studio interface via CSP-safe extension
// frame (popup.html?mode=drawer) with real-time feed synchronization and
// persisted open/minimized & position state.
// =============================================================================

(function initViralFactoryEmbeddedDrawer() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__VF_STUDIO_COMPANION_LOADED__) return;
  window.__VF_STUDIO_COMPANION_LOADED__ = true;

  const STORAGE_OPEN_KEY = 'vf_drawer_open_v1';
  const DEFAULT_STUDIO_URL = 'http://localhost:3000';
  const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:8787';

  const STATE = {
    open: false,
    frameMounted: false,
    lastUrl: '',
    lastKind: 'video',
    lastTitle: '',
    lastPlatform: 'web',
    lastSyncNonce: 0,
    studioStatusText: 'Conectando...',
    gatewayConnected: false
  };

  function el(tag, attrs = {}, text = '') {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'className') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    });
    if (text) node.textContent = text;
    return node;
  }

  function getBridge() {
    return window.__VF_MV3_BRIDGE__ || null;
  }

  function isGatewayPortUrl(rawUrl, gatewayBaseUrl = DEFAULT_GATEWAY_URL) {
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

  function loadPersistedOpen() {
    try {
      const bridgeVal = getBridge()?.getValue?.(STORAGE_OPEN_KEY, null);
      if (typeof bridgeVal === 'boolean') return bridgeVal;
    } catch (_) {}
    try {
      const raw = window.localStorage.getItem(STORAGE_OPEN_KEY);
      if (raw === 'true') return true;
      if (raw === 'false') return false;
    } catch (_) {}
    return false;
  }

  function persistOpen(isOpen) {
    try {
      getBridge()?.setValue?.(STORAGE_OPEN_KEY, Boolean(isOpen));
    } catch (_) {}
    try {
      window.localStorage.setItem(STORAGE_OPEN_KEY, isOpen ? 'true' : 'false');
    } catch (_) {}
  }

  function getCurrentFeedContext() {
    const bridge = getBridge();
    const ctx = bridge?.getPageContext?.();
    if (ctx && ctx.url) return ctx;
    return {
      url: location.href,
      platform: 'web',
      kind: 'video',
      title: (document.title || '').replace(/\s*-\s*YouTube$/i, '').trim()
    };
  }

  function buildDrawerFrameUrl(radarUrl, radarKind, syncNonce) {
    const bridge = getBridge();
    const ctx = getCurrentFeedContext();
    const extPopupUrl =
      bridge?.getExtensionResourceUrl?.('popup.html') ||
      (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('popup.html') : '') ||
      (typeof window.__VF_DRAWER_FRAME_BASE__ === 'string' ? window.__VF_DRAWER_FRAME_BASE__ : '');

    if (extPopupUrl) {
      const u = new URL(extPopupUrl, location.href);
      u.searchParams.set('mode', 'drawer');
      if (ctx.url && /^https?:\/\//i.test(ctx.url)) u.searchParams.set('tabUrl', ctx.url);
      if (ctx.title) u.searchParams.set('tabTitle', ctx.title.slice(0, 140));
      if (radarUrl && /^https?:\/\//i.test(radarUrl)) {
        u.searchParams.set('radar', radarUrl);
        if (radarKind === 'channel' || radarKind === 'video') u.searchParams.set('kind', radarKind);
      }
      if (syncNonce) u.searchParams.set('sync', String(syncNonce));
      if (
        typeof window.__VF_STUDIO_PREVIEW_URL__ === 'string' &&
        window.__VF_STUDIO_PREVIEW_URL__ &&
        !isGatewayPortUrl(window.__VF_STUDIO_PREVIEW_URL__)
      ) {
        u.searchParams.set('studioUrl', window.__VF_STUDIO_PREVIEW_URL__);
      }
      return u.toString();
    }

    const cfg = bridge?.gateway?.getCachedConfig?.() || {};
    const syncState = bridge?.getCachedSyncState?.() || {};
    const rawBase = syncState.resolvedStudioUrl || cfg.studioWebUrl || DEFAULT_STUDIO_URL;
    const base = isGatewayPortUrl(rawBase, cfg.baseUrl) ? DEFAULT_STUDIO_URL : rawBase;
    const fallback = new URL(String(base).replace(/\/+$/, '') + '/');
    fallback.searchParams.set('embedded', '1');
    fallback.searchParams.set('surface', 'drawer');
    fallback.searchParams.set('gateway', cfg.baseUrl || DEFAULT_GATEWAY_URL);
    if (radarUrl && /^https?:\/\//i.test(radarUrl)) {
      fallback.searchParams.set('radar', radarUrl);
      if (radarKind === 'channel' || radarKind === 'video') fallback.searchParams.set('kind', radarKind);
    }
    if (syncNonce) fallback.searchParams.set('sync', String(syncNonce));
    return fallback.toString();
  }

  function postToDrawerFrame(payload) {
    const iframe = document.getElementById('vr-studio-frame');
    if (!iframe?.contentWindow) return false;
    try {
      iframe.contentWindow.postMessage({ source: 'VF_DRAWER_PARENT', ...payload }, '*');
      return true;
    } catch (_) {
      return false;
    }
  }

  function ensureFrameMounted(radarUrl, radarKind, syncNonce) {
    const iframe = document.getElementById('vr-studio-frame');
    if (!iframe) return;
    if (!STATE.frameMounted || !iframe.src) {
      STATE.frameMounted = true;
      iframe.src = buildDrawerFrameUrl(radarUrl || STATE.lastUrl, radarKind || STATE.lastKind, syncNonce || STATE.lastSyncNonce);
    }
  }

  function updateFeedBadge(ctx) {
    if (!ctx) return;
    STATE.lastPlatform = ctx.platform || STATE.lastPlatform;
    STATE.lastTitle = ctx.title || STATE.lastTitle;
    const urlHidden = document.getElementById('vr-url-in');
    if (urlHidden && ctx.url) urlHidden.value = ctx.url;

    const badge = document.getElementById('vr-live-feed-badge');
    if (!badge) return;
    const plat = String(ctx.platform || 'web').toUpperCase();
    const kindLabel = ctx.kind === 'channel' ? 'Canal' : ctx.kind === 'feed' ? 'Feed' : 'Video';
    const titleSnippet = String(ctx.title || ctx.url || '').slice(0, 44);
    badge.textContent = `${plat} · ${kindLabel}${titleSnippet ? ` — ${titleSnippet}` : ''}`;
    badge.title = ctx.url || '';
  }

  function updateGatewayIndicator(status) {
    const connected = Boolean(status?.connected);
    STATE.gatewayConnected = connected;
    const pill = document.getElementById('vr-gw-pill');
    const dot = document.getElementById('vr-gw-dot');
    const label = document.getElementById('vr-gw-label');
    if (dot) {
      dot.className = `vr-gw-dot ${connected && !status?.lastError ? 'ok' : connected ? 'warn' : 'err'}`;
    }
    if (label) {
      label.textContent = connected && !status?.lastError ? ':8787 OK' : connected ? ':8787 Token' : ':8787 Off';
    }
    if (pill) {
      pill.title = connected
        ? 'API Gateway conectado en puerto 8787 (Contrato 2.1.0)'
        : status?.lastError || 'Gateway local (:8787) desconectado';
    }
  }

  function updateFabState() {
    const fab = document.getElementById('vr-fab');
    const badge = document.getElementById('vr-badge');
    if (fab) {
      fab.classList.toggle('active', STATE.open);
      fab.setAttribute('aria-expanded', STATE.open ? 'true' : 'false');
    }
    if (badge) {
      badge.textContent = STATE.open ? 'Activo' : 'Studio';
    }
  }

  function openPanel(show = true) {
    mountUi();
    STATE.open = Boolean(show);
    persistOpen(STATE.open);
    const panel = document.getElementById('vr-panel');
    if (!panel) return;
    panel.classList.toggle('open', STATE.open);
    panel.setAttribute('aria-hidden', STATE.open ? 'false' : 'true');
    if (STATE.open) {
      ensureFrameMounted();
      window.dispatchEvent(new CustomEvent('vf:drawer-opened', { detail: { open: true } }));
    } else {
      window.dispatchEvent(new CustomEvent('vf:drawer-closed', { detail: { open: false } }));
    }
    updateFabState();
  }

  async function syncFeedIntoEmbeddedStudio({ url, kind, title, platform, openDrawer = true, syncNonce } = {}) {
    mountUi();
    const ctx = getCurrentFeedContext();
    const targetUrl = String(url || ctx.url || location.href).trim();
    const targetKind = kind === 'channel' ? 'channel' : kind === 'video' ? 'video' : (ctx.kind === 'channel' ? 'channel' : 'video');
    const targetTitle = String(title || ctx.title || document.title || '').trim();
    const targetPlatform = String(platform || ctx.platform || 'web');
    const nonce = Number(syncNonce) || Date.now();

    STATE.lastUrl = targetUrl;
    STATE.lastKind = targetKind;
    STATE.lastTitle = targetTitle;
    STATE.lastPlatform = targetPlatform;
    STATE.lastSyncNonce = nonce;

    const urlHidden = document.getElementById('vr-url-in');
    if (urlHidden) urlHidden.value = targetUrl;

    if (openDrawer) {
      openPanel(true);
    }

    if (!STATE.frameMounted) {
      ensureFrameMounted(targetUrl, targetKind, nonce);
    } else {
      postToDrawerFrame({
        type: 'VF_DRAWER_SYNC_RADAR',
        url: targetUrl,
        kind: targetKind,
        title: targetTitle,
        platform: targetPlatform,
        syncNonce: nonce
      });
    }

    const syncBtn = document.getElementById('vr-sync-feed-btn');
    if (syncBtn) {
      const orig = syncBtn.textContent;
      syncBtn.textContent = 'Sincronizado ✓';
      setTimeout(() => {
        if (syncBtn.textContent === 'Sincronizado ✓') syncBtn.textContent = orig || 'Sincronizar feed';
      }, 1500);
    }

    const bridge = getBridge();
    if (bridge?.syncRadarToStudio) {
      bridge
        .syncRadarToStudio({
          url: targetUrl,
          kind: targetKind,
          title: targetTitle,
          platform: targetPlatform,
          openDrawer: false,
          source: 'drawer_button'
        })
        .catch(() => {});
    }
  }

  function injectBaseStyles() {
    if (document.getElementById('vr-companion-base-css')) return;
    const style = document.createElement('style');
    style.id = 'vr-companion-base-css';
    style.textContent = `
      #vr-fab {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483640;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        cursor: grab;
        user-select: none;
        touch-action: none;
      }
      #vr-panel {
        position: fixed;
        right: 18px;
        bottom: 64px;
        width: min(1120px, calc(100vw - 36px));
        height: min(740px, calc(100vh - 88px));
        z-index: 2147483641;
        display: none;
        flex-direction: column;
        overflow: hidden;
      }
      #vr-panel.open { display: flex; }
      #vr-panel .vr-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-shrink: 0;
        user-select: none;
      }
      #vr-panel .vr-top-left,
      #vr-panel .vr-row {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      #vr-panel .vr-shell {
        position: relative;
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }
      #vr-panel .vr-pane {
        position: relative;
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      #vr-studio-frame {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        flex: 1;
        background: #090A1F;
      }
      #vr-panel.vr-interacting #vr-studio-frame {
        pointer-events: none !important;
      }
      #vr-drag-shield {
        position: absolute;
        inset: 0;
        z-index: 10;
        display: none;
      }
      #vr-panel.vr-interacting #vr-drag-shield {
        display: block;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function mountUi() {
    const root = document.body || document.documentElement;
    if (!root) return;
    injectBaseStyles();

    const shouldRestoreOpen = loadPersistedOpen();
    if (shouldRestoreOpen && !STATE.open && !document.getElementById('vr-panel')) {
      STATE.open = true;
    }

    let fab = document.getElementById('vr-fab');
    if (!fab) {
      fab = el('button', {
        id: 'vr-fab',
        type: 'button',
        title: 'Abrir o arrastrar Viral Factory Studio (Alt+R)',
        'aria-expanded': STATE.open ? 'true' : 'false'
      });
      fab.append(
        el('span', { className: 'vr-fab-dot' }),
        el('span', { className: 'vr-fab-label' }, 'Viral Factory'),
        el('span', { id: 'vr-badge' }, STATE.open ? 'Activo' : 'Studio')
      );
      fab.addEventListener('click', (ev) => {
        if (fab.dataset.vrJustDragged === '1') {
          fab.dataset.vrJustDragged = '0';
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        openPanel(!STATE.open);
      });
      root.appendChild(fab);
    }

    let panel = document.getElementById('vr-panel');
    if (!panel) {
      panel = el('section', {
        id: 'vr-panel',
        className: STATE.open ? 'open' : '',
        role: 'dialog',
        'aria-label': 'Viral Factory Studio',
        'aria-hidden': STATE.open ? 'false' : 'true'
      });

      const top = el('header', { className: 'vr-top', 'data-vr-drag-handle': '1' });
      const topLeft = el('div', { className: 'vr-top-left' });
      topLeft.append(
        el('span', { className: 'vr-mark' }, 'VF'),
        el('span', { className: 'vr-title' }, 'Viral Factory Studio'),
        el('span', { id: 'vr-live-feed-badge', className: 'vr-feed-pill' }, 'Detectando feed...')
      );

      const topActions = el('div', { className: 'vr-row', 'data-vr-no-drag': '1' });

      const syncBtn = el(
        'button',
        {
          id: 'vr-sync-feed-btn',
          className: 'vr-btn pri mini',
          type: 'button',
          title: 'Capturar video o canal actual en Web Studio (Alt+Shift+I)'
        },
        'Sincronizar feed'
      );
      syncBtn.addEventListener('click', () => syncFeedIntoEmbeddedStudio({ openDrawer: true }));

      const directBtn = el(
        'button',
        {
          id: 'vr-direct-btn',
          className: 'vr-icon-btn',
          type: 'button',
          title: 'Alternar modo directo Gateway (:8787) / Multi-Motor Video IA'
        },
        ':8787 IA'
      );
      directBtn.addEventListener('click', () => {
        if (!STATE.frameMounted) ensureFrameMounted();
        postToDrawerFrame({ type: 'VF_DRAWER_TOGGLE_DIRECT' });
      });

      const gwPill = el('span', { id: 'vr-gw-pill', className: 'vr-gw-pill' });
      gwPill.append(
        el('span', { id: 'vr-gw-dot', className: 'vr-gw-dot' }),
        el('span', { id: 'vr-gw-label' }, ':8787')
      );

      const reloadBtn = el(
        'button',
        { id: 'vr-reload-btn', className: 'vr-icon-btn', type: 'button', title: 'Recargar Web Studio (:3000)' },
        '↻'
      );
      reloadBtn.addEventListener('click', () => {
        if (!STATE.frameMounted) ensureFrameMounted();
        else postToDrawerFrame({ type: 'VF_DRAWER_RELOAD_STUDIO' });
      });

      const settingsBtn = el(
        'button',
        { id: 'vr-settings-btn', className: 'vr-icon-btn', type: 'button', title: 'Ajustes de puerto (:3000) y Gateway (:8787)' },
        'Ajustes'
      );
      settingsBtn.addEventListener('click', () => {
        if (!STATE.frameMounted) ensureFrameMounted();
        postToDrawerFrame({ type: 'VF_DRAWER_TOGGLE_SETTINGS' });
      });

      const openTabBtn = el(
        'button',
        { id: 'vr-open-3000-btn', className: 'vr-icon-btn', type: 'button', title: 'Abrir Web Studio (:3000) en pestaña nueva' },
        ':3000 ↗'
      );
      openTabBtn.addEventListener('click', () => {
        const ctx = getCurrentFeedContext();
        const bridge = getBridge();
        if (bridge?.openWebStudio) {
          bridge.openWebStudio(ctx.url || STATE.lastUrl, ctx.kind || STATE.lastKind);
        } else {
          window.open(DEFAULT_STUDIO_URL, '_blank', 'noopener,noreferrer');
        }
      });

      const dockBtn = el(
        'button',
        { id: 'vr-dock-btn', className: 'vr-icon-btn', type: 'button', title: 'Acoplar a la derecha / ventana flotante' },
        'Acoplar'
      );

      const maxBtn = el(
        'button',
        { id: 'vr-max-btn', className: 'vr-icon-btn', type: 'button', title: 'Maximizar / restaurar ventana' },
        '⛶'
      );

      const closeBtn = el(
        'button',
        { id: 'vr-close-btn', className: 'vr-close', type: 'button', 'aria-label': 'Minimizar Studio', title: 'Minimizar Studio (Alt+R para reabrir)' },
        '✕'
      );
      closeBtn.addEventListener('click', () => openPanel(false));

      topActions.append(syncBtn, directBtn, gwPill, reloadBtn, settingsBtn, openTabBtn, dockBtn, maxBtn, closeBtn);
      top.append(topLeft, topActions);

      const shell = el('div', { className: 'vr-shell' });
      const radarPane = el('div', { id: 'vr-pane-radar', className: 'vr-pane' });
      const hiddenUrlInput = el('input', {
        id: 'vr-url-in',
        type: 'hidden',
        value: /^https?:\/\//i.test(location.href) ? location.href : ''
      });
      const iframe = el('iframe', {
        id: 'vr-studio-frame',
        title: 'Viral Factory Web Studio',
        allow: 'clipboard-read; clipboard-write; microphone; autoplay'
      });
      const dragShield = el('div', { id: 'vr-drag-shield' });

      radarPane.append(hiddenUrlInput, iframe, dragShield);
      shell.append(radarPane);

      const handleSE = el('div', { className: 'vr-resize-handle vr-resize-se', 'data-vr-resize': 'se', title: 'Redimensionar' });
      const handleE = el('div', { className: 'vr-resize-handle vr-resize-e', 'data-vr-resize': 'e' });
      const handleW = el('div', { className: 'vr-resize-handle vr-resize-w', 'data-vr-resize': 'w' });
      const handleS = el('div', { className: 'vr-resize-handle vr-resize-s', 'data-vr-resize': 's' });

      panel.append(top, shell, handleSE, handleE, handleW, handleS);
      root.appendChild(panel);

      if (STATE.open) {
        ensureFrameMounted();
      }
      updateFeedBadge(getCurrentFeedContext());
      const cachedStatus = getBridge()?.gateway?.getCachedStatus?.();
      if (cachedStatus) updateGatewayIndicator(cachedStatus);
      window.dispatchEvent(new CustomEvent('vf:drawer-mounted', { detail: { panel, fab } }));
    }
  }

  window.addEventListener('message', (ev) => {
    if (!ev.data || typeof ev.data !== 'object' || ev.data.source !== 'VF_DRAWER_HOST') return;
    if (ev.data.type === 'STUDIO_LOADED') {
      STATE.studioStatusText = ev.data.resolvedUrl || 'Conectado';
    } else if (ev.data.type === 'STUDIO_OFFLINE') {
      STATE.studioStatusText = 'Desconectado';
    }
  });

  window.addEventListener('vf:command', (ev) => {
    const detail = ev?.detail || {};
    mountUi();
    if (detail.action === 'toggle') {
      openPanel(!STATE.open);
    } else if (detail.action === 'open_tab' || detail.action === 'open_studio') {
      openPanel(true);
    } else if (detail.action === 'close_studio') {
      openPanel(false);
    } else if (
      detail.action === 'sync_studio_radar' ||
      detail.action === 'ingest_url' ||
      detail.action === 'ingest_channel'
    ) {
      const kind = detail.action === 'ingest_channel' ? 'channel' : detail.kind;
      syncFeedIntoEmbeddedStudio({
        url: detail.url || location.href,
        kind,
        title: detail.title,
        platform: detail.platform,
        openDrawer: detail.openDrawer !== false,
        syncNonce: detail.syncNonce
      });
    }
  });

  window.addEventListener('vf:page-context', (ev) => {
    if (ev?.detail) updateFeedBadge(ev.detail);
  });

  window.addEventListener('vf:engine-status', (ev) => {
    if (ev?.detail) updateGatewayIndicator(ev.detail);
  });

  window.addEventListener('vf:sync-state', (ev) => {
    const syncState = ev?.detail;
    if (!syncState) return;
    const nonce = Number(syncState.syncNonce) || 0;
    if (nonce > STATE.lastSyncNonce && syncState.activeRadarUrl && STATE.frameMounted) {
      STATE.lastSyncNonce = nonce;
      STATE.lastUrl = syncState.activeRadarUrl;
      STATE.lastKind = syncState.activeRadarKind || 'video';
      postToDrawerFrame({
        type: 'VF_DRAWER_SYNC_RADAR',
        url: syncState.activeRadarUrl,
        kind: syncState.activeRadarKind || 'video',
        title: syncState.activeRadarTitle || '',
        platform: syncState.activeRadarPlatform || 'web',
        syncNonce: nonce
      });
    }
  });

  const bridge = getBridge();
  if (bridge?.onEngineStatus) bridge.onEngineStatus(updateGatewayIndicator);
  if (bridge?.onPageContext) bridge.onPageContext(updateFeedBadge);

  function startMountGuard() {
    if (typeof MutationObserver === 'undefined' || !document.documentElement) return;
    let scheduled = false;
    const obs = new MutationObserver(() => {
      if (scheduled) return;
      if (!document.getElementById('vr-fab') || !document.getElementById('vr-panel')) {
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          mountUi();
        }, 120);
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: false });
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: false });
    }
  }

  window.__VF_DRAWER_API__ = {
    open: () => openPanel(true),
    close: () => openPanel(false),
    toggle: () => openPanel(!STATE.open),
    isOpen: () => STATE.open,
    syncCurrentFeed: (opts) => syncFeedIntoEmbeddedStudio(opts || {})
  };

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        mountUi();
        startMountGuard();
      },
      { once: true }
    );
  } else {
    mountUi();
    startMountGuard();
  }
})();
