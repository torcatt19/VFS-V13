import { useEffect, useMemo, useState } from 'react';
import type { StudioScene } from '../studio/types.ts';

export function useStudioPlayback(scenes: StudioScene[], totalDurationSec: number) {
  const [activeSceneId, setActiveSceneId] = useState<string>(() => scenes[0]?.id || 'sc-1');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  // Ensure activeSceneId always points to an existing scene after switching projects or deleting scenes
  useEffect(() => {
    if (scenes.length === 0) return;
    if (!scenes.some((s) => s.id === activeSceneId)) {
      setActiveSceneId(scenes[0].id);
      setCurrentTimeSec(0);
      setIsPlaying(false);
    }
  }, [scenes, activeSceneId]);

  // Real playback timer synced to scenes and live subtitles
  useEffect(() => {
    if (!isPlaying || totalDurationSec <= 0) return;
    const tickMs = 80;
    const timer = window.setInterval(() => {
      setCurrentTimeSec((prev) => {
        const next = prev + tickMs / 1000;
        const wrapped = next >= totalDurationSec ? 0 : next;

        let acc = 0;
        for (const s of scenes) {
          if (wrapped >= acc && wrapped < acc + s.durationSec) {
            setActiveSceneId(s.id);
            break;
          }
          acc += s.durationSec;
        }
        return wrapped;
      });
    }, tickMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, totalDurationSec, scenes]);

  const { activeScene, activeSceneIndex, sceneElapsedSec } = useMemo(() => {
    let cursor = 0;
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      if (s.id === activeSceneId) {
        const elapsed = Math.max(0, Math.min(s.durationSec, currentTimeSec - cursor));
        return { activeScene: s, activeSceneIndex: i, sceneElapsedSec: elapsed };
      }
      cursor += s.durationSec;
    }
    const fallback = scenes[0] || null;
    return { activeScene: fallback, activeSceneIndex: 0, sceneElapsedSec: 0 };
  }, [scenes, activeSceneId, currentTimeSec]);

  function selectSceneAndSeek(sceneId: string) {
    setActiveSceneId(sceneId);
    let cursor = 0;
    for (const s of scenes) {
      if (s.id === sceneId) break;
      cursor += s.durationSec;
    }
    setCurrentTimeSec(cursor);
  }

  return {
    activeSceneId,
    setActiveSceneId,
    activeScene,
    activeSceneIndex,
    sceneElapsedSec,
    isPlaying,
    setIsPlaying,
    currentTimeSec,
    setCurrentTimeSec,
    selectSceneAndSeek,
  };
}
