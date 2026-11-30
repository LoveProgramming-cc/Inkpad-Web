// @ts-check
// Adjustments of a layer (K:core/paint/Filters.kt): each works on the layer's pixels and is laid back
// within the selection (fully where it is selected, partly at its soft edge).
import { argb, layerPixels, noise as noiseAt, tilesOf, unpremul } from './raster.js';

/** @type {[string, string][]} */
export const FILTERS = [['blur', '高斯模糊'], ['sharpen', '锐化'], ['hsb', '色相 / 饱和度 / 亮度'], ['curves', '曲线'], ['balance', '色彩平衡'], ['invert', '反相'], ['gray', '去色'], ['noise', '杂色']];

/** The layer's tiles with `fn` applied to its pixels (a whole-canvas array).
 * @param {Map<number, import('./raster.js').Tile>} tiles @param {number} w @param {number} h @param {import('./selection.js').PaintSelection|null} selection @param {(px: Uint32Array) => Uint32Array} fn */
export function applyFilter(tiles, w, h, selection, fn) {
  const before = layerPixels(tiles, w, h);
  const after = fn(before.slice());
  if (selection) for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const m = selection.value(x, y);
    if (m < 255) after[i] = m === 0 ? before[i] : lerpPixel(before[i], after[i], m);
  }
  return tilesOf(after, w, h, tiles);
}

/** @param {number} a @param {number} b @param {number} m */
function lerpPixel(a, b, m) {
  let out = 0;
  for (let s = 24; s >= 0; s -= 8) { const x = (a >>> s) & 255, y = (b >>> s) & 255; out |= (x + Math.trunc((y - x) * m / 255)) << s; }
  return out >>> 0;
}

/** A gaussian blur of `radius` pixels (three box blurs), premultiplied so edges do not darken. @param {Uint32Array} px @param {number} w @param {number} h @param {number} radius */
export function blur(px, w, h, radius) {
  if (radius < 0.5) return px;
  const sigma = radius / 2;
  let wl = Math.floor(Math.sqrt(4 * sigma * sigma + 1));
  if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4));
  for (let i = 0; i < 3; i++) {
    const r = ((i < m ? wl : wl + 2) - 1) / 2;
    px = box(box(px, w, h, r, true), w, h, r, false);
  }
  return px;
}

/** @param {Uint32Array} src @param {number} w @param {number} h @param {number} r @param {boolean} across */
function box(src, w, h, r, across) {
  if (r <= 0) return src;
  const out = new Uint32Array(src.length), len = across ? w : h, lines = across ? h : w, step = across ? 1 : w, span = 2 * r + 1;
  for (let l = 0; l < lines; l++) {
    const base = across ? l * w : l, last = len - 1;
    let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
    for (let i = -r; i <= r; i++) { const c = src[base + Math.min(last, Math.max(0, i)) * step]; a0 += c >>> 24; a1 += (c >>> 16) & 255; a2 += (c >>> 8) & 255; a3 += c & 255; }
    for (let i = 0; i < len; i++) {
      out[base + i * step] = (((a0 / span) | 0) << 24 | ((a1 / span) | 0) << 16 | ((a2 / span) | 0) << 8 | ((a3 / span) | 0)) >>> 0;
      const a = src[base + Math.min(last, i + r + 1) * step], b = src[base + Math.max(0, i - r) * step];
      a0 += (a >>> 24) - (b >>> 24); a1 += ((a >>> 16) & 255) - ((b >>> 16) & 255); a2 += ((a >>> 8) & 255) - ((b >>> 8) & 255); a3 += (a & 255) - (b & 255);
    }
  }
  return out;
}

/** Unsharp mask. @param {Uint32Array} px @param {number} w @param {number} h @param {number} radius @param {number} amount */
export function sharpen(px, w, h, radius, amount) {
  const soft = blur(px, w, h, radius);
  return px.map((c, i) => {
    const a = c >>> 24, s = soft[i];
    if (!a) return 0;
    const ch = (/** @type {number} */ k) => { const v = (c >>> k) & 255; return Math.min(a, Math.max(0, Math.round(v + (v - ((s >>> k) & 255)) * amount))) << k; };
    return (a << 24 | ch(16) | ch(8) | ch(0)) >>> 0;
  });
}

/** Each pixel's straight colour through `fn` (c: r, g, b in 0..1, in place), its alpha kept. @param {Uint32Array} px @param {(i: number, c: Float64Array) => void} fn */
export function mapColors(px, fn) {
  const c = new Float64Array(3);
  for (let i = 0; i < px.length; i++) {
    const p = px[i], a = p >>> 24;
    if (!a) continue;
    c[0] = unpremul((p >>> 16) & 255, a) / 255; c[1] = unpremul((p >>> 8) & 255, a) / 255; c[2] = unpremul(p & 255, a) / 255;
    fn(i, c);
    px[i] = argb(byte(c[0]), byte(c[1]), byte(c[2]), a);
  }
  return px;
}
/** @param {number} v */
const byte = v => Math.min(255, Math.max(0, Math.floor(v * 255 + 0.5)));
/** @param {number} v */
const unit = v => Math.min(1, Math.max(0, v));

/** @param {Uint32Array} px @param {number} hue degrees @param {number} sat -1..1 @param {number} bright -1..1 */
export function hsb(px, hue, sat, bright) {
  return mapColors(px, (_, c) => {
    let [h, s, v] = toHsv(c[0], c[1], c[2]);
    h = ((h + hue) % 360 + 360) % 360;
    s = sat >= 0 ? s + (1 - s) * sat : s * (1 + sat);
    v = bright >= 0 ? v + (1 - v) * bright : v * (1 + bright);
    c.set(fromHsv(h, unit(s), unit(v)));
  });
}

/** A curve through `points` ([x, y] in 0..1) as a table of 256 values (monotone cubic). @param {number[][]} points */
export function curveTable(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  if (!pts.length || pts[0][0] > 0) pts.unshift([0, pts[0]?.[1] ?? 0]);
  if (pts[pts.length - 1][0] < 1) pts.push([1, pts.length > 1 || points.length ? pts[pts.length - 1][1] : 1]);
  const n = pts.length, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const d = Array.from({ length: n - 1 }, (_, i) => (ys[i + 1] - ys[i]) / Math.max(1e-9, xs[i + 1] - xs[i]));
  const m = Array.from({ length: n }, (_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2));
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return Uint8Array.from({ length: 256 }, (_, v) => {
    const x = v / 255;
    let k = 0;
    while (k < n - 2 && x > xs[k + 1]) k++;
    const hh = Math.max(1e-9, xs[k + 1] - xs[k]), t = unit((x - xs[k]) / hh), t2 = t * t, t3 = t2 * t;
    return byte((2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * hh * m[k] + (3 * t2 - 2 * t3) * ys[k + 1] + (t3 - t2) * hh * m[k + 1]);
  });
}

/** Curves: `all` for every channel, then one for each (null: straight). @param {Uint32Array} px @param {Uint8Array|null} all @param {(Uint8Array|null)[]} [each] */
export function curves(px, all, each = []) {
  return mapColors(px, (_, c) => {
    for (let i = 0; i < 3; i++) { let v = byte(c[i]); if (all) v = all[v]; const t = each[i]; if (t) v = t[v]; c[i] = v / 255; }
  });
}

/** Colour balance: shifts toward red, green and blue (-1..1 each). @param {Uint32Array} px @param {number[]} shadows @param {number[]} mids @param {number[]} highs */
export function balance(px, shadows, mids, highs) {
  return mapColors(px, (_, c) => {
    const l = (Math.max(c[0], c[1], c[2]) + Math.min(c[0], c[1], c[2])) / 2, ws = unit((0.5 - l) * 2), wh = unit((l - 0.5) * 2), wm = 1 - ws - wh;
    for (let i = 0; i < 3; i++) c[i] = unit(c[i] + 0.3 * (shadows[i] * ws + mids[i] * wm + highs[i] * wh));
  });
}

/** @param {Uint32Array} px */
export const invert = px => mapColors(px, (_, c) => { c[0] = 1 - c[0]; c[1] = 1 - c[1]; c[2] = 1 - c[2]; });
/** @param {Uint32Array} px */
export const gray = px => mapColors(px, (_, c) => { c.fill(0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]); });
/** @param {Uint32Array} px @param {number} w @param {number} amount */
export const addNoise = (px, w, amount) => mapColors(px, (i, c) => {
  const n = (noiseAt((i % w) * 0.9 + 0.31, Math.floor(i / w) * 0.9 + 0.17) - 0.5) * amount;
  c[0] += n; c[1] += n; c[2] += n;
});

// -- colours for the palette: hue in degrees, the rest 0..1

/** @param {number} r @param {number} g @param {number} b @returns {number[]} */
export function toHsv(r, g, b) {
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  const hue = d < 1e-9 ? 0 : mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return [(hue + 360) % 360, mx <= 0 ? 0 : d / mx, mx];
}

/** @param {number} h @param {number} s @param {number} v @returns {number[]} */
export function fromHsv(h, s, v) {
  const c = v * s, hp = ((h % 360 + 360) % 360) / 60, x = c * (1 - Math.abs(hp % 2 - 1)), m = v - c;
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.min(5, Math.floor(hp))];
  return rgb.map(q => q + m);
}

/** @param {number[]} c */
export const toHex = c => '#' + c.slice(0, 3).map(v => Math.floor(v * 255 + 0.5).toString(16).padStart(2, '0')).join('').toUpperCase();

/** @param {string} s @returns {number[]|null} */
export function parseHex(s) {
  const t = s.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(t)) return null;
  const v = parseInt(t, 16);
  return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
