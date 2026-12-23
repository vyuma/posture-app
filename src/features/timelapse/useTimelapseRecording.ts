import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { activeSpace } from '../accounts/localScope';
import type { Session } from '../work/model';
import type { WidgetState } from '../work/Widget';
import type { TimelapseSettings } from './model';
import { acquireMediaUse } from './mediaRecovery';
import { openTimelapseStore } from './platform';
import { recordingAllowed, TimelapseRecorder } from './recorder';
import { notifyClipsChanged } from './useClip';

type RecordingInput = Pick<TimelapseSettings, 'enabled' | 'quality'> & {
  session: Session | null;
  widget: WidgetState | null;
  widgetVisible: boolean;
  onScreen: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  notify: (message: string) => void;
};

type Capture = {
  space: string;
  stopped: boolean;
  active: boolean;
  widget: WidgetState;
  visible: boolean;
  recorder?: TimelapseRecorder;
};

export function useTimelapseRecording({
  session, widget, widgetVisible, onScreen, videoRef, enabled, quality, notify,
}: RecordingInput) {
  const [recording, setRecording] = useState(false);
  const capture = useRef<Capture | null>(null);
  const closing = useRef(Promise.resolve());
  const id = enabled && session?.status !== 'completed' && session?.status !== 'interrupted' ? session?.id : undefined;
  const generation = session?.generation;
  const active = recordingAllowed(session, onScreen);

  const stopRecording = useCallback(() => {
    const previous = capture.current;
    if (!previous || previous.stopped) return closing.current;
    previous.stopped = true;
    if (previous.recorder) {
      setRecording(false);
      const saving = previous.recorder.stop().catch(() => {
        notify('動画の保存を完了できませんでした。姿勢・カードの記録は保存されます。');
      });
      const guarded = acquireMediaUse(previous.space).then(release => saving.finally(release));
      // A reset must also wait for earlier recordings that are still being saved.
      closing.current = Promise.all([closing.current, guarded]).then(() => {});
    }
    return closing.current;
  }, [notify]);

  useEffect(() => () => {
    void stopRecording();
    capture.current = null;
  }, [id, stopRecording]);

  useEffect(() => {
    if (!id || generation === undefined || !widget) return;
    const visible = widgetVisible && onScreen;
    const current = capture.current;
    if (current?.stopped) return;
    if (current) {
      current.active = active;
      current.widget = widget;
      current.visible = visible;
      current.recorder?.update(active, widget, visible);
      return;
    }
    if (!active) return;

    const next: Capture = { space: activeSpace(), stopped: false, active, widget, visible };
    capture.current = next;
    const stream = videoRef.current?.srcObject;
    if (!(stream instanceof MediaStream)) {
      notify('カメラ映像を記録できません。姿勢測定は続けられます。');
      return;
    }
    void openTimelapseStore(next.space).then(store => {
      if (next.stopped) return;
      const recorder = new TimelapseRecorder(store, notify, () => notifyClipsChanged(next.space), value => {
        if (!next.stopped) setRecording(value);
      });
      next.recorder = recorder;
      // The user may have paused or hidden the widget while storage was opening.
      recorder.update(next.active, next.widget, next.visible);
      return recorder.begin({ id, generation }, stream, quality);
    }).catch(cause => {
      if (!next.stopped) notify(cause instanceof Error ? cause.message : '録画を開始できませんでした');
    });
  }, [id, generation, active, widget, widgetVisible, onScreen, videoRef, quality, notify]);

  return { recording, stopRecording };
}
