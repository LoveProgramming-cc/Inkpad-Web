// @ts-check
// The paint bucket (K:core/paint/Fill.kt). The region is found on a reference (the whole picture, or
// one layer) and the colour is laid on the layer being painted. A gap in the line art up to `gap`
// pixels wide does not let the colour run out; `expand` grows the result under the lines.
import { Surface, TILE, argb, blendPixel, mul, tileKey } from './raster.js';
import { PaintSelection } from './selection.js';

/** The pixels the bucket fills from (x, y): 1 for each one in the region.
 * @param {Uint32Array} px @param {number} w @param {number} h @param {number} x @param {number} y @param {number} tolerance @param {number} gap */
export function fillRegion(px, w, h, x, y, tolerance, gap, contiguous = true) {
  const out = new Uint8Array(w * h);
  if (x < 0 || y < 0 || x >= w || y >= h) return out;
  const tol = Math.floor(Math.min(1, Math.max(0, tolerance)) * 255), seed = px[y * w + x];
  const s0 = seed >>> 24, s1 = (seed >>> 16) & 255, s2 = (seed >>> 8) & 255, s3 = seed & 255;
  const wall = new Uint8Array(w * h);
  for (let i = 0; i < wall.length; i++) {
    const c = px[i];
    if (c !== seed && (Math.abs((c >>> 24) - s0) > tol || Math.abs(((c >>> 16) & 255) - s1) > tol || Math.abs(((c >>> 8) & 255) - s2) > tol || Math.abs((c & 255) - s3) > tol)) wall[i] = 1;
  }
  if (!contiguous) { for (let i = 0; i < wall.length; i++) out[i] = wall[i] ^ 1; return out; }
  let closed = wall;
  if (gap > 0) { closed = within(wall, w, h, gap); if (closed[y * w + x]) closed = wall; }
  flood(closed, w, h, x, y, out);
  if (closed !== wall) grow(out, wall, w, h, gap + 1);
  return out;
}

/** Pixels within `r` of a set one (a chamfer distance, capped). @param {Uint8Array} src @param {number} w @param {number} h @param {number} r */
export function within(src, w, h, r) {
  const cap = Math.min(250, r * 3 + 3), d = new Uint8Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = src[i] ? 0 : cap;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    let v = d[i];
    if (!v) continue;
    if (x > 0) v = Math.min(v, d[i - 1] + 3);
    if (y > 0) {
      v = Math.min(v, d[i - w] + 3);
      if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
      if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
    }
    d[i] = v;
  }
  for (let y = h - 1, i = w * h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--, i--) {
    let v = d[i];
    if (!v) continue;
    if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
    if (y < h - 1) {
      v = Math.min(v, d[i + w] + 3);
      if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
      if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
    }
    d[i] = v;
  }
  const lim = r * 3;
  for (let i = 0; i < d.length; i++) d[i] = d[i] <= lim ? 1 : 0;
  return d;
}

/** Fill `out` with the 4-connected open pixels reached from (x, y). @param {Uint8Array} wall @param {number} w @param {number} h @param {number} x @param {number} y @param {Uint8Array} out */
function flood(wall, w, h, x, y, out) {
  if (wall[y * w + x]) return;
  const stack = [y * w + x];
  while (stack.length) {
    const i = /** @type {number} */ (stack.pop());
    if (out[i]) continue;
    const yy = (i / w) | 0, row = yy * w;
    let l = i - row, r = l;
    while (l > 0 && !wall[row + l - 1] && !out[row + l - 1]) l--;
    while (r < w - 1 && !wall[row + r + 1] && !out[row + r + 1]) r++;
    out.fill(1, row + l, row + r + 1);
    for (const ny of [yy - 1, yy + 1]) {
      if (ny < 0 || ny >= h) continue;
      for (let xx = l, j = ny * w + l; xx <= r; xx++, j++) {
        if (wall[j] || out[j]) continue;
        stack.push(j);
        while (xx <= r && !wall[j] && !out[j]) { xx++; j++; }
      }
    }
  }
}

/** Grow the region by up to `steps` pixels, only into pixels that are not lines. @param {Uint8Array} region @param {Uint8Array} wall @param {number} w @param {number} h @param {number} steps */
function grow(region, wall, w, h, steps) {
  /** @type {number[]} */ let edge = [];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (region[i] && ((x > 0 && !region[i - 1]) || (x < w - 1 && !region[i + 1]) || (y > 0 && !region[i - w]) || (y < h - 1 && !region[i + w]))) edge.push(i);
  }
  for (let s = 0; s < steps && edge.length; s++) {
    /** @type {number[]} */ const next = [];
    const put = (/** @type {number} */ j) => { if (!region[j] && !wall[j]) { region[j] = 1; next.push(j); } };
    for (const i of edge) {
      const x = i % w;
      if (x > 0) put(i - 1);
      if (x < w - 1) put(i + 1);
      if (i >= w) put(i - w);
      if (i < w * (h - 1)) put(i + w);
    }
    edge = next;
  }
}

/** How much of each pixel the fill covers, 0..255: the region grown by `expand`, with a soft edge.
 * @param {Uint8Array} region @param {number} w @param {number} h @param {number} expand */
export function fillCoverage(region, w, h, expand, antialias = true) {
  const grown = expand > 0 ? within(region, w, h, expand) : region, out = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (grown[i]) out[i] = 255;
    else if (antialias) out[i] = 50 * ((x > 0 ? grown[i - 1] : 0) + (x < w - 1 ? grown[i + 1] : 0) + (y > 0 ? grown[i - w] : 0) + (y < h - 1 ? grown[i + w] : 0));
  }
  return out;
}

/** The layer's tiles with `color` laid where `cover` says, within the selection if there is one.
 * @param {number} w @param {number} h @param {Map<number, import('./raster.js').Tile>} tiles @param {Uint8Array} cover @param {number[]} color @param {number} opacity
 * @param {PaintSelection|null} selection @param {boolean} alphaLock */
export function applyFill(w, h, tiles, cover, color, opacity, selection, alphaLock) {
  const s = new Surface(w, h, tiles);
  const [r, g, b] = color.map(v => Math.min(255, Math.max(0, Math.floor(v * 255 + 0.5))));
  for (let by = 0; by < h; by += TILE) for (let bx = 0; bx < w; bx += TILE) {
    const key = tileKey(bx / TILE, by / TILE), sel = selection ? selection.tile(key) : null;
    if ((selection && !sel) || (alphaLock && !s.read(key))) continue;
    /** @type {Uint32Array|null} */ let out = null;
    for (let y = by; y < Math.min(h, by + TILE); y++) for (let x = bx; x < Math.min(w, bx + TILE); x++) {
      const c = cover[y * w + x];
      if (!c) continue;
      const i = (y - by) * TILE + x - bx;
      let k = c * opacity;
      if (sel) k = k * sel[i] / 255;
      const a = Math.min(255, Math.floor(k));
      if (a <= 0) continue;
      out ??= s.write(key);
      const d = out[i];
      if (alphaLock) {
        const da = d >>> 24, inv = 255 - a;
        out[i] = (da << 24 | (mul((d >>> 16) & 255, inv) + mul(mul(r, da), a)) << 16 | (mul((d >>> 8) & 255, inv) + mul(mul(g, da), a)) << 8 | (mul(d & 255, inv) + mul(mul(b, da), a))) >>> 0;
      } else out[i] = blendPixel(d, argb(r, g, b, a));
    }
  }
  return { tiles: s.commit(), changed: s.touched() };
}

/** The cover of a closed outline (the lasso fill). @param {number} w @param {number} h @param {number[][]} pts */
export function lassoCover(w, h, pts) {
  const sel = PaintSelection.polygon(w, h, pts), out = new Uint8Array(w * h), b = sel.bounds();
  if (b) for (let y = b[1]; y <= b[3]; y++) for (let x = b[0]; x <= b[2]; x++) out[y * w + x] = sel.value(x, y);
  return out;
}
