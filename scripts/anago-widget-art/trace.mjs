import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// qrcode already ships this PNG decoder, including in isolated package installs.
const require = createRequire(import.meta.url);
const { PNG } = createRequire(require.resolve('qrcode'))('pngjs');

const rgb = hex => [0, 2, 4].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
export const color = hex => rgb(hex).map(n => n / 255).concat(1);
export const still = k => ({ a: 0, k });

export function readPortrait(id, colors) {
  const file = new URL(`../../public/characters/anago/${id}/portrait.png`, import.meta.url);
  const { width, height, data } = PNG.sync.read(readFileSync(file));
  const labels = new Uint8Array(width * height);
  const palette = colors.map(rgb);
  const seen = new Map();
  for (let i = 0; i < labels.length; i++) {
    const j = i * 4, alpha = data[j + 3];
    // Ignore the baked Illustrator shadow; the widget supplies its own shadow.
    if (alpha < 175) continue;
    const red = data[j], green = data[j + 1], blue = data[j + 2];
    const key = (red << 16) | (green << 8) | blue;
    let label = seen.get(key);
    if (!label) {
      let best = Infinity;
      for (const [k, [r, g, b]] of palette.entries()) {
        const distance = (red - r) ** 2 + (green - g) ** 2 + (blue - b) ** 2;
        if (distance < best) { best = distance; label = k + 1; }
      }
      seen.set(key, label);
    }
    labels[i] = label;
  }
  return { width, height, labels };
}

// Douglas–Peucker only removes detail below a source pixel, before widget scaling.
function simplify(points, first, last, result) {
  const [x, y] = points[first], [endX, endY] = points[last];
  const dx = endX - x, dy = endY - y;
  let split = 0, maxError = 1.3 ** 2;
  for (let i = first + 1; i < last; i++) {
    const [px, py] = points[i];
    const t = Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy || 1)));
    const error = (px - x - t * dx) ** 2 + (py - y - t * dy) ** 2;
    if (error > maxError) { split = i; maxError = error; }
  }
  if (split) { simplify(points, first, split, result); simplify(points, split, last, result); }
  else result.push(points[first]);
}

export function contours(bitmap, select) {
  const { width, height, labels } = bitmap, pitch = width + 1;
  const mask = new Uint8Array(labels.length);
  for (let i = 0; i < mask.length; i++) mask[i] = select(labels[i], i % width, Math.floor(i / width), i) ? 1 : 0;
  const edges = new Map();
  function add(a, b) {
    const connected = edges.get(a);
    if (connected) connected.push(b);
    else edges.set(a, [b]);
  }
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i / width), a = x + y * pitch;
    if (!y || !mask[i - width]) add(a, a + 1);
    if (x === width - 1 || !mask[i + 1]) add(a + 1, a + 1 + pitch);
    if (y === height - 1 || !mask[i + width]) add(a + 1 + pitch, a + pitch);
    if (!x || !mask[i - 1]) add(a + pitch, a);
  }
  const paths = [];
  while (edges.size) {
    const start = edges.keys().next().value;
    const points = [];
    let current = start;
    do {
      points.push([current % pitch, Math.floor(current / pitch)]);
      const next = edges.get(current);
      if (!next) throw new Error('Open edge in portrait silhouette');
      const end = next.pop();
      if (!next.length) edges.delete(current);
      current = end;
    } while (current !== start);
    if (points.length < 8) continue;
    points.push(points[0]);
    const v = [];
    simplify(points, 0, points.length - 1, v);
    if (v.length < 3) continue;
    const area = v.reduce((sum, [x, y], i) => {
      const [a, b] = v[(i + 1) % v.length];
      return sum + (x * b - y * a) / 2;
    }, 0);
    if (Math.abs(area) < 10) continue;
    const xs = v.map(p => p[0]), ys = v.map(p => p[1]);
    paths.push({ v, area, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
  }
  return paths;
}

export function filled(paths, hex) {
  return [
    ...paths.map(({ v }) => {
      const handles = v.map(() => [0, 0]);
      return { ty: 'sh', ks: still({ c: true, i: handles, o: handles, v }) };
    }),
    { ty: 'fl', c: still(color(hex)), o: still(100), r: 2 },
  ];
}
