import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import motion from '../shared/widget-motion.json';
import { CHARACTER_CATALOG } from '../src/features/characters/characterCatalog';
import { companionAsset, companionId, widgetSceneAt, WIDGET_SCENES } from '../src/features/work/widgetScenes';
import { WIDGET_STILL, WIDGET_TRANSITIONS } from '../src/features/work/widgetPresentation';

test('every selectable companion has a self-contained rig with every pose, transition, entrance, exit and vignette', () => {
  const ids = CHARACTER_CATALOG.map(item => item.id);
  expect(readdirSync('public/animations/widget').sort()).toEqual(ids.map(id => id + '.json').sort());
  for (const id of ids) {
    const rig = JSON.parse(readFileSync('public' + companionAsset(id), 'utf8'));
    expect([rig.w, rig.h, rig.fr, rig.ip, rig.op]).toEqual([860, 1280, 30, 0, motion.exits.paused[1] + 1]);
    expect(rig.assets).toHaveLength(0);
    const markers = new Map<string, number[]>(rig.markers.map((m: {cm:string; tm:number; dr:number}) => [m.cm, [m.tm, m.tm+m.dr-1]]));
    for (const [name, frame] of Object.entries(WIDGET_STILL)) expect(markers.get(name)).toEqual([frame, frame]);
    for (const [name, frames] of Object.entries({...WIDGET_TRANSITIONS, ...WIDGET_SCENES})) {
      expect(markers.get(name.replace(':', '_to_'))).toEqual(frames);
    }
    for (const pose of Object.keys(WIDGET_STILL) as (keyof typeof motion.still)[]) {
      expect(markers.get('enter_' + pose)).toEqual(motion.entrances[pose]);
      expect(markers.get('exit_' + pose)).toEqual(motion.exits[pose]);
    }
    const indices = new Set(rig.layers.map((l: {ind:number}) => l.ind));
    expect(indices.size).toBe(rig.layers.length);
    for (const layer of rig.layers) {
      if (layer.parent != null) expect(indices.has(layer.parent)).toBe(true);
      if (layer.masksProperties?.length) expect(layer.hasMask).toBe(true);
    }
  }
  expect(companionId('futaba-anago')).toBe('futaba-nago');
  expect(companionAsset('../missing')).toBe('/animations/widget/normal-nago.json');
});

test('only elapsed focus time drives a repeatable, alternating 5-minute then 8–12-minute schedule', () => {
  for (const sessionId of ['session-a','session-b']) {
    let previous: ReturnType<typeof widgetSceneAt>, previousStart = 0, seen = 0;
    expect(widgetSceneAt(sessionId, 299_999)).toBeUndefined();
    for (let focusMs = 300_000; focusMs <= 3_600_000; focusMs += 250) {
      const cue = widgetSceneAt(sessionId, focusMs);
      if (!cue || cue.id === previous?.id) continue;
      if (previous) {
        expect(cue.kind).not.toBe(previous.kind);
        expect(focusMs - previousStart).toBeGreaterThanOrEqual(480_000);
        expect(focusMs - previousStart).toBeLessThanOrEqual(720_250);
      } else expect(focusMs).toBe(300_000);
      expect(widgetSceneAt(sessionId, focusMs)).toEqual(cue);
      expect(widgetSceneAt(sessionId, focusMs + 2700)).toBeUndefined();
      previousStart = focusMs; previous = cue; seen++;
    }
    expect(seen).toBeGreaterThan(4);
  }
  expect(widgetSceneAt('session-a',300_000)?.kind).not.toBe(widgetSceneAt('session-b',300_000)?.kind);
});
