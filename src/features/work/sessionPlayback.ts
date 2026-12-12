import { pauseSession, resumeSession, type Reading, type Session } from './model';
import { advanceWithRestCue } from './sessionSound';

export type PlaybackAction = 'pause' | 'resume';

/** Returns true when the action changes the session or its final tick completes it. */
export function applyPlaybackAction(session: Session, action: PlaybackAction, now: number, reading: Reading, onRest: () => unknown) {
  const from = action === 'pause' ? 'running' : 'paused';
  if (session.status !== from) return false;

  advanceWithRestCue(session, now, reading, onRest);
  if (action === 'pause') pauseSession(session, reading);
  else resumeSession(session);
  return true;
}
