// @ts-check
// The panels of the painting screen (K:paint/PaintPanels.kt): brushes, layers, adjustments, symmetry,
// rulers, reference pictures, colours and the rest, built with the app's own controls.
import { picon } from './picons.js';
import { STROKE_ERASER, clamp, sameTiles } from './model.js';
import { BLENDS, Surface, TEXTURES, argb, layerPixels, rgba, thumbnail } from './raster.js';
import { kindOf, preset } from './brush.js';
import { Painter } from './painter.js';
import { FILTERS, addNoise, applyFilter, balance, blur, curveTable, curves, fromHsv, gray, hsb, invert, parseHex, sharpen, toHex, toHsv } from './filters.js';
import { SYMMETRIES, mapX, mapY, symmetryGuides, symmetryMaps } from './symmetry.js';
import { RULERS, standardRuler } from './guides.js';
import { h, icon } from '../ui/ui.js';
import { select, switchEl } from '../ui/controls.js';
import { swatchIcon, wheelIcon } from '../core/icons.js';
import { decode } from '../platform/image.js';
import { tr, trf } from '../core/i18n.js';

/** @typedef {import('./model.js').PaintUi} Ui */

export const pct = (/** @type {number} */ v) => Math.round(v * 100) + '%';
export const toLog = (/** @type {number} */ v) => Math.log(Math.max(1, v)) / Math.log(1000);
export const fromLog = (/** @type {number} */ t) => clamp(Math.round(Math.exp(t * Math.log(1000))), 1, 1000);
export const PAPERS = ['#FFFFFF', '#F7F1E3', '#FFF8E7', '#E8E8E8', '#2B2B2B', '#000000'];

/** A slider that shows what it stands at. @param {number} value @param {number} lo @param {number} hi @param {(v: number) => string} shown @param {(v: number) => void} set @param {() => void} [done] */
export function sliderPart(value, lo, hi, shown, set, done) {
  const val = h('span', { class: 'val' }, shown(value));
  const input = /** @type {HTMLInputElement} */ (h('input', { type: 'range', min: lo, max: hi, step: (hi - lo) / 400, value: String(clamp(value, lo, hi)),
    onInput: () => { const v = Number(input.value); val.textContent = shown(v); set(v); }, onChange: () => done?.() }));
  return [input, val];
}

/** A label, a slider and what it stands at, on one line. @param {string} label */
export function sliderRow(label, /** @type {number} */ value, /** @type {number} */ lo, /** @type {number} */ hi, /** @type {(v: number) => string} */ shown, /** @type {(v: number) => void} */ set, /** @type {() => void} */ done = () => {}) {
  return h('div', { class: 'pslider' }, h('span', { class: 'lab' }, tr(label)), sliderPart(value, lo, hi, shown, set, done));
}

const heading = (/** @type {string} */ text, /** @type {any[]} */ ...end) => h('div', { class: 'row' }, h('h4', { class: 'grow' }, tr(text)), end);
const small = (/** @type {string} */ text, /** @type {() => void} */ fn, accent = false, disabled = false) => h('button', { class: ['psmall', accent && 'suggested'], disabled, onClick: fn }, tr(text));
const caption = (/** @type {string} */ text) => h('div', { class: 'caption dim' }, text);
/** @param {string|null} title @param {...any} rows */
const card = (title, ...rows) => h('section', { class: 'pcard' }, title && h('h5', null, title), h('div', null, rows));
/** One row of a card: an icon, what it does, and something at its end. @param {string|null} ic @param {string} text @param {(() => void)|null} fn @param {any} [end] */
function row(ic, text, fn, end = null, enabled = true, cls = '') {
  const kids = [ic && picon(ic), h('span', { class: 'grow ellipsis' }, tr(text)), end];
  return fn ? h('button', { class: ['prow', cls], disabled: !enabled, onClick: fn }, kids) : h('div', { class: ['prow', !enabled && 'off', cls] }, kids);
}
/** @param {string} ic @param {string} text @param {boolean} on @param {(on: boolean) => void} set */
function toggle(ic, text, on, set, enabled = true) {
  const s = switchEl(on, set);
  if (!enabled) /** @type {HTMLInputElement} */ (s.querySelector('input')).disabled = true;
  return row(ic, text, null, s, enabled);
}
/** A row that can be the chosen one. @param {boolean} chosen @param {() => void} fn @param {...any} kids */
const pick = (chosen, fn, ...kids) => h('div', { class: ['ppick', chosen && 'on'], role: 'button', tabindex: 0, onClick: fn, onKeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter') fn(); } }, kids);
const tick = () => h('span', { class: 'ptick' }, icon('check_circle', 18));
/** @param {Uint32Array} px @param {number} w @param {number} h0 */
function picture(px, w, h0) {
  const c = /** @type {HTMLCanvasElement} */ (h('canvas', { width: w, height: h0 }));
  /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).putImageData(new ImageData(rgba(px), w, h0), 0, 0);
  return c;
}
export { picture };

// -- brushes ------------------------------------------------------------------------------------------

/** @type {Map<string, HTMLCanvasElement>} */ const strokes = new Map();

/** A short S painted with the brush itself (by the same engine as the canvas), to tell the presets apart. @param {import('./brush.js').Brush} b @param {boolean} dark */
function brushStroke(b, dark) {
  const key = JSON.stringify(b) + dark, hit = strokes.get(key);
  if (hit) return hit;
  const w = 360, hh = 64, s = new Surface(w, hh, new Map()), color = dark ? [1, 1, 1] : [0.12, 0.12, 0.14];
  const draw = (/** @type {any} */ m, /** @type {number} */ n, /** @type {(t: number) => number[]} */ at) => {
    const p = new Painter(s, s.commit(), m, color, null, null, false);
    for (let i = 0; i <= n; i++) { const [x, y, f] = at(i / n); p.add({ x, y, p: f, tilt: 0 }); }
    p.finish();
  };
  const x = (/** @type {number} */ t) => w * (0.05 + 0.9 * t);
  if (b.id === STROKE_ERASER) {
    // Two crossing strokes, one of them taken away whole (left as a faint trace).
    for (const [k, alpha] of [[1, 1], [-1, 0.18]]) draw({ ...preset('gpen'), size: 4, size_pressure: 0, opacity: alpha, stabilizer: 0, taper: 0 }, 60, t => [x(t), hh / 2 + k * Math.sin(t * Math.PI * 2) * hh * 0.28, 1]);
  } else {
    // Every brush shows the mark it makes (an eraser's, a smudge's: the shape of what it takes or moves).
    const m = { ...b, size: clamp(b.size, 5, 24), stabilizer: 0, kind: 'paint', mixing: 0 };
    if (b.kind !== 'paint') m.opacity = Math.max(0.55, b.opacity);
    if (b.kind === 'blur' || b.kind === 'smudge') m.flow = Math.max(0.35, b.flow);
    draw(m, 90, t => [x(t), hh / 2 + Math.sin(t * Math.PI * 2) * hh * 0.22, 0.25 + 0.75 * Math.sin(t * Math.PI)]);
  }
  const c = picture(layerPixels(s.commit(), w, hh), w, hh);
  c.className = 'pstroke';
  if (strokes.size > 200) strokes.clear();
  strokes.set(key, c);
  return c;
}

/** @param {Ui} ui @param {any} st what the panel remembers while it is open */
function brushPanel(ui, st) {
  const t = ui.isBrushTool ? ui.tool : 'paint', b = ui.brush(t), dark = isDark();
  const fin = () => ui.changed();
  const part = (/** @type {string} */ label, /** @type {string} */ k, lo = 0, hi = 1, shown = pct) => sliderRow(label, /** @type {any} */ (b)[k], lo, hi, shown, v => ui.changeBrush({ [k]: v }), fin);
  const flag = (/** @type {string} */ label, /** @type {string} */ k) => h('div', { class: 'row' }, h('span', { class: 'grow' }, tr(label)), switchEl(/** @type {any} */ (b)[k], v => { ui.changeBrush({ [k]: v }); fin(); }));
  const sub = (/** @type {string} */ text) => h('h5', { class: 'psub' }, tr(text));
  const out = [heading(/** @type {Record<string, string>} */ ({ erase: '橡皮擦', smudge: '涂抹工具', blur: '模糊工具' })[t] ?? '笔刷', small('恢复默认', () => ui.resetBrush())),
    h('div', { class: 'plist' }, ui.brushes.filter(p => p.kind === kindOf(t)).map(p => pick(p.id === b.id, () => ui.chooseBrush(p.id, t), h('span', { class: 'bname' }, tr(p.name)), brushStroke(p, dark))))];
  if (b.id === STROKE_ERASER) {
    // The stroke eraser has nothing to set but its size: it takes whole strokes.
    out.push(caption(tr('碰到哪一笔就整笔擦掉，适合擦辅助线。只擦这次打开后、在当前图层画的笔画。')), h('div', { class: 'sep' }), sliderRow('大小', b.size, 2, 80, v => Math.round(v) + ' px', v => ui.setSize(Math.round(v)), fin));
    return out;
  }
  out.push(h('div', { class: 'sep' }), sliderRow('大小', toLog(b.size), 0, 1, v => fromLog(v) + ' px', v => ui.setSize(fromLog(v)), fin), part('不透明度', 'opacity', 0.01), part('硬度', 'hardness'), part('流量', 'flow', 0.01),
    h('button', { class: ['menu-row pmore', st.more && 'open'], onClick: () => { st.more = !st.more; fin(); } }, h('b', { class: 'grow' }, tr('高级设置')), icon('chevron', 16)));
  if (st.more) {
    out.push(sub('笔触'), part('防抖', 'stabilizer'), part('笔锋', 'taper'), part('间距', 'spacing', 0.02), part('最小大小', 'min_size'), part('散布', 'scatter', 0, 2),
      sub('笔尖形状'), part('圆度', 'roundness', 0.1), part('角度', 'angle', 0, 180, v => Math.round(v) + '°'), flag('跟随笔画方向', 'follow_angle'),
      sub('压感与倾斜'), part('压力→大小', 'size_pressure'), part('压力→透明', 'opacity_pressure'), part('倾斜→笔形', 'tilt'), sub('质感'), part('纹理', 'grain'));
    if (b.kind === 'paint') out.push(part('混色', 'mixing'), part('湿边', 'wet_edge'));
    out.push(flag('叠加（不封顶）', 'buildup'));
  }
  return out;
}

const isDark = () => getComputedStyle(document.documentElement).colorScheme.includes('dark');

// -- layers -----------------------------------------------------------------------------------------------

/** A layer's picture, made a moment after it is wanted. @type {WeakMap<object, HTMLCanvasElement>} */
const thumbs = new WeakMap();
/** The last picture of each layer, shown until the new one is made. @type {Map<string, HTMLCanvasElement>} */
let lastThumb = new Map();

/** @param {Ui} ui @param {import('./raster.js').Layer} l */
function layerThumb(ui, l) {
  const box = h('div', { class: 'lthumb' }), d = ui.doc, hit = thumbs.get(l);
  const show = (/** @type {HTMLCanvasElement} */ c) => { const copy = /** @type {HTMLCanvasElement} */ (h('canvas', { width: c.width, height: c.height })); if (c.width) /** @type {CanvasRenderingContext2D} */ (copy.getContext('2d')).drawImage(c, 0, 0); box.replaceChildren(copy); };
  if (hit) { show(hit); return box; }
  const old = lastThumb.get(l.lid);
  if (old) show(old);
  setTimeout(() => {
    if (!box.isConnected || ui.view?.surface) return;
    const t = thumbnail([l.with({ opacity: 1, blend: 'normal', visible: true, clip: false })], d.w, d.h, d.transparent ? argb(255, 255, 255) : d.paperPixel, 104), c = picture(t.px, t.w, t.h);
    thumbs.set(l, c);
    if (lastThumb.size > 100) lastThumb = new Map();
    lastThumb.set(l.lid, c);
    show(c);
  }, 120);
  return box;
}

/** @param {Ui} ui @param {any} st @param {any} act */
function layersPanel(ui, st, act) {
  const layers = ui.doc.layers, i = ui.layerIndex, cur = layers[i], last = layers.length - 1;
  const tool = (/** @type {string} */ ic, /** @type {string} */ label, /** @type {() => void} */ fn, on = true, cls = '') => h('button', { class: ['flat icon-btn', cls], title: tr(label), disabled: !on, onClick: fn }, picon(ic));
  const set = (/** @type {number} */ k, /** @type {any} */ change) => ui.setLayer(k, change);
  return [heading('图层面板', tool('plus', '添加图层', () => ui.addLayer()), tool('duplicate', '复制图层', () => ui.duplicateLayer()), tool('merge', '向下合并', () => ui.mergeDown(), i > 0), tool('trash', '删除图层', () => ui.deleteLayer(), last > 0, 'danger')),
    // The top layer first, as painting apps list them.
    h('div', { class: 'llist' }, [...layers.entries()].reverse().map(([k, l]) => {
      const extra = [l.blend !== 'normal' && tr(/** @type {any} */ (BLENDS.find(b => b[0] === l.blend))[1]), l.opacity < 1 && pct(l.opacity), l.alphaLock && tr('锁定透明'), l.clip && tr('剪贴')].filter(Boolean).join(' · ');
      const button = (/** @type {string} */ ic, /** @type {string} */ label, /** @type {boolean} */ on, /** @type {any} */ change, cls = '') => h('button', { class: ['flat icon-btn', cls, !on && 'faint'], title: tr(label), onClick: (/** @type {Event} */ e) => { e.stopPropagation(); set(k, change); } }, picon(ic, 18));
      return h('div', { class: ['lrow', l.lid === cur.lid && 'on', l.clip && 'clip'], role: 'button', onClick: () => {
        if (l.lid === ui.layer.lid) { const now = performance.now(); if (now - (st.tapped ?? -1e9) < 400) act.renameLayer(); st.tapped = now; return; }
        st.tapped = performance.now();
        if (ui.transformActive) ui.view.applyTransform();
        ui.layerLid = l.lid;
        ui.changed();
      } }, layerThumb(ui, l), h('div', { class: 'grow' }, h('div', { class: 'lname ellipsis' }, l.name), extra && h('div', { class: 'caption dim ellipsis' }, extra)),
      button('lock', '锁定', l.locked, { locked: !l.locked }, l.locked ? 'accent' : ''), button(l.visible ? 'eye' : 'eye_off', '显示', l.visible, { visible: !l.visible }));
    })),
    card(cur.name,
      h('div', { class: 'ppad' }, sliderRow('不透明度', cur.opacity, 0, 1, pct, v => ui.setLayer(ui.layerIndex, { opacity: v }, true), () => ui.changed())),
      row(null, '混合模式', null, select(BLENDS.map(b => ({ label: tr(b[1]), value: b[0] })), cur.blend, v => set(i, { blend: v }))),
      toggle('clip', '剪贴蒙版', cur.clip, v => set(i, { clip: v }), i > 0), toggle('alpha', '锁定透明', cur.alphaLock, v => set(i, { alphaLock: v }))),
    card(null, row('rename', '重命名', () => act.renameLayer()), row('up', '上移', () => ui.moveLayer(1), null, i < last), row('down', '下移', () => ui.moveLayer(-1), null, i > 0), row('select', '选取内容', () => ui.selectContents()),
      row('eraser', '清空图层', () => { if (cur.locked) ui.say('图层已锁定'); else set(i, { tiles: new Map() }); }))];
}

// -- adjustments --------------------------------------------------------------------------------------------

/** @type {Record<string, string>} */
const ABOUT = { blur: '让整个图层（或选区内）一起变柔和，用来虚化背景、柔化阴影。只想模糊一小块，请用工具栏里的模糊笔。', sharpen: '让边缘和细节更清楚。', hsb: '整体改变颜色、鲜艳程度和明暗。', curves: '细调明暗和对比度：拖高变亮，拖低变暗。',
  balance: '让阴影、中间调、高光偏冷或偏暖。', invert: '颜色反转，像底片。', gray: '变成黑白。', noise: '加上细小的颗粒。' };

/** @param {Ui} ui @param {any} st */
function adjustPanel(ui, st) {
  st.kind ??= 'blur'; st.values ??= {};
  const kind = st.kind, v = (/** @type {string} */ k, /** @type {number} */ d) => st.values[k] ?? d, one = (/** @type {number} */ x) => x.toFixed(1);
  const applyBtn = small('应用', () => {
    const { result, basis } = st;
    if (!result || !basis) return;
    if (ui.layer.locked) { ui.say('图层已锁定'); return; }
    ui.view.preview(0, null);
    ui.put(result, basis);
    ui.panel = null;
  }, true, !st.result), compare = small('对比原图', () => { st.original = !st.original; compare.classList.toggle('suggested', st.original); ui.view.preview(ui.layerIndex, st.original ? null : st.result); }, st.original, !st.result);
  // The preview follows the sliders, made a moment after they stop.
  const work = () => {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => {
      if (ui.panel !== 'adjust' || ui.view.lifted) return;
      const l = ui.layer, { w, h: hh } = ui.doc;
      st.result = applyFilter(l.tiles, w, hh, ui.selection, px => {
        switch (kind) {
          case 'blur': return blur(px, w, hh, v('r', 4));
          case 'sharpen': return sharpen(px, w, hh, v('r', 2), v('a', 0.8));
          case 'hsb': return hsb(px, v('h', 0) * 360, v('s', 0), v('b', 0));
          case 'curves': return curves(px, curveTable([[0, 0], [0.25, v('c1', 0.25)], [0.5, v('c2', 0.5)], [0.75, v('c3', 0.75)], [1, 1]]));
          case 'balance': return balance(px, [v('sr', 0), v('sg', 0), v('sb', 0)], [v('mr', 0), v('mg', 0), v('mb', 0)], [v('hr', 0), v('hg', 0), v('hb', 0)]);
          case 'invert': return invert(px);
          case 'gray': return gray(px);
          default: return addNoise(px, w, v('a', 0.1));
        }
      });
      st.basis = l; st.original = false;
      compare.classList.remove('suggested');
      /** @type {HTMLButtonElement} */ (applyBtn).disabled = /** @type {HTMLButtonElement} */ (compare).disabled = false;
      ui.view.preview(ui.layerIndex, st.result);
    }, 160);
  };
  const s = (/** @type {string} */ label, /** @type {string} */ k, /** @type {number} */ d, /** @type {number} */ lo, /** @type {number} */ hi, shown = pct) => sliderRow(label, v(k, d), lo, hi, shown, x => { st.values[k] = x; work(); });
  /** @type {any[]} */ let controls = [];
  if (kind === 'blur') controls = [s('半径', 'r', 4, 0.5, 60, one)];
  else if (kind === 'sharpen') controls = [s('半径', 'r', 2, 0.5, 20, one), s('数量', 'a', 0.8, 0, 3)];
  else if (kind === 'hsb') controls = [s('色相', 'h', 0, -0.5, 0.5, x => Math.round(x * 360) + '°'), s('饱和度', 's', 0, -1, 1), s('亮度', 'b', 0, -1, 1)];
  else if (kind === 'curves') controls = [caption(tr('拖动曲线上的点')), curveEditor(() => [v('c1', 0.25), v('c2', 0.5), v('c3', 0.75)], (i, y) => { st.values['c' + (i + 1)] = y; work(); })];
  else if (kind === 'balance') controls = [['s', '阴影'], ['m', '中间调'], ['h', '高光']].flatMap(([k, name]) => [h('h5', { class: 'psub' }, tr(name)), s('青 ↔ 红', k + 'r', 0, -1, 1), s('品红 ↔ 绿', k + 'g', 0, -1, 1), s('黄 ↔ 蓝', k + 'b', 0, -1, 1)]);
  else if (kind === 'noise') controls = [s('数量', 'a', 0.1, 0, 1)];
  const l = ui.layer;
  if (!st.basis || st.workKind !== kind || st.sel !== ui.selection || st.basis.lid !== l.lid || !sameTiles(st.basis.tiles, l.tiles)) { st.workKind = kind; st.sel = ui.selection; st.basis = l; work(); }
  return [heading('调整', select(FILTERS.map(f => ({ label: tr(f[1]), value: f[0] })), kind, k => { Object.assign(st, { kind: k, values: {}, result: null, original: false }); ui.view.preview(0, null); ui.changed(); })),
    caption(tr(ABOUT[kind])),
    // What it works on, said plainly.
    h('div', { class: 'pnote' }, picon('layers', 16), h('span', null, trf(ui.selection ? '作用于：图层「%s」的选区内' : '作用于：整个图层「%s」', l.name))),
    controls, h('div', { class: 'row' }, compare, h('span', { class: 'grow' }), small('取消', () => { ui.panel = null; }), applyBtn)];
}

/** Three points on the diagonal to drag up and down: shadows, midtones, highlights. @param {() => number[]} ys @param {(i: number, y: number) => void} set */
function curveEditor(ys, set) {
  const W = 320, H = 228, c = /** @type {HTMLCanvasElement} */ (h('canvas', { class: 'pcurve', width: W * 2, height: H * 2 }));
  const draw = () => {
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')), y = ys(), table = curveTable([[0, 0], [0.25, y[0]], [0.5, y[1]], [0.75, y[2]], [1, 1]]), dark = isDark();
    g.setTransform(2, 0, 0, 2, 0, 0);
    g.clearRect(0, 0, W, H);
    g.strokeStyle = dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.1)'; g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 4; i++) { g.moveTo(W * i / 4, 0); g.lineTo(W * i / 4, H); g.moveTo(0, H * i / 4); g.lineTo(W, H * i / 4); }
    g.stroke();
    g.strokeStyle = g.fillStyle = '#3584e4'; g.lineWidth = 2;
    g.beginPath();
    for (let x = 0; x < 256; x++) g.lineTo(W * x / 255, H * (1 - table[x] / 255));
    g.stroke();
    y.forEach((v, i) => { g.beginPath(); g.arc(W * (i + 1) / 4, H * (1 - v), 6, 0, 7); g.fill(); });
  };
  let which = -1;
  drag(c, (x, y, first) => { if (first) which = clamp(Math.round(x * 4) - 1, 0, 2); set(which, clamp(1 - y, 0, 1)); draw(); });
  draw();
  return c;
}

/** Follow a drag over an element, in 0..1 of its width and height. @param {HTMLElement} el @param {(x: number, y: number, first: boolean) => void} fn @param {() => void} [done] */
function drag(el, fn, done) {
  el.style.touchAction = 'none';
  let on = false;
  const at = (/** @type {PointerEvent} */ e, /** @type {boolean} */ first) => { const b = el.getBoundingClientRect(); fn((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height, first); };
  el.addEventListener('pointerdown', e => { e.preventDefault(); on = true; el.setPointerCapture(e.pointerId); at(e, true); });
  el.addEventListener('pointermove', e => { if (on) at(e, false); });
  for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, () => { if (on) { on = false; done?.(); } });
}
export { drag };

// -- symmetry and rulers ---------------------------------------------------------------------------------------

/** A small mark (a hook, so that turned and mirrored copies look different) drawn through a kind of symmetry. @param {string} kind @param {number} count */
function symmetryPicture(kind, count) {
  const S = 40, c = /** @type {HTMLCanvasElement} */ (h('canvas', { class: 'psym', width: 80, height: 80 })), g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  const sym = { kind, cx: 20, cy: 20, angle: 0, count: clamp(count, 2, 8) };
  g.scale(2, 2);
  g.strokeStyle = 'rgba(53,132,228,.5)';
  for (const [a, b, d, e] of symmetryGuides(sym, S)) { g.beginPath(); g.moveTo(a, b); g.lineTo(d, e); g.stroke(); }
  g.strokeStyle = isDark() ? 'rgba(255,255,255,.9)' : 'rgba(0,0,0,.8)'; g.lineWidth = 1.6; g.lineCap = 'round';
  for (const m of symmetryMaps(sym)) {
    g.beginPath();
    for (let i = 0; i <= 12; i++) { const t = i / 12, x = S * (0.58 + 0.16 * t * t), y = S * (0.42 - 0.28 * t + 0.1 * t * t * t); g.lineTo(mapX(m, x, y), mapY(m, x, y)); }
    g.stroke();
  }
  return c;
}

/** @param {Ui} ui */
function symmetryPanel(ui) {
  const s = ui.symmetry, set = (/** @type {any} */ change) => { ui.symmetry = { ...ui.symmetry, ...change }; ui.view.redraw(); };
  return [heading('对称', switchEl(ui.symmetryOn, v => { ui.symmetryOn = v; })),
    h('div', { class: 'plist' }, SYMMETRIES.map(([k, label, note]) => { const on = ui.symmetryOn && s.kind === k; return pick(on, () => { set({ kind: k }); ui.symmetryOn = true; }, symmetryPicture(k, s.count), h('div', { class: 'grow' }, h('div', null, tr(label)), h('div', { class: 'caption dim' }, tr(note))), on && tick()); })),
    (s.kind === 'radial' || s.kind === 'kaleido') && sliderRow('份数', s.count, 2, 16, v => String(Math.round(v)), v => set({ count: Math.round(v) }), () => ui.changed()),
    sliderRow('角度', s.angle, 0, 180, v => Math.round(v) + '°', v => set({ angle: v })),
    h('div', { class: 'row' }, guideButton(ui, 'symmetry', '拖动对称轴'), small('居中', () => { set({ cx: ui.doc.w / 2, cy: ui.doc.h / 2, angle: 0 }); ui.changed(); }))];
}

/** @param {Ui} ui @param {'symmetry'|'ruler'} which @param {string} label */
function guideButton(ui, which, label, enabled = true) {
  const on = ui.editingGuide === which;
  return small(on ? '完成调整' : label, () => {
    if (which === 'symmetry') ui.symmetryOn = true; else ui.rulerOn = true;
    ui.panel = null;   // with the panel gone the handles can be reached
    ui.editingGuide = on ? null : which;
  }, on, !enabled);
}

/** @param {Ui} ui */
function rulerPanel(ui) {
  const r = ui.ruler, isOn = (/** @type {string} */ k) => ui.rulerOn && r && (k.startsWith('perspective') ? r.kind === 'perspective' && k.endsWith(String(r.pts.length)) : r.kind === k);
  return [heading('尺规', switchEl(ui.rulerOn, v => { if (v && !ui.ruler) ui.ruler = standardRuler('line', ui.doc.w, ui.doc.h); ui.rulerOn = v; })), caption(tr('打开后笔画会贴着尺子画')),
    card(null, RULERS.map(([k, label]) => row(null, label, () => { ui.ruler = standardRuler(k, ui.doc.w, ui.doc.h); ui.rulerOn = true; }, isOn(k) && tick()))), guideButton(ui, 'ruler', '拖动尺子的控制点', !!r)];
}

// -- reference pictures --------------------------------------------------------------------------------------------

/** @type {WeakMap<Blob, Promise<ImageBitmap>>} */ const bitmaps = new WeakMap();
/** A reference picture, decoded once. @param {Blob} b */
export function refBitmap(b) { let p = bitmaps.get(b); if (!p) { p = decode(b); bitmaps.set(b, p); } return p; }

/** @param {Ui} ui @param {any} st @param {any} act */
function refPanel(ui, st, act) {
  const refs = ui.doc.refs;
  return [heading('参考图', small('添加图片', () => act.addRef())), !refs.length && caption(tr('参考图浮在画面上方，可以拖动、缩放，也可以从中取色。参考图随画作保存，但不会被导出。')),
    h('div', { class: 'row' }, h('span', { class: 'grow' }, tr('显示参考窗口')), switchEl(ui.showRef, v => { ui.showRef = v; ui.changed(); })),
    h('div', { class: 'plist' }, refs.map((r, i) => {
      const c = /** @type {HTMLCanvasElement} */ (h('canvas', { class: 'pref', width: 128, height: 96 }));
      refBitmap(r.data).then(b => { const k = Math.max(128 / b.width, 96 / b.height); c.getContext('2d')?.drawImage(b, (128 - b.width * k) / 2, (96 - b.height * k) / 2, b.width * k, b.height * k); }).catch(() => {});
      return pick(i === ui.refIndex, () => { ui.refIndex = i; ui.showRef = true; ui.changed(); }, c, h('span', { class: 'grow' }, tr('参考图') + ' ' + (i + 1)),
        h('button', { class: 'flat icon-btn danger', title: tr('删除'), onClick: (/** @type {Event} */ e) => { e.stopPropagation(); ui.refIndex = 0; ui.doc.removeRef(r); } }, picon('trash', 18)));
    }))];
}

// -- the canvas and the rest ------------------------------------------------------------------------------------------

/** A round of paper colour. @param {string} hex @param {boolean} on @param {() => void} fn */
export const paperDot = (hex, on, fn) => h('button', { class: ['pdot', on && 'on'], style: { background: hex }, title: hex, onClick: fn });

/** @param {Ui} ui @param {any} st @param {any} act */
function morePanel(ui, st, act) {
  const d = ui.doc, v = ui.view, n = d.frames.length;
  const keep = (/** @type {string} */ name) => (/** @type {any} */ x) => ui.keep(name, x);
  return [card(tr('画布'), row('canvas', '画布大小', () => act.canvasSize(), h('span', { class: 'caption dim' }, `${d.w} × ${d.h}`)), row('flip', '水平翻转画布', () => ui.flipCanvas(true)), row('flipv', '垂直翻转画布', () => ui.flipCanvas(false)),
    toggle('alpha', '透明背景', d.transparent, t => d.setCanvas({ transparent: t }))),
  !d.transparent && card(tr('纸张'), h('div', { class: 'ppad col' }, h('div', { class: 'row' }, PAPERS.map(x => paperDot(x, toHex(d.bg) === x, () => d.setCanvas({ bg: /** @type {number[]} */ (parseHex(x)) })))),
    select(TEXTURES.map(t => ({ label: tr(t[1]), value: t[0] })), d.paper, p => d.setCanvas({ paper: p })))),
  card(tr('视图'), row('fit_all', '适合屏幕', () => v.fit()), row('search', '实际大小（100%）', () => v.actualSize()), row('flip', '镜像视图', () => v.flip()), row('expand', '全屏', () => act.fullscreen())),
  card(tr('缩时录像'), toggle('film', '录制绘画过程', ui.record, keep('record')), row('play', '播放', () => act.timelapse(), h('span', { class: 'caption dim' }, trf('%d 帧', n)), n > 0), row('export', '导出视频', () => act.export('mp4'), null, n > 1),
    row('trash', '清除录像', () => { d.frames = []; d.touch(); }, null, n > 0)),
  card(tr('输入'), toggle('hand', '手指也能使用工具（没有笔时打开）', ui.fingerPaint, keep('fingerPaint')), toggle('shapes', '画完按住，变成规整图形', ui.quickShape, keep('quickShape')), toggle('rotate_cw', '双指旋转画布', ui.rotateView, keep('rotateView')),
    h('div', { class: 'ppad' }, sliderRow('压感曲线', ui.pressureCurve, 0.3, 3, x => x.toFixed(1), keep('pressureCurve')))),
  caption(tr('两指点按撤销，三指点按重做，四指点按全屏；手指长按取色。'))];
}

// -- colours --------------------------------------------------------------------------------------------------------------

const PALETTE = [[0, 0, 0], [0.37, 0.37, 0.37], [0.6, 0.6, 0.6], [0.82, 0.82, 0.82], [1, 1, 1], [1.0, 0.1, 0.1], [0.53, 0.18, 0.57], [0.95, 0.33, 0.33], [1.0, 0.6, 0.6], [0.97, 0.58, 0.11],
  [0.04, 0.47, 1.0], [0.05, 0.29, 0.56], [0.03, 0.62, 0.36], [0.49, 0.76, 0.22], [1.0, 1.0, 0.5]];

/** The notebook's colour panel for the painting: its palette, a colour of one's own, the colours lately used and the eyedropper.
 * @param {Ui} ui @param {boolean} add @param {() => void} close @param {() => void} place */
export function palette(ui, add, close, place) {
  const box = h('div', { class: 'col ppalette' });
  let custom = false, mine = [0, 0, 0];
  const choose = (/** @type {number[]} */ c) => { if (add) ui.addSlot([...c]); else ui.setColor([...c]); close(); };
  const cell = (/** @type {number[]} */ c, /** @type {number} */ size, on = false) => h('button', { class: ['flat swatch', on && 'checked'], title: toHex(c), onClick: () => choose(c) }, sized(swatchIcon(c, false, size), size));
  const draw = () => {
    box.replaceChildren(...[h('h4', null, tr(add ? '添加颜色' : '颜色')),
      h('div', { class: 'pgrid' }, PALETTE.map(c => cell(c, 26, !add && ui.near(ui.color, c, 0.02))),
        h('button', { class: ['flat swatch', custom && 'checked'], title: tr('自定义颜色'), onClick: () => { mine = add ? [0.2, 0.4, 0.8] : ui.color; custom = !custom; draw(); place(); } }, sized(wheelIcon(26), 26))),
      custom && colorField(mine, c => { mine = c; if (!add) ui.setColor(c); }),
      custom && add && h('button', { class: 'suggested', onClick: () => choose(mine) }, tr('添加')),
      !custom && ui.recent.length > 0 && caption(tr('最近使用')),
      !custom && ui.recent.length > 0 && h('div', { class: 'pgrid' }, ui.recent.slice(0, 10).map(c => cell(c, 24))),
      h('div', { class: 'sep' }),
      h('button', { class: 'menu-row', onClick: () => { close(); ui.panel = null; ui.picking = c => { if (add) ui.addSlot(c); else ui.setColor(c, true); }; } }, picon('pipette'), h('span', null, tr('从画面取色'))),
      !add && ui.colorSlots.length > 1 && h('button', { class: 'menu-row danger', onClick: () => { ui.removeSlot(); close(); } }, tr('删除此颜色'))].filter(x => x instanceof Node));
  };
  draw();
  return box;
}

/** @param {SVGElement} el @param {number} px */
export function sized(el, px) { el.style.width = el.style.height = px + 'px'; return el; }

/** A colour of one's own: a square of saturation and value, the hues under it, and the colour as it is written. @param {number[]} color @param {(c: number[]) => void} set */
function colorField(color, set) {
  let hsv = toHsv(color[0], color[1], color[2]);   // kept apart: the hue of a grey cannot be read back
  const knob = h('i'), square = h('div', { class: 'cf-square' }, knob), hueKnob = h('i'), hue = h('div', { class: 'cf-hue' }, hueKnob), chip = h('span', { class: 'cf-chip' });
  const text = /** @type {HTMLInputElement} */ (h('input', { type: 'text', maxlength: 7, spellcheck: 'false', 'aria-label': '#RRGGBB', onInput: () => { const c = parseHex(text.value); if (c) { hsv = toHsv(c[0], c[1], c[2]); show(); set(c); } } }));
  const now = () => fromHsv(hsv[0], hsv[1], hsv[2]);
  const show = () => {
    square.style.backgroundColor = toHex(fromHsv(hsv[0], 1, 1));
    knob.style.left = hsv[1] * 100 + '%'; knob.style.top = (1 - hsv[2]) * 100 + '%';
    hueKnob.style.left = `calc(12px + ${hsv[0] / 360} * (100% - 24px))`;
    chip.style.background = toHex(now());
    if (document.activeElement !== text) text.value = toHex(now());
  };
  const changed = () => { text.blur(); show(); set(now()); };
  drag(square, (x, y) => { hsv = [hsv[0], clamp(x, 0, 1), clamp(1 - y, 0, 1)]; changed(); });
  drag(hue, x => { const w = hue.clientWidth; hsv = [clamp((x * w - 12) / (w - 24), 0, 0.999) * 360, hsv[1], hsv[2]]; changed(); });
  text.value = toHex(now());
  show();
  return h('div', { class: 'col' }, square, hue, h('div', { class: 'row' }, chip, text));
}

/** @type {Record<string, (ui: Ui, st: any, act: any) => any[]>} */
export const PANELS = { brush: brushPanel, layers: layersPanel, adjust: adjustPanel, symmetry: symmetryPanel, ruler: rulerPanel, ref: refPanel, more: morePanel };
