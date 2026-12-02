import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Widget, type WidgetState, type WidgetAction } from '../features/work/Widget';
import { widgetPose } from '../features/work/widgetPresentation';
import '../features/work/work.css';
import './work-overlay.css';

type Snapshot = { value: WidgetState | null; generation: number };

export function WorkOverlayApp() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    const apply = (next: Snapshot) => {
      if (!cancelled) setSnapshot(previous => !previous || next.generation > previous.generation ? next : previous);
    };
    void (async () => {
      const unlisten = await listen<Snapshot>('work:widget', event => apply(event.payload));
      if (cancelled) { unlisten(); return; }
      stop = unlisten;
      apply(await invoke<Snapshot>('work_widget_get'));
    })().catch(() => { if (!cancelled) setError('接続を確認してください'); });
    return () => { cancelled = true; stop?.(); };
  }, []);
  const state = snapshot?.value;
  const pose = state ? widgetPose(state) : null;
  const sessionId = state?.sessionId;
  useEffect(() => {
    if (!sessionId || pose === 'bad') return;
    // Leave the expanded window in place until the recovery morph fits the compact window.
    const timer = window.setTimeout(() => { void invoke('work_widget_compact', { sessionId }).catch(() => setError('表示サイズを調整できませんでした')); }, 3100);
    return () => clearTimeout(timer);
  }, [pose, sessionId]);
  const exitGeneration = snapshot?.value === null ? snapshot.generation : undefined;
  const hidden = useCallback(() => {
    if (exitGeneration !== undefined) void invoke('work_widget_exit_complete', { generation: exitGeneration }).catch(() => setError('接続を確認してください'));
  }, [exitGeneration]);
  async function action(value: WidgetAction) {
    if (!state) return;
    try { await invoke('work_widget_action', { sessionId: state.sessionId, action: value }); }
    catch { setError('メイン画面で操作してください'); }
  }
  return <><Widget state={state ?? null} native onHidden={hidden} onAction={value => void action(value)} onDrag={() => { void invoke('overlay_start_drag').catch(() => setError('移動できませんでした')); }} />{state && error && <button className="work-overlay-error" onClick={() => void action('open')}>{error}</button>}</>;
}
