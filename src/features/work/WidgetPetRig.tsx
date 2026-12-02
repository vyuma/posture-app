import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import lottie from 'lottie-web';
import { t, useAppLanguage } from '../i18n';
import timing from '../../../shared/widget-motion.json';
import { character } from './CharacterCard';
import { widgetArtworkPose, WIDGET_STILL, WIDGET_TRANSITIONS, type WidgetPose } from './widgetPresentation';
import { companionAsset, companionId, WIDGET_SCENES, type WidgetScene } from './widgetScenes';

type RigProps = {
  pose: WidgetPose; characterId?: string; scene?: WidgetScene;
  presence?: 'visible' | 'exiting'; onExited?: () => void;
};
type Clip = { kind: 'transition' | 'special' } | { kind: 'presence'; entering: boolean; forward: boolean };

export function WidgetPetRig(props: RigProps) {
  useAppLanguage();
  const { pose, characterId } = props;
  const id = companionId(characterId);
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string>();
  const desired = useRef(props);
  const drive = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    desired.current = props;
    drive.current();
  }, [pose, props.scene?.id, props.scene?.kind, props.presence, props.onExited, id]);

  useEffect(() => {
    if (!container.current) return;
    const target = container.current;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const player = lottie.loadAnimation({container:target, renderer:'svg', loop:false, autoplay:false,
      path:companionAsset(id), rendererSettings:{preserveAspectRatio:'xMidYMax meet'}});
    let ready = false, disposed = false, current = widgetArtworkPose(desired.current.pose);
    let playing: Clip | undefined, lastScene: string | undefined;
    const settled = () => {
      playing = undefined;
      player.resetSegments(true);
      player.goToAndStop(WIDGET_STILL[current], true);
      target.dataset.settledPose = current;
      delete target.dataset.motion;
    };
    const play = (clip: Clip, name: string, range: number[]) => {
      playing = clip;
      delete target.dataset.settledPose;
      target.dataset.motion = name;
      player.playSegments([range[0], range[1]+1], true);
    };
    function visibility(entering: boolean) {
      // Warning uses the neutral artwork with the warning geometry. Paused has its own upright, closed-eye entry.
      const pose = entering || (current === 'good' && desired.current.pose === 'bad') ? desired.current.pose : current;
      const range = entering ? timing.entrances[pose] : timing.exits[pose];
      play({kind:'presence', entering, forward:true}, (entering ? 'enter_' : 'exit_') + pose, range);
    }
    const advance = () => {
      if (disposed) return;
      const { pose, scene, presence, onExited } = desired.current;
      const visible = presence !== 'exiting';
      const next = widgetArtworkPose(pose);
      if (pose !== 'good' || !visible || reduced.matches) lastScene = scene?.id ?? lastScene;
      if (!ready || reduced.matches || (!visible && document.hidden)) {
        if (!visible) { player.pause(); playing = undefined; onExited?.(); }
        else if (ready) { current = next; settled(); }
        return;
      }
      if (playing?.kind === 'presence') {
        const forward = visible === playing.entering;
        if (playing.forward !== forward) {
          // Reverse this same curve from its current frame, including on a second toggle.
          playing.forward = forward;
          player.setDirection(forward ? 1 : -1);
        }
        return;
      }
      if (playing?.kind === 'special' && (pose !== 'good' || !visible)) settled();
      if (playing) return;
      if (!visible) { visibility(false); return; }
      if (current !== next) {
        const transition = current + ':' + next;
        current = next;
        play({kind:'transition'}, transition, WIDGET_TRANSITIONS[transition]);
      } else if (pose === 'good' && scene && scene.id !== lastScene) {
        lastScene = scene.id;
        play({kind:'special'}, scene.kind, WIDGET_SCENES[scene.kind]);
      }
    };
    const loaded = () => {
      if (disposed) return;
      ready = true; current = widgetArtworkPose(desired.current.pose);
      setFailed(undefined);
      if (desired.current.presence === 'visible' && !reduced.matches) visibility(true);
      else { settled(); advance(); }
      target.style.visibility = 'visible';
    };
    const complete = () => {
      if (disposed) return;
      if (playing?.kind === 'presence' && desired.current.presence === 'exiting') {
        playing = undefined;
        desired.current.onExited?.();
        return;
      }
      settled();
      advance();
    };
    const fail = () => {
      if (disposed) return;
      ready = false;
      setFailed(id);
      if (desired.current.presence === 'exiting') desired.current.onExited?.();
    };
    drive.current = advance;
    player.addEventListener('DOMLoaded', loaded);
    player.addEventListener('complete', complete);
    player.addEventListener('data_failed', fail);
    reduced.addEventListener('change', advance);
    document.addEventListener('visibilitychange', advance);
    return () => {
      disposed = true; drive.current = () => {};
      reduced.removeEventListener('change', advance);
      document.removeEventListener('visibilitychange', advance);
      player.removeEventListener('DOMLoaded', loaded);
      player.removeEventListener('complete', complete);
      player.removeEventListener('data_failed', fail);
      player.destroy();
    };
  }, [id]);
  const item = character(id);
  const label = pose === 'rest' ? t('休憩中の{0}', {0:item.name})
    : pose === 'paused' ? t('目を閉じた{0}', {0:item.name}) : item.name;
  return <div className="work-widget-rig" role="img" aria-label={label} data-character={id}>
    <div key={id} ref={container} style={{width:'100%', height:'100%', visibility:'hidden'}} />
    {failed === id && <svg viewBox="0 0 860 1280" aria-hidden="true" style={{position:'absolute', inset:0}}>
      <image href={item.portraitSrc} x="290" width="636" height="1022" />
    </svg>}
  </div>;
}
