export type CharacterAudioMode = 'voice_and_sfx' | 'sfx_only' | 'muted';

export interface VfsSceneTemplate {
  id: string;
  label: string;
  niche: string;
  variantKey: string;
  aspect: '9:16' | '16:9';
  mood: string;
  visualBriefTemplate: string;
  sceneBeats: string[];
}

export interface VfsCharacterProfile {
  id: string;
  name: string;
  mode: 'auto' | 'pause_side' | 'walk_across' | 'none' | 'generative';
  animateInScenes: boolean;
  referenceImageUrl: string;
  identityPrompt: string;
  negativePrompt: string;
  defaultAudioMode?: CharacterAudioMode;
  niches?: string[];
  variants?: Record<string, string>;
  templates?: VfsSceneTemplate[];
}

export function resolveTemplateBrief(
  profile: VfsCharacterProfile,
  templateId: string,
  extraContext = ''
): {
  visualBrief: string;
  variantPrompt: string;
  aspect: '9:16' | '16:9';
  mood: string;
  sceneBeats: string[];
} | null {
  const tpl = profile.templates?.find((t) => t.id === templateId);
  if (!tpl) return null;
  const variantPrompt = profile.variants?.[tpl.variantKey] ?? '';
  const merged = tpl.visualBriefTemplate
    .replace(/\{\{characterName\}\}/g, profile.name)
    .replace(/\{\{identityPrompt\}\}/g, profile.identityPrompt)
    .replace(/\{\{variantPrompt\}\}/g, variantPrompt);
  return {
    visualBrief: [merged, extraContext.trim()].filter(Boolean).join('\n\n').slice(0, 8000),
    variantPrompt,
    aspect: tpl.aspect,
    mood: tpl.mood,
    sceneBeats: tpl.sceneBeats,
  };
}
export const VFS_CHARACTER_FILES = [
  '/assets/characters/valeria_vfs_01.json',
  '/assets/characters/mateo_vfs_02.json',
  '/assets/characters/comicron_vfs_03.json',
] as const;

export async function loadVfsCharacterCatalog(
  fetchFn: typeof fetch = fetch
): Promise<VfsCharacterProfile[]> {
  const results = await Promise.all(
    VFS_CHARACTER_FILES.map(async (url) => {
      try {
        const res = await fetchFn(url, { cache: 'no-store' });
        if (!res.ok) return null;
        const data = (await res.json()) as VfsCharacterProfile;
        return data && typeof data.id === 'string' ? data : null;
      } catch {
        return null;
      }
    })
  );
  return results.filter((x): x is VfsCharacterProfile => x !== null);
}
