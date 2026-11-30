// @ts-check
// Laying strokes (K:core/paint/Painter.kt).
import { TILE, TILE_PX, argb, blendPixel, mul, noise, scale, tileKey } from './raster.js';
import { IDENTITY, mapAngle, mapX, mapY, symmetryMaps } from './symmetry.js';

/** One sample of the pen, in canvas pixels; `tilt` 0 upright .. 1 lying flat. @typedef {{x: number, y: number, p: number, tilt: number}} Sample */

/** Smoothing of the hand's tremor: the line follows the pen as a weight on a string follows the hand. */
export class Stabilizer {
  /** @param {number} amount */
  constructor(amount) { this.amount = amount; /** @type {Sample|null} */ this.s = null; /** @type {Sample|null} */ this.last = null; }

  /** @param {Sample} q */
  push(q) {
    this.last = q;
    if (!this.s || this.amount <= 0.001) { this.s = { ...q }; return [q]; }
    const k = 1 - Math.min(1, Math.max(0, this.amount)) * 0.93, s = this.s;
    s.x += (q.x - s.x) * k; s.y += (q.y - s.y) * k; s.p += (q.p - s.p) * Math.max(k, 0.35); s.tilt += (q.tilt - s.tilt) * k;
    return [{ ...s }];
  }

  /** The rest of the way to where the pen was lifted. @returns {Sample[]} */
  finish() {
    const a = this.s, b = this.last;
    if (!a || !b || this.amount <= 0.001) return [];
    return [1, 2, 3, 4, 5, 6].map(i => { const t = i / 6; return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, p: a.p + (b.p - a.p) * t, tilt: b.tilt }; });
  }
}

/** A small fixed random sequence (the same strokes scatter the same way, on every device). */
class SeededRandom {
  constructor(seed = 42n) { this.s = BigInt.asUintN(64, seed * 6364136223846793005n + 1442695040888963407n); }
  next() {
    this.s = BigInt.asUintN(64, this.s * 6364136223846793005n + 1442695040888963407n);
    return Number(this.s >> 11n) / 9007199254740992;
  }
}

const clamp01 = (/** @type {number} */ v) => Math.min(1, Math.max(0, v));

/**
 * Lays a stroke of `brush` on a layer being painted (`surface`, which started as `orig`).
 *
 * A painting brush keeps how much of each pixel the stroke covers (0..1) and works out the pixel from
 * the layer as it was before the stroke, so that a stroke never darkens where it crosses itself beyond
 * its opacity (unless the brush builds up). A brush that picks up the paint under it, smudges or blurs
 * works on the pixels directly.
 */
export class Painter {
  /** @param {import('./raster.js').Surface} surface @param {Map<number, import('./raster.js').Tile>} orig @param {import('./brush.js').Brush} brush @param {number[]} color
   * @param {import('./symmetry.js').Symmetry|null} symmetry @param {import('./selection.js').PaintSelection|null} selection @param {boolean} alphaLock */
  constructor(surface, orig, brush, color, symmetry, selection, alphaLock) {
    this.surface = surface; this.orig = orig; this.brush = brush; this.selection = selection; this.alphaLock = alphaLock;
    this.w = surface.w; this.h = surface.h;
    [this.cr, this.cg, this.cb] = color.map(v => Math.floor(clamp01(v) * 255 + 0.5));
    this.maps = symmetry ? symmetryMaps(symmetry) : [IDENTITY];
    this.masked = brush.kind === 'erase' || (brush.kind === 'paint' && brush.mixing <= 0.001);
    this.dirAngle = brush.angle;
    this.rnd = new SeededRandom();
    this.stab = new Stabilizer(brush.stabilizer);
    this.patchSide = 0;
    this._fresh();
  }

  _fresh() {
    /** @type {Map<number, Float32Array>} */ this.mask = new Map();
    /** @type {Sample|null} */ this.prev = null;
    this.left = 0; this.travelled = 0; this.dabs = 0;
    this.carry = this.maps.map(() => [this.cr / 255, this.cg / 255, this.cb / 255]);
    /** @type {(Float32Array|null)[]} */ this.patches = this.maps.map(() => null);
  }

  /** @param {Sample} s */
  add(s) { for (const q of this.stab.push(s)) this._walk(q); }

  finish() {
    for (const q of this.stab.finish()) this._walk(q);
    if (this.dabs === 0 && this.prev) this._dab(this.prev.x, this.prev.y, this.prev.p, this.prev.tilt);
  }

  /** Start the stroke again from nothing (a quick shape replaces what was drawn). */
  restart() { this.surface.reset(this.orig); this._fresh(); }

  /** The diameter of a dab at pressure `p` and tilt `tilt`. @param {number} p */
  diameter(p, tilt = 0) {
    const b = this.brush;
    let d = b.size * Math.max(b.min_size, 1 - b.size_pressure * (1 - clamp01(p)));
    if (b.tilt > 0) d *= 1 + b.tilt * 2.5 * clamp01(tilt);
    if (b.taper > 0) d *= 0.15 + 0.85 * Math.min(1, this.travelled / (b.taper * b.size + 1e-9));
    return Math.max(0.5, d);
  }

  /** @param {number} p @param {number} tilt */
  _step(p, tilt) { return Math.max(0.4, this.brush.spacing * this.diameter(p, tilt)); }

  /** @param {Sample} s */
  _walk(s) {
    const a = this.prev;
    if (!a) { this.prev = s; this._dab(s.x, s.y, s.p, s.tilt); this.left = this._step(s.p, s.tilt); return; }
    const dx = s.x - a.x, dy = s.y - a.y, seg = Math.hypot(dx, dy);
    if (seg < 1e-6) { this.prev = { x: a.x, y: a.y, p: Math.max(a.p, s.p), tilt: s.tilt }; return; }
    if (this.brush.follow_angle) this.dirAngle = Math.atan2(dy, dx) * 180 / Math.PI;
    let pos = 0;
    while (seg - pos >= this.left) {
      pos += this.left;
      const t = pos / seg, p = a.p + (s.p - a.p) * t, tilt = a.tilt + (s.tilt - a.tilt) * t;
      this.travelled += this.left;
      this._dab(a.x + dx * t, a.y + dy * t, p, tilt);
      this.left = this._step(p, tilt);
    }
    this.left -= seg - pos;
    this.travelled += seg - pos;
    this.prev = s;
  }

  /** @param {number} x @param {number} y @param {number} p @param {number} tilt */
  _dab(x, y, p, tilt) {
    const b = this.brush, d = this.diameter(p, tilt);
    this.dabs++;
    if (b.scatter > 0) {
      const r = b.scatter * d * 0.5 * Math.sqrt(this.rnd.next()), t = this.rnd.next() * 2 * Math.PI;
      x += Math.cos(t) * r; y += Math.sin(t) * r;
    }
    const alpha = 1 - b.opacity_pressure * (1 - clamp01(p));
    const r = (b.scatter > 0 ? d * (0.35 + 0.65 * this.rnd.next()) : d) / 2;
    for (let i = 0; i < this.maps.length; i++) {
      const m = this.maps[i], ang = mapAngle(m, this.dirAngle), mx = mapX(m, x, y), my = mapY(m, x, y);
      if (this.masked) this._maskDab(mx, my, r, alpha, ang);
      else if (b.kind === 'smudge') this._smudgeDab(i, mx, my, r, alpha * b.opacity, ang);
      else if (b.kind === 'blur') this._blurDab(mx, my, r, alpha * b.opacity, ang);
      else this._wetDab(i, mx, my, r, alpha, ang);
    }
  }

  /** How much a dab of radius `r` at (cx, cy) covers the pixel whose middle is (px, py).
   * @param {number} px @param {number} py @param {number} cx @param {number} cy @param {number} r @param {number} ca @param {number} sa */
  _coverage(px, py, cx, cy, r, ca, sa) {
    const b = this.brush, dx = px - cx, dy = py - cy, u = dx * ca + dy * sa;
    let v = -dx * sa + dy * ca;
    if (b.roundness < 0.999) v /= Math.max(0.05, b.roundness);
    let shrink = 1;
    if (r < 0.75) { shrink = (r / 0.75) * (r / 0.75); r = 0.75; }
    const dist = Math.sqrt(u * u + v * v);
    if (dist >= r + 0.5) return 0;
    let c;
    if (b.hardness >= 0.98) c = Math.min(1, Math.max(0, r - dist + 0.5));
    else {
      const inner = r * b.hardness;
      if (dist <= inner) c = 1;
      else if (dist >= r) return 0;
      else { const t = (dist - inner) / (r - inner); c = 1 - t * t * (3 - 2 * t); }
    }
    if (b.wet_edge > 0) { const e = Math.min(1, dist / r); c *= (1 - b.wet_edge) + b.wet_edge * (0.35 + 0.65 * e * e); }
    if (b.grain > 0) c *= Math.min(1, Math.max(0, 1 - b.grain + b.grain * (noise(px / b.grain_scale, py / b.grain_scale) * 1.9 - 0.45)));
    return c * shrink;
  }

  /** Run `fn` for each tile the box (inclusive) touches, with the box's part in it.
   * @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1
   * @param {(key: number, bx: number, by: number, ax: number, ay: number, zx: number, zy: number) => void} fn */
  _eachTile(x0, y0, x1, y1, fn) {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(this.w - 1, x1); y1 = Math.min(this.h - 1, y1);
    if (x0 > x1 || y0 > y1) return;
    for (let ty = y0 >> 8; ty <= y1 >> 8; ty++) for (let tx = x0 >> 8; tx <= x1 >> 8; tx++) {
      const bx = tx * TILE, by = ty * TILE;
      fn(tileKey(tx, ty), bx, by, Math.max(x0, bx), Math.max(y0, by), Math.min(x1, bx + 255), Math.min(y1, by + 255));
    }
  }

  // -- painting and erasing through the stroke's coverage

  /** @param {number} cx @param {number} cy @param {number} r @param {number} alpha @param {number} angle */
  _maskDab(cx, cy, r, alpha, angle) {
    const b = this.brush, ext = r / Math.max(0.05, Math.min(1, b.roundness)) + 1;
    const ca = Math.cos(angle * Math.PI / 180), sa = Math.sin(angle * Math.PI / 180);
    const { flow, opacity, buildup } = b, erase = b.kind === 'erase';
    this._eachTile(Math.floor(cx - ext), Math.floor(cy - ext), Math.ceil(cx + ext), Math.ceil(cy + ext), (key, bx, by, ax, ay, zx, zy) => {
      const sel = this.selection ? this.selection.tile(key) : null;
      if (this.selection && !sel) return;
      const base = this.orig.get(key)?.px ?? null;
      if ((this.alphaLock || erase) && !base) return;
      let m = this.mask.get(key);
      if (!m) { m = new Float32Array(TILE_PX); this.mask.set(key, m); }
      const out = this.surface.write(key);
      for (let y = ay; y <= zy; y++) for (let x = ax; x <= zx; x++) {
        const c = this._coverage(x + 0.5, y + 0.5, cx, cy, r, ca, sa) * alpha;
        if (c <= 0) continue;
        const i = (y - by) * TILE + x - bx, was = m[i];
        const now = buildup ? was + flow * c * (1 - was) : c > was ? was + flow * (c - was) : was;
        if (now <= was) continue;
        m[i] = now;
        let k = now * opacity;
        if (sel) k *= sel[i] / 255;
        out[i] = this._paintPixel(base ? base[i] : 0, k, erase);
      }
    });
  }

  /** The layer's pixel `b` (as it was before the stroke) with the stroke on it at strength `k`. @param {number} b @param {number} k @param {boolean} erase */
  _paintPixel(b, k, erase) {
    const a = Math.min(255, Math.floor(k * 255 + 0.5));
    if (a <= 0) return b;
    if (erase) return scale(b, 256 - (a + (a >> 7)));
    return this.alphaLock ? lockMix(b, this.cr, this.cg, this.cb, a) : blendPixel(b, argb(this.cr, this.cg, this.cb, a));
  }

  // -- brushes that work on the pixels directly

  /** A wet brush: picks up some of the colour under it, and lays what it carries.
   * @param {number} copy @param {number} cx @param {number} cy @param {number} r @param {number} alpha @param {number} angle */
  _wetDab(copy, cx, cy, r, alpha, angle) {
    const b = this.brush, c = this.carry[copy];
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let k = 0; k < 9; k++) {
      const t = k * 2.399963, rad = r * 0.7 * Math.sqrt((k + 0.5) / 9);
      const px = this.surface.get(Math.floor(cx + Math.cos(t) * rad), Math.floor(cy + Math.sin(t) * rad));
      sa += (px >>> 24) / 255; sr += ((px >>> 16) & 255) / 255; sg += ((px >>> 8) & 255) / 255; sb += (px & 255) / 255;
    }
    const pick = b.mixing * sa / 9, reload = 0.12 * (1 - b.mixing);
    c[0] = c[0] * (1 - pick) + (sa > 0 ? sr / sa : 0) * pick; c[1] = c[1] * (1 - pick) + (sa > 0 ? sg / sa : 0) * pick; c[2] = c[2] * (1 - pick) + (sa > 0 ? sb / sa : 0) * pick;
    c[0] += (this.cr / 255 - c[0]) * reload; c[1] += (this.cg / 255 - c[1]) * reload; c[2] += (this.cb / 255 - c[2]) * reload;
    const [pr, pg, pb] = c.map(v => Math.min(255, Math.max(0, Math.floor(v * 255))));
    const ext = r / Math.max(0.05, Math.min(1, b.roundness)) + 1, strength = b.opacity * b.flow * alpha;
    const ca = Math.cos(angle * Math.PI / 180), sn = Math.sin(angle * Math.PI / 180);
    this._eachTile(Math.floor(cx - ext), Math.floor(cy - ext), Math.ceil(cx + ext), Math.ceil(cy + ext), (key, bx, by, ax, ay, zx, zy) => {
      const sel = this.selection ? this.selection.tile(key) : null;
      if ((this.selection && !sel) || (this.alphaLock && !this.surface.read(key))) return;
      const out = this.surface.write(key);
      for (let y = ay; y <= zy; y++) for (let x = ax; x <= zx; x++) {
        let k = this._coverage(x + 0.5, y + 0.5, cx, cy, r, ca, sn) * strength;
        if (k <= 0) continue;
        const i = (y - by) * TILE + x - bx;
        if (sel) k *= sel[i] / 255;
        const a = Math.min(255, Math.floor(k * 255 + 0.5));
        if (a > 0) out[i] = this.alphaLock ? lockMix(out[i], pr, pg, pb, a) : blendPixel(out[i], argb(pr, pg, pb, a));
      }
    });
  }

  /** Smudge: what was under the last dab is laid down here, and what is here is taken along.
   * @param {number} copy @param {number} cx @param {number} cy @param {number} r @param {number} strength @param {number} angle */
  _smudgeDab(copy, cx, cy, r, strength, angle) {
    const side = Math.ceil(this.brush.size) + 3, half = side >> 1;
    if (this.patchSide !== side) { this.patchSide = side; this.patches = this.maps.map(() => null); }
    const ix = Math.floor(cx), iy = Math.floor(cy);
    const patch = this.patches[copy];
    if (!patch) {
      const p = new Float32Array(side * side * 4);
      for (let j = 0, o = 0; j < side; j++) for (let i = 0; i < side; i++, o += 4) {
        const px = this.surface.get(ix - half + i, iy - half + j);
        p[o] = px >>> 24; p[o + 1] = (px >>> 16) & 255; p[o + 2] = (px >>> 8) & 255; p[o + 3] = px & 255;
      }
      this.patches[copy] = p;
      return;
    }
    const ca = Math.cos(angle * Math.PI / 180), sn = Math.sin(angle * Math.PI / 180), keep = 0.55 + 0.4 * strength, gain = 1 - keep;
    this._eachTile(ix - half, iy - half, ix - half + side - 1, iy - half + side - 1, (key, bx, by, ax, ay, zx, zy) => {
      const sel = this.selection ? this.selection.tile(key) : null;
      if (this.selection && !sel) return;
      const out = this.surface.write(key);
      for (let y = ay; y <= zy; y++) for (let x = ax; x <= zx; x++) {
        const q = ((y - iy + half) * side + (x - ix + half)) * 4, i = (y - by) * TILE + x - bx;
        let k = this._coverage(x + 0.5, y + 0.5, cx, cy, r, ca, sn) * strength, b = out[i];
        if (k > 0) {
          if (sel) k *= sel[i] / 255;
          const ba = b >>> 24, br = (b >>> 16) & 255, bg = (b >>> 8) & 255, bb = b & 255;
          const a = Math.min(255, Math.floor(this.alphaLock ? ba : ba + (patch[q] - ba) * k));
          b = out[i] = (a << 24 | Math.min(a, Math.floor(br + (patch[q + 1] - br) * k)) << 16 | Math.min(a, Math.floor(bg + (patch[q + 2] - bg) * k)) << 8 | Math.min(a, Math.floor(bb + (patch[q + 3] - bb) * k))) >>> 0;
        }
        patch[q] = patch[q] * keep + (b >>> 24) * gain; patch[q + 1] = patch[q + 1] * keep + ((b >>> 16) & 255) * gain;
        patch[q + 2] = patch[q + 2] * keep + ((b >>> 8) & 255) * gain; patch[q + 3] = patch[q + 3] * keep + (b & 255) * gain;
      }
    });
  }

  /** Blur: each pixel under the dab moves toward the average around it. @param {number} cx @param {number} cy @param {number} r @param {number} strength @param {number} angle */
  _blurDab(cx, cy, r, strength, angle) {
    const ext = r + 1, rb = Math.max(1, Math.floor(r / 5)), step = Math.max(1, rb >> 1);
    const ca = Math.cos(angle * Math.PI / 180), sn = Math.sin(angle * Math.PI / 180);
    const x0 = Math.floor(cx - ext), y0 = Math.floor(cy - ext), x1 = Math.ceil(cx + ext), y1 = Math.ceil(cy + ext);
    const bw = x1 - x0 + 1 + 2 * rb, bh = y1 - y0 + 1 + 2 * rb, src = new Uint32Array(bw * bh);
    for (let j = 0, o = 0; j < bh; j++) for (let i = 0; i < bw; i++, o++) src[o] = this.surface.get(x0 - rb + i, y0 - rb + j);
    const toward = (/** @type {number} */ v, /** @type {number} */ to, /** @type {number} */ k) => Math.max(0, Math.trunc(v + (to - v) * k));
    this._eachTile(x0, y0, x1, y1, (key, bx, by, ax, ay, zx, zy) => {
      const sel = this.selection ? this.selection.tile(key) : null;
      if ((this.selection && !sel) || !this.surface.read(key)) return;
      const out = this.surface.write(key);
      for (let y = ay; y <= zy; y++) for (let x = ax; x <= zx; x++) {
        let k = this._coverage(x + 0.5, y + 0.5, cx, cy, r, ca, sn) * strength;
        if (k <= 0) continue;
        const i = (y - by) * TILE + x - bx, lx = x - x0 + rb, ly = y - y0 + rb;
        if (sel) k *= sel[i] / 255;
        let sa = 0, sr = 0, sg = 0, sb = 0, n = 0;
        for (let dy = -rb; dy <= rb; dy += step) for (let dx = -rb; dx <= rb; dx += step) {
          const c = src[(ly + dy) * bw + lx + dx];
          sa += c >>> 24; sr += (c >>> 16) & 255; sg += (c >>> 8) & 255; sb += c & 255; n++;
        }
        const b = out[i], ba = b >>> 24;
        const a = this.alphaLock ? ba : Math.min(255, toward(ba, (sa / n) | 0, k));
        out[i] = (a << 24 | Math.min(a, toward((b >>> 16) & 255, (sr / n) | 0, k)) << 16 | Math.min(a, toward((b >>> 8) & 255, (sg / n) | 0, k)) << 8 | Math.min(a, toward(b & 255, (sb / n) | 0, k))) >>> 0;
      }
    });
  }
}

/** Colour (r, g, b) laid at `a` over `b` keeping `b`'s alpha. @param {number} b @param {number} r @param {number} g @param {number} bl @param {number} a */
function lockMix(b, r, g, bl, a) {
  const ba = b >>> 24;
  if (ba === 0) return b;
  const inv = 255 - a;
  return (ba << 24 | Math.min(255, mul((b >>> 16) & 255, inv) + mul(mul(r, ba), a)) << 16 | Math.min(255, mul((b >>> 8) & 255, inv) + mul(mul(g, ba), a)) << 8 | Math.min(255, mul(b & 255, inv) + mul(mul(bl, ba), a))) >>> 0;
}
