// =============================================================================
// Motor 3 — Smart Visual Query Translator & Ambiguity Filter
// Converts Spanish/long script concepts into concrete 2–3 word English visual
// atmospheres (e.g. "ciudad nocturna en tokio con neón" -> "tokyo night neon")
// and blocks vague/unrelated filler words.
// =============================================================================

const AMBIGUOUS_STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'en', 'con', 'sin',
  'por', 'para', 'sobre', 'como', 'que', 'quien', 'cuando', 'donde', 'porque', 'pero', 'mas', 'muy',
  'este', 'esta', 'esto', 'estos', 'ese', 'esa', 'eso', 'tu', 'tus', 'mi', 'mis', 'su', 'sus',
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'from', 'and', 'or', 'is', 'are',
  'video', 'clip', 'escena', 'scene', 'guion', 'script', 'intro', 'outro', 'cta', 'gancho', 'hook',
  'clave', 'claves', 'error', 'errores', 'secreto', 'secretos', 'cosa', 'cosas', 'algo', 'nada',
  'todo', 'todos', 'gente', 'persona', 'personas', 'forma', 'manera', 'paso', 'pasos', 'dato',
  'datos', 'top', 'lista', 'historia', 'viral', 'short', 'reel', 'tiktok', 'youtube', 'suscribete',
  'comenta', 'guarda', 'mira', 'aqui', 'hoy', 'ahora', 'siempre', 'nunca', 'real', 'reales',
  'random', 'test', 'demo', 'placeholder', 'generic', 'stuff', 'thing', 'things', 'concept',
]);

const SPANISH_VISUAL_MAP: Record<string, string> = {
  tokio: 'tokyo',
  japon: 'japan',
  noche: 'night',
  nocturna: 'night',
  nocturno: 'night',
  neon: 'neon',
  ciudad: 'city',
  calle: 'street',
  lluvia: 'rain',
  lluviosa: 'rainy',
  lluvioso: 'rainy',
  fuego: 'fire',
  agua: 'water',
  mar: 'ocean',
  oceano: 'ocean',
  bosque: 'forest',
  montana: 'mountain',
  desierto: 'desert',
  espacio: 'space',
  galaxia: 'galaxy',
  planeta: 'planet',
  luna: 'moon',
  sol: 'sun',
  cielo: 'sky',
  nubes: 'clouds',
  tormenta: 'storm',
  niebla: 'fog',
  oscuro: 'dark',
  oscura: 'dark',
  sombra: 'shadow',
  sombras: 'shadow',
  luz: 'light',
  luces: 'lights',
  dinero: 'money',
  billetes: 'cash',
  finanzas: 'finance',
  bolsa: 'trading',
  grafica: 'chart',
  oficina: 'office',
  escritorio: 'desk',
  computadora: 'computer',
  laptop: 'laptop',
  codigo: 'coding',
  servidor: 'server',
  tecnologia: 'tech',
  robot: 'robot',
  futuro: 'futuristic',
  futurista: 'futuristic',
  coche: 'car',
  auto: 'car',
  moto: 'motorcycle',
  avion: 'airplane',
  tren: 'train',
  reloj: 'clock',
  tiempo: 'clock',
  cerebro: 'brain',
  ojo: 'eye',
  mano: 'hand',
  manos: 'hands',
  rostro: 'portrait',
  estudio: 'studio',
  camara: 'camera',
  microfono: 'microphone',
  cine: 'cinema',
  terror: 'horror',
  misterio: 'mystery',
  fantasma: 'foggy corridor',
  anime: 'anime',
  gaming: 'gaming',
  videojuego: 'gaming',
  teclado: 'keyboard',
  noticias: 'newsroom',
  periodico: 'newspaper',
  mapa: 'map',
  guerra: 'battlefield',
  historia_antigua: 'ancient ruins',
  museo: 'museum',
  libro: 'book',
  cafe: 'coffee',
  gimnasio: 'gym',
  entrenamiento: 'workout',
  correr: 'running',
  exito: 'skyline',
  lujo: 'luxury',
  boveda: 'vault',
  banco: 'bank',
  cristal: 'glass',
  espejo: 'mirror',
  laberinto: 'labyrinth',
  explosion: 'explosion',
  humo: 'smoke',
  rayo: 'lightning',
  energia: 'energy',
  musica: 'music',
  sonido: 'soundwave',
  risa: 'laughing',
  reaccion: 'reaction',
  telefono: 'phone',
  celular: 'phone',
  movil: 'phone',
  cafeteria: 'cafe',
  restaurante: 'restaurant',
  tienda: 'store',
  cliente: 'customer',
  clientes: 'customers',
  mesa: 'table',
  ordenador: 'laptop',
};

export interface SmartMediaQueryResult {
  valid: boolean;
  original: string;
  translated: string;
  tokens: string[];
  reason?: string;
}

export function normalizeVisualTerm(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSmartStockQuery(rawInput: string): SmartMediaQueryResult {
  const original = String(rawInput || '').trim();
  const normalized = normalizeVisualTerm(original);
  if (!normalized) {
    return {
      valid: false,
      original,
      translated: '',
      tokens: [],
      reason: 'Escribe un concepto visual concreto (ej. "tokyo night neon" o "oficina oscura").',
    };
  }

  const rawWords = normalized.split(' ').filter((w) => w.length >= 2);
  const concrete: string[] = [];

  for (const word of rawWords) {
    if (AMBIGUOUS_STOPWORDS.has(word)) continue;
    const mapped = SPANISH_VISUAL_MAP[word] || word;
    for (const part of mapped.split(' ')) {
      if (!part || AMBIGUOUS_STOPWORDS.has(part)) continue;
      if (!concrete.includes(part)) {
        concrete.push(part);
      }
      if (concrete.length >= 3) break;
    }
    if (concrete.length >= 3) break;
  }

  if (concrete.length === 0) {
    return {
      valid: false,
      original,
      translated: '',
      tokens: [],
      reason:
        'Búsqueda bloqueada por ser ambigua o genérica. Usa 2–3 palabras visuales concretas (ej. "tokyo night neon", "dark studio desk").',
    };
  }

  // Enforce crisp 2–3 concrete English words (or 1 strong visual noun if user gave a single concrete subject)
  const finalTokens = concrete.slice(0, 3);
  return {
    valid: true,
    original,
    translated: finalTokens.join(' '),
    tokens: finalTokens,
  };
}
