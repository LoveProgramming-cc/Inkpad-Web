// @ts-check
// Moving, scaling, distorting and liquifying (K:core/paint/Transform.kt).
import { blendPixel, layerPixels, withAlpha } from './raster.js';

/** The premultiplied pixel at (x, y), read between pixels (bilinear); 0 outside. @param {Uint32Array} px @param {number} w @param {number} h @param {number} x @param {number} y */
export function sample(px, w, h, x, y) {
  const fx = x - 0.5, fy = y - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
  const l = x0 >= 0 && x0 < w, r = x0 >= -1 && x0 < w - 1, t = y0 >= 0 && y0 < h, b = y0 >= -1 && y0 < h - 1, o = y0 * w + x0;
  const c00 = l && t ? px[o] : 0, c10 = r && t ? px[o + 1] : 0, c01 = l && b ? px[o + w] : 0, c11 = r && b ? px[o + w + 1] : 0;
  if (c00 === c10 && c00 === c01 && c00 === c11) return c00;
  let out = 0;
  for (let s = 24; s >= 0; s -= 8) {
    const v = (((c00 >>> s) & 255) * (1 - ax) + ((c10 >>> s) & 255) * ax) * (1 - ay) + (((c01 >>> s) & 255) * (1 - ax) + ((c11 >>> s) & 255) * ax) * ay;
    out |= Math.min(255, Math.floor(v + 0.5)) << s;
  }
  return out >>> 0;
}

/** A projective map of the plane, x' = (a x + b y + c) / (g x + h y + 1), y' = (d x + e y + f) / (...). */
export class Homography {
  /** @param {number[]} m */
  constructor(m) { this.m = m; }
  /** @param {number} x @param {number} y */
  x(x, y) { const m = this.m; return (m[0] * x + m[1] * y + m[2]) / (m[6] * x + m[7] * y + 1); }
  /** @param {number} x @param {number} y */
  y(x, y) { const m = this.m; return (m[3] * x + m[4] * y + m[5]) / (m[6] * x + m[7] * y + 1); }

  inverse() {
    const [a, b, c, d, e, f, g, h] = this.m;
    const A = e - f * h, B = -(d - f * g), C = d * h - e * g, k = a * e - b * d;
    return new Homography([A, -(b - c * h), b * f - c * e, B, a - c * g, -(a * f - c * d), C, -(a * h - b * g)].map(v => v / k));
  }

  static identity() { return new Homography([1, 0, 0, 0, 1, 0, 0, 0]); }

  /** The map taking the four corners `src` (x, y pairs) to `dst`. @param {number[]} src @param {number[]} dst */
  static between(src, dst) {
    /** @type {number[][]} */ const a = [];
    for (let k = 0; k < 4; k++) {
      const x = src[2 * k], y = src[2 * k + 1], u = dst[2 * k], v = dst[2 * k + 1];
      a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let col = 0; col < 8; col++) {
      let piv = col;
      for (let r = col + 1; r < 8; r++) if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
      [a[col], a[piv]] = [a[piv], a[col]];
      const p = a[col][col];
      if (Math.abs(p) < 1e-12) return Homography.identity();
      for (let c = col; c < 9; c++) a[col][c] /= p;
      for (let r = 0; r < 8; r++) if (r !== col) { const f = a[r][col]; if (f) for (let c = col; c < 9; c++) a[r][c] -= f * a[col][c]; }
    }
    return new Homography(a.map(r => r[8]));
  }

  /** Move by (dx, dy), scale by (sx, sy) and turn by `deg` about (cx, cy).
   * @param {number} cx @param {number} cy @param {number} dx @param {number} dy @param {number} sx @param {number} sy @param {number} deg */
  static affine(cx, cy, dx, dy, sx, sy, deg) {
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), a = c * sx, b = -s * sy, d = s * sx, e = c * sy;
    return new Homography([a, b, cx + dx - (a * cx + b * cy), d, e, cy + dy - (d * cx + e * cy), 0, 0]);
  }
}

/** What a transform moves: the selected part of a layer (or all of it), lifted off. `rest` is the layer
 * without it; `px` the lifted pixels in the box x0, y0, bw × bh. */
export class Lifted {
  /** @param {Uint32Array} rest @param {Uint32Array} px @param {number} x0 @param {number} y0 @param {number} bw @param {number} bh */
  constructor(rest, px, x0, y0, bw, bh) { this.rest = rest; this.px = px; this.x0 = x0; this.y0 = y0; this.bw = bw; this.bh = bh; }

  /** @param {Map<number, import('./raster.js').Tile>} tiles @param {number} w @param {number} h @param {import('./selection.js').PaintSelection|null} selection */
  static of(tiles, w, h, selection) {
    const all = layerPixels(tiles, w, h);
    let box = selection ? selection.bounds() : null;
    if (!selection) {
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (all[i]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
      box = x1 < 0 ? null : [x0, y0, x1, y1];
    }
    if (!box) return null;
    const bw = box[2] - box[0] + 1, bh = box[3] - box[1] + 1, px = new Uint32Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const gx = box[0] + x, gy = box[1] + y, i = gy * w + gx, m = selection ? selection.value(gx, gy) : 255;
      if (!m) continue;
      px[y * bw + x] = withAlpha(all[i], m);
      all[i] = m >= 255 ? 0 : withAlpha(all[i], 255 - m);
    }
    return new Lifted(all, px, box[0], box[1], bw, bh);
  }

  /** The corners of the lifted box, x, y pairs from the top left, clockwise. */
  corners() { const { x0, y0, bw, bh } = this; return [x0, y0, x0 + bw, y0, x0 + bw, y0 + bh, x0, y0 + bh]; }

  /** The layer with the lifted pixels put down again through `map` (from where they were). @param {Homography} map @param {number} w @param {number} h */
  place(map, w, h, smooth = true) {
    const out = this.rest.slice(), c = this.corners(), { px, bw, bh, x0, y0 } = this;
    const xs = [0, 2, 4, 6].map(i => map.x(c[i], c[i + 1])), ys = [0, 2, 4, 6].map(i => map.y(c[i], c[i + 1]));
    const dx0 = Math.max(0, Math.floor(Math.min(...xs))), dx1 = Math.min(w - 1, Math.ceil(Math.max(...xs)));
    const dy1 = Math.min(h - 1, Math.ceil(Math.max(...ys))), inv = map.inverse();
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= dy1; y++) for (let x = dx0; x <= dx1; x++) {
      const sx = inv.x(x + 0.5, y + 0.5) - x0, sy = inv.y(x + 0.5, y + 0.5) - y0;
      if (!(sx >= -1 && sy >= -1 && sx <= bw + 1 && sy <= bh + 1)) continue;
      let s;
      if (smooth) s = sample(px, bw, bh, sx, sy);
      else { const ix = Math.floor(sx), iy = Math.floor(sy); s = ix < 0 || iy < 0 || ix >= bw || iy >= bh ? 0 : px[iy * bw + ix]; }
      if (s) out[y * w + x] = blendPixel(out[y * w + x], s);
    }
    return out;
  }
}

/** The liquify brush: pushes, twirls, pinches or swells the pixels under it, in place. */
export class Liquify {
  /** @param {import('./raster.js').Surface} surface @param {string} mode @param {number} size @param {number} strength @param {import('./selection.js').PaintSelection|null} selection */
  constructor(surface, mode, size, strength, selection) { this.surface = surface; this.mode = mode; this.size = size; this.strength = strength; this.selection = selection; /** @type {number[]|null} */ this.last = null; }

  /** @param {number} x @param {number} y @param {number} p */
  add(x, y, p) {
    const was = this.last, r = this.size / 2 * (0.4 + 0.6 * p), st = this.strength;
    this.last = [x, y];
    if (this.mode === 'push') {
      if (!was) return;
      const dx = x - was[0], dy = y - was[1], d = Math.hypot(dx, dy);
      if (d < 0.5) { this.last = was; return; }
      const n = Math.max(1, Math.ceil(d / (r * 0.25)));
      for (let k = 1; k <= n; k++) this._warp(was[0] + dx * k / n, was[1] + dy * k / n, r, (u, v, f) => [u - dx / n * f * st * 1.6, v - dy / n * f * st * 1.6]);
      return;
    }
    const k = st * 0.08 * p, mode = this.mode;
    this._warp(x, y, r, (u, v, f) => {
      const ox = u - x, oy = v - y;
      if (mode === 'twirl') { const a = f * k * 3, c = Math.cos(a), s = Math.sin(a); return [x + ox * c - oy * s, y + ox * s + oy * c]; }
      const s = mode === 'pinch' ? 1 + f * k : 1 - f * k;
      return [x + ox * s, y + oy * s];
    });
  }

  /** @param {number} cx @param {number} cy @param {number} r @param {(u: number, v: number, f: number) => number[]} from */
  _warp(cx, cy, r, from) {
    const s = this.surface, x0 = Math.floor(cx - r), y0 = Math.floor(cy - r), x1 = Math.ceil(cx + r), y1 = Math.ceil(cy + r), pad = Math.max(2, Math.ceil(r));
    const bw = x1 - x0 + 1 + 2 * pad, bh = y1 - y0 + 1 + 2 * pad, src = new Uint32Array(bw * bh);
    for (let j = 0, o = 0; j < bh; j++) for (let i = 0; i < bw; i++, o++) src[o] = s.get(x0 - pad + i, y0 - pad + j);
    for (let y = Math.max(0, y0); y <= Math.min(s.h - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(s.w - 1, x1); x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r;
      if (d >= 1) continue;
      const sel = this.selection ? this.selection.value(x, y) : 255;
      if (!sel) continue;
      const f = (1 - d * d) ** 2 * sel / 255, q = from(x + 0.5, y + 0.5, f);
      s.set(x, y, sample(src, bw, bh, q[0] - (x0 - pad), q[1] - (y0 - pad)));
    }
  }
}

/** @type {[string, string][]} */
export const LIQUIFY = [['push', '推动'], ['twirl', '旋转'], ['pinch', '收缩'], ['expand', '膨胀']];
