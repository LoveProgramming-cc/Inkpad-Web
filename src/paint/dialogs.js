// @ts-check
// The dialogs of the painting screen (K:paint/PaintDialogs.kt): a new painting, the size of the canvas,
// the recording played back.
import { PAINT_MAX_SIDE } from './document.js';
import { PaperTexture, TEXTURES, paperColor } from './raster.js';
import { parseHex } from './filters.js';
import { PAPERS, paperDot, picture } from './panels.js';
import { picon } from './picons.js';
import { h, icon } from '../ui/ui.js';
import { showDialog } from '../ui/dialog.js';
import { segmented } from '../ui/controls.js';
import { decode } from '../platform/image.js';
import { tr, trf } from '../core/i18n.js';

/** The most pixels a painting may have: its layers and undo have to fit in memory. */
const MAX_AREA = 4096 * 4096;
/** Sizes offered, by what they are for. @type {[string, number, number][]} */
const SIZES = [['正方形', 2048, 2048], ['屏幕横向', 2560, 1600], ['屏幕竖向', 1600, 2560], ['手机壁纸', 1080, 1920], ['视频 16:9', 1920, 1080], ['A4 打印', 2480, 3508], ['A5 打印', 1748, 2480], ['大正方形', 4096, 4096]];

/** @param {number} w @param {number} hh */
function problem(w, hh) {
  if (!(w >= 16 && hh >= 16)) return tr('边长至少 16 像素');
  if (w > PAINT_MAX_SIDE || hh > PAINT_MAX_SIDE) return trf('边长最多 %d 像素', PAINT_MAX_SIDE);
  return w * hh > MAX_AREA ? tr('画布太大：最多约 1680 万像素') : '';
}
/** @param {string} label @param {number} value @param {(v: number) => void} set */
function number(label, value, set) {
  const i = /** @type {HTMLInputElement} */ (h('input', { type: 'text', inputmode: 'numeric', value: String(value), 'aria-label': tr(label), placeholder: tr(label), style: { width: '100%' }, onInput: () => { i.value = i.value.replace(/\D/g, '').slice(0, 5); set(Number(i.value)); } }));
  return i;
}

/** The new painting: its title, its size (by what it is for, or typed), and its paper.
 * @returns {Promise<{title: string, w: number, h: number, bg: number[], paper: string, transparent: boolean}|null>} */
export async function newPaintDialog() {
  let w = 2048, hh = 2048, bg = PAPERS[0], paper = 'blank', clear = false;
  const title = /** @type {HTMLInputElement} */ (h('input', { type: 'text', placeholder: tr('未命名绘画'), style: { width: '100%' } }));
  const create = /** @type {HTMLButtonElement} */ (h('button', { class: 'suggested' }, tr('创建绘画')));
  const err = h('div', { class: 'caption', style: { color: 'var(--danger)' } }), sizes = h('div', { class: 'pn-sizes' }), colors = h('div', { class: 'row', style: { flexWrap: 'wrap' } }), textures = h('div', { class: 'pn-tex' });
  const wi = number('宽', w, v => { w = v; draw(); }), hi = number('高', hh, v => { hh = v; draw(); });
  const sample = (/** @type {string} */ kind) => {
    const base = paperColor(clear ? [0.85, 0.85, 0.85] : /** @type {number[]} */ (parseHex(bg)), false), tex = PaperTexture.of(kind), px = new Uint32Array(160 * 60);
    for (let i = 0; i < px.length; i++) px[i] = tex ? tex.apply(base, i % 160, Math.floor(i / 160)) : base;
    return picture(px, 160, 60);
  };
  const draw = () => {
    sizes.replaceChildren(...SIZES.map(([name, sw, sh]) => {
      const k = 36 / Math.max(sw, sh);   // the canvas' shape, to scale
      return h('button', { class: ['pn-cell', w === sw && hh === sh && 'on'], onClick: () => { w = sw; hh = sh; wi.value = String(sw); hi.value = String(sh); draw(); } },
        h('span', { class: 'pn-shape' }, h('i', { style: { width: sw * k + 'px', height: sh * k + 'px' } })), h('span', { class: 'ellipsis' }, tr(name)), h('small', null, `${sw} × ${sh}`));
    }));
    const p = problem(w, hh);
    err.textContent = p; err.hidden = !p; create.disabled = !!p;
    colors.replaceChildren(...PAPERS.map(x => paperDot(x, !clear && bg === x, () => { bg = x; clear = false; draw(); })),
      h('button', { class: ['pdot checks', clear && 'on'], title: tr('透明背景'), onClick: () => { clear = true; draw(); } }), h('span', { class: 'caption dim' }, clear ? tr('透明背景') : ''));
    textures.replaceChildren(...TEXTURES.map(([kind, name]) => h('button', { class: ['pn-cell', paper === kind && !clear && 'on'], disabled: clear, onClick: () => { paper = kind; draw(); } }, sample(kind), h('span', { class: 'caption ellipsis' }, tr(name)))));
  };
  draw();
  const ok = await showDialog({
    title: tr('新建绘画'), width: 'min(560px, calc(100vw - 24px))', dismissed: false, className: 'paint-new',
    headStart: close => [h('button', { onClick: () => close(false) }, tr('取消'))],
    headEnd: close => { create.addEventListener('click', () => close(true)); return [create]; },
    build: () => h('div', { class: 'col', style: { gap: '12px' } }, title, h('b', null, tr('画布大小')), sizes,
      h('div', { class: 'row' }, h('span', { class: 'caption dim', style: { flex: 'none' } }, tr('自定义')), wi, '×', hi, h('span', { class: 'caption dim' }, 'px'),
        h('button', { class: 'flat icon-btn', title: tr('宽高互换'), onClick: () => { [w, hh] = [hh, w]; wi.value = String(w); hi.value = String(hh); draw(); } }, icon('rotate_cw', 18))), err,
      h('b', null, tr('纸张')), colors, textures),
  });
  return ok ? { title: title.value.trim(), w, h: hh, bg: /** @type {number[]} */ (parseHex(bg)), paper, transparent: clear } : null;
}

/** A new size for the canvas. @param {import('./model.js').PaintUi} ui */
export async function canvasDialog(ui) {
  const d = ui.doc;
  let w = d.w, hh = d.h, anchor = 4, scale = false;   // 0..8, row by row; 4 is the middle
  const ok = /** @type {HTMLButtonElement} */ (h('button', { class: 'suggested' }, tr('确定'))), err = h('div', { class: 'caption', style: { color: 'var(--danger)' } });
  const grid = h('div', { class: 'pn-anchor' }), where = h('div', { class: 'col' }, h('div', { class: 'caption dim' }, tr('原画布放在')), grid);
  const draw = () => {
    const p = problem(w, hh);
    err.textContent = p; err.hidden = !p; ok.disabled = !!p || (w === d.w && hh === d.h);
    where.hidden = scale;
    grid.replaceChildren(...Array.from({ length: 9 }, (_, i) => h('button', { class: i === anchor ? 'suggested' : '', 'aria-label': String(i + 1), onClick: () => { anchor = i; draw(); } })));
  };
  draw();
  const done = await showDialog({
    title: tr('画布大小'), width: 'min(420px, calc(100vw - 24px))', dismissed: false,
    headStart: close => [h('button', { onClick: () => close(false) }, tr('取消'))],
    headEnd: close => { ok.addEventListener('click', () => close(true)); return [ok]; },
    build: () => h('div', { class: 'col', style: { gap: '12px' } }, segmented([{ label: tr('裁剪 / 扩展'), value: false }, { label: tr('缩放图像'), value: true }], false, v => { scale = v; draw(); }),
      h('div', { class: 'row' }, number('宽', w, v => { w = v; draw(); }), '×', number('高', hh, v => { hh = v; draw(); })), err, where),
  });
  if (done) ui.resizeCanvas(w, hh, scale ? -1 : anchor);
}

/** The recording played back. @param {import('./model.js').PaintUi} ui @param {() => void} onExport */
export async function timelapseDialog(ui, onExport) {
  const frames = [...ui.doc.frames];
  let at = 0, playing = true, open = true, loading = false;
  const c = /** @type {HTMLCanvasElement} */ (h('canvas')), count = h('span', { class: 'caption dim mono' });
  const bar = /** @type {HTMLInputElement} */ (h('input', { type: 'range', min: 0, max: Math.max(1, frames.length - 1), step: 1, value: '0', onInput: () => { playing = false; at = Number(bar.value); show(); } }));
  const button = h('button', { class: 'flat icon-btn', title: tr('播放'), onClick: () => { playing = !playing; show(); } });
  const show = async () => {
    bar.value = String(at);
    count.textContent = `${at + 1} / ${frames.length}`;
    button.replaceChildren(picon(playing ? 'pause' : 'play'));
    if (loading || !frames[at]) return;
    loading = true;
    for (let shown = -1; shown !== at && open;) {
      shown = at;
      try { const b = await decode(frames[shown]); if (c.width !== b.width || c.height !== b.height) { c.width = b.width; c.height = b.height; } c.getContext('2d')?.drawImage(b, 0, 0); b.close(); } catch { /* a frame that cannot be read is passed over */ }
    }
    loading = false;
  };
  // About 20 seconds for the whole of it, at most 30 frames a second.
  const step = Math.max(1, Math.floor(frames.length / 600)), timer = setInterval(() => { if (playing && frames.length) { at = at + step >= frames.length ? 0 : at + step; show(); } }, 33);
  show();
  await showDialog({
    title: tr('缩时录像'), width: 'min(640px, calc(100vw - 24px))', closeButton: true, className: 'paint-film',
    build: () => [h('div', { class: 'film' }, c), h('div', { class: 'row' }, button, bar, count)],
    footer: close => [h('button', { disabled: frames.length < 2, onClick: () => { close(); onExport(); } }, tr('导出视频')), h('button', { class: 'suggested', onClick: () => close() }, tr('关闭'))],
  });
  open = false;
  clearInterval(timer);
}
