'use strict';

// =============================================================================
// Viral Factory Studio MV3 — MAIN-World Network Radar & Live Feed Context (inject.js)
// Security boundary: runs in page MAIN world; NEVER accesses tokens or secrets.
// Never performs direct fetch() calls to localhost (prevents mixed-content / CORS errors).
// =============================================================================

function detectPlatformFromHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host.includes('youtubekids.com')) return 'youtube_kids';
  if (host.includes('youtube.com') || host === 'youtu.be') return 'youtube';
  if (host.includes('tiktok.com')) return 'tiktok';
  if (host.includes('instagram.com')) return 'instagram';
  if (host.includes('facebook.com') || host === 'fb.watch' || host.endsWith('.fb.com')) return 'facebook';
  if (host.includes('vimeo.com')) return 'vimeo';
  if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com')) return 'x';
  if (host.includes('reddit.com')) return 'reddit';
  return 'web';
}

function classifyPageUrl(rawUrl, pageTitle) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_) {
    return {
      url: String(rawUrl || ''),
      platform: 'web',
      kind: 'video',
      videoId: '',
      channelHandle: '',
      title: String(pageTitle || '').slice(0, 200)
    };
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  const platform = detectPlatformFromHost(host);
  let kind = 'video';
  let videoId = '';
  let channelHandle = '';

  if (platform === 'youtube' || platform === 'youtube_kids') {
    const vParam = parsed.searchParams.get('v');
    const shortsMatch = path.match(/^\/shorts\/([a-zA-Z0-9_-]{6,15})/);
    const liveMatch = path.match(/^\/live\/([a-zA-Z0-9_-]{6,15})/);
    const shortHostMatch = host === 'youtu.be' ? path.match(/^\/([a-zA-Z0-9_-]{6,15})/) : null;
    const handleMatch = path.match(/^\/(@[a-zA-Z0-9._-]{2,40})/);
    const channelIdMatch = path.match(/^\/channel\/(UC[a-zA-Z0-9_-]{10,40})/);
    const customChannelMatch = path.match(/^\/(?:c|user)\/([a-zA-Z0-9._-]{2,40})/);

    if (vParam) {
      kind = 'video';
      videoId = vParam;
    } else if (shortsMatch) {
      kind = 'video';
      videoId = shortsMatch[1];
    } else if (liveMatch) {
      kind = 'video';
      videoId = liveMatch[1];
    } else if (shortHostMatch) {
      kind = 'video';
      videoId = shortHostMatch[1];
    } else if (handleMatch) {
      kind = 'channel';
      channelHandle = handleMatch[1];
    } else if (channelIdMatch) {
      kind = 'channel';
      channelHandle = channelIdMatch[1];
    } else if (customChannelMatch) {
      kind = 'channel';
      channelHandle = customChannelMatch[1];
    }
  } else if (platform === 'tiktok') {
    const vidMatch = path.match(/^\/@([a-zA-Z0-9._-]+)\/video\/(\d+)/);
    const handleMatch = path.match(/^\/@([a-zA-Z0-9._-]+)\/?$/);
    if (vidMatch) {
      kind = 'video';
      channelHandle = `@${vidMatch[1]}`;
      videoId = vidMatch[2];
    } else if (handleMatch) {
      kind = 'channel';
      channelHandle = `@${handleMatch[1]}`;
    }
  } else if (platform === 'instagram') {
    const reelMatch = path.match(/^\/(?:reel|reels|p)\/([a-zA-Z0-9_-]+)/);
    const profileMatch = path.match(/^\/([a-zA-Z0-9._]{2,30})\/?$/);
    if (reelMatch) {
      kind = 'video';
      videoId = reelMatch[1];
    } else if (profileMatch && !['explore', 'direct', 'stories', 'accounts', 'reels'].includes(profileMatch[1])) {
      kind = 'channel';
      channelHandle = `@${profileMatch[1]}`;
    }
  } else if (platform === 'facebook') {
    const reelMatch = path.match(/^\/reel\/(\d+)/);
    const watchParam = parsed.searchParams.get('v');
    if (reelMatch) {
      kind = 'video';
      videoId = reelMatch[1];
    } else if (watchParam) {
      kind = 'video';
      videoId = watchParam;
    }
  }

  return {
    url: parsed.toString(),
    platform,
    kind,
    videoId,
    channelHandle,
    title: String(pageTitle || '').replace(/\s*-\s*YouTube$/i, '').trim().slice(0, 200)
  };
}

function getRadarEndpointsForPlatform(platform) {
  if (platform === 'tiktok') {
    return [
      '/api/recommend/item_list',
      '/api/post/item_list',
      '/api/search/',
      '/api/creator/item_list',
      '/api/item/detail',
      '/api/related/item_list',
      '/api/challenge/item_list',
      '/api/music/item_list'
    ];
  }
  if (platform === 'youtube' || platform === 'youtube_kids') {
    return [
      '/youtubei/v1/player',
      '/youtubei/v1/browse',
      '/youtubei/v1/next',
      '/youtubei/v1/reel/'
    ];
  }
  if (platform === 'instagram') {
    return [
      '/graphql/query',
      '/api/v1/clips/',
      '/api/v1/feed/',
      '/api/graphql'
    ];
  }
  if (platform === 'facebook') {
    return ['/api/graphql', '/graphql'];
  }
  return [];
}

(function initMainWorldInject() {
  if (typeof window === 'undefined') return;
  if (window.__VF_MV3_INJECT_LOADED__) return;
  window.__VF_MV3_INJECT_LOADED__ = true;

  const platform = detectPlatformFromHost(location.hostname);
  const endpoints = getRadarEndpointsForPlatform(platform);
  const targetOrigin = location.origin && location.origin !== 'null' ? location.origin : '*';

  function postToIsolated(message) {
    try {
      window.postMessage(message, targetOrigin);
    } catch (_) {}
  }

  function isRadarTarget(url) {
    if (typeof url !== 'string' || !endpoints.length) return false;
    return endpoints.some((ep) => url.includes(ep));
  }

  // ---------------------------------------------------------------------------
  // 1. Passive Network Radar (fetch + XHR) — preserves 100% of existing radar
  // ---------------------------------------------------------------------------
  try {
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      const wrappedFetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
          if (isRadarTarget(reqUrl)) {
            res
              .clone()
              .json()
              .then((payload) => {
                if (payload && typeof payload === 'object') {
                  postToIsolated({ source: 'VF_MV3_RADAR', platform, payload });
                  try { if (typeof window.__VF_RADAR_V9_INGEST__ === 'function') window.__VF_RADAR_V9_INGEST__(platform, payload); } catch (_) {}
                }
              })
              .catch(() => {});
          }
        } catch (_) {}
        return res;
      };
      const desc = Object.getOwnPropertyDescriptor(window, 'fetch');
      if (!desc || desc.configurable) {
        Object.defineProperty(window, 'fetch', { value: wrappedFetch, writable: true, configurable: true });
      } else if (desc.writable) {
        window.fetch = wrappedFetch;
      }
    }
  } catch (_) {}

  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this._vfInjectUrl = typeof url === 'string' ? url : String(url || '');
      return origOpen.apply(this, [method, url, ...rest]);
    };
    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', function () {
        try {
          if (
            isRadarTarget(this._vfInjectUrl) &&
            (this.responseType === '' || this.responseType === 'text') &&
            this.responseText
          ) {
            const payload = JSON.parse(this.responseText);
            if (payload && typeof payload === 'object') {
              postToIsolated({ source: 'VF_MV3_RADAR', platform, payload });
              try { if (typeof window.__VF_RADAR_V9_INGEST__ === 'function') window.__VF_RADAR_V9_INGEST__(platform, payload); } catch (_) {}
            }
          }
        } catch (_) {}
      });
      return origSend.apply(this, args);
    };
  } catch (_) {}

  // ---------------------------------------------------------------------------
  // 2. Real-Time SPA Navigation & Quick Capture Context Relay
  // ---------------------------------------------------------------------------
  let lastBroadcastKey = '';

  function publishPageContext(force) {
    const href = location.href;
    const title = document.title || '';
    const key = `${href}::${title}`;
    if (!force && key === lastBroadcastKey) return;
    lastBroadcastKey = key;
    const context = classifyPageUrl(href, title);
    postToIsolated({ source: 'VF_MV3_PAGE_CONTEXT', context });
  }

  function triggerQuickCapture(overrideUrl, overrideKind, captureSource) {
    const ctx = classifyPageUrl(overrideUrl || location.href, document.title || '');
    postToIsolated({
      source: 'VF_MV3_QUICK_CAPTURE',
      url: ctx.url,
      kind: overrideKind || ctx.kind,
      platform: ctx.platform,
      title: ctx.title,
      autoAnalyze: true,
      captureSource: captureSource || 'quick_capture'
    });
    return ctx;
  }

  try {
    const origPushState = history.pushState;
    const origReplaceState = history.replaceState;
    history.pushState = function (...args) {
      const r = origPushState.apply(this, args);
      setTimeout(() => publishPageContext(false), 120);
      return r;
    };
    history.replaceState = function (...args) {
      const r = origReplaceState.apply(this, args);
      setTimeout(() => publishPageContext(false), 120);
      return r;
    };
  } catch (_) {}

  window.addEventListener('popstate', () => setTimeout(() => publishPageContext(false), 120));
  window.addEventListener('yt-navigate-finish', () => setTimeout(() => publishPageContext(true), 180));
  document.addEventListener('DOMContentLoaded', () => {
    publishPageContext(true);
    const titleNode = document.querySelector('title');
    if (titleNode && typeof MutationObserver !== 'undefined') {
      const titleObs = new MutationObserver(() => publishPageContext(false));
      titleObs.observe(titleNode, { childList: true, characterData: true, subtree: true });
    }
  });

  // Fallback watcher for feeds (TikTok/IG/Shorts) that mutate URL/title asynchronously
  setInterval(() => publishPageContext(false), 1200);
  publishPageContext(true);

  // In-page hotkeys: Alt+Shift+I syncs current video/channel; Alt+R toggles Studio drawer
  document.addEventListener('keydown', (e) => {
    const key = String(e.key || '').toLowerCase();
    if (e.altKey && e.shiftKey && key === 'i') {
      e.preventDefault();
      triggerQuickCapture(location.href, null, 'hotkey');
    } else if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && key === 'r') {
      e.preventDefault();
      postToIsolated({ source: 'VF_MV3_TOGGLE_STUDIO' });
    }
  });

// VFS_PURE_VFS_LOUPE_RADAR_V5
(function initPureVfsLoupeRadar() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  // Eliminar cualquier ventanita o botón flotante externo previo
  try {
    document.getElementById('vf-live-feed-pill')?.remove();
    document.getElementById('vf-radar-loupe-box')?.remove();
    document.getElementById('vf-radar-loupe-style')?.remove();
  } catch (_) {}

  let radarTimer = null;
  let isRunning = false;
  let scanIntervalMs = 3600;
  let lastData = null;
  const sessionSamples = [];

  function isVfsOwnElement(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest('#vf-studio-iframe, #vf-radar-loupe-box, [data-vf-studio-drawer="true"], [id*="vf-studio"], [class*="vf-studio"]')
    );
  }

  function findActiveFeedVideo() {
    const vids = Array.from(document.querySelectorAll('video')).filter((v) => {
      if (isVfsOwnElement(v)) return false;
      const r = v.getBoundingClientRect();
      return r.width >= 90 && r.height >= 90;
    });

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let best = null;
    let bestScore = -Infinity;

    for (const v of vids) {
      const r = v.getBoundingClientRect();
      const iw = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const ih = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const visArea = iw * ih;
      const centerDist = Math.hypot((r.left + r.width / 2) - vw / 2, (r.top + r.height / 2) - vh / 2);
      const playingBonus = (!v.paused && !v.ended) ? 350000 : 0;
      const score = playingBonus + visArea - centerDist * 10;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return { video: best, allVideos: vids };
  }

  function ensureLoupeOverlay() {
    if (!document.getElementById('vf-radar-loupe-style')) {
      const style = document.createElement('style');
      style.id = 'vf-radar-loupe-style';
      style.textContent = `
        @keyframes vfLoupeOrbit {
          0%   { transform: translate(0px, 0px) scale(1); }
          25%  { transform: translate(18px, -10px) scale(1.06); }
          50%  { transform: translate(8px, 14px) scale(0.98); }
          75%  { transform: translate(-14px, 6px) scale(1.05); }
          100% { transform: translate(0px, 0px) scale(1); }
        }
        #vf-radar-loupe-box {
          position: fixed;
          pointer-events: none;
          z-index: 2147483645;
          border: 2px solid #a78bfa;
          border-radius: 12px;
          box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.14), 0 0 24px rgba(139, 92, 246, 0.45);
          transition: all 0.28s ease;
          display: none;
        }
        #vf-radar-loupe-icon {
          position: absolute;
          top: -16px;
          right: -16px;
          width: 34px;
          height: 34px;
          border-radius: 999px;
          background: #141724;
          border: 2px solid #c4b5fd;
          color: #ede9fe;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 16px;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
          animation: vfLoupeOrbit 2.2s ease-in-out infinite;
        }
        #vf-radar-loupe-tag {
          position: absolute;
          left: 10px;
          bottom: 10px;
          background: rgba(20, 23, 36, 0.9);
          color: #e9d5ff;
          border: 1px solid rgba(196, 181, 253, 0.45);
          border-radius: 6px;
          padding: 3px 8px;
          font-family: system-ui, -apple-system, sans-serif;
          font-size: 11px;
          font-weight: 600;
        }
      `;
      document.head.appendChild(style);
    }

    let box = document.getElementById('vf-radar-loupe-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'vf-radar-loupe-box';
      box.innerHTML = '<div id="vf-radar-loupe-icon" aria-hidden="true">&#128269;</div><div id="vf-radar-loupe-tag">Analizando ADN...</div>';
      document.body.appendChild(box);
    }
    return box;
  }

  function updateLoupeFrame(videoEl, labelText) {
    const box = ensureLoupeOverlay();
    if (!isRunning || !videoEl) {
      box.style.display = 'none';
      return;
    }
    const r = videoEl.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = Math.max(6, Math.round(r.left)) + 'px';
    box.style.top = Math.max(6, Math.round(r.top)) + 'px';
    box.style.width = Math.round(r.width) + 'px';
    box.style.height = Math.round(r.height) + 'px';

    const tag = box.querySelector('#vf-radar-loupe-tag');
    if (tag) tag.textContent = labelText || 'Analizando video...';
  }

  function setVfsMinimized(minimized) {
    try {
      const nodes = Array.from(document.querySelectorAll('div, section, aside, iframe'));
      for (const el of nodes) {
        if (!el || el.id === 'vf-radar-loupe-box' || el.closest('#vf-radar-loupe-box')) continue;
        const isVfsNode =
          el.id === 'vf-studio-iframe' ||
          el.getAttribute('data-vf-studio-drawer') === 'true' ||
          /vf-studio|studio-drawer|vf-panel/i.test(el.id || '') ||
          /vf-studio|studio-drawer/i.test(el.className || '');

        if (isVfsNode) {
          if (minimized) {
            if (!el.dataset.vfOrigDisp) el.dataset.vfOrigDisp = el.style.display || '';
            el.style.display = 'none';
          } else if ('vfOrigDisp' in el.dataset) {
            el.style.display = el.dataset.vfOrigDisp;
            delete el.dataset.vfOrigDisp;
          }
          continue;
        }

        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const isLargeModal =
          (st.position === 'fixed' || st.position === 'absolute') &&
          Number(st.zIndex || 0) >= 100 &&
          r.width >= 500 &&
          r.height >= 360 &&
          !el.querySelector('video');

        if (isLargeModal) {
          if (minimized) {
            if (!el.dataset.vfOrigDisp) el.dataset.vfOrigDisp = el.style.display || '';
            el.style.display = 'none';
          } else if ('vfOrigDisp' in el.dataset) {
            el.style.display = el.dataset.vfOrigDisp;
            delete el.dataset.vfOrigDisp;
          }
        }
      }
    } catch (_) {}
  }

  function captureRealVideoMetrics() {
    const { video, allVideos } = findActiveFeedVideo();
    const post = video ? video.closest('article, [role="article"], section, main') : document.querySelector('main article, [role="main"] article');
    const scope = (post && !isVfsOwnElement(post)) ? post : document.body;

    const snippets = Array.from((scope || document.body).querySelectorAll('h1, h2, h3, p, span, a'))
      .filter((el) => !isVfsOwnElement(el))
      .map((el) => (el.innerText || el.textContent || '').trim())
      .filter((t) => t.length >= 10 && t.length <= 320);

    const uniqueSnippets = [];
    for (const s of snippets) {
      if (!uniqueSnippets.includes(s)) uniqueSnippets.push(s);
      if (uniqueSnippets.length >= 5) break;
    }

    const authorMatch = ((scope && scope.innerText) || '').match(/@[A-Za-z0-9._-]+/);
    const durationSec = video && Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
    const currentTimeSec = video && Number.isFinite(video.currentTime) ? Math.round(video.currentTime) : 0;
    const isVertical = video ? (video.videoHeight >= video.videoWidth) : true;
    const estimatedCutSec = durationSec > 0 && durationSec <= 18 ? 2.0 : durationSec > 0 && durationSec <= 45 ? 2.5 : 3.0;
    const hookSec = Math.min(3, Math.max(2, durationSec > 0 ? Math.min(3, Math.round(durationSec * 0.15)) : 3));

    const editingStyle = isVertical
      ? 'Formato vertical (9:16) · Gancho en primeros ' + hookSec + 's · Cortes cada ~' + estimatedCutSec + 's · Apoyo de texto en pantalla'
      : 'Formato horizontal (16:9) · Apertura directa · Cambios de plano cada ~' + estimatedCutSec + 's · Desarrollo estructurado';

    const payload = {
      timestamp: Date.now(),
      url: location.href,
      title: (document.title || '').slice(0, 180),
      author: authorMatch ? authorMatch[0] : '@creador_feed',
      caption: uniqueSnippets.join(' | ').slice(0, 380),
      durationSec,
      currentTimeSec,
      isVertical,
      cutPaceSec: estimatedCutSec,
      hookWindowSec: hookSec,
      editingStyle,
      videoCountInFeed: allVideos.length,
      retentionBeats: [
        {
          phase: 'Gancho (0-' + hookSec + 's)',
          timeRange: '0-' + hookSec + 's',
          purpose: 'Captar atención al entrar al video',
          editorDirection: isVertical
            ? 'Arranque directo sobre el tema central + titular corto legible'
            : 'Plano principal de impacto + premisa clara desde el inicio'
        },
        {
          phase: 'Desarrollo y ritmo',
          timeRange: hookSec + 's-' + (durationSec > 0 ? Math.max(hookSec + 4, Math.round(durationSec * 0.8)) + 's' : '15s'),
          purpose: 'Sostener retención sin caídas',
          editorDirection: 'Cortes o cambios visuales cada ~' + estimatedCutSec + 's con ejemplos o demostración'
        },
        {
          phase: 'Cierre y remate',
          timeRange: durationSec > 0 ? Math.max(hookSec + 5, Math.round(durationSec * 0.8)) + 's-' + durationSec + 's' : '15s+',
          purpose: 'Consolidar el mensaje y el llamado a la acción',
          editorDirection: 'Conclusión concreta y cierre limpio alineado al tema'
        }
      ],
      copilotSuggestions: [
        'Ajustar cadencia de escenas a ~' + estimatedCutSec + 's para mantener el ritmo del video observado',
        'Abrir con un gancho directo en los primeros ' + hookSec + 's sin introducción larga',
        'Acompañar cada cambio de idea con refuerzo visual y subtítulos breves'
      ]
    };

    lastData = payload;
    sessionSamples.push(payload);
    if (sessionSamples.length > 30) sessionSamples.shift();

    try {
      localStorage.setItem('vf_live_radar_last_dna', JSON.stringify(payload));
      localStorage.setItem('vf_live_radar_history', JSON.stringify(sessionSamples));
    } catch (_) {}

    updateLoupeFrame(video, (payload.author || 'Video') + ' · ~' + estimatedCutSec + 's/corte');

    try {
      window.dispatchEvent(new CustomEvent('vf:live-dna-captured', { detail: payload }));
    } catch (_) {}

    return payload;
  }

  function advanceToNextVideo() {
    const { allVideos } = findActiveFeedVideo();
    const vh = window.innerHeight || 800;
    let nextEl = null;

    for (const v of allVideos) {
      const r = v.getBoundingClientRect();
      if (r.top > vh * 0.25) {
        nextEl = v;
        break;
      }
    }

    const beforeY = window.scrollY || 0;
    if (nextEl) {
      nextEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    setTimeout(() => {
      const afterY = window.scrollY || 0;
      if (Math.abs(afterY - beforeY) < 35) {
        window.scrollBy({ top: Math.max(480, Math.round(vh * 0.85)), behavior: 'smooth' });
      }
      const { video } = findActiveFeedVideo();
      if (video && isRunning) {
        updateLoupeFrame(video, 'Analizando siguiente video...');
      }
    }, 260);
  }

  function tickLoop() {
    if (!isRunning) return;
    captureRealVideoMetrics();
    advanceToNextVideo();
  }

  function startLiveRadar(opts = {}) {
    scanIntervalMs = Math.max(1800, Number(opts.intervalMs || scanIntervalMs) || 3600);
    isRunning = true;
    setVfsMinimized(true);
    ensureLoupeOverlay();
    if (radarTimer) clearInterval(radarTimer);
    tickLoop();
    radarTimer = setInterval(tickLoop, scanIntervalMs);
  }

  function stopLiveRadar() {
    isRunning = false;
    if (radarTimer) {
      clearInterval(radarTimer);
      radarTimer = null;
    }
    const finalData = captureRealVideoMetrics();
    updateLoupeFrame(null, '');
    setVfsMinimized(false);
    return finalData;
  }

  window.__VF_LIVE_FEED_RADAR__ = {
    start: startLiveRadar,
    stop: stopLiveRadar,
    snapshot: captureRealVideoMetrics,
    getLast: () => lastData,
    getHistory: () => sessionSamples.slice(),
    setObservationMode: setVfsMinimized
  };
})();



// VFS_FINAL_SNAPSHOT_DNA_V8
(function installFinalSnapshotAndDna() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  function detectAuthor(scopeText, captionText, fallbackHost) {
    const atMatch = (scopeText || captionText || '').match(/@[A-Za-z0-9._-]+/);
    if (atMatch && atMatch[0]) return atMatch[0];

    const parts = String(captionText || '')
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);

    for (const p of parts) {
      if (/^(ver traducción|contenido de ia|seguir|me gusta|comentar|compartir)$/i.test(p)) continue;
      if (p.length >= 3 && p.length <= 40 && !/[.!?]{2}/.test(p)) {
        return p.startsWith('@') ? p : '@' + p.replace(/s+/g, '_').toLowerCase();
      }
    }
    return fallbackHost ? '@' + fallbackHost.replace(/^www./, '') : '@feed_video';
  }

  function buildRichDnaSnapshot() {
    const prev = typeof window.__VF_LIVE_FEED_RADAR__?.getLast === 'function'
      ? window.__VF_LIVE_FEED_RADAR__.getLast()
      : null;

    const videos = Array.from(document.querySelectorAll('video')).filter((v) => {
      if (v.closest('#vf-studio-iframe, #vf-radar-loupe-box, [data-vf-studio-drawer="true"]')) return false;
      const r = v.getBoundingClientRect();
      return r.width >= 70 && r.height >= 70;
    });

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let activeVideo = null;
    let bestScore = -Infinity;

    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const iw = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const ih = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const visArea = iw * ih;
      const dist = Math.hypot((r.left + r.width / 2) - vw / 2, (r.top + r.height / 2) - vh / 2);
      const playBoost = (!v.paused && !v.ended) ? 400000 : 0;
      const sc = playBoost + visArea - dist * 10;
      if (sc > bestScore) {
        bestScore = sc;
        activeVideo = v;
      }
    }

    const article = activeVideo ? activeVideo.closest('article, [role="article"], section, main') : null;
    const scope = article || document.body;
    const rawLines = Array.from((scope || document.body).querySelectorAll('h1, h2, h3, p, span, a'))
      .filter((el) => !el.closest('#vf-studio-iframe, #vf-radar-loupe-box, [data-vf-studio-drawer="true"]'))
      .map((el) => (el.innerText || el.textContent || '').trim())
      .filter((t) => t.length >= 4 && t.length <= 280);

    const uniqueLines = [];
    for (const line of rawLines) {
      if (!uniqueLines.includes(line)) uniqueLines.push(line);
      if (uniqueLines.length >= 8) break;
    }

    const caption = (prev && prev.caption) ? prev.caption : uniqueLines.join(' | ').slice(0, 420);
    const author = detectAuthor((scope && scope.innerText) || '', caption, location.hostname);
    const durationSec = activeVideo && Number.isFinite(activeVideo.duration) && activeVideo.duration > 0
      ? Math.round(activeVideo.duration)
      : Number((prev && prev.durationSec) || 0);
    const currentTimeSec = activeVideo && Number.isFinite(activeVideo.currentTime)
      ? Math.round(activeVideo.currentTime)
      : Number((prev && prev.currentTimeSec) || 0);
    const isVertical = activeVideo ? (activeVideo.videoHeight >= activeVideo.videoWidth) : true;
    const cutPaceSec = durationSec > 0 && durationSec <= 20 ? 2.0 : durationSec > 0 && durationSec <= 65 ? 2.5 : 3.0;
    const hookSec = 3;

    const editingStyle = isVertical
      ? 'Edición vertical (9:16) · Gancho en 0-' + hookSec + 's · Cortes cada ~' + cutPaceSec + 's · Texto y ritmo dinámico'
      : 'Edición horizontal (16:9) · Apertura directa · Cambios de plano cada ~' + cutPaceSec + 's · Desarrollo estructurado';

    const snap = {
      timestamp: Date.now(),
      url: location.href,
      title: document.title || 'Instagram',
      platform: 'instagram',
      videoCount: videos.length,
      hasActiveVideo: Boolean(activeVideo || (prev && prev.hasActiveVideo)),
      isPlaying: Boolean((activeVideo && !activeVideo.paused && !activeVideo.ended) || (prev && prev.isPlaying)),
      currentTimeSec,
      durationSec,
      author,
      caption,
      cutPaceSec,
      hookSec,
      editingStyle,
      videoSrc: activeVideo ? (activeVideo.currentSrc || activeVideo.src || '') : ((prev && prev.videoSrc) || ''),
      retentionBeats: [
        {
          phase: 'Gancho (0-' + hookSec + 's)',
          timeRange: '0-' + hookSec + 's',
          purpose: 'Captar atención al entrar al Reel',
          editorDirection: 'Arranque directo sobre el tema central + texto claro en pantalla'
        },
        {
          phase: 'Desarrollo y ritmo',
          timeRange: hookSec + 's-' + (durationSec > 0 ? Math.max(hookSec + 6, Math.round(durationSec * 0.8)) + 's' : '25s'),
          purpose: 'Sostener retención a lo largo del video',
          editorDirection: 'Cortes o cambios visuales cada ~' + cutPaceSec + 's con ejemplos o demostración'
        },
        {
          phase: 'Cierre y remate',
          timeRange: durationSec > 0 ? Math.max(hookSec + 8, Math.round(durationSec * 0.8)) + 's-' + durationSec + 's' : '25s+',
          purpose: 'Consolidar la idea principal y el cierre',
          editorDirection: 'Remate claro y cierre directo alineado al tema'
        }
      ],
      copilotSuggestions: [
        'Ritmo de cortes sugerido cada ~' + cutPaceSec + 's para mantener el pulso del video',
        'Gancho en los primeros ' + hookSec + 's sin introducción larga',
        'Apoyar las ideas clave con texto corto y cambios visuales limpios'
      ]
    };

    try {
      localStorage.setItem('vf_live_radar_last_dna', JSON.stringify(snap));
      window.dispatchEvent(new CustomEvent('vf:live-dna-captured', { detail: snap }));
    } catch (_) {}

    return snap;
  }

  const baseApi = window.__VF_LIVE_FEED_RADAR__ || {};
  window.__VF_LIVE_FEED_RADAR__ = {
    ...baseApi,
    snapshot: buildRichDnaSnapshot,
    getLast: () => {
      const s = buildRichDnaSnapshot();
      return s;
    }
  };
})();
})();

// VFS_DEEP_RADAR_DNA_V9
// Radar y ADN Viral (v9) — modo "Profundo: ver clips + ADN".
// Solo analiza la fórmula estructural (gancho, estructura, ritmo de cortes, storyboard, transcripción opcional).
// No descarga ni guarda vídeos de terceros. La sincronización con el Gateway (:8787) la hace
// studio-gateway-adapter.js (mundo ISOLATED) leyendo las mismas claves de localStorage.
(function installDeepRadarDnaV9() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__VF_RADAR_V9_INSTALLED__) return;
  window.__VF_RADAR_V9_INSTALLED__ = true;

  const LIB_K = 'vf_deep_radar_library_v9';
  const SEEN_K = 'vf_deep_radar_seen_v9';
  const BUS_K = 'vf_active_formula_references_v9';
  const SCAN_K = 'vf_deep_radar_scan_v9';
  const CNT_K = 'vf_deep_radar_counters_v9';
  const UI_K = 'vf_deep_radar_ui_v9';
  const REMOVED_K = 'vf_deep_radar_removed_v9';
  const CLEAR_K = 'vf_deep_radar_clear_pending_v9';
  const SYNC_K = 'vf_radar_v9_gateway_sync';
  const PLATS = ['IG', 'TT', 'YT', 'FB', 'Web'];
  const MAX_LIB = 40;
  // Radar 10: datos reales de cada vídeo (de la red o, si no llegan, de la pantalla), puntuación frente a lo normal de
  // cada cuenta y tendencias que cuentan cada vídeo una vez. Lo calcula radar-core.js; aquí solo se conecta.
  const MEDIA_K = 'vf_deep_radar_media_v10';
  const core = window.__VF_RADAR_CORE__ || null;
  const mediaIx = core ? core.createIndex((() => { try { return JSON.parse(localStorage.getItem(MEDIA_K) || 'null'); } catch (_) { return null; } })()) : null;
  let mediaSaveTimer = null;
  const saveMedia = () => {
    if (!mediaIx || mediaSaveTimer) return;
    mediaSaveTimer = setTimeout(() => { mediaSaveTimer = null; try { localStorage.setItem(MEDIA_K, JSON.stringify(core.serialize(mediaIx))); } catch (_) {} }, 1500);
  };
  const ingestedKeys = { IG: [], TT: [], YT: [], FB: [], Web: [] };
  window.__VF_RADAR_V9_INGEST__ = (platform, payload) => {
    if (!mediaIx) return 0;
    const found = core.extractMedia(platform, payload);
    const now = Date.now();
    for (const m of found) { core.upsert(mediaIx, m, now); const list = ingestedKeys[m.platform] || ingestedKeys.Web; if (!list.includes(m.key)) { list.push(m.key); if (list.length > 600) list.shift(); } }
    if (found.length) saveMedia();
    return found.length;
  };

  const readJ = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? d; } catch (_) { return d; } };
  const writeJ = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const emit = (name, detail) => { try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch (_) {} };
  const fmtSec = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const fmtNum = (n) => { n = Number(n) || 0; return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n); };
  const hash = (s) => { let h = 0x811c9dc5; s = String(s || ''); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };

  const platOf = (h, u) => {
    h = String(h || '').toLowerCase(); u = String(u || '').toLowerCase();
    if (h.includes('instagram.com') || u.includes('instagram.com/reel')) return 'IG';
    if (h.includes('tiktok.com')) return 'TT';
    if (h.includes('youtube.com') || h.includes('youtu.be') || u.includes('/shorts/')) return 'YT';
    if (h.includes('facebook.com') || h.includes('fb.watch')) return 'FB';
    return 'Web';
  };
  const numOf = (s) => {
    const m = String(s || '').replace(/,/g, '.').match(/([\d.]+)\s*([kKmMbB])?/);
    if (!m) return 0;
    const x = parseFloat(m[1]); if (!Number.isFinite(x)) return 0;
    const f = (m[2] || '').toLowerCase();
    return Math.round(x * (f === 'b' ? 1e9 : f === 'm' ? 1e6 : f === 'k' ? 1e3 : 1));
  };
  const tagsOf = (t) => Array.from(new Set((String(t || '').match(/#[A-Za-z0-9_À-ɏ]{2,32}/g) || []).map((x) => x.toLowerCase())));
  const isOwn = (el) => Boolean(el && el.closest && el.closest('#vf-studio-iframe,#vf-radar-loupe-box,#vf-radar-v9-root,[data-vf-studio-drawer="true"]'));

  function candidateVideos(min) {
    return Array.from(document.querySelectorAll('video')).filter((v) => {
      if (isOwn(v)) return false;
      const r = v.getBoundingClientRect();
      return r.width >= min && r.height >= min;
    });
  }

  function activeVid() {
    const vs = candidateVideos(70);
    if (!vs.length) return null;
    const vw = window.innerWidth || 1280, vh = window.innerHeight || 720;
    let best = null, sc = -Infinity;
    for (const v of vs) {
      const r = v.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const dist = Math.hypot((r.left + r.width / 2) - vw / 2, (r.top + r.height / 2) - vh / 2);
      const s = (!v.paused && !v.ended ? 5e5 : 0) + area - dist * 8;
      if (s > sc) { sc = s; best = v; }
    }
    return best;
  }

  const boxOf = (v) => (v && (v.closest('article,[role="article"],ytd-rich-item-renderer,ytd-video-renderer,ytd-reel-video-renderer,ytd-shorts,[data-e2e="recommend-list-item-container"],section') || v.parentElement)) || document.body;

  function clipLink(box) {
    try {
      const a = box.querySelector('a[href*="/reel/"],a[href*="/reels/"],a[href*="/p/"],a[href*="/video/"],a[href*="/shorts/"],a[href*="watch?v="],a[href*="/videos/"]');
      if (a && a.href) return a.href;
    } catch (_) {}
    return '';
  }

  function audioLabel(box, plat) {
    try {
      const a = box.querySelector('a[href*="/audio/"],a[href*="/music/"],a[href*="/source/"],a[href*="/sound/"]');
      const t = a && String(a.textContent || '').replace(/\s+/g, ' ').trim();
      if (t) return t.slice(0, 60);
    } catch (_) {}
    return plat === 'YT' ? 'YouTube · audio del clip' : plat === 'IG' ? 'IG · audio original' : plat === 'TT' ? 'TikTok · sonido' : plat === 'FB' ? 'FB · audio' : 'Web · audio';
  }

  function describeBox(v, idx) {
    const plat = platOf(location.hostname, location.href);
    const box = boxOf(v);
    const txt = String((box && box.innerText) || '').replace(/\s+/g, ' ').trim();
    const hm = txt.match(/@[A-Za-z0-9._-]{2,32}/);
    const author = hm ? hm[0] : '@' + plat.toLowerCase() + '_creator_' + (idx + 1);
    const vm = txt.match(/([\d.,]+\s*[kKmMbB]?)\s*(vistas|views|reproducciones|visualizaciones|plays)/i);
    const views = vm ? numOf(vm[1]) : 0;
    const link = clipLink(box) || location.href;
    const caption = txt.slice(0, 240);
    const key = (core && core.keyFromUrl(link)) || plat + ':' + hash(link !== location.href ? link : author + '|' + caption.slice(0, 80) + '|' + idx);
    return { key, plat, box, author, views, link, caption, tags: tagsOf(txt), audio: audioLabel(box, plat) };
  }

  // ---------------------------------------------------------------- contadores en vivo
  function readCounters() {
    const c = readJ(CNT_K, null) || {};
    for (const p of PLATS) {
      if (!c[p] || typeof c[p] !== 'object') c[p] = { seen: [], intercepted: [] };
      if (!Array.isArray(c[p].seen)) c[p].seen = [];
      if (!Array.isArray(c[p].intercepted)) c[p].intercepted = [];
    }
    return c;
  }
  const addUnique = (arr, k) => { if (!arr.includes(k)) { arr.push(k); if (arr.length > 600) arr.splice(0, arr.length - 600); } };

  function scanFeed() {
    const plat = platOf(location.hostname, location.href);
    const vids = candidateVideos(60);
    const counters = readCounters();
    const seen = new Set(readJ(SEEN_K, []));
    const byPlatform = { IG: 0, TT: 0, YT: 0, FB: 0, Web: 0 };
    const done = new Set();
    const now = Date.now();
    vids.forEach((v, idx) => {
      const d = describeBox(v, idx);
      if (done.has(d.key)) return; done.add(d.key);
      byPlatform[plat] += 1;
      if (!v.paused || v.currentTime > 1) { addUnique(counters[plat].seen, d.key); seen.add(d.key); }
      // Lo que se ve en pantalla solo completa lo que no llegó por la red (nunca pisa sus números).
      if (mediaIx) core.upsert(mediaIx, { key: d.key, platform: plat, author: d.author, views: d.views, caption: d.caption, url: d.link, hashtags: d.tags, audio: d.audio, durationSec: Number.isFinite(v.duration) ? Math.round(v.duration) : 0, source: 'pantalla' }, now);
    });
    for (const p of PLATS) for (const k of ingestedKeys[p]) addUnique(counters[p].intercepted, k);
    for (const k of done) addUnique(counters[plat].intercepted, k);
    writeJ(CNT_K, counters);
    writeJ(SEEN_K, Array.from(seen).slice(-500));
    if (mediaIx) saveMedia();
    const countersOut = {};
    let seenTotal = 0, intTotal = 0;
    for (const p of PLATS) {
      countersOut[p] = { seen: counters[p].seen.length, intercepted: counters[p].intercepted.length };
      seenTotal += countersOut[p].seen; intTotal += countersOut[p].intercepted;
    }
    const tr = mediaIx ? core.trends(mediaIx, now) : { hashtags: [], audios: [] };
    const summary = {
      mode: 'Profundo: ver clips + ADN',
      version: 10,
      platform: plat,
      counters: countersOut,
      seenCount: seenTotal,
      interceptedTotal: intTotal,
      withRealData: mediaIx ? Object.values(mediaIx.media).filter((m) => m.source === 'red').length : 0,
      byPlatform,
      topOutliers: mediaIx ? core.topOutliers(mediaIx, now, 8) : [],
      trendingAudios: tr.audios.map((a) => ({ label: a.label, count: a.count, authors: a.authors })),
      hashtags: tr.hashtags.map((h) => ({ tag: h.label, count: h.count, authors: h.authors })),
      updatedAt: now
    };
    writeJ(SCAN_K, summary);
    emit('vf:radar-v9-scan', summary);
    return summary;
  }

  function resetCounters() {
    writeJ(CNT_K, null); writeJ(SEEN_K, []); writeJ(SCAN_K, null);
    for (const p of PLATS) ingestedKeys[p].length = 0;
    return scanFeed();
  }

  // ---------------------------------------------------------------- observación del clip ("Ver video en pantalla")
  const watch = { video: null, info: null, startedAt: 0, cuts: [], lastLuma: null, lastCutT: -9, tainted: false, rec: null, chunks: [], timer: null, startT: 0, maxT: 0 };

  function sampleFrame() {
    const v = watch.video;
    if (!v || v.readyState < 2 || watch.tainted) return;
    try {
      if (!watch.canvas) { watch.canvas = document.createElement('canvas'); watch.canvas.width = 32; watch.canvas.height = 18; watch.ctx = watch.canvas.getContext('2d', { willReadFrequently: true }); }
      watch.ctx.drawImage(v, 0, 0, 32, 18);
      const px = watch.ctx.getImageData(0, 0, 32, 18).data;
      const luma = new Float32Array(32 * 18);
      for (let i = 0, j = 0; i < px.length; i += 4, j++) luma[j] = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
      if (watch.lastLuma) {
        let diff = 0;
        for (let j = 0; j < luma.length; j++) diff += Math.abs(luma[j] - watch.lastLuma[j]);
        diff /= luma.length;
        const t = v.currentTime;
        if (diff > 26 && t - watch.lastCutT > 0.4 && !v.paused) { watch.cuts.push(Math.round(t * 10) / 10); watch.lastCutT = t; }
      }
      watch.lastLuma = luma;
      watch.maxT = Math.max(watch.maxT, v.currentTime);
    } catch (_) {
      watch.tainted = true; // vídeo de otro origen: no se pueden medir cortes reales, se estimarán.
    }
  }

  function startAudioCapture(v) {
    try {
      if (typeof MediaRecorder === 'undefined') return false;
      const stream = (v.captureStream && v.captureStream()) || (v.mozCaptureStream && v.mozCaptureStream());
      const tracks = stream ? stream.getAudioTracks() : [];
      if (!tracks.length) return false;
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      watch.chunks = [];
      watch.rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, audioBitsPerSecond: 64000 });
      watch.rec.ondataavailable = (e) => { if (e.data && e.data.size) watch.chunks.push(e.data); };
      watch.rec.start(1000);
      return true;
    } catch (_) {
      watch.rec = null;
      return false;
    }
  }

  function stopAudioCapture() {
    return new Promise((resolve) => {
      const rec = watch.rec; watch.rec = null;
      if (!rec || rec.state === 'inactive') { resolve(watch.chunks.length ? new Blob(watch.chunks, { type: 'audio/webm' }) : null); return; }
      rec.onstop = () => resolve(watch.chunks.length ? new Blob(watch.chunks, { type: 'audio/webm' }) : null);
      try { rec.stop(); } catch (_) { resolve(null); }
    });
  }

  function watchActiveClip(opts) {
    opts = opts || {};
    const v = activeVid();
    if (!v) { ui.status = 'No hay un vídeo visible en pantalla. Desplázate hasta un clip y vuelve a pulsar.'; render(); return null; }
    stopWatchTimer();
    if (watch.rec) { try { watch.rec.stop(); } catch (_) {} watch.rec = null; }
    Object.assign(watch, { video: v, info: describeBox(v, 0), startedAt: Date.now(), cuts: [], lastLuma: null, lastCutT: -9, tainted: false, chunks: [], startT: v.currentTime || 0, maxT: v.currentTime || 0 });
    try { v.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
    try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
    const wantAudio = opts.transcribe !== undefined ? Boolean(opts.transcribe) : ui.transcribe;
    const audioOk = wantAudio ? startAudioCapture(v) : false;
    watch.timer = setInterval(() => {
      sampleFrame();
      if (Date.now() - watch.startedAt > 90000) { stopWatchTimer(); if (watch.rec) { try { watch.rec.stop(); } catch (_) {} } ui.status = 'Observación completa (90 s). Pulsa «Aprender ADN».'; }
      renderLive();
    }, 200);
    ui.status = 'Viendo el clip en pantalla' + (audioOk ? ' · grabando audio para transcribir' : wantAudio ? ' · este clip no deja capturar audio' : '') + '. Deja que avance unos segundos y pulsa «Aprender ADN».';
    scanFeed();
    render();
    return { platform: watch.info.plat, author: watch.info.author, durationSec: Number.isFinite(v.duration) ? Math.round(v.duration) : 0 };
  }

  function stopWatchTimer() { if (watch.timer) { clearInterval(watch.timer); watch.timer = null; } }

  // ---------------------------------------------------------------- ADN
  function dnaOf(item, obs) {
    const dur = Math.max(6, Number(item.durationSec) || 24);
    const span = obs ? Math.max(0, obs.maxT - obs.startT) : 0;
    const cutsInSpan = obs && obs.cuts ? obs.cuts.filter((t) => t >= obs.startT && t <= obs.maxT) : [];
    const measured = Boolean(obs && !obs.tainted && span >= 4 && cutsInSpan.length >= 1);
    const pace = measured
      ? Math.max(0.5, Math.min(12, Math.round((span / (cutsInSpan.length + 1)) * 10) / 10))
      : (dur <= 20 ? 2.0 : dur <= 65 ? 2.5 : 3.0);
    const firstCut = measured ? cutsInSpan.find((t) => t > 0.6) : undefined;
    const hEnd = Math.round(Math.min(4, Math.max(1.5, firstCut !== undefined && firstCut <= 4 ? firstCut : Math.min(3, dur * 0.12))) * 10) / 10;
    const closeStart = Math.max(hEnd + 2, Math.round(dur * 0.85));
    const text = String(item.caption || '') + ' ' + String(item.transcript || '').slice(0, 200);
    const reQ = /\?|¿|cómo|como|por qué|por que|nadie|error|truco|secreto|nunca|deja de|why|how|secret|mistake/i;
    const reList = /\b(\d+)\s*(cosas|formas|trucos|pasos|razones|tips|things|ways|steps)\b/i;
    const hookType = core ? core.hookOf(text) : reList.test(text) ? 'Lista numerada / promesa concreta' : reQ.test(text) ? 'Curiosidad / contra-intuición directa' : 'Afirmación directa con contexto inmediato';

    // Storyboard por tramos: usa los cortes reales observados si los hay; si no, tramos al ritmo estimado.
    let bounds = [];
    if (measured) {
      bounds = [0].concat(cutsInSpan.filter((t) => t > 0.4 && t < dur - 0.4));
      if (bounds.length > 8) { const step = bounds.length / 8; bounds = Array.from({ length: 8 }, (_, i) => bounds[Math.floor(i * step)]); }
    } else {
      const segLen = Math.max(pace * 2, (closeStart - hEnd) / 4);
      bounds = [0, hEnd];
      for (let t = hEnd + segLen; t < closeStart - 0.5; t += segLen) bounds.push(Math.round(t * 10) / 10);
      bounds.push(closeStart);
    }
    const storyboard = bounds.map((start, i) => {
      const end = i + 1 < bounds.length ? bounds[i + 1] : dur;
      const isHook = i === 0, isClose = i === bounds.length - 1 && bounds.length > 2;
      return {
        scene: i + 1,
        timeRange: Math.round(start * 10) / 10 + 's-' + Math.round(end * 10) / 10 + 's',
        shot: isHook ? 'Plano principal + texto clave en pantalla' : isClose ? 'Remate visual + cierre limpio' : (i % 2 ? 'Cambio de plano / detalle' : 'Plano de apoyo o reacción'),
        action: isHook ? 'Abrir directo con el gancho (' + hookType.toLowerCase() + ')' : isClose ? 'Concluir con la idea principal o la llamada a la acción' : 'Desarrollar un punto por tramo, corte cada ~' + pace + 's',
        purpose: isHook ? 'Retener los primeros segundos' : isClose ? 'Consolidar recuerdo y compartidos' : 'Mantener el ritmo y la retención'
      };
    });
    return {
      hookType,
      structure: 'Gancho (0-' + hEnd + 's) -> Desarrollo en ' + Math.max(1, storyboard.length - 2) + ' tramos -> Remate (' + closeStart + 's-' + dur + 's)',
      cutPaceSec: pace,
      cutsMeasured: measured,
      cutsObserved: cutsInSpan.length,
      observedSec: Math.round(span),
      whyItWorks: 'Apertura rápida (' + hookType.toLowerCase() + ') en ' + hEnd + 's, cortes ' + (measured ? 'medidos' : 'estimados') + ' cada ~' + pace + 's y una sola idea central por tramo hasta el remate.',
      storyboard,
      transcript: String(item.transcript || ''),
      extractedAt: Date.now()
    };
  }

  function syncBus() {
    const refs = readJ(LIB_K, []).filter((x) => Boolean(x.useAsReference) && Boolean(x.dna));
    const out = {
      references: refs,
      formulaSummary: refs.map((r) => ({ id: r.id, author: r.author, platform: r.platform, url: r.url || '', hookType: r.dna.hookType, structure: r.dna.structure, cutPaceSec: r.dna.cutPaceSec, whyItWorks: r.dna.whyItWorks, storyboard: r.dna.storyboard, transcript: r.dna.transcript || '', views: r.views || 0, outlierRatio: r.outlierRatio || 0, hashtags: r.hashtags || [], audio: r.audio || '' })),
      updatedAt: Date.now()
    };
    writeJ(BUS_K, out);
    emit('vf:formula-references-updated', out);
    return out;
  }

  // Transcripción opcional: el audio capturado se envía al adaptador (mundo ISOLATED), que llama a Groq
  // (whisper-large-v3-turbo) con vf_groq_api_key o, si no hay clave, al Whisper del Gateway.
  const pendingTx = new Map();
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.source !== 'VF_RADAR_V9_ISO' || d.type !== 'VF_RADAR_V9_TRANSCRIBE_RESULT') return;
    const p = pendingTx.get(d.reqId);
    if (p) { pendingTx.delete(d.reqId); p({ text: String(d.text || ''), provider: String(d.provider || ''), error: d.error ? String(d.error) : '' }); }
  });

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '');
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  async function transcribeBlob(blob) {
    if (!blob || blob.size < 2000) return { text: '', error: 'Audio demasiado corto' };
    if (blob.size > 14 * 1024 * 1024) return { text: '', error: 'Audio demasiado largo' };
    const audioBase64 = await blobToBase64(blob);
    const reqId = 'tx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    return new Promise((resolve) => {
      const to = setTimeout(() => { pendingTx.delete(reqId); resolve({ text: '', error: 'Sin respuesta del transcriptor' }); }, 90000);
      pendingTx.set(reqId, (r) => { clearTimeout(to); resolve(r); });
      window.postMessage({ source: 'VF_RADAR_V9_MAIN', type: 'VF_RADAR_V9_TRANSCRIBE', reqId, audioBase64, mimeType: blob.type || 'audio/webm', fileName: 'clip.webm' }, '*');
    });
  }

  async function learnDna(opts) {
    opts = opts || {};
    const usingWatch = Boolean(watch.video);
    const v = watch.video || activeVid();
    stopWatchTimer();
    const prev = typeof window.__VF_LIVE_FEED_RADAR__?.getLast === 'function' ? (() => { try { return window.__VF_LIVE_FEED_RADAR__.getLast(); } catch (_) { return null; } })() : null;
    const info = watch.info || (v ? describeBox(v, 0) : null);
    const plat = platOf(location.hostname, location.href);
    const author = (info && info.author) || (prev && prev.author && prev.author !== '@feed_video' ? prev.author : '@' + plat.toLowerCase() + '_clip');
    const item = {
      id: (info && info.key ? info.key : plat + ':' + hash(location.href)) + ':' + Date.now().toString(36),
      platform: plat,
      author,
      url: (info && info.link) || location.href,
      durationSec: v && Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) : Number((prev && prev.durationSec) || 24),
      currentTimeSec: v && Number.isFinite(v.currentTime) ? Math.round(v.currentTime) : 0,
      caption: (info && info.caption) || (prev && prev.caption) || '',
      views: (info && info.views) || 0,
      useAsReference: true,
      refUpdatedAt: Date.now(),
      transcript: '',
      dna: null,
      createdAt: Date.now()
    };
    const real = mediaIx && info ? mediaIx.media[info.key] : null;
    if (real) {
      const sc = core.scoreMedia(mediaIx, real, Date.now());
      Object.assign(item, {
        author: real.author || item.author, url: real.url || item.url, caption: real.caption || item.caption,
        views: real.views || item.views, likes: real.likes || 0, comments: real.comments || 0, takenAt: real.takenAt || 0,
        durationSec: real.durationSec || item.durationSec, hashtags: real.hashtags || [], audio: real.audio || '',
        outlierScore: sc.score, outlierRatio: sc.ratio, outlierBasis: sc.basis, dataSource: real.source || 'pantalla'
      });
    }
    const obs = usingWatch ? { startT: watch.startT, maxT: watch.maxT, cuts: watch.cuts.slice(), tainted: watch.tainted } : null;
    const audio = await stopAudioCapture();
    if (audio && (opts.transcribe !== false)) {
      ui.status = 'Transcribiendo audio con Groq (whisper-large-v3-turbo)…'; render();
      const tx = await transcribeBlob(audio);
      item.transcript = tx.text;
      ui.status = tx.text ? 'Transcripción lista (' + (tx.provider || 'Groq') + ').' : 'Sin transcripción: ' + (tx.error || 'no disponible') + '.';
    }
    if (opts.learnDna !== false) item.dna = dnaOf(item, obs);
    const lib = readJ(LIB_K, []); lib.unshift(item); writeJ(LIB_K, lib.slice(0, MAX_LIB));
    watch.video = null; watch.info = null;
    syncBus();
    const res = { item, library: readJ(LIB_K, []), summary: scanFeed() };
    ui.lastItem = item;
    ui.status = (ui.status && ui.status.indexOf('Transcrip') === 0 ? ui.status + ' ' : '') + 'ADN aprendido y marcado como referencia ✓.';
    emit('vf:deep-clip-analyzed', res);
    render();
    return res;
  }

  // Compatibilidad con v9 anterior: inspectClip({ learnDna, transcribe })
  async function inspectClip(opts) {
    opts = opts || {};
    if (!watch.video && opts.transcribe) { watchActiveClip({ transcribe: true }); await new Promise((r) => setTimeout(r, 6000)); }
    return learnDna(opts);
  }

  function setReference(id, checked) {
    const next = readJ(LIB_K, []).map((it) => it.id !== id ? it : { ...it, useAsReference: Boolean(checked), refUpdatedAt: Date.now(), dna: (Boolean(checked) && !it.dna) ? dnaOf(it, null) : it.dna });
    writeJ(LIB_K, next); syncBus(); render(); return next;
  }

  function removeClip(id) {
    const next = readJ(LIB_K, []).filter((it) => it.id !== id);
    writeJ(LIB_K, next);
    const removed = readJ(REMOVED_K, []); removed.push(id); writeJ(REMOVED_K, removed.slice(-200));
    syncBus(); render(); return next;
  }

  function clearLibrary() {
    writeJ(LIB_K, []); writeJ(REMOVED_K, []); writeJ(CLEAR_K, Date.now());
    ui.lastItem = null;
    syncBus(); emit('vf:radar-v9-clear', { at: Date.now() }); render(); return [];
  }

  // ---------------------------------------------------------------- interfaz (sin innerHTML: compatible con Trusted Types de YouTube)
  const ui = Object.assign({ open: false, deep: true, transcribe: false, status: '', lastItem: null }, readJ(UI_K, {}) || {});
  ui.status = ''; ui.lastItem = null;
  if (readJ(UI_K, null) === null) { try { ui.transcribe = Boolean((localStorage.getItem('vf_groq_api_key') || '').trim()); } catch (_) {} }
  const saveUi = () => writeJ(UI_K, { open: ui.open, deep: ui.deep, transcribe: ui.transcribe });

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (k === 'text') n.textContent = v;
      else if (k === 'on') for (const ev of Object.keys(v)) n.addEventListener(ev, v[ev]);
      else if (k === 'className') n.className = v;
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : String(v));
    }
    (children || []).forEach((c) => { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  function ensureStyle() {
    if (document.getElementById('vf-radar-v9-style')) return;
    const s = document.createElement('style');
    s.id = 'vf-radar-v9-style';
    s.textContent = [
      '#vf-radar-v9-root{position:fixed;left:14px;bottom:14px;z-index:2147483644;font:12px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;color:#e5e7eb}',
      '#vf-radar-v9-root *{box-sizing:border-box}',
      '#vf-radar-v9-root .v9tab{background:#141724;border:1px solid #6d5bd0;color:#ede9fe;border-radius:999px;padding:6px 12px;cursor:pointer;font-weight:600;box-shadow:0 6px 18px rgba(0,0,0,.45)}',
      '#vf-radar-v9-root .v9panel{width:350px;max-height:72vh;overflow:auto;background:#0f1220;border:1px solid #3b3561;border-radius:12px;padding:10px;box-shadow:0 10px 30px rgba(0,0,0,.55)}',
      '#vf-radar-v9-root .v9head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px}',
      '#vf-radar-v9-root h4{margin:10px 0 4px;font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#a5b4fc}',
      '#vf-radar-v9-root button.v9b{background:#2a2550;border:1px solid #6d5bd0;color:#ede9fe;border-radius:7px;padding:5px 8px;cursor:pointer;font-weight:600;font-size:11px}',
      '#vf-radar-v9-root button.v9b:hover{background:#3a3370}',
      '#vf-radar-v9-root button.v9x{background:transparent;border:0;color:#9ca3af;cursor:pointer;font-size:14px}',
      '#vf-radar-v9-root table{width:100%;border-collapse:collapse}',
      '#vf-radar-v9-root td,#vf-radar-v9-root th{padding:2px 4px;text-align:left;border-bottom:1px solid #1f2340}',
      '#vf-radar-v9-root .v9muted{color:#9ca3af}',
      '#vf-radar-v9-root .v9chip{display:inline-block;background:#1e1b3a;border:1px solid #3b3561;border-radius:999px;padding:1px 7px;margin:2px;font-size:11px}',
      '#vf-radar-v9-root .v9item{border:1px solid #262a48;border-radius:8px;padding:6px;margin:4px 0}',
      '#vf-radar-v9-root .v9row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
      '#vf-radar-v9-root .v9status{margin-top:6px;color:#c4b5fd}',
      '#vf-radar-v9-root label{cursor:pointer}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  let root = null, liveNode = null, renderQueued = false;

  function renderLive() {
    if (!liveNode) return;
    const v = watch.video || activeVid();
    const dur = v && Number.isFinite(v.duration) ? v.duration : 0;
    const cur = v && Number.isFinite(v.currentTime) ? v.currentTime : 0;
    liveNode.textContent = v
      ? 'Duración ' + fmtSec(dur) + ' · Tiempo actual ' + fmtSec(cur) + (watch.video ? ' · cortes vistos: ' + (watch.tainted ? 'no medibles' : watch.cuts.length) : '')
      : 'Sin vídeo visible en pantalla';
  }

  function render() {
    if (renderQueued) return;
    renderQueued = true;
    setTimeout(() => { renderQueued = false; renderNow(); }, 30);
  }

  function renderNow() {
    if (!document.body) return;
    ensureStyle();
    if (!root || !document.body.contains(root)) { root = el('div', { id: 'vf-radar-v9-root' }); document.body.appendChild(root); }
    while (root.firstChild) root.removeChild(root.firstChild);
    const bus = readJ(BUS_K, { references: [] });
    const refCount = (bus.references || []).length;
    if (!ui.open) {
      liveNode = null;
      root.appendChild(el('button', { className: 'v9tab', type: 'button', title: 'Radar y ADN Viral (v9)', on: { click: () => { ui.open = true; saveUi(); scanFeed(); render(); } } }, ['📡 Radar v9 · ' + refCount + ' ref' + (refCount === 1 ? '' : 's')]));
      return;
    }
    const scan = readJ(SCAN_K, null) || scanFeed();
    const lib = readJ(LIB_K, []);
    const sync = readJ(SYNC_K, null);
    const panel = el('div', { className: 'v9panel' });
    panel.appendChild(el('div', { className: 'v9head' }, [
      el('strong', { text: 'Radar y ADN Viral (v9)' }),
      el('button', { className: 'v9x', type: 'button', title: 'Minimizar', on: { click: () => { ui.open = false; saveUi(); render(); } } }, ['✕'])
    ]));
    const deepCb = el('input', { type: 'checkbox', on: { change: (e) => { ui.deep = e.target.checked; saveUi(); render(); } } }); deepCb.checked = ui.deep;
    panel.appendChild(el('label', { className: 'v9row' }, [deepCb, 'Profundo: ver clips + ADN']));

    // Contadores
    panel.appendChild(el('h4', { text: 'Contadores en vivo' }));
    const tbody = el('tbody');
    for (const p of PLATS) {
      const c = (scan.counters && scan.counters[p]) || { seen: 0, intercepted: 0 };
      tbody.appendChild(el('tr', null, [el('td', { text: p }), el('td', { text: String(c.seen) }), el('td', { text: String(c.intercepted) })]));
    }
    panel.appendChild(el('table', null, [el('thead', null, [el('tr', null, [el('th', { text: 'Plataforma' }), el('th', { text: 'Vistos' }), el('th', { text: 'Interceptados' })])]), tbody]));
    panel.appendChild(el('div', { className: 'v9row', style: 'margin-top:4px' }, [el('button', { className: 'v9b', type: 'button', on: { click: () => { resetCounters(); render(); } } }, ['Reiniciar contadores'])]));

    // Clip activo
    panel.appendChild(el('h4', { text: 'Clip activo' }));
    liveNode = el('div', { className: 'v9muted' });
    panel.appendChild(liveNode);
    renderLive();
    const txCb = el('input', { type: 'checkbox', on: { change: (e) => { ui.transcribe = e.target.checked; saveUi(); } } }); txCb.checked = ui.transcribe;
    panel.appendChild(el('div', { className: 'v9row', style: 'margin-top:4px' }, [
      el('button', { className: 'v9b', type: 'button', disabled: !ui.deep, on: { click: () => watchActiveClip() } }, ['👁 Ver video en pantalla']),
      el('button', { className: 'v9b', type: 'button', disabled: !ui.deep, on: { click: () => { void learnDna(); } } }, ['🧬 Aprender ADN'])
    ]));
    panel.appendChild(el('label', { className: 'v9row', style: 'margin-top:4px' }, [txCb, 'Transcribir audio (Groq whisper-large-v3-turbo, opcional)']));
    if (ui.status) panel.appendChild(el('div', { className: 'v9status', text: ui.status }));

    const last = ui.lastItem || lib[0];
    if (last && last.dna) {
      const d = last.dna;
      panel.appendChild(el('h4', { text: 'ADN · ' + (last.author || '') + ' (' + last.platform + ')' }));
      panel.appendChild(el('div', null, [el('b', { text: 'Gancho: ' }), d.hookType || '']));
      panel.appendChild(el('div', null, [el('b', { text: 'Estructura: ' }), d.structure || '']));
      panel.appendChild(el('div', null, [el('b', { text: 'Ritmo de cortes: ' }), '~' + d.cutPaceSec + 's/corte ' + (d.cutsMeasured ? '(medido, ' + d.cutsObserved + ' cortes en ' + d.observedSec + 's)' : '(estimado)')]));
      panel.appendChild(el('div', null, [el('b', { text: 'Por qué funciona: ' }), d.whyItWorks || '']));
      const sb = el('ol', { style: 'margin:4px 0 0 16px;padding:0' });
      (d.storyboard || []).forEach((s) => sb.appendChild(el('li', null, [el('b', { text: s.timeRange + ' ' }), s.shot + ' — ' + s.action])));
      panel.appendChild(sb);
      if (d.transcript) panel.appendChild(el('div', { className: 'v9muted', style: 'margin-top:4px' }, ['Transcripción: “' + d.transcript.slice(0, 280) + (d.transcript.length > 280 ? '…' : '') + '”']));
    }

    // Top outliers / audios / hashtags
    panel.appendChild(el('h4', { text: 'Rinden por encima de lo normal' }));
    if (scan.version === 10) panel.appendChild(el('div', { className: 'v9muted', text: (scan.withRealData ? scan.withRealData + ' vídeos con datos reales de la red' : 'Aún sin datos de la red: se usa lo que se ve en pantalla') + ' · cada vídeo cuenta una vez' }));
    const outs = (scan.topOutliers || []).slice(0, 5);
    if (!outs.length) panel.appendChild(el('div', { className: 'v9muted', text: 'Aún sin clips interceptados.' }));
    outs.forEach((o) => panel.appendChild(el('div', null, [el('b', { text: o.author + ' ' }), el('span', { className: 'v9muted', text: (o.views ? fmtNum(o.views) + ' vistas · ' : '') + (o.ratio ? '×' + o.ratio + ' lo normal (' + o.basis + ')' : 'puntuación ' + o.outlierScore) })])));
    panel.appendChild(el('h4', { text: 'Audios tendencia' }));
    const audWrap = el('div');
    (scan.trendingAudios || []).slice(0, 6).forEach((a) => audWrap.appendChild(el('span', { className: 'v9chip', title: 'Añádelo desde Instagram al publicar; no se descarga.', text: a.label + ' · ' + a.count + (a.authors > 1 ? ' vídeos de ' + a.authors + ' cuentas' : ' vídeo' + (a.count > 1 ? 's' : '')) })));
    panel.appendChild(audWrap);
    panel.appendChild(el('h4', { text: 'Hashtags' }));
    const tagWrap = el('div');
    (scan.hashtags || []).slice(0, 10).forEach((h) => tagWrap.appendChild(el('span', { className: 'v9chip', text: h.tag + ' · ' + h.count + (h.authors > 1 ? ' (' + h.authors + ' cuentas)' : '') })));
    if (!(scan.hashtags || []).length) tagWrap.appendChild(el('span', { className: 'v9muted', text: 'Sin hashtags detectados todavía.' }));
    panel.appendChild(tagWrap);

    // Biblioteca
    panel.appendChild(el('h4', { text: 'Biblioteca de virales (' + lib.length + ') · ✓ = referencia activa (' + refCount + ')' }));
    lib.slice(0, 15).forEach((it) => {
      const cb = el('input', { type: 'checkbox', title: 'Usar como referencia de fórmula', on: { change: (e) => setReference(it.id, e.target.checked) } }); cb.checked = Boolean(it.useAsReference);
      panel.appendChild(el('div', { className: 'v9item' }, [
        el('div', { className: 'v9row' }, [
          el('label', { className: 'v9row' }, [cb, '✓']),
          el('b', { text: it.author || '' }),
          el('span', { className: 'v9muted', text: it.platform + ' · ' + fmtSec(it.durationSec) + (it.dna ? ' · ~' + it.dna.cutPaceSec + 's/corte' : ' · sin ADN') + (it.dna && it.dna.transcript ? ' · con transcripción' : '') }),
          el('button', { className: 'v9x', type: 'button', title: 'Quitar de la biblioteca', on: { click: () => removeClip(it.id) } }, ['🗑'])
        ]),
        it.dna ? el('div', { className: 'v9muted', text: it.dna.hookType + ' · ' + it.dna.structure }) : null
      ]));
    });
    panel.appendChild(el('div', { className: 'v9row', style: 'margin-top:6px' }, [
      el('button', { className: 'v9b', type: 'button', on: { click: () => { if (confirm('¿Vaciar la biblioteca del Radar v9 (también en el Gateway)?')) clearLibrary(); } } }, ['Limpiar biblioteca']),
      el('button', { className: 'v9b', type: 'button', on: { click: () => emit('vf:radar-v9-sync-request', { at: Date.now() }) } }, ['Sincronizar con Gateway'])
    ]));
    panel.appendChild(el('div', { className: 'v9muted', style: 'margin-top:6px' }, [
      sync ? (sync.ok ? 'Gateway :8787 ✓ sincronizado ' + new Date(sync.syncedAt).toLocaleTimeString() : 'Gateway :8787 sin sincronizar: ' + (sync.error || '')) : 'Gateway :8787: pendiente de primera sincronización'
    ]));
    root.appendChild(panel);
  }

  // Bucle ligero: escanea el feed cada 5 s con la pestaña visible y el modo profundo activo.
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !ui.deep) return;
    scanFeed();
    if (ui.open && !watch.video) render();
  }, 5000);
  setInterval(() => { if (ui.open) renderLive(); }, 1000);
  window.addEventListener('vf:radar-v9-gateway-synced', () => render());

  const boot = () => { try { scanFeed(); } catch (_) {} renderNow(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();

  window.__VF_LIVE_FEED_RADAR__ = {
    ...(window.__VF_LIVE_FEED_RADAR__ || {}),
    scanFeed,
    resetCounters,
    watchActiveClip,
    learnDna,
    inspectClip,
    setReference,
    removeClip,
    clearLibrary,
    getLibrary: () => readJ(LIB_K, []),
    getFormulaReferences: () => readJ(BUS_K, { references: [], formulaSummary: [] }),
    openDeepPanel: () => { ui.open = true; saveUi(); render(); },
    version: 'v9.1'
  };
})();
