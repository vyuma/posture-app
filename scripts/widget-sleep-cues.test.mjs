import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'));
const { still, transitions } = read('shared/widget-motion.json');
const reference = read('public/animations/anago/normal-nago/widget-states-v2.json');
const widget = read('public/animations/widget/normal-nago.json');

function endpoint(property, frame) {
  if (!property.a) return property.k;
  const key = property.k.find(k => k.t === frame);
  assert.ok(key, `Expected an authored endpoint at frame ${frame}`);
  return key.s.length === 1 ? key.s[0] : key.s;
}

function sleepMarks(animation, frame) {
  const layer = animation.layers.find(l => l.ip <= frame && frame < l.op && l.nm.endsWith(' / Sleep Zs'));
  return {
    position: endpoint(layer.ks.p, frame),
    opacity: endpoint(layer.ks.o, frame),
    marks: layer.shapes.map(group => ({
      path: endpoint(group.it.find(x => x.ty === 'sh').ks, frame),
      stroke: endpoint(group.it.find(x => x.ty === 'st').w, frame),
      opacity: endpoint(group.it.find(x => x.ty === 'tr').o, frame),
    })),
  };
}

test("Shima's sleep marks stay visible and meet both original stills when moving between rest and pause", () => {
  for (const route of ['rest:paused', 'paused:rest']) {
    const [from, to] = route.split(':');
    const [start, end] = transitions[route];
    assert.deepEqual(sleepMarks(widget, start), sleepMarks(reference, still[from]));
    assert.deepEqual(sleepMarks(widget, end), sleepMarks(reference, still[to]));
    const layer = widget.layers.find(l => l.ip === start && l.nm.endsWith(' / Sleep Zs'));
    for (const g of layer.shapes) {
      const opacity = g.it.find(x => x.ty === 'tr').o;
      const values = opacity.a ? opacity.k.flatMap(k => [...k.s, ...(k.e ?? [])]) : [opacity.k];
      assert.ok(values.every(v => v === 100));
    }
  }
});
