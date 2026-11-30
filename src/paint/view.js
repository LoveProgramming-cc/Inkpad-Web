// @ts-check
// The canvas of a painting: shows its layers (as 256-pixel tiles), and takes the pen and the fingers
// (K:paint/PaintView.kt).
//
// The pen (or the mouse) paints with the tool chosen. Fingers move, zoom and turn the canvas; two
// fingers tapped undo, three redo, four show or hide the bars; a finger held still picks a colour.
import { Surface, TILE, TILE_PX, compositeTile, fillPaper, flatten, layerPixels, rgba, straight, tileKey, tileX, tileY, tilesOf } from './raster.js';
import { Painter } from './painter.js';
import { Homography, Lifted, Liquify } from './transform.js';
import { PaintSelection } from './selection.js';
import { applyFill, fillCoverage, fillRegion, lassoCover } from './fill.js';
import { fitShape, snapper } from './guides.js';
import { symmetryGuides } from './symmetry.js';
import { STROKE_ERASER, clamp, sameTiles } from './model.js';
import { h } from '../ui/ui.js';

/** @typedef {import('./painter.js').Sample} Sample */
/** @typedef {import('./raster.js').Tile} Tile */
/** @typedef {import('./raster.js').Layer} Layer */
/** @typedef {Map<number, Tile>} Tiles */
/** A stroke as painted, to paint it again (deterministically) when one under it is taken away.
 * @typedef {{samples: Sample[], brush: any, color: number[], symmetry: any, selection: PaintSelection|null, alphaLock: boolean, before: Tiles, after: Tiles, cost: number}} StrokeRec */
/** A piece moved earlier, as it was when first lifted: moved again (nothing else done to the layer or the
 * selection since), it is the same piece that is placed anew, so nothing of it is left behind and it
 * does not soften. The selections are put back with undo and redo.
 * @typedef {{lid: string, piece: Lifted, corners: number[], selected: PaintSelection|null, before: Tiles, after: Tiles, selBefore: PaintSelection|null, selAfter: PaintSelection|null}} Moved */

const NS = 'http://www.w3.org/2000/svg';
const ACCENT = '#3584e4', ORANGE = '#e67828', GREEN = '#2ea05a';
const IPAD = typeof navigator !== 'undefined' && (/iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
/** Whether the pen feels pressure, once that is known. @type {boolean|null} */
let penForce = null;

export class PaintView {
  /** @param {import('./model.js').PaintUi} ui */
  constructor(ui) {
    this.ui = ui;
    this.doc = ui.doc;
    this.zoom = 1; this.angle = 0; this.flipped = false; this.tx = 0; this.ty = 0;
    this.m = new DOMMatrix(); this.inv = new DOMMatrix();
    this.w = 0; this.h = 0;
    this.jobs = 0;

    const cv = () => /** @type {HTMLCanvasElement} */ (h('canvas'));
    this.screen = cv(); this.lift = cv(); this.tint = cv(); this.over = cv();
    this.lift.className = 'lift'; this.tint.className = 'tint'; this.over.className = 'over';
    this.clip = h('div', { class: 'clip' }, this.lift, this.tint);   // over the tiles, cut to the canvas: the lifted piece, the selection
    this.ants = document.createElementNS(NS, 'svg');
    this.ants.setAttribute('class', 'ants');
    this.antPaths = ['white', 'dark'].map(c => { const p = document.createElementNS(NS, 'path'); p.setAttribute('class', c); this.ants.append(p); return p; });
    this.el = h('div', { class: 'paint-canvas', tabindex: 0 }, this.screen, this.clip, this.ants, this.over);
    this.ctx = /** @type {CanvasRenderingContext2D} */ (this.screen.getContext('2d'));
    this.octx = /** @type {CanvasRenderingContext2D} */ (this.over.getContext('2d'));

    /** @type {Map<number, HTMLCanvasElement>} */ this.tiles = new Map();
    /** @type {Set<number>} */ this.dirty = new Set();
    /** Paper and the layers under the one being painted. @type {Map<number, Uint32Array>} */ this.below = new Map();
    this.belowFor = -1;
    /** Layers shown in place of the document's (a filter or a transform being tried). @type {[number, Tiles]|null} */ this.override = null;
    this.frame = 0; this.needScreen = true; this.needOver = true;

    /** @type {Surface|null} */ this.surface = null; this.surfaceLayer = -1;
    /** @type {Painter|null} */ this.painter = null;
    /** @type {Liquify|null} */ this.liquify = null;
    /** @type {((x: number, y: number) => number[])|null} */ this.snap = null;
    /** The stroke as drawn, for quick shape. @type {Sample[]} */ this.raw = [];
    this.shaped = false; this.lastMove = [0, 0]; this.holdTimer = 0;
    /** @type {number|null} */ this.pen = null; this.penByFinger = false; this.penErasing = false; this.penUsed = -1e9;
    this.forceFirst = 0; this.forceSame = 0;
    /** Lasso fill, selections. @type {number[][]} */ this.path = [];
    /** The stroke being painted, as it will be kept for the stroke eraser. @type {Sample[]} */ this.recSamples = [];
    /** @type {any} */ this.recBrush = null;
    /** @type {Tiles|null} */ this.recBefore = null;
    this.strokeErasing = false; this.strokeErased = false;
    /** @type {number[]|null} */ this.lastErase = null;
    /** @type {number[]|null} */ this.dragStart = null;
    /** Per layer, versions of the run of strokes painted on it (newest first). @type {Map<string, StrokeRec[][]>} */ this.logs = new Map();

    /** @type {Lifted|null} */ this.lifted = null; this.liftedIndex = -1;
    /** Where the lifted box's corners are now (x, y pairs), and where they were when this transform began. @type {number[]|null} */ this.corners = null;
    /** @type {number[]|null} */ this.startCorners = null;
    /** @type {Moved|null} */ this.again = null;
    /** @type {Moved[]} */ this.moves = [];
    this.grab = -1;   // 0..3 a corner, 4 inside, 5 the turning handle
    /** @type {number[]} */ this.grabFrom = []; /** @type {number[]} */ this.cornersFrom = [];

    /** @type {{id: number, x: number, y: number, type: string}[]} */ this.fingers = [];
    this.gZoom = 1; this.gAngle = 0; this.gSpan = 0; this.gTurn = 0;
    /** @type {number[]|null} */ this.gAnchor = null;
    this.tapMax = 0; this.tapStart = 0; this.tapTravel = 0; this.tapFrom = [0, 0];
    this.pickingNow = false;
    /** @type {number[]|null} */ this.pickAt = null;
    this.pickTimer = 0;
    this.guideGrab = -1;
    /** @type {number[]|null} */ this.hover = null;
    this.space = false;

    /** @type {PaintSelection|null} */ this.selFor = null;
    /** @type {number[][][]} */ this.selLoops = [];
    /** @type {number[]|null} */ this.selBounds = null;
    /** Where the selection is on the screen, for its bar: x0, y0, x1, y1. @type {number[]|null} */ this.selBox = null;
    this.onBox = () => {};
    this.onFullscreen = () => {};
    this.toolBefore = 'paint';

    this._off = this.doc.listen((kind, arg) => this._changed(kind, arg));
    this._input();
    this._resize = new ResizeObserver(() => this.resized());
    this._resize.observe(this.el);
    this.markAll();
  }

  release() {
    this._off();
    this._resize.disconnect();
    clearTimeout(this.holdTimer); clearTimeout(this.pickTimer);
    cancelAnimationFrame(this.frame);
    this.frame = -1;
    for (const c of this.tiles.values()) c.width = c.height = 0;
    this.tiles.clear(); this.logs.clear(); this.moves = [];
  }

  /** Something is being done that a save must not come between. */
  get busy() { return this.surface !== null || this.lifted !== null || this.jobs > 0; }
  get cols() { return Math.ceil(this.doc.w / TILE); }
  get rows() { return Math.ceil(this.doc.h / TILE); }

  /** @param {string} kind @param {Set<number>|null} [keys] */
  _changed(kind, keys) {
    if (kind === 'tiles' || kind === 'layers' || kind === 'canvas') {
      if (kind === 'tiles' && keys) for (const k of keys) this.dirty.add(k); else this.markAll();
      this.below.clear();
      this.followMoves();
      if (kind === 'canvas') this.place();
      this.animate();
    }
  }

  markAll() {
    for (let y = 0; y < this.rows; y++) for (let x = 0; x < this.cols; x++) this.dirty.add(tileKey(x, y));
    // Tiles past a canvas made smaller are let go.
    for (const k of [...this.tiles.keys()]) if (tileX(k) >= this.cols || tileY(k) >= this.rows) this.tiles.delete(k);
    for (const k of [...this.dirty]) if (tileX(k) >= this.cols || tileY(k) >= this.rows) this.dirty.delete(k);
    this.animate();
  }

  // -- the view's transform: canvas pixels to view points ------------------------------------------

  /** Lay everything out for the transform as it is now. */
  place() {
    const m = new DOMMatrix().translateSelf(this.tx, this.ty).rotateSelf(this.angle).scaleSelf(this.zoom);
    if (this.flipped) m.multiplySelf(new DOMMatrix([-1, 0, 0, 1, this.doc.w, 0]));
    this.m = m;
    this.inv = m.inverse();
    this.clip.style.width = this.doc.w + 'px'; this.clip.style.height = this.doc.h + 'px';
    this.clip.style.transform = `matrix(${m.a},${m.b},${m.c},${m.d},${m.e},${m.f})`;
    this._placeLifted();
    this._placeAnts();
    this.needScreen = this.needOver = true;
    this.animate();
  }

  fit() {
    if (!this.w) return;
    const top = 64, bottom = 24, side = this.w < 500 ? 12 : 24, { w, h: dh } = this.doc;   // clear of the bars floating at the top
    this.zoom = Math.max(0.01, Math.min((this.w - 2 * side) / w, (this.h - top - bottom) / dh));
    this.angle = 0;
    this.tx = (this.w - w * this.zoom) / 2;
    this.ty = top + (this.h - top - bottom - dh * this.zoom) / 2;
    this.place();
  }

  /** @param {number} x @param {number} y @param {() => void} fn */
  keeping(x, y, fn) {
    const c = this.toCanvas(x, y);
    fn();
    this.place();
    const v = this.toView(c[0], c[1]);
    this.tx += x - v[0]; this.ty += y - v[1];
    this.place();
  }
  /** Flipped about the middle of the screen, so the picture stays where it is. */
  flip() { this.keeping(this.w / 2, this.h / 2, () => { this.flipped = !this.flipped; }); }
  actualSize() { this.keeping(this.w / 2, this.h / 2, () => { this.zoom = 1 / devicePixelRatio; }); }
  /** @param {number} k */
  zoomBy(k) { this.keeping(this.w / 2, this.h / 2, () => { this.zoom = clamp(this.zoom * k, 0.02, 32); }); }

  /** @param {number} x @param {number} y */
  toCanvas(x, y) { const m = this.inv; return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]; }
  /** @param {number} x @param {number} y */
  toView(x, y) { const m = this.m; return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]; }

  resized() {
    const w = this.el.clientWidth, hh = this.el.clientHeight;
    if (!w || !hh || (w === this.w && hh === this.h)) return;
    const first = !this.w, dw = w - this.w, dh = hh - this.h, r = devicePixelRatio;
    this.w = w; this.h = hh;
    for (const c of [this.screen, this.over]) { c.width = Math.round(w * r); c.height = Math.round(hh * r); }
    if (first) this.fit(); else { this.tx += dw / 2; this.ty += dh / 2; this.place(); }
    this._frame();   // at once: a canvas given a size is blank until it is drawn
  }

  redraw() { if (this.lifted) { this._placeLifted(); this._placeAnts(); } this.needOver = true; this.animate(); }

  // -- showing ---------------------------------------------------------------------------------------

  layersShown() {
    const o = this.override;
    return o ? this.doc.layers.map((l, i) => (i === o[0] ? l.with({ tiles: o[1] }) : l)) : this.doc.layers;
  }

  /** One tile of the picture as it is to be shown now. @param {number} key @param {Layer[]} layers */
  compose(key, layers) {
    const out = new Uint32Array(TILE_PX), { paperPixel, texture } = this.doc, s = this.surface, at = this.surfaceLayer;
    if (s && layers[at]) {
      if (this.belowFor !== at) { this.below.clear(); this.belowFor = at; }
      let b = this.below.get(key);
      if (!b) {
        b = new Uint32Array(TILE_PX);
        fillPaper(b, tileX(key), tileY(key), paperPixel, texture);
        compositeTile(layers, key, b, { from: 0, to: at });
        this.below.set(key, b);
      }
      out.set(b);
      compositeTile(layers, key, out, { from: at, to: layers.length, live: new Map([[at, s.read(key)]]) });
    } else {
      fillPaper(out, tileX(key), tileY(key), paperPixel, texture);
      compositeTile(layers, key, out);
    }
    return out;
  }

  /** @param {number} key @param {Uint32Array} px */
  _upload(key, px) {
    let c = this.tiles.get(key);
    if (!c) { c = document.createElement('canvas'); c.width = c.height = TILE; this.tiles.set(key, c); }
    /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).putImageData(new ImageData(rgba(px), TILE, TILE), 0, 0);
  }

  /** Bring dirty tiles up to date, those on screen first, for at most `budget` ms. @param {number} budget */
  refresh(budget) {
    if (!this.dirty.size) return;
    const t0 = performance.now(), seen = this._visible(), layers = this.layersShown();
    const order = [...[...this.dirty].filter(k => seen.has(k)), ...[...this.dirty].filter(k => !seen.has(k))];
    for (const k of order) {
      this.dirty.delete(k);
      this._upload(k, this.compose(k, layers));
      this.needScreen = true;
      if (performance.now() - t0 > budget) break;
    }
  }

  _visible() {
    const p = [this.toCanvas(0, 0), this.toCanvas(this.w, 0), this.toCanvas(0, this.h), this.toCanvas(this.w, this.h)];
    const lo = (/** @type {number} */ i) => Math.max(0, Math.floor(Math.min(...p.map(q => q[i])) / TILE)), hi = (/** @type {number} */ i, /** @type {number} */ n) => Math.min(n - 1, Math.floor(Math.max(...p.map(q => q[i])) / TILE));
    /** @type {Set<number>} */ const out = new Set();
    for (let y = lo(1); y <= hi(1, this.rows); y++) for (let x = lo(0); x <= hi(0, this.cols); x++) out.add(tileKey(x, y));
    return out;
  }

  animate() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this._frame(); }); }

  _frame() {
    if (this.frame === -1 || !this.w) return;
    this.refresh(this.surface ? 10 : 24);
    if (this.needScreen) this._drawScreen();
    if (this.needOver) this._drawOver();
    if (this.dirty.size) this.animate();
  }

  _drawScreen() {
    this.needScreen = false;
    const c = this.ctx, r = devicePixelRatio, { w, h: hh } = this.doc, m = this.m;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.screen.width, this.screen.height);
    const set = (/** @type {number} */ dx, /** @type {number} */ dy) => c.setTransform(m.a * r, m.b * r, m.c * r, m.d * r, (m.e + dx) * r, (m.f + dy) * r);
    set(0, 2);
    c.fillStyle = 'rgba(0,0,0,.14)';
    c.fillRect(0, 0, w, hh);
    set(0, 0);
    if (this.doc.transparent) {   // the checks keep their size at any zoom
      const p = c.createPattern(checker(), 'repeat');
      if (p) { p.setTransform(new DOMMatrix().scaleSelf(1 / this.zoom)); c.fillStyle = p; c.fillRect(0, 0, w, hh); }
    }
    c.imageSmoothingEnabled = this.zoom * r < 2.5;
    c.imageSmoothingQuality = this.zoom * r < 0.6 ? 'medium' : 'low';
    // Each tile a little over its right and bottom neighbours, so that no seam shows between them.
    const over = Math.min(2, 0.75 / this.zoom / r), seen = this._visible();
    for (const k of [...seen].sort((a, b) => a - b)) {
      const t = this.tiles.get(k);
      if (!t) continue;
      const x = tileX(k) * TILE, y = tileY(k) * TILE, tw = Math.min(TILE, w - x), th = Math.min(TILE, hh - y);
      c.drawImage(t, 0, 0, tw, th, x, y, tw + (x + tw < w ? over : 0), th + (y + th < hh ? over : 0));
    }
  }

  /** What is drawn over the canvas: the guides, the path being drawn, the handles, the brush's outline. */
  _drawOver() {
    this.needOver = false;
    const c = this.octx, ui = this.ui, { w, h: hh } = this.doc, r = devicePixelRatio;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.over.width, this.over.height);
    c.setTransform(r, 0, 0, r, 0, 0);
    c.lineWidth = 1.5; c.setLineDash([]);
    const V = (/** @type {number[]} */ p) => this.toView(p[0], p[1]);
    const line = (/** @type {number[]} */ a, /** @type {number[]} */ b) => { c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke(); };
    const poly = (/** @type {number[][]} */ pts, close = false) => { c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); if (close) c.closePath(); };
    const dot = (/** @type {number[]} */ p, /** @type {number} */ rad, /** @type {string} */ color) => { c.fillStyle = color; c.beginPath(); c.arc(p[0], p[1], rad, 0, 7); c.fill(); };
    const handle = (/** @type {number[]} */ p, /** @type {string} */ color) => { dot(p, 9, '#fff'); dot(p, 6, color); };
    if (ui.symmetryOn) {
      c.strokeStyle = ACCENT; c.setLineDash([10, 6]);
      for (const g of symmetryGuides(ui.symmetry, Math.hypot(w, hh))) line(this.toView(g[0], g[1]), this.toView(g[2], g[3]));
      c.setLineDash([]);
      if (ui.editingGuide === 'symmetry') { handle(this.toView(ui.symmetry.cx, ui.symmetry.cy), ACCENT); handle(this.symmetryTurn(), ORANGE); }
    }
    const rl = ui.ruler;
    if (rl && ui.rulerOn) {
      const pts = rl.pts.map(V);
      c.strokeStyle = ORANGE;
      if (rl.kind === 'line') {   // on past the points, over the whole screen
        const dx = pts[1][0] - pts[0][0], dy = pts[1][1] - pts[0][1], k = 4000 / Math.max(1, Math.hypot(dx, dy));
        c.globalAlpha = 0.4; line([pts[0][0] - dx * k, pts[0][1] - dy * k], [pts[0][0] + dx * k, pts[0][1] + dy * k]); c.globalAlpha = 1;
        line(pts[0], pts[1]);
      } else if (rl.kind === 'circle') { c.beginPath(); c.arc(pts[0][0], pts[0][1], 6, 0, 7); c.stroke(); } else if (rl.kind === 'ellipse') {
        const [o, ax, ay] = rl.pts, rx = Math.hypot(ax[0] - o[0], ax[1] - o[1]), ry = Math.hypot(ay[0] - o[0], ay[1] - o[1]), th = Math.atan2(ax[1] - o[1], ax[0] - o[0]);
        poly(Array.from({ length: 97 }, (_, k) => { const t = 2 * Math.PI * k / 96, u = Math.cos(t) * rx, v = Math.sin(t) * ry; return this.toView(o[0] + u * Math.cos(th) - v * Math.sin(th), o[1] + u * Math.sin(th) + v * Math.cos(th)); }));
        c.stroke();
      } else {   // lines from each vanishing point, fanning out over the canvas
        c.globalAlpha = 0.43;
        for (const p of pts) for (let k = 0; k < 12; k++) for (const y of [0, hh]) line(p, this.toView(w * k / 11, y));
        c.globalAlpha = 1;
      }
      if (ui.editingGuide === 'ruler') for (const p of pts) handle(p, ORANGE);
    }
    if (this.path.length >= 2) {
      poly(this.path.map(V), ui.tool === 'lassofill' || ui.selectMode === 'lasso');
      c.strokeStyle = '#fff'; c.stroke();
      c.strokeStyle = '#1f1f1f'; c.setLineDash([6, 4]); c.stroke(); c.setLineDash([]);
    }
    const cs = this.corners;
    if (cs && ui.transformActive) {
      const q = [0, 1, 2, 3].map(k => this.toView(cs[2 * k], cs[2 * k + 1]));
      c.strokeStyle = ACCENT;
      poly(q, true); c.stroke();
      if (ui.transformMode === 'free') { const t = this.turnHandle(cs); line([(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2], t); handle(t, GREEN); }
      for (const p of q) handle(p, ACCENT);
    }
    if (this.hover && (ui.isBrushTool || ui.tool === 'liquify') && !ui.picking) {
      const rad = Math.max(2, (ui.tool === 'liquify' ? ui.liquifySize : ui.brush().size) / 2 * this.zoom), p = V(this.hover);
      c.strokeStyle = 'rgba(0,0,0,.6)'; c.beginPath(); c.arc(p[0], p[1], rad, 0, 7); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,.6)'; c.beginPath(); c.arc(p[0], p[1], rad + 1.5, 0, 7); c.stroke();
    }
    if (this.pickingNow && this.pickAt) {
      const col = this.pickColor(this.pickAt[0], this.pickAt[1]);
      if (col !== null) {
        const p = V(this.pickAt), o = [p[0], p[1] - 90], css = (/** @type {number[]} */ a) => `rgb(${a.map(v => Math.round(v * 255)).join(',')})`;
        dot(o, 44, '#fff'); dot(o, 38, css(straight(col)));
        c.fillStyle = css(ui.color); c.beginPath(); c.arc(o[0], o[1], 38, 0, Math.PI); c.fill();
      }
    }
  }

  // -- the selection as shown ----------------------------------------------------------------------------

  selectionChanged() {
    const sel = this.ui.selection;
    if (this.selFor === sel) return;
    this.selFor = sel;
    this.selLoops = []; this.selBounds = null;
    this.tint.width = this.tint.height = 0;
    this._placeAnts();
    if (!sel) return;
    const dw = this.doc.w, dh = this.doc.h, sc = Math.max(dw, dh) <= 4096 ? 2 : 4, w = Math.ceil(dw / sc), hh = Math.ceil(dh / sc);
    const inside = new Uint8Array(w * hh), img = new ImageData(w, hh), px = new Uint32Array(img.data.buffer);
    let x0 = w, y0 = hh, x1 = -1, y1 = -1;
    for (let y = 0, i = 0; y < hh; y++) for (let x = 0; x < w; x++, i++) {
      const v = sel.value(Math.min(dw - 1, x * sc + (sc >> 1)), Math.min(dh - 1, y * sc + (sc >> 1)));
      if (!v) continue;
      px[i] = ((v * 150 / 255) << 24 | 228 << 16 | 132 << 8 | 53) >>> 0;
      if (v >= 128) { inside[i] = 1; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    }
    this.tint.width = w; this.tint.height = hh;
    this.tint.style.width = w * sc + 'px'; this.tint.style.height = hh * sc + 'px';
    /** @type {CanvasRenderingContext2D} */ (this.tint.getContext('2d')).putImageData(img, 0, 0);
    this.selLoops = outline(inside, w, hh, sc);
    this.selBounds = x1 < 0 ? null : [x0 * sc, y0 * sc, (x1 + 1) * sc, (y1 + 1) * sc];
    this._placeLifted();
    this._placeAnts();
    // A new selection flashes for a moment, so that it is seen to have been made.
    this.tint.animate?.([{ opacity: 1 }, { opacity: 0.4 }], { duration: 600, easing: 'ease-out' });
  }

  /** Where a transform under way has taken the selection, or null. */
  get selectionMove() { return this.startCorners && this.corners ? Homography.between(this.startCorners, this.corners) : null; }

  _placeLifted() {
    const css = (/** @type {Homography} */ g) => { const m = g.m; return `matrix3d(${m[0]},${m[3]},0,${m[6]},${m[1]},${m[4]},0,${m[7]},0,0,1,0,${m[2]},${m[5]},0,1)`; };
    const l = this.lifted;
    this.lift.hidden = !l;
    if (l && this.corners) this.lift.style.transform = css(Homography.between([0, 0, l.bw, 0, l.bw, l.bh, 0, l.bh], this.corners));
    const mv = this.selectionMove;
    this.tint.style.transform = mv ? css(mv) : '';
  }

  /** The selection's walking edge (marching ants), the same width at any zoom. */
  _placeAnts() {
    const on = this.ui.selection && this.selLoops.length, m = this.m;
    this.ants.style.display = on ? '' : 'none';
    this.selBox = null;
    if (on) {
      const mv = this.selectionMove;
      if (this._antsFor !== this.selLoops || mv || this._antsMoved) {
        this._antsFor = this.selLoops; this._antsMoved = !!mv;
        const pt = (/** @type {number[]} */ q) => (mv ? `${mv.x(q[0], q[1]).toFixed(1)} ${mv.y(q[0], q[1]).toFixed(1)}` : `${q[0]} ${q[1]}`);
        const d = this.selLoops.map(l => 'M' + l.map(pt).join('L') + 'Z').join('');
        for (const p of this.antPaths) p.setAttribute('d', d);
      }
      for (const p of this.antPaths) p.setAttribute('transform', `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`);
      const b = this.selBounds;
      if (b) {
        const q = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].map(p => this.toView(p[0], p[1])), xs = q.map(p => p[0]), ys = q.map(p => p[1]);
        this.selBox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      }
    }
    this.onBox();
  }

  // -- input -----------------------------------------------------------------------------------------------

  _input() {
    const el = this.el, at = (/** @type {MouseEvent} */ e) => { const b = el.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    el.addEventListener('pointerdown', e => { e.preventDefault(); el.focus({ preventScroll: true }); try { el.setPointerCapture(e.pointerId); } catch { /* already up */ } this._down(e, at(e)); });
    el.addEventListener('pointermove', e => this._move(e, at));
    el.addEventListener('pointerup', e => this._up(e, at(e), false));
    el.addEventListener('pointercancel', e => this._up(e, at(e), true));
    el.addEventListener('pointerleave', () => { this.hover = null; this.needOver = true; this.animate(); });
    el.addEventListener('contextmenu', e => e.preventDefault());
    // Safari on iPad selects, magnifies and scrolls unless touches are refused.
    for (const t of ['touchstart', 'touchmove']) el.addEventListener(t, e => e.preventDefault(), { passive: false });
    el.addEventListener('wheel', e => {
      e.preventDefault();
      const [x, y] = at(e), k = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) this.keeping(x, y, () => { this.zoom = clamp(this.zoom * Math.exp(-clamp(e.deltaY * k, -60, 60) * 0.01), 0.02, 32); });
      else { this.tx -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k; this.ty -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k; this.place(); }
    }, { passive: false });
  }

  /** @param {PointerEvent} e */
  _pressure(e) {
    if (e.pointerType !== 'pen') return 1;
    const f = e.pressure;
    // A pen without a pressure sensor reports the same force all the time.
    if (!this.raw.length) { this.forceFirst = f; this.forceSame = 0; } else if (Math.abs(f - this.forceFirst) > 0.02) penForce = true; else this.forceSame++;
    if (this.forceSame === 24 && penForce === null) penForce = false;
    if (penForce === false) return 0.75;
    return clamp(f * (IPAD ? 1.6 : 1), 0, 1) ** this.ui.pressureCurve;
  }
  /** @param {PointerEvent} e */
  _tilt(e) {
    if (e.pointerType !== 'pen') return 0;
    const alt = /** @type {any} */ (e).altitudeAngle;
    return clamp(typeof alt === 'number' && (alt || !e.tiltX) ? 1 - alt / (Math.PI / 2) : Math.hypot(e.tiltX, e.tiltY) / 90, 0, 1);
  }

  /** @param {PointerEvent} e @param {number[]} p */
  _down(e, p) {
    const ui = this.ui, now = performance.now();
    // Touching the canvas puts away a panel (not the adjustments: they preview on it).
    if (ui.panel && ui.panel !== 'adjust') ui.panel = null;
    const touch = e.pointerType === 'touch', finger = { id: e.pointerId, x: p[0], y: p[1], type: e.pointerType };
    if (this.pen !== null) {
      // A second finger down while one finger was working a tool: it was the start of a pinch.
      if (this.penByFinger && touch) {
        const first = this.fingerAt;
        this.cancelStroke();
        this.grab = -1; this.dragStart = null; this.pickingNow = false;
        ui.picking = null;
        this.fingers = [{ id: this.pen, x: first[0], y: first[1], type: 'touch' }, finger];
        this.pen = null;
        this.tapMax = 2; this.tapStart = now; this.tapTravel = 1000;
        this._startGesture();
        this.needOver = true; this.animate();
      }
      return;
    }
    const secondary = !touch && e.button !== 0 && !(e.pointerType === 'pen' && e.button === 5);
    if (!touch && !secondary && !this.space) {
      this.fingers = [];
      clearTimeout(this.pickTimer);
      this.pickingNow = false;
      this._penDown(e, p, false);
      return;
    }
    // The pen works the tools and fingers move the canvas, whatever the tool, as in the notebooks; "paint
    // with a finger" gives one finger the tools as well. The eyedropper waits for a tap of either.
    if (touch && (ui.fingerPaint || ui.picking) && !this.fingers.length && now - this.penUsed > 400 && !ui.editingGuide) { this._penDown(e, p, true); return; }
    // A hand resting while the pen writes is no gesture.
    if (touch && (now - this.penUsed < 250 || Math.max(e.width, e.height) > 90)) return;
    if (!this.fingers.length) {
      this.tapMax = 0; this.tapStart = now; this.tapTravel = 0; this.tapFrom = p;
      if (ui.editingGuide && this._grabGuide(p)) { this.fingers = [finger]; return; }
      clearTimeout(this.pickTimer);
      if (touch) this.pickTimer = window.setTimeout(() => this._startPicking(), 450);   // a finger held still picks the colour under it
    } else clearTimeout(this.pickTimer);
    this.fingers.push(finger);
    if (touch) this.tapMax = Math.max(this.tapMax, this.fingers.length);
    this._startGesture();
  }

  /** @param {PointerEvent} e @param {number[]} p @param {boolean} byFinger */
  _penDown(e, p, byFinger) {
    this.pen = e.pointerId; this.penByFinger = byFinger; this.fingerAt = p;
    this.penErasing = e.pointerType === 'pen' && e.button === 5;
    this.hover = null;
    // Only a real pen holds fingers off for a moment after it (a resting hand).
    if (e.pointerType === 'pen') this.penUsed = performance.now();
    if (this.ui.editingGuide && this._grabGuide(p)) return;
    const c = this.toCanvas(p[0], p[1]);
    this._begin(c[0], c[1], this._pressure(e), this._tilt(e));
  }

  /** @param {PointerEvent} e @param {(e: MouseEvent) => number[]} at */
  _move(e, at) {
    const p = at(e);
    if (e.pointerId === this.pen) {
      this.fingerAt = p;
      if (e.pointerType === 'pen') this.penUsed = performance.now();
      if (this.guideGrab >= 0) { this._moveGuide(p); return; }
      const all = e.getCoalescedEvents?.() ?? [];
      for (const q of all.length ? all : [e]) { const v = at(q), c = this.toCanvas(v[0], v[1]); this._moveTool(c[0], c[1], this._pressure(q), this._tilt(q)); }
      this._flush();
      return;
    }
    const f = this.fingers.find(q => q.id === e.pointerId);
    if (!f) {
      if (e.pointerType !== 'touch' && this.pen === null) { this.hover = this.toCanvas(p[0], p[1]); this.needOver = true; this.animate(); }
      return;
    }
    f.x = p[0]; f.y = p[1];
    this.tapTravel = Math.max(this.tapTravel, Math.hypot(p[0] - this.tapFrom[0], p[1] - this.tapFrom[1]));
    if (this.guideGrab >= 0) { this._moveGuide(p); return; }
    if (this.pickingNow) { this.pickAt = this.toCanvas(p[0], p[1]); this.needOver = true; this.animate(); return; }
    if (this.tapTravel > 10) clearTimeout(this.pickTimer);
    if (this.tapTravel > 6 || this.fingers.length > 1) this._gesture();
  }

  /** @param {PointerEvent} e @param {number[]} p @param {boolean} cancelled */
  _up(e, p, cancelled) {
    if (e.pointerId === this.pen) {
      if (e.pointerType === 'pen') this.penUsed = performance.now();
      this.pen = null;
      if (this.guideGrab >= 0) { this.guideGrab = -1; return; }
      if (cancelled) { this.cancelStroke(); this.dragStart = null; this.grab = -1; this.penErasing = false; return; }
      // Where the pen was lifted is the stroke's last point. (A pen reports no pressure as it leaves
      // the screen: the stroke keeps the last it had.)
      const c = this.toCanvas(p[0], p[1]), f = this._pressure(e);
      if (!this.shaped) this._moveTool(c[0], c[1], f > 0.01 ? f : this.raw[this.raw.length - 1]?.p ?? 1, this._tilt(e));
      this._end(c[0], c[1]);
      this.penErasing = false;
      return;
    }
    const had = this.fingers.length;
    this.fingers = this.fingers.filter(f => f.id !== e.pointerId);
    if (this.fingers.length === had) return;
    clearTimeout(this.pickTimer);
    if (this.guideGrab >= 0 && !this.fingers.length) { this.guideGrab = -1; return; }
    if (this.pickingNow && !this.fingers.length) {
      this.pickingNow = false;
      const col = this.pickAt ? this.pickColor(this.pickAt[0], this.pickAt[1]) : null;
      if (col !== null && col >>> 24) this.ui.setColor(straight(col), true);
      this.needOver = true; this.animate();
      return;
    }
    if (this.fingers.length) { this._startGesture(); return; }
    // Taps of two, three, four fingers.
    if (!cancelled && performance.now() - this.tapStart < 320 && this.tapTravel < 60) {
      if (this.tapMax === 2) this.undo(); else if (this.tapMax === 3) this.redo(); else if (this.tapMax === 4) this.onFullscreen();
    }
    const q = Math.round(this.angle / 90) * 90;   // a turn near a right angle is made one
    if (Math.abs(this.angle - q) < 5 && this.angle !== q) this.keeping(this.w / 2, this.h / 2, () => { this.angle = q; });
  }

  _startPicking() {
    if (this.fingers.length !== 1 || this.pen !== null) return;
    this.pickingNow = true;
    this.pickAt = this.toCanvas(this.fingers[0].x, this.fingers[0].y);
    this.needOver = true; this.animate();
  }
  _centre() { const n = this.fingers.length; return [this.fingers.reduce((a, f) => a + f.x, 0) / n, this.fingers.reduce((a, f) => a + f.y, 0) / n]; }
  _startGesture() {
    const c = this._centre(), [a, b] = this.fingers;
    this.gAnchor = this.toCanvas(c[0], c[1]);
    this.gZoom = this.zoom; this.gAngle = this.angle;
    if (b) { this.gSpan = Math.hypot(b.x - a.x, b.y - a.y); this.gTurn = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI; }
  }
  _gesture() {
    const c = this._centre(), [a, b] = this.fingers;
    if (!this.gAnchor) return;
    if (b && this.gSpan > 10) {
      this.zoom = clamp(this.gZoom * Math.hypot(b.x - a.x, b.y - a.y) / this.gSpan, 0.02, 32);
      if (this.ui.rotateView) this.angle = this.gAngle + Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI - this.gTurn;
    }
    this.place();
    // The canvas point that was between the fingers stays between them.
    const v = this.toView(this.gAnchor[0], this.gAnchor[1]);
    this.tx += c[0] - v[0]; this.ty += c[1] - v[1];
    this.place();
  }

  undo() {
    if (this.surface || this.jobs) return;
    if (this.lifted) { this.cancelTransform(); return; }
    if (this.doc.canUndo) this.doc.undo();
  }
  redo() { if (!this.surface && !this.lifted && !this.jobs && this.doc.canRedo) this.doc.redo(); }

  toggleEraser() {
    if (this.pen !== null) return;
    if (this.ui.tool === 'erase') this.ui.pickTool(this.toolBefore); else { this.toolBefore = this.ui.tool; this.ui.pickTool('erase'); }
  }

  // -- tools -------------------------------------------------------------------------------------------------

  get tool() { return this.penErasing ? 'erase' : this.ui.picking ? 'eyedropper' : this.ui.tool; }

  _layerOk() {
    const l = this.ui.layer;
    if (l.locked) { this.ui.say('图层已锁定'); return false; }
    if (!l.visible) { this.ui.say('图层已隐藏'); return false; }
    return true;
  }

  /** @param {number} x @param {number} y @param {number} p @param {number} t */
  _begin(x, y, p, t) {
    this.dragStart = [x, y];
    switch (this.tool) {
      case 'erase': if (this.ui.brushId('erase') === STROKE_ERASER) { this._beginStrokeErase(x, y); break; } this._beginBrush(x, y, p, t); break;
      case 'paint': case 'smudge': case 'blur': this._beginBrush(x, y, p, t); break;
      case 'liquify': {
        if (!this._layerOk()) { this.dragStart = null; return; }
        const i = this.ui.layerIndex;
        this.surface = new Surface(this.doc.w, this.doc.h, this.doc.layers[i].tiles);
        this.surfaceLayer = i;
        this.below.clear();
        this.liquify = new Liquify(this.surface, this.ui.liquifyMode, this.ui.liquifySize, this.ui.liquifyStrength, this.ui.selection);
        this.liquify.add(x, y, p);
        this._flush();
        break;
      }
      case 'lassofill': case 'select': this.path = [[x, y]]; break;
      case 'transform': this._grabTransform(x, y); break;
      case 'eyedropper': this.pickAt = [x, y]; this.pickingNow = true; this.needOver = true; this.animate(); break;
    }
  }

  /** @param {number} x @param {number} y @param {number} p @param {number} t */
  _beginBrush(x, y, p, t) {
    if (!this._layerOk()) { this.dragStart = null; return; }
    const ui = this.ui, i = ui.layerIndex, l = this.doc.layers[i], b = ui.brush(this.tool);
    this.surface = new Surface(this.doc.w, this.doc.h, l.tiles);
    this.surfaceLayer = i;
    this.below.clear();
    this.painter = new Painter(this.surface, l.tiles, b, ui.color, ui.symmetryOn ? ui.symmetry : null, ui.selection, l.alphaLock);
    this.recSamples = []; this.recBrush = b; this.recBefore = l.tiles;
    this.snap = ui.rulerOn && ui.ruler ? snapper(ui.ruler, x, y) : null;
    this.raw = []; this.shaped = false; this.lastMove = [x, y];
    this._moveTool(x, y, p, t);
    this._flush();
  }

  /** @param {number} x @param {number} y @param {number} p @param {number} tilt */
  _moveTool(x, y, p, tilt) {
    if (this.strokeErasing) { this._strokeEraseAt(x, y); return; }
    const ui = this.ui, st = this.dragStart;
    switch (this.tool) {
      case 'paint': case 'smudge': case 'blur': case 'erase': {
        if (!this.painter || this.shaped) return;
        if (this.snap) [x, y] = this.snap(x, y);
        const s = { x, y, p, tilt };
        this.raw.push(s); this.recSamples.push(s);
        this.painter.add(s);
        // Held still at the end: a quick shape, a moment later.
        if (ui.quickShape && this.tool === 'paint' && Math.hypot(x - this.lastMove[0], y - this.lastMove[1]) > 3 / this.zoom) {
          this.lastMove = [x, y];
          clearTimeout(this.holdTimer);
          this.holdTimer = window.setTimeout(() => this._quickShape(), 600);
        }
        break;
      }
      case 'liquify': this.liquify?.add(x, y, p); break;
      case 'lassofill': this.path.push([x, y]); this.needOver = true; this.animate(); break;
      case 'select':
        if (!st) return;
        if (ui.selectMode === 'lasso') this.path.push([x, y]);
        else if (ui.selectMode === 'rect') this.path = [st, [x, st[1]], [x, y], [st[0], y], st];
        else if (ui.selectMode === 'ellipse') {
          const cx = (st[0] + x) / 2, cy = (st[1] + y) / 2, rx = Math.abs(x - st[0]) / 2, ry = Math.abs(y - st[1]) / 2;
          this.path = Array.from({ length: 65 }, (_, k) => [cx + Math.cos(2 * Math.PI * k / 64) * rx, cy + Math.sin(2 * Math.PI * k / 64) * ry]);
        }
        this.needOver = true; this.animate();
        break;
      case 'transform': this._dragTransform(x, y); break;
      case 'eyedropper': this.pickAt = [x, y]; this.needOver = true; this.animate(); break;
    }
  }

  /** Show what was painted since the last frame. */
  _flush() { if (!this.surface) return; for (const k of this.surface.takeDirty()) this.dirty.add(k); this.animate(); }

  /** @param {number} x @param {number} y */
  _end(x, y) {
    clearTimeout(this.holdTimer);
    if (this.strokeErasing) { this.strokeErasing = false; this.dragStart = null; return; }
    const ui = this.ui;
    switch (this.tool) {
      case 'paint': case 'smudge': case 'blur': case 'erase': {
        const did = !!this.painter;
        this.painter?.finish();
        this._commit();
        if (did && this.tool === 'paint') ui.rememberColor(ui.color);
        break;
      }
      case 'liquify': this._commit(); break;
      case 'fill': this._bucket(x, y); break;
      case 'lassofill': { const pts = this.path, { w, h: hh } = this.doc; this.path = []; if (pts.length > 2) this._fillCover(() => lassoCover(w, hh, pts)); break; }
      case 'select': {
        const pts = this.path, d = this.dragStart, still = !!d && [...pts, [x, y]].every(p => Math.hypot(p[0] - d[0], p[1] - d[1]) < 4 / this.zoom);   // a lasso may well end where it began
        this.path = [];
        if (ui.selectMode === 'thing') this._thing(x, y);
        else if (ui.selectMode === 'wand') this._wand(x, y);
        else if (still) ui.selection = null;
        else if (pts.length > 2) this._select(PaintSelection.polygon(this.doc.w, this.doc.h, pts));
        break;
      }
      case 'transform': this.grab = -1; break;
      case 'eyedropper': {
        const then = ui.picking, col = this.pickColor(x, y);
        this.pickingNow = false;
        ui.picking = null;
        if (col !== null && col >>> 24) { if (then) then(straight(col)); else ui.setColor(straight(col), true); }
        break;
      }
    }
    this.dragStart = null;
    this.needOver = true; this.animate();
  }

  /** @param {PaintSelection} made */
  _select(made) {
    const cur = this.ui.selection, next = cur && this.ui.selectCombine !== 'replace' ? cur.combine(made, this.ui.selectCombine) : made;
    this.ui.selection = next.empty ? null : next;
  }

  _commit() {
    const s = this.surface, i = this.surfaceLayer, brush = this.recBrush, before = this.recBefore, ui = this.ui, samples = this.recSamples;
    if (!s) return;
    this._drop();
    const l = this.doc.layers[i];
    if (s.changed && l) {
      const after = s.commit();
      this.doc.setLayers(this.doc.layers.map((q, k) => (k === i ? l.with({ tiles: after }) : q)), s.touched());
      if (brush && before && sameTiles(before, l.tiles)) this._record(l.lid, { samples, brush, color: ui.color, symmetry: ui.symmetryOn ? ui.symmetry : null, selection: ui.selection, alphaLock: l.alphaLock, before, after, cost: cost(before, after) });
      this.captureFrame();
    } else { this.below.clear(); this.markAll(); }
  }
  _drop() { this.surface = this.painter = this.liquify = null; this.surfaceLayer = -1; this.recBrush = null; this.recBefore = null; }

  finishStroke() {
    clearTimeout(this.holdTimer);
    if (this.surface) { this.painter?.finish(); this._commit(); }
    if (this.lifted) this.applyTransform(true);   // the painting may be about to close
  }

  cancelStroke() {
    clearTimeout(this.holdTimer);
    this.strokeErasing = false;
    this.path = [];
    const had = this.surface;
    this._drop();
    if (had) { this.below.clear(); this.markAll(); }
    this.needOver = true; this.animate();
  }

  /** The pen held still at the end of a stroke: it becomes the shape it was meant to be. */
  _quickShape() {
    const pt = this.painter, s = this.surface, l = this.doc.layers[this.surfaceLayer], ui = this.ui;
    if (!pt || !s || !l || this.shaped || this.pen === null || this.raw.length < 5) return;
    const fit = fitShape(this.raw);
    if (!fit) return;
    this.shaped = true;
    pt.restart();
    const b = { ...pt.brush, stabilizer: 0 }, redo = new Painter(s, l.tiles, b, ui.color, ui.symmetryOn ? ui.symmetry : null, ui.selection, l.alphaLock);
    for (const q of fit.pts) redo.add(q);
    redo.finish();
    this.recSamples = fit.pts; this.recBrush = b; this.painter = redo;
    this._flush();
    ui.say(/** @type {Record<string, string>} */ ({ line: '直线', circle: '圆', ellipse: '椭圆', rectangle: '矩形', triangle: '三角形' })[fit.kind] ?? '折线');
  }

  // -- the stroke eraser ----------------------------------------------------------------------------------

  /** The strokes that led to `tiles` on a layer, if they were painted here since it was opened: a run holds
   * while each stroke was painted on what the one before it left. @param {string} lid @param {Tiles} tiles */
  _strokesTo(lid, tiles) {
    for (const v of this.logs.get(lid) ?? []) for (let j = v.length - 1; j >= 0; j--) if (sameTiles(v[j].after, tiles)) return v.slice(0, j + 1);
    return null;
  }

  /** @param {string} lid @param {StrokeRec[]} list */
  _pushLog(lid, list) {
    const q = [list.slice(-300), ...(this.logs.get(lid) ?? [])].slice(0, 30);   // older versions are kept for undo and redo
    // Kept within a share of the memory undo may use: old versions go first, then old strokes.
    const held = () => { const seen = new Set(q.flat()); let n = 0; for (const r of seen) n += r.cost; return n; };
    while ((q.length > 1 || q[0].length > 1) && held() > this.doc.undoBudget / 2) { if (q.length > 1) q.pop(); else q[0] = q[0].slice(Math.floor(q[0].length / 2)); }
    this.logs.set(lid, q);
  }
  /** @param {string} lid @param {StrokeRec} r */
  _record(lid, r) { this._pushLog(lid, [...(this._strokesTo(lid, r.before) ?? []), r]); }

  /** @param {number} x @param {number} y */
  _beginStrokeErase(x, y) {
    if (!this._layerOk()) { this.dragStart = null; return; }
    const l = this.ui.layer;
    if (!this._strokesTo(l.lid, l.tiles)?.length) {
      this.ui.say('这一层没有可以整笔擦掉的笔画：笔画橡皮只擦这次打开后、在这一层画的笔画');
      this.dragStart = null;
      return;
    }
    this.strokeErasing = true; this.strokeErased = false; this.lastErase = null;
    this._strokeEraseAt(x, y);
  }

  /** Take away the newest stroke under the eraser (and those it crosses on the way from the last point). @param {number} x @param {number} y */
  _strokeEraseAt(x, y) {
    const r = Math.max(this.ui.brush('erase').size / 2, 10 / this.zoom), from = this.lastErase ?? [x, y];
    this.lastErase = [x, y];
    const n = Math.max(1, Math.floor(Math.hypot(x - from[0], y - from[1]) / r));
    for (let k = 1; k <= n; k++) {
      const l = this.ui.layer, log = this._strokesTo(l.lid, l.tiles), px = from[0] + (x - from[0]) * k / n, py = from[1] + (y - from[1]) * k / n;
      if (!log) return;
      for (let j = log.length - 1; j >= 0; j--) if (this._touches(log[j], px, py, r)) { this._removeStroke(l, log, j); break; }
    }
  }

  /** Whether a stroke changed any pixel within `r` of a point. @param {StrokeRec} s @param {number} x @param {number} y @param {number} r */
  _touches(s, x, y, r) {
    const step = Math.max(1, r / 3), { w, h: hh } = this.doc;
    for (let dy = -r; dy <= r; dy += step) for (let dx = -r; dx <= r; dx += step) {
      const px = Math.floor(x + dx), py = Math.floor(y + dy);
      if (dx * dx + dy * dy > r * r || px < 0 || py < 0 || px >= w || py >= hh) continue;
      const k = tileKey(px >> 8, py >> 8), a = s.after.get(k), b = s.before.get(k);
      if (a === b) continue;
      const i = (py & 255) * TILE + (px & 255);
      if ((a?.px[i] ?? 0) !== (b?.px[i] ?? 0)) return true;
    }
    return false;
  }

  /** @param {Layer} l @param {StrokeRec[]} log @param {number} i */
  _removeStroke(l, log, i) {
    const out = log.slice(0, i);
    let base = log[i].before;
    // The strokes painted after it, painted again on what is left.
    for (const o of log.slice(i + 1)) {
      const s = new Surface(this.doc.w, this.doc.h, base), pt = new Painter(s, base, o.brush, o.color, o.symmetry, o.selection, o.alphaLock);
      for (const q of o.samples) pt.add(q);
      pt.finish();
      const after = s.commit();
      out.push({ ...o, before: base, after, cost: cost(base, after) });
      base = after;
    }
    const next = this.doc.layers.map(q => (q.lid === l.lid ? q.with({ tiles: base }) : q));
    // One stroke of the eraser is one step of undo, however many strokes it takes away.
    if (this.strokeErased) this.doc.replaceLayers(next); else this.doc.setLayers(next);
    this.strokeErased = true;
    this._pushLog(l.lid, out);
  }

  // -- the bucket, the wand ------------------------------------------------------------------------------

  /** @param {number} x @param {number} y */
  _inside(x, y) { return x >= 0 && y >= 0 && x < this.doc.w && y < this.doc.h; }
  /** What a fill or the wand looks at: the whole picture, or the layer alone. */
  _reference() { const { layers, w, h: hh } = this.doc; return this.ui.fillAll ? flatten(layers.filter(l => l.visible), w, hh, 0) : layerPixels(this.ui.layer.tiles, w, hh); }

  /** @param {number} x @param {number} y */
  _bucket(x, y) {
    if (!this._inside(x, y)) return;
    const { w, h: hh } = this.doc, ui = this.ui;
    this._fillCover(() => fillCoverage(fillRegion(this._reference(), w, hh, Math.floor(x), Math.floor(y), ui.fillTolerance, ui.fillGap, ui.fillContiguous), w, hh, ui.fillExpand));
  }

  /** Work out a fill's cover, then lay the colour on the layer. @param {() => Uint8Array} work */
  _fillCover(work) {
    if (!this._layerOk()) return;
    const ui = this.ui, l = ui.layer, color = ui.color, sel = ui.selection, d = this.doc, { w, h: hh } = d;
    ui.background('正在填充…', () => applyFill(w, hh, l.tiles, work(), color, 1, sel, l.alphaLock), ({ tiles, changed }) => {
      if (!changed.size) return;
      d.setLayers(d.layers.map(q => (q.lid === l.lid ? q.with({ tiles }) : q)), changed);
      ui.rememberColor(color);
      this.captureFrame();
    });
  }

  /** Select the whole thing painted under a tap, on the layer painted on. @param {number} x @param {number} y */
  _thing(x, y) {
    const ui = this.ui, { w, h: hh } = this.doc, l = ui.layer;
    ui.background('正在选取…', () => PaintSelection.thing(layerPixels(l.tiles, w, hh), w, hh, Math.floor(x), Math.floor(y), clamp(Math.floor(14 / this.zoom), 2, 200)), made => {
      if (made.empty && (ui.selectCombine === 'replace' || !ui.selection)) ui.say('这一层的这里没有画东西');
      this._select(made);
    });
  }

  /** @param {number} x @param {number} y */
  _wand(x, y) {
    const ui = this.ui, { w, h: hh } = this.doc;
    if (this._inside(x, y)) ui.background('正在选取…', () => PaintSelection.wand(this._reference(), w, hh, Math.floor(x), Math.floor(y), ui.wandTolerance), made => this._select(made));
  }

  /** The colour of the picture at (x, y), premultiplied. @param {number} x @param {number} y */
  pickColor(x, y) {
    if (!this._inside(x, y)) return null;
    const ix = Math.floor(x), iy = Math.floor(y);
    return this.compose(tileKey(ix >> 8, iy >> 8), this.layersShown())[(iy & 255) * TILE + (ix & 255)];
  }

  // -- transform ---------------------------------------------------------------------------------------------

  /** The piece the selection holds, if it was moved here and is still where it was put. @param {Layer} l */
  _movedPiece(l) {
    const sel = this.ui.selection;
    return [...this.moves].reverse().find(m => m.lid === l.lid && m.selAfter === sel && (m.selAfter !== null || m.selected === null) && sameTiles(m.after, l.tiles)) ?? null;
  }

  /** After undo or redo of a move the selection goes where what it selects went. */
  followMoves() {
    for (const m of [...this.moves].reverse()) {
      const t = this.doc.layers.find(l => l.lid === m.lid)?.tiles;
      if (!t) continue;
      if (m.selAfter && this.ui.selection === m.selAfter && sameTiles(t, m.before)) { this.ui.selection = m.selBefore; return; }
      if (m.selBefore && this.ui.selection === m.selBefore && sameTiles(t, m.after)) { this.ui.selection = m.selAfter; return; }
    }
  }

  /** What is selected on a layer, as pixels of the whole canvas, and the layer without it. @param {Layer} l @param {PaintSelection} sel */
  cutOut(l, sel) {
    const { w, h: hh } = this.doc, m = this._movedPiece(l), none = new Uint32Array(w * hh), piece = m ? m.piece : Lifted.of(l.tiles, w, hh, sel);
    if (!piece) return { px: none, rest: l.tiles };
    const map = m ? Homography.between(piece.corners(), m.corners) : Homography.identity();
    return { px: new Lifted(none, piece.px, piece.x0, piece.y0, piece.bw, piece.bh).place(map, w, hh), rest: tilesOf(piece.rest, w, hh, l.tiles) };
  }

  /** Delete what is selected, or what is being transformed, and let go of it. */
  deleteSelected() {
    const d = this.doc, lf = this.lifted;
    if (this.jobs) return;
    if (lf) {
      const l = d.layers[this.liftedIndex];
      this._endTransform();
      this.ui.selection = null;
      if (l) d.setLayers(d.layers.map(q => (q.lid === l.lid ? q.with({ tiles: tilesOf(lf.rest, d.w, d.h, l.tiles) }) : q)));
    } else {
      const sel = this.ui.selection, l = this.ui.layer;
      if (!sel || !this._layerOk()) return;
      const { rest } = this.cutOut(l, sel);
      this.ui.selection = null;
      d.setLayers(d.layers.map(q => (q.lid === l.lid ? q.with({ tiles: rest }) : q)));
    }
    this.captureFrame();
  }

  /** Lift the selection (or the whole layer) to move, scale, turn or distort it. */
  startTransform() {
    if (this.lifted) return true;
    if (this.jobs || !this._layerOk()) return false;
    const i = this.ui.layerIndex, l = this.doc.layers[i], { w, h: hh } = this.doc;
    this.again = this._movedPiece(l);
    const lf = this.again ? this.again.piece : Lifted.of(l.tiles, w, hh, this.ui.selection);
    if (!lf || !lf.px.some(c => c !== 0)) { this.again = null; this.ui.say('这一层没有可变换的内容'); return false; }
    this.lifted = lf; this.liftedIndex = i;
    this.startCorners = this.corners = this.again ? this.again.corners : lf.corners();
    this.override = [i, tilesOf(lf.rest, w, hh, l.tiles)];
    this.lift.width = lf.bw; this.lift.height = lf.bh;
    this.lift.style.opacity = String(l.opacity);
    /** @type {CanvasRenderingContext2D} */ (this.lift.getContext('2d')).putImageData(new ImageData(rgba(lf.px), lf.bw, lf.bh), 0, 0);
    this._placeLifted();
    // All at once, or for a moment it would be seen twice.
    this.markAll();
    this.refresh(1000);
    this.needScreen = this.needOver = true;
    this.ui.transformActive = true;
    this._frame();
    this.ui.redraw();
    return true;
  }

  /** @param {number[]} cs */
  _setCorners(cs) { this.corners = cs; this.redraw(); }
  /** @param {boolean} horizontal */
  flipLifted(horizontal) { const c = this.corners; if (c && !this.jobs) this._setCorners((horizontal ? [2, 3, 0, 1, 6, 7, 4, 5] : [6, 7, 4, 5, 2, 3, 0, 1]).map(i => c[i])); }
  /** @param {number} deg */
  rotateLifted(deg) { if (this.corners && !this.jobs) this._setCorners(turned(this.corners, deg)); }

  applyTransform(wait = false) {
    const lf = this.lifted, cs = this.corners, ui = this.ui, d = this.doc, { w, h: hh } = d;
    if (!lf || !cs || this.jobs) return;
    const l = d.layers[this.liftedIndex], before = this.startCorners ?? cs, selBefore = ui.selection;
    const selected = this.again ? this.again.selected : selBefore;   // the selection as it was when the piece was first lifted
    const still = cs.every((v, i) => Math.abs(before[i] - v) < 1e-3);
    if (wait || still || !l) this._endTransform();
    if (!l || still) return;   // put back where it was
    const map = Homography.between(lf.corners(), cs);
    const work = () => { const sel = selected ? selected.mapped(map) : null; return { tiles: tilesOf(lf.place(map, w, hh), w, hh, l.tiles), sel: sel && !sel.empty ? sel : null }; };
    const done = (/** @type {{tiles: Tiles, sel: PaintSelection|null}} */ { tiles, sel }) => {
      if (!d.layers.some(q => q.lid === l.lid)) return;
      this.moves = [...this.moves, { lid: l.lid, piece: lf, corners: cs, selected, before: l.tiles, after: tiles, selBefore, selAfter: sel }].slice(-6);
      if (ui.selection === selBefore) ui.selection = sel;   // the selection moves with what it selected
      d.setLayers(d.layers.map(q => (q.lid === l.lid ? q.with({ tiles }) : q)));
      this.captureFrame();
    };
    if (wait) { done(work()); return; }
    ui.transformActive = false;   // it stays shown where it is being put until that is done
    ui.background('正在变换…', work, r => { this._endTransform(); done(r); this.refresh(500); this._frame(); });
  }

  cancelTransform() { if (!this.jobs) this._endTransform(); }
  _endTransform() {
    if (!this.lifted && !this.override) return;
    this.lifted = null; this.corners = null; this.startCorners = null; this.again = null; this.override = null; this.liftedIndex = -1;
    this.ui.transformActive = false;
    this.lift.width = this.lift.height = 0;
    this._placeLifted(); this._placeAnts();
    this.markAll();
    this.needOver = true;
    this.ui.changed();
  }

  /** @param {number} x @param {number} y */
  _grabTransform(x, y) {
    this.grab = -1;
    if (this.jobs || !(this.lifted || this.startTransform()) || !this.corners) return;
    const cs = this.corners, v = this.toView(x, y), reach = 26;
    if (this.ui.transformMode === 'free') { const t = this.turnHandle(cs); if (Math.hypot(v[0] - t[0], v[1] - t[1]) < reach) this.grab = 5; }
    if (this.grab < 0) for (let k = 0; k < 4; k++) { const q = this.toView(cs[2 * k], cs[2 * k + 1]); if (Math.hypot(v[0] - q[0], v[1] - q[1]) < reach) { this.grab = k; break; } }
    if (this.grab < 0) this.grab = 4;   // anywhere else moves it
    this.grabFrom = [x, y]; this.cornersFrom = cs;
  }

  /** @param {number} x @param {number} y */
  _dragTransform(x, y) {
    const g = this.grab, cs = this.cornersFrom, from = this.grabFrom;
    if (g < 0 || !this.lifted || this.jobs) return;
    const dx = x - from[0], dy = y - from[1];
    let out = [...cs];
    if (g === 4) out = cs.map((v, i) => v + (i % 2 ? dy : dx));
    else if (g === 5) {
      const cx = (cs[0] + cs[2] + cs[4] + cs[6]) / 4, cy = (cs[1] + cs[3] + cs[5] + cs[7]) / 4;
      let d = (Math.atan2(y - cy, x - cx) - Math.atan2(from[1] - cy, from[0] - cx)) * 180 / Math.PI;
      const q = Math.round(d / 90) * 90;   // snap to whole quarter turns near them
      if (Math.abs(d - q) < 3) d = q;
      out = turned(cs, d);
    } else if (this.ui.transformMode === 'distort') { out[2 * g] += dx; out[2 * g + 1] += dy; } else {
      // Scaled about the opposite corner, keeping its shape.
      const o = (g + 2) % 4, ox = cs[2 * o], oy = cs[2 * o + 1], d0 = Math.hypot(cs[2 * g] - ox, cs[2 * g + 1] - oy), d1 = Math.hypot(cs[2 * g] + dx - ox, cs[2 * g + 1] + dy - oy);
      const k = d0 < 1e-6 ? 1 : Math.max(0.01, d1 / d0);
      out = cs.map((v, i) => (i % 2 ? oy + (v - oy) * k : ox + (v - ox) * k));
    }
    this._setCorners(out);
  }

  /** @param {number[]} cs */
  turnHandle(cs) {
    const v = [0, 1, 2, 3].map(k => this.toView(cs[2 * k], cs[2 * k + 1])), mx = (v[0][0] + v[1][0]) / 2, my = (v[0][1] + v[1][1]) / 2;
    const cx = v.reduce((a, p) => a + p[0], 0) / 4, cy = v.reduce((a, p) => a + p[1], 0) / 4, d = Math.max(1, Math.hypot(mx - cx, my - cy));
    return [mx + (mx - cx) / d * 36, my + (my - cy) / d * 36];
  }

  // -- the symmetry's and the ruler's handles ------------------------------------------------------------

  symmetryTurn() {
    const s = this.ui.symmetry, v = this.toView(s.cx, s.cy), a = (s.angle - 90) * Math.PI / 180;
    // The direction of the axis on the screen, whichever way the canvas is turned or flipped.
    const q = this.toView(s.cx + Math.cos(a) * 100, s.cy + Math.sin(a) * 100), d = Math.max(1e-6, Math.hypot(q[0] - v[0], q[1] - v[1]));
    return [v[0] + (q[0] - v[0]) / d * 70, v[1] + (q[1] - v[1]) / d * 70];
  }

  /** @param {number[]} p */
  _grabGuide(p) {
    const near = (/** @type {number[]} */ q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 28, ui = this.ui;
    this.guideGrab = -1;
    if (ui.editingGuide === 'symmetry') this.guideGrab = near(this.symmetryTurn()) ? 1 : near(this.toView(ui.symmetry.cx, ui.symmetry.cy)) ? 0 : -1;
    else if (ui.editingGuide === 'ruler' && ui.ruler) this.guideGrab = ui.ruler.pts.findIndex(q => near(this.toView(q[0], q[1])));
    return this.guideGrab >= 0;
  }

  /** @param {number[]} p */
  _moveGuide(p) {
    const c = this.toCanvas(p[0], p[1]), ui = this.ui, s = ui.symmetry;
    if (ui.editingGuide === 'symmetry') {
      if (this.guideGrab === 0) ui.symmetry = { ...s, cx: clamp(c[0], 0, this.doc.w), cy: clamp(c[1], 0, this.doc.h) };
      else {
        let a = Math.atan2(c[1] - s.cy, c[0] - s.cx) * 180 / Math.PI + 90;
        const q = Math.round(a / 45) * 45;
        if (Math.abs(a - q) < 4) a = q;
        ui.symmetry = { ...s, angle: (a + 360) % 360 };
      }
    } else if (ui.ruler) ui.ruler = { ...ui.ruler, pts: ui.ruler.pts.map((q, i) => (i === this.guideGrab ? c : q)) };
    this.redraw();
  }

  // -- previews and the recording -----------------------------------------------------------------------------

  /** Show `tiles` for layer `index` in place of its own (a filter being tried); null shows the layer again. @param {number} index @param {Tiles|null} tiles */
  preview(index, tiles) {
    if ((!tiles && !this.override) || this.lifted) return;
    this.override = tiles ? [index, tiles] : null;
    this.markAll();
  }

  /** One frame of the recording: the picture as shown, small, as JPEG. */
  captureFrame() {
    if (!this.ui.record) return;
    setTimeout(() => {
      if (this.frame === -1) return;
      this.refresh(200);
      const { w, h: hh } = this.doc, k = Math.min(1, 720 / Math.max(w, hh)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(hh * k));
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.imageSmoothingQuality = 'medium';
      for (const [key, t] of this.tiles) g.drawImage(t, tileX(key) * TILE * k, tileY(key) * TILE * k, TILE * k + 0.5, TILE * k + 0.5);
      c.toBlob(b => { if (b) { this.doc.addFrame(b); if (!this.ui.busyText) this.ui.changed(); } }, 'image/jpeg', 0.82);
    }, 0);
  }
}

/** What keeping a stroke holds on to: the tiles it changed. @param {Tiles} before @param {Tiles} after */
function cost(before, after) { let n = 0; for (const [k, t] of after) if (before.get(k) !== t) n += TILE_PX * 4; return n; }

/** @param {number[]} cs @param {number} deg */
function turned(cs, deg) {
  const cx = (cs[0] + cs[2] + cs[4] + cs[6]) / 4, cy = (cs[1] + cs[3] + cs[5] + cs[7]) / 4, c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
  return [0, 1, 2, 3].flatMap(k => { const x = cs[2 * k] - cx, y = cs[2 * k + 1] - cy; return [cx + x * c - y * s, cy + x * s + y * c]; });
}

/** @type {HTMLCanvasElement|null} */ let checks = null;
function checker() {
  if (checks) return checks;
  checks = document.createElement('canvas');
  checks.width = checks.height = 16;
  const c = /** @type {CanvasRenderingContext2D} */ (checks.getContext('2d'));
  c.fillStyle = '#fff'; c.fillRect(0, 0, 16, 16);
  c.fillStyle = '#d6d6d6'; c.fillRect(0, 0, 8, 8); c.fillRect(8, 8, 8, 8);
  return checks;
}

/**
 * The edge of a mask as closed outlines (each cell's sides between inside and outside, joined end to
 * end and straight runs merged), so that dashes run along it unbroken.
 * @param {Uint8Array} inside @param {number} w @param {number} h @param {number} sc @returns {number[][][]}
 */
export function outline(inside, w, h, sc) {
  const W = w + 1, a = new Int32Array(W * (h + 1)).fill(-1), b = new Int32Array(W * (h + 1)).fill(-1);
  // Out of every corner go at most two edges, clockwise round the inside cells.
  const edge = (/** @type {number} */ f, /** @type {number} */ t) => { if (a[f] < 0) a[f] = t; else b[f] = t; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!inside[y * w + x]) continue;
    const c = y * W + x;
    if (y === 0 || !inside[(y - 1) * w + x]) edge(c, c + 1);
    if (x === w - 1 || !inside[y * w + x + 1]) edge(c + 1, c + W + 1);
    if (y === h - 1 || !inside[(y + 1) * w + x]) edge(c + W + 1, c + W);
    if (x === 0 || !inside[y * w + x - 1]) edge(c + W, c);
  }
  const out = [], point = (/** @type {number} */ v) => [v % W * sc, Math.floor(v / W) * sc];
  for (let start = 0; start < a.length; start++) {
    while (a[start] >= 0) {
      let at = start, dir = 0;
      const loop = [point(start)];
      while (a[at] >= 0) {
        let to;
        if (b[at] >= 0) { to = b[at]; b[at] = -1; } else { to = a[at]; a[at] = -1; }
        if (to - at !== dir && at !== start) loop.push(point(at));   // a turn
        dir = to - at;
        at = to;
        if (at === start) break;
      }
      out.push(loop);
    }
  }
  return out;
}
