import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePng, encodePng } from '../src/paint/png.js';
import { Layer, Surface, Tile, TILE_PX, blendPixel, layerPixels, tileKey, tilesOf } from '../src/paint/raster.js';
import { PaintDocument, isPainting, paintMerge } from '../src/paint/document.js';
import { Painter } from '../src/paint/painter.js';
import { preset } from '../src/paint/brush.js';
import { PaintSelection } from '../src/paint/selection.js';
import { applyFill, fillCoverage, fillRegion } from '../src/paint/fill.js';
import { Homography, Lifted } from '../src/paint/transform.js';
import { fitShape, snapper, standardRuler } from '../src/paint/guides.js';
import { blur, curveTable, hsb, parseHex, toHex } from '../src/paint/filters.js';
import { encodePsd, packBits } from '../src/paint/psd.js';

const RED = [1, 0, 0];
function stroke(w, h, tiles, id, pts, { color = RED, sel = null, sym = null, lock = false, size } = {}) {
  const s = new Surface(w, h, tiles), p = new Painter(s, tiles, { ...preset(id), ...(size ? { size } : {}) }, color, sym, sel, lock);
  for (const [x, y, pr = 1] of pts) p.add({ x, y, p: pr, tilt: 0 });
  p.finish();
  return s.commit();
}

test('deleted layer survives large history', async () => {
  const painting = PaintDocument.create(32, 32);
  const kept = painting.layers[0], removed = new Layer({ name: 'Removed', z: 2, id: '01' });
  const history = Array.from({ length: 20_000 }, (_, i) => 'f' + i);
  const reopen = async doc => PaintDocument.load(await PaintDocument.encode(await doc.snapshot()));
  painting.setLayers([kept, removed]);
  painting.gone = new Set(history);
  const peer = await reopen(painting);
  painting.setLayers([kept]);
  const reopened = await reopen(painting);
  paintMerge(reopened, peer);
  paintMerge(peer, reopened);
  for (const copy of [reopened, peer]) {
    assert.deepEqual(copy.layers.map(l => l.id), [kept.id]);
    assert.deepEqual(copy.gone, new Set([...history, removed.id]));
  }
});

test('png: what is written is read back', async () => {
  const px = new Uint32Array(64 * 40).map((_, i) => (i % 3 ? (0xff000000 + i * 7919 % 0xffffff) >>> 0 : 0));
  const d = decodePng(await encodePng(px, 64, 40));
  assert.deepEqual([d.w, d.h], [64, 40]);
  assert.ok(d.px.every((c, i) => c === px[i]));
});

test('a stroke covers its line, once, and nothing else', () => {
  const t = stroke(600, 600, new Map(), 'liner', [[100, 100], [500, 100]], { size: 20 });
  const px = layerPixels(t, 600, 600);
  assert.equal(px[100 * 600 + 300], 0xffff0000);
  assert.equal(px[150 * 600 + 300], 0);
});

test('symmetry paints the mirror image', () => {
  const t = stroke(400, 400, new Map(), 'liner', [[50, 60], [90, 60]], { size: 12, sym: { kind: 'vertical', cx: 200, cy: 200, angle: 0, count: 6 } });
  const px = layerPixels(t, 400, 400);
  assert.equal(px[60 * 400 + 70], px[60 * 400 + 329]);
  assert.notEqual(px[60 * 400 + 70], 0);
});

test('every brush paints', () => {
  const base = tilesOf(new Uint32Array(300 * 300).map((_, i) => (i % 300 < 150 ? 0xff2040c0 : 0xffe0e0e0)), 300, 300);
  for (const id of ['pencil', 'gpen', 'soft', 'airbrush', 'spray', 'watercolor', 'oil', 'flat', 'crayon', 'smudge', 'blur', 'eraser', 'softeraser']) {
    const t = stroke(300, 300, base, id, [[60, 150, 0.8], [240, 150, 0.8]]);
    const a = layerPixels(base, 300, 300), b = layerPixels(t, 300, 300);
    assert.ok(a.some((c, i) => c !== b[i]), id);
    for (const c of b) { const al = c >>> 24; assert.ok(((c >>> 16) & 255) <= al + 1 && (c & 255) <= al + 1, id); }
  }
});

test('the bucket does not run out through a gap', () => {
  const w = 120, h = 120, px = new Uint32Array(w * h);
  for (let i = 20; i <= 100; i++) for (let k = 0; k < 3; k++) { px[(20 + k) * w + i] = px[(98 + k) * w + i] = px[i * w + 20 + k] = 0xff000000; if (i < 58 || i > 61) px[i * w + 98 + k] = 0xff000000; }
  const tight = fillRegion(px, w, h, 60, 60, 0.1, 4), loose = fillRegion(px, w, h, 60, 60, 0.1, 0);
  assert.equal(tight[10 * w + 10], 0);
  assert.equal(loose[10 * w + 10], 1);
  const r = applyFill(w, h, tilesOf(px, w, h), fillCoverage(tight, w, h, 1), [0, 0, 1], 1, null, false);
  assert.equal(layerPixels(r.tiles, w, h)[60 * w + 60], 0xff0000ff);
});

test('a wand selection moved twice leaves nothing behind', () => {
  const w = 300, h = 300;
  const tiles = stroke(w, h, new Map(), 'pen', [[60, 60], [61, 60]], { size: 60 });
  let sel = PaintSelection.wand(layerPixels(tiles, w, h), w, h, 60, 60, 0.15), now = tiles;
  for (let k = 0; k < 2; k++) {
    const l = Lifted.of(now, w, h, sel), map = new Homography([1, 0, 70, 0, 1, 50, 0, 0]);
    assert.ok(l.rest.every(c => c === 0), 'left behind');
    now = tilesOf(l.place(map, w, h), w, h, now);
    sel = sel.mapped(map);
  }
  assert.equal(layerPixels(now, w, h)[160 * w + 200], 0xffff0000);
  assert.deepEqual(sel.value(200, 160), 255);
  assert.equal(PaintSelection.thing(layerPixels(now, w, h), w, h, 200, 160).value(200, 150), 255);
});

test('selections: invert, combine, polygon', () => {
  const a = PaintSelection.polygon(300, 300, [[10, 10], [100, 10], [100, 100], [10, 100]]);
  assert.deepEqual(a.bounds(), [10, 10, 99, 99]);
  assert.equal(a.invert().value(50, 50), 0);
  assert.equal(a.invert().value(299, 299), 255);
  const b = PaintSelection.polygon(300, 300, [[50, 50], [150, 50], [150, 150], [50, 150]]);
  assert.deepEqual(a.combine(b, 'intersect').bounds(), [50, 50, 99, 99]);
  assert.equal(a.combine(b, 'subtract').value(60, 60), 0);
  assert.deepEqual(a.combine(b, 'add').bounds(), [10, 10, 149, 149]);
  assert.deepEqual(PaintSelection.all(300, 300).bounds(), [0, 0, 299, 299]);
});

test('homography and its inverse', () => {
  const m = Homography.between([0, 0, 10, 0, 10, 10, 0, 10], [5, 5, 40, 8, 38, 44, 2, 40]), i = m.inverse();
  const x = m.x(3, 7), y = m.y(3, 7);
  assert.ok(Math.abs(i.x(x, y) - 3) < 1e-6 && Math.abs(i.y(x, y) - 7) < 1e-6);
});

test('quick shapes and rulers', () => {
  const s = (x, y) => ({ x, y, p: 1, tilt: 0 });
  assert.equal(fitShape(Array.from({ length: 30 }, (_, i) => s(i * 10, i * 5 + i % 2)))?.kind, 'line');
  assert.equal(fitShape(Array.from({ length: 61 }, (_, i) => s(Math.cos(i / 30 * Math.PI) * 100, Math.sin(i / 30 * Math.PI) * 100)))?.kind, 'circle');
  const at = snapper(standardRuler('circle', 200, 200), 150, 100)(100, 190);
  assert.ok(Math.abs(Math.hypot(at[0] - 100, at[1] - 100) - 50) < 1e-9);
});

test('filters', () => {
  assert.deepEqual([...curveTable([])].slice(-1), [...curveTable([[0, 0], [1, 1]])].slice(-1));
  assert.equal(curveTable([[0, 0], [1, 1]])[128], 128);
  const px = new Uint32Array([0xffff0000]);
  assert.equal(hsb(px.slice(), 120, 0, 0)[0], 0xff00ff00);
  assert.deepEqual([...blur(new Uint32Array(9).fill(0xff102030), 3, 3, 4)], [...new Uint32Array(9).fill(0xff102030)]);
  assert.equal(toHex(parseHex('#12aBcd')), '#12ABCD');
  assert.equal(blendPixel(0xffffffff, 0xff808080, 256, 'multiply'), 0xff808080);
});

test('PackBits preserves alternating two-pixel runs and isolated pixels', () => {
  const row = Uint8Array.from({ length: 8192 }, (_, x) => [17, 17, 201][x % 3]);
  const packed = packBits(row);
  const decoded = [];
  for (let i = 0; i < packed.length;) {
    const header = packed[i++];
    if (header < 128) {
      decoded.push(...packed.slice(i, i + header + 1));
      i += header + 1;
    } else if (header > 128) {
      decoded.push(...Array(257 - header).fill(packed[i++]));
    }
  }
  assert.deepEqual(Uint8Array.from(decoded), row);
});

test('psd', async () => {
  assert.deepEqual([...packBits(new Uint8Array([1, 1, 1, 2, 3]))], [254, 1, 1, 2, 3]);
  const tiles = stroke(300, 200, new Map(), 'pen', [[50, 50], [200, 150]]);
  const b = new Uint8Array(await encodePsd([new Layer({ name: '线稿', tiles })], 300, 200, 0xffffffff, null).arrayBuffer());
  assert.equal(String.fromCharCode(...b.slice(0, 4)), '8BPS');
});

test('a painting is saved and read back, and merges layer by layer', async () => {
  const d = PaintDocument.create(500, 400, { bg: [0.9, 0.8, 0.7], paper: 'sketch' });
  const tiles = stroke(500, 400, new Map(), 'gpen', [[50, 50], [400, 300]]);
  d.setLayers([d.layers[0].with({ tiles }), new Layer({ name: 'two', z: 2, clip: true, blend: 'multiply', opacity: 0.5 })]);
  d.addFrame(new Blob(['x']));
  const blob = await PaintDocument.encode(await d.snapshot());
  assert.ok(await isPainting(blob));
  const a = await PaintDocument.load(blob), b = await PaintDocument.load(blob);
  assert.deepEqual([a.w, a.h, a.bg, a.paper, a.layers.length, a.frames.length], [500, 400, [0.9, 0.8, 0.7], 'sketch', 2, 1]);
  assert.deepEqual([a.layers[1].clip, a.layers[1].blend, a.layers[1].opacity], [true, 'multiply', 0.5]);
  const p = layerPixels(tiles, 500, 400), q = layerPixels(a.layers[0].tiles, 500, 400);
  assert.ok(p.every((c, i) => c === q[i] || ((c >>> 24) < 255 && (c >>> 24) === (q[i] >>> 24))));
  a.setLayers([a.layers[0], a.layers[1].with({ name: 'mine' })]);
  b.setLayers([b.layers[0].with({ opacity: 0.3 }), b.layers[1]]);
  paintMerge(a, b);
  assert.deepEqual(a.layers.map(l => [l.name, l.opacity]), [[d.layers[0].name, 0.3], ['mine', 0.5]]);
  assert.equal(paintMerge(a, b), 0);
  d.undo();
  assert.equal(d.layers.length, 1);
  d.redo();
  assert.equal(d.layers.length, 2);
  assert.ok(new Tile(new Uint32Array(TILE_PX)).weight > 0 && tileKey(2, 3) > 0);
});
