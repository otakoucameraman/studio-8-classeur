// Retouche : analyse des visages et de la peau, une fois par photo, sur l'ordinateur.
// L'analyse produit des cartes (zones, lumière et couleur de la peau à plusieurs finesses) ; les curseurs
// ne font que doser ces cartes dans le rendu (engine.ts), donc tout bouge en direct et l'export est identique.
import { boxBlur, curveFor, type Engine } from "./engine";
import { halfTable, toHalf, type Head } from "./io";
import { bakeHeals, makeHeal } from "./heal";
import { BROWS, boxOf, EYES, IRIS, LIPS_IN, LIPS_OUT, paint, scanPeople, skinMasks, type Scan } from "./ia";
import { beardMask, tattooMask } from "./marques";
import { hairMaps } from "./cheveux";
import { newDev, type Dev, type Heal, type Portrait, type Pt } from "./types";

export interface Spot { heal: Heal; score: number; mole: boolean; body: boolean; x: number; y: number }
export interface Maps {
  /** Zones précises, deux couches ; zones floues, quatre couches à moitié de taille (8 bits, RGBA). */
  zones: Uint8Array[]; wide: Uint8Array[];
  /** Mesures (demi-précision, RGBA), trois couches. La troisième : peau nue sous un tatouage (RVB), écart de lissage des cheveux (alpha). */
  bands: Uint16Array[];
  /** Écart de couleur et de lumière entre le visage et le corps. */
  match: [number, number, number];
  /** Teint du visage (à défaut du corps) : log2 R/V, log2 B/V, lumière. */
  tone: [number, number, number];
  spots: Spot[]; faces: number;
  /** Les mesures ont été faites en gardant les grains de beauté (sinon ils sont effacés avant de mesurer). */
  moles: boolean;
}

const ss = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Laisse l'écran respirer entre deux étapes. */
const pause = () => new Promise<void>((r) => setTimeout(r));
/** Réduit d'un facteur k (moyenne), ou agrandit en douceur. */
function shrink(s: Float32Array, w: number, h: number, k: number): { d: Float32Array; w: number; h: number } {
  const W = Math.ceil(w / k), H = Math.ceil(h / k), d = new Float32Array(W * H);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) { const y1 = Math.min(h, (y + 1) * k), x1 = Math.min(w, (x + 1) * k); let a = 0, n = 0; for (let q = y * k; q < y1; q++) for (let p = x * k; p < x1; p++) { a += s[q * w + p]; n++; } d[i] = a / n; }
  return { d, w: W, h: H };
}
function grow(s: Float32Array, W: number, H: number, w: number, h: number, k: number): Float32Array {
  const o = new Float32Array(w * h), X0 = new Int32Array(w), T = new Float32Array(w);
  for (let x = 0; x < w; x++) { const f = Math.min(W - 1, Math.max(0, (x + 0.5) / k - 0.5)); X0[x] = Math.min(W - 2 < 0 ? 0 : W - 2, Math.floor(f)); T[x] = f - X0[x]; }
  for (let y = 0; y < h; y++) { const f = Math.min(H - 1, Math.max(0, (y + 0.5) / k - 0.5)), a = Math.max(0, Math.min(H - 2, Math.floor(f))) * W, b = H > 1 ? a + W : a, v = f - a / W, q = y * w; for (let x = 0; x < w; x++) { const i = X0[x], j = W > 1 ? i + 1 : i, t = T[x]; o[q + x] = (s[a + i] * (1 - t) + s[a + j] * t) * (1 - v) + (s[b + i] * (1 - t) + s[b + j] * t) * v; } }
  return o;
}
/** Flou doux. Les grands flous se calculent en petit : même résultat, bien plus vite. */
function gauss(s: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.45) return s; const k = Math.min(Math.floor(sigma / 2.2), Math.floor(Math.min(w, h) / 8));
  if (k > 1) { const a = shrink(s, w, h, k); return grow(gauss(a.d, a.w, a.h, sigma / k), a.w, a.h, w, h, k); }
  const r = Math.max(1, Math.round(sigma)); return boxBlur(boxBlur(boxBlur(s, w, h, r), w, h, r), w, h, r);
}
const median = (v: number[]) => (v.length ? v.sort((a, b) => a - b)[v.length >> 1] : NaN);

/** Lumière (log2) et couleur (log2 R/V, B/V) de l'aperçu, à la taille des masques, dans l'espace de travail du rendu. */
interface Planes { L: Float32Array; R: Float32Array; B: Float32Array }
function planes(head: Head, px: Uint16Array, W: number, H: number, from?: Planes, zones: Win[] = [{ x: 0, y: 0, w: W, h: H }]): Planes {
  const T = halfTable(), [S, M] = curveFor(head), { w, h } = head, t = new Float32Array(0x7c00);
  for (let i = 0; i < t.length; i++) { if (head.raw) t[i] = T[i] * head.gain; else { const y = Math.min(1, Math.max(1e-7, T[i])); t[i] = ((S * y) / (M - y)) ** (1 / 1.32); } }
  const L = from?.L.slice() ?? new Float32Array(W * H), R = from?.R.slice() ?? new Float32Array(W * H), B = from?.B.slice() ?? new Float32Array(W * H), at = (v: number) => (v < 0x7c00 ? t[v] : v < 0x8000 ? t[0x7bff] : 0);
  for (const z of zones) for (let y = z.y; y < z.y + z.h; y++) {
    const y0 = Math.floor((y * h) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H));
    for (let x = z.x, i = y * W + z.x; x < z.x + z.w; x++, i++) {
      const x0 = Math.floor((x * w) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W)); let r = 0, g = 0, b = 0;
      for (let j = y0; j < y1; j++) for (let k = x0; k < x1; k++) { const q = (j * w + k) * 3; r += at(px[q]); g += at(px[q + 1]); b += at(px[q + 2]); }
      const n = 1 / ((y1 - y0) * (x1 - x0)); r = Math.max(1e-5, r * n); g = Math.max(1e-5, g * n); b = Math.max(1e-5, b * n);
      L[i] = Math.log2(0.2126 * r + 0.7152 * g + 0.0722 * b); R[i] = Math.log2(r / g); B[i] = Math.log2(b / g);
    }
  }
  return { L, R, B };
}

interface Win { x: number; y: number; w: number; h: number }
const crop = <T extends Float32Array | Uint8Array>(s: T, W: number, b: Win): Float32Array => { const o = new Float32Array(b.w * b.h); for (let y = 0; y < b.h; y++) for (let x = 0, q = (y + b.y) * W + b.x, i = y * b.w; x < b.w; x++) o[i++] = s[q + x]; return o; };
const win = (x0: number, y0: number, x1: number, y1: number, W: number, H: number): Win => { x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); return { x: x0, y: y0, w: Math.max(8, Math.min(W, Math.ceil(x1)) - x0), h: Math.max(8, Math.min(H, Math.ceil(y1)) - y0) }; };

/** Moyenne qui ne regarde que la peau : ni les cheveux, ni les yeux, ni le décor ne bavent dessus. */
function skinBlur(v: Float32Array, m: Float32Array, w: number, h: number, sigma: number, over?: Float32Array, wider?: Float32Array): Float32Array {
  const a = new Float32Array(v.length); for (let i = 0; i < a.length; i++) a[i] = v[i] * m[i];
  const n = over ?? gauss(m, w, h, sigma), s = gauss(a, w, h, sigma), o = new Float32Array(v.length);
  // Là où il n'y a pas de peau à portée (au milieu d'une tache écartée) : la moyenne plus large prend le relais, en douceur.
  for (let i = 0; i < o.length; i++) { if (!wider) o[i] = n[i] > 1e-3 ? s[i] / n[i] : v[i]; else { const t = ss(0.002, 0.06, n[i]); o[i] = t > 0 ? (s[i] / n[i]) * t + wider[i] * (1 - t) : wider[i]; } }
  return o;
}

const line = (f: Pt[], id: number[]) => id.map((i) => f[i]);
/** Tailles repères d'un visage : hauteur en pixels du masque. */
const tall = (f: Pt[], W: number, H: number) => Math.hypot((f[10][0] - f[152][0]) * W, (f[10][1] - f[152][1]) * H);

/** Outils de tracé à partir des 478 points de chaque visage. */
function pens(s: Scan, W: number, H: number) {
  const each = (go: (f: Pt[], k: number, x: CanvasRenderingContext2D, poly: (p: Pt[]) => void) => void) => paint(W, H, (x, poly) => { x.lineCap = x.lineJoin = "round"; x.strokeStyle = "#fff"; s.faces.forEach((f) => go(f, tall(f, W, H), x, poly)); });
  const stroke = (x: CanvasRenderingContext2D, p: Pt[], wide: number) => { x.lineWidth = Math.max(1, wide); x.beginPath(); p.forEach((q, i) => (i ? x.lineTo(q[0] * W, q[1] * H) : x.moveTo(q[0] * W, q[1] * H))); x.stroke(); };
  const disc = (x: CanvasRenderingContext2D, p: Pt, r: number) => { x.beginPath(); x.arc(p[0] * W, p[1] * H, r, 0, 7); x.fill(); };
  const mix = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const soft = (m: Uint8Array, k: number) => {
    // Flou proportionnel à chaque visage : les photos de groupe mélangent des têtes de tailles différentes.
    const o = new Float32Array(W * H); for (const f of s.faces) { const t = tall(f, W, H), b = boxOf(f, W, H), p = t * 0.6, z = win(b.x - p, b.y - p, b.x + b.w + p, b.y + b.h + p, W, H), g = gauss(crop(m, W, z), z.w, z.h, t * k); for (let y = 0; y < z.h; y++) for (let x = 0; x < z.w; x++) { const q = (y + z.y) * W + x + z.x; o[q] = Math.max(o[q], g[y * z.w + x]); } }
    return o;
  };
  return { each, stroke, disc, mix, soft };
}
/** Zones précises, à la taille des masques. */
function facial(s: Scan, W: number, H: number) {
  const { each, stroke, disc, mix, soft } = pens(s, W, H);
  const holes = each((f, k, x, poly) => {
    [LIPS_OUT, ...EYES, ...BROWS].forEach((id) => poly(line(f, id)));
    EYES.forEach((id) => stroke(x, [...line(f, id), f[id[0]]], k * 0.022)); stroke(x, [...line(f, LIPS_OUT), f[LIPS_OUT[0]]], k * 0.012); BROWS.forEach((id) => stroke(x, [...line(f, id), f[id[0]]], k * 0.016));
    // Narines.
    stroke(x, line(f, [98, 97]), k * 0.03); stroke(x, line(f, [327, 326]), k * 0.03);
  });
  const under = each((f, k, _x, poly) => { for (const [a, b] of [[[33, 7, 163, 144, 145, 153, 154, 155, 133], [128, 121, 120, 119, 118, 117, 111]], [[263, 249, 390, 373, 374, 380, 381, 382, 362], [357, 350, 349, 348, 347, 346, 340]]]) { const eye = line(f, a).map((p): Pt => [p[0], p[1] + (k * 0.018) / H]), low = line(f, b).map((p, i) => mix(f[a[Math.max(0, 8 - Math.round((i * 8) / 6))]], p, 0.92)); poly([...eye, ...low]); } });
  const lips = each((f, _k, x, poly) => { poly(line(f, LIPS_OUT)); x.fillStyle = "#000"; poly(line(f, LIPS_IN)); x.fillStyle = "#fff"; }), mouth = each((f, _k, _x, poly) => poly(line(f, LIPS_IN)));
  const brows = each((f, _k, _x, poly) => BROWS.forEach((id) => poly(line(f, id))));
  const eyes = each((f, _k, _x, poly) => EYES.forEach((id) => poly(line(f, id))));
  const iris = each((f, _k, x) => IRIS.forEach((q) => { if (!f[q[4]]) return; const c = f[q[0]], r = q.slice(1).reduce((a, i) => a + Math.hypot((f[i][0] - c[0]) * W, (f[i][1] - c[1]) * H), 0) / 4; disc(x, c, r); }));
  const both = iris.map((v, i) => Math.min(v, eyes[i])), white = eyes.map((v, i) => Math.max(0, v - iris[i]));
  return { holes: soft(holes, 0.004), under: soft(under, 0.016), lips: soft(lips, 0.005), mouth: soft(mouth, 0.002), brows: soft(brows, 0.008), iris: soft(both, 0.003), white: soft(white, 0.003) };
}
/** Zones floues (rides, maquillage) : la moitié de la taille suffit. */
function makeup(s: Scan, W: number, H: number) {
  const { each, stroke, disc, mix, soft } = pens(s, W, H);
  const cheek = each((f, k, x) => { disc(x, mix(f[50], f[117], 0.35), k * 0.085); disc(x, mix(f[280], f[346], 0.35), k * 0.085); disc(x, mix(f[50], f[227], 0.45), k * 0.05); disc(x, mix(f[280], f[447], 0.45), k * 0.05); });
  const contour = each((f, k, x) => { stroke(x, [mix(f[234], f[227], 0.4), mix(f[137], f[123], 0.35), mix(f[177], f[205], 0.45)], k * 0.05); stroke(x, [mix(f[454], f[447], 0.4), mix(f[366], f[352], 0.35), mix(f[401], f[425], 0.45)], k * 0.05); stroke(x, line(f, [172, 136, 150, 149]), k * 0.045); stroke(x, line(f, [397, 365, 379, 378]), k * 0.045); stroke(x, line(f, [54, 21]), k * 0.06); stroke(x, line(f, [284, 251]), k * 0.06); stroke(x, line(f, [193, 122, 196, 236]), k * 0.012); stroke(x, line(f, [417, 351, 419, 456]), k * 0.012); });
  const glow = each((f, k, x) => { stroke(x, line(f, [6, 197, 195, 5]), k * 0.02); disc(x, mix(f[151], f[9], 0.3), k * 0.055); stroke(x, [mix(f[117], f[116], 0.2), mix(f[111], f[143], 0.6)], k * 0.035); stroke(x, [mix(f[346], f[345], 0.2), mix(f[340], f[372], 0.6)], k * 0.035); disc(x, f[199], k * 0.03); stroke(x, line(f, [37, 0, 267]).map((p): Pt => [p[0], p[1] - (k * 0.014) / H]), k * 0.01); });
  const front = each((f, k, _x, poly) => { poly([...line(f, [54, 103, 67, 109, 10, 338, 297, 332, 284]), ...line(f, [334, 296, 336]).map((p): Pt => [p[0], p[1] - (k * 0.02) / H]), f[9], ...line(f, [107, 66, 105]).map((p): Pt => [p[0], p[1] - (k * 0.02) / H])]); });
  const lion = each((f, k, x) => { stroke(x, line(f, [9, 8, 168]), k * 0.09); });
  const crow = each((f, k, x) => { stroke(x, [mix(f[33], f[143], 0.6), f[143], f[34]], k * 0.09); stroke(x, [mix(f[263], f[372], 0.6), f[372], f[264]], k * 0.09); });
  const smile = each((f, k, x) => { stroke(x, line(f, [129, 203, 206, 216, 212]), k * 0.06); stroke(x, line(f, [358, 423, 426, 436, 432]), k * 0.06); });
  const mario = each((f, k, x) => { stroke(x, line(f, [57, 212, 202, 204]), k * 0.055); stroke(x, line(f, [287, 432, 422, 424]), k * 0.055); });
  // Ce qui fait la forme du visage : arête et ailes du nez, creux des yeux, bord des lèvres. Le lissage fort n'y touche pas,
  // sinon le nez s'aplatit et prend la couleur de l'ombre des yeux.
  const shape = each((f, k, x, poly) => { poly(line(f, [168, 193, 122, 196, 236, 129, 98, 97, 2, 326, 327, 358, 456, 419, 351, 417])); EYES.forEach((id) => stroke(x, [...line(f, id), f[id[0]]], k * 0.085)); stroke(x, [...line(f, LIPS_OUT), f[LIPS_OUT[0]]], k * 0.04); });
  // Cou : sous la mâchoire, sur une demi-hauteur de visage.
  const neck = each((f, k, _x, poly) => { const jaw = line(f, [172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397]), yb = f[152][1] + (k * 0.5) / H; poly([...jaw, [jaw[jaw.length - 1][0], yb], [jaw[0][0], yb]]); });
  return { cheek: soft(cheek, 0.045), contour: soft(contour, 0.026), glow: soft(glow, 0.018), front: soft(front, 0.012), crow: soft(crow, 0.014), smile: soft(smile, 0.014), lion: soft(lion, 0.014), mario: soft(mario, 0.014), neck: soft(neck, 0.03), shape: soft(shape, 0.02) };
}

/** Taches : points sombres ou rouges, ronds, isolés sur la peau. Les lignes (rides, cheveux) sont écartées. */
function findSpots(L: Float32Array, R: Float32Array, M: Float32Array, under: Float32Array, shape: Float32Array, w: number, h: number, T: number, body: boolean, ox: number, oy: number, W: number, H: number, head: Head, px: Uint16Array): Spot[] {
  const out: { x: number; y: number; r: number; score: number; mole: boolean }[] = [], bad = new Float32Array(L.length);
  const red = new Float32Array(L.length); for (let i = 0; i < red.length; i++) red[i] = -L[i] + 0.8 * R[i];
  for (const k of [0.0045, 0.007, 0.011, 0.016]) {
    const s = T * k; if (s < 0.75) continue;
    const a = skinBlur(red, M, w, h, s), b = skinBlur(red, M, w, h, s * 2.4), D = new Float32Array(L.length), mm: number[] = [];
    for (let i = 0; i < D.length; i++) { D[i] = a[i] - b[i]; if (M[i] > 0.95 && i % 7 === 0) mm.push(Math.abs(D[i])); }
    if (mm.length < 60) continue; const noise = Math.max(0.006, median(mm) * 1.48); for (let i = 0; i < D.length; i++) bad[i] = Math.max(bad[i], D[i] / noise); const st = Math.max(1, Math.round(s * 0.7)), R0 = Math.max(1, Math.round(s));
    for (let y = st * 2; y < h - st * 2; y++) for (let x = st * 2; x < w - st * 2; x++) {
      const i = y * w + x, v = D[i]; if (v < noise * 2.6 || v < 0.022 || M[i] < 0.9) continue;
      let top = true; for (let j = -R0; j <= R0 && top; j++) for (let q = -R0; q <= R0; q++) if (D[i + j * w + q] > v) { top = false; break; }
      if (!top) continue;
      // Forme : même chute de tous les côtés pour une tache, dans un seul sens pour un trait.
      const e = st * 2, xx = 2 * v - D[i - e] - D[i + e], yy = 2 * v - D[i - e * w] - D[i + e * w], xy = (D[i - e * w - e] + D[i + e * w + e] - D[i - e * w + e] - D[i + e * w - e]) / 4, tr = xx + yy, dt = Math.sqrt(Math.max(0, ((xx - yy) / 2) ** 2 + xy * xy)), lo = tr / 2 - dt, hi = tr / 2 + dt;
      if (lo < hi * 0.5) continue;
      const deep = skinAt(L, w, i, st) - ring(L, M, w, h, x, y, s * 3.2), hue = skinAt(R, w, i, st) - ring(R, M, w, h, x, y, s * 3.2);
      // Rayon réel : on s'éloigne du centre jusqu'à retrouver la peau d'autour.
      const far = ring(red, M, w, h, x, y, s * 5), top0 = skinAt(red, w, i, 1) - far; let r = s * 1.4; while (r < s * 4.5 && ring(red, M, w, h, x, y, r) - far > Math.max(0.018, top0 * 0.14)) r += Math.max(0.6, s * 0.25);
      // La réparation reste sur la peau : jamais sur un œil, un sourcil, une lèvre ou un cheveu.
      r = Math.min(r * 1.35 + 1, T * 0.045); while (r > s * 1.2 && !clear(M, w, h, x, y, r)) r *= 0.88; if (r <= s * 1.2) continue;
      // Sur le nez, au creux des yeux, au bord des lèvres : une grande tache pâle est une ombre du visage, pas un bouton.
      if (shape[i] > 0.5 && r > T * 0.02) continue;
      out.push({ x, y, r, score: (v / noise) * (0.7 + 0.3 * Math.min(1, lo / hi)) * (1 - 0.5 * under[i]) * (1 - 0.5 * shape[i]), mole: deep < -0.55 && hue < 0.55 * -deep });
    }
  }
  out.sort((a, b) => b.score - a.score); const kept: typeof out = [];
  for (const c of out) { if (kept.length >= (body ? 160 : 260)) break; if (!kept.some((q) => Math.hypot(q.x - c.x, q.y - c.y) < Math.max(q.r, c.r) * 0.85)) kept.push(c); }
  const long = Math.max(W, H);
  // La peau recopiée vient d'un endroit sain : ni une autre tache, ni une mèche, ni un bord.
  const near = (r: number) => (u: number, v: number) => { const X = u * W - ox, Y = v * H - oy, e = Math.max(1, r / 3); let c = 0, n = 0; for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) { const a = Math.round(X + k * e * 1.2), b = Math.round(Y + j * e * 1.2); n++; if (a < 0 || b < 0 || a >= w || b >= h || M[b * w + a] < 0.5) c += 3; else c += Math.max(0, bad[b * w + a] - 1.5) * 0.12; } return c / n; };
  return kept.map((c) => { const p: Pt = [(c.x + 0.5 + ox) / W, (c.y + 0.5 + oy) / H]; return { heal: makeHeal(px, head.w, head.h, [p], c.r / long, false, null, 0.5, 1, near(c.r)), score: c.score, mole: c.mole, body, x: p[0], y: p[1] }; });
}
const skinAt = (v: Float32Array, w: number, i: number, r: number) => { let a = 0, n = 0; for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { a += v[i + y * w + x]; n++; } return a / n; };
/** Tout le disque est sur de la peau. */
const clear = (m: Float32Array, w: number, h: number, x: number, y: number, r: number) => { for (const q of [1.05, 0.6]) for (let k = 0; k < 24; k++) { const X = Math.round(x + Math.cos((k / 24) * 6.2832) * r * q), Y = Math.round(y + Math.sin((k / 24) * 6.2832) * r * q); if (X < 0 || Y < 0 || X >= w || Y >= h || m[Y * w + X] < 0.5) return false; } return true; };
const ring = (v: Float32Array, m: Float32Array, w: number, h: number, x: number, y: number, r: number) => { const a: number[] = []; for (let k = 0; k < 24; k++) { const X = Math.round(x + Math.cos((k / 24) * 6.2832) * r), Y = Math.round(y + Math.sin((k / 24) * 6.2832) * r); if (X >= 0 && Y >= 0 && X < w && Y < h && m[Y * w + X] > 0.6) a.push(v[Y * w + X]); } return a.length ? median(a) : v[y * w + x]; };

export const NOBODY = "aucune personne trouvée sur cette photo";

/** Image de travail de la reconnaissance : la photo entière, développée sans réglage. */
export function guideOf(eng: Engine, d: Dev) { const n = newDev(); n.adj.ev = d.adj.ev; n.adj.sh = 25; return eng.snapshot(n, 1600, true); }
/** Prépare le portrait de la photo ouverte dans ce moteur. */
export async function prepare(eng: Engine, d: Dev, scan?: Promise<Scan>): Promise<void> {
  if (eng.maps) return; const head = eng.head!, px = eng.orig!, s = await (scan ?? scanPeople(guideOf(eng, d)));
  const m = await analyse(s, head, px, eng.mw, eng.mh, (l) => bakeHeals(px.slice(), head.w, head.h, l), d.portrait.moles); if (eng.head === head) eng.setMaps(m);
}

/** Analyse complète. `bake` rend l'aperçu réparé : les mesures de peau ignorent les boutons. */
export async function analyse(s: Scan, head: Head, px: Uint16Array, W: number, H: number, bake: (l: Heal[]) => Uint16Array, moles = true): Promise<Maps> {
  if (s.person < 0.0015 && !s.faces.length) throw new Error(NOBODY);
  const [hair, bodyM, faceM] = skinMasks(s, W, H); await pause();
  const w2 = Math.ceil(W / 2), h2 = Math.ceil(H / 2), Z = { ...facial(s, W, H), ...makeup(s, w2, h2) }; await pause();
  const beard = beardMask(s, W, H), ink = tattooMask(s, W, H), inked = ink.some((v) => v > 128); await pause();
  const first = planes(head, px, W, H), F = new Float32Array(W * H), C = new Float32Array(W * H), near = new Float32Array(W * H), side = new Float32Array(W * H); let nb = 0;
  for (const f of s.faces) { const b = boxOf(f, W, H), p = tall(f, W, H) * 0.4, z = win(b.x - p, b.y - p, b.x + b.w + p, b.y + b.h + p, W, H), e = p * 0.6; for (let y = z.y; y < z.y + z.h; y++) for (let x = z.x; x < z.x + z.w; x++) { const q = y * W + x; near[q] = Math.max(near[q], ss(0, e, Math.min(x - b.x + p, b.x + b.w + p - x)) * ss(0, e, Math.min(y - b.y + p, b.y + b.h + p - y))); } }
  // Visage vu sans ses points (de profil, trop petit) : traité comme la peau du corps, sans y chercher de boutons.
  for (let i = 0; i < F.length; i++) { const k = 1 - Math.min(1, Z.holes[i] / 255), f = faceM[i] / 255; F[i] = f * k * near[i]; side[i] = f * (1 - near[i]); C[i] = Math.max(bodyM[i] / 255, side[i]) * k; }
  // Vraie peau seulement : une cravate, une barbe ou un tissu pris pour de la peau n'a ni sa couleur, ni sa lumière.
  const tone = (m: Float32Array) => { const v: number[][] = [[], [], []]; for (let i = 0; i < m.length; i += 5) if (m[i] > 0.9) { v[0].push(first.L[i]); v[1].push(first.R[i]); v[2].push(first.B[i]); } return v[0].length > 40 ? v.map(median) : null; };
  const keepSkin = (m: Float32Array, t: number[] | null, far: number) => { if (!t) return; const d = new Float32Array(m.length); for (let i = 0; i < d.length; i++) if (m[i] > 0) d[i] = Math.hypot(first.R[i] - t[1], 0.6 * (first.B[i] - t[2])); const e = gauss(d, W, H, Math.max(W, H) * 0.0015); for (let i = 0; i < m.length; i++) if (m[i] > 0) m[i] *= (1 - ss(far, far * 1.7, e[i])) * ss(-3.4, -2.3, first.L[i] - Math.min(t[0], dark)); };
  // Plusieurs personnes : la lumière de référence est celle du visage le plus sombre, pour ne pas sortir sa peau des cartes.
  const bareC = inked ? C.slice() : C, tf = tone(F), dark = Math.min(tf?.[0] ?? Infinity, ...s.faces.map((f) => { const b = boxOf(f, W, H), v: number[] = []; for (let y = Math.max(0, Math.floor(b.y)); y < Math.min(H, b.y + b.h); y += 2) for (let x = Math.max(0, Math.floor(b.x)); x < Math.min(W, b.x + b.w); x += 2) if (F[y * W + x] > 0.9) v.push(first.L[y * W + x]); return v.length > 40 ? median(v) : Infinity; }));
  keepSkin(F, tf, 0.9); keepSkin(C, tf ?? tone(C), tf ? 0.85 : 1); for (const v of C) nb += v;
  // La barbe et les tatouages ne sont pas lissés : ils gardent leurs poils et leurs traits.
  for (let i = 0; i < F.length; i++) { const k = 1 - beard[i] / 255; F[i] *= k; C[i] *= k; }
  if (inked) for (let i = 0; i < C.length; i++) C[i] *= 1 - ink[i] / 255;
  // Taille de référence de la peau du corps : celle des visages, à défaut la taille des zones de peau.
  const hs = s.faces.map((f) => tall(f, W, H)), ref = hs.length ? median([...hs]) : Math.min(Math.max(W, H) * 0.35, Math.sqrt(nb) * 0.9);
  const areas: { z: Win; t: number; body: boolean }[] = s.faces.map((f, i) => { const b = boxOf(f, W, H), p = hs[i] * 0.45; return { z: win(b.x - p, b.y - p, b.x + b.w + p, b.y + b.h + p, W, H), t: hs[i], body: false }; });
  if (nb > 200) { let x0 = W, y0 = H, x1 = 0, y1 = 0; for (let i = 0; i < C.length; i++) if (C[i] > 0.3) { const x = i % W, y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } const p = ref * 0.2; areas.unshift({ z: win(x0 - p, y0 - p, x1 + p, y1 + p, W, H), t: ref, body: true }); }

  const spots: Spot[] = [], shapeF = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) shapeF[y * W + x] = Z.shape[Math.min(h2 - 1, y >> 1) * w2 + Math.min(w2 - 1, x >> 1)] / 255;
  for (const a of areas) {
    await pause(); const M = crop(a.body ? C : F, W, a.z), L = crop(first.L, W, a.z), R = crop(first.R, W, a.z);
    // On s'éloigne des bords : cils, narines, bijoux et vêtements ne sont pas des boutons.
    const inner = gauss(M, a.z.w, a.z.h, a.t * 0.009); const sd = a.body ? crop(side, W, a.z) : null; for (let i = 0; i < M.length; i++) M[i] = sd && sd[i] > 0.05 ? 0 : ss(0.84, 0.96, inner[i]) * M[i];
    if (a.t > 70) spots.push(...findSpots(L, R, M, crop(Z.under, W, a.z).map((v) => v / 255), a.body ? new Float32Array(a.z.w * a.z.h) : crop(shapeF, W, a.z), a.z.w, a.z.h, a.t, a.body, a.z.x, a.z.y, W, H, head, px));
  }
  await pause(); const gone = moles ? spots.filter((q) => !q.mole) : spots, long = Math.max(W, H);
  const fixed = gone.length ? planes(head, bake(gone.map((q) => q.heal)), W, H, first, gone.map((q) => { const r = q.heal.r * long + 2; return win(q.x * W - r, q.y * H - r, q.x * W + r, q.y * H + r, W, H); })) : first; await pause();

  const A = new Uint16Array(W * H * 4), B = new Uint16Array(W * H * 4), face = new Float32Array(W * H), body = new Float32Array(W * H), mean: Record<string, number[][]> = { f: [[], [], []], c: [[], [], []] };
  for (let i = 0; i < W * H; i++) A[i * 4] = toHalf(fixed.L[i]);
  for (const a of areas) {
    await pause(); const { w, h } = a.z, n = w * h, M = crop(a.body ? C : F, W, a.z), L = crop(fixed.L, W, a.z), R = crop(fixed.R, W, a.z), U = crop(fixed.B, W, a.z);
    // Ce qui est bien plus sombre que la peau autour (narine, mèche, ombre dure) n'entre pas dans les moyennes.
    const rough = skinBlur(L, M, w, h, a.t * 0.05), K = new Float32Array(n); for (let i = 0; i < n; i++) K[i] = M[i] * (1 - ss(1.2, 2, Math.abs(L[i] - rough[i])));
    // Les taches trouvées (boutons, grains de beauté) ne comptent pas dans les moyennes : la peau « propre » est la même, qu'on les efface ou non,
    // et le lissage ne dépend jamais de la peau recopiée par une réparation.
    for (const q of spots) { const X = q.x * W - a.z.x, Y = q.y * H - a.z.y, r = q.heal.r * long * 1.2 + 1; if (X < -r || Y < -r || X > w + r || Y > h + r) continue; for (let y = Math.max(0, Math.floor(Y - r)); y <= Math.min(h - 1, Y + r); y++) for (let x = Math.max(0, Math.floor(X - r)); x <= Math.min(w - 1, X + r); x++) K[y * w + x] *= ss(0.75, 1, Math.hypot(x - X, y - Y) / r); }
    const G: Float32Array[] = []; for (const k of [0.095, 0.03, 0.0095, 0.0032]) G.unshift(skinBlur(L, K, w, h, a.t * k, undefined, G[0]));
    // Barbe, mèches, bijoux : bien plus de relief que la peau ; on n'y touche pas.
    const rel = new Float32Array(n), some: number[] = []; for (let i = 0; i < n; i++) rel[i] = Math.abs(L[i] - G[1][i]); const E = skinBlur(rel, M, w, h, a.t * 0.012); for (let i = 0; i < n; i += 5) if (M[i] > 0.9) some.push(E[i]); const med = Math.max(0.012, median(some) || 0.02);
    const cr = skinBlur(R, K, w, h, a.t * 0.012), cb = skinBlur(U, K, w, h, a.t * 0.012), lr: number[] = [], lb: number[] = [], ll: number[] = [];
    for (let i = 0; i < n; i += 3) if (K[i] > 0.9) { lr.push(cr[i]); lb.push(cb[i]); ll.push(G[2][i]); }
    const tr = median(lr) || 0, tb = median(lb) || 0, sl = [...ll].sort((x, y) => x - y), lit = sl[Math.floor(sl.length * 0.6)] ?? 0, sure = lr.length >= 20; if (sure) { const to = a.body ? mean.c : mean.f; to[0].push(tr); to[1].push(tb); to[2].push(lit); }
    // Teinte visée : celle de la peau du voisinage large, ramenée vers la teinte médiane.
    const wr = skinBlur(cr, K, w, h, a.t * 0.16), wb = skinBlur(cb, K, w, h, a.t * 0.16);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, q = (y + a.z.y) * W + x + a.z.x, m = M[i] * (1 - ss(med * 3, med * 5.5, E[i])), dst = a.body ? body : face; if (M[i] <= 0.004 || (!a.body && face[q] > m) || (a.body ? false : M[i] < body[q])) continue;
      dst[q] = Math.max(dst[q], m); const o = q * 4;
      A[o] = toHalf(G[0][i]); A[o + 1] = toHalf(G[1][i] - G[0][i]); A[o + 2] = toHalf(G[2][i] - G[1][i]); A[o + 3] = toHalf(G[3][i] - G[2][i]);
      B[o] = toHalf((sure ? tr * 0.25 + wr[i] * 0.75 : wr[i]) - cr[i]); B[o + 1] = toHalf((sure ? tb * 0.25 + wb[i] * 0.75 : wb[i]) - cb[i]);
    }
  }
  await pause();
  // Cernes : la zone sous l'œil est ramenée vers la lumière et la couleur de la pommette juste en dessous.
  const lift = new Float32Array(W * H);
  s.faces.forEach((f, k) => { for (const [low, eye] of [[[118, 119, 120, 50, 101, 205], [145, 111, 128]], [[347, 348, 349, 280, 330, 425], [374, 340, 357]]]) {
    const v: number[] = []; for (const id of low) { const X = Math.round(f[id][0] * W), Y = Math.round(f[id][1] * H), r = Math.max(1, Math.round(hs[k] * 0.012)); for (let y = Y - r; y <= Y + r; y++) for (let x = X - r; x <= X + r; x++) if (x >= 0 && y >= 0 && x < W && y < H && F[y * W + x] > 0.8) v.push(fixed.L[y * W + x]); }
    if (v.length < 8) continue; const l = median(v), xs = eye.map((i) => f[i][0] * W), ys = eye.map((i) => f[i][1] * H), p = hs[k] * 0.09, z = win(Math.min(...xs) - p, Math.min(...ys) - p, Math.max(...xs) + p, Math.max(...ys) + p, W, H);
    const T = halfTable(); for (let y = z.y; y < z.y + z.h; y++) for (let x = z.x; x < z.x + z.w; x++) { const q = y * W + x; if (Z.under[q] < 2) continue; const o = q * 4, here = T[A[o]] + T[A[o + 1]]; lift[q] = Math.min(0.75, Math.max(0, l - 0.06 - here)); }
  } });
  for (const a of areas) if (!a.body) { const g = gauss(crop(lift, W, a.z), a.z.w, a.z.h, a.t * 0.006); for (let y = 0; y < a.z.h; y++) for (let x = 0; x < a.z.w; x++) { const q = (y + a.z.y) * W + x + a.z.x; if (Z.under[q] > 1) B[q * 4 + 2] = toHalf(g[y * a.z.w + x]); } }

  // Dents : ce qui est clair et peu rouge entre les lèvres.
  const teeth = new Float32Array(W * H);
  s.faces.forEach((f, k) => { const b = boxOf(line(f, LIPS_IN), W, H), z = win(b.x - 2, b.y - 2, b.x + b.w + 2, b.y + b.h + 2, W, H), v: number[] = [], c: number[] = []; if (b.h < hs[k] * 0.012) return;
    for (let y = z.y; y < z.y + z.h; y++) for (let x = z.x; x < z.x + z.w; x++) { const q = y * W + x; if (Z.mouth[q] > 200) { v.push(first.L[q]); c.push(first.R[q]); } } if (v.length < 12) return;
    v.sort((x, y) => x - y); c.sort((x, y) => x - y); const hi = v[Math.floor(v.length * 0.9)], lo = c[Math.floor(c.length * 0.12)];
    const t = crop(teeth, W, z); for (let y = 0; y < z.h; y++) for (let x = 0; x < z.w; x++) { const q = (y + z.y) * W + x + z.x; t[y * z.w + x] = (Z.mouth[q] / 255) * ss(hi - 2.4, hi - 1.3, first.L[q]) * (1 - ss(lo + 0.35, lo + 0.75, first.R[q])); }
    const g = gauss(t, z.w, z.h, hs[k] * 0.003); for (let y = 0; y < z.h; y++) for (let x = 0; x < z.w; x++) teeth[(y + z.y) * W + x + z.x] = g[y * z.w + x]; });

  // Cheveux : mèches lissées et cheveux isolés.
  await pause(); const hm = hairMaps(fixed.L, Float32Array.from(hair, (v) => v / 255), F.map((v, i) => Math.max(v, C[i])), Float32Array.from(Z.holes, (v, i) => Math.max(v, beard[i], ink[i]) / 255), W, H, ref);
  for (let i = 0; i < W * H; i++) B[i * 4 + 3] = toHalf(hm.target[i]);
  const zones = [0, 1].map(() => new Uint8Array(W * H * 4)), wide = [0, 1, 2, 3].map(() => new Uint8Array(w2 * h2 * 4)), by = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v)));
  for (let i = 0, o = 0; i < W * H; i++, o += 4) {
    const f = F[i], u = 1 - Math.min(1, Z.holes[i] / 255);
    zones[0][o] = by(face[i]); zones[0][o + 1] = by(body[i] * (1 - face[i])); zones[0][o + 2] = by((Z.under[i] / 255) * Math.min(1, f * 1.5)); zones[0][o + 3] = Math.round(hair[i] * u);
    zones[1][o] = Math.round(Z.iris[i]); zones[1][o + 1] = Math.round(Z.white[i]); zones[1][o + 2] = by(teeth[i]); zones[1][o + 3] = Math.round(Z.lips[i]);
  }
  for (let y = 0, i = 0; y < h2; y++) for (let x = 0; x < w2; x++, i++) {
    const o = i * 4, q = Math.min(H - 1, Math.round(((y + 0.5) * H) / h2 - 0.5)) * W + Math.min(W - 1, Math.round(((x + 0.5) * W) / w2 - 0.5)), f = F[q], on = Math.min(1, face[q] * 1.2) / 255, k = f / 255;
    wide[0][o] = by(Z.front[i] * on); wide[0][o + 1] = by(Z.crow[i] * on); wide[0][o + 2] = by(Z.smile[i] * on); wide[0][o + 3] = by(Z.cheek[i] * k);
    wide[1][o] = by(Z.contour[i] * k); wide[1][o + 1] = by(Z.glow[i] * k); wide[1][o + 2] = Math.round(Z.brows[q]); wide[1][o + 3] = Math.round(Z.shape[i]); wide[2][o] = beard[q]; wide[3][o] = by(Z.lion[i] * on); wide[3][o + 1] = by(Z.mario[i] * on); wide[3][o + 2] = by((Z.neck[i] / 255) * Math.min(1, body[q] * (1 - face[q]) * 1.2));
    { const X = Math.min(W - 1, x * 2), Y = Math.min(H - 1, y * 2), X1 = Math.min(W - 1, X + 1), Y1 = Math.min(H - 1, Y + 1); wide[2][o + 2] = by(Math.max(hm.stray[Y * W + X], hm.stray[Y * W + X1], hm.stray[Y1 * W + X], hm.stray[Y1 * W + X1])); }
  }
  // Tatouage : la peau nue tout autour, étendue dessous de proche en proche.
  const D = new Uint16Array(W * H * 4); for (let i = 0; i < W * H; i++) D[i * 4 + 3] = toHalf(hm.smooth[i]);
  const bands = [A, B, D];
  if (inked) {
    const grown = gauss(Float32Array.from(ink, (v) => v / 255), W, H, ref * 0.018).map((v) => Math.min(1, v * 5)), K = C.map((v, i) => v * (1 - grown[i])), fill = [fixed.L, fixed.R, fixed.B].map((v) => { let o: Float32Array | null = null; for (const k of [0.5, 0.2, 0.08, 0.035]) { const n = gauss(K, W, H, ref * k), b = skinBlur(v, K, W, H, ref * k, n); if (!o) o = b; else for (let i = 0; i < o.length; i++) o[i] += (b[i] - o[i]) * ss(0.03, 0.3, n[i]); } return o!; });
    for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) D[i * 4 + c] = toHalf(fill[c][i]);
    for (let y = 0, i = 0; y < h2; y++) for (let x = 0; x < w2; x++, i++) { const q = Math.min(H - 1, y * 2) * W + Math.min(W - 1, x * 2); wide[2][i * 4 + 1] = by(grown[q] * Math.min(1, bareC[q] * 1.2)); }
  }
  const m = [0, 1, 2].map((k) => (mean.f[k].length && mean.c[k].length ? median([...mean.f[k]]) - median([...mean.c[k]]) : 0));
  const src = mean.f[0].length ? mean.f : mean.c, skinTone = [0, 1, 2].map((k) => (src[k].length ? median([...src[k]]) : 0)) as [number, number, number];
  return { zones, wide, bands, tone: skinTone, match: [m[0], m[1], Math.min(0.5, Math.max(-0.5, m[2]))], spots: spots.sort((a, b) => b.score - a.score), faces: s.faces.length, moles };
}

/** Teint sous la pipette, dans les mêmes unités que les cartes. */
export function toneAt(head: Head, px: Uint16Array, W: number, H: number, p: Pt): [number, number, number] {
  const r = Math.max(2, Math.round(Math.max(W, H) * 0.004)), z = win(p[0] * W - r, p[1] * H - r, p[0] * W + r, p[1] * H + r, W, H), P = planes(head, px, W, H, undefined, [z]);
  return [P.R, P.B, P.L].map((v) => median([...crop(v, W, z)])) as [number, number, number];
}

/** Taches effacées pour ces réglages. Le curseur baisse le seuil : les plus visibles partent d'abord. */
export function spotHeals(m: Maps, p: Portrait): Spot[] {
  if (!p.on) return []; const pick = (v: number) => { v *= p.impact / 100; return v <= 0 ? Infinity : 2.8 + 12.6 * (1 - v / 100) ** 1.6; }, f = pick(p.v.f_spot), b = pick(p.v.b_spot);
  return m.spots.filter((q) => q.score >= (q.body ? b : f) && !(q.mole && p.moles) && !p.keep.some((k) => Math.hypot(k[0] - q.x, k[1] - q.y) < q.heal.r * 0.6));
}
