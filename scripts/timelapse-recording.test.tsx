import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { TimelapseStore } from '../src/features/timelapse/storage';
import type { WidgetState } from '../src/features/work/Widget';
import { createSession, DEFAULT_TIMER, type Baseline, type Session } from '../src/features/work/model';

const browser = new Window({ url: 'https://example.test/app' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, IS_REACT_ACT_ENVIRONMENT: true,
  Event: browser.Event, EventTarget: browser.EventTarget,
  matchMedia: () => ({ matches: false }),
});

class Stream {
  clones = 0;
  getVideoTracks() {
    return [{
      readyState: 'live', getSettings: () => ({ height: 720 }),
      clone: () => {
        this.clones++;
        return { getSettings: () => ({ height: 720 }), stop() {} };
      },
    }];
  }
}
class Recorder extends EventTarget {
  static isTypeSupported() { return true; }
  state = 'inactive';
  start() { this.state = 'recording'; }
  pause() { this.state = 'paused'; }
  resume() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
}
Object.assign(globalThis, { MediaStream: Stream, MediaRecorder: Recorder });
const openStore = mock<() => Promise<TimelapseStore>>();
mock.module('../src/features/timelapse/platform', () => ({ openTimelapseStore: openStore }));
const { useTimelapseRecording } = await import('../src/features/timelapse/useTimelapseRecording');

const session = (id: string) => createSession(id, DEFAULT_TIMER, 1, {} as Baseline);
function measurement() {
  openStore.mockReset();
  const notices: string[] = [];
  const notify = (message: string) => notices.push(message);
  const stream = new Stream();
  const videoRef = { current: { srcObject: stream } as unknown as HTMLVideoElement };
  const host = document.createElement('div');
  const root = createRoot(host);
  let stopRecording: () => Promise<void>;
  function Measure({ value, visible }: { value: Session; visible: boolean }) {
    const widget: WidgetState = {
      sessionId: value.id, phase: value.phase, paused: value.status !== 'running', bad: false, badSince: null,
      remainingMs: value.remainingMs, durationMs: 60000, cycle: value.cycle, cycles: 2,
    };
    const capture = useTimelapseRecording({
      session: value, widget, widgetVisible: visible, onScreen: true, videoRef, enabled: true, quality: 720, notify,
    });
    stopRecording = capture.stopRecording;
    return <span>{capture.recording ? 'recording' : 'idle'}</span>;
  }
  return {
    stream, notices, host,
    show: (value: Session, visible = true) => act(async () => { root.render(<Measure value={value} visible={visible} />); }),
    stop: () => stopRecording(),
    unmount: () => act(async () => { root.unmount(); }),
  };
}

test('ending or replacing a measurement before storage opens cannot start an obsolete capture', async () => {
  const app = measurement();
  const first = Promise.withResolvers<TimelapseStore>();
  const second = Promise.withResolvers<TimelapseStore>();
  openStore.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  try {
    await app.show(session('old'));
    await app.show(session('new'));
    await act(async () => { first.reject(new Error('old open failed')); });
    expect(app.notices).toEqual([]);
    await act(async () => { await app.stop(); });
    await act(async () => { second.resolve({} as TimelapseStore); });
    // A pending result write can still deliver one last running widget render.
    await app.show(session('new'), false);
    expect(app.stream.clones).toBe(0);
    expect(app.host.textContent).toBe('idle');
    expect(openStore).toHaveBeenCalledTimes(2);
  } finally { await app.unmount(); }
});

test('a delayed start uses the latest pause state and one recorder across focus intervals', async () => {
  const app = measurement();
  const pending = Promise.withResolvers<TimelapseStore>();
  openStore.mockReturnValue(pending.promise);
  const close = mock(async () => {});
  const store = {
    epoch: async () => 0,
    writer: async () => ({ close }),
    remove: async () => {},
    put: async () => {},
  } as unknown as TimelapseStore;
  const focus = session('recording');
  try {
    await app.show(focus);
    await app.show({ ...focus, status: 'paused' });
    await act(async () => { pending.resolve(store); });
    expect(app.host.textContent).toBe('idle');
    await app.show(focus, false);
    expect(app.host.textContent).toBe('recording');
    await app.show({ ...focus, phase: 'rest' });
    expect(app.host.textContent).toBe('idle');
    await app.show({ ...focus, status: 'recalibrating' });
    await app.show({ ...focus, cycle: 2 });
    expect(app.host.textContent).toBe('recording');
    await app.show({ ...focus, status: 'completed' });
    await app.stop();
    expect(app.host.textContent).toBe('idle');
    expect(app.stream.clones).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(app.notices).toEqual([]);
  } finally { await app.unmount(); }
});

test('recovery skips a file being finalized and the next measurement can start immediately', async () => {
  const { recoverTimelapses } = await import('../src/features/timelapse/mediaRecovery');
  const app = measurement();
  const closing = Promise.withResolvers<void>();
  const recover = mock(async () => {});
  const store = {
    epoch: async () => 0, put: async () => {}, recover,
    writer: async () => ({ close: () => closing.promise }),
  } as unknown as TimelapseStore;
  openStore.mockResolvedValue(store);
  const previous = Object.getOwnPropertyDescriptor(navigator, 'locks');
  let writers = 0;
  const locks = {
    async request(name: string, options: LockOptions, run: LockGrantedCallback) {
      if (options.mode !== 'shared') return run(writers ? null : { name } as Lock);
      writers++;
      try { return await run({ name } as Lock); } finally { writers--; }
    },
  };
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  try {
    await app.show(session('first'));
    await app.show({ ...session('first'), status: 'completed' });
    await recoverTimelapses('legacy');
    expect(recover).not.toHaveBeenCalled();
    await app.show(session('second'));
    expect(app.host.textContent).toBe('recording');
    expect(app.stream.clones).toBe(2);
    await act(async () => {
      const saved = app.stop();
      closing.resolve();
      await saved;
    });
    await recoverTimelapses('legacy');
    expect(recover).toHaveBeenCalledTimes(1);
  } finally {
    closing.resolve();
    await app.unmount();
    if (previous) Object.defineProperty(navigator, 'locks', previous);
    else Reflect.deleteProperty(navigator, 'locks');
  }
});
