import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { activeSpace, scopedDatabase, setActiveSpace } from '../src/features/accounts/localScope';
import type { Clip } from '../src/features/timelapse/model';
import type { TimelapseStore } from '../src/features/timelapse/storage';
import { notifyClipsChanged, useClip } from '../src/features/timelapse/useClip';

const browser = new Window({ url: 'https://example.test/app' });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let value: Clip | null;
const get = mock(async (_id: string): Promise<Clip | null> => value);
const store = { get } as TimelapseStore;
// Leave the event loop used by React's act() and BroadcastChannel on real time.
let now = 0, nextId = 0;
const pending = new Map<number, { at: number; run: () => void; interval?: number }>();
function schedule(run: () => void, delay = 0, interval?: number) {
  const id = ++nextId;
  pending.set(id, { at: now + delay, run, interval });
  return id;
}
const cancel = (id: number) => pending.delete(id);
const globals = {
  window: browser, document: browser.document, Event: browser.Event, IS_REACT_ACT_ENVIRONMENT: true,
  setTimeout: schedule, clearTimeout: cancel,
  setInterval: (run: () => void, delay: number) => schedule(run, delay, delay), clearInterval: cancel,
};
async function advance(ms: number) {
  const end = now + ms;
  for (;;) {
    const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
    if (!next || next[1].at > end) break;
    const [id, timer] = next;
    now = timer.at;
    if (timer.interval) timer.at += timer.interval;
    else pending.delete(id);
    await act(async () => timer.run());
  }
  now = end;
}
let originalGlobals: Map<string, PropertyDescriptor | undefined>;
let previousSpace: string;

beforeEach(() => {
  originalGlobals = new Map(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.assign(globalThis, globals);
  previousSpace = activeSpace();
  setActiveSpace('clip-test');
  now = 0;
  host = document.createElement('div');
  root = createRoot(host);
  value = null;
  get.mockReset().mockImplementation(async () => value);
});
afterEach(async () => {
  await act(() => root.unmount());
  pending.clear();
  setActiveSpace(previousSpace);
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const clip = (state: Clip['state']) => ({ id: 'session', state } as Clip);
function Probe({ id }: { id: string }) {
  const { clip, error } = useClip(id, store);
  return <output>{error || (clip === undefined ? 'loading' : clip?.state ?? 'missing')}</output>;
}
const render = (id = 'session') => act(async () => root.render(<Probe id={id} />));

for (const state of [null, 'ready', 'partial', 'failed'] as const) {
  test(`idle ${state ?? 'missing'} clip is read once over 60 seconds`, async () => {
    value = state && clip(state);
    await render();
    await advance(60_000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe(state ?? 'missing');
  });
}

test('a temporary read failure retries, follows a recording and stops after finalization', async () => {
  get.mockRejectedValueOnce(new Error('database temporarily unavailable'));
  await render();
  expect(host.textContent).toContain('読み込めませんでした');
  value = clip('recording');
  await advance(1499);
  expect(get).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(host.textContent).toBe('recording');
  await advance(1500);
  value = clip('ready');
  await advance(1500);
  await advance(60_000);
  expect(host.textContent).toBe('ready');
  expect(get).toHaveBeenCalledTimes(4);
});

test('a delayed save refreshes the same window and also notifies another window', async () => {
  const peer = new BroadcastChannel(scopedDatabase('piiin-timelapse'));
  try {
    await render();
    expect(host.textContent).toBe('missing');
    value = clip('ready');
    const received = new Promise(resolve => peer.addEventListener('message', event => resolve(event.data), { once: true }));
    await act(async () => {
      notifyClipsChanged();
      expect(await received).toBe('piiin:timelapse-change');
    });
    expect(host.textContent).toBe('ready');
    await advance(60_000);
    expect(get).toHaveBeenCalledTimes(2);
  } finally { peer.close(); }
});

test('other windows can publish a new save and both generations of reset messages', async () => {
  const peer = new BroadcastChannel(scopedDatabase('piiin-timelapse'));
  const notifyFromPeer = async (data: unknown, next: Clip | null) => {
    const read = new Promise<void>(resolve => get.mockImplementationOnce(async () => {
      resolve();
      return next;
    }));
    await act(async () => { peer.postMessage(data); await read; });
    expect(host.textContent).toBe(next?.state ?? 'missing');
  };
  try {
    await render();
    await notifyFromPeer('piiin:timelapse-change', clip('ready'));
    await notifyFromPeer('clear', null);
    await notifyFromPeer('piiin:timelapse-change', clip('partial'));
    await notifyFromPeer({ clearBefore: 2 }, null);
    expect(get).toHaveBeenCalledTimes(5);
  } finally { peer.close(); }
});

test('a late save after switching accounts keeps the current subscription and notifies only the old profile', async () => {
  const previous = new BroadcastChannel(scopedDatabase('piiin-timelapse', 'previous'));
  const current = new BroadcastChannel(scopedDatabase('piiin-timelapse'));
  try {
    await render();
    const received = new Promise(resolve => previous.addEventListener('message', event => resolve(event.data), { once: true }));
    await act(async () => {
      notifyClipsChanged('previous');
      expect(await received).toBe('piiin:timelapse-change');
    });
    expect(get).toHaveBeenCalledTimes(1);
    const read = new Promise<void>(resolve => get.mockImplementationOnce(async () => {
      resolve();
      return clip('ready');
    }));
    await act(async () => { current.postMessage('piiin:timelapse-change'); await read; });
    expect(host.textContent).toBe('ready');
  } finally { previous.close(); current.close(); }
});

test('a resumed tab and a freshly mounted view re-read their saved state without a change signal', async () => {
  await render();
  value = clip('partial');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(host.textContent).toBe('partial');
  value = null;
  await act(async () => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); });
  expect(host.textContent).toBe('missing');
  value = clip('ready');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(host.textContent).toBe('ready');
  await act(() => root.render(null));
  value = null;
  await render();
  expect(host.textContent).toBe('missing');
  await advance(60_000);
  expect(get).toHaveBeenCalledTimes(5);
});

test('outdated reads cannot undo a newer save or restart polling after unmount', async () => {
  const older = Promise.withResolvers<Clip | null>();
  get.mockReturnValueOnce(older.promise);
  await render();
  expect(host.textContent).toBe('loading');
  value = clip('ready');
  await act(async () => { notifyClipsChanged(); });
  await act(async () => older.resolve(clip('recording')));
  expect(host.textContent).toBe('ready');
  await advance(60_000);
  expect(get).toHaveBeenCalledTimes(2);

  const changing = Promise.withResolvers<Clip | null>();
  get.mockReturnValueOnce(changing.promise);
  await render('next');
  await act(() => root.render(null));
  await act(async () => changing.reject(new Error('late error')));
  await act(async () => { notifyClipsChanged(); });
  await advance(60_000);
  expect(get).toHaveBeenCalledTimes(3);
});
