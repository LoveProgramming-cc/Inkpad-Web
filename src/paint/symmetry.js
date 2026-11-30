// @ts-check
// Symmetric painting: every dab is laid again at its mirror images (K:core/paint/Symmetry.kt).

/** An affine map: x' = a x + c y + e, y' = b x + d y + f. @typedef {{a: number, b: number, c: number, d: number, e: number, f: number}} Map2 */
/** @typedef {{kind: string, cx: number, cy: number, angle: number, count: number}} Symmetry */

/** @type {Map2} */
export const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
/** @param {Map2} m @param {number} x @param {number} y */
export const mapX = (m, x, y) => m.a * x + m.c * y + m.e;
/** @param {Map2} m @param {number} x @param {number} y */
export const mapY = (m, x, y) => m.b * x + m.d * y + m.f;
/** @param {Map2} m @param {number} deg */
export function mapAngle(m, deg) {
  const r = deg * Math.PI / 180;
  return Math.atan2(m.b * Math.cos(r) + m.d * Math.sin(r), m.a * Math.cos(r) + m.c * Math.sin(r)) * 180 / Math.PI;
}

/** @param {Symmetry} s */
export const copies = s => Math.min(32, Math.max(2, s.count));

/** Every copy of a dab, the dab itself first. @param {Symmetry} s @returns {Map2[]} */
export function symmetryMaps(s) {
  const { cx, cy } = s;
  const about = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c, /** @type {number} */ d) => ({ a, b, c, d, e: cx - (a * cx + c * cy), f: cy - (b * cx + d * cy) });
  const mirror = (/** @type {number} */ t) => about(Math.cos(2 * t), Math.sin(2 * t), Math.sin(2 * t), -Math.cos(2 * t));
  const rotation = (/** @type {number} */ t) => about(Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t));
  const compose = (/** @type {Map2} */ p, /** @type {Map2} */ q) => ({ a: p.a * q.a + p.c * q.b, b: p.b * q.a + p.d * q.b, c: p.a * q.c + p.c * q.d, d: p.b * q.c + p.d * q.d, e: p.a * q.e + p.c * q.f + p.e, f: p.b * q.e + p.d * q.f + p.f });
  const out = [IDENTITY], th = s.angle * Math.PI / 180;
  if (s.kind === 'vertical') out.push(mirror(th + Math.PI / 2));
  else if (s.kind === 'horizontal') out.push(mirror(th));
  else if (s.kind === 'quad') out.push(mirror(th + Math.PI / 2), mirror(th), rotation(Math.PI));
  else {
    const n = copies(s);
    for (let k = 1; k < n; k++) out.push(rotation(2 * Math.PI * k / n));
    if (s.kind === 'kaleido') { const m = mirror(th + Math.PI / 2); for (let k = 0; k < n; k++) out.push(compose(rotation(2 * Math.PI * k / n), m)); }
  }
  return out;
}

/** The axis lines to show, as segments [x0, y0, x1, y1]. @param {Symmetry} s @param {number} len */
export function symmetryGuides(s, len) {
  const { cx, cy } = s, th = s.angle * Math.PI / 180;
  const line = (/** @type {number} */ t) => [cx - Math.cos(t) * len, cy - Math.sin(t) * len, cx + Math.cos(t) * len, cy + Math.sin(t) * len];
  if (s.kind === 'vertical') return [line(th + Math.PI / 2)];
  if (s.kind === 'horizontal') return [line(th)];
  if (s.kind === 'quad') return [line(th), line(th + Math.PI / 2)];
  const n = copies(s) * (s.kind === 'kaleido' ? 2 : 1);   // the kaleidoscope's mirrors too
  return Array.from({ length: n }, (_, k) => { const t = th - Math.PI / 2 + 2 * Math.PI * k / n; return [cx, cy, cx + Math.cos(t) * len, cy + Math.sin(t) * len]; });
}

/** @type {[string, string, string][]} */
export const SYMMETRIES = [['vertical', '左右对称', '画一边，另一边镜像出现'], ['horizontal', '上下对称', '画上面，下面镜像出现'], ['quad', '四向对称', '上下左右四份都镜像'],
  ['radial', '旋转对称', '绕中心转着复制，每份方向相同（像风车）'], ['kaleido', '万花筒', '绕中心复制，相邻两份互为镜像（像雪花）']];
