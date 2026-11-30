// @ts-check
// A painting as a Photoshop file, layers and all (K:core/paint/Psd.kt): names, opacity, blend modes,
// clipping and hidden layers come across; the paper (unless the canvas is transparent) becomes a layer
// at the bottom. Channels are packed with PackBits, as Photoshop writes them.
import { BLENDS, TILE, argb, flatten, layerPixels, tileX, tileY, unpremul } from './raster.js';
import { tr } from '../core/i18n.js';

class Out {
  constructor() { /** @type {Uint8Array<ArrayBuffer>[]} */ this.parts = []; this.size = 0; }
  /** @param {Uint8Array<ArrayBuffer>|number[]} b */
  put(b) { const a = b instanceof Uint8Array ? b : Uint8Array.from(b); this.parts.push(a); this.size += a.length; }
  /** @param {number} v */ u16(v) { this.put([(v >> 8) & 255, v & 255]); }
  /** @param {number} v */ u32(v) { this.put([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]); }
  /** @param {string} s */ text(s) { this.put([...s].map(c => c.charCodeAt(0))); }
  /** @param {Out} o */ add(o) { this.parts.push(...o.parts); this.size += o.size; }
}

/** @param {import('./raster.js').Layer[]} layers @param {number} w @param {number} h @param {number} paper @param {import('./raster.js').PaperTexture|null} texture @returns {Blob} */
export function encodePsd(layers, w, h, paper, texture) {
  const o = new Out();
  o.text('8BPS'); o.u16(1); o.put(new Uint8Array(6)); o.u16(3); o.u32(h); o.u32(w); o.u16(8); o.u16(3);
  o.u32(0);   // colour mode data
  o.u32(0);   // image resources
  /** @type {{name: string, opacity: number, blend: string, clip: boolean, visible: boolean, box: number[], px: Uint32Array|null}[]} */ const recs = [];
  if (paper) {
    const px = new Uint32Array(w * h).fill(paper);
    if (texture) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = texture.apply(paper, x, y);
    recs.push({ name: tr('背景'), opacity: 1, blend: 'norm', clip: false, visible: true, box: [0, 0, w, h], px });
  }
  for (const l of layers) {
    const box = contentBox(l, w, h);
    recs.push({ name: l.name, opacity: l.opacity, blend: BLENDS.find(b => b[0] === l.blend)?.[2] ?? 'norm', clip: l.clip, visible: l.visible, box: box ?? [0, 0, 0, 0], px: box ? layerPixels(l.tiles, w, h) : null });
  }
  const d = new Out();
  d.u16(recs.length);
  const data = new Out();
  for (const r of recs) {
    d.u32(r.box[1]); d.u32(r.box[0]); d.u32(r.box[3]); d.u32(r.box[2]); d.u16(4);
    [-1, 0, 1, 2].forEach((id, c) => {   // alpha, then red, green, blue
      const ch = new Out();
      if (r.px) channel(ch, r.px, w, r.box, c); else ch.u16(0);
      d.u16(id & 0xffff); d.u32(ch.size);
      data.add(ch);
    });
    r.px = null;
    d.text('8BIM'); d.text(r.blend);
    d.put([Math.floor(Math.min(1, Math.max(0, r.opacity)) * 255 + 0.5), r.clip ? 1 : 0, r.visible ? 0 : 2, 0]);
    const e = new Out();
    e.u32(0); e.u32(0);   // no layer mask, no blending ranges
    // The name: a Pascal string padded to 4, then the same in Unicode ('luni').
    const ascii = [...r.name].map(c => { const n = c.codePointAt(0) ?? 0; return n >= 32 && n <= 126 ? n : 95; }).slice(0, 255);
    e.put([ascii.length, ...ascii]);
    e.put(new Uint8Array((4 - (1 + ascii.length) % 4) % 4));
    e.text('8BIMluni'); e.u32(4 + r.name.length * 2); e.u32(r.name.length);
    for (let i = 0; i < r.name.length; i++) e.u16(r.name.charCodeAt(i));
    d.u32(e.size); d.add(e);
  }
  d.add(data);
  if (d.size % 2) d.put([0]);
  o.u32(4 + d.size + 4); o.u32(d.size); o.add(d); o.u32(0);   // the layer and mask section; no global layer mask
  // The flattened picture, for readers that do not read layers.
  const flat = flatten(layers, w, h, paper || argb(255, 255, 255), texture), merged = new Out();
  o.u16(1);
  for (let c = 1; c <= 3; c++) channel(merged, flat, w, [0, 0, w, h], c, true);
  const lens = new Uint8Array(3 * h * 2);
  merged.parts.forEach((p, i) => { lens[2 * i] = p.length >> 8; lens[2 * i + 1] = p.length & 255; });
  o.put(lens); o.add(merged);
  return new Blob(o.parts, { type: 'image/vnd.adobe.photoshop' });
}

/** The box of the layer's tiles that hold paint, clipped to the canvas. @param {import('./raster.js').Layer} l @param {number} w @param {number} h */
function contentBox(l, w, h) {
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (const k of l.tiles.keys()) {
    x0 = Math.min(x0, tileX(k) * TILE); y0 = Math.min(y0, tileY(k) * TILE);
    x1 = Math.max(x1, Math.min(w, tileX(k) * TILE + TILE)); y1 = Math.max(y1, Math.min(h, tileY(k) * TILE + TILE));
  }
  return x1 <= x0 || y1 <= y0 ? null : [x0, y0, x1, y1];
}

/** One channel of a box (0 alpha, 1 red, 2 green, 3 blue), packed row by row. @param {Out} out @param {Uint32Array} px @param {number} w @param {number[]} box @param {number} c */
function channel(out, px, w, box, c, bare = false) {
  const row = new Uint8Array(box[2] - box[0]), rows = [], sh = 24 - 8 * c;
  for (let y = box[1]; y < box[3]; y++) {
    for (let x = box[0]; x < box[2]; x++) { const p = px[y * w + x], a = p >>> 24; row[x - box[0]] = c === 0 ? a : a === 0 ? 0 : unpremul((p >>> sh) & 255, a); }
    rows.push(packBits(row));
  }
  if (!bare) { out.u16(1); const lens = new Uint8Array(rows.length * 2); rows.forEach((r, i) => { lens[2 * i] = r.length >> 8; lens[2 * i + 1] = r.length & 255; }); out.put(lens); }
  for (const r of rows) out.put(r);
}

/** PackBits: runs of a byte, and stretches of others, at most 128 at a time. @param {Uint8Array} src @returns {Uint8Array<ArrayBuffer>} */
export function packBits(src) {
  const n = src.length, out = new Uint8Array(2 * n + 2);   // at the very worst (a run of two, one by itself, and so on)
  let i = 0, o = 0;
  while (i < n) {
    let run = 1;
    while (i + run < n && run < 128 && src[i + run] === src[i]) run++;
    if (run >= 2) { out[o++] = 257 - run; out[o++] = src[i]; i += run; continue; }
    let lit = 1;
    while (i + lit < n && lit < 128 && !(i + lit + 1 < n && src[i + lit] === src[i + lit + 1])) lit++;
    out[o++] = lit - 1;
    out.set(src.subarray(i, i + lit), o);
    o += lit; i += lit;
  }
  return out.slice(0, o);
}
