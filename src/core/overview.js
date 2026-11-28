// @ts-check
// Which parts of a whiteboard are written on, for its navigator (B:board_performance.py
// `BoardOverview`). Strokes added at the end of the board are marked one by one; anything else
// (erasing, undo, a sync) counts the board again. Looking at every point of every stroke after
// each one written held up the pen on a big board.
import { densify, union } from './geom.js';
import { boardBox } from './page.js';

/** A cell's key: cells lie within ±2^20 of the first one (a board coarsens long before that). */
export const cellKey = (/** @type {number} */ x, /** @type {number} */ y) => (x + 1048576) * 2097152 + (y + 1048576);
export const cellX = (/** @type {number} */ key) => Math.floor(key / 2097152) - 1048576;
export const cellY = (/** @type {number} */ key) => (key % 2097152) - 1048576;

export class BoardOverview {
  constructor() {
    /** @type {any} */ this.page = null;
    this.rev = 0; this.count = 0; this.appends = 0; this.added = 0;
    /** @type {number[]|null} */ this.bounds = null;
    /** @type {number[]|null} */ this.box = null;   // the board's content, padded (see boardBox)
    this.origin = [0, 0];                         // where cell (0, 0) begins, in page points
    this.cell = 1.0;                              // the side of a cell
    /** @type {Set<number>} */ this.cells = new Set();
  }

  /** Pass on every event of the document. @param {string} kind @param {...any} args */
  changed(kind, ...args) {
    if (kind === 'added' && args[0] === this.page) { this.appends += 1; this.added += args[1].length; }
    else if (kind === 'pages' || (kind === 'dirty' && args[0] === this.page)) this.page = null;
  }

  /** Count the board again from scratch at the next refresh. */
  reset() { this.page = null; }

  /** Bring the cells up to date with the page. @param {any} page */
  refresh(page) {
    // Only appends since last time (each one a change of the page's rev) are taken in as such.
    const incremental = this.page === page && page.rev === this.rev + this.appends && page.items.length === this.count + this.added;
    const items = incremental ? page.items.slice(this.count) : page.items;
    this.appends = this.added = 0;
    if (!incremental) { this.bounds = null; this.cells.clear(); }
    else if (!items.length) return;
    for (const it of items) this.bounds = union(/** @type {any} */ (this.bounds), it.bbox);
    const box = this.box = boardBox(page, this.bounds);
    const target = Math.max((box[2] - box[0]) / 64, (box[3] - box[1]) / 44, 1e-6);
    if (!incremental) { this.origin = [box[0], box[1]]; this.cell = target; }
    else if (target >= this.cell * 2) {
      // The board has grown: coarser cells, each the union of a square of the old ones.
      const factor = 2 ** Math.floor(Math.log2(target / this.cell));
      this.cells = new Set([...this.cells].map(k => cellKey(Math.floor(cellX(k) / factor), Math.floor(cellY(k) / factor))));
      this.cell *= factor;
    }
    for (const it of items) this._mark(it);
    this.page = page; this.rev = page.rev; this.count = page.items.length;
  }

  /** @param {number} v @param {number} o */
  _at(v, o) { return Math.floor((v - o) / this.cell); }

  /** @param {any} it */
  _mark(it) {
    const [ox, oy] = this.origin;
    const [bx0, by0, bx1, by1] = it.bbox;
    const left = this._at(bx0, ox), right = this._at(bx1, ox), top = this._at(by0, oy), bottom = this._at(by1, oy);
    if (left === right && top === bottom) { this.cells.add(cellKey(left, top)); return; }
    if (it.kind === 'i' || it.kind === 't') {
      for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) this.cells.add(cellKey(x, y));
      return;
    }
    const line = it.polyline();
    if (!line || !line.length) return;
    for (const p of line.length > 1 ? densify(line, this.cell * 0.45) : line) this.cells.add(cellKey(this._at(p[0], ox), this._at(p[1], oy)));
  }
}
