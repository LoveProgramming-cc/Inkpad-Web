// @ts-check
// A painting written out as a picture, a layered PSD, or its recording as a video (K:paint/PaintExport.kt).
import { flatten, paperColor, rgba } from './raster.js';
import { encodePng } from './png.js';
import { encodePsd } from './psd.js';
import { mp4 } from './mp4.js';
import { decode } from '../platform/image.js';
import { tr } from '../core/i18n.js';

/** @param {'png'|'jpg'|'psd'|'mp4'} kind @param {import('./document.js').PaintDocument} doc @returns {Promise<Blob>} */
export async function exportPainting(kind, doc) {
  const { layers, w, h, texture } = doc;
  if (kind === 'png') return new Blob([await encodePng(flatten(layers, w, h, doc.paperPixel, texture), w, h)], { type: 'image/png' });
  if (kind === 'jpg') {
    // A JPEG has no transparency: a transparent painting goes on its paper colour.
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).putImageData(new ImageData(rgba(flatten(layers, w, h, paperColor(doc.bg, false), texture)), w, h), 0, 0);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    if (!b) throw new Error('JPEG');
    return /** @type {Blob} */ (b);
  }
  if (kind === 'psd') return new Blob([/** @type {any} */ (encodePsd(layers, w, h, doc.transparent ? 0 : doc.paperPixel, texture))], { type: 'image/vnd.adobe.photoshop' });
  return video([...doc.frames]);
}

/** The recording as an H.264 video, 30 frames a second, at most 30 seconds long. @param {Blob[]} frames */
async function video(frames) {
  const VE = /** @type {any} */ (globalThis).VideoEncoder, VF = /** @type {any} */ (globalThis).VideoFrame;
  const none = () => new Error(tr('这个浏览器不支持导出视频，请换用新版的 Chrome、Edge 或 Safari'));
  if (!VE || !VF) throw none();
  if (frames.length < 2) throw new Error(tr('还没有录像'));
  // Every frame is drawn at the size of the last (the canvas may have changed size since the first).
  const last = await decode(frames[frames.length - 1]), w = Math.max(2, last.width & ~1), h = Math.max(2, last.height & ~1), fps = 30;
  last.close();
  let config = null;
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
    const c = { codec, width: w, height: h, bitrate: w * h * 4, framerate: fps, avc: { format: 'avc' } };
    if ((await VE.isConfigSupported(c).catch(() => null))?.supported) { config = c; break; }
  }
  if (!config) throw none();
  const step = Math.max(1, frames.length / (fps * 30)), picks = [];
  for (let i = 0; i < frames.length; i += step) picks.push(Math.floor(i));
  if (picks[picks.length - 1] !== frames.length - 1) picks.push(frames.length - 1);
  for (let i = 0; i < fps * 1.5; i++) picks.push(frames.length - 1);   // the last picture held for a second and a half
  /** @type {{data: Uint8Array, key: boolean}[]} */ const out = [];
  /** @type {Uint8Array|null} */ let avcC = null;
  /** @type {any} */ let failed = null;
  const enc = new VE({ error: (/** @type {any} */ e) => { failed = e; }, output: (/** @type {any} */ chunk, /** @type {any} */ meta) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    out.push({ data, key: chunk.type === 'key' });
    const d = meta?.decoderConfig?.description;
    if (d && !avcC) avcC = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d).slice();
  } });
  enc.configure(config);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  let shown = -1;
  for (let n = 0; n < picks.length && !failed; n++) {
    if (picks[n] !== shown) { shown = picks[n]; const b = await decode(frames[shown]); g.drawImage(b, 0, 0, w, h); b.close(); }
    const f = new VF(c, { timestamp: Math.round(n * 1e6 / fps), duration: Math.round(1e6 / fps) });
    enc.encode(f, { keyFrame: n % 60 === 0 });
    f.close();
    while (enc.encodeQueueSize > 8 && !failed) await new Promise(r => setTimeout(r, 4));
  }
  if (!failed) await enc.flush();
  if (failed || !avcC) throw failed ?? none();
  enc.close();
  return new Blob([mp4(out, avcC, w, h, fps)], { type: 'video/mp4' });
}
