// @ts-check
// A brush: how a stroke is laid down as a row of dabs (K:core/paint/Brush.kt).
//
// `kind` says what a dab does: "paint" lays colour, "erase" takes paint away, "smudge" drags the
// paint under it along, "blur" softens it. Sizes are in canvas pixels; the rest run 0..1.
import { tr } from '../core/i18n.js';

const DEFAULT = { id: '', name: '', kind: 'paint', size: 10, opacity: 1, flow: 1, hardness: 1, spacing: 0.08, size_pressure: 0.6, opacity_pressure: 0, min_size: 0.05,
  grain: 0, grain_scale: 1.6, mixing: 0, wet_edge: 0, roundness: 1, angle: 0, follow_angle: false, scatter: 0, buildup: false, tilt: 0, stabilizer: 0, taper: 0 };
/** @typedef {typeof DEFAULT} Brush */

/** The brushes there are, in the order they are offered. @type {Brush[]} */
export const PRESETS = [
  { id: 'pencil', name: '铅笔', size: 6, hardness: 0.85, spacing: 0.1, size_pressure: 0.35, opacity_pressure: 0.85, grain: 0.65, grain_scale: 1.4, tilt: 0.8, stabilizer: 0.1 },
  { id: 'gpen', name: 'G 笔', size: 10, hardness: 1, spacing: 0.05, size_pressure: 1, min_size: 0.04, stabilizer: 0.35 },
  { id: 'liner', name: '勾线笔', size: 4, hardness: 1, spacing: 0.05, size_pressure: 0.25, min_size: 0.4, stabilizer: 0.45 },
  { id: 'pen', name: '圆头笔', size: 14, hardness: 0.95, spacing: 0.06, size_pressure: 0.5 },
  { id: 'marker', name: '马克笔', size: 36, opacity: 0.55, hardness: 0.75, spacing: 0.06, size_pressure: 0.15, min_size: 0.6 },
  { id: 'soft', name: '柔边圆刷', size: 60, opacity: 1, flow: 0.35, hardness: 0, spacing: 0.06, size_pressure: 0.3, opacity_pressure: 0.7 },
  { id: 'airbrush', name: '喷枪', size: 140, flow: 0.06, hardness: 0, spacing: 0.05, size_pressure: 0, opacity_pressure: 1, buildup: true },
  { id: 'spray', name: '喷溅', size: 80, flow: 0.9, hardness: 0.8, spacing: 0.12, size_pressure: 0.4, min_size: 0.03, grain: 0.2, scatter: 1.4 },
  { id: 'watercolor', name: '水彩', size: 60, opacity: 0.6, flow: 0.22, hardness: 0.45, spacing: 0.08, size_pressure: 0.4, opacity_pressure: 0.5, grain: 0.35, grain_scale: 6, mixing: 0.35, wet_edge: 0.55 },
  { id: 'oil', name: '油画', size: 40, opacity: 1, flow: 0.9, hardness: 0.8, spacing: 0.06, size_pressure: 0.5, grain: 0.25, grain_scale: 2.5, mixing: 0.6, roundness: 0.7, follow_angle: true },
  { id: 'flat', name: '平头笔', size: 30, hardness: 0.95, spacing: 0.04, size_pressure: 0.6, roundness: 0.22, angle: 45 },
  { id: 'crayon', name: '蜡笔', size: 18, hardness: 0.7, spacing: 0.1, size_pressure: 0.4, opacity_pressure: 0.4, grain: 0.85, grain_scale: 2.2 },
  { id: 'smudge', name: '涂抹', kind: 'smudge', size: 40, opacity: 0.7, hardness: 0.3, spacing: 0.08, size_pressure: 0.3, opacity_pressure: 0.8 },
  { id: 'softsmudge', name: '柔和涂抹', kind: 'smudge', size: 80, opacity: 0.45, hardness: 0, spacing: 0.08, size_pressure: 0.2, opacity_pressure: 0.8 },
  { id: 'strongsmudge', name: '强力涂抹', kind: 'smudge', size: 30, opacity: 0.95, hardness: 0.7, spacing: 0.06, size_pressure: 0.4, opacity_pressure: 0.3 },
  { id: 'grainsmudge', name: '颗粒涂抹', kind: 'smudge', size: 50, opacity: 0.7, hardness: 0.5, spacing: 0.08, size_pressure: 0.3, opacity_pressure: 0.6, grain: 0.6, grain_scale: 2.2 },
  { id: 'blur', name: '模糊', kind: 'blur', size: 50, opacity: 0.7, hardness: 0.2, spacing: 0.15, size_pressure: 0.2, opacity_pressure: 0.6 },
  { id: 'softblur', name: '强模糊', kind: 'blur', size: 100, opacity: 1, hardness: 0, spacing: 0.12, size_pressure: 0.1, opacity_pressure: 0.3 },
  { id: 'fineblur', name: '细部模糊', kind: 'blur', size: 20, opacity: 0.6, hardness: 0.5, spacing: 0.15, size_pressure: 0.4, opacity_pressure: 0.6 },
  { id: 'eraser', name: '硬橡皮', kind: 'erase', size: 30, hardness: 0.95, spacing: 0.06, size_pressure: 0.2 },
  { id: 'strokeeraser', name: '笔画橡皮', kind: 'erase', size: 12, hardness: 1, spacing: 0.1, size_pressure: 0 },
  { id: 'softeraser', name: '软橡皮', kind: 'erase', size: 80, flow: 0.4, hardness: 0, spacing: 0.06, size_pressure: 0.2, opacity_pressure: 0.6 },
  { id: 'pencileraser', name: '铅笔橡皮', kind: 'erase', size: 10, hardness: 0.85, spacing: 0.1, size_pressure: 0.35, opacity_pressure: 0.7, grain: 0.6, grain_scale: 1.4 },
  { id: 'airbrusheraser', name: '喷枪橡皮', kind: 'erase', size: 120, flow: 0.06, hardness: 0, spacing: 0.05, size_pressure: 0, opacity_pressure: 1, buildup: true },
  { id: 'lineeraser', name: '勾线橡皮', kind: 'erase', size: 6, hardness: 1, spacing: 0.05, size_pressure: 0.6, min_size: 0.3, stabilizer: 0.35 },
].map(b => ({ ...DEFAULT, ...b }));

/** The eraser that takes away whole strokes (the app does it). */
export const STROKE_ERASER = 'strokeeraser';

/** What a brush tool does to paint: the kind of the brushes it offers. @param {string} tool */
export const kindOf = tool => (['erase', 'smudge', 'blur'].includes(tool) ? tool : 'paint');

/** @param {string} id @returns {Brush} */
export const preset = id => PRESETS.find(b => b.id === id) ?? PRESETS[0];

/** A brush with the settings a person changed. @param {Brush} b @param {any} d @returns {Brush} */
export function withJson(b, d) {
  /** @type {any} */ const o = { ...b };
  for (const k of Object.keys(DEFAULT)) if (!['id', 'name', 'kind'].includes(k) && d && typeof d[k] === typeof o[k]) o[k] = d[k];
  return o;
}

/** The presets with what was changed in them (`saved`: id → settings). @param {any} saved @returns {Brush[]} */
export const allBrushes = saved => PRESETS.map(b => (saved?.[b.id] ? withJson(b, saved[b.id]) : b));

/** @param {Brush} b */
export const brushLabel = b => tr(b.name);
