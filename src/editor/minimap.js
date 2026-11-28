// @ts-check
// The whiteboard navigator: a small map of where the board is written on, with the part on
// screen marked, the zoom level, and a button that brings all of it into view (B:minimap.py).
import { h, icon } from '../ui/ui.js';
import { union } from '../core/geom.js';
import { BoardOverview, cellX, cellY } from '../core/overview.js';
import { tr } from '../core/i18n.js';

const MAP_W = 216, MAP_H = 150;

export class Minimap {
  /** @param {import('./canvas.js').PageCanvas} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.overview = new BoardOverview();   // which parts of the board are written on
    /** @type {string|null} */ this.ink = null;   // the panel's text colour, looked up once per render
    /** @type {number[]|null} */ this.fit = null;   // [region x0, region y0, scale, offset x, offset y] of the last frame
    this.timer = 0;
    this.map = /** @type {HTMLCanvasElement} */ (h('canvas', { width: MAP_W * 2, height: MAP_H * 2 }));
    this.zoom = h('button', { class: 'flat', title: tr('恢复 100%'), onClick: () => canvas.setZoom(1.0) });
    const fitBtn = h('button', { class: 'flat icon-btn', title: tr('显示全部内容'), style: { width: '46px', flex: 'none' }, onClick: () => canvas.fitContent() }, icon('fit_all'));
    this.el = h('div', { class: 'minimap', hidden: true }, this.map, h('div', { class: 'sep', style: { margin: 0 } }),
      h('div', { class: 'row', style: { gap: 0 } }, this.zoom, h('div', { style: { width: '1px', alignSelf: 'stretch', background: 'color-mix(in srgb, currentColor 10%, transparent)' } }), fitBtn));
    const go = (/** @type {PointerEvent} */ e) => {
      if (!this.fit) return;
      const r = this.map.getBoundingClientRect();
      const [rx0, ry0, s, ox, oy] = this.fit;
      canvas.centerAt(canvas.currentPageIndex(), rx0 + (e.clientX - r.left - ox) / s, ry0 + (e.clientY - r.top - oy) / s);
    };
    this.map.addEventListener('pointerdown', e => { this.map.setPointerCapture(e.pointerId); go(e); });
    this.map.addEventListener('pointermove', e => { if (this.map.hasPointerCapture(e.pointerId)) go(e); });
    canvas.on('view-changed', () => this.refresh());
  }

  refresh() {
    if (this.el.hidden) return;
    this.zoom.textContent = Math.round(this.canvas.zoom * 100) + '%';
    this.draw();
  }

  /** The board was drawn on: update the picture shortly, not on every stroke point.
   * @param {string} kind @param {...any} args the document's event */
  contentChanged(kind, ...args) {
    this.overview.changed(kind, ...args);
    if (!this.el.hidden && !this.timer) this.timer = window.setTimeout(() => { this.timer = 0; this.render(); }, 350);
  }

  /** @param {boolean} board */
  showFor(board) {
    this.el.hidden = !board;
    this.overview = new BoardOverview();
    if (board) { this.render(); this.refresh(); }
  }

  /** Work out which parts of the board are written on; called a moment after it changes. The map
   * does not draw the ink itself, which would be illegible at this size: it marks the occupied
   * areas with small blocks. */
  render() {
    const cv = this.canvas;
    if (!cv.doc) return;
    this.overview.refresh(cv.doc.pages[cv.currentPageIndex()]);
    this.ink = getComputedStyle(this.el).color;
    this.draw();
  }

  draw() {
    const cv = this.canvas;
    const ctx = /** @type {CanvasRenderingContext2D} */ (this.map.getContext('2d'));
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, MAP_W, MAP_H);
    const view = cv.viewBox();
    if (!view) return;
    // The map covers the content and wherever the view currently is.
    const { box, cell, cells } = this.overview;
    let [rx0, ry0, rx1, ry1] = box ? /** @type {number[]} */ (union(/** @type {any} */ (box), /** @type {any} */ (view))) : view;
    const pad = 0.04 * Math.max(rx1 - rx0, ry1 - ry0);
    rx0 -= pad; ry0 -= pad; rx1 += pad; ry1 += pad;
    const s = Math.min(MAP_W / (rx1 - rx0), MAP_H / (ry1 - ry0));
    const ox = (MAP_W - (rx1 - rx0) * s) / 2, oy = (MAP_H - (ry1 - ry0) * s) / 2;
    this.fit = [rx0, ry0, s, ox, oy];
    if (cells.size && box) {
      // In the panel's own text colour, so the blocks show in light and dark themes alike.
      ctx.fillStyle = this.ink ?? getComputedStyle(this.el).color;
      ctx.globalAlpha = 0.55;
      const [bx, by] = this.overview.origin;
      const side = Math.max(cell * s + 0.6, 2.0);   // a little overlap, so neighbours read as one block
      for (const key of cells) ctx.fillRect(ox + (bx + cellX(key) * cell - rx0) * s, oy + (by + cellY(key) * cell - ry0) * s, side, side);
      ctx.globalAlpha = 1;
    }
    const x = ox + (view[0] - rx0) * s, y = oy + (view[1] - ry0) * s, w = (view[2] - view[0]) * s, hh = (view[3] - view[1]) * s;
    ctx.fillStyle = 'rgba(54,133,227,0.22)'; ctx.fillRect(x, y, w, hh);
    ctx.strokeStyle = 'rgba(54,133,227,0.9)'; ctx.lineWidth = 1.2; ctx.strokeRect(x, y, w, hh);
  }
}
