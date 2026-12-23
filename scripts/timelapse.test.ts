import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { IDBFactory } from 'fake-indexeddb';
import { clampRect, eventAt, petEvent, replayPet, type Clip } from '../src/features/timelapse/model';
import { TimelapseRecorder, recordingAllowed } from '../src/features/timelapse/recorder';
import * as finalization from '../src/features/timelapse/finalizeRecording';
import { openBrowserTimelapse } from '../src/features/timelapse/storage';
import { mediaFileName } from '../src/features/timelapse/mediaGeneration';
import { openBrowserDriver, WorkRepository } from '../src/features/work/repository';
import { createSession, DEFAULT_TIMER } from '../src/features/work/model';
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

describe('recording lifecycle', () => {
  class Recorder extends EventTarget {
    static latest: Recorder;
    static isTypeSupported() { return true; }
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    constructor() { super(); Recorder.latest = this; }
    start() { this.state = 'recording'; }
    pause() { this.state = 'paused'; }
    resume() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => this.dispatchEvent(new Event('stop'))); }
    emit(value: string) { this.ondataavailable?.({ data: new Blob([value]) }); }
  }

  const globals = ['MediaRecorder', 'MediaStream', 'matchMedia'] as const;
  let previous: (PropertyDescriptor | undefined)[];
  beforeEach(() => {
    previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, 'MediaRecorder', { value: Recorder, configurable: true });
    Object.defineProperty(globalThis, 'MediaStream', { value: class {}, configurable: true });
    Object.defineProperty(globalThis, 'matchMedia', { value: () => ({ matches: false }), configurable: true });
  });
  afterEach(() => globals.forEach((key, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }));

  function setup() {
    const clone = { getSettings: () => ({ width: 1280, height: 720 }), stop: mock(() => {}) };
    const track = { ...clone, readyState: 'live', clone: mock(() => clone), stop: mock(() => {}) };
    const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
    const writer = { write: mock(async (_data: Uint8Array) => {}), close: mock(async () => {}), abort: async () => {} };
    const clips = new Map<string, Clip>();
    const store = {
      epoch: mock(async () => 0), get: async (id: string) => clips.get(id) ?? null,
      put: mock(async (clip: Clip) => { clips.set(clip.id, structuredClone(clip)); }),
      writer: mock(async (_name: string) => writer), remove: mock(async (_name: string) => {}),
      media: async () => { throw new Error('No readable new media'); },
      clear: async () => {}, clearBefore: async () => {}, recover: async () => {}, deliver: async () => '', releaseExport: async () => {},
    };
    const notify = mock((_message: string) => {}), states: boolean[] = [];
    const recording = new TimelapseRecorder(store, notify, () => {}, active => states.push(active));
    const session = { id: 'new-recording', generation: 2 };
    recording.update(true, widget, true);
    return { recording, stream, session, track, clone, writer, clips, store, notify, states };
  }

  test('recording status follows capture; a full disk releases only the cloned camera track', async () => {
    const { recording, stream, states, writer, clips, clone, track, notify } = setup();
    const baseline = { stats: {}, headWidthRatio: null } as Parameters<typeof createSession>[3];
    const session = createSession('new-recording', DEFAULT_TIMER, 0, baseline);
    const older = { id: 'older', file: 'older.mp4', state: 'ready' } as Clip; clips.set('older', older);
    writer.write.mockRejectedValue(new DOMException('Full', 'QuotaExceededError'));
    expect(states).toEqual([]);
    await recording.begin(session, stream, 720);
    expect(states).toEqual([true]);
    recording.update(false, widget, true);
    expect(Recorder.latest.state).toBe('paused');
    recording.update(false, widget, true);
    recording.update(true, widget, true);
    expect(states).toEqual([true, false, true]);
    Recorder.latest.emit('encoded packet');
    await new Promise(resolve => setTimeout(resolve, 0));
    await recording.stop();
    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(clips.get('older')).toBe(older);
    expect(clips.get(session.id)?.state).toBe('failed');
    expect(session.status).toBe('running');
    expect(track.stop).not.toHaveBeenCalled();
    expect(clone.stop).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.flat().join('')).toContain('録画のみ停止');
    expect(states).toEqual([true, false, true, false]);
  });

  test('the retained bytes stop at the first failed chunk, even when later chunks are queued', async () => {
    const { recording, session, stream, writer, clips } = setup();
    const saved: number[] = [];
    writer.write.mockImplementation(async data => {
      if (data[0] === 66) throw new Error('Write failed');
      saved.push(...data);
    });
    await recording.begin(session, stream, 720);
    for (const chunk of ['A', 'B', 'C']) Recorder.latest.emit(chunk);
    await recording.stop();
    expect(saved).toEqual([65]);
    expect(writer.write).toHaveBeenCalledTimes(2);
    expect(clips.get(session.id)).toMatchObject({ state: 'partial', bytes: 1 });
  });

  test('exceeding the byte limit drains the queued prefix and ignores the final recorder event', async () => {
    const { recording, session, stream, writer, clips } = setup();
    await recording.begin(session, stream, 720);
    Recorder.latest.emit('A');
    const oversized = new Blob();
    Object.defineProperty(oversized, 'size', { value: 32 * 1024 * 1024 });
    Recorder.latest.ondataavailable?.({ data: oversized });
    Recorder.latest.emit('C');
    await recording.stop();
    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(clips.get(session.id)).toMatchObject({ state: 'partial', bytes: 1 });
  });

  test('finishing while reading the epoch never opens a file or claims the camera', async () => {
    const { recording, session, stream, track, store } = setup();
    const epoch = Promise.withResolvers<number>();
    store.epoch.mockReturnValue(epoch.promise);
    const opening = recording.begin(session, stream, 720);
    const stopping = recording.stop();
    epoch.resolve(0);
    await Promise.all([opening, stopping]);
    expect(store.writer).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
    expect(track.clone).not.toHaveBeenCalled();
  });

  test('finishing while opening the writer closes it once and removes the empty file', async () => {
    const { recording, session, stream, track, writer, store, clips } = setup();
    const requested = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<typeof writer>();
    store.writer.mockImplementation(() => { requested.resolve(); return opened.promise; });
    const opening = recording.begin(session, stream, 720);
    await requested.promise;
    const stopping = recording.stop();
    expect(recording.stop()).toBe(stopping);
    opened.resolve(writer);
    await Promise.all([opening, stopping]);
    expect(writer.close).toHaveBeenCalledTimes(1);
    expect(store.remove).toHaveBeenCalledWith('new-recording-g2.mp4');
    expect(track.clone).not.toHaveBeenCalled();
    expect(clips.get(session.id)).toMatchObject({ state: 'failed', bytes: 0 });
  });

  test('commits the finalized file once before removing the original', async () => {
    const { recording, session, stream, store, clips } = setup();
    const completed = 'new-recording-ready-g2.mp4';
    const remux = spyOn(finalization, 'finalizeRecording').mockImplementation(async (_store, clip) => ({ ...clip, file: completed }));
    try {
      let savedBeforeRemoval: string | undefined;
      store.remove.mockImplementation(async () => { savedBeforeRemoval = clips.get(session.id)?.file; });
      await recording.begin(session, stream, 720);
      Recorder.latest.emit('A');
      await recording.stop();
      expect(remux).toHaveBeenCalledTimes(1);
      expect(store.put.mock.calls.filter(([clip]) => clip.file === completed)).toHaveLength(1);
      expect(store.remove).toHaveBeenCalledWith('new-recording-g2.mp4');
      expect(savedBeforeRemoval).toBe(completed);
    } finally { remux.mockRestore(); }
  });

  test('keeps the original when the finalized metadata cannot be saved', async () => {
    const { recording, session, stream, store, clips } = setup();
    const completed = 'new-recording-ready-g2.mp4';
    const remux = spyOn(finalization, 'finalizeRecording').mockImplementation(async (_store, clip) => ({ ...clip, file: completed }));
    try {
      store.put.mockImplementation(async clip => {
        if (clip.file === completed) throw new Error('Commit failed');
        clips.set(clip.id, structuredClone(clip));
      });
      await recording.begin(session, stream, 720);
      Recorder.latest.emit('A');
      await recording.stop();
      expect(store.remove.mock.calls).toEqual([[completed]]);
      expect(clips.get(session.id)).toMatchObject({ file: 'new-recording-g2.mp4', state: 'partial', bytes: 1 });
    } finally { remux.mockRestore(); }
  });
});
