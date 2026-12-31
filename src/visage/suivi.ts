// Visages d'une photo ou d'une vidéo pour la tuile « Visage » : 478 points par visage et la couleur de sa peau, sur l'ordinateur.
// Sur une vidéo, les points et la couleur sont lissés dans le temps : rien ne doit trembler ni « respirer ».
import { boxOf, canvasOf, cut, faces, findFaces, type Box } from "../masques/ia";
import type { Guide, Pt } from "../masques/zones";

/** `reset` : photo, autre clip ou saut dans le temps ; rien n'est repris de l'image d'avant. `fast` : en lecture. */
export interface Demande { g: Guide; reset: boolean; fast?: boolean }
/** `p` : points en fraction de l'image. `k` : présence (0 à 1), en fondu quand un visage arrive ou se perd. `teint` : log2 R/V, log2 B/V, lumière. */
export interface Visage { id: number; k: number; p: Pt[]; teint: [number, number, number] }
export interface Visages { w: number; h: number; l: Visage[] }

interface Piste extends Visage { lost: number }
let last: { w: number; h: number; n: number; look: Float32Array; l: Piste[] } | null = null, ids = 0;

/** Aperçu en 16 × 9 cases, pour voir un changement de plan. */
function apercu(g: Guide) {
  const o = new Float32Array(16 * 9 * 3), n = new Float32Array(16 * 9);
  for (let y = 2; y < g.h; y += 4) for (let x = 2; x < g.w; x += 4) { const q = (((y * 9) / g.h) | 0) * 16 + (((x * 16) / g.w) | 0), a = (y * g.w + x) * 4; n[q]++; for (let c = 0; c < 3; c++) o[q * 3 + c] += g.data[a + c]; }
  for (let i = 0; i < o.length; i++) o[i] /= Math.max(1, n[(i / 3) | 0]); return o;
}
const autrePlan = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length > 20; };

const ss = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const haut = (p: Pt[], g: { w: number; h: number }) => Math.hypot((p[10][0] - p[152][0]) * g.w, (p[10][1] - p[152][1]) * g.h);
const milieu = (b: Box): Pt => [b.x + b.w / 2, b.y + b.h / 2];

/** Couleur de la peau : joues et front, en valeur du milieu (un bouton ou un reflet ne comptent pas). */
function teint(p: Pt[], g: Guide): [number, number, number] | null {
  const H = haut(p, g), r = Math.max(1, Math.round(H * 0.022)), v: number[][] = [[], [], []];
  for (const i of [50, 280, 205, 425, 117, 346, 36, 266, 151, 108, 337]) {
    const X = Math.round(p[i][0] * g.w), Y = Math.round(p[i][1] * g.h);
    for (let y = Math.max(0, Y - r); y <= Math.min(g.h - 1, Y + r); y++) for (let x = Math.max(0, X - r); x <= Math.min(g.w - 1, X + r); x++) {
      const a = (y * g.w + x) * 4, f = (c: number) => Math.max(1e-4, (g.data[a + c] / 255) ** 2), R = f(0), V = f(1), B = f(2);
      v[0].push(Math.log2(R / V)); v[1].push(Math.log2(B / V)); v[2].push(Math.log2(0.2126 * R + 0.7152 * V + 0.0722 * B));
    }
  }
  if (v[0].length < 12) return null; return v.map((l) => l.sort((a, b) => a - b)[l.length >> 1]) as [number, number, number];
}

/** Points de l'image d'avant replacés sur les nouveaux (position, taille, rotation : moyenne des 478 points), puis chaque point suit son propre mouvement.
 *  Un tremblement minuscule est amorti ; un vrai mouvement (tête, bouche, paupière) passe tout de suite. */
export function lisser(was: Pt[], now: Pt[], g: { w: number; h: number }): Pt[] {
  const n = now.length, H = haut(now, g), A = was.map((p): Pt => [p[0] * g.w, p[1] * g.h]), B = now.map((p): Pt => [p[0] * g.w, p[1] * g.h]);
  const m = (l: Pt[]): Pt => [l.reduce((s, p) => s + p[0], 0) / n, l.reduce((s, p) => s + p[1], 0) / n], a = m(A), b = m(B); let c = 0, s = 0, q = 0;
  for (let i = 0; i < n; i++) { const x = A[i][0] - a[0], y = A[i][1] - a[1], u = B[i][0] - b[0], v = B[i][1] - b[1]; c += x * u + y * v; s += x * v - y * u; q += x * x + y * y; }
  c /= q || 1; s /= q || 1;
  const go = 0.35 + 0.65 * ss(0.004, 0.02, (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c - 1, s) * H * 0.5) / H), C = 1 + (c - 1) * go, S = s * go, mx = a[0] + (b[0] - a[0]) * go, my = a[1] + (b[1] - a[1]) * go;
  return A.map((p, i) => { const x = p[0] - a[0], y = p[1] - a[1], X = mx + C * x - S * y, Y = my + S * x + C * y, d = Math.hypot(B[i][0] - X, B[i][1] - Y) / H, k = 0.3 + 0.7 * ss(0.008, 0.035, d); return [(X + (B[i][0] - X) * k) / g.w, (Y + (B[i][1] - Y) * k) / g.h]; });
}

export async function visages({ g, reset, fast }: Demande): Promise<Visages> {
  const d = await faces(), c = canvasOf(g), look = apercu(g); let s = last; if (reset || !s || s.w !== g.w || s.h !== g.h || autrePlan(s.look, look)) s = null;
  // Chaque visage est regardé de près : points bien plus précis que sur l'image entière.
  const pres = (p: Pt[]): Pt[] | null => {
    const b = boxOf(p, g.w, g.h), S = Math.max(b.w, b.h) * 2.2, m = milieu(b), q: Box = { x: m[0] - S / 2, y: m[1] - S / 2, w: S, h: S }, far = (l: Pt[]) => { const z = milieu(boxOf(l, g.w, g.h)); return Math.hypot(z[0] - m[0], z[1] - m[1]); };
    const l = d.detect(cut(c, q, 512)).faceLandmarks.map((l) => l.map((e) => [(q.x + e.x * S) / g.w, (q.y + e.y * S) / g.h] as Pt)).sort((x, y) => far(x) - far(y))[0];
    return l && far(l) < Math.max(b.w, b.h) * 0.6 ? l : null;
  };
  const l: Piste[] = [], doublon = (p: Pt[]) => l.some((o) => { const a = boxOf(o.p, g.w, g.h), b = milieu(boxOf(p, g.w, g.h)), z = milieu(a); return Math.abs(b[0] - z[0]) < a.w * 0.5 && Math.abs(b[1] - z[1]) < a.h * 0.5; });
  for (const o of s?.l ?? []) {
    const n = pres(o.p);
    if (n && !doublon(n)) { const t = teint(n, g); l.push({ id: o.id, k: Math.min(1, o.k + 0.25), p: lisser(o.p, n, g), teint: t ? (o.teint.map((v, i) => v + (t[i] - v) * 0.15) as Visage["teint"]) : o.teint, lost: 0 }); }
    else if (!n && !doublon(o.p)) { const lost = o.lost + 1, k = lost > 3 ? o.k - 0.25 : o.k; if (k > 0) l.push({ ...o, k, lost }); } // perdu : gardé trois images, puis effacé en fondu
  }
  // Au début, puis de temps en temps : toute l'image, pour voir qui arrive.
  if (!s || !s.l.length || s.n % 8 === 0) for (const f of fast ? d.detect(c).faceLandmarks.map((q) => q.map((e) => [e.x, e.y] as Pt)) : findFaces(d, c)) {
    if (l.length >= 12 || doublon(f)) continue; const p = pres(f) ?? f, t = teint(p, g); if (t && !doublon(p)) l.push({ id: ++ids, k: s ? 0.25 : 1, p, teint: t, lost: 0 });
  }
  last = { w: g.w, h: g.h, n: (s?.n ?? 0) + 1, look, l };
  return { w: g.w, h: g.h, l: l.map(({ id, k, p, teint }) => ({ id, k: k * ss(0.012, 0.03, haut(p, g) / Math.max(g.w, g.h)), p, teint })) }; // visage minuscule : rien à retoucher
}
