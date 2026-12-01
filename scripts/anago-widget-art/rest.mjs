import { EXPRESSION_POSES } from '../anago-expression-source.mjs';
import { splitCubic } from '../anago-svg-source.mjs';

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const rounded = p => p.map(v => Math.round(v * 10000) / 10000);
const unitVector = p => p.map(v => v / Math.hypot(...p));
const normal = ([x, y]) => [-y, x];

// The traced portrait stem is centred at x=360 and Shima's SVG at x=390.
// Sample both designer-drawn centrelines from the head toward the timer.
// Arc distances and smooth analytic tangents let the two edges of the 226px
// stroke follow the real neck without a flat bridge or an angular elbow.
function spine(path) {
  const points = [];
  let length = 0;
  for (let i = path.v.length - 1; i > 0; i--) {
    const a = path.v[i], b = add(a, path.i[i]);
    const d = path.v[i - 1], c = add(d, path.o[i - 1]);
    for (let k = points.length ? 1 : 0; k <= 48; k++) {
      const t = k / 48, ab = lerp(a, b, t), bc = lerp(b, c, t), cd = lerp(c, d, t);
      const left = lerp(ab, bc, t), right = lerp(bc, cd, t);
      const p = subtract(lerp(left, right, t), [30, 0]);
      const tangent = unitVector(subtract(right, left));
      if (points.length) length += Math.hypot(...subtract(p, points.at(-1).p));
      points.push({ p, tangent, length });
    }
  }
  return points;
}

const upright = spine(EXPRESSION_POSES.good.body);
const resting = spine(EXPRESSION_POSES.rest.body);
const stemX = 360;
// Keep the eyelids and rigid head ornaments in register with Shima's face.
export const restHeadOffset = [-244, 320];

// Anchor the relatively short resting stroke to the full-length portrait at
// the same y. Below the join the painted extension retains its original width.
const endY = resting.at(-1).p[1];
const uprightLength = upright.at(-1).length - (upright.at(-1).p[1] - endY);
const ratio = resting.at(-1).length / uprightLength;
const straightAt = upright.findIndex(s => Math.abs(s.p[0] - stemX) < .000001);
const straight = upright[straightAt];
function sourceLocation(p) {
  if (p[1] >= straight.p[1]) {
    return { along: straight.length + p[1] - straight.p[1], across: stemX - p[0] };
  }
  const tip = upright[0], projection = dot(subtract(p, tip.p), tip.tangent);
  if (projection <= 0) return { along: projection, across: dot(subtract(p, tip.p), normal(tip.tangent)) };
  // The perpendicular projection has a unique zero across the portrait tube.
  let lo = 0, hi = straightAt;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1, point = upright[m];
    if (dot(subtract(p, point.p), point.tangent) > 0) lo = m;
    else hi = m;
  }
  const a = upright[lo], b = upright[hi];
  const qa = dot(subtract(p, a.p), a.tangent), qb = dot(subtract(p, b.p), b.tangent);
  const t = Math.max(0, Math.min(1, qa / (qa - qb)));
  const center = lerp(a.p, b.p, t), tangent = unitVector(lerp(a.tangent, b.tangent, t));
  return { along: a.length + t * (b.length - a.length), across: dot(subtract(p, center), normal(tangent)) };
}

function destination(along) {
  const tip = resting[0];
  if (along <= 0) return { p: add(tip.p, tip.tangent.map(v => along*v)), tangent: tip.tangent };
  const length = along * ratio;
  let lo = 0, hi = resting.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (resting[m].length < length) lo = m;
    else hi = m;
  }
  const a = resting[lo], b = resting[hi];
  const t = (length - a.length) / (b.length - a.length);
  return { p: lerp(a.p, b.p, t), tangent: unitVector(lerp(a.tangent, b.tangent, t)) };
}

// Artwork such as the cape reaches well beyond the skin. There, normal lines
// of the curved neck can intersect. Extend the nearest displacement smoothly
// from a tube around the stroke instead of projecting a distant point twice.
function boundedX([x, y]) {
  let lo = 0, hi = straightAt;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (upright[m].p[1] < y) lo = m;
    else hi = m;
  }
  const a = upright[lo].p, b = upright[hi].p;
  const t = Math.max(0, Math.min(1, (y - a[1]) / (b[1] - a[1])));
  const center = a[0] + t * (b[0] - a[0]);
  const dx = x - center, distance = Math.abs(dx);
  if (distance <= 160) return x;
  return center + Math.sign(dx) * (160 - 16 * Math.expm1((160 - distance) / 16));
}

function warped(p) {
  if (p[1] >= endY) return p;
  const x = boundedX(p);
  const { along, across } = sourceLocation([x, p[1]]);
  const { p: center, tangent } = destination(along);
  const q = add(center, normal(tangent).map(v => across * v));
  q[0] += p[0] - x;
  const t = Math.max(0, Math.min(1, (p[1] - 990) / (endY - 990)));
  return lerp(q, p, t * t * (3 - 2 * t));
}

// unit=4 converts the Illustrator artboard to the 4× portrait coordinate space.
export function restPoint(p, unit = 1) {
  return warped(p.map(v => v * unit)).map(v => v / unit);
}

// The local derivative keeps adjacent Bézier handles collinear at their shared
// vertex. The centred difference uses a subpixel step in portrait coordinates.
function restHandle(vertex, control, unit) {
  const direction = subtract(control, vertex);
  const length = Math.hypot(...direction);
  const root = restPoint(vertex, unit);
  if (!length) return root;
  const step = .2 / (unit * length), offset = direction.map(n => n * step);
  const plus = restPoint(add(vertex, offset), unit), minus = restPoint(subtract(vertex, offset), unit);
  return add(root, subtract(plus, minus).map(v => v / (2 * step)));
}

function segments(points, unit, append, level = 0) {
  const [a, b, c, d] = points;
  const rest = [restPoint(a, unit), restHandle(a, b, unit), restHandle(d, c, unit), restPoint(d, unit)];
  const depths = points.map(p => p[1] * unit);
  if (level < 14 && Math.min(...depths) < endY) {
    const tooLong = Math.max(...depths) - Math.min(...depths) > 100 || Math.abs(a[0] - d[0]) * unit > 100;
    const missesCurve = tooLong || [.25, .5, .75].some(t => {
      const expected = restPoint(splitCubic(points, t)[0][3], unit);
      const actual = splitCubic(rest, t)[0][3];
      return Math.hypot(...subtract(expected, actual)) * unit > .25;
    });
    if (missesCurve) {
      for (const half of splitCubic(points, .5)) segments(half, unit, append, level + 1);
      return;
    }
  }
  append(points, rest);
}

// Keep identical topology in both poses. De Casteljau subdivision preserves
// the original Bézier exactly, including open eyelids and closing mask edges.
export function bendRestPath(path, unit = 1) {
  const upright = { ...path, v: [], i: [], o: [] };
  const rest = { ...path, v: [], i: [], o: [] };
  const count = path.v.length;
  if (count < 2) return { upright: path, rest: { ...path, v: path.v.map(p => restPoint(p, unit)) } };
  const append = (target, [a, b, c, d]) => {
    if (!target.v.length) {
      target.v.push(rounded(a)); target.i.push([0, 0]); target.o.push([0, 0]);
    }
    target.o[target.v.length - 1] = rounded(subtract(b, a));
    target.v.push(rounded(d)); target.i.push(rounded(subtract(c, d))); target.o.push([0, 0]);
  };
  for (let i = 0; i < (path.c ? count : count - 1); i++) {
    const j = (i + 1) % count, a = path.v[i], d = path.v[j];
    segments([a, add(a, path.o[i]), add(d, path.i[j]), d], unit,
      (source, destination) => { append(upright, source); append(rest, destination); });
  }
  if (path.c) {
    for (const target of [upright, rest]) {
      target.i[0] = target.i.pop();
      target.v.pop();
      target.o.pop();
    }
  }
  return { upright, rest };
}
