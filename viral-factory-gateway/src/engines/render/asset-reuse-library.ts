import fs from 'node:fs';
import path from 'node:path';

export interface IndexedAssetEntry {
  id: string;
  url: string;
  localPath: string;
  kind: 'image' | 'video';
  provider: string;
  prompt: string;
  keywords: string[];
  aspect: string;
  createdAt: string;
  lastUsedAt?: string;
  useCount: number;
}

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a', 'en', 'con', 'por', 'para',
  'que', 'se', 'su', 'sus', 'como', 'mas', 'pero', 'sin', 'sobre', 'entre', 'hacia', 'desde', 'hasta',
  'the', 'and', 'with', 'for', 'from', 'into', 'over', 'under', 'in', 'on', 'at', 'of', 'to', 'is', 'are',
  'sharp', 'focus', 'clean', 'composition', 'no', 'text', 'cinematic', 'vertical', 'horizontal', 'video', 'image',
  'abstract', 'scene', 'soft', 'light', 'high', 'quality', 'shot', 'view', 'style', 'dark', 'bright', 'warm', 'cool',
  'realistic', 'lighting', 'across', 'lone', 'traveler', 'walking', 'car', 'driving', 'open', 'motion', 'camera', 'frame', 'background', 'detail', 'look',
]);

export function extractContextKeywords(text: string): string[] {
  const normalized = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
  const tokens = normalized
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return [...new Set(tokens)].slice(0, 24);
}

/** Carpeta de los índices de clips ya usados. Las pruebas la cambian para no tocar la del usuario. */
export function assetIndexDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.VF_ASSET_INDEX_DIR?.trim() || path.join(process.cwd(), 'data');
}

export class AssetReuseLibrary {
  private readonly indexFile: string;
  private entries: IndexedAssetEntry[] = [];

  constructor(dataDir = assetIndexDir()) {
    this.indexFile = path.join(dataDir, 'asset-context-index.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.indexFile)) {
        const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        if (Array.isArray(raw)) {
          this.entries = raw
            .filter((e) => e && typeof e.url === 'string' && typeof e.localPath === 'string')
            // Los clips viven en una carpeta temporal: los que ya se borraron solo quitaban sitio a los útiles.
            .filter((e) => fs.existsSync(e.localPath))
            .map((e) => ({
              ...e,
              keywords: Array.isArray(e.keywords) ? e.keywords.filter((k: string) => !STOPWORDS.has(String(k).toLowerCase())) : [],
            }));
        }
      }
    } catch {
      this.entries = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.indexFile), { recursive: true });
      fs.writeFileSync(this.indexFile, JSON.stringify(this.entries.slice(-500), null, 2), 'utf8');
    } catch {
      // No interrumpir el render si el disco falla al guardar caché
    }
  }

  record(entry: {
    id: string;
    url: string;
    localPath: string;
    kind: 'image' | 'video';
    provider: string;
    prompt: string;
    aspect: string;
  }): void {
    if (!entry.localPath || !fs.existsSync(entry.localPath)) return;
    const keywords = extractContextKeywords(entry.prompt);
    if (keywords.length === 0) return;
    const existing = this.entries.find((e) => e.url === entry.url || e.localPath === entry.localPath);
    if (existing) {
      existing.keywords = [...new Set([...existing.keywords, ...keywords])].slice(0, 28);
      if (entry.prompt && !existing.prompt.includes(entry.prompt)) {
        existing.prompt = `${existing.prompt} | ${entry.prompt}`.slice(0, 400);
      }
      existing.aspect = entry.aspect || existing.aspect;
      this.save();
      return;
    }
    this.entries.push({
      id: entry.id,
      url: entry.url,
      localPath: entry.localPath,
      kind: entry.kind,
      provider: entry.provider,
      prompt: entry.prompt.slice(0, 400),
      keywords,
      aspect: entry.aspect || '9:16',
      createdAt: new Date().toISOString(),
      useCount: 1,
    });
    this.save();
  }

  findMatch(params: {
    prompt: string;
    aspect: string;
    excludeUrls: Set<string>;
    preferredKind?: 'image' | 'video';
    minScore?: number;
  }): { entry: IndexedAssetEntry; score: number; matchedKeywords: string[] } | null {
    const queryKw = extractContextKeywords(params.prompt);
    if (queryKw.length < 3) return null;

    const minScore = params.minScore ?? 0.65;
    let best: { entry: IndexedAssetEntry; score: number; matchedKeywords: string[] } | null = null;

    for (const item of this.entries) {
      if (params.excludeUrls.has(item.url)) continue;
      if (item.aspect && params.aspect && item.aspect !== params.aspect) continue;
      if (params.preferredKind && item.kind !== params.preferredKind) continue;
      if (!item.localPath || !fs.existsSync(item.localPath)) continue;

      const itemKwSet = new Set(item.keywords);
      const matched = queryKw.filter((k) => itemKwSet.has(k));
      if (matched.length < 3) continue;

      const coverage = matched.length / Math.max(2, Math.min(queryKw.length, 5));
      const kindBonus = item.kind === 'video' ? 0.05 : 0;
      const score = Math.min(1, coverage + kindBonus);

      if (score >= minScore && (!best || score > best.score || (score === best.score && item.useCount < best.entry.useCount))) {
        best = { entry: item, score, matchedKeywords: matched };
      }
    }

    if (best) {
      best.entry.useCount += 1;
      best.entry.lastUsedAt = new Date().toISOString();
      this.save();
    }

    return best;
  }
}