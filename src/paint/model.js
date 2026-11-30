// @ts-check
// What the painting screen is set to: the tool, its brush and colour, the layer painted on, the
// symmetry, the ruler and the selection (K:paint/PaintModel.kt). What is kept between paintings is
// under `settings.paint`, apart from the rest of the settings, which are left exactly as they were.
import { Layer, TILE, TILE_PX, Tile, argb, compositeTile, layerPixels, straight, tilesOf, tileX, tileY } from './raster.js';
import { STROKE_ERASER, allBrushes, kindOf, preset } from './brush.js';
import { PaintSelection } from './selection.js';
import { applyFilter } from './filters.js';
import { sample } from './transform.js';
import { toast } from '../ui/toast.js';
import { tr } from '../core/i18n.js';

export { STROKE_ERASER, straight };

/** The tools of the painting screen, in the order the bar shows them. @type {[string, string][]} */
export const TOOLS = [['paint', '画笔'], ['smudge', '涂抹'], ['blur', '模糊'], ['erase', '橡皮'], ['fill', '油漆桶'], ['lassofill', '套索填充'], ['select', '选区'], ['transform', '变换'], ['liquify', '液化']];

/** @param {Map<number, Tile>} a @param {Map<number, Tile>} b */
export function sameTiles(a, b) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, t] of a) if (b.get(k) !== t) return false;
  return true;
}

/** @param {number} v @param {number} lo @param {number} hi */
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** What is remembered: a key of `settings.paint`, the name it has here, and what it is to begin with. @type {[string, string, any][]} */
const KEPT = [['fill_tol', 'fillTolerance', 0.12], ['fill_gap', 'fillGap', 3], ['fill_expand', 'fillExpand', 2], ['fill_all', 'fillAll', true], ['fill_contiguous', 'fillContiguous', true],
  ['record', 'record', true], ['quickshape', 'quickShape', true], ['rotate', 'rotateView', true], ['pressure', 'pressureCurve', 1]];

export class PaintUi {
  /** @param {any} app @param {import('./document.js').PaintDocument} doc */
  constructor(app, doc) {
    this.app = app;
    this.doc = doc;
    const s = this.saved = (app.settings.paint ||= {});
    /** @type {any} */ this.view = null;
    /** Told when something shown has changed. */ this.onChange = () => {};
    this.onSelection = () => {};
    this._tool = 'paint';
    this.brushes = allBrushes(s.brushes);
    this.brushFor = { paint: 'gpen', smudge: 'smudge', blur: 'blur', erase: 'eraser', ...s.brush_for };
    const isColor = (/** @type {any} */ c) => Array.isArray(c) && c.length >= 3 && c.every(v => typeof v === 'number');
    /** @type {number[]} */ this.color = isColor(s.color) ? s.color : [0.1, 0.1, 0.12];
    /** @type {number[][]} */ this.recent = (s.recent || []).filter(isColor);
    /** @type {number[][]} */ this.colorSlots = (s.color_slots || []).filter(isColor);
    if (!this.colorSlots.length) this.colorSlots = [this.color, [0.85, 0.2, 0.2], [0.15, 0.4, 0.85], [0.98, 0.98, 0.98]];
    this.colorSlot = clamp(s.color_slot ?? 0, 0, this.colorSlots.length - 1);
    /** @type {Record<string, number[]>} */ this.sizeSlots = s.size_slots || {};
    /** @type {Record<string, number>} */ this.sizeSlotOf = s.size_slot || {};
    this.layerLid = doc.layers[doc.layers.length - 1].lid;
    this._symmetryOn = false;
    /** @type {import('./symmetry.js').Symmetry} */ this.symmetry = { kind: 'vertical', cx: doc.w / 2, cy: doc.h / 2, angle: 0, count: 6 };
    this._rulerOn = false;
    /** @type {import('./guides.js').Ruler|null} */ this.ruler = null;
    /** Moving the handles of the symmetry or the ruler, instead of painting. @type {string|null} */ this._guide = null;
    /** @type {PaintSelection|null} */ this._selection = null;
    this.selectMode = 'lasso';          // thing, lasso, rect, ellipse, wand
    this.selectCombine = 'replace';     // replace, add, subtract
    this.wandTolerance = 0.15;
    this.liquifyMode = 'push'; this.liquifySize = 120; this.liquifyStrength = 0.5;
    this.transformMode = 'free'; this.transformActive = false;
    /** @type {string|null} */ this._panel = null;
    this.fullscreen = false;
    /** @type {string|null} */ this.busyText = null;
    this.showRef = false; this.refIndex = 0;
    /** Waiting for a tap on the canvas to take its colour. @type {((c: number[]) => void)|null} */ this._picking = null;
    for (const [key, name, value] of KEPT) /** @type {any} */ (this)[name] = typeof s[key] === typeof value ? s[key] : value;
    // Where there is no pen, the pointer is the pen already; on a phone it is the finger.
    this.fingerPaint = s.finger ?? Math.min(screen.width, screen.height) < 600;
    this._lastLive = ''; this._lastLiveAt = 0;
  }

  /** Change one of the settings that are kept. @param {string} name @param {any} value */
  keep(name, value) {
    /** @type {any} */ (this)[name] = value;
    this.store(name === 'fingerPaint' ? 'finger' : /** @type {any} */ (KEPT.find(k => k[1] === name))[0], value);
  }
  /** @param {string} key @param {any} value */
  store(key, value) { this.saved[key] = value; this.app.saveSettings(); }
  /** @param {string} text */
  say(text) { toast(tr(text)); }

  // -- what is shown changes when these do

  get tool() { return this._tool; }
  set tool(t) { this._tool = t; this.changed(); }
  get selection() { return this._selection; }
  set selection(s) { if (this._selection === s) return; this._selection = s; this.view?.selectionChanged(); this.onSelection(); this.changed(); }
  get panel() { return this._panel; }
  /** The open panel. Closing the symmetry's or the ruler's ends moving their handles. */
  set panel(p) {
    const was = this._panel;
    this._panel = p;
    if (p !== 'symmetry' && this._guide === 'symmetry') this._guide = null;
    if (p !== 'ruler' && this._guide === 'ruler') this._guide = null;
    if (was === 'adjust' && p !== 'adjust') this.view?.preview(0, null);
    this.redraw();
  }
  get symmetryOn() { return this._symmetryOn; }
  set symmetryOn(v) { this._symmetryOn = v; if (!v && this._guide === 'symmetry') this._guide = null; this.redraw(); }
  get rulerOn() { return this._rulerOn; }
  set rulerOn(v) { this._rulerOn = v; if (!v && this._guide === 'ruler') this._guide = null; this.redraw(); }
  get editingGuide() { return this._guide; }
  set editingGuide(v) { this._guide = v; this.redraw(); }
  get picking() { return this._picking; }
  set picking(v) { this._picking = v; this.changed(); }
  changed() { this.onChange(); }
  redraw() { this.view?.redraw(); this.changed(); }

  // -- brushes

  get isBrushTool() { return ['paint', 'smudge', 'blur', 'erase'].includes(this._tool); }

  /** The tool's brush: one of the brushes of its kind. @param {string} [t] */
  brushId(t = this._tool) {
    const kind = kindOf(t), id = /** @type {any} */ (this.brushFor)[t];
    if (this.brushes.some(b => b.id === id && b.kind === kind)) return id;
    return { erase: 'eraser', smudge: 'smudge', blur: 'blur' }[/** @type {'erase'} */ (kind)] ?? 'gpen';
  }
  /** @param {string} [t] */
  brush(t) { const id = this.brushId(t); return this.brushes.find(b => b.id === id) ?? this.brushes[0]; }
  /** @param {string} id @param {string} t */
  chooseBrush(id, t) { /** @type {any} */ (this.brushFor)[t] = id; this.store('brush_for', this.brushFor); this.changed(); }
  _mine() { return this.brushId(this.isBrushTool ? this._tool : 'paint'); }
  /** Change the chosen brush of the tool (its size, opacity...). @param {Partial<import('./brush.js').Brush>} change */
  changeBrush(change) { const id = this._mine(); this.brushes = this.brushes.map(b => (b.id === id ? { ...b, ...change } : b)); this._saveBrushes(); }
  resetBrush() {
    const id = this._mine();
    this.brushes = this.brushes.map(b => (b.id === id ? { ...preset(id) } : b));
    delete this.sizeSlots[id]; delete this.sizeSlotOf[id];
    this._saveSizes(); this._saveBrushes(); this.changed();
  }
  _saveBrushes() {
    /** @type {any} */ const out = {};
    for (const b of this.brushes) if (JSON.stringify(b) !== JSON.stringify(preset(b.id))) out[b.id] = b;
    this.store('brushes', out);
  }

  // -- sizes: three per brush, as the notebook's pen has three widths

  sizes() { const id = this.brushId(), m = preset(id).size; return this.sizeSlots[id] ?? [Math.max(1, Math.round(m * 0.4)), m, Math.min(1000, Math.round(m * 2.5))]; }
  sizeSlot() { return this.sizeSlotOf[this.brushId()] ?? 1; }
  /** @param {number} i */
  chooseSize(i) { this.sizeSlotOf[this.brushId()] = i; this._saveSizes(); this.changeBrush({ size: this.sizes()[i] }); this.changed(); }
  /** The size in the chosen slot changed. @param {number} v */
  setSize(v) { const l = [...this.sizes()]; l[clamp(this.sizeSlot(), 0, 2)] = v; this.sizeSlots[this.brushId()] = l; this._saveSizes(); this.changeBrush({ size: v }); }
  _saveSizes() { this.store('size_slots', this.sizeSlots); this.store('size_slot', this.sizeSlotOf); }

  // -- colour

  /** @param {number} i */
  chooseSlot(i) { if (!this.colorSlots[i]) return; this.colorSlot = i; this.store('color_slot', i); this.setColor(this.colorSlots[i]); }
  /** @param {number[]} c */
  addSlot(c) { this.colorSlots.push(c); this.chooseSlot(this.colorSlots.length - 1); }
  removeSlot() { if (this.colorSlots.length < 2) return; this.colorSlots.splice(this.colorSlot, 1); this.chooseSlot(Math.min(this.colorSlot, this.colorSlots.length - 1)); }
  /** @param {number[]} c */
  setColor(c, remember = false) {
    this.color = c;
    this.colorSlots[this.colorSlot] = c;
    this.store('color_slots', this.colorSlots); this.store('color', c);
    if (remember) this.rememberColor(c);
    this.changed();
  }
  /** Put a colour first among the recent ones (when a stroke is painted with it). @param {number[]} c */
  rememberColor(c) {
    const same = this.recent.findIndex(r => this.near(r, c));
    if (same === 0) return;
    if (same > 0) this.recent.splice(same, 1);
    this.recent = [c, ...this.recent].slice(0, 16);
    this.store('recent', this.recent);
  }
  /** @param {number[]} a @param {number[]} b */
  near(a, b, by = 0.002) { return [0, 1, 2].every(i => Math.abs(a[i] - b[i]) < by); }

  // -- layers

  /** The index of the layer painted on (the top one if it is gone). */
  get layerIndex() { const i = this.doc.layers.findIndex(l => l.lid === this.layerLid); return i < 0 ? this.doc.layers.length - 1 : i; }
  get layer() { return this.doc.layers[this.layerIndex]; }

  /** @param {number} i @param {Partial<Layer>} change @param {boolean} [live] a slider moving changes one step of undo, not one per move */
  setLayer(i, change, live = false) {
    const next = this.doc.layers.map((l, k) => (k === i ? l.with(change) : l)), lid = next[i].lid, t = performance.now();
    if (live && this._lastLive === lid && t - this._lastLiveAt < 800) this.doc.replaceLayers(next); else this.doc.setLayers(next);
    this._lastLive = live ? lid : ''; this._lastLiveAt = t;
  }
  /** @param {Layer} l @param {number} at */
  insert(l, at) { const next = [...this.doc.layers]; next.splice(at, 0, l); this.layerLid = l.lid; this.doc.setLayers(next); }
  /** @param {number} i */
  _above(i) { return this.doc.zBetween(this.doc.layers[i], this.doc.layers[i + 1]); }
  addLayer() { const i = this.layerIndex; this.insert(new Layer({ name: tr('图层') + ' ' + (this.doc.layers.length + 1), z: this._above(i) }), i + 1); }
  duplicateLayer() { const i = this.layerIndex, l = this.doc.layers[i]; this.insert(l.copy(l.name + ' ' + tr('副本'), this._above(i)), i + 1); }
  deleteLayer() {
    if (this.doc.layers.length < 2) return;
    const i = this.layerIndex, next = this.doc.layers.filter((_, k) => k !== i);
    this.layerLid = next[Math.max(0, i - 1)].lid;
    this.doc.setLayers(next);
  }
  /** @param {number} by */
  moveLayer(by) {
    const i = this.layerIndex, to = i + by, list = [...this.doc.layers];
    if (!list[to]) return;
    const [l] = list.splice(i, 1);
    list.splice(to, 0, l);
    list[to] = l.with({ z: this.doc.zBetween(list[to - 1], list[to + 1]) });
    this.doc.setLayers(list);
  }

  /** Work that takes a moment, with a line on the screen saying what it is (shown before it starts). @template T @param {string} text @param {() => T|Promise<T>} work @param {(r: T) => void} done */
  async background(text, work, done) {
    this.busyText = tr(text);
    if (this.view) this.view.jobs++;
    this.changed();
    await new Promise(r => setTimeout(r, 30));
    /** @type {any} */ let r, failed = null;
    try { r = await work(); } catch (e) { failed = e; }
    if (this.view) this.view.jobs--;
    this.busyText = null;
    this.changed();
    if (failed) this.app.reportError(tr('操作失败'), failed); else done(r);
  }

  /** The layer painted into the one under it, as it shows (its mode, opacity and clipping). */
  mergeDown() {
    const i = this.layerIndex, d = this.doc, below = d.layers[i - 1], top = d.layers[i];
    if (i <= 0) return;
    if (below.locked || top.locked) { this.say('图层已锁定'); return; }
    this.background('正在合并…', () => {
      const out = new Map(), pair = [below.with({ opacity: 1, blend: 'normal', visible: true, clip: false }), top.with({ visible: true })];
      for (const k of new Set([...below.tiles.keys(), ...top.tiles.keys()])) {
        const buf = new Uint32Array(TILE_PX);
        compositeTile(pair, k, buf);
        if (buf.some(c => c !== 0)) out.set(k, new Tile(buf));
      }
      return out;
    }, out => {
      const bi = d.layers.indexOf(below), ti = d.layers.indexOf(top);
      if (bi < 0 || ti < 0) return;
      const list = [...d.layers];
      list[bi] = list[bi].with({ tiles: out });
      list.splice(ti, 1);
      this.layerLid = below.lid;
      d.setLayers(list);
    });
  }

  selectContents() {
    const l = this.layer, { w, h } = this.doc;
    this.background('正在选取…', () => {
      const s = new PaintSelection(w, h);
      for (const [k, t] of l.tiles) {
        const px = t.px, bx = tileX(k) * TILE, by = tileY(k) * TILE;
        for (let i = 0; i < TILE_PX; i++) if (px[i] >>> 24) s.set(bx + (i & 255), by + (i >> 8), px[i] >>> 24);
      }
      return s;
    }, s => { this.selection = s.empty ? null : s; this.pickTool('select'); });
  }

  /** The selection filled with the colour in hand, on the layer painted on. */
  fillSelected() {
    const sel = this.selection, l = this.layer, d = this.doc;
    if (!sel) return;
    if (l.locked) { this.say('图层已锁定'); return; }
    const [r, g, b] = this.color.map(v => Math.floor(clamp(v, 0, 1) * 255 + 0.5)), px = argb(r, g, b);
    this.background('正在填充…', () => applyFilter(l.tiles, d.w, d.h, sel, a => a.fill(px)), tiles => { this.put(tiles, l); this.rememberColor(this.color); });
  }

  /** New tiles for a layer, if it is still as it was when they were worked out. @param {Map<number, Tile>} tiles @param {Layer} l */
  put(tiles, l) {
    const d = this.doc, i = d.layers.findIndex(q => q.lid === l.lid);
    if (i < 0 || !sameTiles(d.layers[i].tiles, l.tiles)) return;
    d.setLayers(d.layers.map((q, k) => (k === i ? q.with({ tiles }) : q)));
    this.view?.captureFrame();
  }

  /** What is selected on the layer, as a new layer above it (taken off the layer, with `cut`). @param {boolean} cut */
  copyToLayer(cut) {
    const sel = this.selection, l = this.layer, d = this.doc;
    if (!sel) return;
    if (cut && l.locked) { this.say('图层已锁定'); return; }
    this.background('正在处理…', () => { const { px, rest } = this.view.cutOut(l, sel); return { tiles: tilesOf(px, d.w, d.h), rest }; }, ({ tiles, rest }) => {
      const i = d.layers.findIndex(q => q.lid === l.lid);
      if (i < 0 || !sameTiles(d.layers[i].tiles, l.tiles)) return;
      const nl = new Layer({ name: l.name + ' ' + tr('副本'), z: this._above(i), tiles }), list = [...d.layers];
      list.splice(i + 1, 0, nl);
      if (cut) list[i] = list[i].with({ tiles: rest });
      this.layerLid = nl.lid;
      d.setLayers(list);
    });
  }

  /** Every layer's pixels made anew, as one step. @param {string} text @param {(px: Uint32Array) => Uint32Array} fn @param {(layers: Layer[]) => void} done */
  _everyLayer(text, fn, done, nw = this.doc.w, nh = this.doc.h) {
    if (this.view?.busy) return;
    const d = this.doc, layers = d.layers, { w, h } = d;
    this.background(text, () => layers.map(l => (l.tiles.size ? l.with({ tiles: tilesOf(fn(layerPixels(l.tiles, w, h)), nw, nh) }) : l)), out => {
      if (d.layers.length !== layers.length || d.layers.some((l, i) => l !== layers[i])) return;
      this.selection = null;
      done(out);
    });
  }

  /** The whole canvas mirrored, every layer. @param {boolean} horizontal */
  flipCanvas(horizontal) {
    const { w, h } = this.doc;
    this._everyLayer('正在翻转…', px => {
      const f = new Uint32Array(px.length);
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) f[i] = horizontal ? px[y * w + w - 1 - x] : px[(h - 1 - y) * w + x];
      return f;
    }, out => this.doc.setLayers(out));
  }

  /** A new size for the canvas: every layer cropped or extended around `anchor` (0…8), or (anchor -1) scaled. @param {number} nw @param {number} nh @param {number} anchor */
  resizeCanvas(nw, nh, anchor) {
    const { w, h } = this.doc;
    const dx = anchor < 0 ? 0 : [0, Math.trunc((nw - w) / 2), nw - w][anchor % 3], dy = anchor < 0 ? 0 : [0, Math.trunc((nh - h) / 2), nh - h][Math.floor(anchor / 3)];
    this._everyLayer('正在调整画布…', px => {
      const n = new Uint32Array(nw * nh);
      if (anchor < 0) {
        const sx = w / nw, sy = h / nh;
        for (let y = 0, i = 0; y < nh; y++) for (let x = 0; x < nw; x++, i++) n[i] = sample(px, w, h, (x + 0.5) * sx, (y + 0.5) * sy);
      } else for (let y = Math.max(0, dy); y < Math.min(nh, h + dy); y++) {
        const x0 = Math.max(0, dx), x1 = Math.min(nw, w + dx);
        if (x1 > x0) n.set(px.subarray((y - dy) * w + x0 - dx, (y - dy) * w + x1 - dx), y * nw + x0);
      }
      return n;
    }, out => {
      this.symmetry = { ...this.symmetry, cx: nw / 2, cy: nh / 2 };
      this.rulerOn = false; this.ruler = null;
      this.doc.setCanvas({ w: nw, h: nh, layers: out });
      this.view?.fit();
    }, nw, nh);
  }

  /** @param {string} p */
  toggle(p) { this.panel = this._panel === p ? null : p; }

  /** @param {string} t */
  pickTool(t) {
    // A brush tool tapped again opens its brushes.
    if (this._tool === t && this.isBrushTool) { this.toggle('brush'); return; }
    if (this.transformActive && t !== 'transform') this.view?.applyTransform();
    this._tool = t;
    if (this._panel === 'brush') this._panel = null;
    this._picking = null;
    if (t === 'transform') this.view?.startTransform();
    this.redraw();
  }
}
