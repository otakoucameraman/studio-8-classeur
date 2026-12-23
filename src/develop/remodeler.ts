// Remodeler : déplace la matière de la photo, au pinceau (comme « Fluidité » dans Photoshop) ou par curseurs sur le visage.
// Le champ dit, pour chaque point affiché, où aller le chercher dans la photo (en cases de la grille). Rien n'est écrit dans la photo.
import { EYES } from "./ia";
import type { Pt } from "./types";

export type WarpKind = "push" | "in" | "out" | "back";
/** Un geste : points (fractions de l'image), rayon (fraction du grand côté), force (0 à 1). */
export interface Warp { k: WarpKind; pts: Pt[]; r: number; f: number }
export const FKEYS = ["head", "slim", "jaw", "chin", "forehead", "eyes", "nose", "mouth", "lips", "smile"] as const;
export type FKey = (typeof FKEYS)[number];
export interface Remodel { strokes: Warp[]; v: Record<FKey, number> }
export const newRemodel = (): Remodel => ({ strokes: [], v: Object.fromEntries(FKEYS.map((k) => [k, 0])) as Record<FKey, number> });
export const faceActive = (r: Remodel) => FKEYS.some((k) => r.v[k] !== 0);
export const remodelActive = (r: Remodel) => r.strokes.length > 0 || faceActive(r);

const KINDS: WarpKind[] = ["push", "in", "out", "back"], EDGE = 640;
const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);
/** Réglages lus dans un fichier : tout ce qui est abîmé est ignoré. */
export function readRemodel(o: unknown): Remodel {
  const r = newRemodel(), s = o as Partial<Remodel> | null; if (!s || typeof s !== "object") return r;
  for (const k of FKEYS) r.v[k] = num(s.v?.[k], -100, 100);
  if (Array.isArray(s.strokes)) r.strokes = s.strokes.filter((q) => q && KINDS.includes(q.k) && Array.isArray(q.pts) && q.pts.length && q.pts.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))).map((q) => ({ k: q.k, pts: q.pts.map((p) => [p[0], p[1]] as Pt), r: num(q.r, 0.002, 0.5), f: num(q.f, 0, 1) }));
  return r;
}

export class Field {
  w: number; h: number; dx: Float32Array; dy: Float32Array;
  private tx: Float32Array; private ty: Float32Array;
  constructor(fullW: number, fullH: number) {
    const k = EDGE / Math.max(fullW, fullH); this.w = Math.max(8, Math.round(fullW * k)); this.h = Math.max(8, Math.round(fullH * k));
    const n = this.w * this.h; this.dx = new Float32Array(n); this.dy = new Float32Array(n); this.tx = new Float32Array(n); this.ty = new Float32Array(n);
  }
  clear() { this.dx.fill(0); this.dy.fill(0); }
  /** Déplacement en (x, y), en cases, entre les points de la grille. */
  at(x: number, y: number, dx = this.dx, dy = this.dy): [number, number] {
    const { w, h } = this; x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y));
    const i = Math.min(w - 2, x | 0), j = Math.min(h - 2, y | 0), a = x - i, b = y - j, q = j * w + i, A = (1 - a) * (1 - b), B = a * (1 - b), C = (1 - a) * b, D = a * b;
    return [dx[q] * A + dx[q + 1] * B + dx[q + w] * C + dx[q + w + 1] * D, dy[q] * A + dy[q + 1] * B + dy[q + w] * C + dy[q + w + 1] * D];
  }
  /** Rejoue un geste à partir de son point n° `from`. */
  stroke(s: Warp, from = 0) {
    const R = Math.max(2, s.r * Math.max(this.w, this.h)), P = (i: number): Pt => [s.pts[i][0] * this.w, s.pts[i][1] * this.h];
    for (let i = from; i < s.pts.length; i++) {
      const b = P(i); if (s.k !== "push") { this.dab(s.k, b[0], b[1], 0, 0, R, s.f); continue; }
      if (!i) continue; const a = P(i - 1), L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / (R * 0.2))), sx = (b[0] - a[0]) / n, sy = (b[1] - a[1]) / n;
      for (let j = 1; j <= n; j++) this.dab("push", a[0] + sx * j, a[1] + sy * j, sx, sy, R, s.f);
    }
  }
  private dab(k: WarpKind, cx: number, cy: number, mx: number, my: number, R: number, f: number) {
    const { w, h, dx, dy, tx, ty } = this, x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(w - 1, Math.ceil(cx + R)), y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(h - 1, Math.ceil(cy + R)), rim = R * 0.3; if (x1 < x0 || y1 < y0) return;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const q = y * w + x, ux = x - cx, uy = y - cy, t = 1 - (ux * ux + uy * uy) / (R * R); tx[q] = dx[q]; ty[q] = dy[q]; if (t <= 0) continue;
      const g = t * t * f; if (k === "back") { tx[q] = dx[q] * (1 - 0.25 * g); ty[q] = dy[q] * (1 - 0.25 * g); continue; }
      const z = k === "in" ? 0.07 * g : -0.07 * g;
      // Bords de la photo : on glisse le long, sans jamais les décoller (pas de matière au-delà).
      const sx = (k === "push" ? -mx * g : ux * z) * Math.min(1, Math.min(x, w - 1 - x) / rim), sy = (k === "push" ? -my * g : uy * z) * Math.min(1, Math.min(y, h - 1 - y) / rim), d = this.at(x + sx, y + sy);
      tx[q] = d[0] + sx; ty[q] = d[1] + sy;
    }
    for (let y = y0; y <= y1; y++) { const a = y * w + x0, b = y * w + x1 + 1; dx.set(tx.subarray(a, b), a); dy.set(ty.subarray(a, b), a); }
  }
}

const SIDES = [[454, 323, 361, 288, 397, 365], [234, 93, 132, 58, 172, 136]], JAW = [[288, 397, 365, 379], [58, 172, 136, 150]];
/** Champ des curseurs du visage, à partir des 478 points de chaque visage. */
export function faceField(faces: Pt[][], v: Record<FKey, number>, w: number, h: number): Field | null {
  if (!faces.length || !FKEYS.some((k) => v[k])) return null; const F = new Field(w, h); F.w = w; F.h = h; const n = w * h; F.dx = new Float32Array(n); F.dy = new Float32Array(n);
  for (const f of faces) {
    const P = (i: number): Pt => [f[i][0] * w, f[i][1] * h], top = P(10), low = P(152), le = P(234), ri = P(454), H = Math.hypot(top[0] - low[0], top[1] - low[1]), W = Math.hypot(ri[0] - le[0], ri[1] - le[1]); if (H < 3 || W < 3) continue;
    const u: Pt = [(top[0] - low[0]) / H, (top[1] - low[1]) / H], s: Pt = [(ri[0] - le[0]) / W, (ri[1] - le[1]) / W], c: Pt = [(ri[0] + le[0]) / 2, (ri[1] + le[1]) / 2], k = (key: FKey) => v[key] / 100;
    // Points tirés : [position, déplacement voulu, étendue] ; les voisins suivent en douceur.
    const pull = (list: [Pt, Pt, number][]) => {
      const m = Math.max(...list.map((q) => q[2])) * 3.2, X = list.map((q) => q[0][0]), Y = list.map((q) => q[0][1]);
      for (let y = Math.max(0, Math.floor(Math.min(...Y) - m)); y <= Math.min(h - 1, Math.max(...Y) + m); y++) for (let x = Math.max(0, Math.floor(Math.min(...X) - m)); x <= Math.min(w - 1, Math.max(...X) + m); x++) {
        let a = 0, b = 0, t = 0, top4 = 0; for (const [p, d, r] of list) { const e = ((x - p[0]) ** 2 + (y - p[1]) ** 2) / (2 * r * r); if (e > 5) continue; const g = Math.exp(-e) - 0.0067; a += g * d[0]; b += g * d[1]; t += g; top4 += g * g * g * g; }
        // Direction moyenne des points voisins, force du plus proche : la peau suit sans se plisser.
        if (t <= 0) continue; const q = y * w + x, z = Math.min(1, Math.sqrt(Math.sqrt(top4))) / t; F.dx[q] -= a * z; F.dy[q] -= b * z;
      }
    };
    // Agrandit autour d'un point : `ax` le long du visage en largeur, `ay` en hauteur.
    const zoom = (p: Pt, rx: number, ry: number, ax: number, ay: number) => {
      const m = Math.max(rx, ry); for (let y = Math.max(0, Math.floor(p[1] - m)); y <= Math.min(h - 1, p[1] + m); y++) for (let x = Math.max(0, Math.floor(p[0] - m)); x <= Math.min(w - 1, p[0] + m); x++) {
        const ex = x - p[0], ey = y - p[1], i = ex * s[0] + ey * s[1], j = ex * u[0] + ey * u[1], t = 1 - (i / rx) ** 2 - (j / ry) ** 2; if (t <= 0) continue; const g = t * t, q = y * w + x;
        F.dx[q] -= g * (ax * i * s[0] + ay * j * u[0]); F.dy[q] -= g * (ax * i * s[1] + ay * j * u[1]);
      }
    };
    const mul = (d: Pt, z: number): Pt => [d[0] * z, d[1] * z], add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]], mid = (a: Pt, b: Pt): Pt => mul(add(a, b), 0.5), both = (ids: number[][], z: number, r: number) => pull([...ids[0].map((i) => [P(i), mul(s, z), r] as [Pt, Pt, number]), ...ids[1].map((i) => [P(i), mul(s, -z), r] as [Pt, Pt, number])]);
    if (v.head) zoom(c, W * 1.5, H * 1.35, 0.16 * k("head"), 0.16 * k("head"));
    if (v.slim) both(SIDES, -0.075 * W * k("slim"), W * 0.16);
    if (v.jaw) both(JAW, -0.065 * W * k("jaw"), W * 0.13);
    if (v.chin) pull([152, 148, 176, 377, 400].map((i) => [P(i), mul(u, -0.075 * H * k("chin")), W * 0.14]));
    if (v.forehead) pull([10, 338, 297, 109, 67].map((i) => [P(i), mul(u, 0.07 * H * k("forehead")), W * 0.18]));
    if (v.eyes) for (const e of EYES) { const a = P(e[0]), b = P(e[8]), r = Math.hypot(a[0] - b[0], a[1] - b[1]); zoom(mid(a, b), r * 1.15, r * 0.95, 0.26 * k("eyes"), 0.3 * k("eyes")); }
    if (v.nose) both([[279, 358], [49, 129]], -0.045 * W * k("nose"), W * 0.065);
    if (v.mouth) both([[291], [61]], 0.05 * W * k("mouth"), W * 0.085);
    if (v.lips) zoom(mid(P(0), P(17)), W * 0.32, H * 0.14, 0, 0.42 * k("lips"));
    if (v.smile) pull([[P(291), add(mul(u, 0.04 * H * k("smile")), mul(s, 0.018 * W * k("smile"))), W * 0.08], [P(61), add(mul(u, 0.04 * H * k("smile")), mul(s, -0.018 * W * k("smile"))), W * 0.08]]);
  }
  // Tous les curseurs à fond ensemble : on retient la force juste avant que l'image ne se replie sur elle-même.
  let low = 1; const { dx, dy } = F;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const q = y * w + x; low = Math.min(low, (1 + (dx[q + 1] - dx[q - 1]) / 2) * (1 + (dy[q + w] - dy[q - w]) / 2) - ((dx[q + w] - dx[q - w]) * (dy[q + 1] - dy[q - 1])) / 4); }
  if (low < 0.25) { const z = 0.75 / (1 - low); for (let i = 0; i < n; i++) { dx[i] *= z; dy[i] *= z; } }
  return F;
}
