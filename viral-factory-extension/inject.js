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

  window.__VF_QUICK_CAPTURE__ = {
    getContext: () => classifyPageUrl(location.href, document.title || ''),
    captureCurrent: (kind) => triggerQuickCapture(location.href, kind || null, 'api'),
    classifyPageUrl
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    detectPlatformFromHost,
    classifyPageUrl,
    getRadarEndpointsForPlatform
  };
}
