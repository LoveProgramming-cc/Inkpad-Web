// @ts-check
// The smallest MP4 there can be: one H.264 track, as WebCodecs encodes it.

/** @param {...(number[]|Uint8Array)} parts */
function cat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
const u16 = (/** @type {number} */ v) => [(v >> 8) & 255, v & 255];
const u32 = (/** @type {number} */ v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const str = (/** @type {string} */ s) => [...s].map(c => c.charCodeAt(0));
/** @param {string} type @param {...(number[]|Uint8Array)} parts */
const box = (type, ...parts) => { const body = cat(...parts); return cat(u32(body.length + 8), str(type), body); };
const MATRIX = [1, 0, 0, 0, 1, 0, 0, 0, 0x4000].flatMap((v, i) => u32(i === 8 ? 0x40000000 : v * 0x10000));

/** @param {{data: Uint8Array, key: boolean}[]} samples @param {Uint8Array} avcC @param {number} w @param {number} h @param {number} fps */
export function mp4(samples, avcC, w, h, fps) {
  const n = samples.length;
  const stsd = box('stsd', u32(0), u32(1), box('avc1', [0, 0, 0, 0, 0, 0], u16(1), new Uint8Array(16), u16(w), u16(h), u32(0x480000), u32(0x480000), u32(0), u16(1), new Uint8Array(32), u16(24), [255, 255], box('avcC', avcC)));
  const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const moov = (/** @type {number} */ at) => box('moov',
    box('mvhd', u32(0), u32(0), u32(0), u32(fps), u32(n), u32(0x10000), u16(0x100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(2)),
    box('trak', box('tkhd', u32(3), u32(0), u32(0), u32(1), u32(0), u32(n), new Uint8Array(16), MATRIX, u32(w << 16), u32(h << 16)),
      box('mdia', box('mdhd', u32(0), u32(0), u32(0), u32(fps), u32(n), u16(0x55c4), u16(0)), box('hdlr', u32(0), u32(0), str('vide'), new Uint8Array(12), str('Video'), [0]),
        box('minf', box('vmhd', u32(1), new Uint8Array(8)), box('dinf', box('dref', u32(0), u32(1), box('url ', u32(1)))),
          box('stbl', stsd, box('stts', u32(0), u32(1), u32(n), u32(1)), box('stss', u32(0), u32(keys.length), keys.flatMap(u32)), box('stsc', u32(0), u32(1), u32(1), u32(n), u32(1)),
            box('stsz', u32(0), u32(0), u32(n), samples.flatMap(s => u32(s.data.length))), box('stco', u32(0), u32(1), u32(at)))))));
  const ftyp = box('ftyp', str('isom'), u32(512), str('isomiso2avc1mp41'));
  const head = ftyp.length + moov(0).length + 8, data = cat(...samples.map(s => s.data));
  return cat(ftyp, moov(head), u32(data.length + 8), str('mdat'), data);
}
