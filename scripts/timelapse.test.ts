import { describe, expect, test } from 'bun:test';
import { IDBFactory } from 'fake-indexeddb';
import { clampRect, eventAt, petEvent, replayPet, type Clip } from '../src/features/timelapse/model';
import { recordingAllowed } from '../src/features/timelapse/recorder';
import { openBrowserTimelapse } from '../src/features/timelapse/storage';
import { mediaFileName } from '../src/features/timelapse/mediaGeneration';
import { openBrowserDriver, WorkRepository } from '../src/features/work/repository';
import { cleanResetTimelapses, resetCollectionAndTimelapses } from '../src/features/work/collectionReset';
import type { WidgetState } from '../src/features/work/Widget';

const widget: WidgetState = { sessionId: 'one', phase: 'focus', paused: false, bad: false, badSince: null, remainingMs: 60_000, durationMs: 60_000, cycle: 1, cycles: 2 };
describe('timelapse time and historical pet', () => {
  test('only running focus can be recorded', () => {
    for (const status of ['running', 'paused', 'recalibrating', 'completed', 'interrupted'] as const) for (const phase of ['focus', 'rest'] as const) {
      expect(recordingAllowed({ status, phase }, true)).toBe(status === 'running' && phase === 'focus');
      expect(recordingAllowed({ status, phase }, false)).toBe(false);
    }
    expect(recordingAllowed(null, true)).toBe(false);
  });
  test('seek reconstructs neutral warnings, timer and cycle from the same local time', () => {
    const initial = petEvent(0, widget);
    const bad = petEvent(2, { ...widget, bad: true, badSince: Date.now(), remainingMs: 58_000 }, initial);
    const resumed = petEvent(4, { ...widget, cycle: 2, remainingMs: 60_000 }, bad);
    const events = [initial, bad, resumed];
    expect(replayPet(events, 2.5)?.frame).toBe(0);
    expect(replayPet(events, 2.5)?.remainingMs).toBe(57_500);
    expect(replayPet(events, 5)?.remainingMs).toBe(59_000);
    expect(replayPet(events, 5)?.cycle).toBe(2);
    expect(replayPet(events, 2.5)?.frame).toBe(0); // Seeking backward doesn't accumulate state.
    expect(replayPet(events.map(event => ({...event, widgetVersion: 2 as const})), 2.5)?.frame).toBe(198);
    expect(eventAt(events, -1)).toBeUndefined();
  });
  test('same-time boundary uses resumed interval; reduced motion preserves the recorded timer', () => {
    const first = petEvent(0, widget);
    const next = petEvent(0, { ...widget, cycle: 2, bad: true, badSince: Date.now() }, first, true, true);
    expect(eventAt([first, next], 0)).toBe(next);
    expect(replayPet([first, next], 5)).toMatchObject({ frame: 0, growth: 0, angle: 0, cycle: 2, remainingMs: 55_000 });
  });
  test('free placement stays within the movie and rejects non-finite coordinates', () => {
    expect(clampRect({ x: -1, y: 2, width: 4, height: -2 })).toEqual({ x: 0, y: .88, width: 1, height: .12 });
    expect(clampRect({ x: NaN, y: Infinity, width: NaN, height: Infinity })).toEqual({ x: 0, y: 0, width: .3, height: .3 });
  });
});
test('reset rejects delayed metadata writes without touching measurement records', async () => {
  Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true });
  const store = await openBrowserTimelapse(`qa-test-${crypto.randomUUID()}`);
  const clip: Clip = { id: 'one', sessionId: 'one', generation: 0, epoch: 0, state: 'ready', file: 'one.webm', mime: 'video/webm', bytes: 1, width: 1280, height: 720, duration: 5, createdAt: '', assetVersion: 'expression-states-v1', events: [] };
  await store.put(clip); expect((await store.get('one'))?.duration).toBe(5);
  await store.clear(); expect(await store.get('one')).toBeNull(); expect(await store.epoch()).toBe(1);
  await expect(store.put(clip)).rejects.toThrow('初期化後');
  expect(await store.get('one')).toBeNull();
});

test('collection reset preserves media on a failed commit, then retries only retired files after reopening', async () => {
  const previousDatabase = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const previousStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  const files = new Set(['old.webm', 'export-old.mp4', 'previous-ready-g0.webm']);
  let refuseRemoval = true;
  const directory = {
    async *keys() { yield* [...files]; },
    async removeEntry(name: string) {
      if (refuseRemoval) throw new Error('file in use');
      files.delete(name);
    },
  };
  try {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
    Object.defineProperty(navigator, 'storage', { configurable: true, value: {
      getDirectory: async () => ({ getDirectoryHandle: async () => directory }),
    } });
    const driver = await openBrowserDriver('reset-test');
    const repo = new WorkRepository(driver, false);
    const initial = await repo.initialize();
    // This profile already experienced earlier resets, before files had a generation suffix.
    const oldCollection = { ...initial, generation: 3, revision: initial.revision + 1, cards: [
      { characterId: 'normal-nago', measurementId: 'old', generation: 3, acquiredAt: '2026-10-12T12:00:00Z' },
    ] };
    await driver.compareAndSet(initial.revision, oldCollection);
    const old: Clip = { id: 'old', sessionId: 'old', generation: 3, epoch: 0, state: 'ready',
      file: 'old.webm', mime: 'video/webm', bytes: 1, width: 1280, height: 720, duration: 5,
      createdAt: '', assetVersion: 'expression-states-v1', events: [] };
    const media = await openBrowserTimelapse(`reset-${crypto.randomUUID()}`);
    await media.put(old);
    const failing = new WorkRepository({ ...driver, compareAndSet: async () => { throw new Error('disk full'); } }, false);
    await expect(resetCollectionAndTimelapses(failing, async () => media, () => {})).rejects.toThrow('disk full');
    expect(await repo.collection()).toEqual(oldCollection);
    expect(await media.get('old')).toEqual(old);
    expect(files.size).toBe(3);

    let committed = false;
    await expect(resetCollectionAndTimelapses(repo, async () => media, () => { committed = true; })).rejects.toThrow('file in use');
    expect(committed).toBe(true);
    const reopened = await new WorkRepository(await openBrowserDriver('reset-test'), false).initialize();
    expect(reopened.cards).toEqual([]);
    expect(reopened.timelapseResetGeneration).toBe(4);
    expect(await media.get('old')).toBeNull();
    await expect(media.put(old)).rejects.toThrow('初期化後');

    const fresh = { ...old, id: 'new', sessionId: 'new', generation: 4, file: mediaFileName('new', 4, 'webm') };
    files.add(fresh.file);
    await media.put(fresh);
    refuseRemoval = false;
    await cleanResetTimelapses(reopened, async () => media);
    await cleanResetTimelapses(reopened, async () => media);
    expect([...files]).toEqual([fresh.file]);
    expect(await media.get('new')).toEqual(fresh);
    await expect(media.writer('old.webm', 0)).rejects.toThrow('取り消されました');
  } finally {
    if (previousDatabase) Object.defineProperty(globalThis, 'indexedDB', previousDatabase);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
    if (previousStorage) Object.defineProperty(navigator, 'storage', previousStorage);
    else Reflect.deleteProperty(navigator, 'storage');
  }
});

test('a full disk stops only recording, preserves older clips and releases the cloned camera track', async () => {
  const { TimelapseRecorder } = await import('../src/features/timelapse/recorder');
  const { createSession, DEFAULT_TIMER } = await import('../src/features/work/model');
  const globals = ['MediaRecorder', 'MediaStream', 'matchMedia'] as const;
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  let clonedStopped = false, originalStopped = false, writeAttempts = 0;
  const clone = { readyState: 'live', getSettings: () => ({ width: 1280, height: 720 }), stop: () => { clonedStopped = true; } };
  const track = { ...clone, clone: () => clone, stop: () => { originalStopped = true; } };
  class Recorder extends EventTarget {
    static isTypeSupported() { return true; }
    static latest: Recorder;
    state = 'inactive'; ondataavailable?: (event: { data: Blob }) => void;
    constructor() { super(); Recorder.latest = this; }
    start() { this.state = 'recording'; }
    pause() { this.state = 'paused'; }
    resume() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => this.dispatchEvent(new Event('stop'))); }
  }
  const clips = new Map<string, Clip>();
  const older = { id: 'older', file: 'older.mp4', state: 'ready' } as Clip; clips.set('older', older);
  const notices: string[] = [];
  const recordingStates: boolean[] = [];
  try {
    Object.defineProperty(globalThis, 'MediaRecorder', { value: Recorder, configurable: true });
    Object.defineProperty(globalThis, 'MediaStream', { value: class {}, configurable: true });
    Object.defineProperty(globalThis, 'matchMedia', { value: () => ({ matches: false }), configurable: true });
    const store = {
      epoch: async () => 0, get: async (id: string) => clips.get(id) ?? null,
      put: async (clip: Clip) => { clips.set(clip.id, structuredClone(clip)); },
      writer: async () => ({ write: async () => { writeAttempts++; throw new DOMException('Full', 'QuotaExceededError'); }, close: async () => {}, abort: async () => {} }),
      media: async () => { throw new Error('No readable new media'); }, remove: async () => { throw new Error('Must not delete any old video'); },
      clear: async () => {}, recover: async () => {}, deliver: async () => '', releaseExport: async () => {},
    };
    const baseline = { stats: {}, headWidthRatio: null } as Parameters<typeof createSession>[3];
    const session = createSession('new-recording', DEFAULT_TIMER, 0, baseline);
    const recording = new TimelapseRecorder(store, message => notices.push(message), () => {}, active => recordingStates.push(active));
    recording.update(true, widget, true);
    expect(recordingStates).toEqual([]); // Settings / intention alone must not claim capture started.
    await recording.begin(session, { getVideoTracks: () => [track] } as unknown as MediaStream, 720);
    expect(recordingStates).toEqual([true]);
    recording.update(false, widget, true);
    expect(Recorder.latest.state).toBe('paused');
    expect(recordingStates).toEqual([true, false]);
    recording.update(false, widget, true);
    recording.update(true, widget, true);
    expect(recordingStates).toEqual([true, false, true]);
    Recorder.latest.ondataavailable?.({ data: new Blob(['encoded packet']) });
    await new Promise(resolve => setTimeout(resolve, 0)); await recording.stop();
    expect(writeAttempts).toBe(1);
    expect(clips.get('older')).toBe(older);
    expect(clips.get(session.id)?.state).toBe('failed');
    expect(session.status).toBe('running');
    expect(originalStopped).toBe(false); expect(clonedStopped).toBe(true);
    expect(notices.join('')).toContain('録画のみ停止');
    expect(recordingStates).toEqual([true, false, true, false]);
  } finally { globals.forEach((key, index) => { const descriptor = previous[index]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }); }
});
