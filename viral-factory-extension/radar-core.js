/*
 * Núcleo del Radar (mundo MAIN, antes de inject.js). Sin DOM: solo datos, para poder probarlo en Node.
 *
 * Qué resuelve frente al Radar v9 anterior:
 *  - Lee los datos reales que Instagram y TikTok ya envían al navegador (vistas, me gusta, comentarios, fecha, audio,
 *    hashtags, autor). Antes la extensión los capturaba y los dejaba en una cola que nadie leía.
 *  - Puntuación justa: compara cada vídeo con lo normal de su propia cuenta (o con sus seguidores, o por edad).
 *    Antes 1,2 M de vistas daban 22 puntos y 800 vistas, 20.
 *  - Tendencias sin inflar: cada vídeo cuenta una sola vez por hashtag o audio, y se prioriza lo que usan varias
 *    cuentas distintas. Antes se volvía a sumar lo que seguía en pantalla en cada pasada.
 *  - Ganchos: 10 tipos reconocibles en español e inglés (antes 3).
 *
 * Solo procesa lo que el propio navegador ya ha descargado mientras la persona mira su feed. No hace peticiones.
 */
(function (root) {
  'use strict';

  var MAX_MEDIA = 600;
  var DAY = 86400000;

  var num = function (v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };
  var str = function (v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 300); };
  var tagsOf = function (t) {
    var m = String(t || '').match(/#[A-Za-z0-9_À-ɏ]{2,40}/g) || [];
    var out = [];
    for (var i = 0; i < m.length; i++) { var x = m[i].toLowerCase(); if (out.indexOf(x) < 0) out.push(x); }
    return out.slice(0, 20);
  };
  var median = function (arr) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };

  /* ------------------------------------------------------------------ lectura de datos de red */

  /** Recorre un JSON (con tope) y entrega cada objeto que parezca un vídeo publicado. */
  function walk(node, visit, depth, budget) {
    if (!node || typeof node !== 'object' || depth > 14 || budget.n-- <= 0) return;
    if (Array.isArray(node)) { for (var i = 0; i < node.length; i++) walk(node[i], visit, depth + 1, budget); return; }
    visit(node);
    for (var k in node) if (Object.prototype.hasOwnProperty.call(node, k)) { var v = node[k]; if (v && typeof v === 'object') walk(v, visit, depth + 1, budget); }
  }

  /** Vídeo de Instagram (API web o GraphQL). */
  function fromInstagram(o) {
    var code = o.code || o.shortcode;
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{5,40}$/.test(code)) return null;
    var views = num(o.play_count || o.ig_play_count || o.view_count || o.video_view_count || o.video_play_count);
    var isVideo = views > 0 || o.media_type === 2 || o.product_type === 'clips' || o.is_video === true;
    if (!isVideo) return null;
    var owner = o.user || o.owner || {};
    var cap = o.caption && typeof o.caption === 'object' ? o.caption.text : (o.edge_media_to_caption && o.edge_media_to_caption.edges && o.edge_media_to_caption.edges[0] && o.edge_media_to_caption.edges[0].node && o.edge_media_to_caption.edges[0].node.text);
    var music = (o.clips_metadata && o.clips_metadata.music_info && o.clips_metadata.music_info.music_asset_info) || null;
    var original = o.clips_metadata && o.clips_metadata.original_sound_info;
    var audio = music ? str([music.title, music.display_artist].filter(Boolean).join(' · '), 80)
      : original ? str(original.original_audio_title || 'Audio original', 80) : '';
    return {
      key: 'IG:' + code,
      platform: 'IG',
      url: 'https://www.instagram.com/reel/' + code + '/',
      author: owner.username ? '@' + str(owner.username, 40) : '',
      followers: num(owner.follower_count || (owner.edge_followed_by && owner.edge_followed_by.count)),
      views: views,
      likes: num(o.like_count || (o.edge_media_preview_like && o.edge_media_preview_like.count) || (o.edge_liked_by && o.edge_liked_by.count)),
      comments: num(o.comment_count || (o.edge_media_to_comment && o.edge_media_to_comment.count)),
      takenAt: num(o.taken_at || o.taken_at_timestamp) * 1000,
      durationSec: Math.round(num(o.video_duration)),
      caption: str(cap, 600),
      hashtags: tagsOf(cap),
      audio: audio,
      source: 'red'
    };
  }

  /** Vídeo de TikTok (item_list / item detail). */
  function fromTikTok(o) {
    if (typeof o.id !== 'string' || !o.stats || !o.author || typeof o.desc !== 'string') return null;
    var a = o.author, st = o.stats;
    var handle = typeof a === 'object' ? a.uniqueId : a;
    if (!handle) return null;
    return {
      key: 'TT:' + o.id,
      platform: 'TT',
      url: 'https://www.tiktok.com/@' + handle + '/video/' + o.id,
      author: '@' + str(handle, 40),
      followers: num(o.authorStats && o.authorStats.followerCount),
      views: num(st.playCount),
      likes: num(st.diggCount),
      comments: num(st.commentCount),
      shares: num(st.shareCount),
      saves: num(st.collectCount),
      takenAt: num(o.createTime) * 1000,
      durationSec: Math.round(num(o.video && o.video.duration)),
      caption: str(o.desc, 600),
      hashtags: tagsOf(o.desc),
      audio: o.music ? str([o.music.title, o.music.authorName].filter(Boolean).join(' · '), 80) : '',
      source: 'red'
    };
  }

  /** Extrae todos los vídeos de una respuesta de red. Nunca lanza. */
  function extractMedia(platform, payload) {
    var out = [], seen = {};
    try {
      walk(payload, function (o) {
        var m = platform === 'tiktok' ? fromTikTok(o) : platform === 'instagram' ? fromInstagram(o) : (fromInstagram(o) || fromTikTok(o));
        if (m && !seen[m.key]) { seen[m.key] = 1; out.push(m); }
      }, 0, { n: 20000 });
    } catch (_) { /* respuesta rara: se ignora */ }
    return out;
  }

  /* ------------------------------------------------------------------ índice y puntuación */

  function createIndex(saved) {
    var media = {};
    var list = saved && Array.isArray(saved.media) ? saved.media : [];
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].key) media[list[i].key] = list[i];
    return { media: media, order: list.map(function (m) { return m.key; }).filter(Boolean) };
  }

  /** Une lo nuevo con lo que ya se sabía: los números más altos ganan (las vistas solo suben). */
  function upsert(index, m, now) {
    if (!m || !m.key) return null;
    var prev = index.media[m.key];
    var merged = prev ? Object.assign({}, prev) : { firstSeenAt: now };
    var keys = Object.keys(m);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], v = m[k];
      if (typeof v === 'number') merged[k] = Math.max(num(merged[k]), v);
      else if (Array.isArray(v)) merged[k] = v.length ? v : (merged[k] || []);
      else if (v) merged[k] = merged[k] && k === 'source' && merged[k] === 'red' ? 'red' : v;
    }
    merged.lastSeenAt = now;
    index.media[m.key] = merged;
    if (!prev) { index.order.push(m.key); if (index.order.length > MAX_MEDIA) { var old = index.order.shift(); delete index.media[old]; } }
    return merged;
  }

  /** Vistas normales de una cuenta, sin contar el propio vídeo (para que un viral no se compare consigo mismo). */
  function authorBaseline(index, author, exceptKey) {
    if (!author) return { median: 0, samples: 0 };
    var v = [];
    for (var i = 0; i < index.order.length; i++) {
      var m = index.media[index.order[i]];
      if (m && m.author === author && m.key !== exceptKey && m.views > 0) v.push(m.views);
    }
    return { median: median(v), samples: v.length };
  }

  /**
   * Cuánto rinde un vídeo frente a lo normal.
   *  - Con 2 o más vídeos de la misma cuenta: vistas / mediana de la cuenta.
   *  - Si no, con seguidores: vistas / (seguidores × 0,3), que es lo que suele ver un reel normal.
   *  - Si no hay nada con qué comparar: escala absoluta por órdenes de magnitud y ritmo diario.
   * Devuelve score 0-99 y ratio (×N); basis dice con qué se comparó.
   */
  function scoreMedia(index, m, now) {
    now = now || Date.now();
    var views = num(m && m.views);
    if (!views) return { score: 0, ratio: 0, basis: 'sin datos' };
    var b = authorBaseline(index, m.author, m.key);
    var ratio = 0, basis = '';
    if (b.samples >= 2 && b.median > 0) { ratio = views / b.median; basis = 'cuenta (' + b.samples + ' vídeos)'; }
    else if (m.followers > 0) { ratio = views / (m.followers * 0.3); basis = 'seguidores'; }
    var ageDays = m.takenAt ? Math.max(0.05, (now - m.takenAt) / DAY) : 0;
    var perDay = ageDays ? views / ageDays : 0;
    var score;
    if (ratio > 0) {
      score = 50 + 16 * Math.log2(ratio);
    } else {
      // 1.000 → 36 · 10.000 → 48 · 100.000 → 60 · 1 M → 72 · 10 M → 84
      score = 12 * Math.log10(views);
      if (perDay > views * 0.5 && ageDays < 3) score += 8; // reciente y subiendo deprisa
      basis = ageDays ? 'tamaño y edad' : 'tamaño';
    }
    // Interacción: si muchos lo guardan, comentan o dan me gusta, vale algo más.
    var eng = views ? (num(m.likes) + 3 * num(m.comments) + 4 * num(m.saves) + 5 * num(m.shares)) / views : 0;
    if (eng > 0.08) score += 6; else if (eng > 0.04) score += 3;
    return { score: Math.max(1, Math.min(99, Math.round(score))), ratio: Math.round(ratio * 10) / 10, basis: basis, perDay: Math.round(perDay), engagement: Math.round(eng * 1000) / 10 };
  }

  /**
   * Tendencias: cada vídeo cuenta una vez; pesa más lo que usan varias cuentas y lo que rinde por encima de lo normal.
   * `windowMs` limita a lo visto recientemente (por defecto, 3 días).
   */
  function trends(index, now, windowMs) {
    now = now || Date.now(); windowMs = windowMs || 3 * DAY;
    var tags = {}, audios = {};
    var add = function (map, label, m, s) {
      if (!label) return;
      var t = map[label] || (map[label] = { label: label, videos: 0, authors: {}, weight: 0 });
      t.videos += 1; if (m.author) t.authors[m.author] = 1; t.weight += 1 + s.score / 50;
    };
    for (var i = 0; i < index.order.length; i++) {
      var m = index.media[index.order[i]];
      if (!m || (m.lastSeenAt && now - m.lastSeenAt > windowMs)) continue;
      var s = scoreMedia(index, m, now);
      (m.hashtags || []).forEach(function (h) { add(tags, h, m, s); });
      if (m.audio && !/^(?:audio original|original audio|.* · audio)$/i.test(m.audio)) add(audios, m.audio, m, s);
    }
    var rank = function (map) {
      return Object.keys(map).map(function (k) { var t = map[k]; var authors = Object.keys(t.authors).length; return { label: t.label, count: t.videos, authors: authors, weight: Math.round(t.weight * (authors > 1 ? 1 + Math.log2(authors) : 1) * 10) / 10 }; })
        .sort(function (a, b) { return b.weight - a.weight || b.count - a.count; });
    };
    return { hashtags: rank(tags).slice(0, 12), audios: rank(audios).slice(0, 8) };
  }

  /** Los vídeos que más rinden frente a lo normal (no los más grandes). */
  function topOutliers(index, now, limit) {
    var out = [];
    for (var i = 0; i < index.order.length; i++) {
      var m = index.media[index.order[i]];
      if (!m || !m.views) continue;
      var s = scoreMedia(index, m, now);
      out.push({ id: m.key, platform: m.platform, author: m.author, views: m.views, likes: m.likes || 0, comments: m.comments || 0, outlierScore: s.score, ratio: s.ratio, basis: s.basis, caption: str(m.caption, 240), url: m.url, hashtags: m.hashtags || [], audio: m.audio || '', takenAt: m.takenAt || 0 });
    }
    return out.sort(function (a, b) { return b.outlierScore - a.outlierScore || b.views - a.views; }).slice(0, limit || 8);
  }

  /* ------------------------------------------------------------------ ganchos */

  var HOOKS = [
    { type: 'Lista numerada / promesa concreta', re: /\b(\d+)\s*(cosas|formas|trucos|pasos|razones|tips|errores|señales|secretos|things|ways|steps|reasons|mistakes|signs)\b/i },
    { type: 'Advertencia / error que comete casi todo el mundo', re: /\b(deja de|nunca|no hagas|error|errores|cuidado|evita|stop|never|don'?t|mistake|warning)\b/i },
    { type: 'Historia que empieza en el pasado', re: /\b(hace \d+ (?:años|siglos|días|meses)|en (?:el año )?\d{4}|érase|cuando tenía|years ago|in \d{4})\b/i },
    { type: 'Imagina / ponte en la situación', re: /\b(imagina|imagínate|qué pasaría si|y si|what if|imagine|pov)\b/i },
    { type: 'Pregunta directa al espectador', re: /(\?|¿)/ },
    { type: 'Secreto / lo que no te cuentan', re: /\b(secreto|nadie te|no te cuentan|lo que no sabías|oculto|verdad sobre|nobody tells|secret|hidden|truth about)\b/i },
    { type: 'Antes y después / transformación', re: /\b(antes y después|transformación|pasé de|de .{2,25} a .{2,25} en|before and after|glow ?up)\b/i },
    { type: 'Dato impactante con cifra', re: /\b\d[\d.,]*(?:\s*%|\s*(?:millones|mil|veces|kilómetros|años|million|billion|times|percent)\b)/i },
    { type: 'Tutorial / cómo hacerlo', re: /\b(cómo|como hacer|tutorial|aprende a|paso a paso|how to|learn)\b/i },
    { type: 'Reto / prueba en primera persona', re: /\b(probé|intenté|reto|durante \d+ días|i tried|challenge|for \d+ days)\b/i }
  ];

  function hookOf(text) {
    var t = String(text || '');
    for (var i = 0; i < HOOKS.length; i++) if (HOOKS[i].re.test(t)) return HOOKS[i].type;
    return 'Afirmación directa con contexto inmediato';
  }

  /** Clave de un enlace de reel/vídeo para cruzar lo que se ve en pantalla con los datos de red. */
  function keyFromUrl(url) {
    var u = String(url || '');
    var ig = u.match(/instagram\.com\/(?:[^/]+\/)?(?:reels?|p)\/([A-Za-z0-9_-]{5,40})/);
    if (ig) return 'IG:' + ig[1];
    var tt = u.match(/tiktok\.com\/@[^/]+\/video\/(\d{8,})/);
    if (tt) return 'TT:' + tt[1];
    return '';
  }

  function serialize(index) {
    return { media: index.order.map(function (k) { return index.media[k]; }).filter(Boolean) };
  }

  var api = { extractMedia: extractMedia, createIndex: createIndex, upsert: upsert, scoreMedia: scoreMedia, authorBaseline: authorBaseline, trends: trends, topOutliers: topOutliers, hookOf: hookOf, keyFromUrl: keyFromUrl, serialize: serialize, tagsOf: tagsOf, HOOKS: HOOKS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.__VF_RADAR_CORE__ = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
