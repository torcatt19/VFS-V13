'use strict';

// =============================================================================
// Viral Factory Studio — Pro Floating Window Manager & Studio Theme (studio-pro-ui.js)
// Vanilla JS + MV3 module loaded after studio.js.
// Provides smooth pointer-capture drag for BOTH #vr-panel and #vr-fab,
// multi-edge resize, dock/float, maximize/restore, viewport clamping, and
// persisted geometry (rect + FAB coordinates + layout mode) across pages.
// =============================================================================

(function initStudioProUI() {
  const DEFAULT_STUDIO_CANDIDATES = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173'
  ];

  // ---------------------------------------------------------------------------
  // Pure Helpers (preserved & expanded for automated Node tests)
  // ---------------------------------------------------------------------------
  function formatTimecode(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function formatCompactNumber(n) {
    const v = Number(n) || 0;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(Math.round(v));
  }

  function mapEngineStatusLabel(engineInfo, connected) {
    if (!connected) return { text: 'Sin conexión', tone: 'offline' };
    if (!engineInfo || engineInfo.enabled === false || engineInfo.status === 'disabled') {
      return { text: 'Desactivado', tone: 'disabled' };
    }
    if (engineInfo.status === 'degraded') return { text: 'Degradado', tone: 'degraded' };
    if (engineInfo.status === 'online') return { text: 'En línea', tone: 'online' };
    return { text: 'Local', tone: 'offline' };
  }

  function filterTranscriptSegments(segments, query) {
    const list = Array.isArray(segments) ? segments : [];
    const q = String(query || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter((seg) => String(seg?.text || '').toLowerCase().includes(q));
  }

  function filterChannelVideos(videos, onlyOutliers) {
    const list = Array.isArray(videos) ? videos : [];
    if (!onlyOutliers) return list;
    return list.filter((v) => Boolean(v?.isOutlier));
  }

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

  function resolveStudioCandidates(preferredUrl, extraFallbacks, gatewayBaseUrl) {
    const raw = [
      preferredUrl,
      ...(Array.isArray(extraFallbacks) ? extraFallbacks : []),
      ...DEFAULT_STUDIO_CANDIDATES
    ];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item !== 'string' || !item.trim()) continue;
      try {
        const u = new URL(item.trim().replace(/\/+$/, ''));
        const host = u.hostname.toLowerCase();
        const isLocal = host === 'localhost' || host === '127.0.0.1';
        if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) continue;
        if (isGatewayPortUrl(u.toString(), gatewayBaseUrl)) continue;
        const normalized = u.origin + u.pathname.replace(/\/+$/, '');
        if (!seen.has(normalized)) {
          seen.add(normalized);
          out.push(normalized);
        }
      } catch (_) {}
    }
    return out.length ? out : ['http://localhost:3000'];
  }

  function buildStudioEmbedUrl(studioBaseUrl, opts = {}) {
    const safeBase = isGatewayPortUrl(studioBaseUrl, opts.gatewayUrl)
      ? 'http://localhost:3000'
      : String(studioBaseUrl || 'http://localhost:3000').trim().replace(/\/+$/, '');
    const target = new URL(safeBase + '/');
    target.searchParams.set('embedded', opts.embedded === false ? '0' : '1');
    if (opts.surface) target.searchParams.set('surface', String(opts.surface));
    if (opts.gatewayUrl) {
      target.searchParams.set('gateway', String(opts.gatewayUrl).trim().replace(/\/+$/, ''));
    }
    if (opts.radarUrl && /^https?:\/\//i.test(String(opts.radarUrl).trim())) {
      target.searchParams.set('radar', String(opts.radarUrl).trim());
      if (opts.radarKind === 'channel' || opts.radarKind === 'video') {
        target.searchParams.set('kind', opts.radarKind);
      }
    }
    if (opts.syncNonce) target.searchParams.set('sync', String(opts.syncNonce));
    return target.toString();
  }

  function clampDrawerRect(rect, viewport) {
    const margin = 12;
    const vw = Math.max(320, Number(viewport?.width) || 1280);
    const vh = Math.max(320, Number(viewport?.height) || 800);
    const maxW = Math.max(320, vw - margin * 2);
    const maxH = Math.max(280, vh - margin * 2);
    const minW = Math.min(480, maxW);
    const minH = Math.min(360, maxH);

    const width = Math.round(Math.min(maxW, Math.max(minW, Number(rect?.width) || Math.min(1120, maxW))));
    const height = Math.round(Math.min(maxH, Math.max(minH, Number(rect?.height) || Math.min(720, maxH))));

    const maxLeft = Math.max(margin, vw - width - margin);
    const maxTop = Math.max(margin, vh - height - margin);
    const rawLeft = Number.isFinite(Number(rect?.left)) ? Number(rect.left) : vw - width - margin;
    const rawTop = Number.isFinite(Number(rect?.top)) ? Number(rect.top) : Math.max(margin, vh - height - 64);

    const left = Math.round(Math.min(maxLeft, Math.max(margin, rawLeft)));
    const top = Math.round(Math.min(maxTop, Math.max(margin, rawTop)));

    return { left, top, width, height };
  }

  function clampFabPos(pos, fabSize, viewport) {
    const margin = 10;
    const vw = Math.max(320, Number(viewport?.width) || 1280);
    const vh = Math.max(320, Number(viewport?.height) || 800);
    const fw = Math.max(80, Number(fabSize?.width) || 170);
    const fh = Math.max(30, Number(fabSize?.height) || 38);
    const maxLeft = Math.max(margin, vw - fw - margin);
    const maxTop = Math.max(margin, vh - fh - margin);
    const rawLeft = Number.isFinite(Number(pos?.left)) ? Number(pos.left) : vw - fw - 18;
    const rawTop = Number.isFinite(Number(pos?.top)) ? Number(pos.top) : vh - fh - 18;
    return {
      left: Math.round(Math.min(maxLeft, Math.max(margin, rawLeft))),
      top: Math.round(Math.min(maxTop, Math.max(margin, rawTop)))
    };
  }

  const pureHelpers = {
    formatTimecode,
    formatCompactNumber,
    mapEngineStatusLabel,
    filterTranscriptSegments,
    filterChannelVideos,
    isGatewayPortUrl,
    resolveStudioCandidates,
    buildStudioEmbedUrl,
    clampDrawerRect,
    clampFabPos
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = pureHelpers;
  }

  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  if (window.__VF_PRO_UI_LOADED__) return;
  window.__VF_PRO_UI_LOADED__ = true;
  window.__VF_PRO_UI_HELPERS__ = pureHelpers;

  const STORAGE_RECT_KEY = 'vf_drawer_rect_v1';
  const STORAGE_FAB_POS_KEY = 'vf_fab_pos_v1';

  const PRO_STUDIO_CSS = `
    /* Tokens de Viral Factory: mismos valores que el Web Studio (src/index.css) y vf-tokens.css. */
    :root {
      --vf-bg: #090A1F;
      --vf-bg-subtle: #11122E;
      --vf-surface: #181A3D;
      --vf-surface-hover: #23265A;
      --vf-border: rgba(255, 255, 255, 0.09);
      --vf-border-strong: rgba(255, 255, 255, 0.16);
      --vf-text: #F5F3FF;
      --vf-text-secondary: #D4D2F0;
      --vf-text-muted: #A3A3C9;
      --vf-accent: #8B5CF6;
      --vf-accent-hover: #7C3AED;
      --vf-on-accent: #FFFFFF;
      --vf-ok: #34D399;
      --vf-warn: #FBBF24;
      --vf-err: #FB7185;
      --vf-font-sans: "Inter", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif;
      --vf-font-mono: "JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace;
      --vf-ease: cubic-bezier(0.16, 1, 0.3, 1);
    }

    #vr-fab {
      background: var(--vf-surface) !important;
      color: var(--vf-text) !important;
      border: 1px solid var(--vf-border-strong) !important;
      border-radius: 10px !important;
      padding: 7px 12px !important;
      font: 600 12px/1.2 var(--vf-font-sans) !important;
      box-shadow: 0 14px 34px rgba(0, 0, 0, 0.58) !important;
      transition: border-color 140ms var(--vf-ease), background 140ms var(--vf-ease) !important;
      cursor: grab !important;
    }
    #vr-fab.vr-fab-dragging {
      cursor: grabbing !important;
      border-color: var(--vf-accent) !important;
    }
    #vr-fab:hover {
      background: var(--vf-surface-hover) !important;
      border-color: var(--vf-accent) !important;
    }
    #vr-fab.active {
      border-color: var(--vf-accent) !important;
      box-shadow: 0 0 0 2px rgba(34, 211, 238, 0.28), 0 14px 34px rgba(0, 0, 0, 0.62) !important;
    }
    #vr-fab .vr-fab-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--vf-accent);
      box-shadow: 0 0 8px rgba(34, 211, 238, 0.8);
      flex-shrink: 0;
    }
    #vr-badge {
      background: rgba(34, 211, 238, 0.14) !important;
      color: var(--vf-accent) !important;
      border-radius: 5px !important;
      padding: 2px 6px !important;
      font: 600 10.5px/1.2 var(--vf-font-mono) !important;
    }

    #vr-panel {
      background: var(--vf-bg) !important;
      color: var(--vf-text) !important;
      border: 1px solid var(--vf-border-strong) !important;
      border-radius: 12px !important;
      box-shadow: 0 26px 72px rgba(0, 0, 0, 0.82) !important;
      font: 400 12.5px/1.4 var(--vf-font-sans) !important;
      box-sizing: border-box !important;
    }
    #vr-panel * {
      box-sizing: border-box;
    }
    #vr-panel.vr-maximized {
      border-radius: 8px !important;
    }
    #vr-panel.vr-docked {
      border-radius: 12px 0 0 12px !important;
    }

    #vr-panel .vr-top {
      height: 44px !important;
      padding: 0 10px !important;
      background: var(--vf-bg-subtle) !important;
      border-bottom: 1px solid var(--vf-border) !important;
      cursor: grab !important;
      overflow: hidden !important;
      min-width: 0 !important;
    }
    #vr-panel .vr-top-left {
      flex: 1 1 auto !important;
      min-width: 0 !important;
      overflow: hidden !important;
    }
    #vr-panel .vr-row {
      flex-shrink: 0 !important;
      gap: 5px !important;
    }
    #vr-panel.vr-dragging .vr-top {
      cursor: grabbing !important;
    }
    #vr-panel .vr-mark {
      width: 24px !important;
      height: 24px !important;
      border-radius: 6px !important;
      background: var(--vf-accent) !important;
      color: var(--vf-on-accent) !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      font: 700 11px/1 var(--vf-font-sans) !important;
      flex-shrink: 0 !important;
    }
    #vr-panel .vr-title {
      font-size: 12.5px !important;
      font-weight: 600 !important;
      letter-spacing: -0.015em !important;
      color: var(--vf-text) !important;
      white-space: nowrap !important;
      flex-shrink: 0 !important;
    }
    #vr-panel .vr-feed-pill {
      flex: 0 1 200px;
      min-width: 0;
      padding: 4px 8px;
      border-radius: 7px;
      background: var(--vf-surface);
      border: 1px solid var(--vf-border);
      color: var(--vf-text-secondary);
      font-size: 11px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #vr-panel.vr-compact-top .vr-feed-pill {
      display: none !important;
    }
    #vr-panel.vr-narrow-top .vr-title,
    #vr-panel.vr-narrow-top .vr-gw-pill {
      display: none !important;
    }
    #vr-panel .vr-gw-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 7px;
      border-radius: 7px;
      background: var(--vf-surface);
      border: 1px solid var(--vf-border);
      color: var(--vf-text-secondary);
      font: 500 10.5px/1.2 var(--vf-font-mono);
      white-space: nowrap;
    }
    #vr-panel .vr-gw-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--vf-text-muted);
    }
    #vr-panel .vr-gw-dot.ok { background: var(--vf-ok); }
    #vr-panel .vr-gw-dot.warn { background: var(--vf-warn); }
    #vr-panel .vr-gw-dot.err { background: var(--vf-err); }

    #vr-panel .vr-btn,
    #vr-panel .vr-icon-btn,
    #vr-panel .vr-close {
      background: var(--vf-surface) !important;
      border: 1px solid var(--vf-border-strong) !important;
      color: var(--vf-text-secondary) !important;
      border-radius: 7px !important;
      padding: 5px 8px !important;
      font: 600 11px/1.2 var(--vf-font-sans) !important;
      cursor: pointer !important;
      white-space: nowrap !important;
      transition: background 140ms var(--vf-ease), border-color 140ms var(--vf-ease), color 140ms var(--vf-ease) !important;
    }
    #vr-panel .vr-btn.pri {
      background: var(--vf-accent) !important;
      border-color: var(--vf-accent) !important;
      color: var(--vf-on-accent) !important;
    }
    #vr-panel .vr-btn.pri:hover {
      background: var(--vf-accent-hover) !important;
      border-color: var(--vf-accent-hover) !important;
    }
    #vr-panel .vr-icon-btn:hover {
      background: var(--vf-surface-hover) !important;
      color: var(--vf-text) !important;
    }
    #vr-panel .vr-close:hover {
      background: rgba(251, 113, 133, 0.18) !important;
      border-color: var(--vf-err) !important;
      color: #ffffff !important;
    }

    #vr-panel .vr-resize-handle {
      position: absolute;
      z-index: 20;
      touch-action: none;
    }
    #vr-panel .vr-resize-se {
      right: 0;
      bottom: 0;
      width: 18px;
      height: 18px;
      cursor: nwse-resize;
      background: linear-gradient(135deg, transparent 50%, rgba(34, 211, 238, 0.45) 50%, rgba(34, 211, 238, 0.45) 62%, transparent 62%, transparent 74%, rgba(34, 211, 238, 0.7) 74%);
      border-bottom-right-radius: 12px;
    }
    #vr-panel .vr-resize-e {
      top: 44px;
      right: 0;
      bottom: 18px;
      width: 6px;
      cursor: ew-resize;
    }
    #vr-panel .vr-resize-w {
      top: 44px;
      left: 0;
      bottom: 18px;
      width: 6px;
      cursor: ew-resize;
    }
    #vr-panel .vr-resize-s {
      left: 14px;
      right: 18px;
      bottom: 0;
      height: 6px;
      cursor: ns-resize;
    }
    #vr-panel.vr-maximized .vr-resize-handle {
      display: none !important;
    }
  `;

  function injectProStyles() {
    if (document.getElementById('vr-pro-studio-theme')) return;
    const style = document.createElement('style');
    style.id = 'vr-pro-studio-theme';
    style.textContent = PRO_STUDIO_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  let savedRect = null;
  let savedFabPos = null;
  let isMaximized = false;
  let isDocked = false;
  let restoreRectBeforeMax = null;

  function loadPersistedRect() {
    const raw = window.__VF_MV3_BRIDGE__?.getValue?.(STORAGE_RECT_KEY, null);
    if (raw && typeof raw === 'object') return raw;
    try {
      const local = window.localStorage.getItem(STORAGE_RECT_KEY);
      if (local) return JSON.parse(local);
    } catch (_) {}
    return null;
  }

  function persistRect(rect) {
    const payload = { ...rect, docked: isDocked, maximized: isMaximized };
    savedRect = rect;
    try {
      window.__VF_MV3_BRIDGE__?.setValue?.(STORAGE_RECT_KEY, payload);
    } catch (_) {}
    try {
      window.localStorage.setItem(STORAGE_RECT_KEY, JSON.stringify(payload));
    } catch (_) {}
  }

  function loadPersistedFabPos() {
    const raw = window.__VF_MV3_BRIDGE__?.getValue?.(STORAGE_FAB_POS_KEY, null);
    if (raw && typeof raw === 'object' && Number.isFinite(Number(raw.left))) return raw;
    try {
      const local = window.localStorage.getItem(STORAGE_FAB_POS_KEY);
      if (local) return JSON.parse(local);
    } catch (_) {}
    return null;
  }

  function persistFabPos(pos) {
    savedFabPos = pos;
    try {
      window.__VF_MV3_BRIDGE__?.setValue?.(STORAGE_FAB_POS_KEY, pos);
    } catch (_) {}
    try {
      window.localStorage.setItem(STORAGE_FAB_POS_KEY, JSON.stringify(pos));
    } catch (_) {}
  }

  function getViewport() {
    return { width: window.innerWidth || 1280, height: window.innerHeight || 800 };
  }

  function getDefaultOpenRect() {
    const vp = getViewport();
    const width = Math.min(1260, Math.max(480, vp.width - 48));
    const height = Math.min(780, Math.max(360, vp.height - 96));
    const left = Math.max(12, Math.round((vp.width - width) / 2));
    const top = Math.max(12, Math.round((vp.height - height - 48) / 2));
    return { left, top, width, height };
  }

  function syncTopBarDensity(panel, width) {
    if (!panel) return;
    panel.classList.toggle('vr-compact-top', width < 900);
    panel.classList.toggle('vr-narrow-top', width < 660);
    panel.scrollLeft = 0;
  }

  function applyPanelRect(panel, rect) {
    if (!panel) return;
    const clamped = clampDrawerRect(rect, getViewport());
    panel.style.left = `${clamped.left}px`;
    panel.style.top = `${clamped.top}px`;
    panel.style.width = `${clamped.width}px`;
    panel.style.height = `${clamped.height}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    syncTopBarDensity(panel, clamped.width);
    savedRect = clamped;
    return clamped;
  }

  function applyFabPosition(fab, pos) {
    if (!fab || !pos) return;
    const r = fab.getBoundingClientRect();
    const clamped = clampFabPos(pos, { width: r.width || 168, height: r.height || 36 }, getViewport());
    fab.style.left = `${clamped.left}px`;
    fab.style.top = `${clamped.top}px`;
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
    savedFabPos = clamped;
    return clamped;
  }

  function applyDockedLayout(panel) {
    const vp = getViewport();
    const dockW = Math.min(Math.max(540, Math.round(vp.width * 0.48)), vp.width - 24);
    const rect = {
      left: vp.width - dockW,
      top: 10,
      width: dockW,
      height: vp.height - 20
    };
    isMaximized = false;
    isDocked = true;
    panel.classList.remove('vr-maximized');
    panel.classList.add('vr-docked');
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.width = `${rect.width}px`;
    panel.style.height = `${rect.height}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    syncTopBarDensity(panel, rect.width);
    const dockBtn = document.getElementById('vr-dock-btn');
    if (dockBtn) dockBtn.textContent = 'Flotar';
  }

  function applyMaximizedLayout(panel) {
    const vp = getViewport();
    if (!isMaximized && savedRect) {
      restoreRectBeforeMax = { ...savedRect };
    }
    isMaximized = true;
    isDocked = false;
    panel.classList.add('vr-maximized');
    panel.classList.remove('vr-docked');
    const w = Math.max(320, vp.width - 20);
    const h = Math.max(280, vp.height - 20);
    panel.style.left = '10px';
    panel.style.top = '10px';
    panel.style.width = `${w}px`;
    panel.style.height = `${h}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    syncTopBarDensity(panel, w);
    const maxBtn = document.getElementById('vr-max-btn');
    if (maxBtn) maxBtn.textContent = '❐';
    const dockBtn = document.getElementById('vr-dock-btn');
    if (dockBtn) dockBtn.textContent = 'Acoplar';
  }

  function restoreFloatingLayout(panel) {
    isMaximized = false;
    isDocked = false;
    panel.classList.remove('vr-maximized', 'vr-docked');
    const target = restoreRectBeforeMax || savedRect || getDefaultOpenRect();
    applyPanelRect(panel, target);
    const maxBtn = document.getElementById('vr-max-btn');
    if (maxBtn) maxBtn.textContent = '⛶';
    const dockBtn = document.getElementById('vr-dock-btn');
    if (dockBtn) dockBtn.textContent = 'Acoplar';
  }

  function attachFabDrag(fab) {
    if (!fab || fab.dataset.vfFabDragWired === '1') return;
    fab.dataset.vfFabDragWired = '1';

    const savedPos = loadPersistedFabPos();
    if (savedPos) {
      applyFabPosition(fab, savedPos);
    }

    let fabDrag = null;
    fab.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const rect = fab.getBoundingClientRect();
      fab.dataset.vrJustDragged = '0';
      fabDrag = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        origLeft: rect.left,
        origTop: rect.top,
        moved: false
      };
      try {
        fab.setPointerCapture(ev.pointerId);
      } catch (_) {}
    });

    fab.addEventListener('pointermove', (ev) => {
      if (!fabDrag || ev.pointerId !== fabDrag.pointerId) return;
      const dx = ev.clientX - fabDrag.startX;
      const dy = ev.clientY - fabDrag.startY;
      if (!fabDrag.moved && Math.hypot(dx, dy) >= 5) {
        fabDrag.moved = true;
        fab.classList.add('vr-fab-dragging');
      }
      if (fabDrag.moved) {
        applyFabPosition(fab, {
          left: fabDrag.origLeft + dx,
          top: fabDrag.origTop + dy
        });
      }
    });

    const endFabDrag = (ev) => {
      if (!fabDrag || (ev && ev.pointerId !== fabDrag.pointerId)) return;
      try {
        fab.releasePointerCapture(fabDrag.pointerId);
      } catch (_) {}
      fab.classList.remove('vr-fab-dragging');
      if (fabDrag.moved) {
        fab.dataset.vrJustDragged = '1';
        if (savedFabPos) persistFabPos(savedFabPos);
        setTimeout(() => {
          if (fab.dataset.vrJustDragged === '1') fab.dataset.vrJustDragged = '0';
        }, 250);
      }
      fabDrag = null;
    };

    fab.addEventListener('pointerup', endFabDrag);
    fab.addEventListener('pointercancel', endFabDrag);
  }

  function attachWindowControls(panel) {
    if (!panel || panel.dataset.vfWindowWired === '1') return;
    panel.dataset.vfWindowWired = '1';

    injectProStyles();

    const persisted = loadPersistedRect();
    if (persisted) {
      if (persisted.maximized) {
        savedRect = clampDrawerRect(persisted, getViewport());
        applyMaximizedLayout(panel);
      } else if (persisted.docked) {
        savedRect = clampDrawerRect(persisted, getViewport());
        applyDockedLayout(panel);
      } else {
        applyPanelRect(panel, persisted);
      }
    } else if (panel.classList.contains('open')) {
      applyPanelRect(panel, getDefaultOpenRect());
    }

    const maxBtn = document.getElementById('vr-max-btn');
    maxBtn?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (isMaximized) restoreFloatingLayout(panel);
      else applyMaximizedLayout(panel);
      if (savedRect) persistRect(savedRect);
    });

    const dockBtn = document.getElementById('vr-dock-btn');
    dockBtn?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (isDocked) restoreFloatingLayout(panel);
      else applyDockedLayout(panel);
      if (savedRect) persistRect(savedRect);
    });

    const dragHandle = panel.querySelector('[data-vr-drag-handle="1"]');
    dragHandle?.addEventListener('dblclick', (ev) => {
      if (ev.target?.closest?.('[data-vr-no-drag="1"], button')) return;
      if (isMaximized) restoreFloatingLayout(panel);
      else applyMaximizedLayout(panel);
      if (savedRect) persistRect(savedRect);
    });

    let dragState = null;
    dragHandle?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (ev.target?.closest?.('[data-vr-no-drag="1"], button, input')) return;
      if (isMaximized) {
        restoreFloatingLayout(panel);
      }
      isDocked = false;
      panel.classList.remove('vr-docked');
      const rect = panel.getBoundingClientRect();
      dragState = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        origLeft: rect.left,
        origTop: rect.top,
        width: rect.width,
        height: rect.height
      };
      panel.classList.add('vr-interacting', 'vr-dragging');
      try {
        dragHandle.setPointerCapture(ev.pointerId);
      } catch (_) {}
      ev.preventDefault();
    });

    dragHandle?.addEventListener('pointermove', (ev) => {
      if (!dragState || ev.pointerId !== dragState.pointerId) return;
      const nextLeft = dragState.origLeft + (ev.clientX - dragState.startX);
      const nextTop = dragState.origTop + (ev.clientY - dragState.startY);
      applyPanelRect(panel, {
        left: nextLeft,
        top: nextTop,
        width: dragState.width,
        height: dragState.height
      });
    });

    const endDrag = (ev) => {
      if (!dragState || (ev && ev.pointerId !== dragState.pointerId)) return;
      try {
        dragHandle?.releasePointerCapture(dragState.pointerId);
      } catch (_) {}
      dragState = null;
      panel.classList.remove('vr-interacting', 'vr-dragging');
      if (savedRect) persistRect(savedRect);
    };

    dragHandle?.addEventListener('pointerup', endDrag);
    dragHandle?.addEventListener('pointercancel', endDrag);

    let resizeState = null;
    panel.querySelectorAll('[data-vr-resize]').forEach((handle) => {
      handle.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || isMaximized) return;
        const dir = handle.getAttribute('data-vr-resize') || 'se';
        const rect = panel.getBoundingClientRect();
        resizeState = {
          handle,
          dir,
          pointerId: ev.pointerId,
          startX: ev.clientX,
          startY: ev.clientY,
          origLeft: rect.left,
          origTop: rect.top,
          origWidth: rect.width,
          origHeight: rect.height
        };
        panel.classList.add('vr-interacting');
        try {
          handle.setPointerCapture(ev.pointerId);
        } catch (_) {}
        ev.preventDefault();
        ev.stopPropagation();
      });

      handle.addEventListener('pointermove', (ev) => {
        if (!resizeState || ev.pointerId !== resizeState.pointerId) return;
        const dx = ev.clientX - resizeState.startX;
        const dy = ev.clientY - resizeState.startY;
        let nextLeft = resizeState.origLeft;
        const nextTop = resizeState.origTop;
        let nextWidth = resizeState.origWidth;
        let nextHeight = resizeState.origHeight;

        if (resizeState.dir.includes('e')) {
          nextWidth = resizeState.origWidth + dx;
        }
        if (resizeState.dir.includes('s')) {
          nextHeight = resizeState.origHeight + dy;
        }
        if (resizeState.dir.includes('w')) {
          nextWidth = resizeState.origWidth - dx;
          nextLeft = resizeState.origLeft + dx;
        }

        applyPanelRect(panel, {
          left: nextLeft,
          top: nextTop,
          width: nextWidth,
          height: nextHeight
        });
      });

      const endResize = (ev) => {
        if (!resizeState || (ev && ev.pointerId !== resizeState.pointerId)) return;
        try {
          resizeState.handle.releasePointerCapture(resizeState.pointerId);
        } catch (_) {}
        resizeState = null;
        panel.classList.remove('vr-interacting');
        if (savedRect) persistRect(savedRect);
      };

      handle.addEventListener('pointerup', endResize);
      handle.addEventListener('pointercancel', endResize);
    });
  }

  function enhanceMountedStudio() {
    injectProStyles();
    const fab = document.getElementById('vr-fab');
    if (fab) attachFabDrag(fab);
    const panel = document.getElementById('vr-panel');
    if (panel) attachWindowControls(panel);
  }

  window.addEventListener('resize', () => {
    const fab = document.getElementById('vr-fab');
    if (fab && savedFabPos) applyFabPosition(fab, savedFabPos);
    const panel = document.getElementById('vr-panel');
    if (!panel || !panel.classList.contains('open')) return;
    if (isMaximized) applyMaximizedLayout(panel);
    else if (isDocked) applyDockedLayout(panel);
    else applyPanelRect(panel, savedRect || getDefaultOpenRect());
  });

  window.addEventListener('vf:drawer-mounted', () => enhanceMountedStudio());
  window.addEventListener('vf:drawer-opened', () => {
    const panel = document.getElementById('vr-panel');
    if (!panel) return;
    enhanceMountedStudio();
    if (isMaximized) applyMaximizedLayout(panel);
    else if (isDocked) applyDockedLayout(panel);
    else applyPanelRect(panel, savedRect || loadPersistedRect() || getDefaultOpenRect());
  });

  injectProStyles();
  window.addEventListener('DOMContentLoaded', enhanceMountedStudio);
  window.addEventListener('load', enhanceMountedStudio);
  setTimeout(enhanceMountedStudio, 80);
})();
