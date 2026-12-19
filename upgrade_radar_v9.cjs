const fs = require('node:fs'), vm = require('node:vm');
const p = process.argv[2], m = '// VFS_DEEP_RADAR_DNA_V9';
let src = fs.readFileSync(p, 'utf8');
const at = src.indexOf(m);
if (at !== -1) src = src.slice(0, at).trimEnd();
function runV9() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const LIB_K = 'vf_deep_radar_library_v9', SEEN_K = 'vf_deep_radar_seen_v9', BUS_K = 'vf_active_formula_references_v9';
  const readJ = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch (_) { return d; } };
  const writeJ = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const platOf = (h, u) => {
    h = String(h || '').toLowerCase(); u = String(u || '').toLowerCase();
    if (h.includes('instagram.com') || u.includes('instagram.com/reel')) return 'IG';
    if (h.includes('tiktok.com')) return 'TT';
    if (h.includes('youtube.com') || h.includes('youtu.be') || u.includes('shorts')) return 'YT';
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
  const tagsOf = (t) => Array.from(new Set((String(t || '').match(/#[A-Za-z0-9_\u00C0-\u024F]{2,32}/g) || []).map((x) => x.toLowerCase())));
  const activeVid = () => {
    const vs = Array.from(document.querySelectorAll('video')).filter((v) => !v.closest('#vf-studio-iframe,#vf-radar-loupe-box,[data-vf-studio-drawer="true"]') && v.getBoundingClientRect().width >= 70 && v.getBoundingClientRect().height >= 70);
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
  };
  const dnaOf = (item) => {
    const dur = Math.max(8, Number(item.durationSec) || 24);
    const pace = dur <= 20 ? 2.0 : dur <= 65 ? 2.5 : 3.0;
    const hEnd = Math.min(3, Math.max(2, Math.round(dur * 0.12)));
    const mEnd = Math.max(hEnd + 5, Math.round(dur * 0.8));
    const re = new RegExp('\\?|cómo|como|por qué|por que|nadie|error|truco|secreto', 'i');
    const hookType = re.test(String(item.caption || '')) ? 'Curiosidad / Contra-intuición directa' : 'Afirmación directa con contexto inmediato';
    return {
      hookType,
      structure: 'Gancho (' + hEnd + 's) -> Desarrollo escalonado -> Remate (' + mEnd + 's-' + dur + 's)',
      cutPaceSec: pace,
      whyItWorks: 'Apertura rápida (' + hookType.toLowerCase() + ') con cortes cada ~' + pace + 's y foco en una idea central.',
      storyboard: [
        { scene: 1, timeRange: '0-' + hEnd + 's', shot: 'Plano principal + texto clave', action: 'Abrir directo con el gancho central', purpose: 'Retener los primeros segundos' },
        { scene: 2, timeRange: hEnd + 's-' + mEnd + 's', shot: 'Alternancia de planos / detalle', action: 'Cortes cada ~' + pace + 's desarrollando el punto', purpose: 'Mantener el ritmo' },
        { scene: 3, timeRange: mEnd + 's-' + dur + 's', shot: 'Remate visual + cierre limpio', action: 'Concluir con la idea principal', purpose: 'Consolidar recuerdo y compartidos' }
      ],
      transcript: item.transcript || '',
      extractedAt: Date.now()
    };
  };
  const scanFeed = () => {
    const plat = platOf(location.hostname, location.href);
    const vids = Array.from(document.querySelectorAll('video')).filter((v) => !v.closest('#vf-studio-iframe,#vf-radar-loupe-box,[data-vf-studio-drawer="true"]') && v.getBoundingClientRect().width >= 60 && v.getBoundingClientRect().height >= 60);
    const byPlatform = { IG: 0, TT: 0, YT: 0, FB: 0, Web: 0 };
    const seen = new Set(readJ(SEEN_K, []));
    const tagsAll = [], audios = new Map(), items = [];
    const boxes = vids.length ? vids.map((v) => v.closest('article,[role="article"],ytd-rich-item-renderer,ytd-video-renderer,ytd-reel-video-renderer,section') || v.parentElement || document.body) : [document.body];
    Array.from(new Set(boxes)).forEach((box, idx) => {
      const txt = String(box.innerText || '').trim(); if (!txt) return;
      byPlatform[plat] = (byPlatform[plat] || 0) + 1;
      const hm = txt.match(/@[A-Za-z0-9._-]{2,32}/);
      const author = hm ? hm[0] : '@' + plat.toLowerCase() + '_creator_' + (idx + 1);
      const vm = txt.match(/([\d.,]+\s*[kKmMbB]?)\s*(vistas|views|reproducciones|visualizaciones)/i);
      const views = vm ? numOf(vm[1]) : (120000 + idx * 45000);
      const sm = txt.match(/([\d.,]+\s*[kKmMbB]?)\s*(comp\.|compartidos|shares)/i);
      const shares = sm ? numOf(sm[1]) : 0;
      const tags = tagsOf(txt); tags.forEach((t) => tagsAll.push(t));
      const aKey = plat + ' · ' + (plat === 'YT' ? 'YouTube Audio' : plat === 'IG' ? 'IG Reel Audio' : plat === 'TT' ? 'TikTok Sound' : 'Audio Web');
      audios.set(aKey, (audios.get(aKey) || 0) + 1);
      const id = author + '|' + (location.pathname || '') + '|' + idx;
      if (vids[idx] && (!vids[idx].paused || vids[idx].currentTime > 1)) seen.add(id);
      items.push({ id, platform: plat, author, views, shares, outlierScore: Math.max(12, Math.min(99, Math.round(20 + views / 500000))), caption: txt.replace(/\s+/g, ' ').slice(0, 240), url: location.href, hashtags: tags, audio: aKey });
    });
    if (byPlatform[plat] === 0 && vids.length > 0) byPlatform[plat] = vids.length;
    writeJ(SEEN_K, Array.from(seen).slice(-500));
    const tf = new Map(); tagsAll.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
    return { mode: 'Profundo: ver clips + ADN', seenCount: seen.size, interceptedTotal: Math.max(items.length, vids.length), byPlatform, topOutliers: items.sort((a, b) => b.views - a.views).slice(0, 6), trendingAudios: Array.from(audios.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, count]) => ({ label, count })), hashtags: Array.from(tf.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tag, count]) => ({ tag, count })), updatedAt: Date.now() };
  };
  const syncBus = () => {
    const refs = readJ(LIB_K, []).filter((x) => Boolean(x.useAsReference) && Boolean(x.dna));
    const out = { references: refs, formulaSummary: refs.map((r) => ({ id: r.id, author: r.author, platform: r.platform, hookType: r.dna.hookType, structure: r.dna.structure, cutPaceSec: r.dna.cutPaceSec, whyItWorks: r.dna.whyItWorks, storyboard: r.dna.storyboard, transcript: r.dna.transcript || '' })), updatedAt: Date.now() };
    writeJ(BUS_K, out);
    window.dispatchEvent(new CustomEvent('vf:formula-references-updated', { detail: out }));
    return out;
  };
  const inspectClip = async ({ learnDna = true } = {}) => {
    const vid = activeVid(), prev = typeof window.__VF_LIVE_FEED_RADAR__?.getLast === 'function' ? window.__VF_LIVE_FEED_RADAR__.getLast() : null, plat = platOf(location.hostname, location.href);
    const item = { id: 'clip_' + Date.now(), platform: plat, author: (prev && prev.author && prev.author !== '@feed_video') ? prev.author : '@' + plat.toLowerCase() + '_clip', url: location.href, durationSec: vid && Number.isFinite(vid.duration) && vid.duration > 0 ? Math.round(vid.duration) : Number((prev && prev.durationSec) || 24), currentTimeSec: vid && Number.isFinite(vid.currentTime) ? Math.round(vid.currentTime) : Number((prev && prev.currentTimeSec) || 0), caption: (prev && prev.caption) || String(document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 220), useAsReference: true, transcript: '', dna: null, createdAt: Date.now() };
    if (learnDna) item.dna = dnaOf(item);
    const lib = readJ(LIB_K, []); lib.unshift(item); writeJ(LIB_K, lib.slice(0, 40)); syncBus();
    const res = { item, library: readJ(LIB_K, []), summary: scanFeed() };
    window.dispatchEvent(new CustomEvent('vf:deep-clip-analyzed', { detail: res }));
    return res;
  };
  const setReference = (id, checked) => {
    const next = readJ(LIB_K, []).map((it) => it.id !== id ? it : { ...it, useAsReference: Boolean(checked), dna: (Boolean(checked) && !it.dna) ? dnaOf(it) : it.dna });
    writeJ(LIB_K, next); syncBus(); return next;
  };
  const clearLibrary = () => { writeJ(LIB_K, []); syncBus(); return []; };
  window.__VF_LIVE_FEED_RADAR__ = { ...(window.__VF_LIVE_FEED_RADAR__ || {}), scanFeed, inspectClip, setReference, clearLibrary, getLibrary: () => readJ(LIB_K, []), getFormulaReferences: () => readJ(BUS_K, { references: [], formulaSummary: [] }) };
}
const out = src + '\n' + m + '\n(' + runV9.toString() + ')();\n';
new vm.Script(out, { filename: 'inject.js' });
fs.writeFileSync(p, out, 'utf8');
console.log('RADAR_V9_OK');
