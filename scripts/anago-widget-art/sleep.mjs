// The three sleep marks live just outside the face. Keep that gap as the
// portrait straightens, including the frames before the widget mask narrows.
import { restHeadOffset } from './rest.mjs';

const fixed = k => ({ a: 0, k });
const ease = { o: { x: [.34], y: [0] }, i: { x: [.4], y: [1] } };

export function portraitSleepLayer(template, track) {
  const resting = template.ks.p.k;
  const upright = [resting[0] - restHeadOffset[0], resting[1] - restHeadOffset[1], 0];
  template.ks.p = track(upright, { rest: resting });
  template.ks.o = track(0, { rest: 100 });
}

export function fixShimaSleep(layers, still, transitions) {
  for (const [route, [start, end]] of Object.entries(transitions)) {
    const layer = layers.find(l => l.ip === start && l.nm.endsWith(' / Sleep Zs'));
    if (!layer) continue;
    if (route !== 'rest:paused' && route !== 'paused:rest') continue;
    if (route === 'rest:paused') {
      // The mask reaches its upright width before Shima's head finishes
      // rising. Let the marks drift half a glyph ahead, then meet the head.
      const origin = layer.ks.p.k;
      const beats = [[start, 0], [start + 8, 36], [start + 11, 40], [start + 18, 0], [end, 0]];
      const at = dx => [origin[0] + dx, origin[1], origin[2]];
      layer.ks.p = { a: 1, k: beats.map(([t, dx], i) => i + 1 < beats.length
        ? { t, s: at(dx), e: at(beats[i + 1][1]), ...ease }
        : { t, s: at(dx) }) };
    }
    // Both of Shima's stills show these marks. Recover the old entrance
    // offset from the source still and remove it along the authored fade.
    // This preserves the glyphs' original movement with the head.
    const from = route.split(':')[0];
    const source = layers.find(l => l.ip === still[from] && l.nm.endsWith(' / Sleep Zs'));
    for (const [glyphIndex, glyph] of layer.shapes.entries()) {
      const shape = glyph.it.find(item => item.ty === 'sh').ks;
      const transform = glyph.it.find(item => item.ty === 'tr');
      const opacity = transform.o;
      const first = shape.k[0].s[0].v[0];
      const original = source.shapes[glyphIndex].it.find(item => item.ty === 'sh').ks.k.v[0];
      const dx = first[0] - original[0], dy = first[1] - original[1];
      for (const [index, key] of shape.k.entries()) {
        for (const prop of ['s', 'e']) {
          if (!key[prop]) continue;
          const value = opacity.k[index][prop][0];
          const offset = 1 - value / 100;
          const path = key[prop][0];
          path.v = path.v.map(([x, y]) => [x - dx * offset, y - dy * offset]);
        }
      }
      transform.o = fixed(100);
    }
  }
}
