import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { bindCanvasMattes } from '../src/features/timelapse/canvasMattes';
import { ASSET_VERSION, petEvent, recordedPetAsset, replayPet } from '../src/features/timelapse/model';
import type { WidgetState } from '../src/features/work/Widget';
import { WIDGET_SCENES } from '../src/features/work/widgetScenes';

for (const version of ['widget-states-v2', 'expression-states-v1']) {
  test(`${version}: canvas stripes use the same silhouette as the live SVG widget`, () => {
    const original = JSON.parse(readFileSync(`public/animations/anago/normal-nago/${version}.json`, 'utf8'));
    const resolved = bindCanvasMattes(structuredClone(original));
    let checked = 0;
    resolved.layers.forEach((layer: { tt?: number; tp?: number }, index: number) => {
      if (!layer.tt) return;
      const silhouette = original.layers[index - 1];
      expect(silhouette.td).toBe(1);
      expect(layer.tp).toBe(silhouette.ind);
      checked++;
      delete layer.tp;
    });
    expect(checked).toBeGreaterThan(0);
    // Positions, shapes, frame ranges, easing and all original layers stay intact.
    expect(resolved).toEqual(original);
  });
}
test('explicit matte links are retained, including those in nested compositions', () => {
  const data = { layers: [{ ind: 7, td: 1 }, { ind: 5, tt: 1, tp: 19 }], assets: [{ layers: [{ ind: 30, td: 1 }, { ind: 10, tt: 1 }] }] };
  const resolved = bindCanvasMattes(data);
  expect(resolved.layers[1].tp).toBe(19);
  expect((resolved.assets[0].layers[1] as { tp?: number }).tp).toBe(30);
});

const focus: WidgetState = { sessionId: 'test', characterId: 'king-nago', phase: 'focus', paused: false, bad: false,
  badSince: null, remainingMs: 1200000, durationMs: 1500000, cycle: 1, cycles: 2 };
const doze = { id: 'test:0', kind: 'doze' } as const;

test('preview and export can seek a companion vignette without starting it over at a timer tick', () => {
  const initial = petEvent(0, focus);
  const start = petEvent(300, { ...focus, scene: doze }, initial);
  const tick = petEvent(301, { ...focus, scene: doze }, start);
  const cleared = petEvent(302, focus, tick);
  const events = [initial, start, tick, cleared];
  expect(tick.scene).toBe(start.scene);
  expect(replayPet(events, 302.5)?.frame).toBe(WIDGET_SCENES.doze[0] + 75);
  expect(replayPet(events, 303)?.frame).toBe(0);
  expect(replayPet(events, 300.5)?.frame).toBe(WIDGET_SCENES.doze[0] + 15);
  const daily = petEvent(810, { ...focus, scene: { id: 'test:1', kind: 'daily' } }, cleared);
  expect(replayPet([...events, daily], 810.5)?.frame).toBe(WIDGET_SCENES.daily[0] + 15);
  expect(petEvent(811, { ...focus, characterId: 'miira-nago' }, daily).characterId).toBe('king-nago');
});

test('a posture alert, hidden widget or reduced motion consumes the cue until a different scene arrives', () => {
  const widget = { ...focus, scene: doze };
  const start = petEvent(300, widget);
  for (const interrupted of [
    petEvent(301, { ...widget, bad: true }, start),
    petEvent(301, widget, start, false),
    petEvent(301, widget, start, true, true),
  ]) {
    const quiet = petEvent(301.5, widget, interrupted);
    expect(interrupted.scene?.startedAt).toBeNull();
    expect(replayPet([start, interrupted, quiet], 302)?.frame).toBe(0);
  }
});

test('recordings keep their original artwork version; companion paths accept only catalog entries', () => {
  expect(recordedPetAsset(ASSET_VERSION, 'king-nago')).toBe('/animations/widget/king-nago.json');
  expect(recordedPetAsset(ASSET_VERSION, '../other')).toBe('/animations/widget/normal-nago.json');
  expect(recordedPetAsset(ASSET_VERSION)).toBe('/animations/anago/normal-nago/widget-states-v2.json');
  expect(recordedPetAsset('expression-states-v1', 'king-nago')).toBe('/animations/anago/normal-nago/expression-states-v1.json');
  expect(() => recordedPetAsset('unknown-version', 'king-nago')).toThrow();
});
