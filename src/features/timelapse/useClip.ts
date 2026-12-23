import { useEffect, useState } from 'react';
import { activeSpace, scopedDatabase } from '../accounts/localScope';
import type { Clip } from './model';
import { openTimelapseStore } from './platform';
import type { TimelapseStore } from './storage';

const changeEvent = 'piiin:timelapse-change';
let channel: BroadcastChannel | undefined;

function openChannel(name: string) {
  // Some embedded views only support the in-window event.
  try { return new BroadcastChannel(name); } catch { return undefined; }
}

function changeChannel(space: string) {
  const name = scopedDatabase('piiin-timelapse', space);
  if (channel?.name !== name) {
    channel?.close();
    channel = openChannel(name);
  }
  return channel;
}

export function notifyClipsChanged(space = activeSpace()) {
  if (space !== activeSpace()) {
    // A recorder can finish saving after its profile has been closed.
    const previous = openChannel(scopedDatabase('piiin-timelapse', space));
    try { previous?.postMessage(changeEvent); } finally { previous?.close(); }
    return true;
  }
  changeChannel(space)?.postMessage(changeEvent);
  return window.dispatchEvent(new Event(changeEvent));
}

export function useClip(id: string, provided?: TimelapseStore) {
  const [clip, setClip] = useState<Clip | null | undefined>(undefined);
  const [error, setError] = useState('');
  const space = activeSpace();

  useEffect(() => {
    let revision = 0;
    let retry: ReturnType<typeof setTimeout>;
    async function update() {
      clearTimeout(retry);
      const request = ++revision;
      try {
        const store = provided ?? await openTimelapseStore(space);
        if (request !== revision) return;
        const value = await store.get(id);
        if (request !== revision) return;
        setClip(value);
        setError('');
        if (value?.state !== 'recording') return;
      } catch {
        if (request !== revision) return;
        setClip(null);
        setError('動画の記録を読み込めませんでした');
      }
      retry = setTimeout(update, 1500);
    }

    const changes = changeChannel(space);
    const onMessage = ({ data }: MessageEvent) => {
      // Older tabs already broadcast these two reset messages after committing.
      if (data === changeEvent || data === 'clear' || typeof data?.clearBefore === 'number') void update();
    };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void update(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void update(); };
    changes?.addEventListener('message', onMessage);
    window.addEventListener(changeEvent, update);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', onVisible);
    setClip(undefined);
    setError('');
    void update();
    return () => {
      ++revision;
      clearTimeout(retry);
      changes?.removeEventListener('message', onMessage);
      window.removeEventListener(changeEvent, update);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [id, provided, space]);
  return { clip, error };
}
