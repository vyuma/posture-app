import { expect, mock, test } from 'bun:test';
import { advanceSession, createSession, NO_READING, type Baseline } from '../src/features/work/model';
import { applyPlaybackAction } from '../src/features/work/sessionPlayback';

const baseline = { stats: {}, headWidthRatio: 0.8 } as Baseline;
const good = { valid: true, good: true, deviation: 0 };

function sessionWithClock(cycles: number) {
  const session = createSession('widget', { focusMinutes: 1, restMinutes: 1, cycles }, 0, baseline);
  advanceSession(session, 0, good);
  return session;
}

test('duplicate widget actions preserve the requested state, clock, and event history', () => {
  const session = sessionWithClock(2);
  const onRest = mock(() => {});
  expect(applyPlaybackAction(session, 'pause', 500, good, onRest)).toBe(true);
  expect(session.status).toBe('paused');
  expect(session.goodMs).toBe(500);
  const paused = structuredClone(session);
  expect(applyPlaybackAction(session, 'pause', 800, NO_READING, onRest)).toBe(false);
  expect(session).toEqual(paused);

  expect(applyPlaybackAction(session, 'resume', 1_500, good, onRest)).toBe(true);
  expect(session.status).toBe('running');
  expect(session.elapsedMs).toBe(1_500);
  expect(session.goodMs).toBe(500);
  const running = structuredClone(session);
  expect(applyPlaybackAction(session, 'resume', 1_600, NO_READING, onRest)).toBe(false);
  expect(session).toEqual(running);
  expect(onRest).not.toHaveBeenCalled();
});

test('a pause at a timer boundary preserves the rest cue or completes the last cycle', () => {
  const onRest = mock(() => {});
  const remainingCycles = sessionWithClock(2);
  expect(applyPlaybackAction(remainingCycles, 'pause', 60_000, good, onRest)).toBe(true);
  expect(remainingCycles.status).toBe('paused');
  expect(remainingCycles.phase).toBe('rest');
  expect(onRest).toHaveBeenCalledTimes(1);
  expect(applyPlaybackAction(remainingCycles, 'pause', 60_100, good, onRest)).toBe(false);
  expect(onRest).toHaveBeenCalledTimes(1);

  const lastCycle = sessionWithClock(1);
  expect(applyPlaybackAction(lastCycle, 'pause', 60_000, good, onRest)).toBe(true);
  expect(lastCycle.status).toBe('completed');
  expect(lastCycle.events.map(event => event.kind)).toEqual(['start', 'finish']);
  expect(onRest).toHaveBeenCalledTimes(1);
  expect(applyPlaybackAction(lastCycle, 'resume', 60_100, good, onRest)).toBe(false);
});
