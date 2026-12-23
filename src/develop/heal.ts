// Réparation et clonage : mêmes calculs que develop.rs (`heal`), sur l'aperçu affiché.
import { halfTable, toHalf } from "./io";
import type { Heal, Pt } from "./types";

function segDist(x: number, y: number, p: number[][]): number {
  let best = Infinity;
  for (let i = 0; i < Math.max(1, p.length - 1); i++) {
    const a = p[i], b = p[i + 1] ?? a, vx = b[0] - a[0], vy = b[1] - a[1], l = vx * vx + vy * vy;
    const t = l > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * vx + (y - a[1]) * vy) / l)) : 0;
    best = Math.min(best, Math.hypot(x - a[0] - t * vx, y - a[1] - t * vy));
  }
  return best;
}

export function bakeHeals(px: Uint16Array, w: number, h: number, list: Heal[]): Uint16Array {
  const T = halfTable(), long = Math.max(w, h);
  for (const q of list) {
    if (!q.pts.length || q.r <= 0) continue;
    const r = q.r * long, P = q.pts.map((p) => [p[0] * w, p[1] * h]), xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - r)), x1 = Math.min(w, Math.ceil(Math.max(...xs) + r)), y0 = Math.max(0, Math.floor(Math.min(...ys) - r)), y1 = Math.min(h, Math.ceil(Math.max(...ys) + r));
    if (x0 >= x1 || y0 >= y1) continue;
    const dx = Math.round(q.dx * w), dy = Math.round(q.dy * h), inner = r * (1 - Math.min(1, Math.max(0.02, q.soft))), rim = q.rim.map((m) => [m[0] * w, m[1] * h, m[2], m[3], m[4]]);
    // La source est lue avant toute écriture : résultat gardé à part, puis posé.
    const W = x1 - x0, tmp = new Uint16Array(W * (y1 - y0) * 3);
    for (let y = y0; y < y1; y++) tmp.set(px.subarray((y * w + x0) * 3, (y * w + x1) * 3), (y - y0) * W * 3);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const d = segDist(x + 0.5, y + 0.5, P); if (d >= r) continue;
      const t = Math.min(1, Math.max(0, (r - d) / Math.max(1e-3, r - inner))), a = t * t * (3 - 2 * t) * q.op;
      const s = (Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))) * 3, o = (y * w + x) * 3;
      let kr = 0, kg = 0, kb = 0, n = 0;
      for (const m of rim) { const g = 1 / ((x + 0.5 - m[0]) ** 2 + (y + 0.5 - m[1]) ** 2 + 1); kr += m[2] * g; kg += m[3] * g; kb += m[4] * g; n += g; }
      const K = n ? [Math.exp(kr / n), Math.exp(kg / n), Math.exp(kb / n)] : [1, 1, 1];
      for (let c = 0; c < 3; c++) { const old = T[px[o + c]]; tmp[((y - y0) * W + x - x0) * 3 + c] = toHalf(old + (T[px[s + c]] * K[c] - old) * a); }
    }
    for (let y = y0; y < y1; y++) px.set(tmp.subarray((y - y0) * W * 3, (y - y0 + 1) * W * 3), (y * w + x0) * 3);
  }
  return px;
}

/** Points du contour (juste dehors) d'un trait épais. */
function outline(pts: number[][], r: number): number[][] {
  const out: number[][] = [], step = Math.max(1, Math.floor(pts.length / 8)), n = pts.length > 1 ? 10 : 20;
  const ks = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  for (const p of ks) for (let k = 0; k < n; k++) { const a = (k / n) * 2 * Math.PI, x = p[0] + Math.cos(a) * r, y = p[1] + Math.sin(a) * r; if (segDist(x, y, pts) > r * 0.97) out.push([x, y]); }
  return out;
}

function mean(px: Uint16Array, w: number, h: number, x: number, y: number, R: number): [number, number, number, number] {
  const T = halfTable(); let r = 0, g = 0, b = 0, n = 0, v = 0;
  for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) {
    const X = Math.round(x) + i, Y = Math.round(y) + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
    const q = (Y * w + X) * 3; r += T[px[q]]; g += T[px[q + 1]]; b += T[px[q + 2]]; v += T[px[q + 1]] ** 2; n++;
  }
  return n ? [r / n, g / n, b / n, Math.max(0, v / n - (g / n) ** 2)] : [NaN, NaN, NaN, 0];
}

/** Mesure la correction de couleur au contour ; Infinity si la source sort de l'image. */
function measure(px: Uint16Array, w: number, h: number, pts: number[][], r: number, dx: number, dy: number): { rim: number[][]; cost: number } {
  const R = Math.max(1, Math.round(r * 0.12)), rim: number[][] = []; let cost = 0, n = 0;
  for (const [x, y] of outline(pts, r * 1.12)) {
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const a = mean(px, w, h, x, y, R), b = mean(px, w, h, x + dx, y + dy, R); if (Number.isNaN(b[0])) return { rim: [], cost: Infinity };
    const e = 0.0015, k = [0, 1, 2].map((c) => Math.min(1.4, Math.max(-1.4, Math.log((Math.max(0, a[c]) + e) / (Math.max(0, b[c]) + e)))));
    rim.push([x / w, y / h, ...k]); cost += Math.abs(k[0]) + Math.abs(k[1]) + Math.abs(k[2]); n++;
  }
  // Une source remplie de détails (œil, bijou) ne doit pas être recopiée sur la peau.
  let tx = 0; for (const p of pts.filter((_, i) => i % 4 === 0)) { const m = mean(px, w, h, p[0] + dx, p[1] + dy, Math.max(2, Math.round(r * 0.8))); tx += Math.sqrt(m[3]) / Math.max(0.01, m[1]); }
  return { rim, cost: n ? cost / n + (tx / Math.ceil(pts.length / 4)) * 1.5 : Infinity };
}

/** Prépare une retouche. Sans source : l'endroit voisin qui ressemble le plus est choisi tout seul. */
export function makeHeal(px: Uint16Array, w: number, h: number, pts: Pt[], r: number, clone: boolean, source: Pt | null, soft = 0.45, op = 1, avoid?: (x: number, y: number) => number): Heal {
  const long = Math.max(w, h), R = r * long, P = pts.map((p) => [p[0] * w, p[1] * h]);
  let dx = 0, dy = 0;
  if (source) { dx = source[0] * w; dy = source[1] * h; }
  else {
    const span = Math.max(...P.map((p) => Math.hypot(p[0] - P[0][0], p[1] - P[0][1])), 0); let best = Infinity;
    for (const k of [2.3, 3.2, 4.6]) for (let a = 0; a < 16; a++) {
      const t = (a / 16) * 2 * Math.PI, X = Math.cos(t) * (k * R + span * 0.5), Y = Math.sin(t) * (k * R + span * 0.5);
      if (P.some((p) => segDist(p[0] + X, p[1] + Y, P) < 1.9 * R)) continue;
      const c = measure(px, w, h, P, R, X, Y).cost * (1 + k * 0.03) + (avoid ? avoid((P[0][0] + X) / w, (P[0][1] + Y) / h) : 0); if (c < best) { best = c; dx = X; dy = Y; }
    }
    if (best === Infinity) { dx = P[0][0] > w / 2 ? -3 * R : 3 * R; }
  }
  return { pts, r, dx: dx / w, dy: dy / h, soft, op, clone, rim: clone ? [] : measure(px, w, h, P, R, dx, dy).rim };
}
