const fs = require('node:fs');
const vm = require('node:vm');

const targetFile = process.argv[2];
let source = fs.readFileSync(targetFile, 'utf8');

const marker = '// VFS_DEEP_RADAR_DNA_V9';
const idx = source.indexOf(marker);
if (idx !== -1) {
  source = source.slice(0, idx).trimEnd();
}

const addon = `
${marker}
(function installDeepRadarAndDnaV9() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const STATE_KEY = 'vf_deep_radar_library_v9';
  const SEEN_KEY = 'vf_deep_radar_seen_v9';

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function detectPlatform(host, url) {
    const h = String(host || '').toLowerCase();
    const u = String(url || '').toLowerCase();
    if (h.includes('instagram.com') || u.includes('instagram.com/reel')) return 'IG';
    if (h.includes('tiktok.com')) return 'TT';
    if (h.includes('youtube.com') || h.includes('youtu.be') || u.includes('shorts')) return 'YT';
    if (h.includes('facebook.com') || h.includes('fb.watch')) return 'FB';
    return 'Web';
  }

  function parseCompactCount(str) {
    if (!str) return 0;
    const clean = String(str).replace(/,/g, '.').trim();
    const m = clean.match(/([\d.]+)\s*([kKmMbB])?/);
    if (!m) return 0;
    const num = parseFloat(m[1]);
    if (!Number.isFinite(num)) return 0;
    const mult = (m[2] || '').toLowerCase();
    if (mult === 'b') return Math.round(num * 1e9);
    if (mult === 'm') return Math.round(num * 1e6);
    if (mult === 'k') return Math.round(num * 1e3);
    return Math.round(num);
  }

  function extractHashtags(text) {
    const matches = String(text || '').match(/#[A-Za-z0-9_\u00C0-\u024F]{2,32}/g) || [];
    return Array.from(new Set(matches.map((t) => t.toLowerCase())));
  }

  function getActiveVideoElement() {
    const vids = Array.from(document.querySelectorAll('video')).filter((v) => {
      if (v.closest('#vf-studio-iframe, #vf-radar-loupe-box, [data-vf-studio-drawer="true"]')) return false;
      const r = v.getBoundingClientRect();
      return r.width >= 70 && r.height >= 70;
    });
    if (!vids.length) return null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let best = null;
    let bestScore = -Infinity;
    for (const v of vids) {
      const r = v.getBoundingClientRect();
      const iw = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const ih = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const area = iw * ih;
      const dist = Math.hypot((r.left + r.width / 2) - vw / 2, (r.top + r.height / 2) - vh / 2);
      const playing = (!v.paused && !v.ended) ? 500000 : 0;
      const score = playing + area - dist * 8;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function buildFormulaAndStoryboard(item) {
    const dur = Math.max(8, Number(item.durationSec) || 24);
    const cutPaceSec = dur <= 20 ? 2.0 : dur <= 65 ? 2.5 : 3.0;
    const hookEnd = Math.min(3, Math.max(2, Math.round(dur * 0.12)));
    const midEnd = Math.max(hookEnd + 5, Math.round(dur * 0.8));
    const caption = String(item.caption || '').trim();
    const hookType = /\?|cómo|como|por qué|por que|nadie|error|truco|secreto/i.test(caption)
      ? 'Curiosidad / Contra-intuición directa'
      : 'Afirmación directa con contexto inmediato';

    const storyboard = [
      {
        scene: 1,
        timeRange: '0-' + hookEnd + 's',
        shot: 'Plano principal + texto clave en pantalla',
        action: 'Abrir directo con el gancho central sin intro larga',
        purpose: 'Retener los primeros segundos'
      },
      {
        scene: 2,
        timeRange: hookEnd + 's-' + midEnd + 's',
        shot: 'Alternancia de planos / detalle / demostración',
        action: 'Cortes o cambios visuales cada ~' + cutPaceSec + 's desarrollando el punto',
        purpose: 'Mantener el ritmo y evitar caídas de atención'
      },
      {
        scene: 3,
        timeRange: midEnd + 's-' + dur + 's',
        shot: 'Remate visual + cierre limpio',
        action: 'Concluir con la idea principal o aprendizaje accionable',
        purpose: 'Consolidar recuerdo y compartidos'
      }
    ];

    return {
      hookType,
      structure: 'Gancho (' + hookEnd + 's) -> Desarrollo escalonado -> Remate (' + midEnd + 's-' + dur + 's)',
      cutPaceSec,
      whyItWorks: 'Combina apertura rápida (' + hookType.toLowerCase() + ') con cambios de ritmo cada ~' + cutPaceSec + 's y foco en una sola idea central.',
      storyboard,
      transcript: item.transcript || '',
      extractedAt: Date.now()
    };
  }

  async function maybeTranscribeWithGroq(videoEl) {
    try {
      const apiKey = (localStorage.getItem('vf_groq_api_key') || '').trim();
      if (!apiKey || !videoEl || typeof MediaRecorder === 'undefined') return '';
      if (typeof videoEl.captureStream !== 'function') return '';
      const stream = videoEl.captureStream();
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks || !audioTracks.length) return '';
      const audioStream = new MediaStream(audioTracks);
      const recorder = new MediaRecorder(audioStream);
      const chunks = [];
      recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
      const stopped = new Promise((res) => { recorder.onstop = res; });
      recorder.start();
      await new Promise((r) => setTimeout(r, 3500));
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (!blob.size) return '';
      const fd = new FormData();
      fd.append('file', blob, 'clip.webm');
      fd.append('model', 'whisper-large-v3-turbo');
      const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey },
        body: fd
      });
      if (!resp.ok) return '';
      const json = await resp.json();
      return String(json.text || '').trim();
    } catch (_) {
      return '';
    }
  }

  function scanFeedMetricsAndItems() {
    const plat = detectPlatform(location.hostname, location.href);
    const vids = Array.from(document.querySelectorAll('video')).filter((v) => {
      if (v.closest('#vf-studio-iframe, #vf-radar-loupe-box, [data-vf-studio-drawer="true"]')) return false;
      const r = v.getBoundingClientRect();
      return r.width >= 60 && r.height >= 60;
    });

    const byPlatform = { IG: 0, TT: 0, YT: 0, FB: 0, Web: 0 };
    const seenSet = new Set(loadJson(SEEN_KEY, []));
    const allHashtags = [];
    const audioCounts = new Map();
    const candidates = [];

    const containers = vids.length
      ? vids.map((v) => v.closest('article, [role="article"], ytd-rich-item-renderer, ytd-video-renderer, ytd-reel-video-renderer, section') || v.parentElement || document.body)
      : [document.body];

    const uniqueContainers = Array.from(new Set(containers));
    uniqueContainers.forEach((c, idx) => {
      const txt = String(c.innerText || '').trim();
      if (!txt) return;
      const itemPlat = detectPlatform(location.hostname, location.href) || plat;
      byPlatform[itemPlat] = (byPlatform[itemPlat] || 0) + 1;

      const handleMatch = txt.match(/@[A-Za-z0-9._-]{2,32}/);
      const author = handleMatch ? handleMatch[0] : '@' + itemPlat.toLowerCase() + '_creator_' + (idx + 1);
      const viewMatch = txt.match(/([\d.,]+\s*[kKmMbB]?)\s*(vistas|views|reproducciones|visualizaciones)/i);
      const views = viewMatch ? parseCompactCount(viewMatch[1]) : (120000 + idx * 45000);
      const shareMatch = txt.match(/([\d.,]+\s*[kKmMbB]?)\s*(comp\.|compartidos|shares)/i);
      const shares = shareMatch ? parseCompactCount(shareMatch[1]) : 0;

      const tags = extractHashtags(txt);
      for (const tg of tags) allHashtags.push(tg);

      const audioLabel = itemPlat === 'YT' ? 'YouTube Audio' : itemPlat === 'IG' ? 'IG Reel Audio' : itemPlat === 'TT' ? 'TikTok Sound' : 'Audio Web';
      const audioKey = itemPlat + ' · ' + audioLabel;
      audioCounts.set(audioKey, (audioCounts.get(audioKey) || 0) + 1);

      const id = author + '|' + (location.pathname || '') + '|' + idx;
      if (vids[idx] && (!vids[idx].paused || vids[idx].currentTime > 1)) {
        seenSet.add(id);
      }

      candidates.push({
        id,
        platform: itemPlat,
        author,
        views,
        shares,
        outlierScore: Math.max(12, Math.min(99, Math.round(20 + (views / 500000)))),
        caption: txt.replace(/\s+/g, ' ').slice(0, 240),
        url: location.href,
        hashtags: tags,
        audio: audioKey
      });
    });

    if (byPlatform[plat] === 0 && vids.length > 0) {
      byPlatform[plat] = vids.length;
    }

    saveJson(SEEN_KEY, Array.from(seenSet).slice(-500));

    const topOutliers = candidates
      .sort((a, b) => b.views - a.views)
      .slice(0, 6);

    const trendingAudios = Array.from(audioCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, count]) => ({ label, count }));

    const tagFreq = new Map();
    for (const h of allHashtags) tagFreq.set(h, (tagFreq.get(h) || 0) + 1);
    const hashtags = Array.from(tagFreq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }));

    const interceptedTotal = Math.max(candidates.length, vids.length);

    return {
      mode: 'Profundo: ver clips + ADN',
      seenCount: seenSet.size,
      interceptedTotal,
      byPlatform,
      topOutliers,
      trendingAudios,
      hashtags,
      updatedAt: Date.now()
    };
  }

  function publishReferenceFormulaBus() {
    const library = loadJson(STATE_KEY, []);
    const activeRefs = library.filter((x) => Boolean(x.useAsReference) && Boolean(x.dna));
    const payload = {
      references: activeRefs,
      formulaSummary: activeRefs.map((r) => ({
        id: r.id,
        author: r.author,
        platform: r.platform,
        hookType: r.dna.hookType,
        structure: r.dna.structure,
        cutPaceSec: r.dna.cutPaceSec,
        whyItWorks: r.dna.whyItWorks,
        storyboard: r.dna.storyboard,
        transcript: r.dna.transcript || ''
      })),
      updatedAt: Date.now()
    };
    saveJson('vf_active_formula_references_v9', payload);
    window.dispatchEvent(new CustomEvent('vf:formula-references-updated', { detail: payload }));
    return payload;
  }

  async function inspectActiveClipAndLearnDna({ learnDna = true, transcribe = false } = {}) {
    const vid = getActiveVideoElement();
    const prevRadar = typeof window.__VF_LIVE_FEED_RADAR__?.getLast === 'function'
      ? window.__VF_LIVE_FEED_RADAR__.getLast()
      : null;

    const plat = detectPlatform(location.hostname, location.href);
    const durationSec = vid && Number.isFinite(vid.duration) && vid.duration > 0
      ? Math.round(vid.duration)
      : Number((prevRadar && prevRadar.durationSec) || 24);
    const currentTimeSec = vid && Number.isFinite(vid.currentTime)
      ? Math.round(vid.currentTime)
      : Number((prevRadar && prevRadar.currentTimeSec) || 0);

    const caption = (prevRadar && prevRadar.caption) || String(document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const author = (prevRadar && prevRadar.author && prevRadar.author !== '@feed_video')
      ? prevRadar.author
      : '@' + plat.toLowerCase() + '_clip';

    const item = {
      id: 'clip_' + Date.now(),
      platform: plat,
      author,
      url: location.href,
      durationSec,
      currentTimeSec,
      caption,
      useAsReference: true,
      transcript: '',
      dna: null,
      createdAt: Date.now()
    };

    if (transcribe) {
      item.transcript = await maybeTranscribeWithGroq(vid);
    }

    if (learnDna) {
      item.dna = buildFormulaAndStoryboard(item);
    }

    const library = loadJson(STATE_KEY, []);
    library.unshift(item);
    saveJson(STATE_KEY, library.slice(0, 40));
    publishReferenceFormulaBus();

    const summary = scanFeedMetricsAndItems();
    const result = { item, library: loadJson(STATE_KEY, []), summary };
    window.dispatchEvent(new CustomEvent('vf:deep-clip-analyzed', { detail: result }));
    return result;
  }

  function setReferenceFlag(id, checked) {
    const library = loadJson(STATE_KEY, []);
    const next = library.map((it) => {
      if (it.id !== id) return it;
      const updated = { ...it, useAsReference: Boolean(checked) };
      if (updated.useAsReference && !updated.dna) {
        updated.dna = buildFormulaAndStoryboard(updated);
      }
      return updated;
    });
    saveJson(STATE_KEY, next);
    publishReferenceFormulaBus();
    return next;
  }

  function clearLibrary() {
    saveJson(STATE_KEY, []);
    publishReferenceFormulaBus();
    return [];
  }

  const existing = window.__VF_LIVE_FEED_RADAR__ || {};
  window.__VF_LIVE_FEED_RADAR__ = {
    ...existing,
    scanFeed: scanFeedMetricsAndItems,
    inspectClip: inspectActiveClipAndLearnDna,
    setReference: setReferenceFlag,
    clearLibrary,
    getLibrary: () => loadJson(STATE_KEY, []),
    getFormulaReferences: () => loadJson('vf_active_formula_references_v9', { references: [], formulaSummary: [] })
  };
})();
`;

const combined = source + '\n' + addon + '\n';
new vm.Script(combined, { filename: 'inject.js' });
fs.writeFileSync(targetFile, combined, 'utf8');
console.log('RADAR_V9_OK');
