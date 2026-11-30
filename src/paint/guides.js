// @ts-check
// Rulers the pen follows, and quick shapes (K:core/paint/Guides.kt). "line": strokes run parallel to
// the line through pts 0 and 1; "circle" / "ellipse": round the centre pts 0; "perspective": toward one
// of the vanishing points in pts (with fewer than three, upright lines are offered too).

/** @typedef {{kind: string, pts: number[][]}} Ruler */
/** @typedef {import('./painter.js').Sample} Sample */

/** Where the pen at (x, y) is drawn, for a stroke that began at (sx, sy). @param {Ruler} ruler @param {number} sx @param {number} sy @returns {(x: number, y: number) => number[]} */
export function snapper(ruler, sx, sy) {
  const { kind, pts } = ruler, c = pts[0];
  if (kind === 'line') {
    const len = Math.max(1e-9, Math.hypot(pts[1][0] - c[0], pts[1][1] - c[1])), ux = (pts[1][0] - c[0]) / len, uy = (pts[1][1] - c[1]) / len;
    return (x, y) => { const t = (x - sx) * ux + (y - sy) * uy; return [sx + ux * t, sy + uy * t]; };
  }
  if (kind === 'circle') {
    const r = Math.max(1, Math.hypot(sx - c[0], sy - c[1]));
    return (x, y) => { const a = Math.atan2(y - c[1], x - c[0]); return [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]; };
  }
  if (kind === 'ellipse') {
    const ax = pts[1][0] - c[0], ay = pts[1][1] - c[1], rx = Math.max(1, Math.hypot(ax, ay)), ry = Math.max(1, Math.hypot(pts[2][0] - c[0], pts[2][1] - c[1]));
    const th = Math.atan2(ay, ax), ct = Math.cos(th), st = Math.sin(th);
    const local = (/** @type {number} */ x, /** @type {number} */ y) => { const dx = x - c[0], dy = y - c[1]; return [(dx * ct + dy * st) / rx, (-dx * st + dy * ct) / ry]; };
    const l0 = local(sx, sy), k = Math.max(0.01, Math.hypot(l0[0], l0[1]));
    return (x, y) => { const l = local(x, y), a = Math.atan2(l[1], l[0]), u = Math.cos(a) * k * rx, v = Math.sin(a) * k * ry; return [c[0] + u * ct - v * st, c[1] + u * st + v * ct]; };
  }
  /** @type {number[]|null} */ let dir = null;
  return (x, y) => {
    const mx = x - sx, my = y - sy, ml = Math.hypot(mx, my);
    if (!dir && ml > 10) {
      const cands = pts.map(p => { const vx = p[0] - sx, vy = p[1] - sy, l = Math.max(1e-9, Math.hypot(vx, vy)); return [vx / l, vy / l]; });
      if (pts.length < 3) cands.push([0, 1]);
      let best = Infinity;
      for (const q of cands) { const e = 1 - Math.abs((mx * q[0] + my * q[1]) / ml); if (e < best) { best = e; dir = q; } }
    }
    if (!dir) return [x, y];
    const t = mx * dir[0] + my * dir[1];
    return [sx + dir[0] * t, sy + dir[1] * t];
  };
}

/** @type {[string, string][]} */
export const RULERS = [['line', '直线尺'], ['circle', '圆形尺'], ['ellipse', '椭圆尺'], ['perspective1', '一点透视'], ['perspective2', '两点透视'], ['perspective3', '三点透视']];

/** A ruler of `kind` laid out sensibly on a w × h canvas. @param {string} kind @param {number} w @param {number} h @returns {Ruler} */
export function standardRuler(kind, w, h) {
  const cx = w / 2, cy = h / 2, s = Math.min(w, h);
  switch (kind) {
    case 'line': return { kind, pts: [[cx - s * 0.3, cy], [cx + s * 0.3, cy]] };
    case 'circle': return { kind, pts: [[cx, cy]] };
    case 'ellipse': return { kind, pts: [[cx, cy], [cx + s * 0.3, cy], [cx, cy + s * 0.15]] };
    case 'perspective1': return { kind: 'perspective', pts: [[cx, cy * 0.8]] };
    case 'perspective2': return { kind: 'perspective', pts: [[-w * 0.2, cy * 0.8], [w * 1.2, cy * 0.8]] };
    default: return { kind: 'perspective', pts: [[-w * 0.2, cy * 0.7], [w * 1.2, cy * 0.7], [cx, h * 2.2]] };
  }
}

/** A stroke held still at its end becomes the shape it was meant to be (null: none). @param {Sample[]} samples @returns {{kind: string, pts: Sample[]}|null} */
export function fitShape(samples) {
  const n = samples.length;
  if (n < 4) return null;
  const xs = samples.map(s => s.x), ys = samples.map(s => s.y), mean = (/** @type {number[]} */ a) => a.reduce((p, q) => p + q, 0) / a.length;
  const p = Math.min(1, Math.max(0.15, mean(samples.map(s => s.p))));
  const first = samples[0], last = samples[n - 1];
  const range = (/** @type {number[]} */ a) => a.reduce((q, v) => Math.max(q, v), -Infinity) - a.reduce((q, v) => Math.min(q, v), Infinity);
  const span = Math.hypot(range(xs), range(ys));
  if (span < 8) return null;
  const chord = Math.hypot(last.x - first.x, last.y - first.y);
  let length = 0;
  for (let i = 1; i < n; i++) length += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
  if (chord > 0.85 * length) return { kind: 'line', pts: line([first.x, first.y], [last.x, last.y], p) };
  const corners = simplify(samples.map(s => [s.x, s.y]), span * 0.06);
  if (chord < 0.18 * span || chord < 0.12 * length) {
    const cx = mean(xs), cy = mean(ys), rs = samples.map(s => Math.hypot(s.x - cx, s.y - cy)), rm = mean(rs);
    const spread = Math.sqrt(mean(rs.map(r => (r - rm) ** 2))) / rm;
    const poly = corners.length > 2 && Math.hypot(corners[0][0] - corners[corners.length - 1][0], corners[0][1] - corners[corners.length - 1][1]) < span * 0.2 ? corners.slice(0, -1) : corners;
    if (poly.length === 4 && spread > 0.08) return { kind: 'rectangle', pts: polyline([...poly, poly[0]], p) };
    if (poly.length === 3 && spread > 0.12) return { kind: 'triangle', pts: polyline([...poly, poly[0]], p) };
    if (spread < 0.09) return { kind: 'circle', pts: ellipse(cx, cy, rm, rm, 0, p) };
    let sxx = 0, syy = 0, sxy = 0, a = 0, b = 0;
    for (const s of samples) { const dx = s.x - cx, dy = s.y - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ct = Math.cos(th), st = Math.sin(th);
    for (const s of samples) { const dx = s.x - cx, dy = s.y - cy; a = Math.max(a, Math.abs(dx * ct + dy * st)); b = Math.max(b, Math.abs(-dx * st + dy * ct)); }
    return { kind: 'ellipse', pts: ellipse(cx, cy, a * 0.97, b * 0.97, th, p) };
  }
  return corners.length >= 3 && corners.length <= 6 ? { kind: 'polyline', pts: polyline(corners, p) } : null;
}

/** @param {number[]} a @param {number[]} b @param {number} p @returns {Sample[]} */
function line(a, b, p) {
  const n = Math.max(2, Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a[0] + (b[0] - a[0]) * i / n, y: a[1] + (b[1] - a[1]) * i / n, p, tilt: 0 }));
}

/** @param {number[][]} pts @param {number} p */
function polyline(pts, p) { return pts.slice(1).flatMap((q, i) => { const s = line(pts[i], q, p); return i === 0 ? s : s.slice(1); }); }

/** @param {number} cx @param {number} cy @param {number} a @param {number} b @param {number} th @param {number} p @returns {Sample[]} */
function ellipse(cx, cy, a, b, th, p) {
  const n = Math.max(24, Math.floor((a + b) * Math.PI / 3));
  return Array.from({ length: n + 1 }, (_, k) => { const t = 2 * Math.PI * k / n, u = Math.cos(t) * a, v = Math.sin(t) * b; return { x: cx + u * Math.cos(th) - v * Math.sin(th), y: cy + u * Math.sin(th) + v * Math.cos(th), p, tilt: 0 }; });
}

/** Ramer–Douglas–Peucker: the corners of a line drawn with straight sides. @param {number[][]} pts @param {number} eps */
export function simplify(pts, eps) {
  const n = pts.length;
  if (n < 3) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const go = (/** @type {number} */ a, /** @type {number} */ b) => {
    const [ax, ay] = pts[a], [bx, by] = pts[b], len = Math.max(1e-9, Math.hypot(bx - ax, by - ay));
    let far = -1, dist = 0;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len; if (d > dist) { dist = d; far = i; } }
    if (far >= 0 && dist > eps) { keep[far] = 1; go(a, far); go(far, b); }
  };
  let mid = 0, md = 0;
  for (let i = 0; i < n; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > md) { md = d; mid = i; } }
  if (mid >= 1 && mid < n - 1 && Math.hypot(pts[n - 1][0] - pts[0][0], pts[n - 1][1] - pts[0][1]) < md * 0.3) { keep[mid] = 1; go(0, mid); go(mid, n - 1); } else go(0, n - 1);
  return pts.filter((_, i) => keep[i]);
}
