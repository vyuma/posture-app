import timing from '../../../shared/widget-motion.json';
import { CHARACTER_CATALOG } from '../characters/characterCatalog';
import { normalizeCharacterId } from '../characters/characterIds';

export type WidgetScene = {id: string; kind: keyof typeof timing.scenes};
export const WIDGET_SCENES = timing.scenes;
export function companionId(id?: string | null) {
  const canonical = normalizeCharacterId(id ?? '');
  return CHARACTER_CATALOG.find(item => item.id === canonical)?.id ?? 'normal-nago';
}
export function companionAsset(id: string) {
  return '/animations/widget/' + companionId(id) + '.json';
}

// Derive the same cue after a window is hidden/reopened, without storing timers or replaying missed scenes.
export function widgetSceneAt(sessionId: string, focusMs: number): WidgetScene | undefined {
  if (!Number.isFinite(focusMs) || focusMs < 300_000) return;
  let seed = 2166136261;
  for (const letter of sessionId) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619) >>> 0;
  const firstDozes = seed % 2 === 0;
  let at = 300_000;
  for (let index = 0; at <= focusMs; index++) {
    if (focusMs - at < 2700) {
      return {id: sessionId + ':' + index, kind: (index % 2 === 0) === firstDozes ? 'doze' : 'daily'};
    }
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    at += 480_000 + seed % 240_001;
  }
}
