// Convert the three grouped Illustrator portraits directly to vector layers.
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { bendRestPath, restHeadOffset, restPoint } from './anago-widget-art/rest.mjs';
import { cubicPath, path, svgPoint, toLottie } from './anago-svg-source.mjs';

const xml = new (new Window()).DOMParser();
const constant = k => ({ a: 0, k });
const identity = {
  a: constant([0, 0]), p: constant([0, 0]), s: constant([100, 100]), r: constant(0),
  o: constant(100), sk: constant(0), sa: constant(0),
};
const group = (name, shapes, transform = {}) => ({
  ty: 'gr', nm: name, it: [...shapes, { ty: 'tr', ...identity, ...transform }],
});
const closed = segments => ({ ...toLottie(segments), c: true });
const fill = (c, rule = 1) => ({ ty: 'fl', c: constant(c), o: constant(100), r: rule });
const shape = p => ({ ty: 'sh', ks: constant(p) });
const rgb = hex => {
  const digits = hex.slice(1);
  const full = digits.length === 3 ? [...digits].map(d => d + d).join('') : digits;
  return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255);
};
const kids = element => [...element.children];
const n = (e, key) => Number(e.getAttribute(key));

function primitive(e) {
  switch (e.localName) {
    case 'path':
      return e.getAttribute('d').match(/M[^M]*/g).map(part => {
        const isClosed = /z$/i.test(part);
        const segments = cubicPath(part.replace(/z$/i, ''));
        return isClosed ? closed(segments) : toLottie(segments);
      });
    case 'line':
      return [path([[n(e, 'x1'), n(e, 'y1')], [n(e, 'x2'), n(e, 'y2')]])];
    case 'rect': {
      const x = n(e, 'x'), y = n(e, 'y'), w = n(e, 'width'), h = n(e, 'height');
      return [path([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], undefined, undefined, true)];
    }
    case 'polygon': {
      const points = e.getAttribute('points').trim().split(/[ ,]+/).map(Number);
      return [path(Array.from({ length: points.length / 2 }, (_, i) => points.slice(i * 2, i * 2 + 2)), undefined, undefined, true)];
    }
    case 'circle':
    case 'ellipse': {
      const x = n(e, 'cx'), y = n(e, 'cy');
      const rx = n(e, 'r') || n(e, 'rx'), ry = n(e, 'r') || n(e, 'ry');
      const hx = rx * .55228475, hy = ry * .55228475;
      return [path([[x, y - ry], [x + rx, y], [x, y + ry], [x - rx, y]],
        [[-hx, 0], [0, -hy], [hx, 0], [0, hy]], [[hx, 0], [0, hy], [-hx, 0], [0, -hy]], true)];
    }
    default: throw new Error(`Unsupported portrait element: ${e.localName}`);
  }
}

function illustratorShape(e) {
  if (e.localName === 'g') return group('Artwork', kids(e).reverse().map(illustratorShape));
  const transform = e.getAttribute('transform');
  const outlines = primitive(e).map(p => {
    if (!transform) return shape(p);
    const origin = svgPoint([0, 0], transform);
    const vector = v => svgPoint(v, transform).map((axis, i) => axis - origin[i]);
    return shape({ c: p.c, v: p.v.map(v => svgPoint(v, transform)), i: p.i.map(vector), o: p.o.map(vector) });
  });
  const stroke = e.getAttribute('stroke'), color = e.getAttribute('fill') ?? '#000';
  // Lottie paints in reverse order. SVG places its outline over the fill.
  if (stroke && stroke !== 'none') outlines.push({
    ty: 'st', c: constant(rgb(stroke)), o: constant(100), w: constant(parseFloat(e.getAttribute('stroke-width') ?? '1')),
    lc: ({ round: 2, square: 3 })[e.getAttribute('stroke-linecap')] ?? 1,
    lj: ({ round: 2, bevel: 3 })[e.getAttribute('stroke-linejoin')] ?? 1, ml: 4,
  });
  if (color !== 'none') outlines.push(fill(rgb(color), e.getAttribute('fill-rule') === 'evenodd' ? 2 : 1));
  return group(e.localName, outlines);
}

// Lift the outer corner furthest from the brooch. The shoulder stays sewn in
// place and the inner seam stays below the timer while the hem rolls into view.
function billowingCape(outline) {
  const ease = value => {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
  };
  function lifted(point, strength) {
    const [x, y] = point;
    const depth = ease((y - 108) / 178);
    const edge = ease((x - 86) / 64);
    return [x - strength * 9 * edge * depth, y - strength * (49 + 36 * edge) * depth];
  }
  const beats = [[.31, 0], [.48, .18], [.62, .65], [.75, 1], [.81, .91], [.93, .22], [.99, 0]];
  return beats.map(([time, strength]) => {
    if (!strength) return [time, outline];
    const vertices = outline.v.map(point => lifted(point, strength));
    const rounded = p => p.map(c => Math.round(c * 1000) / 1000);
    const handles = vectors => vectors.map(([dx, dy], index) => {
      const [x, y] = outline.v[index], [vx, vy] = vertices[index];
      const tip = lifted([x + dx, y + dy], strength);
      return rounded([tip[0] - vx, tip[1] - vy]);
    });
    return [time, { ...outline, v: vertices.map(rounded), i: handles(outline.i), o: handles(outline.o) }];
  });
}

// Pivots and offsets below use the original 158.74 × 255.12 Illustrator artboard.
export function rareWidgetRig(id, track, endFrame) {
  const file = new URL(`../src/features/characters/motion/${id}.svg`, import.meta.url);
  const root = xml.parseFromString(readFileSync(file, 'utf8'), 'image/svg+xml').documentElement;
  const source = kids(root);
  const layers = [];
  // The three artists' centerlines are identical. Sakura's SVG omits the
  // expanded stroke outline which King and Miira include as their body mask.
  const maskSelector = 'clipPath[id$="clippath-2"] path';
  const bodyMask = root.querySelector(maskSelector) ?? xml.parseFromString(readFileSync(
    new URL('../src/features/characters/motion/miira-nago.svg', import.meta.url), 'utf8'), 'image/svg+xml').querySelector(maskSelector);
  const bodyOutline = primitive(bodyMask)[0];
  const common = { ddd: 0, ip: 0, op: endFrame, st: 0, sr: 1, ao: 0, bm: 0 };
  const base = { a: constant([0, 0, 0]), p: constant([0, 0, 0]), s: constant([100, 100, 100]), r: constant(0), o: constant(100) };

  const head = { head: true };
  const clipped = { masked: true };
  const sourceUnit = 4;
  function restPosition(options) {
    if (options.head) return restHeadOffset.map(value => value / sourceUnit);
    const anchor = options.anchor;
    return restPoint(anchor, sourceUnit).map((v, i) => v - anchor[i]);
  }
  function bendOutline(outline, daily) {
    const { upright, rest } = bendRestPath(outline, sourceUnit);
    return track(upright, daily ? { rest, daily: daily(upright) } : { rest });
  }
  function bendArtwork(item, yOffset = 0, daily) {
    if (item.ty === 'gr') {
      for (const child of item.it) bendArtwork(child, yOffset, daily);
    } else if (item.ty === 'sh') {
      const outline = item.ks.k;
      // Repeated mummy bands extend beyond the Illustrator crop. Bend them at
      // their actual height on the stem, in the same coordinates as the mask.
      const placed = yOffset === 0 ? outline : { ...outline, v: outline.v.map(([x, y]) => [x, y + yOffset]) };
      item.ks = bendOutline(placed, daily);
    }
  }
  function drawing(name, items, transform = {}, options = {}) {
    const ks = { ...base };
    if (options.head || options.anchor) ks.p = track([0, 0, 0], { rest: [...restPosition(options), 0] });
    else if (!options.fixed) for (const item of items) bendArtwork(item, options.yOffset, options.dailyPath);
    const layer = { ...common, ty: 4, ind: layers.length + 2, parent: 1, nm: name, ks,
      shapes: [group(name, items, transform)] };
    if (options.masked) {
      // lottie-web converts relative mask tangents only on layers carrying this flag.
      layer.hasMask = true;
      layer.masksProperties = [{ mode: 'a', inv: false, pt: bendOutline(bodyOutline), o: constant(100), x: constant(0) }];
    }
    layers.push(layer);
  }
  function skin(element) {
    // A bent stroke stays perpendicular to its centerline. Use its supplied
    // expanded outline so fabric, skin and clipping all share the same edge.
    drawing('Body', [shape(bodyOutline), fill(rgb(element.querySelector('path').getAttribute('stroke')))]);
  }
  function art(name, elements, transform = {}, options = {}) {
    drawing(name, [...elements].reverse().map(illustratorShape), transform, options);
  }
  // Move the source-space pivot by small offsets; rotation stays attached to that pivot.
  function swivel(pivot, rotation = {}, offsets = {}) {
    const keyed = Object.fromEntries(Object.entries(offsets).map(([scene, keys]) =>
      [scene, keys.map(([time, x, y]) => [time, [pivot[0] + x, pivot[1] + y]])]));
    return { a: constant(pivot), p: track(pivot, keyed), r: track(0, rotation) };
  }
  function eye(circle, doze, daily = [], glance = []) {
    const x = n(circle, 'cx'), y = n(circle, 'cy');
    const blink = (keys, fn) => keys.map(([t, open]) => [t, fn(open)]);
    const openness = value => [100, Math.max(1, value)];
    const lid = value => Math.max(0, Math.min(100, (22 - value) * 5));
    // Keeping the white ring and pupil together preserves the supplied neutral eye.
    art('Eye', [circle], {
      ...swivel([x, y], {}, { daily: glance }),
      s: track([100, 100], { paused: [100, 1], rest: [100, 1], doze: blink(doze, openness), daily: blink(daily, openness) }),
      o: track(100, { paused: 0, rest: 0, doze: blink(doze, v => 100 - lid(v)), daily: blink(daily, v => 100 - lid(v)) }),
    }, head);
    const arch = path([[x - 4.4, y], [x + 4.4, y]], [[0, 0], [-2, 2]], [[2, 2], [0, 0]]);
    drawing('Closed eyelid', [shape(arch), { ty: 'st', c: constant([1, 1, 1]), w: constant(1.6), o: constant(100), lc: 2, lj: 2 }],
      { o: track(0, { paused: 100, rest: 100, doze: blink(doze, lid), daily: blink(daily, lid) }) }, head);
  }

  let bodyRotation = {};
  if (id === 'king-nago') {
    const body = kids(source[2]);
    art('Royal staff', [source[1]], swivel([60, 195], { rest: -46, daily: [[.13, -5], [.26, 2], [.42, 2], [.68, 0]] },
      { daily: [[.13, -1, -5], [.26, 0, 0], [.55, 0, 0]] }), { anchor: [65, 215] });
    skin(body[0]);
    const sleepy = [[.12, 68], [.19, 98], [.35, 24], [.48, 0], [.57, 0], [.64, 119], [.77, 100]];
    eye(body[1], sleepy, [[.26, 90], [.5, 24], [.72, 100]]);
    eye(body[2], [...sleepy.slice(0, -2), [.66, 14], [.74, 109], [.82, 100]],
      [[.26, 90], [.5, 24], [.72, 100]]);
    art('Cape lining', [body[3]], {}, clipped);
    art('Hair', [body[4]], {}, head);
    // The two lobes share a seam in this one Illustrator path.
    const moustache = cubicPath(body[5].getAttribute('d').replace(/z$/i, ''));
    if (moustache.length !== 8) throw new Error('King moustache geometry changed');
    const whiskerColor = fill(rgb(body[5].getAttribute('fill')));
    drawing('Left moustache', [shape(closed(moustache.slice(2, 6))), whiskerColor], {}, head);
    drawing('Right moustache', [shape(closed([...moustache.slice(6), ...moustache.slice(0, 2)])), whiskerColor],
      swivel([51.41, 51.15], { doze: [[.76, 0], [.85, -25], [.9, 6], [.97, 0]] }), head);
    art('White collar', [body[6]], {}, { anchor: [116.68, 95.17] });
    art('Cape hem', [body[7]], swivel([115, 97],
      { daily: [[.22, 0], [.45, -2.9], [.61, -2.4], [.76, 3.5], [.9, -.8], [.98, 0]] }), { dailyPath: billowingCape });
    art('Brooch', [body[8]]);
    // The back rim stays seated as the front dips toward the brow; the head lifts before the crown follows.
    art('Gold crown', body.slice(9), swivel([60.5, 20],
      { doze: [[.30, 0], [.57, -23], [.66, -23], [.79, 2], [.91, 0]] },
      { doze: [[.35, 0, 0], [.59, -4.5, 15.5], [.67, -4.5, 15.5],
        [.81, .35, .2], [.91, 0, 0]] }), head);
    bodyRotation = { daily: [[.25, 0], [.44, -3], [.56, -3], [.73, .4], [.84, 0]] };
  } else if (id === 'miira-nago') {
    const body = kids(source[4]), bands = kids(source[5]);
    art('Loose side wrap', [source[1]], { ...swivel([65, 116], { daily: [[.14, 5], [.38, -22], [.66, -22], [.88, 0]] }),
      s: track([100, 100], { daily: [[.13, [108, 100]], [.38, [38, 100]], [.66, [38, 100]], [.9, [100, 100]]] }) });
    art('Head ribbon', [source[2]], swivel([79, 30],
      { doze: [[.34, 5], [.57, 11], [.69, -8], [.85, 2]], daily: [[.54, 0], [.7, -22], [.82, 8], [.95, 0]] }), head);
    art('Trailing wrap', [source[3]], swivel([112, 192], { daily: [[.52, 0], [.68, -14], [.82, 6], [.95, 0]] }));
    skin(body[0]);
    for (const e of body.slice(1)) eye(e.firstElementChild, [[.22, 75], [.4, 10], [.48, 0], [.62, 0], [.72, 23], [.85, 100]],
      [[.18, 76], [.46, 50], [.62, 100], [.72, 117], [.86, 100]]);
    // Continue the lower banding past the portrait crop for the enlarged widget.
    drawing('Lower wraps', bands.slice(8).reverse().map(illustratorShape), {}, { ...clipped, yOffset: 138 });
    art('Underlying forehead wrap', [bands[0]], {}, clipped);
    art('Slipping brow band', [bands[1]], swivel([82, 24],
      { doze: [[.27, 0], [.48, -13], [.6, -15], [.7, -15], [.78, 2], [.9, 0]] },
      { doze: [[.27, 0, 0], [.5, 0, 3.5], [.69, 0, 3.5], [.78, 0, -1], [.9, 0, 0]] }), clipped);
    art('Crossed wrapping', bands.slice(2), {}, clipped);
    bodyRotation = { daily: [[.15, .9], [.36, -2.5], [.53, -1.5], [.67, 0], [.77, 1.5], [.93, 0]] };
  } else if (id === 'sakura-nago') {
    const body = kids(source[6]);
    art('Blossom behind head', source.slice(2, 6), {}, head);
    skin(body[0]);
    const glance = [[.13, 0, -.3], [.31, -1.3, 1.7], [.47, -1.3, 1.7], [.73, -2.2, -.8], [.9, 0, -1]];
    for (const e of body.slice(1)) eye(e, [[.2, 72], [.39, 13], [.48, 0], [.56, 0], [.67, 117], [.82, 100]], [], glance);
    art('Petals along stem', source.slice(7, 12));
    art('Dango skewer', [source[12]], swivel([51.5, 55.4],
      { doze: [[.25, 0], [.49, -13], [.58, -20], [.68, 9], [.8, -3], [.91, 0]],
        daily: [[.26, 0], [.43, -5], [.53, 14], [.66, -4], [.84, 0]] }), head);
    // The center and petals form one flower. Attach the intact ornament at
    // its center so inner details keep their proportions as the stem curves.
    for (let i = 13; i < 27; i += 2) {
      const center = source[i];
      art('Blossom', source.slice(i, i + 2), {}, { anchor: [n(center, 'cx'), n(center, 'cy')] });
    }
    art('Cheeks', source.slice(27), {}, head);
    const petalPivot = [73, 123];
    art('Drifting cherry petal', [source[7]], {
      a: constant(petalPivot), s: constant([66, 66]),
      p: track([28, 22], { daily: [[.16, [24, 38]], [.23, [30, 51]], [.33, [47, 54]], [.45, [47, 54]],
        [.53, [39, 57]], [.61, [27, 53]], [.73, [18, 40]], [.91, [21, 26]]] }),
      r: track(-33, { daily: [[.17, 10], [.33, 65], [.46, 65], [.62, 130], [.89, 186]] }),
      o: track(0, { daily: [[.07, 0], [.16, 100], [.77, 100], [.94, 0]] }),
    }, { fixed: true });
    bodyRotation = { daily: [[.26, 0], [.43, -1.5], [.57, 1.2], [.79, .4], [.95, 0]] };
  } else throw new Error(`No rare widget artwork for ${id}`);

  // Four times the artboard size matches Shima. Turn at the timer edge so the lower stem stays planted.
  layers.push({ ...common, ty: 3, ind: 1, nm: 'Illustrator portrait pivot',
    ks: { ...base, a: constant([89.74, 237.25, 0]), p: constant([358.96, 949, 0]),
      s: constant([400, 400, 100]), r: track(0, bodyRotation) } });
  return { layers: layers.reverse() };
}
