// Each character is a self-contained transparent animation. Frame ranges are shared with the widget.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { EXPRESSION_POSES } from './anago-expression-source.mjs';
import { makeSegmentLayers } from './build-anago-overlay-lottie.mjs';
import { portraitWidgetRig } from './anago-widget-portraits.mjs';
import { portraitSleepLayer, fixShimaSleep } from './anago-widget-art/sleep.mjs';
import { rareWidgetRig } from './anago-widget-rare.mjs';

const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const { still, transitions, scenes, entrances, exits } = json('../shared/widget-motion.json');
const endFrame = exits.paused[1] + 1;
const fixed = k => ({a: 0, k});
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const valueArray = value => Array.isArray(value) ? value : [value];

function keys(points) {
  const ordered = [...points].sort(([a], [b]) => a - b);
  if (ordered.every(([, value]) => same(value, ordered[0][1]))) return fixed(ordered[0][1]);
  // Keep both ends of a hold, so the next expression starts at its authored frame.
  const beats = ordered.filter(([, value], i) => i === 0 || i === ordered.length - 1 ||
    !same(ordered[i-1][1], value) || !same(value, ordered[i+1][1]));
  return {a: 1, k: beats.map(([t, value], i) => {
    const s = valueArray(value), next = beats[i+1];
    if (!next) return {t, s};
    if (same(value, next[1]) || next[0] === t + 1) return {t, s, h: 1};
    return {t, s, e: valueArray(next[1]), o: {x: [.36], y: [0]}, i: {x: [.28], y: [1]}};
  })};
}

function track(neutral, changes = {}) {
  const pose = name => changes[name] ?? neutral;
  const points = new Map(Object.entries(still).map(([name, frame]) => [frame, pose(name)]));
  for (const intervals of [entrances, exits]) {
    for (const [name, [a, b]] of Object.entries(intervals)) {
      const visiblePose = pose(name === 'bad' ? 'good' : name);
      points.set(a, visiblePose);
      points.set(b, visiblePose);
    }
  }
  for (const [transition, [a, b]] of Object.entries(transitions)) {
    const [from, to] = transition.split(':');
    points.set(a, pose(from)); points.set(b, pose(to));
  }
  for (const [name, [a, b]] of Object.entries(scenes)) {
    points.set(a, neutral); points.set(b, neutral);
    for (const [progress, value] of changes[name] ?? []) {
      if (!(progress >= 0 && progress <= 1)) throw new Error(`Invalid ${name} cue ${progress}`);
      points.set(Math.round(a + (b-a)*progress), value);
    }
  }
  return keys(points);
}

function transformLayer(ind, name, ks) {
  return {ty: 3, ind, nm: name, ddd: 0, sr: 1, st: 0, ip: 0, op: endFrame,
    ks: {o: fixed(100), a: fixed([0,0,0]), s: fixed([100,100,100]), r: fixed(0), p: fixed([0,0,0]), ...ks}};
}

function arrivalAndDeparture(ind) {
  const offset = new Map([[0, [0, 0, 0]]]);
  const hidden = [0, 1200, 0], shown = [0, 0, 0];
  for (const [a, b] of Object.values(entrances)) {
    offset.set(a, hidden); offset.set(a + 22, [0, -12, 0]); offset.set(b, shown);
  }
  for (const [a, b] of Object.values(exits)) {
    offset.set(a, shown); offset.set(a + 7, [0, -6, 0]); offset.set(b, hidden);
  }
  // The previous departure ends just before the ordinary transitions begin.
  offset.set(transitions['good:bad'][0], shown);
  offset.set(still.rest, shown);
  offset.set(scenes.daily[1], shown);
  return transformLayer(ind, 'Widget / arrival and departure', { p: keys(offset) });
}

function portraitComposition(rig, id) {
  const {layers, assets = []} = rig;
  let index = Math.max(...layers.map(l => l.ind)) + 1;
  const root = transformLayer(index++, 'Posture / planted stem', {
    a: fixed([360, 949, 0]), p: fixed([650, 949, 0]),
    r: track(0, {bad:2.5, doze:[[.22,-1.2],[.55,-6],[.63,-5.8],[.71,1.4],[.85,0]]}),
    s: track([100,100,100], {doze:[[.55,[101,97,100]],[.71,[100,100.5,100]]]}),
  });
  for (const l of layers) if (l.parent == null) l.parent = root.ind;
  const sleep = structuredClone(normalSource.layers.find(l => l.ip === still.rest && l.nm.endsWith(' / Sleep Zs')));
  sleep.ind = index++; sleep.nm = 'Rest / sleeping'; sleep.ip = 0; sleep.op = endFrame;
  portraitSleepLayer(sleep, track);
  const entry = arrivalAndDeparture(index);
  root.parent = entry.ind; sleep.parent = entry.ind;
  return {v:'5.13.0', fr:30, ip:0, op:endFrame, w:860, h:1280, ddd:0,
    nm:`PiiiN / ${id} widget`, assets, layers:[sleep, ...layers, root, entry]};
}

const normalSource = json('../public/animations/anago/normal-nago/widget-states-v2.json');
function normalComposition() {
  const animation = structuredClone(normalSource);
  animation.op = endFrame;
  let index = Math.max(...animation.layers.map(l => l.ind)) + 1;
  // Reuse Shima's exact still artwork for each arrival. Warnings show the
  // neutral face while the host supplies the size change and shake.
  const visibilityStarts = new Set([...Object.values(entrances), ...Object.values(exits)].map(([a]) => a));
  animation.layers = animation.layers.filter(layer => !visibilityStarts.has(layer.ip));
  fixShimaSleep(animation.layers, still, transitions);
  const entry = arrivalAndDeparture(index++);
  for (const intervals of [entrances, exits]) {
    for (const [name, [start, end]] of Object.entries(intervals)) {
      const frame = still[name === 'bad' ? 'good' : name];
      const copies = structuredClone(normalSource.layers.filter(layer => layer.ip === frame));
      const indices = new Map(copies.map(l => [l.ind, index++]));
      for (const layer of copies) {
        layer.ind = indices.get(layer.ind);
        if (layer.tp != null) layer.tp = indices.get(layer.tp);
        layer.parent = entry.ind;
        layer.ip = start; layer.op = end + 1;
      }
      animation.layers.push(...copies);
    }
  }
  animation.layers.push(entry);
  for (const [name, [start, end]] of Object.entries(scenes)) {
    // Separated prop layers aren't needed here. The original stripe, eye and spine paths form Shima.
    const cues = name === 'doze'
      ? [[0,0,0,0],[.20,0,0,.25],[.38,-1,5,1],[.57,-5,18,1],[.64,-6,22,1],[.73,1,-5,0],[.88,0,0,0],[1,0,0,0]]
      : [[0,0,0,0],[.24,-3,-5,0],[.42,-5,-9,0],[.56,-5,-9,0],[.67,-5,8,.64],[.80,-4,-4,0],[1,0,0,0]];
    const poses = cues.map(([, , , blink]) => {
      const pose = structuredClone(EXPRESSION_POSES.good);
      pose.eyeSize[1] *= Math.max(.07, 1-blink);
      pose.openEyesOpacity = 100*(1-blink); pose.closedEyesOpacity = 100*blink;
      return pose;
    });
    const times = cues.map(([t]) => start+Math.round(t*(end-start)));
    const segment = makeSegmentLayers({name, marker:name, start, end, poses, times, clipBands:true}, () => index++);
    const pivot = transformLayer(index++, 'Shima / '+name, {
      a:fixed([390,940,0]), p:keys(cues.map(([, ,y],i) => [times[i],[650,940+y,0]])),
      r:keys(cues.map(([,r],i) => [times[i],r])),
    });
    pivot.ip = start; pivot.op = end+1;
    for (const l of segment) l.parent = pivot.ind;
    animation.layers.push(...segment, pivot);
  }
  return animation;
}

const markers = [
  ...Object.entries(still).map(([cm, tm]) => ({tm, cm, dr:1})),
  ...[entrances, exits].flatMap((items, i) => Object.entries(items).map(([name,[a,b]]) => ({tm:a, cm:(i?'exit_':'enter_')+name, dr:b-a+1}))),
  ...Object.entries({...transitions,...scenes}).map(([name,[a,b]]) => ({tm:a, cm:name.replace(':','_to_'), dr:b-a+1})),
].sort((a,b) => a.tm-b.tm);
const grades = json('../src/features/characters/characterGrades.json').characters;
const additions = json('../src/features/characters/characterAdditions.json');
const output = new URL('../public/animations/widget/', import.meta.url);
mkdirSync(output, {recursive:true});
for (const id of [...Object.keys(grades), ...additions.map(x => x.id)]) {
  const animation = id === 'normal-nago' ? normalComposition() :
    portraitComposition((grades[id] ? portraitWidgetRig : rareWidgetRig)(id, track, endFrame), id);
  animation.markers = markers;
  writeFileSync(new URL(id+'.json', output), JSON.stringify(animation) + '\n');
}
