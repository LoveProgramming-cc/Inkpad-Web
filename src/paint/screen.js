// @ts-check
// The painting screen: the editor's blue header and floating pills round a canvas of pixels
// (K:paint/PaintScreen.kt). To the rest of the app it is an editor like the notebooks' one.
import { PaintDocument } from './document.js';
import { PaintSession } from './session.js';
import { PaintView } from './view.js';
import { PaintUi, TOOLS, STROKE_ERASER, clamp } from './model.js';
import { PANELS, drag, fromLog, palette, pct, refBitmap, sized, sliderPart, sliderRow, toLog } from './panels.js';
import { canvasDialog, timelapseDialog } from './dialogs.js';
import { picon, toolIcon } from './picons.js';
import { PaintSelection } from './selection.js';
import { LIQUIFY } from './transform.js';
import { h, icon } from '../ui/ui.js';
import { menuPopover, openPopover } from '../ui/popover.js';
import { select } from '../ui/controls.js';
import { askText } from '../ui/dialog.js';
import { toast } from '../ui/toast.js';
import { swatchIcon, weightIcon } from '../core/icons.js';
import { pickFiles, saveBlob } from '../platform/files.js';
import { toPng } from '../platform/image.js';
import { tr, trf } from '../core/i18n.js';

/** Open a painting. @param {any} app @param {string} path @param {{blob: Blob, sign: string}} file */
export async function openPainting(app, path, file) {
  let doc;
  try { doc = await PaintDocument.load(file.blob, { path, sign: file.sign, vfs: app.vfs }); } catch (e) { throw new Error(tr('无法打开绘画') + ': ' + ((/** @type {any} */ (e)).message || e)); }
  app.editor = new PaintEditor(app, doc);
  await app.editor.start();
}

export class PaintEditor {
  /** @param {any} app @param {PaintDocument} doc */
  constructor(app, doc) {
    this.app = app;
    this.doc = doc;
    doc.undoBudget = clamp((/** @type {any} */ (navigator).deviceMemory ?? 4) * 100, 256, 800) * 1048576;   // undo keeps what strokes replaced
    this.ui = new PaintUi(app, doc);
    this.view = this.ui.view = new PaintView(this.ui);
    this.session = new PaintSession(/** @type {any} */ (doc), { busy: () => this.view.busy, vfs: app.vfs, onEdit: () => app.scheduler?.edited?.(doc), onError: e => toast(trf('自动保存失败：%s', (/** @type {any} */ (e)).message || e)) });
    /** What the sync and the settings ask of an editor's canvas. */
    const view = this.view, refresh = () => this.refresh();
    this.canvas = { get op() { return view.busy ? true : null; }, themeChanged: () => refresh() };
    /** @type {string|null} */ this.shown = null;
    /** @type {any} */ this.panelState = {};
    this.later = 0; this.sliding = false; this.leaving = false;
    this.build();
  }

  syncCanvas() { this.refresh(); }
  updateTitle() { this.titleLabel.textContent = this.title; document.title = this.title + ' — Inkpad'; }
  get title() { const p = this.doc.path || '', b = p.slice(p.lastIndexOf('/') + 1), i = b.lastIndexOf('.'); return i > 0 ? b.slice(0, i) : b; }

  build() {
    const ui = this.ui, v = this.view;
    this.titleLabel = h('span', { class: 'ellipsis' });
    const btn = (/** @type {string} */ ic, /** @type {string} */ tip, /** @type {(e: MouseEvent) => void} */ fn, cls = 'icon-btn') => h('button', { class: cls, title: tr(tip), onClick: fn }, picon(ic));
    const target = (/** @type {Event} */ e) => /** @type {Element} */ (e.currentTarget);
    this.toolButtons = /** @type {Record<string, HTMLElement>} */ ({});
    this.panelButtons = /** @type {Record<string, HTMLElement>} */ ({});
    const group = h('div', { class: 'toolgroup' });
    for (const [t, tip] of TOOLS) group.append(this.toolButtons[t] = btn(toolIcon(t), tip, () => ui.pickTool(t), 'tool'));
    const panel = (/** @type {string} */ p, /** @type {string} */ ic, /** @type {string} */ tip) => (this.panelButtons[p] = btn(ic, tip, () => ui.toggle(p), 'side icon-btn'));
    const exportBtn = btn('share', '导出', e => this.exportMenu(target(e)));
    const guides = h('div', { class: 'header-scroll guides' }, panel('symmetry', 'symmetry', '对称'), panel('ruler', 'ruler', '尺规'), panel('ref', 'image', '参考图'));
    this.header = h('div', { class: 'gn-header paint-header' }, btn('home', '文稿库', () => this.goHome()),
      h('button', { class: 'title-btn', title: tr('绘画版'), onClick: e => this.titleMenu(target(e)) }, this.titleLabel, icon('chevron', 14)), h('div', { class: 'sepv' }),
      h('div', { class: 'grow' }), h('div', { class: 'header-scroll tools' }, group, guides), h('div', { class: 'grow' }), h('div', { class: 'sepv' }), panel('layers', 'layers', '图层面板'), panel('adjust', 'adjust', '调整'), exportBtn, panel('more', 'more', '更多'));

    this.undoBtn = h('button', { class: 'flat icon-btn', title: tr('撤销 (Ctrl+Z)'), onClick: () => v.undo() }, icon('undo'));
    this.redoBtn = h('button', { class: 'flat icon-btn', title: tr('重做 (Ctrl+Shift+Z)'), onClick: () => v.redo() }, icon('redo'));
    this.history = h('div', { class: 'pill float undo-pill' }, this.undoBtn, this.redoBtn);
    this.optsEl = h('div', { class: 'pill' });
    this.options = h('div', { class: 'options paint-options' }, this.optsEl);
    this.pickHint = h('div', { class: 'pill float paint-hint' }, picon('pipette', 18), h('span', null, tr('点按画面上的颜色')), h('button', { class: 'ptext', onClick: () => { ui.picking = null; } }, tr('取消')));
    this.selbar = h('div', { class: 'pill float paint-selbar' });
    this.panelEl = h('div', { class: 'paint-panel' });
    this.leave = h('div', { class: 'pill float undo-pill' }, h('button', { title: tr('退出全屏'), onClick: () => this.setFullscreen(false) }, picon('expand')));
    this.busy = h('div', { class: 'status paint-busy' });
    this.refEl = this.buildRef();
    this.center = h('div', { class: 'editor-center' }, v.el, this.refEl, this.history, this.options, this.pickHint, this.selbar, this.panelEl, this.leave, this.busy);
    this.root = h('div', { class: 'editor paint-editor' }, this.header, h('div', { class: 'editor-body' }, this.center));
    ui.onChange = () => this.refreshSoon();
    v.onBox = () => this.placeSelbar();
    v.onFullscreen = () => this.setFullscreen(!ui.fullscreen);
    // While a slider is being moved nothing is rebuilt under the finger.
    this.root.addEventListener('pointerdown', e => { if (/** @type {HTMLElement} */ (e.target).matches('input[type=range]')) this.sliding = true; });
    this._slid = () => { if (this.sliding) { this.sliding = false; this.refreshSoon(); } };
    this._keys = (/** @type {KeyboardEvent} */ e) => this.onKey(e);
    this._keyUp = (/** @type {KeyboardEvent} */ e) => { if (e.key === ' ') { v.space = false; v.el.classList.remove('panning'); } };
    // The options can be slid with the mouse wheel where they do not fit.
    this.optsEl.addEventListener('wheel', e => { if (!e.deltaX) this.optsEl.scrollLeft += e.deltaY; }, { passive: true });
  }

  async start() {
    const app = this.app;
    app.library.el.hidden = true;
    document.getElementById('app')?.append(this.root);
    this.updateTitle();
    this.view.resized();
    this._off = this.doc.listen(() => this.refreshSoon());
    addEventListener('keydown', this._keys);
    addEventListener('keyup', this._keyUp);
    for (const t of ['pointerup', 'pointercancel']) addEventListener(t, this._slid);
    this._unload = (/** @type {BeforeUnloadEvent} */ e) => { if (this.doc.modified) { e.preventDefault(); e.returnValue = ''; } };
    addEventListener('beforeunload', this._unload);
    this._hidden = () => { if (document.visibilityState === 'hidden') this.session.save(); };
    document.addEventListener('visibilitychange', this._hidden);
    this.refresh();
    this.view.el.focus();
    app.scheduler?.opened?.(this);
  }

  /** Save and go back to the library. */
  async goHome() {
    const app = this.app;
    if (this.leaving) return;
    this.leaving = true;
    for (let n = 0; n < 600 && this.view.jobs; n++) await new Promise(r => setTimeout(r, 50));   // a fill or a transform being worked out
    this.ui.panel = null;
    this.view.finishStroke();
    await new Promise(r => setTimeout(r, 0));   // the recording's last frame
    try { await this.session.close(); } catch (e) { this.leaving = false; app.reportError(tr('保存失败'), e); return; }
    removeEventListener('keydown', this._keys);
    removeEventListener('keyup', this._keyUp);
    for (const t of ['pointerup', 'pointercancel']) removeEventListener(t, this._slid);
    if (this._unload) removeEventListener('beforeunload', this._unload);
    if (this._hidden) document.removeEventListener('visibilitychange', this._hidden);
    this._off?.();
    clearTimeout(this.later);
    this.later = -1;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    this.view.release();
    this.root.remove();
    app.editor = null;
    document.title = 'Inkpad';
    app.library.el.hidden = false;
    await app.library.refresh();
    app.scheduler?.closed?.();
  }

  /** A picture dropped on the window becomes a reference. @param {Blob} file */
  async addPicture(file) {
    try {
      const plain = file.type === 'image/png' || file.type === 'image/jpeg';   // other devices cannot read the rest
      const blob = plain ? new Blob([await file.arrayBuffer()], { type: file.type }) : (await toPng(file)).png;
      await refBitmap(blob);
      this.doc.addRef(blob);
      this.ui.refIndex = this.doc.refs.length - 1;
      this.ui.showRef = true;
      this.ui.changed();
    } catch { toast(tr('无法读取图片')); }
  }

  // -- keeping what is shown up to date ----------------------------------------------------------------

  refreshSoon() { if (!this.later) this.later = window.setTimeout(() => { this.later = 0; this.refresh(); }, 0); }

  refresh() {
    const ui = this.ui, v = this.view, d = this.doc, full = ui.fullscreen;
    for (const [t, b] of Object.entries(this.toolButtons)) b.setAttribute('aria-pressed', String(ui.tool === t));
    for (const [p, b] of Object.entries(this.panelButtons)) b.setAttribute('aria-pressed', String(ui.panel === p || (p === 'symmetry' && ui.symmetryOn) || (p === 'ruler' && ui.rulerOn) || (p === 'ref' && ui.showRef)));
    this.header.hidden = this.history.hidden = this.options.hidden = full;
    this.leave.hidden = !full;
    /** @type {HTMLButtonElement} */ (this.undoBtn).disabled = !d.canUndo && !ui.transformActive;
    /** @type {HTMLButtonElement} */ (this.redoBtn).disabled = !d.canRedo;
    this.pickHint.hidden = !ui.picking || full;
    this.busy.hidden = !ui.busyText;
    this.busy.textContent = ui.busyText;
    v.el.classList.toggle('moves', ui.tool === 'transform');
    if (this.sliding) return;
    // Rebuilt only if it would come out different: a button being pressed must not be taken away.
    const opts = this.optionsKey();
    if (opts !== this._opts) { this._opts = opts; this.rebuildOptions(); }
    this.showPanel(full ? null : ui.panel);
    this.placeSelbar();
    this.showRef();
  }

  optionsKey() {
    const u = this.ui;
    return JSON.stringify([u.tool, u.isBrushTool && [u.brush(), u.sizes(), u.sizeSlot()], u.color, u.colorSlots, u.colorSlot, u.fillTolerance, u.fillGap, u.fillExpand, u.fillAll, u.fillContiguous, u.selectMode, u.selectCombine, u.wandTolerance, !!u.selection, u.transformMode, u.liquifyMode, u.liquifySize, u.liquifyStrength]);
  }

  /** @param {string|null} p */
  showPanel(p) {
    const el = this.panelEl;
    el.hidden = !p;
    if (p !== this.shown) { clearTimeout(this.panelState.timer); this.panelState = {}; this.shown = p; el.scrollTop = 0; }
    if (!p) { el.replaceChildren(); return; }
    el.className = 'paint-panel ' + p;
    const top = el.scrollTop;
    el.replaceChildren(h('div', { class: 'col' }, PANELS[p](this.ui, this.panelState, this.actions)));
    el.scrollTop = top;
  }

  get actions() {
    const ui = this.ui;
    return {
      renameLayer: async () => { const l = ui.layer, name = await askText(tr('图层名称'), { value: l.name, label: '' }); const i = this.doc.layers.findIndex(q => q.lid === l.lid); if (name?.trim() && i >= 0) ui.setLayer(i, { name: name.trim() }); },
      addRef: async () => { for (const f of await pickFiles({ accept: 'image/*', multiple: true })) await this.addPicture(f); },
      canvasSize: () => { ui.panel = null; canvasDialog(ui); },
      timelapse: () => { ui.panel = null; timelapseDialog(ui, () => this.export('mp4')); },
      export: (/** @type {'mp4'} */ k) => this.export(k),
      fullscreen: () => this.setFullscreen(true),
    };
  }

  /** @param {boolean} on */
  setFullscreen(on) {
    this.ui.panel = null;
    this.ui.fullscreen = on;
    if (on) document.documentElement.requestFullscreen?.().catch(() => {}); else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    this.refresh();
  }

  // -- the options: what the tool in hand is set to ----------------------------------------------------------

  rebuildOptions() {
    const ui = this.ui, v = this.view, o = this.optsEl, at = o.scrollLeft, wide = innerWidth >= 1000;
    /** @type {any[]} */ const out = [];
    const sep = () => out.push(h('div', { class: 'sep' }));
    const note = (/** @type {string} */ text) => { if (wide) { out.push(h('label', { class: 'pnotel' }, tr(text))); sep(); } };
    const fin = () => ui.changed();
    const slide = (/** @type {string} */ label, /** @type {number} */ value, /** @type {number} */ lo, /** @type {number} */ hi, /** @type {(v: number) => string} */ shown, /** @type {number} */ width, /** @type {(v: number) => void} */ set) => {
      const s = h('span', { class: 'poslider' }, h('span', { class: 'lab' }, tr(label)), sliderPart(value, lo, hi, shown, set, fin));
      /** @type {HTMLElement} */ (s.querySelector('input')).style.width = width + 'px';
      out.push(s);
    };
    const text = (/** @type {string|null} */ ic, /** @type {string} */ label, /** @type {() => void} */ fn, cls = '', on = false) => out.push(h('button', { class: ['ptext', cls], 'aria-pressed': String(on), onClick: fn }, ic && picon(ic, 18), h('span', null, tr(label))));
    const iconBtn = (/** @type {string} */ ic, /** @type {string} */ label, /** @type {() => void} */ fn, /** @type {boolean} */ on = false) => out.push(h('button', { title: tr(label), 'aria-pressed': String(on), onClick: fn }, picon(ic)));
    const drop = (/** @type {{label: string, value: any}[]} */ list, /** @type {any} */ value, /** @type {(v: any) => void} */ set) => out.push(select(list.map(e => ({ ...e, label: tr(e.label) })), value, x => { set(x); fin(); }));
    const b = ui.brush();
    const done = () => { ui.tool = ui.selection ? 'select' : 'paint'; };
    switch (ui.tool) {
      case 'paint': case 'smudge': case 'blur': case 'erase':
        out.push(h('button', { class: 'drop', title: tr('笔刷'), onClick: () => ui.toggle('brush') }, picon(toolIcon(ui.tool)), h('span', null, tr(b.name)), icon('chevron', 14)));
        sep(); this.sizes(out);
        if (b.id !== STROKE_ERASER) { sep(); slide('不透明度', b.opacity, 0.01, 1, pct, 90, x => ui.changeBrush({ opacity: x })); }
        if (ui.tool === 'paint') { sep(); this.colors(out); }
        break;
      case 'fill':
        slide('容差', ui.fillTolerance, 0, 0.6, pct, 70, x => ui.keep('fillTolerance', x));
        slide('闭合间隙', ui.fillGap, 0, 20, x => Math.round(x) + ' px', 64, x => ui.keep('fillGap', Math.round(x)));
        slide('扩展', ui.fillExpand, 0, 8, x => Math.round(x) + ' px', 54, x => ui.keep('fillExpand', Math.round(x)));
        sep();
        drop([{ label: '参考所有图层', value: true }, { label: '仅当前图层', value: false }], ui.fillAll, x => ui.keep('fillAll', x));
        drop([{ label: '连续', value: true }, { label: '全部同色', value: false }], ui.fillContiguous, x => ui.keep('fillContiguous', x));
        sep(); this.colors(out);
        break;
      case 'lassofill': note('圈出一块区域，松开笔即用当前颜色填满'); this.colors(out); break;
      case 'select':
        for (const [m, ic, label] of [['thing', 'thing', '选中整个对象'], ['lasso', 'lasso', '套索'], ['rect', 'lasso_rect', '矩形'], ['ellipse', 'shape_ellipse', '椭圆'], ['wand', 'wand', '魔棒']]) iconBtn(ic, label, () => { ui.selectMode = m; fin(); }, ui.selectMode === m);
        sep();
        drop([{ label: '新选区', value: 'replace' }, { label: '加选', value: 'add' }, { label: '减选', value: 'subtract' }], ui.selectCombine, x => { ui.selectCombine = x; });
        if (ui.selectMode === 'wand') slide('容差', ui.wandTolerance, 0, 0.6, pct, 80, x => { ui.wandTolerance = x; });
        sep();
        note(/** @type {Record<string, string>} */ ({ thing: '用笔点一下画好的东西，整个选中', lasso: '用笔圈出要选的部分', rect: '用笔拖出一个矩形', ellipse: '用笔拖出一个椭圆' })[ui.selectMode] ?? '用笔点一下，选中颜色相近的一片');
        if (!ui.selection) text(null, '全选', () => { ui.selection = PaintSelection.all(this.doc.w, this.doc.h); });
        break;
      case 'transform':
        text('move', '移动缩放旋转', () => { ui.transformMode = 'free'; ui.redraw(); }, '', ui.transformMode === 'free');
        text('distort', '透视扭曲', () => { ui.transformMode = 'distort'; ui.redraw(); }, '', ui.transformMode === 'distort');
        sep();
        note(ui.transformMode === 'distort' ? '拖四个角，各自移动（做透视、贴合）' : '拖内容移动 · 拖角缩放 · 拖圆点旋转');
        iconBtn('flip', '水平翻转', () => v.flipLifted(true)); iconBtn('flipv', '垂直翻转', () => v.flipLifted(false)); iconBtn('rotate_cw', '旋转 90°', () => v.rotateLifted(90));
        sep();
        text('trash', '删除', () => { v.deleteSelected(); ui.tool = 'select'; }, 'danger');
        sep();
        text(null, '取消', () => { v.cancelTransform(); done(); });
        text(null, '完成', () => { v.applyTransform(); done(); }, 'go');
        break;
      default:
        for (const [m, label] of LIQUIFY) text('liq_' + m, label, () => { ui.liquifyMode = m; fin(); }, '', ui.liquifyMode === m);
        sep();
        slide('大小', toLog(ui.liquifySize), 0, 1, x => fromLog(x) + ' px', 100, x => { ui.liquifySize = fromLog(x); });
        slide('强度', ui.liquifyStrength, 0.05, 1, pct, 90, x => { ui.liquifyStrength = x; });
    }
    while (out.length && out[out.length - 1].className === 'sep') out.pop();
    o.replaceChildren(...out);
    o.scrollLeft = at;
  }

  /** Three sizes for the brush in hand, as the notebook pen's three widths: tap one to use it, tap it again to set it. @param {any[]} out */
  sizes(out) {
    const ui = this.ui;
    ui.sizes().forEach((s, i) => {
      const on = i === ui.sizeSlot();
      out.push(h('button', { class: 'weight', title: `${tr('大小')} ${s} px`, 'aria-pressed': String(on), onClick: (/** @type {Event} */ e) => { if (on) this.sizePopover(/** @type {Element} */ (e.currentTarget)); else ui.chooseSize(i); } }, weightIcon(clamp(1 + 6.5 * Math.log(Math.max(1, s)) / Math.log(300), 1, 7.5))));
    });
  }

  /** @param {Element} anchor */
  sizePopover(anchor) {
    const ui = this.ui, row = h('div');
    const draw = () => row.replaceChildren(sliderRow('大小', toLog(ui.brush().size), 0, 1, x => fromLog(x) + ' px', x => ui.setSize(fromLog(x))));
    const step = (/** @type {number} */ by) => h('button', { class: 'flat icon-btn', title: tr(by < 0 ? '减小' : '增大'), onClick: () => { const v = ui.brush().size; ui.setSize(clamp(v + by * ((by < 0 ? v > 20 : v >= 20) ? 2 : 1), 1, 1000)); draw(); } }, icon(by < 0 ? 'minus' : 'plus', 16));
    draw();
    row.style.flex = '1';
    openPopover(h('div', { class: 'row', style: { width: '300px' } }, step(-1), row, step(1)), { anchor, onClose: () => ui.changed() });
  }

  /** The colours in hand, as the notebook pen's: tap one to use it, tap it again to change it, + adds one. @param {any[]} out */
  colors(out) {
    const ui = this.ui;
    const open = (/** @type {Event} */ e, /** @type {boolean} */ add) => {
      /** @type {any} */ let pop = null;
      pop = openPopover(close => palette(ui, add, close, () => pop?.place()), { anchor: /** @type {Element} */ (e.currentTarget) });
    };
    ui.colorSlots.forEach((c, i) => {
      const on = i === ui.colorSlot;
      out.push(h('button', { class: ['swatch', on && 'current'], 'aria-pressed': String(on), title: tr(on ? '更改或删除此颜色' : '颜色'), onClick: (/** @type {Event} */ e) => { if (on) open(e, false); else ui.chooseSlot(i); } }, sized(swatchIcon(c, on, 22), 22)));
    });
    if (ui.colorSlots.length < 9) out.push(h('button', { class: 'swatch', title: tr('添加颜色'), onClick: (/** @type {Event} */ e) => open(e, true) }, icon('plus', 16)));
  }

  // -- the selection's bar: just under it (over it where there is no room), kept on the screen ---------------------

  placeSelbar() {
    const ui = this.ui, v = this.view, bar = this.selbar;
    bar.hidden = !ui.selection || ui.transformActive || !!ui.panel || ui.fullscreen;
    if (bar.hidden) return;
    const key = ui.color.join();
    if (bar.dataset.key !== key) {
      bar.dataset.key = key;
      const item = (/** @type {string} */ label, /** @type {() => void} */ fn, /** @type {any} */ ic = null, cls = '') => h('button', { class: ['ptext', cls], onClick: fn }, ic, h('span', null, tr(label)));
      const sep = () => h('div', { class: 'sep' });
      bar.replaceChildren(item('删除', () => v.deleteSelected(), picon('trash', 18), 'danger'), sep(),
        item('反选', () => { const s = ui.selection?.invert(); ui.selection = s && !s.empty ? s : null; }), item('填充', () => ui.fillSelected(), sized(swatchIcon(ui.color, false, 18), 18)),
        item('复制到新图层', () => ui.copyToLayer(false)), item('剪切到新图层', () => ui.copyToLayer(true)), sep(), item('变换', () => ui.pickTool('transform')), item('调整', () => ui.toggle('adjust')), sep(), item('取消选择', () => { ui.selection = null; }, null, 'dim'));
    }
    const W = v.w, H = v.h, w = Math.min(bar.scrollWidth, W - 20), hh = bar.offsetHeight, b = v.selBox ?? [W / 2, H, W / 2, H];
    const under = b[3] + 12, over = b[1] - hh - 12;
    bar.style.maxWidth = W - 20 + 'px';
    bar.style.left = clamp((b[0] + b[2]) / 2 - w / 2, 10, Math.max(10, W - w - 10)) + 'px';
    bar.style.top = (v.selBox && under + hh <= H - 10 ? Math.max(64, under) : v.selBox && over >= 60 ? over : H - hh - 18) + 'px';
  }

  // -- the reference picture, floating over the painting ---------------------------------------------------------------

  buildRef() {
    const ui = this.ui, el = h('div', { class: 'paint-ref' }), name = h('span', { class: 'grow caption dim' }), c = /** @type {HTMLCanvasElement} */ (h('canvas'));
    const next = h('button', { class: 'flat icon-btn', title: tr('下一个'), onClick: () => { ui.refIndex = (ui.refIndex + 1) % this.doc.refs.length; this.showRef(); } }, icon('chevron_right', 16));
    const close = h('button', { class: 'flat icon-btn', title: tr('关闭'), onClick: () => { ui.showRef = false; ui.changed(); } }, icon('close', 14));
    const bar = h('div', { class: 'bar' }, name, next, close), corner = h('i', { class: 'corner' });
    let x = 24, y = 90, width = 220, fx = 0, fy = 0;
    const place = () => { el.style.left = x + 'px'; el.style.top = y + 'px'; el.style.width = width + 'px'; };
    const move = (/** @type {HTMLElement} */ on, /** @type {(dx: number, dy: number) => void} */ fn) => {
      on.addEventListener('pointerdown', e => {
        if (/** @type {Element} */ (e.target).closest('button')) return;
        e.preventDefault(); on.setPointerCapture(e.pointerId); fx = e.clientX; fy = e.clientY;
        const go = (/** @type {PointerEvent} */ q) => { fn(q.clientX - fx, q.clientY - fy); fx = q.clientX; fy = q.clientY; place(); };
        const end = () => { on.removeEventListener('pointermove', go); on.removeEventListener('pointerup', end); on.removeEventListener('pointercancel', end); };
        on.addEventListener('pointermove', go); on.addEventListener('pointerup', end); on.addEventListener('pointercancel', end);
      });
    };
    move(bar, (dx, dy) => { x = clamp(x + dx, 40 - width, this.view.w - 40); y = clamp(y + dy, 0, this.view.h - 40); });
    move(corner, dx => { width = clamp(width + dx, 120, 900); });
    // A tap takes the colour under it; a drag takes it as it goes.
    drag(c, (u, v) => { const g = c.getContext('2d', { willReadFrequently: true }); if (!g || u < 0 || v < 0 || u >= 1 || v >= 1) return; const p = g.getImageData(Math.floor(u * c.width), Math.floor(v * c.height), 1, 1).data; if (p[3]) ui.setColor([p[0] / 255, p[1] / 255, p[2] / 255]); }, () => ui.rememberColor(ui.color));
    el.append(bar, h('div', { class: 'pic' }, c, corner));
    place();
    el.hidden = true;
    this.refParts = { name, next, c };
    return el;
  }

  showRef() {
    const refs = this.doc.refs, ui = this.ui, { name, next, c } = this.refParts ?? {};
    ui.refIndex = clamp(ui.refIndex, 0, Math.max(0, refs.length - 1));
    this.refEl.hidden = !ui.showRef || !refs.length;
    if (this.refEl.hidden || !name || !next || !c) return;
    name.textContent = tr('参考图') + (refs.length > 1 ? ` ${ui.refIndex + 1}/${refs.length}` : '');
    next.hidden = refs.length < 2;
    const r = refs[ui.refIndex];
    if (this._refFor === r) return;
    this._refFor = r;
    refBitmap(r.data).then(b => {
      if (this._refFor !== r) return;
      const k = Math.min(1, 1600 / Math.max(b.width, b.height));
      c.width = Math.max(1, Math.round(b.width * k)); c.height = Math.max(1, Math.round(b.height * k));
      c.getContext('2d', { willReadFrequently: true })?.drawImage(b, 0, 0, c.width, c.height);
    }).catch(() => {});
  }

  // -- menus ----------------------------------------------------------------------------------------------------------------

  /** @param {Element} anchor */
  titleMenu(anchor) {
    menuPopover(anchor, [{ label: tr('重命名…'), icon: 'rename', fn: () => this.rename() }, { label: tr('画布大小…'), icon: 'fit_all', fn: () => this.actions.canvasSize() }, null,
      { label: tr('立即保存'), icon: 'check_circle', fn: () => this.saveNow() }]);
  }
  async saveNow() { await this.session.save(); toast(tr('已保存')); }

  async rename() {
    const name = await askText(tr('重命名'), { value: this.title });
    if (!name || !name.trim() || !this.doc.path) return;
    await this.session.save();
    try { this.doc.path = await this.app.store.rename(this.doc.path, name); this.updateTitle(); this.doc.touch(); } catch (e) { this.app.reportError(tr('操作失败'), e); }
  }

  /** @param {Element} anchor */
  exportMenu(anchor) {
    menuPopover(anchor, [{ label: tr('导出为 PNG'), icon: 'image', fn: () => this.export('png') }, { label: tr('导出为 JPG'), icon: 'image', fn: () => this.export('jpg') }, { label: tr('导出为 PSD（保留图层）'), icon: 'duplicate', fn: () => this.export('psd') }, null,
      { label: tr('导出缩时视频'), icon: 'camera', fn: () => this.export('mp4') }, { label: tr('导出 .inkpad 文件…'), icon: 'cover', fn: () => this.export('inkpad') }], { align: 'end' });
  }

  /** @param {'png'|'jpg'|'psd'|'mp4'|'inkpad'} kind */
  export(kind) {
    const doc = this.doc;
    if (kind === 'mp4' && doc.frames.length < 2) { toast(tr('还没有录像')); return; }
    this.view.finishStroke();
    this.ui.background('正在导出…', async () => {
      if (kind === 'inkpad') return PaintDocument.encode(await doc.snapshot());
      return (await import('./export.js')).exportPainting(kind, doc);
    }, async blob => { await saveBlob(blob, `${this.title}.${kind}`, { accept: { [blob.type || 'application/zip']: ['.' + kind] } }); });
  }

  // -- keys --------------------------------------------------------------------------------------------------------------------

  /** @param {KeyboardEvent} e */
  onKey(e) {
    const t = /** @type {HTMLElement} */ (e.target), ui = this.ui, v = this.view;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && /** @type {HTMLInputElement} */ (t).type !== 'range' && /** @type {HTMLInputElement} */ (t).type !== 'checkbox' || t.isContentEditable || document.querySelector('dialog[open], .popover:not(.closing)')) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    let used = true;
    if (mod) {
      if (k === 'z' && !e.shiftKey) v.undo();
      else if (k === 'z' || k === 'y') v.redo();
      else if (k === 's') this.saveNow();
      else if (k === 'a') { ui.selection = PaintSelection.all(this.doc.w, this.doc.h); ui.pickTool('select'); }
      else if (k === 'd') ui.selection = null;
      else if (k === '0') v.fit();
      else if (k === '=' || k === '+') v.zoomBy(1.25);
      else if (k === '-') v.zoomBy(0.8);
      else used = false;
    } else if (k === 'escape') { if (ui.picking) ui.picking = null; else if (ui.panel) ui.panel = null; else if (ui.transformActive) v.cancelTransform(); else if (ui.fullscreen) this.setFullscreen(false); else ui.selection = null; }
    else if (k === 'enter') { if (ui.transformActive) { v.applyTransform(); ui.tool = 'select'; } else used = false; }
    else if (k === 'delete' || k === 'backspace') { if (ui.selection || ui.transformActive) v.deleteSelected(); }
    else if (k === ' ') { v.space = true; v.el.classList.add('panning'); used = t === v.el || t === document.body; }
    else if (k === 'b') { ui.panel = null; if (ui.tool !== 'paint') ui.pickTool('paint'); }
    else if (k === 'e') v.toggleEraser();
    else if ((k === '[' || k === ']') && ui.isBrushTool) { const s = ui.brush().size; ui.setSize(k === '[' ? Math.max(1, Math.floor(s / 1.15)) : Math.min(1000, Math.ceil(s * 1.15))); ui.changed(); v.redraw(); }
    else used = false;
    if (used) e.preventDefault();
  }
}
