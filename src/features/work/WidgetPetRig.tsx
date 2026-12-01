import { useEffect, useRef, useState } from 'react';
import lottie from 'lottie-web';
import { t, useAppLanguage } from '../i18n';
import { character } from './CharacterCard';
import { widgetArtworkPose, WIDGET_STILL, WIDGET_TRANSITIONS, type WidgetPose } from './widgetPresentation';
import { companionAsset, companionId, WIDGET_SCENES, type WidgetScene } from './widgetScenes';

export function WidgetPetRig({ pose, characterId, scene }: {pose: WidgetPose; characterId?: string; scene?: WidgetScene}) {
  useAppLanguage();
  const id = companionId(characterId);
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string>();
  const desired = useRef({pose, scene});
  desired.current = {pose, scene};
  const drive = useRef<() => void>(() => {});
  useEffect(() => {
    if (!container.current) return;
    const target = container.current;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const player = lottie.loadAnimation({container:target, renderer:'svg', loop:false, autoplay:false,
      path:companionAsset(id), rendererSettings:{preserveAspectRatio:'xMidYMax meet'}});
    let ready = false, current = widgetArtworkPose(desired.current.pose);
    let playing: 'transition' | 'special' | undefined;
    let lastScene: string | undefined;
    const settle = () => {
      playing = undefined;
      player.resetSegments(true);
      player.goToAndStop(WIDGET_STILL[current], true);
      target.dataset.settledPose = current;
      delete target.dataset.motion;
    };
    const play = (name: string, range: number[]) => {
      delete target.dataset.settledPose;
      target.dataset.motion = name;
      player.playSegments([range[0], range[1]+1], true);
    };
    const advance = () => {
      if (!ready) return;
      const {pose, scene} = desired.current;
      const next = widgetArtworkPose(pose);
      if (pose !== 'good' || reduced.matches) lastScene = scene?.id ?? lastScene;
      if (reduced.matches) { current = next; settle(); return; }
      // Functional alerts interrupt a vignette even when the alert uses the neutral face.
      if (playing === 'special' && pose !== 'good') settle();
      if (playing) return;
      if (current !== next) {
        const transition = current + ':' + next;
        current = next;
        playing = 'transition';
        play(transition, WIDGET_TRANSITIONS[transition]);
      } else if (pose === 'good' && scene && scene.id !== lastScene) {
        lastScene = scene.id;
        playing = 'special';
        play(scene.kind, WIDGET_SCENES[scene.kind]);
      }
    };
    const loaded = () => {
      ready = true; current = widgetArtworkPose(desired.current.pose);
      setFailed(undefined); settle(); advance();
    };
    const complete = () => { settle(); advance(); };
    const fail = () => setFailed(id);
    drive.current = advance;
    player.addEventListener('DOMLoaded', loaded);
    player.addEventListener('complete', complete);
    player.addEventListener('data_failed', fail);
    reduced.addEventListener('change', advance);
    return () => {
      ready = false; drive.current = () => {}; reduced.removeEventListener('change', advance);
      player.removeEventListener('data_failed', fail);
      player.destroy();
    };
  }, [id]);
  useEffect(() => { drive.current(); }, [pose, scene?.id, scene?.kind]);
  const item = character(id);
  const label = pose === 'rest' ? t('休憩中の{0}', {0:item.name})
    : pose === 'paused' ? t('目を閉じた{0}', {0:item.name}) : item.name;
  return <div className="work-widget-rig" role="img" aria-label={label} data-character={id}>
    <div ref={container} style={{width:'100%', height:'100%'}} />
    {failed === id && <svg viewBox="0 0 860 1280" aria-hidden="true" style={{position:'absolute', inset:0}}>
      <image href={item.portraitSrc} x="290" width="636" height="1022" />
    </svg>}
  </div>;
}
