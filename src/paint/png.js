// @ts-check
// PNG written and read by the app itself, as the other editions do (K:core/paint/Png.kt), so that a
// painting's tiles are the same kind of file everywhere: the browser's own would go through a canvas
// and lose colour in what is nearly transparent. Pixels in memory are premultiplied ARGB in a
// Uint32Array; a PNG holds straight RGBA, 8 bits a channel.

/** v × a / 255, rounded. @param {number} v @param {number} a */
export function mul(v, a) { const t = v * a + 128; return (t + (t >> 8)) >> 8; }

/** The straight value of a premultiplied channel at alpha `a` (a > 0). @param {number} v @param {number} a */
export function unpremul(v, a) { const r = ((v * 255 + (a >> 1)) / a) | 0; return r > 255 ? 255 : r; }

const CRC = new Int32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; }
/** @param {Uint8Array} b @param {number} from @param {number} to */
function crc32(b, from, to) {
  let c = -1;
  for (let i = from; i < to; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** @param {Uint8Array<ArrayBuffer>} raw @returns {Promise<Uint8Array>} */
async function deflate(raw) {
  const s = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** `w` × `h` premultiplied ARGB pixels as an RGBA PNG. @param {Uint32Array} px @param {number} w @param {number} h @returns {Promise<Uint8Array<ArrayBuffer>>} */
export async function encodePng(px, w, h) {
  const stride = w * 4;
  const raw = new Uint8Array((stride + 1) * h);
  let prev = new Uint8Array(stride), row = new Uint8Array(stride);
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0, i = 0; x < w; x++, i += 4) {
      const c = px[y * w + x], a = c >>> 24;
      if (a === 0) row[i] = row[i + 1] = row[i + 2] = row[i + 3] = 0;
      else { row[i] = unpremul((c >>> 16) & 255, a); row[i + 1] = unpremul((c >>> 8) & 255, a); row[i + 2] = unpremul(c & 255, a); row[i + 3] = a; }
    }
    raw[o++] = 2;   // filter "up": painted tiles are smooth from row to row
    for (let i = 0; i < stride; i++) raw[o++] = row[i] - prev[i];
    [prev, row] = [row, prev];
  }
  const z = await deflate(raw);
  const out = new Uint8Array(8 + 25 + 12 + z.length + 12);
  const v = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let at = 8;
  /** @param {string} name @param {number} len @param {() => void} body */
  const chunk = (name, len, body) => {
    v.setUint32(at, len);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = name.charCodeAt(i);
    body();
    v.setUint32(at + 8 + len, crc32(out, at + 4, at + 8 + len));
    at += 12 + len;
  };
  chunk('IHDR', 13, () => { v.setUint32(at + 8, w); v.setUint32(at + 12, h); out[at + 16] = 8; out[at + 17] = 6; });
  chunk('IDAT', z.length, () => out.set(z, at + 8));
  chunk('IEND', 0, () => {});
  return out;
}

/** Any 8-bit, non-interlaced PNG as premultiplied ARGB. @param {Uint8Array} b @returns {{w: number, h: number, px: Uint32Array}} */
export function decodePng(b) {
  if (b[0] !== 137 || b[1] !== 80 || b[2] !== 78 || b[3] !== 71) throw new Error('not a PNG');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  /** @type {Uint8Array[]} */ const idat = [];
  /** @type {Uint8Array|null} */ let palette = null;
  /** @type {Uint8Array|null} */ let trns = null;
  while (at + 8 <= b.length) {
    const len = v.getUint32(at), name = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]), d = at + 8;
    if (d + len > b.length) break;
    if (name === 'IHDR') { w = v.getUint32(d); h = v.getUint32(d + 4); depth = b[d + 8]; type = b[d + 9]; interlace = b[d + 12]; }
    else if (name === 'PLTE') palette = b.subarray(d, d + len);
    else if (name === 'tRNS') trns = b.subarray(d, d + len);
    else if (name === 'IDAT') idat.push(b.subarray(d, d + len));
    else if (name === 'IEND') break;
    at = d + len + 4;
  }
  const channels = /** @type {Record<number, number>} */ ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })[type];
  if (depth !== 8 || interlace || !channels) throw new Error('unsupported PNG');
  let z = idat[0] ?? new Uint8Array();
  if (idat.length > 1) {
    z = new Uint8Array(idat.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of idat) { z.set(p, o); o += p.length; }
  }
  const stride = w * channels;
  const raw = inflate(z.subarray(2), (stride + 1) * h);
  const px = new Uint32Array(w * h);
  let cur = new Uint8Array(stride), prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const base = y * (stride + 1), filter = raw[base];
    for (let i = 0; i < stride; i++) {
      const x = raw[base + 1 + i], a = i >= channels ? cur[i - channels] : 0, up = prev[i];
      if (filter === 0) cur[i] = x;
      else if (filter === 1) cur[i] = x + a;
      else if (filter === 2) cur[i] = x + up;
      else if (filter === 3) cur[i] = x + ((a + up) >> 1);
      else {
        const c = i >= channels ? prev[i - channels] : 0, p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        cur[i] = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c);
      }
    }
    for (let x = 0, i = 0; x < w; x++, i += channels) {
      let r = cur[i], g = r, bl = r, al = 255;
      if (type === 0) { if (trns && trns[1] === r) al = 0; }
      else if (type === 2) { g = cur[i + 1]; bl = cur[i + 2]; }
      else if (type === 3) { const k = r; r = palette?.[k * 3] ?? 0; g = palette?.[k * 3 + 1] ?? 0; bl = palette?.[k * 3 + 2] ?? 0; if (trns && k < trns.length) al = trns[k]; }
      else if (type === 4) al = cur[i + 1];
      else { g = cur[i + 1]; bl = cur[i + 2]; al = cur[i + 3]; }
      if (al === 255) px[y * w + x] = (0xff000000 | r << 16 | g << 8 | bl) >>> 0;
      else if (al) px[y * w + x] = (al << 24 | mul(r, al) << 16 | mul(g, al) << 8 | mul(bl, al)) >>> 0;
    }
    [prev, cur] = [cur, prev];
  }
  return { w, h, px };
}

// -- inflate, at once ------------------------------------------------------------------------------
// The browser's DecompressionStream only answers later; a tile is wanted the moment it is drawn.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A Huffman table indexed by the next 15 bits: symbol << 4 | length. @param {Uint8Array} lens */
function table(lens) {
  const max = Math.max(1, lens.reduce((a, b) => (b > a ? b : a), 0));
  const t = new Uint16Array(1 << max);
  let code = 0;
  for (let l = 1; l <= max; l++, code <<= 1) {
    for (let s = 0; s < lens.length; s++) {
      if (lens[s] !== l) continue;
      let r = 0;
      for (let i = 0, c = code; i < l; i++, c >>= 1) r = r << 1 | (c & 1);
      for (let k = r; k < t.length; k += 1 << l) t[k] = s << 4 | l;
      code++;
    }
  }
  return { t, mask: (1 << max) - 1 };
}

const FIXED = (() => {
  const l = new Uint8Array(288);
  l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
  return [table(l), table(new Uint8Array(30).fill(5))];
})();

/** Raw deflate data unpacked to `size` bytes. @param {Uint8Array} src @param {number} size */
export function inflate(src, size) {
  const out = new Uint8Array(size);
  let ip = 0, op = 0, hold = 0, have = 0;
  /** @param {number} n */
  const bits = n => {
    while (have < n) { hold |= (src[ip++] | 0) << have; have += 8; }
    const r = hold & ((1 << n) - 1);
    hold >>>= n; have -= n;
    return r;
  };
  /** @param {{t: Uint16Array, mask: number}} h */
  const sym = h => {
    while (have < 15 && ip < src.length) { hold |= src[ip++] << have; have += 8; }
    const e = h.t[hold & h.mask], l = e & 15;
    if (!l) throw new Error('damaged PNG');
    hold >>>= l; have -= l;
    return e >> 4;
  };
  for (;;) {
    const last = bits(1), kind = bits(2);
    if (kind === 0) {
      ip -= have >> 3; hold = have = 0;
      const n = src[ip] | src[ip + 1] << 8;
      ip += 4;
      out.set(src.subarray(ip, ip + Math.min(n, size - op)), op);
      ip += n; op += n;
    } else if (kind === 3) throw new Error('damaged PNG');
    else {
      let [lit, dist] = FIXED;
      if (kind === 2) {
        const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < nc; i++) cl[ORDER[i]] = bits(3);
        const ct = table(cl), lens = new Uint8Array(nl + nd);
        for (let i = 0; i < nl + nd;) {
          const s = sym(ct);
          if (s < 16) { lens[i++] = s; continue; }
          const v = s === 16 ? lens[i - 1] : 0;
          let n = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
          while (n-- && i < nl + nd) lens[i++] = v;
        }
        lit = table(lens.subarray(0, nl)); dist = table(lens.subarray(nl));
      }
      for (;;) {
        const s = sym(lit);
        if (s === 256) break;
        if (s < 256) { out[op++] = s; continue; }
        const len = LEN_BASE[s - 257] + bits(LEN_EXTRA[s - 257]);
        const ds = sym(dist), back = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
        for (let i = 0; i < len; i++, op++) out[op] = out[op - back];
        if (op > size + 258) throw new Error('damaged PNG');
      }
    }
    if (last || op >= size) return out;
  }
}
