// @ts-check
// What is selected: a value 0..255 for each pixel, kept by tiles (K:core/paint/PaintSelection.kt).
// A tile not kept is wholly unselected, or wholly selected when it is in `full`.
import { TILE, TILE_PX, mul, tileKey, tileX, tileY } from './raster.js';
import { fillRegion } from './fill.js';

const FULL = new Uint8Array(TILE_PX).fill(255);

export class PaintSelection {
  /** @param {number} w @param {number} h */
  constructor(w, h) { this.w = w; this.h = h; /** @type {Map<number, Uint8Array>} */ this.tiles = new Map(); /** @type {Set<number>} */ this.full = new Set(); }

  /** @param {number} x @param {number} y */
  value(x, y) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
    const k = tileKey(x >> 8, y >> 8);
    if (this.full.has(k)) return 255;
    return this.tiles.get(k)?.[(y & 255) * TILE + (x & 255)] ?? 0;
  }

  /** @param {number} x @param {number} y @param {number} v */
  set(x, y, v) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const k = tileKey(x >> 8, y >> 8);
    if (this.full.has(k)) { if (v >= 255) return; this.full.delete(k); this.tiles.set(k, FULL.slice()); }
    let t = this.tiles.get(k);
    if (!t) { if (v === 0) return; t = new Uint8Array(TILE_PX); this.tiles.set(k, t); }
    t[(y & 255) * TILE + (x & 255)] = v;
  }

  /** The mask of one tile (null: none of it). @param {number} key */
  tile(key) { return this.full.has(key) ? FULL : this.tiles.get(key) ?? null; }

  get empty() { return !this.full.size && [...this.tiles.values()].every(t => t.every(v => v === 0)); }

  /** The box [x0, y0, x1, y1] of what is selected, or null. @returns {number[]|null} */
  bounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (const k of this.full) {
      x0 = Math.min(x0, tileX(k) * TILE); y0 = Math.min(y0, tileY(k) * TILE);
      x1 = Math.max(x1, Math.min(this.w, tileX(k) * TILE + TILE) - 1); y1 = Math.max(y1, Math.min(this.h, tileY(k) * TILE + TILE) - 1);
    }
    for (const [k, t] of this.tiles) {
      const bx = tileX(k) * TILE, by = tileY(k) * TILE;
      for (let i = 0; i < TILE_PX; i++) if (t[i]) {
        const x = bx + (i & 255), y = by + (i >> 8);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    return x1 < 0 ? null : [x0, y0, x1, y1];
  }

  invert() {
    const s = new PaintSelection(this.w, this.h);
    for (let ty = 0; ty * TILE < this.h; ty++) for (let tx = 0; tx * TILE < this.w; tx++) {
      const k = tileKey(tx, ty);
      if (this.full.has(k)) continue;
      const t = this.tiles.get(k);
      if (t) s.tiles.set(k, inside(t.map(v => 255 - v), tx, ty, this.w, this.h)); else s.full.add(k);
    }
    return s;
  }

  /** @param {PaintSelection} other @param {string} mode "replace", "add", "subtract" or "intersect" */
  combine(other, mode) {
    if (mode === 'replace') return other;
    const out = new PaintSelection(this.w, this.h);
    for (const k of new Set([...this.full, ...this.tiles.keys(), ...other.full, ...other.tiles.keys()])) {
      const a = this.tile(k), b = other.tile(k);
      const t = new Uint8Array(TILE_PX);
      let any = 0;
      for (let i = 0; i < TILE_PX; i++) {
        const p = a ? a[i] : 0, q = b ? b[i] : 0;
        any |= t[i] = mode === 'add' ? Math.max(p, q) : mode === 'subtract' ? mul(p, 255 - q) : mul(p, q);
      }
      if (any) out.tiles.set(k, inside(t, tileX(k), tileY(k), this.w, this.h));
    }
    return out;
  }

  /** @param {number} w @param {number} h */
  static all(w, h) {
    const s = new PaintSelection(w, h);
    for (let ty = 0; ty * TILE < h; ty++) for (let tx = 0; tx * TILE < w; tx++) s.full.add(tileKey(tx, ty));
    return s;
  }

  /** The inside of a closed outline, smoothed at its edge. @param {number} w @param {number} h @param {number[][]} pts */
  static polygon(w, h, pts, antialias = true) {
    const s = new PaintSelection(w, h);
    if (pts.length < 3) return s;
    let lowY = Infinity, highY = -Infinity;
    for (const p of pts) { lowY = Math.min(lowY, p[1]); highY = Math.max(highY, p[1]); }
    const minY = Math.max(0, Math.floor(lowY)), maxY = Math.min(h - 1, Math.floor(highY)), sub = antialias ? 4 : 1;
    const cover = new Int32Array(w);
    for (let y = minY; y <= maxY; y++) {
      cover.fill(0);
      let lo = w, hi = -1;
      for (let sy = 0; sy < sub; sy++) {
        const yy = y + (sy + 0.5) / sub;
        /** @type {number[]} */ const xs = [];
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          if ((a[1] <= yy && b[1] > yy) || (b[1] <= yy && a[1] > yy)) xs.push(a[0] + (yy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
        }
        xs.sort((p, q) => p - q);
        for (let i = 0; i + 1 < xs.length; i += 2) {
          const end = Math.min(w * sub - 1, Math.floor(xs[i + 1] * sub - 0.5));
          for (let sx = Math.max(0, Math.ceil(xs[i] * sub - 0.5)); sx <= end; sx++) {
            const px = Math.floor(sx / sub);
            cover[px]++;
            if (px < lo) lo = px; if (px > hi) hi = px;
          }
        }
      }
      for (let x = lo; x <= hi; x++) if (cover[x]) s.set(x, y, Math.min(255, Math.floor(cover[x] * 255 / (sub * sub))));
    }
    return s;
  }

  /** From a whole-canvas map of which pixels. @param {Uint8Array} region @param {number} w @param {number} h */
  static of(region, w, h) {
    const s = new PaintSelection(w, h);
    for (let i = 0; i < region.length; i++) if (region[i]) s.set(i % w, (i / w) | 0, 255);
    return s;
  }

  /** Pixels like the one at (x, y), joined to it (or anywhere): the magic wand.
   * @param {Uint32Array} px the whole canvas @param {number} w @param {number} h @param {number} x @param {number} y @param {number} tolerance */
  static wand(px, w, h, x, y, tolerance, contiguous = true) {
    const region = fillRegion(px, w, h, x, y, tolerance, 0, contiguous);
    if (contiguous && x >= 0 && y >= 0 && x < w && y < h) fringe(region, px, w, h, px[y * w + x]);
    return PaintSelection.of(region, w, h);
  }

  /** The whole thing painted at (x, y): everything joined to it, whatever its colours, up to where nothing is painted.
   * @param {Uint32Array} px @param {number} w @param {number} h @param {number} x @param {number} y */
  static thing(px, w, h, x, y, reach = 24) {
    // The nearest paint to the tap: thin lines need no exact aim.
    let at = -1, best = Infinity;
    for (let yy = Math.max(0, y - reach); yy <= Math.min(h - 1, y + reach); yy++) for (let xx = Math.max(0, x - reach); xx <= Math.min(w - 1, x + reach); xx++) {
      const d = (xx - x) ** 2 + (yy - y) ** 2;
      if (d < best && d <= reach * reach && px[yy * w + xx] >>> 24 >= 8) { best = d; at = yy * w + xx; }
    }
    const s = new PaintSelection(w, h);
    if (at < 0) return s;
    const seen = new Uint8Array(w * h), stack = [at];
    seen[at] = 1;
    while (stack.length) {
      const i = /** @type {number} */ (stack.pop()), cx = i % w, cy = (i / w) | 0;
      s.set(cx, cy, 255);
      for (let ny = Math.max(0, cy - 1); ny <= Math.min(h - 1, cy + 1); ny++) for (let nx = Math.max(0, cx - 1); nx <= Math.min(w - 1, cx + 1); nx++) {
        const j = ny * w + nx;
        if (seen[j] || px[j] >>> 24 === 0) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    return s;
  }

  /** Where this selection is once what it selects has been moved by `map`. @param {import('./transform.js').Homography} map */
  mapped(map) {
    const out = new PaintSelection(this.w, this.h), b = this.bounds();
    if (!b) return out;
    const c = [[b[0], b[1]], [b[2] + 1, b[1]], [b[2] + 1, b[3] + 1], [b[0], b[3] + 1]];
    const xs = c.map(p => map.x(p[0], p[1])), ys = c.map(p => map.y(p[0], p[1]));
    if (![...xs, ...ys].every(v => Number.isFinite(v) && Math.abs(v) < 1e8)) return out;
    const inv = map.inverse();
    const y1 = Math.min(this.h - 1, Math.floor(Math.max(...ys)) + 1), x1 = Math.min(this.w - 1, Math.floor(Math.max(...xs)) + 1);
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= y1; y++) for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= x1; x++) {
      const sx = inv.x(x + 0.5, y + 0.5) - 0.5, sy = inv.y(x + 0.5, y + 0.5) - 0.5;
      if (!(Math.abs(sx) < 1e8 && Math.abs(sy) < 1e8)) continue;
      const ix = Math.floor(sx), iy = Math.floor(sy), ax = sx - ix, ay = sy - iy;
      const top = this.value(ix, iy) * (1 - ax) + this.value(ix + 1, iy) * ax, low = this.value(ix, iy + 1) * (1 - ax) + this.value(ix + 1, iy + 1) * ax;
      const v = top * (1 - ay) + low * ay;
      if (v >= 1) out.set(x, y, Math.min(255, Math.floor(v + 0.5)));
    }
    return out;
  }
}

/** A tile's mask with what lies beyond the canvas cleared. @param {Uint8Array} t @param {number} tx @param {number} ty @param {number} w @param {number} h */
function inside(t, tx, ty, w, h) {
  const nx = w - tx * TILE, ny = h - ty * TILE;
  if (nx < TILE) for (let y = 0; y < TILE; y++) t.fill(0, y * TILE + nx, y * TILE + TILE);
  if (ny < TILE) t.fill(0, ny * TILE);
  return t;
}

/**
 * Take in the soft edge round a region, up to three pixels of it: what fades from the region's colour
 * into what lies beyond. Left out, it would stay behind as an outline when what is selected is moved.
 * @param {Uint8Array} region @param {Uint32Array} px @param {number} w @param {number} h @param {number} seed
 */
function fringe(region, px, w, h, seed) {
  const s0 = seed >>> 24, s1 = (seed >>> 16) & 255, s2 = (seed >>> 8) & 255, s3 = seed & 255;
  const diff = (/** @type {number} */ c) => Math.max(Math.abs((c >>> 24) - s0), Math.abs(((c >>> 16) & 255) - s1), Math.abs(((c >>> 8) & 255) - s2), Math.abs((c & 255) - s3));
  /** @type {number[]} */ let edge = [];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (region[i]) {
    if ((x > 0 && !region[i - 1]) || (x < w - 1 && !region[i + 1]) || (y > 0 && !region[i - w]) || (y < h - 1 && !region[i + w])) edge.push(i);
  }
  for (let step = 0; step < 3; step++) {
    /** @type {number[]} */ const next = [];
    for (const i of edge) {
      const x = i % w, y = (i / w) | 0;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
        const j = ny * w + nx, c = px[j];
        if (region[j] || c === 0) continue;
        const d = diff(c);
        // Still fading: further on it is even less like the region. (Where it no longer is, something else begins.)
        let fades = false;
        for (let qy = Math.max(0, ny - 1); qy <= Math.min(h - 1, ny + 1) && !fades; qy++) for (let qx = Math.max(0, nx - 1); qx <= Math.min(w - 1, nx + 1); qx++) {
          const q = px[qy * w + qx];
          if (q === 0 || diff(q) > d + 2) { fades = true; break; }
        }
        if (fades) { region[j] = 1; next.push(j); }
      }
    }
    edge = next;
  }
}
