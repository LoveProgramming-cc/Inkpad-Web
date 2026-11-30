// @ts-check
// Pixels of a painting (K:core/paint/Raster.kt): layers made of 256 × 256 tiles of premultiplied
// ARGB. A tile, once part of a layer, never changes: painting makes new tiles for the parts it
// touches and a new version of the layer, sharing every other tile. So undo keeps only what a
// stroke changed, and a tile written to the file once is not encoded again.
import { decodePng, encodePng, mul, unpremul } from './png.js';

export { mul, unpremul };
export const TILE = 256;
export const TILE_PX = TILE * TILE;

/** @param {number} tx @param {number} ty */
export const tileKey = (tx, ty) => ty * 65536 + tx;
/** @param {number} k */
export const tileX = k => k % 65536;
/** @param {number} k */
export const tileY = k => Math.floor(k / 65536);

/** A tile's pixels, read from its PNG the first time they are wanted; its PNG, made the first time it is. */
export class Tile {
  /** @param {Uint32Array|null} px @param {Uint8Array<ArrayBuffer>|null} [png] */
  constructor(px, png = null) { this._px = px; this._png = png; /** @type {Promise<Uint8Array<ArrayBuffer>>|null} */ this._wait = null; }

  get px() {
    if (this._px) return this._px;
    let out = new Uint32Array(TILE_PX);
    try {
      const d = decodePng(/** @type {Uint8Array} */ (this._png));
      if (d.w === TILE && d.h === TILE) out = /** @type {any} */ (d.px);
      else for (let y = 0; y < Math.min(TILE, d.h); y++) for (let x = 0; x < Math.min(TILE, d.w); x++) out[y * TILE + x] = d.px[y * d.w + x];
    } catch (e) { console.error(e); }
    return (this._px = out);
  }

  /** @returns {Promise<Uint8Array<ArrayBuffer>>} */
  async png() {
    if (this._png) return this._png;
    this._wait ??= encodePng(this.px, TILE, TILE);
    return (this._png = await this._wait);
  }

  /** Bytes this tile holds in memory. */
  get weight() { return this._px ? TILE_PX * 4 : 0; }
}

/** How a layer is put on what is under it: name in the file, label, Photoshop's key. @type {[string, string, string][]} */
export const BLENDS = [['normal', '正常', 'norm'], ['multiply', '正片叠底', 'mul '], ['screen', '滤色', 'scrn'], ['overlay', '叠加', 'over'],
  ['darken', '变暗', 'dark'], ['lighten', '变亮', 'lite'], ['dodge', '颜色减淡', 'div '], ['burn', '颜色加深', 'idiv'],
  ['add', '线性减淡（添加）', 'lddg'], ['soft', '柔光', 'sLit'], ['hard', '强光', 'hLit'], ['difference', '差值', 'diff']];
/** @param {any} key */
export const blendOf = key => (BLENDS.some(b => b[0] === key) ? key : 'normal');

const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A short random id, as layers and references carry. */
export function shortId() {
  let s = '';
  for (let i = 0; i < 10; i++) s += CHARS[Math.floor(Math.random() * 36)];
  return s;
}

/**
 * One layer, as it is at one moment. Changing anything makes a new version (`with`) with an id of
 * its own; `lid` stays the same for the layer's whole life.
 */
export class Layer {
  /** @param {{lid?: string, name: string, opacity?: number, blend?: string, visible?: boolean, locked?: boolean, alphaLock?: boolean, clip?: boolean, z?: number, tiles?: Map<number, Tile>, id?: string}} o */
  constructor(o) {
    this.lid = o.lid ?? shortId(); this.name = o.name; this.opacity = o.opacity ?? 1; this.blend = o.blend ?? 'normal';
    this.visible = o.visible ?? true; this.locked = o.locked ?? false; this.alphaLock = o.alphaLock ?? false; this.clip = o.clip ?? false;
    this.z = o.z ?? 0; /** @type {Map<number, Tile>} */ this.tiles = o.tiles ?? new Map(); this.id = o.id ?? shortId();
  }

  /** @param {Partial<Layer>} change */
  with(change) { return new Layer({ ...this, ...change, lid: this.lid, id: undefined }); }

  /** A new layer with the same pixels and settings (a duplicate is a layer of its own). @param {string} name @param {number} z */
  copy(name, z) { return new Layer({ ...this, name, z, locked: false, lid: undefined, id: undefined }); }

  /** @param {number} x @param {number} y */
  pixel(x, y) {
    if (x < 0 || y < 0) return 0;
    const t = this.tiles.get(tileKey(x >> 8, y >> 8));
    return t ? t.px[(y & 255) * TILE + (x & 255)] : 0;
  }
}

/** A layer being painted on: tiles are copied when first written, the rest shared. */
export class Surface {
  /** @param {number} w @param {number} h @param {Map<number, Tile>} base */
  constructor(w, h, base) { this.w = w; this.h = h; this.tiles = base; /** @type {Map<number, Uint32Array>} */ this.own = new Map(); /** @type {Set<number>} */ this.dirty = new Set(); }

  /** Pixels of a tile for reading; null where the layer is empty. @param {number} key */
  read(key) { return this.own.get(key) ?? this.tiles.get(key)?.px ?? null; }

  /** A tile's pixels, to change in place (made if it was empty). @param {number} key */
  write(key) {
    this.dirty.add(key);
    let t = this.own.get(key);
    if (!t) { const b = this.tiles.get(key); t = b ? b.px.slice() : new Uint32Array(TILE_PX); this.own.set(key, t); }
    return t;
  }

  /** @param {number} x @param {number} y */
  get(x, y) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
    const t = this.read(tileKey(x >> 8, y >> 8));
    return t ? t[(y & 255) * TILE + (x & 255)] : 0;
  }

  /** @param {number} x @param {number} y @param {number} c */
  set(x, y, c) { if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.write(tileKey(x >> 8, y >> 8))[(y & 255) * TILE + (x & 255)] = c; }

  get changed() { return this.own.size > 0; }
  touched() { return new Set(this.own.keys()); }
  takeDirty() { const d = this.dirty; this.dirty = new Set(); return d; }

  /** Put the tiles back as they were in `base` (a stroke undone while being drawn). @param {Map<number, Tile>} base */
  reset(base) { for (const k of this.own.keys()) this.dirty.add(k); this.own.clear(); this.tiles = base; }

  /** The tiles as they are now: those written become new tiles; empty ones are left out. */
  commit() {
    const out = new Map(this.tiles);
    for (const [k, px] of this.own) { if (px.every(c => c === 0)) out.delete(k); else out.set(k, new Tile(px)); }
    return out;
  }
}

// -- compositing ----------------------------------------------------------------------------------

/** The paper under every layer, premultiplied; 0 for a transparent canvas. @param {number[]} bg @param {boolean} transparent */
export function paperColor(bg, transparent) {
  if (transparent) return 0;
  const c = (/** @type {number} */ v) => Math.floor(Math.min(1, Math.max(0, v)) * 255 + 0.5);
  return (0xff000000 | c(bg[0]) << 16 | c(bg[1]) << 8 | c(bg[2])) >>> 0;
}

/** A premultiplied pixel scaled by k/256. @param {number} c @param {number} k */
export function scale(c, k) {
  if (k >= 256) return c;
  if (k <= 0) return 0;
  return ((((c >>> 24) * k) >> 8) << 24 | ((((c >>> 16) & 255) * k) >> 8) << 16 | ((((c >>> 8) & 255) * k) >> 8) << 8 | (((c & 255) * k) >> 8)) >>> 0;
}

/** A pixel scaled by m/255. @param {number} c @param {number} m */
export function withAlpha(c, m) { return m >= 255 ? c : m <= 0 ? 0 : scale(c, m + (m >> 7)); }

/** `src` (its opacity `op` in 0..256 still to be applied) over `dst`. @param {number} dst @param {number} src @param {number} op @param {string} mode */
export function blendPixel(dst, src, op = 256, mode = 'normal') {
  if (op < 256) src = scale(src, op);
  const sa = src >>> 24;
  if (sa === 0) return dst;
  const da = dst >>> 24;
  if (mode === 'normal' || da === 0) {
    if (sa === 255) return src;
    const k = 255 - sa;
    return ((sa + mul(da, k)) << 24 | (((src >>> 16) & 255) + mul((dst >>> 16) & 255, k)) << 16 |
      (((src >>> 8) & 255) + mul((dst >>> 8) & 255, k)) << 8 | ((src & 255) + mul(dst & 255, k))) >>> 0;
  }
  // The W3C formula: Cs(1 - ab) + Cb(1 - as) + as·ab·B(Cb/ab, Cs/as), all premultiplied.
  let out = (sa + da - mul(sa, da)) << 24;
  const both = mul(sa, da);
  for (let s = 16; s >= 0; s -= 8) {
    const cs = (src >>> s) & 255, cb = (dst >>> s) & 255;
    const v = mul(cs, 255 - da) + mul(cb, 255 - sa) + mul(both, mix(mode, unpremul(cb, da), unpremul(cs, sa)));
    out |= (v > 255 ? 255 : v < 0 ? 0 : v) << s;
  }
  return out >>> 0;
}

/** The blend function on straight channels 0..255. @param {string} mode @param {number} b @param {number} s */
function mix(mode, b, s) {
  switch (mode) {
    case 'multiply': return mul(b, s);
    case 'screen': return b + s - mul(b, s);
    case 'overlay': return b < 128 ? mul(2 * b, s) : 255 - mul(2 * (255 - b), 255 - s);
    case 'darken': return b < s ? b : s;
    case 'lighten': return b > s ? b : s;
    case 'dodge': return b === 0 ? 0 : s >= 255 ? 255 : Math.min(255, (b * 255 / (255 - s)) | 0);
    case 'burn': return b >= 255 ? 255 : s <= 0 ? 0 : 255 - Math.min(255, ((255 - b) * 255 / s) | 0);
    case 'add': return Math.min(255, b + s);
    case 'hard': return s < 128 ? mul(2 * s, b) : 255 - mul(2 * (255 - s), 255 - b);
    case 'soft': {
      const cb = b / 255, cs = s / 255;
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return Math.floor((cs <= 0.5 ? cb - (1 - 2 * cs) * cb * (1 - cb) : cb + (2 * cs - 1) * (d - cb)) * 255 + 0.5);
    }
    case 'difference': return Math.abs(b - s);
    default: return s;
  }
}

/**
 * Composite one tile of the layers (bottom first) onto `out`, which holds what is under them. `live`
 * gives the pixels of a layer being painted on in place of its own (by index; null: empty). A
 * clipping layer shows only where the layer it clips to (the nearest under it that does not) has paint.
 * @param {Layer[]} layers @param {number} key @param {Uint32Array} out
 * @param {{from?: number, to?: number, live?: Map<number, Uint32Array|null>|null}} [o]
 */
export function compositeTile(layers, key, out, { from = 0, to = layers.length, live = null } = {}) {
  const at = (/** @type {number} */ i) => (live?.has(i) ? live.get(i) : layers[i].tiles.get(key)?.px) ?? null;
  /** @type {Uint32Array|null} */ let base = null;
  let baseShown = true;
  if (from > 0 && from < layers.length && layers[from].clip) {
    let b = from - 1;
    while (b > 0 && layers[b].clip) b--;
    base = at(b); baseShown = layers[b].visible;
  }
  for (let i = from; i < to; i++) {
    const layer = layers[i], src = at(i);
    if (!layer.clip) { base = src; baseShown = layer.visible; }
    if (!layer.visible || !src || (layer.clip && (!baseShown || !base))) continue;
    const op = Math.floor(Math.min(1, Math.max(0, layer.opacity)) * 256 + 0.5);
    if (op <= 0) continue;
    const mask = layer.clip ? base : null, mode = layer.blend;
    if (!mask && mode === 'normal' && op >= 256) {
      for (let p = 0; p < TILE_PX; p++) {
        const c = src[p];
        if (c === 0) continue;
        out[p] = c >= 0xff000000 ? c : blendPixel(out[p], c);
      }
      continue;
    }
    for (let p = 0; p < TILE_PX; p++) {
      let c = src[p];
      if (c === 0) continue;
      if (mask) { c = withAlpha(c, mask[p] >>> 24); if (c === 0) continue; }
      out[p] = blendPixel(out[p], c, op, mode);
    }
  }
}

/** The whole picture as premultiplied ARGB, with its paper. @param {Layer[]} layers @param {number} w @param {number} h @param {number} paper @param {PaperTexture|null} [texture] */
export function flatten(layers, w, h, paper, texture = null) {
  const out = new Uint32Array(w * h), tile = new Uint32Array(TILE_PX);
  for (let by = 0; by < h; by += TILE) for (let bx = 0; bx < w; bx += TILE) {
    fillPaper(tile, bx / TILE, by / TILE, paper, texture);
    compositeTile(layers, tileKey(bx / TILE, by / TILE), tile);
    const n = Math.min(TILE, w - bx);
    for (let y = 0; y < TILE && by + y < h; y++) out.set(tile.subarray(y * TILE, y * TILE + n), (by + y) * w + bx);
  }
  return out;
}

/** A tile of plain paper, with its texture. @param {Uint32Array} tile @param {number} tx @param {number} ty @param {number} paper @param {PaperTexture|null} texture */
export function fillPaper(tile, tx, ty, paper, texture) {
  if (!texture || paper === 0) { tile.fill(paper); return; }
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) tile[y * TILE + x] = texture.apply(paper, tx * TILE + x, ty * TILE + y);
}

/** A scaled-down copy, at most `side` pixels on its longer side (box filtered). @param {Uint32Array} full @param {number} w @param {number} h @param {number} side */
export function shrink(full, w, h, side) {
  const s = Math.max(1, Math.max(w, h) / side);
  const ow = Math.max(1, Math.floor(w / s)), oh = Math.max(1, Math.floor(h / s));
  const px = new Uint32Array(ow * oh);
  for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
    const x0 = Math.floor(ox * s), x1 = Math.max(x0 + 1, Math.min(w, Math.floor((ox + 1) * s)));
    const y0 = Math.floor(oy * s), y1 = Math.max(y0 + 1, Math.min(h, Math.floor((oy + 1) * s)));
    let a = 0, r = 0, g = 0, b = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const c = full[y * w + x]; a += c >>> 24; r += (c >>> 16) & 255; g += (c >>> 8) & 255; b += c & 255; }
    const n = (x1 - x0) * (y1 - y0);
    px[oy * ow + ox] = (Math.floor(a / n) << 24 | Math.floor(r / n) << 16 | Math.floor(g / n) << 8 | Math.floor(b / n)) >>> 0;
  }
  return { px, w: ow, h: oh };
}

/** @param {Layer[]} layers @param {number} w @param {number} h @param {number} paper @param {number} side @param {PaperTexture|null} [texture] */
export function thumbnail(layers, w, h, paper, side, texture = null) { return shrink(flatten(layers, w, h, paper, texture), w, h, side); }

/** Paper with a grain: the paper's colour darkened a little by a fixed noise. */
export class PaperTexture {
  /** @param {string} kind */
  constructor(kind) { this.kind = kind; this.strength = kind === 'sketch' ? 0.10 : kind === 'watercolor' ? 0.16 : 0.14; }

  /** @param {number} paper @param {number} x @param {number} y */
  apply(paper, x, y) {
    const k = Math.min(255, Math.max(0, 255 - Math.floor(this.value(x, y) * this.strength * 255)));
    return ((paper >>> 24) << 24 | mul((paper >>> 16) & 255, k) << 16 | mul((paper >>> 8) & 255, k) << 8 | mul(paper & 255, k)) >>> 0;
  }

  /** 0..1: how much darker the paper is at (x, y). @param {number} x @param {number} y */
  value(x, y) {
    if (this.kind === 'canvas') {   // a weave: threads across and down
      const a = (Math.sin(x * 0.9) * 0.5 + 0.5) * (Math.sin(y * 0.9 + Math.sin(x * 0.11)) * 0.5 + 0.5);
      return 0.6 * a + 0.4 * noise(x / 3, y / 3);
    }
    if (this.kind === 'watercolor') return 0.55 * fbm(x / 22, y / 22) + 0.45 * noise(x / 2, y / 2);
    return noise(x / 1.6, y / 1.6);
  }

  /** @param {string} paper */
  static of(paper) { return ['sketch', 'watercolor', 'canvas'].includes(paper) ? new PaperTexture(paper) : null; }
}

/** @type {[string, string][]} */
export const TEXTURES = [['blank', '无纹理'], ['sketch', '素描纸'], ['watercolor', '水彩纸'], ['canvas', '画布']];

/** @param {number} x @param {number} y */
function hash(x, y) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h & 0xffff) / 65535;
}

/** Value noise: the same everywhere (and on every device), for paper grain and brush texture. @param {number} x @param {number} y */
export function noise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  const top = a + (b - a) * sx;
  return top + ((c + (d - c) * sx) - top) * sy;
}

/** @param {number} x @param {number} y */
const fbm = (x, y) => 0.5 * noise(x, y) + 0.3 * noise(x * 2.1, y * 2.1) + 0.2 * noise(x * 4.3, y * 4.3);

/** A straight-alpha colour as premultiplied ARGB. @param {number} r @param {number} g @param {number} b */
export function argb(r, g, b, a = 255) { return (a << 24 | mul(r, a) << 16 | mul(g, a) << 8 | mul(b, a)) >>> 0; }

/** A premultiplied pixel as straight 0..1 r, g, b. @param {number} c @returns {number[]} */
export function straight(c) {
  const a = c >>> 24;
  return a === 0 ? [0, 0, 0] : [unpremul((c >>> 16) & 255, a) / 255, unpremul((c >>> 8) & 255, a) / 255, unpremul(c & 255, a) / 255];
}

/** Premultiplied ARGB as a picture's bytes (straight RGBA). @param {Uint32Array} px @returns {Uint8ClampedArray<ArrayBuffer>} */
export function rgba(px) {
  const out = new Uint8ClampedArray(px.length * 4), o32 = new Uint32Array(out.buffer);
  for (let i = 0; i < px.length; i++) {
    const c = px[i], a = c >>> 24;
    if (a === 255) o32[i] = (c & 0xff00ff00) | (c >>> 16 & 255) | (c & 255) << 16;
    else if (a) o32[i] = a << 24 | unpremul(c & 255, a) << 16 | unpremul((c >>> 8) & 255, a) << 8 | unpremul((c >>> 16) & 255, a);
  }
  return out;
}

/** A picture's bytes (straight RGBA) as premultiplied ARGB. @param {Uint8ClampedArray} data */
export function fromRgba(data) {
  const out = new Uint32Array(data.length / 4);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) { const a = data[j + 3]; if (a) out[i] = argb(data[j], data[j + 1], data[j + 2], a); }
  return out;
}

/** A layer's pixels as one array, w × h. @param {Map<number, Tile>} tiles @param {number} w @param {number} h */
export function layerPixels(tiles, w, h) {
  const out = new Uint32Array(w * h);
  for (const [k, t] of tiles) {
    const bx = tileX(k) * TILE, by = tileY(k) * TILE;
    if (bx >= w || by >= h) continue;
    const px = t.px, n = Math.min(TILE, w - bx);
    for (let y = 0; y < TILE && by + y < h; y++) out.set(px.subarray(y * TILE, y * TILE + n), (by + y) * w + bx);
  }
  return out;
}

/** Tiles from a whole-canvas array (empty ones left out); those equal to `old`'s are shared.
 * @param {Uint32Array} px @param {number} w @param {number} h @param {Map<number, Tile>} [old] @returns {Map<number, Tile>} */
export function tilesOf(px, w, h, old = new Map()) {
  const out = new Map();
  for (let by = 0; by < h; by += TILE) for (let bx = 0; bx < w; bx += TILE) {
    const t = new Uint32Array(TILE_PX), n = Math.min(TILE, w - bx);
    for (let y = 0; y < TILE && by + y < h; y++) t.set(px.subarray((by + y) * w + bx, (by + y) * w + bx + n), y * TILE);
    if (t.every(c => c === 0)) continue;
    const key = tileKey(bx / TILE, by / TILE), was = old.get(key);
    if (was) { const p = was.px; if (t.every((c, i) => c === p[i])) { out.set(key, was); continue; } }
    out.set(key, new Tile(t));
  }
  return out;
}
