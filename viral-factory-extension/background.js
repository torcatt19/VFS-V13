'use strict';

// =============================================================================
// Viral Factory Studio MV3 — Background Service Worker (Authenticated Gateway Client)
// Handles Gateway (:8787) API calls, Web Studio (:5173/:3000) probing/fallback,
// and real-time feed <-> embedded Web Studio state synchronization.
// =============================================================================

const STORAGE_KEYS = {
  GATEWAY_CONFIG: 'vf_gateway_config',
  GATEWAY_STATUS: 'vf_gateway_status',
  LAST_CAPTURE: 'vf_last_capture',
  SYNC_STATE: 'vf_sync_state'
};

const DEFAULT_STUDIO_FALLBACK_URLS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173'
];

// Sin token por defecto: el antiguo token fijo quedó expuesto. El token se configura en Ajustes (LICENSE_TOKENS del .env).
const DEFAULT_LOCAL_LICENSE_TOKEN = '';
const RETIRED_LICENSE_TOKENS = new Set(['vf_dev_local_token', 'Ant.1998']);

/** Limpia el token pegado: quita «Bearer », comillas y espacios; de «token:plan:créditos» se queda con el token. */
function normalizeLicenseToken(raw) {
  let t = String(raw == null ? '' : raw).trim().replace(/^bearer\s+/i, '').replace(/^["']|["']$/g, '').trim();
  t = t.replace(/^LICENSE_TOKENS\s*=\s*/i, '');
  t = t.split(',')[0].split(':')[0].trim();
  return /\s/.test(t) ? '' : t;
}

const DEFAULT_GATEWAY_CONFIG = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:8787',
  studioWebUrl: 'http://localhost:3000',
  studioFallbackUrls: [...DEFAULT_STUDIO_FALLBACK_URLS],
  licenseToken: DEFAULT_LOCAL_LICENSE_TOKEN,
  fallbackToLocal: true,
  autoSyncFeed: false,
  pollIntervalMin: 5
};

const DEFAULT_GATEWAY_STATUS = {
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

const DEFAULT_SYNC_STATE = {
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

const HEALTH_ALARM_NAME = 'vf_gateway_health_poll';

// -----------------------------------------------------------------------------
// Pure Security, URL Resolution & Serialization Helpers (exported for tests)
// -----------------------------------------------------------------------------

function validateGatewayBaseUrl(rawUrl) {
  let trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('La URL del API Gateway no puede estar vacía.');
  }
  // «localhost:8787» o «127.0.0.1:8787» sin http:// → se completa (solo para direcciones locales).
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(trimmed)) trimmed = `http://${trimmed}`;
  if (!/[:/]/.test(trimmed) && !/\.[a-z]{2,}$/i.test(trimmed)) {
    throw new Error('Eso parece un token, no una dirección. En «URL del API Gateway» va http://127.0.0.1:8787 y el token va en «Token de licencia».');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error('URL del API Gateway inválida. Ejemplo: https://api.tudominio.com o http://127.0.0.1:8787');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalDev = host === 'localhost' || host === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalDev)) {
    throw new Error('El API Gateway debe usar HTTPS (o http://localhost / http://127.0.0.1 en desarrollo local).');
  }
  if (parsed.username || parsed.password) {
    throw new Error('No incluyas credenciales dentro de la URL del API Gateway.');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function isGatewayApiUrl(rawUrl, gatewayBaseUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    if (port === '8787') return true;
    if (gatewayBaseUrl) {
      const gw = new URL(String(gatewayBaseUrl).trim());
      if (parsed.origin === gw.origin) return true;
    }
  } catch (_) {}
  return false;
}

function sanitizeStudioWebUrl(rawUrl, gatewayBaseUrl) {
  try {
    const normalized = validateGatewayBaseUrl(rawUrl);
    if (isGatewayApiUrl(normalized, gatewayBaseUrl)) {
      return DEFAULT_GATEWAY_CONFIG.studioWebUrl;
    }
    return normalized;
  } catch (_) {
    return DEFAULT_GATEWAY_CONFIG.studioWebUrl;
  }
}

function buildGatewayEndpointUrl(baseUrl, path, query) {
  const cleanBase = validateGatewayBaseUrl(baseUrl);
  const cleanPath = String(path || '').trim();
  if (!cleanPath.startsWith('/v1/') || cleanPath.includes('..') || /[\r\n]/.test(cleanPath)) {
    throw new Error('Ruta del API Gateway inválida. Debe comenzar por /v1/.');
  }
  const baseObj = new URL(cleanBase + '/');
  const fullPath = (baseObj.pathname.replace(/\/+$/, '') + cleanPath).replace(/\/{2,}/g, '/');
  const target = new URL(fullPath, baseObj.origin);
  if (target.origin !== baseObj.origin) {
    throw new Error('Cambio de origen bloqueado en llamada al Gateway.');
  }
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        target.searchParams.set(String(k), String(v));
      }
    }
  }
  return target.toString();
}

function buildStudioFallbackCandidates(preferredUrl, extraFallbacks, gatewayBaseUrl) {
  const rawList = [
    preferredUrl,
    ...(Array.isArray(extraFallbacks) ? extraFallbacks : []),
    ...DEFAULT_STUDIO_FALLBACK_URLS
  ];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'string') continue;
    try {
      const normalized = validateGatewayBaseUrl(item);
      if (isGatewayApiUrl(normalized, gatewayBaseUrl)) continue;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    } catch (_) {}
  }
  return out.length ? out : [DEFAULT_GATEWAY_CONFIG.studioWebUrl];
}

function buildEmbeddedStudioUrl(studioBaseUrl, opts = {}) {
  const cleanBase = sanitizeStudioWebUrl(studioBaseUrl || DEFAULT_GATEWAY_CONFIG.studioWebUrl, opts.gatewayUrl);
  const target = new URL(cleanBase + '/');
  if (opts.embedded !== false) {
    target.searchParams.set('embedded', '1');
  }
  if (opts.surface) {
    target.searchParams.set('surface', String(opts.surface));
  }
  if (opts.gatewayUrl) {
    try {
      target.searchParams.set('gateway', validateGatewayBaseUrl(opts.gatewayUrl));
    } catch (_) {}
  }
  if (typeof opts.radarUrl === 'string' && /^https?:\/\//i.test(opts.radarUrl.trim())) {
    target.searchParams.set('radar', opts.radarUrl.trim());
    if (opts.radarKind === 'channel' || opts.radarKind === 'video') {
      target.searchParams.set('kind', opts.radarKind);
    }
  }
  if (opts.syncNonce) {
    target.searchParams.set('sync', String(opts.syncNonce));
  }
  return target.toString();
}

async function resolveStudioUrlWithProbe(preferredUrl, extraFallbacks, probeFn, gatewayBaseUrl) {
  const candidates = buildStudioFallbackCandidates(preferredUrl, extraFallbacks, gatewayBaseUrl);
  const configuredUrl = candidates[0];
  const checker =
    typeof probeFn === 'function'
      ? probeFn
      : async (candidateUrl) => {
          if (isGatewayApiUrl(candidateUrl, gatewayBaseUrl)) return false;
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3500);
          try {
            const res = await fetch(candidateUrl, {
              method: 'GET',
              cache: 'no-store',
              credentials: 'omit',
              signal: controller.signal
            });
            clearTimeout(timer);
            if (!res || !res.ok) return false;
            const ct = String(res.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('application/json')) return false;
            return true;
          } catch (_) {
            clearTimeout(timer);
            return false;
          }
        };

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const ok = await checker(candidate);
      if (ok) {
        return {
          reachable: true,
          resolvedUrl: candidate,
          configuredUrl,
          usedFallback: i > 0,
          candidates
        };
      }
    } catch (_) {}
  }

  return {
    reachable: false,
    resolvedUrl: configuredUrl,
    configuredUrl,
    usedFallback: false,
    candidates,
    error: `Web Studio no responde en ${candidates.slice(0, 2).join(' ni ')}.`
  };
}

function maskToken(token) {
  const t = String(token || '').trim();
  if (!t) return '';
  if (t.length <= 8) return '••••';
  return `${t.slice(0, 4)}••••${t.slice(-4)}`;
}

function sanitizeConfigForClient(cfg) {
  const merged = { ...DEFAULT_GATEWAY_CONFIG, ...(cfg || {}) };
  const token = String(merged.licenseToken || '').trim();
  const safeStudioUrl = sanitizeStudioWebUrl(merged.studioWebUrl, merged.baseUrl);
  return {
    enabled: Boolean(merged.enabled),
    baseUrl: merged.baseUrl,
    studioWebUrl: safeStudioUrl,
    studioFallbackUrls: buildStudioFallbackCandidates(safeStudioUrl, merged.studioFallbackUrls, merged.baseUrl),
    hasLicenseToken: token.length > 0,
    tokenHint: maskToken(token),
    fallbackToLocal: merged.fallbackToLocal !== false,
    autoSyncFeed: Boolean(merged.autoSyncFeed),
    pollIntervalMin: Number(merged.pollIntervalMin) || 5
  };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function validateExternalProxyUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (_) {
    throw new Error('URL externa inválida.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Esquema no permitido en solicitud externa: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function sanitizeLegacyHeaders(headers, stripBrowserHeaders) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || v === null) continue;
    const low = String(k).toLowerCase();
    if (
      stripBrowserHeaders &&
      (low === 'origin' || low === 'referer' || low === 'http-referer' || low === 'x-title' || low === 'cookie')
    ) {
      continue;
    }
    out[k] = String(v);
  }
  return out;
}

function classifyTabFeedUrl(rawUrl, rawTitle) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname;
    let platform = 'web';
    let kind = 'video';
    let supported = false;

    if (host.includes('youtubekids.com')) {
      platform = 'youtube_kids';
      supported = true;
    } else if (host.includes('youtube.com') || host === 'youtu.be') {
      platform = 'youtube';
      supported = true;
      const isVid = Boolean(parsed.searchParams.get('v')) || /^\/(shorts|live)\//.test(path) || host === 'youtu.be';
      const isChan = /^\/(@|channel\/|c\/|user\/)/.test(path);
      kind = isVid ? 'video' : isChan ? 'channel' : 'feed';
    } else if (host.includes('tiktok.com')) {
      platform = 'tiktok';
      supported = true;
      kind = /\/video\/\d+/.test(path) ? 'video' : /^\/@[^/]+\/?$/.test(path) ? 'channel' : 'feed';
    } else if (host.includes('instagram.com')) {
      platform = 'instagram';
      supported = true;
      kind = /^\/(reel|reels|p)\//.test(path) ? 'video' : 'channel';
    } else if (host.includes('facebook.com') || host === 'fb.watch') {
      platform = 'facebook';
      supported = true;
      kind = 'video';
    } else if (host.includes('vimeo.com') || host === 'x.com' || host.includes('reddit.com')) {
      platform = host.includes('vimeo') ? 'vimeo' : host === 'x.com' ? 'x' : 'reddit';
      supported = true;
      kind = 'video';
    }

    return {
      url: parsed.toString(),
      platform,
      kind,
      supported,
      title: String(rawTitle || '').replace(/\s*-\s*YouTube$/i, '').trim().slice(0, 200)
    };
  } catch (_) {
    return null;
  }
}

// -----------------------------------------------------------------------------
// Storage Helpers
// -----------------------------------------------------------------------------

function getLoopbackGatewayCandidates(baseUrl) {
  const clean = String(baseUrl || DEFAULT_GATEWAY_CONFIG.baseUrl).trim().replace(/\/+$/, '');
  const list = [clean];
  try {
    const parsed = new URL(clean);
    if (parsed.hostname === '127.0.0.1') {
      parsed.hostname = 'localhost';
      list.push(parsed.origin + parsed.pathname.replace(/\/+$/, ''));
    } else if (parsed.hostname === 'localhost') {
      parsed.hostname = '127.0.0.1';
      list.push(parsed.origin + parsed.pathname.replace(/\/+$/, ''));
    }
  } catch (_) {}
  return list;
}

async function readGatewayConfig() {
  const bag = await chrome.storage.local.get(STORAGE_KEYS.GATEWAY_CONFIG);
  const stored = bag[STORAGE_KEYS.GATEWAY_CONFIG] || {};
  const merged = { ...DEFAULT_GATEWAY_CONFIG, ...stored };
  merged.baseUrl = validateGatewayBaseUrl(merged.baseUrl || DEFAULT_GATEWAY_CONFIG.baseUrl);
  merged.studioWebUrl = sanitizeStudioWebUrl(merged.studioWebUrl, merged.baseUrl);
  merged.studioFallbackUrls = buildStudioFallbackCandidates(
    merged.studioWebUrl,
    merged.studioFallbackUrls,
    merged.baseUrl
  );
  const isLocalGw = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(String(merged.baseUrl || ''));
  const rawToken = normalizeLicenseToken(merged.licenseToken);
  // Un token retirado (el antiguo por defecto) cuenta como «sin token»: la extensión pide el nuevo en vez de dar 401.
  merged.licenseToken = rawToken && !RETIRED_LICENSE_TOKENS.has(rawToken) ? rawToken : DEFAULT_LOCAL_LICENSE_TOKEN;
  void isLocalGw;
  return merged;
}

async function writeGatewayConfig(nextCfg) {
  await chrome.storage.local.set({ [STORAGE_KEYS.GATEWAY_CONFIG]: nextCfg });
}

async function readGatewayStatus() {
  const bag = await chrome.storage.local.get(STORAGE_KEYS.GATEWAY_STATUS);
  return { ...DEFAULT_GATEWAY_STATUS, ...(bag[STORAGE_KEYS.GATEWAY_STATUS] || {}) };
}

async function writeGatewayStatus(status) {
  await chrome.storage.local.set({ [STORAGE_KEYS.GATEWAY_STATUS]: status });
  broadcastToAllTabs({ type: 'VF_ENGINE_STATUS_UPDATE', status });
}

async function readSyncState() {
  const bag = await chrome.storage.local.get(STORAGE_KEYS.SYNC_STATE);
  return { ...DEFAULT_SYNC_STATE, ...(bag[STORAGE_KEYS.SYNC_STATE] || {}) };
}

async function writeSyncState(patch) {
  const prev = await readSyncState();
  const next = {
    ...prev,
    ...(patch || {}),
    updatedAt: new Date().toISOString()
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.SYNC_STATE]: next });
  broadcastToAllTabs({ type: 'VF_SYNC_STATE_UPDATE', syncState: next });
  try {
    chrome.runtime.sendMessage({ type: 'VF_SYNC_STATE_UPDATE', syncState: next }).catch(() => {});
  } catch (_) {}
  return next;
}

async function broadcastToAllTabs(message) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || !/^https?:\/\//i.test(tab.url)) continue;
      chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  } catch (_) {}
}

// -----------------------------------------------------------------------------
// Authenticated Gateway HTTP Client
// -----------------------------------------------------------------------------

async function callGateway({ path, method = 'GET', query, body, idempotencyKey, responseType = 'json', timeout = 90000, requireAuth = true }) {
  const cfg = await readGatewayConfig();
  if (!cfg.enabled) {
    return { ok: false, status: 0, error: 'Modo API Gateway desactivado en ajustes.' };
  }

  let url;
  try {
    url = buildGatewayEndpointUrl(cfg.baseUrl, path, query);
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  }

  const token = String(cfg.licenseToken || '').trim();
  if (requireAuth && !token) {
    return { ok: false, status: 401, error: 'Configura tu token de licencia en ajustes de Viral Factory.' };
  }

  const headers = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (idempotencyKey && typeof idempotencyKey === 'string') {
    headers['Idempotency-Key'] = idempotencyKey.trim();
  }
  if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(Math.max(Number(timeout) || 90000, 3000), 180000));

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD' ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });
    clearTimeout(timer);

    const contentType = res.headers.get('content-type') || 'application/octet-stream';

    if (responseType === 'blob' || responseType === 'arraybuffer') {
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        let errMsg = `Gateway HTTP ${res.status}`;
        try {
          const parsedErr = JSON.parse(errTxt);
          if (parsedErr?.error) errMsg = parsedErr.error;
        } catch (_) {}
        return { ok: false, status: res.status, error: errMsg };
      }
      const ab = await res.arrayBuffer();
      return {
        ok: true,
        status: res.status,
        contentType,
        responseBase64: arrayBufferToBase64(ab)
      };
    }

    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
      parsed = { raw: rawText };
    }

    if (!res.ok || parsed?.ok === false) {
      return {
        ok: false,
        status: res.status,
        error: parsed?.error || `Gateway HTTP ${res.status}`,
        data: parsed
      };
    }

    if (typeof parsed?.creditsRemaining === 'number') {
      readGatewayStatus()
        .then((st) => {
          if (st.account && st.account.creditsRemaining !== parsed.creditsRemaining) {
            const nextSt = {
              ...st,
              account: {
                ...st.account,
                creditsRemaining: parsed.creditsRemaining,
                creditsUsed:
                  typeof st.account.creditsTotal === 'number'
                    ? Math.max(0, st.account.creditsTotal - parsed.creditsRemaining)
                    : st.account.creditsUsed
              }
            };
            return writeGatewayStatus(nextSt);
          }
        })
        .catch(() => {});
    }

    return {
      ok: true,
      status: res.status,
      data: parsed
    };
  } catch (err) {
    clearTimeout(timer);
    const msg = err?.name === 'AbortError'
      ? 'Tiempo de espera agotado al contactar el API Gateway.'
      : (err?.message || 'No se pudo conectar con el API Gateway.');
    return { ok: false, status: 0, error: msg };
  }
}

async function refreshGatewayHealthAndUsage() {
  const cfg = await readGatewayConfig();
  if (!cfg.enabled) {
    const disabledStatus = {
      ...DEFAULT_GATEWAY_STATUS,
      connected: false,
      checkedAt: new Date().toISOString(),
      lastError: 'Gateway desactivado (modo local)'
    };
    await writeGatewayStatus(disabledStatus);
    return disabledStatus;
  }

  let healthRes = await callGateway({
    path: '/v1/health',
    method: 'GET',
    timeout: 6000,
    requireAuth: false
  });

  // Loopback fallback (127.0.0.1 <-> localhost) on network error
  if (!healthRes.ok && healthRes.status === 0) {
    const candidates = getLoopbackGatewayCandidates(cfg.baseUrl);
    for (let i = 1; i < candidates.length; i++) {
      const altUrl = candidates[i];
      await writeGatewayConfig({ ...cfg, baseUrl: altUrl });
      const retry = await callGateway({
        path: '/v1/health',
        method: 'GET',
        timeout: 4500,
        requireAuth: false
      });
      if (retry.ok) {
        healthRes = retry;
        break;
      }
      // restore original baseUrl if fallback also failed
      await writeGatewayConfig(cfg);
    }
  }

  if (!healthRes.ok) {
    const failedStatus = {
      ...DEFAULT_GATEWAY_STATUS,
      connected: false,
      checkedAt: new Date().toISOString(),
      lastError: healthRes.error || 'Gateway sin respuesta (:8787). Inicia node dist/server.js.'
    };
    await writeGatewayStatus(failedStatus);
    return failedStatus;
  }

  const healthPayload = healthRes.data || {};
  let account = null;
  let authError = null;

  const currentCfg = await readGatewayConfig();
  if (String(currentCfg.licenseToken || '').trim()) {
    const usageRes = await callGateway({
      path: '/v1/account/usage',
      method: 'GET',
      timeout: 8000,
      requireAuth: true
    });
    if (usageRes.ok && usageRes.data?.account) {
      account = usageRes.data.account;
    } else if (!usageRes.ok) {
      authError =
        usageRes.status === 401
          ? `Token rechazado (401). Verifica LICENSE_TOKENS en .env o usa ${DEFAULT_LOCAL_LICENSE_TOKEN}.`
          : usageRes.error || 'Token inválido';
    }
  } else {
    authError = `Falta el token de licencia. Usa ${DEFAULT_LOCAL_LICENSE_TOKEN} o tu token de .env.`;
  }

  const nextStatus = {
    connected: true,
    checkedAt: new Date().toISOString(),
    lastError: authError,
    version: healthPayload.version || '2.1.0',
    engines: healthPayload.engines || DEFAULT_GATEWAY_STATUS.engines,
    account
  };
  await writeGatewayStatus(nextStatus);
  return nextStatus;
}

async function resolveAndStoreStudioUrl(forceProbe = true) {
  const cfg = await readGatewayConfig();
  const prevSync = await readSyncState();
  const safePrevUrl = sanitizeStudioWebUrl(prevSync.resolvedStudioUrl, cfg.baseUrl);
  if (!forceProbe && prevSync.studioReachable && prevSync.studioCheckedAt && !isGatewayApiUrl(prevSync.resolvedStudioUrl, cfg.baseUrl)) {
    const ageMs = Date.now() - Date.parse(prevSync.studioCheckedAt);
    if (Number.isFinite(ageMs) && ageMs < 8000) {
      return {
        ok: true,
        reachable: true,
        resolvedUrl: safePrevUrl,
        configuredUrl: cfg.studioWebUrl,
        usedFallback: Boolean(prevSync.studioUsedFallback),
        candidates: buildStudioFallbackCandidates(cfg.studioWebUrl, cfg.studioFallbackUrls, cfg.baseUrl)
      };
    }
  }

  const probe = await resolveStudioUrlWithProbe(cfg.studioWebUrl, cfg.studioFallbackUrls, null, cfg.baseUrl);
  await writeSyncState({
    resolvedStudioUrl: probe.resolvedUrl,
    studioReachable: probe.reachable,
    studioCheckedAt: new Date().toISOString(),
    studioUsedFallback: probe.usedFallback
  });
  return { ok: true, ...probe };
}

// -----------------------------------------------------------------------------
// Legacy MV3 CORS-Bypass Proxy (preserves 100% compatibility)
// -----------------------------------------------------------------------------

async function executeLegacyProxyRequest(opts) {
  let targetUrl;
  try {
    targetUrl = validateExternalProxyUrl(opts?.url);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const headers = sanitizeLegacyHeaders(opts?.headers, Boolean(opts?.stripBrowserHeaders));
  const method = String(opts?.method || 'GET').toUpperCase();
  const timeout = Math.min(Math.max(Number(opts?.timeout) || 90000, 3000), 180000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const res = await fetch(targetUrl, {
      method,
      headers,
      body: method !== 'GET' && method !== 'HEAD' ? opts?.data : undefined,
      credentials: opts?.anonymous === false ? 'include' : 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });
    clearTimeout(timer);

    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    if (opts?.responseType === 'blob' || opts?.responseType === 'arraybuffer') {
      const ab = await res.arrayBuffer();
      return {
        ok: true,
        status: res.status,
        contentType,
        responseText: '',
        responseBase64: arrayBufferToBase64(ab)
      };
    }

    const text = await res.text();
    return {
      ok: true,
      status: res.status,
      contentType,
      responseText: text
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Request timed out.' : (err?.message || 'Network error or blocked host.')
    };
  }
}

// -----------------------------------------------------------------------------
// Active Tab Dispatch Helpers
// -----------------------------------------------------------------------------

async function sendCommandToTab(tabId, detail) {
  let targetTabId = tabId;
  if (!targetTabId) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    targetTabId = active?.id;
  }
  if (!targetTabId) {
    return { ok: false, error: 'No se encontró una pestaña activa compatible.' };
  }
  try {
    await chrome.tabs.sendMessage(targetTabId, { type: 'VF_COMMAND', detail });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Abre YouTube, TikTok, Instagram o Facebook para usar Studio.' };
  }
}

// -----------------------------------------------------------------------------
// Chrome Extension Runtime Registration
// -----------------------------------------------------------------------------

if (typeof chrome !== 'undefined' && chrome.runtime) {
  chrome.runtime.onInstalled.addListener(async () => {
    const cfg = await readGatewayConfig();
    await writeGatewayConfig(cfg);
    if (chrome.alarms) {
      chrome.alarms.create(HEALTH_ALARM_NAME, { periodInMinutes: Math.max(1, Number(cfg.pollIntervalMin) || 5) });
    }
    refreshGatewayHealthAndUsage().catch(() => {});
    resolveAndStoreStudioUrl(true).catch(() => {});
  });

  if (chrome.alarms) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm?.name === HEALTH_ALARM_NAME) {
        refreshGatewayHealthAndUsage().catch(() => {});
      }
    });
  }

  if (chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(async ({ tabId }) => {
      try {
        const tab = await chrome.tabs.get(tabId);
        const feed = classifyTabFeedUrl(tab?.url, tab?.title);
        if (feed && feed.supported) {
          await writeSyncState({ activeFeed: { ...feed, tabId } });
        }
      } catch (_) {}
    });
  }

  if (chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
      if (!tab?.active) return;
      if (!changeInfo.url && !changeInfo.title) return;
      const feed = classifyTabFeedUrl(tab.url, tab.title);
      if (feed && feed.supported) {
        await writeSyncState({ activeFeed: { ...feed, tabId } });
      }
    });
  }

  if (chrome.commands) {
    chrome.commands.onCommand.addListener(async (command) => {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!active?.id) return;
      if (command === 'toggle-studio') {
        sendCommandToTab(active.id, { action: 'toggle' }).catch(() => {});
      } else if (command === 'quick-capture-url' && active.url) {
        const feed = classifyTabFeedUrl(active.url, active.title) || { url: active.url, kind: 'video', platform: 'web', title: active.title || '' };
        const syncState = await writeSyncState({
          activeFeed: { ...feed, tabId: active.id },
          activeRadarUrl: feed.url,
          activeRadarKind: feed.kind === 'channel' ? 'channel' : 'video',
          activeRadarTitle: feed.title,
          activeRadarPlatform: feed.platform,
          syncNonce: Date.now()
        });
        sendCommandToTab(active.id, {
          action: 'sync_studio_radar',
          url: syncState.activeRadarUrl,
          kind: syncState.activeRadarKind,
          title: syncState.activeRadarTitle,
          platform: syncState.activeRadarPlatform,
          syncNonce: syncState.syncNonce,
          openDrawer: true,
          source: 'shortcut'
        }).catch(() => {});
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!sender || sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: 'Origen no autorizado.' });
      return false;
    }
    if (!msg || typeof msg.type !== 'string') {
      sendResponse({ ok: false, error: 'Mensaje inválido.' });
      return false;
    }

    (async () => {
      switch (msg.type) {
        case 'VF_MV3_REQUEST':
          return executeLegacyProxyRequest(msg.options || {});

        // Solo la página propia de la extensión (popup/panel) puede pedir el token, para pasárselo al Studio que lleva
        // dentro (Chrome guarda los ajustes de ese Studio aparte de la pestaña :3000). Nunca a scripts de páginas web.
        case 'VF_STUDIO_FRAME_TOKEN': {
          const ownPage = typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('popup.html'));
          if (!ownPage) return { ok: false, error: 'Origen no autorizado.' };
          const cfg = await readGatewayConfig();
          return { ok: true, gatewayUrl: cfg.baseUrl, token: String(cfg.licenseToken || '') };
        }

        case 'VF_GATEWAY_GET_CONFIG': {
          const cfg = await readGatewayConfig();
          const status = await readGatewayStatus();
          const syncState = await readSyncState();
          return { ok: true, config: sanitizeConfigForClient(cfg), status, syncState };
        }

        case 'VF_GATEWAY_SET_CONFIG': {
          const prev = await readGatewayConfig();
          const patch = msg.patch || {};
          const next = { ...prev };
          if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
          if (typeof patch.fallbackToLocal === 'boolean') next.fallbackToLocal = patch.fallbackToLocal;
          if (typeof patch.autoSyncFeed === 'boolean') next.autoSyncFeed = patch.autoSyncFeed;
          if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim()) {
            next.baseUrl = validateGatewayBaseUrl(patch.baseUrl);
          }
          if (typeof patch.studioWebUrl === 'string' && patch.studioWebUrl.trim()) {
            const candidateStudio = validateGatewayBaseUrl(patch.studioWebUrl);
            if (isGatewayApiUrl(candidateStudio, next.baseUrl)) {
              return {
                ok: false,
                error: 'El puerto :8787 pertenece al API Gateway y no debe abrirse como Web Studio. Usa http://localhost:3000.'
              };
            }
            next.studioWebUrl = candidateStudio;
          }
          if (Array.isArray(patch.studioFallbackUrls)) {
            next.studioFallbackUrls = buildStudioFallbackCandidates(next.studioWebUrl, patch.studioFallbackUrls, next.baseUrl);
          } else {
            next.studioFallbackUrls = buildStudioFallbackCandidates(next.studioWebUrl, next.studioFallbackUrls, next.baseUrl);
          }
          if (typeof patch.licenseToken === 'string') {
            next.licenseToken = normalizeLicenseToken(patch.licenseToken);
          }
          await writeGatewayConfig(next);
          const [status, studioProbe] = await Promise.all([
            refreshGatewayHealthAndUsage(),
            resolveAndStoreStudioUrl(true)
          ]);
          const syncState = await readSyncState();
          return { ok: true, config: sanitizeConfigForClient(next), status, studioProbe, syncState };
        }

        case 'VF_RESOLVE_STUDIO_URL':
          return resolveAndStoreStudioUrl(msg.force !== false);

        case 'VF_GET_SYNC_STATE': {
          const [cfg, status, syncState] = await Promise.all([
            readGatewayConfig(),
            readGatewayStatus(),
            readSyncState()
          ]);
          return { ok: true, config: sanitizeConfigForClient(cfg), status, syncState };
        }

        case 'VF_SYNC_FEED_CONTEXT': {
          const ctx = msg.context || {};
          if (!ctx.url || !/^https?:\/\//i.test(String(ctx.url))) {
            return { ok: false, error: 'Contexto de feed inválido.' };
          }
          const normalized = {
            url: validateExternalProxyUrl(ctx.url),
            platform: String(ctx.platform || 'web'),
            kind: ctx.kind === 'channel' ? 'channel' : ctx.kind === 'feed' ? 'feed' : 'video',
            videoId: String(ctx.videoId || ''),
            channelHandle: String(ctx.channelHandle || ''),
            title: String(ctx.title || '').slice(0, 200),
            tabId: sender.tab?.id || msg.tabId || null,
            supported: true
          };
          const cfg = await readGatewayConfig();
          const patch = { activeFeed: normalized };
          if (cfg.autoSyncFeed && (normalized.kind === 'video' || normalized.kind === 'channel')) {
            patch.activeRadarUrl = normalized.url;
            patch.activeRadarKind = normalized.kind;
            patch.activeRadarTitle = normalized.title;
            patch.activeRadarPlatform = normalized.platform;
            patch.syncNonce = Date.now();
          }
          const syncState = await writeSyncState(patch);
          return { ok: true, syncState };
        }

        case 'VF_SYNC_RADAR_TO_STUDIO': {
          const rawUrl = String(msg.url || sender.tab?.url || '').trim();
          const validUrl = validateExternalProxyUrl(rawUrl);
          const kind = msg.kind === 'channel' ? 'channel' : 'video';
          const title = String(msg.title || '').slice(0, 200);
          const platform = String(msg.platform || 'web');
          const syncNonce = Date.now();
          const syncState = await writeSyncState({
            activeRadarUrl: validUrl,
            activeRadarKind: kind,
            activeRadarTitle: title,
            activeRadarPlatform: platform,
            syncNonce
          });
          await chrome.storage.local.set({
            [STORAGE_KEYS.LAST_CAPTURE]: {
              url: validUrl,
              kind,
              platform,
              title,
              capturedAt: new Date().toISOString()
            }
          });
          if (msg.openDrawer) {
            await sendCommandToTab(msg.tabId || sender.tab?.id, {
              action: 'sync_studio_radar',
              url: validUrl,
              kind,
              title,
              platform,
              syncNonce,
              openDrawer: true,
              source: msg.source || 'sync'
            }).catch(() => {});
          }
          return { ok: true, syncState };
        }

        case 'VF_GATEWAY_HEALTH': {
          const status = await refreshGatewayHealthAndUsage();
          return { ok: true, status };
        }

        case 'VF_GATEWAY_VALIDATE_PROVIDERS': {
          return callGateway({
            path: '/v1/health/providers',
            method: 'POST',
            body: msg.body || {},
            timeout: 30000,
            requireAuth: true
          });
        }

        case 'VF_GATEWAY_USAGE': {
          const res = await callGateway({ path: '/v1/account/usage', method: 'GET', timeout: 10000, requireAuth: true });
          if (res.ok && res.data?.account) {
            const st = await readGatewayStatus();
            await writeGatewayStatus({
              ...st,
              connected: true,
              checkedAt: new Date().toISOString(),
              lastError: null,
              engines: res.data.engines || st.engines,
              account: res.data.account
            });
          }
          return res;
        }

        case 'VF_GATEWAY_CALL':
          return callGateway({
            path: msg.path,
            method: msg.method || 'GET',
            query: msg.query,
            body: msg.body,
            idempotencyKey: msg.idempotencyKey,
            responseType: msg.responseType || 'json',
            timeout: msg.timeout || 90000,
            requireAuth: msg.requireAuth !== false
          });

        case 'VF_QUICK_CAPTURE': {
          const rawUrl = String(msg.url || sender.tab?.url || '').trim();
          const validUrl = validateExternalProxyUrl(rawUrl);
          const kind = msg.kind === 'channel' ? 'channel' : 'video';
          const platform = String(msg.platform || 'web');
          const title = String(msg.title || '').slice(0, 180);
          const syncNonce = Date.now();
          const captureRecord = {
            url: validUrl,
            kind,
            platform,
            title,
            capturedAt: new Date().toISOString()
          };
          await chrome.storage.local.set({ [STORAGE_KEYS.LAST_CAPTURE]: captureRecord });
          await writeSyncState({
            activeRadarUrl: validUrl,
            activeRadarKind: kind,
            activeRadarTitle: title,
            activeRadarPlatform: platform,
            syncNonce
          });
          return sendCommandToTab(msg.tabId || sender.tab?.id, {
            action: 'sync_studio_radar',
            url: captureRecord.url,
            kind: captureRecord.kind,
            platform: captureRecord.platform,
            title: captureRecord.title,
            syncNonce,
            openDrawer: true,
            autoAnalyze: msg.autoAnalyze !== false,
            source: msg.source || 'quick_capture'
          });
        }

        case 'VF_OPEN_WEB_STUDIO': {
          const cfg = await readGatewayConfig();
          const probe = await resolveAndStoreStudioUrl(false);
          const targetUrl = buildEmbeddedStudioUrl(probe.resolvedUrl || cfg.studioWebUrl, {
            embedded: false,
            gatewayUrl: cfg.baseUrl,
            radarUrl: msg.radarUrl,
            radarKind: msg.radarKind
          });
          if (chrome.tabs?.create) {
            await chrome.tabs.create({ url: targetUrl });
          }
          return { ok: true, url: targetUrl, reachable: probe.reachable };
        }

        case 'VF_DISPATCH_COMMAND':
          return sendCommandToTab(msg.tabId, msg.detail || {});

        default:
          return { ok: false, error: `Tipo de mensaje no soportado: ${msg.type}` };
      }
    })()
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Error interno en background.' }));

    return true;
  });
}

// Export pure helpers for Node automated tests without polluting Chrome globals
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    validateGatewayBaseUrl,
    isGatewayApiUrl,
    sanitizeStudioWebUrl,
    buildGatewayEndpointUrl,
    buildStudioFallbackCandidates,
    buildEmbeddedStudioUrl,
    resolveStudioUrlWithProbe,
    classifyTabFeedUrl,
    maskToken,
    normalizeLicenseToken,
    sanitizeConfigForClient,
    validateExternalProxyUrl,
    sanitizeLegacyHeaders,
    DEFAULT_LOCAL_LICENSE_TOKEN,
    DEFAULT_STUDIO_FALLBACK_URLS,
    DEFAULT_GATEWAY_CONFIG,
    DEFAULT_GATEWAY_STATUS,
    DEFAULT_SYNC_STATE
  };
}
