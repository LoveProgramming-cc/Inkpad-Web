// @ts-check
// A painting: one canvas of pixels in layers, apart from the notebooks and whiteboards
// (K:core/paint/PaintDocument.kt). It shares their file container, library and sync, and nothing of
// their model.
//
// The file is a zip, as a notebook is:
//   document.json   {"format": "inkpaint", "version": 1, "id", "w", "h", "bg", "paper",
//                    "transparent", "mt", "layers": [...], "refs": [...], "gone": [...]}
//   img/N.png       the tiles of the layers and the reference pictures
//   timelapse/N.jpg the recording of the painting, one frame a stroke
//   cover.png, id   as in a notebook
// A notebook reader finds no "inkpad" format there and refuses the file.
import { Layer, PaperTexture, Tile, argb, blendOf, paperColor, shortId, thumbnail, tileKey, tileX, tileY } from './raster.js';
import { encodePng } from './png.js';
import { ZipReader, ZipWriter } from '../core/zip.js';
import { Changed } from '../core/errors.js';
import { now } from '../core/clock.js';
import { hexId } from '../core/uuid.js';
import { tr } from '../core/i18n.js';
import { vfs as defaultVfs, withFileLock } from '../core/storage.js';

export const PAINT_FORMAT = 'inkpaint';
export const PAINT_VERSION = 1;
/** Canvases are at most this many pixels on a side. */
export const PAINT_MAX_SIDE = 8192;

/** @typedef {{layers: Layer[], w: number, h: number, bg: number[], paper: string, transparent: boolean}} PaintState what one undo step puts back */
/** @typedef {{id: string, data: Blob}} RefImage a picture kept beside the canvas to paint from */

const firstLayer = () => new Layer({ name: tr('图层') + ' 1', z: 1 });
/** @param {Layer[]} a */
const sorted = a => a.sort((p, q) => (p.z !== q.z ? p.z - q.z : p.lid < q.lid ? -1 : p.lid > q.lid ? 1 : 0));

/** A file's bytes as a Blob that can be written again. @param {number} i */
const frameName = i => `timelapse/${String(i).padStart(5, '0')}.jpg`;

export class PaintDocument {
  constructor(w = 2048, h = 2048) {
    this.id = hexId();
    this.w = w; this.h = h;
    this.bg = [1, 1, 1]; this.paper = 'blank'; this.transparent = false;
    this.layers = [firstLayer()];
    /** @type {RefImage[]} */ this.refs = [];
    /** @type {Set<string>} */ this.gone = new Set();
    /** The recording, one JPEG a stroke. @type {Blob[]} */ this.frames = [];
    this.mt = 0;   // when size, paper or background were last changed
    /** @type {string|null} */ this._settings = null;
    /** @type {string|null} */ this.path = null;
    /** @type {string|null} */ this.sign = null;
    /** @type {any} */ this.store = null;
    this.rev = 0; this.savedRev = 0;
    /** @type {PaintState[]} */ this.undoStack = [];
    /** @type {PaintState[]} */ this.redoStack = [];
    this.undoBudget = 256 * 1024 * 1024; this.undoLimit = 200;
    /** @type {Set<(kind: string, arg?: any) => void>} */ this._listeners = new Set();
  }

  get modified() { return this.rev !== this.savedRev; }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get paperPixel() { return paperColor(this.bg, this.transparent); }
  get texture() { return this.transparent ? null : PaperTexture.of(this.paper); }

  /** Told of: 'tiles' (a set of keys, or null: maybe all), 'layers', 'canvas', 'state', 'refs'. @param {(kind: string, arg?: any) => void} fn */
  listen(fn) { this._listeners.add(fn); return () => { this._listeners.delete(fn); }; }
  /** @param {string} kind @param {any} [arg] */
  emit(kind, arg) { for (const fn of [...this._listeners]) fn(kind, arg); }
  _emitAll() { this.emit('canvas'); this.emit('layers'); this.emit('tiles', null); this.emit('state'); }

  /** @returns {PaintState} */
  state() { return { layers: this.layers, w: this.w, h: this.h, bg: this.bg, paper: this.paper, transparent: this.transparent }; }

  // -- changes ----------------------------------------------------------------------------------

  /** Put new layers in place, as one step of undo. @param {Layer[]} next @param {Set<number>|null} [tiles] which tiles changed, if only some did */
  setLayers(next, tiles = null) {
    const before = this.state();
    this._apply({ ...before, layers: next });
    this._push(before);
    if (!sameSettings(before.layers, next)) this.emit('layers');
    this.emit('tiles', tiles);
    this.emit('state');
  }

  /** Put new layers in place as part of the last step of undo (a slider still moving). @param {Layer[]} next */
  replaceLayers(next) {
    const before = this.layers;
    this._apply({ ...this.state(), layers: next });
    this.rev++;
    if (!sameSettings(before, next)) this.emit('layers');
    this.emit('tiles', null);
    this.emit('state');
  }

  /** Change the canvas itself (size, paper, background), as one step of undo. @param {Partial<PaintState>} change */
  setCanvas(change) {
    const before = this.state();
    this._apply({ ...before, ...change });
    this._push(before);
    this._emitAll();
  }

  /** @param {Blob} data */
  addRef(data) { this.refs = [...this.refs, { id: shortId(), data }]; this.touch(); this.emit('refs'); }
  /** @param {RefImage} r */
  removeRef(r) { this.refs = this.refs.filter(q => q !== r); this.gone.add(r.id); this.touch(); this.emit('refs'); }

  /** @param {Blob} jpeg */
  addFrame(jpeg) {
    this.frames.push(jpeg);
    this.rev++;   // kept with the next save, without a step of undo
    // A long painting keeps every other frame: the recording stays short enough to keep.
    if (this.frames.length > 3000) this.frames = this.frames.filter((_, i) => i % 2 === 0);
  }

  /** A change that is not undone (references, the recording). */
  touch() { this.rev++; this.emit('state'); }

  /** @param {PaintState} s */
  _apply(s) {
    const was = this.layers;
    Object.assign(this, { layers: s.layers, w: s.w, h: s.h, bg: s.bg, paper: s.paper, transparent: s.transparent });
    // Versions of layers that are no longer here leave tombstones, so that a sync can tell.
    const here = new Set(this.layers.map(l => l.id));
    for (const l of was) if (!here.has(l.id)) this.gone.add(l.id);
    for (const id of here) this.gone.delete(id);
  }

  /** @param {PaintState} before */
  _push(before) { this.undoStack.push(before); this.redoStack = []; this._trimUndo(); this.rev++; }

  /** Let go of the oldest steps of undo past the limit, or past the memory they may hold. */
  _trimUndo() {
    if (this.undoStack.length > this.undoLimit) this.undoStack.splice(0, this.undoStack.length - this.undoLimit);
    const counted = new Set();
    for (const l of this.layers) for (const t of l.tiles.values()) counted.add(t);
    let weight = 0, keep = 0;
    for (let i = this.undoStack.length - 1; i >= 0; i--, keep++) {
      for (const l of this.undoStack[i].layers) for (const t of l.tiles.values()) if (!counted.has(t)) { counted.add(t); weight += t.weight; }
      if (weight > this.undoBudget && keep > 0) break;
    }
    if (keep < this.undoStack.length) this.undoStack.splice(0, this.undoStack.length - keep);
  }

  undo() { const s = this.undoStack.pop(); if (s) { this.redoStack.push(this.state()); this._apply(s); this.rev++; this._emitAll(); } }
  redo() { const s = this.redoStack.pop(); if (s) { this.undoStack.push(this.state()); this._apply(s); this.rev++; this._emitAll(); } }
  clearHistory() { this.undoStack = []; this.redoStack = []; }

  /** A z between two layers' (or past the end), for a layer put there. @param {Layer|null|undefined} below @param {Layer|null|undefined} above */
  zBetween(below, above) { return below && above ? (below.z + above.z) / 2 : below ? below.z + 1 : above ? above.z - 1 : 1; }

  // -- file ---------------------------------------------------------------------------------------

  _settingsSign() { return JSON.stringify([this.w, this.h, this.bg, this.paper, this.transparent]); }

  stamp() {
    const s = this._settingsSign();
    if (s !== this._settings) { if (this._settings !== null) this.mt = now(); this._settings = s; }
  }

  async snapshot() {
    this.stamp();
    // All of it is taken before the first wait, so that what is painted meanwhile is not half in it.
    const rev = this.rev, id = this.id, { w, h, layers, paperPixel, texture } = this, frames = [...this.frames];
    /** @type {(Tile|Blob)[]} */ const parts = [];
    const index = new Map();
    const ref = (/** @type {Tile|Blob} */ p) => { let i = index.get(p); if (i === undefined) { i = parts.push(p) - 1; index.set(p, i); } return i; };
    /** @type {any} */
    const meta = { format: PAINT_FORMAT, version: PAINT_VERSION, id, w, h, bg: [...this.bg], paper: this.paper, transparent: this.transparent,
      layers: layers.map(l => ({ id: l.id, lid: l.lid, name: l.name, z: l.z, opacity: l.opacity, blend: l.blend, visible: l.visible, locked: l.locked, alpha_lock: l.alphaLock, clip: l.clip,
        tiles: [...l.tiles].sort((a, b) => a[0] - b[0]).map(([k, t]) => [tileX(k), tileY(k), ref(t)]) })),
      refs: this.refs.map(r => ({ id: r.id, img: ref(r.data) })), gone: [...this.gone].sort().slice(-20000) };
    if (this.mt) meta.mt = this.mt;
    /** @type {Blob[]} */ const images = [];
    for (const p of parts) images.push(p instanceof Tile ? new Blob([await p.png()]) : p);
    const t = thumbnail(layers, w, h, paperPixel || argb(255, 255, 255), 400, texture);
    const cover = new Blob([await encodePng(t.px, t.w, t.h)], { type: 'image/png' });
    return { json: JSON.stringify(meta), images, frames, cover, rev, id };
  }

  _vfs() { return this.store ?? defaultVfs(); }

  /** Whether the file was written by something else (a sync) since this document read it. */
  async stale() {
    if (this.path === null || this.sign === null) return false;
    const st = await this._vfs().stat(this.path);
    return st !== null && st.sign !== this.sign;
  }

  /** Take in what something else wrote to the file, keeping what was done here since. */
  absorb() { return withFileLock(() => this._absorb()); }
  async _absorb() {
    const file = await this._vfs().readFile(/** @type {string} */ (this.path));
    if (!file) return;
    const other = await PaintDocument.load(file.blob, { path: this.path, sign: file.sign, vfs: this.store });
    this.sign = other.sign;
    if (paintMerge(this, other) > 0) { this._emitAll(); this.emit('refs'); }
    this.emit('state');
  }

  /** Write to its file (or to `path`, which then becomes its file), folding in a sync's version first.
   * @param {string|null} [path] @param {{expect?: string|null}} [o] */
  save(path = null, o = {}) { return withFileLock(() => this._save(path, o)); }
  /** @param {string|null} [path] @param {{expect?: string|null}} [o] */
  async _save(path = null, { expect = null } = {}) {
    const target = path || this.path;
    if (!target) throw new Error('no path to save to');
    if (target === this.path && expect === null && await this.stale()) { try { await this._absorb(); } catch { /* unreadable; this is the better of the two */ } }
    const snap = await this.snapshot();
    this.sign = await this._vfs().write(target, await PaintDocument.encode(snap), { expect, cover: snap.cover, id: this.id });
    this.path = target;
    this.savedRev = snap.rev;
    this.emit('state');
  }

  /** The file for a snapshot. @param {Awaited<ReturnType<PaintDocument['snapshot']>>} snap @returns {Promise<Blob>} */
  static async encode(snap) {
    const z = new ZipWriter();
    await z.add('document.json', snap.json);
    await z.add('id', snap.id, { compress: false });
    await z.add('cover.png', snap.cover, { compress: false });
    for (let i = 0; i < snap.images.length; i++) await z.add(`img/${i}.png`, snap.images[i], { compress: false });
    for (let i = 0; i < snap.frames.length; i++) await z.add(frameName(i), snap.frames[i], { compress: false });
    return z.finish();
  }

  /** @param {Blob} blob @param {{path?: string|null, sign?: string|null, vfs?: any}} [o] */
  static async load(blob, { path = null, sign = null, vfs = null } = {}) {
    const z = await ZipReader.open(blob);
    const meta = JSON.parse(await z.text('document.json'));
    if (meta.format !== PAINT_FORMAT) throw new Error(tr('不是 Inkpad 绘画'));
    if ((meta.version ?? 1) > PAINT_VERSION) throw new Error(tr('这幅画是用更新的版本画的，请先更新 Inkpad'));
    /** @type {Blob[]} */ const images = [];
    while (z.has(`img/${images.length}.png`)) images.push(await z.blobOf(`img/${images.length}.png`));
    /** @type {Map<number, Tile>} */ const tiles = new Map();   // one tile used twice is read once
    const doc = new PaintDocument(Math.floor(meta.w ?? 2048), Math.floor(meta.h ?? 2048));
    doc.id = meta.id || doc.id;
    if (Array.isArray(meta.bg) && meta.bg.length >= 3) doc.bg = meta.bg.slice(0, 3);
    doc.paper = meta.paper ?? 'blank'; doc.transparent = !!meta.transparent; doc.mt = meta.mt ?? 0;
    doc.layers = [];
    for (const d of meta.layers ?? []) {
      const map = new Map();
      for (const [x, y, n] of d.tiles ?? []) {
        if (!images[n]) continue;
        if (!tiles.has(n)) tiles.set(n, new Tile(null, new Uint8Array(await images[n].arrayBuffer())));
        map.set(tileKey(x, y), tiles.get(n));
      }
      doc.layers.push(new Layer({ id: d.id, lid: d.lid, name: d.name ?? '', opacity: d.opacity ?? 1, blend: blendOf(d.blend), visible: d.visible ?? true, locked: d.locked ?? false,
        alphaLock: d.alpha_lock ?? false, clip: d.clip ?? false, z: d.z ?? 0, tiles: map }));
    }
    sorted(doc.layers);
    if (!doc.layers.length) doc.layers = [firstLayer()];
    doc.refs = (meta.refs ?? []).filter((/** @type {any} */ d) => images[d.img]).map((/** @type {any} */ d) => ({ id: d.id ?? shortId(), data: images[d.img] }));
    doc.gone = new Set(meta.gone ?? []);
    for (let i = 0; z.has(frameName(i)); i++) doc.frames.push((await z.blobOf(frameName(i))).slice(0, undefined, 'image/jpeg'));
    doc._settings = doc._settingsSign();
    doc.path = path; doc.sign = sign; doc.store = vfs;
    return doc;
  }

  /** A new painting of `w` × `h` pixels. @param {number} w @param {number} h @param {{bg?: number[], paper?: string, transparent?: boolean}} [o] */
  static create(w, h, { bg = [1, 1, 1], paper = 'blank', transparent = false } = {}) {
    const side = (/** @type {number} */ v) => Math.min(PAINT_MAX_SIDE, Math.max(16, Math.floor(v)));
    const d = new PaintDocument(side(w), side(h));
    Object.assign(d, { bg, paper, transparent, rev: 1 });
    d._settings = d._settingsSign();
    return d;
  }
}

/** Whether a file holds a painting. @param {Blob} blob */
export async function isPainting(blob) {
  try {
    const text = await (await ZipReader.open(blob)).text('document.json');
    return text.includes('"' + PAINT_FORMAT + '"') && JSON.parse(text).format === PAINT_FORMAT;   // a notebook is seldom parsed for this
  } catch { return false; }
}

/** @param {Layer[]} a @param {Layer[]} b */
function sameSettings(a, b) {
  return a.length === b.length && a.every((x, i) => ['lid', 'name', 'opacity', 'blend', 'visible', 'locked', 'alphaLock', 'clip'].every(k => /** @type {any} */ (x)[k] === /** @type {any} */ (b[i])[k]));
}

/**
 * Fold another version of the same painting into mine. Each version of a layer is kept unless one side
 * has let go of it: a layer painted on one side only comes out as painted there, and one painted on
 * both sides is kept twice (two layers, nothing lost). The canvas settings are those of the side that
 * changed them last. Returns how many things changed in mine.
 * @param {PaintDocument} mine @param {PaintDocument} theirs
 */
export function paintMerge(mine, theirs) {
  mine.stamp();
  theirs.stamp();
  const gone = new Set([...mine.gone, ...theirs.gone]), have = new Set(mine.layers.map(l => l.id));
  const fresh = theirs.layers.filter(l => !have.has(l.id) && !gone.has(l.id)), kept = mine.layers.filter(l => !gone.has(l.id));
  let changed = fresh.length + mine.layers.length - kept.length, from = mine;
  if (theirs.mt > mine.mt) { from = theirs; mine.mt = theirs.mt; changed++; }
  const layers = sorted([...kept, ...fresh]);
  const refIds = new Set(mine.refs.map(r => r.id));
  const refs = [...mine.refs, ...theirs.refs.filter(r => !refIds.has(r.id))].filter(r => !gone.has(r.id));
  if (refs.length !== mine.refs.length) changed++;
  if (!mine.frames.length && theirs.frames.length) mine.frames.push(...theirs.frames);
  if (changed > 0 || gone.size !== mine.gone.size) {
    Object.assign(mine, { layers: layers.length ? layers : [firstLayer()], w: from.w, h: from.h, bg: from.bg, paper: from.paper, transparent: from.transparent, refs, gone });
    mine._settings = mine._settingsSign();
    mine.clearHistory();
    mine.rev++;
  }
  return changed;
}

export { Changed };
