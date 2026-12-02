import { acting, drowsyEyes } from './anago-widget-art/acting.mjs';
import { bendRestPath, restHeadOffset } from './anago-widget-art/rest.mjs';
import { color, contours, filled, readPortrait, still } from './anago-widget-art/trace.mjs';

// Flat inks sampled from the supplied PNG artwork, in back-to-front paint order.
const inks = {
  'shin-anago': ['ea4949', '892e2e', 'e8cdcd'],
  'kuro-anyago': ['3b424f'],
  'dot-nago': ['e0bf00', '9b7e08'],
  'moja-anago': ['00962e', '2b4f35'],
  'oto-anago': ['dddddd'],
  'hat-anago': ['0055aa', 'b5cee2', '932600'],
  'nasubi-nago': ['715ba3', '0e0523'],
  'twin-nago': ['ed8cc4', '7c2e64', '91447d', 'b74ba0'],
  'nami-anago': ['31bbdb'],
  'futaba-nago': ['82c443', 'b8db93'],
  'pan-nago': ['c17d1a', 'edbd83'],
  'yozora-nago': ['042d68', 'ebefb6'],
  'koi-anago': ['ce4646', 'd37324'],
  'pain-nago': ['e0bf00', '137c31'],
  'wan-anago': ['ea9139', 'f7cca6', '915417'],
  'ryuu-anago': ['0055aa', 'a9dff7'],
};

// The portrait crops a repeating stem. Match its printed motif across the
// crop edge so it also fills the larger warning and sleeping widget masks.
function extendStem(source) {
  const { width, height, labels } = source;
  let repeat = 96, best = Infinity;
  for (let gap = 65; gap <= 445; gap++) {
    let mismatch = 0;
    for (let y = height - 135; y < height; y += 3) {
      for (let x = 240; x < 554; x += 3) {
        if (labels[y * width + x] !== labels[(y - gap) * width + x]) mismatch++;
      }
    }
    if (mismatch < best) { best = mismatch; repeat = gap; }
  }
  const result = new Uint8Array(width * 1580);
  result.set(labels);
  for (let y = height; y < 1580; y++) {
    const from = (height - repeat + (y - height) % repeat) * width;
    result.set(labels.subarray(from, from + width), y * width);
  }
  return { width, height: 1580, labels: result };
}

let silhouette;
function commonBody() {
  if (silhouette) return silhouette;
  const source = extendStem(readPortrait('normal-nago', ['f78000', 'ffffff', '505050']));
  const top = Array(source.width).fill(source.height);
  for (let i = 0; i < source.labels.length; i++) {
    if (source.labels[i]) top[i % source.width] = Math.min(top[i % source.width], Math.floor(i / source.width));
  }
  silhouette = { top, paths: contours(source, label => label > 0) };
  return silhouette;
}

const pivots = {
  body: [360, 949], horn: [205, 104], 'ear-left': [173, 111], 'ear-right': [260, 95],
  curls: [219, 99], 'curl-tip': [262, 83], headphones: [221, 152], hat: [228, 91], calyx: [225, 89],
  'braid-left': [156, 88], 'braid-right': [339, 86], 'leaf-left': [220, 53], 'leaf-right': [221, 53],
  crown: [227, 95], forelock: [202, 98], 'last-star': [384, 375], fin: [471, 642],
};

const headParts = new Set([
  'horn', 'ear-left', 'ear-right', 'curls', 'curl-tip', 'headphones', 'hat', 'calyx',
  'braid-left', 'hair', 'braid-right', 'stem', 'leaf-left', 'leaf-right', 'crown', 'forelock',
]);

function namedPart(id, hex, path) {
  if (id === 'shin-anago' && hex === 'e8cdcd') return 'horn';
  if (id === 'wan-anago' && hex === '915417') return path.x0 < 200 ? 'ear-left' : 'ear-right';
  if (id === 'nasubi-nago' && path.y1 < 145) return 'calyx';
  if (id === 'oto-anago' && path.y0 < 100) return 'headphones';
  if (id === 'hat-anago' && hex === '932600') return 'hat';
  if (id === 'yozora-nago' && hex === 'ebefb6') {
    if (path.y0 < 370) return 'last-star';
    return path.x0 < 355 ? 'stars-near' : 'stars-far';
  }
  if (id === 'ryuu-anago' && hex === 'a9dff7') {
    if (path.y0 < 140) return 'forelock';
    if (path.y0 < 450) return 'rising-drop';
  }
  if (id === 'koi-anago' && hex === 'd37324') return 'fin';
  if (id === 'pain-nago' && hex === '137c31') return 'crown';
  return 'markings';
}

function portraitParts(id, source, palette) {
  const parts = [];
  const group = (name, hex, paths) => { if (paths.length) parts.push({ name, hex, paths }); };
  if (id === 'dot-nago' || id === 'kuro-anyago') {
    const top = commonBody().top;
    for (const [name, min, max] of [['ear-left', 130, 195], ['ear-right', 222, 306]]) {
      const hasEar = new Set();
      for (let x = min; x <= max; x++) {
        for (let y = 24; y < top[x] - 1; y++) {
          if (source.labels[y * source.width + x] === 1) { hasEar.add(x); break; }
        }
      }
      group(name, palette[0], contours(source, (v, x, y) => v === 1 && hasEar.has(x) && y < Math.min(129, top[x] + 10)));
    }
  }
  if (id === 'futaba-nago') {
    group('stem', palette[0], contours(source, (v, x, y) => v === 1 && x >= 214 && x <= 226 && y >= 46 && y <= 73));
    for (const [name, left] of [['leaf-left', true], ['leaf-right', false]]) {
      group(name, palette[0], contours(source, (v, x, y) => v === 1 && y < 70 && (left ? x <= 220 : x >= 220)));
    }
  }
  for (let index = 1; index < palette.length; index++) {
    const hex = palette[index], ink = index + 1;
    // Exclude the two original eye rings and pupils before adding articulated eyes.
    const eyeInk = hex === 'ffffff' || hex === '505050';
    const mask = (v, x, y) => v === ink && !(eyeInk && y > 143 && y < 193 &&
      (Math.hypot(x - 171, y - 168) < 24 || Math.hypot(x - 245, y - 168) < 24));
    if (id === 'twin-nago' && hex === '7c2e64') {
      for (const [name, cut] of [['braid-left', x => x < 185], ['hair', x => x >= 185 && x <= 342], ['braid-right', x => x >= 338]]) {
        group(name, hex, contours(source, (v, x, y) => mask(v, x, y) && cut(x)));
      }
      continue;
    }
    if (id === 'moja-anago' && hex === '2b4f35') {
      group('curls', hex, contours(source, (v, x, y) => v === ink && x <= 269 && y < 150));
      group('curl-tip', hex, contours(source, (v, x, y) => v === ink && x >= 262 && y < 150));
    }
    const groups = new Map();
    for (const path of contours(source, mask)) {
      if (id === 'moja-anago' && hex === '2b4f35' && path.y1 < 150) continue;
      const name = namedPart(id, hex, path);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(path);
    }
    for (const [name, paths] of groups) group(name, hex, paths);
  }
  return parts;
}

// The water characters already ripple in their daily and dozing scenes.
function waterStem(path) {
  const { v } = path;
  if (!v.some(([, y], i) => (y > 230 && y < 870) || Math.abs(y - v[(i + 1) % v.length][1]) > 180)) return;
  const points = [];
  for (const [i, a] of v.entries()) {
    const b = v[(i + 1) % v.length];
    const count = Math.max(1, Math.ceil(Math.abs(a[1] - b[1]) / 80));
    for (let j = 0; j < count; j++) points.push(a.map((n, k) => n + (b[k] - n) * j / count));
  }
  const handles = points.map(() => [0, 0]);
  return { ...path, v: points, i: handles, o: handles };
}

function ripplePath(path, strength, phase) {
  const wave = y => {
    const t = Math.max(0, Math.min(1, (y - 200) / 670));
    return strength * Math.sin(2 * Math.PI * (t - phase)) * Math.sin(Math.PI * t);
  };
  const round = n => Math.round(n * 10) / 10;
  const vertex = ([x, y]) => [round(x + wave(y)), round(y)];
  const handle = ([dx, dy], i) => [round(dx + wave(path.v[i][1] + dy) - wave(path.v[i][1])), dy];
  return { ...path, v: path.v.map(vertex), i: path.i.map(handle), o: path.o.map(handle) };
}

function shapeGroup(items) {
  return { ty: 'gr', it: [...items, { ty: 'tr', a: still([0, 0]), p: still([0, 0]), s: still([100, 100]), r: still(0), o: still(100) }] };
}

export function portraitWidgetRig(id, track, endFrame) {
  const cues = acting[id], palette = inks[id];
  if (!cues || !palette) throw new Error(`Unknown portrait widget character: ${id}`);
  const colors = [...palette, 'ffffff', '505050'];
  const source = extendStem(readPortrait(id, colors));
  const layers = [];
  function motion(neutral, key, convert = value => value, defaults = {}) {
    const options = {};
    for (const state of ['rest', 'paused']) if (state in defaults) options[state] = convert(defaults[state]);
    for (const scene of ['doze', 'daily']) {
      const beats = cues[scene][key] ?? defaults[scene];
      if (beats?.length) options[scene] = beats.map(([time, value]) => [time, convert(value)]);
    }
    return Object.keys(options).length ? track(convert(neutral), options) : still(convert(neutral));
  }
  function layer(name, shapes, pivot = [0, 0], followsHead = false) {
    const [x, y] = pivot;
    const ls = {
      ind: layers.length + 1, nm: name, ty: shapes ? 4 : 3, sr: 1, ip: 0, op: endFrame, st: 0, ao: 0, ddd: 0,
      ks: { a: still([x, y, 0]), p: motion([0, 0], name + '.p', ([dx, dy]) => [x + dx, y + dy, 0],
          followsHead ? { rest: restHeadOffset } : {}),
        s: motion([100, 100], name + '.s', ([sx, sy]) => [sx, sy, 100]), r: motion(0, name + '.r'), o: motion(100, name + '.o') },
      ...(shapes ? { parent: 1, shapes } : {}),
    };
    layers.push(ls);
    return ls;
  }
  // Rotate about the point where the stem enters the timer. Preserve the
  // authored head travel by shortening the angles for the longer lever.
  const body = layer('body', null, pivots.body);
  const [baseX, baseY] = pivots.body;
  const lever = baseY - 168;
  const angleRatio = (565 - 168) / lever;
  body.ks.r = motion(0, 'body.r', angle => angle * angleRatio);
  body.ks.p = motion([0, 0], 'body.p', ([, dy]) => [baseX, baseY + dy, 0]);

  const parts = portraitParts(id, source, colors);
  function paint({ name, paths, hex }) {
    const shapes = filled(paths, hex);
    const followsHead = headParts.has(name);
    if (!followsHead) {
      for (const shape of shapes.filter(item => item.ty === 'sh')) {
        const wave = cues.daily.wave && waterStem(shape.ks.k);
        const { upright, rest } = bendRestPath(wave || shape.ks.k);
        const poses = { rest };
        if (wave) {
          for (const scene of ['daily', 'doze']) {
            poses[scene] = cues[scene].wave.map(([time, strength]) => [time, ripplePath(upright, strength, id === 'nami-anago' ? (scene === 'daily' ? time : -time) : 0)]);
          }
        }
        shape.ks = track(upright, poses);
      }
    }
    return layer(name, shapes, pivots[name], followsHead);
  }
  for (const part of parts.filter(p => p.name === 'fin')) paint(part);
  paint({ name: 'silhouette', paths: commonBody().paths, hex: colors[0] });
  for (const part of parts.filter(p => p.name === 'markings')) paint(part);

  for (const [side, cx] of [['Left', 171], ['Right', 245]]) {
    const cy = 168, eye = `eye${side}`;
    const openness = convert => motion(100, eye, convert, {
      rest: 0, paused: 0, doze: cues.doze.eye ?? drowsyEyes, daily: cues.daily.eye,
    });
    const stroke = { ty: 'st', c: still(color(id === 'oto-anago' ? '626773' : 'ffffff')), o: still(100), w: still(8.2), lc: 2, lj: 2 };
    const eyelid = layer(eye + ' closed', [
      { ty: 'sh', ks: still({ c: false, v: [[cx - 17, cy - 3], [cx + 17, cy - 3]],
        i: [[0, 0], [-8, 12]], o: [[8, 12], [0, 0]] }) }, stroke,
    ], [0, 0], true);
    eyelid.ks.o = openness(value => 100 - value);
    const ellipse = (p, diameter, hex) => shapeGroup([{ ty: 'el', p, s: still([diameter, diameter]), d: 1 },
      { ty: 'fl', c: still(color(hex)), o: still(100), r: 1 }]);
    const open = layer(eye + ' open', [
      ellipse(motion([0, 0], 'look', ([dx, dy]) => [cx + dx, cy + dy]), 25.5, '505050'),
      ellipse(still([cx, cy]), 44, 'ffffff'),
    ], [cx, cy], true);
    open.ks.s = openness(value => [100, value, 100]);
  }
  for (const part of parts.filter(p => p.name !== 'markings' && p.name !== 'fin')) paint(part);
  const lean = motion([0, 0], 'body.p', ([dx]) => Math.atan2(dx, lever) * 180 / Math.PI);
  if (lean.a) {
    const pivot = layer('Lean from timer', null, pivots.body);
    pivot.ks.r = lean;
    body.parent = pivot.ind;
  }
  const names = new Set(layers.map(l => l.nm));
  for (const cue of [...Object.keys(cues.doze), ...Object.keys(cues.daily)]) {
    if (cue.includes('.') && !names.has(cue.split('.')[0])) throw new Error(`${id} has no artwork for ${cue}`);
  }
  return { layers: layers.reverse() };
}
