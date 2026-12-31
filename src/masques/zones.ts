// Masques de Looks : contours recalés sur la photo, choix par couleur. Tout se calcule sur l'ordinateur.

export type Pt = [number, number];
export interface Guide { w: number; h: number; data: Uint8ClampedArray }

/** Flou carré (moyenne), bords compris. */
export function boxBlur(s: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(s.length), o = new Float32Array(s.length); r = Math.max(1, Math.min(r, Math.min(w, h) - 1));
  for (let y = 0; y < h; y++) {
    let a = 0, n = 0; const q = y * w;
    for (let x = 0; x <= r && x < w; x++) { a += s[q + x]; n++; }
    for (let x = 0; x < w; x++) { t[q + x] = a / n; if (x + r + 1 < w) { a += s[q + x + r + 1]; n++; } if (x - r >= 0) { a -= s[q + x - r]; n--; } }
  }
  const a = new Float64Array(w); let n = 0;
  for (let y = 0; y <= r && y < h; y++) { for (let x = 0; x < w; x++) a[x] += t[y * w + x]; n++; }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) o[y * w + x] = a[x] / n;
    if (y + r + 1 < h) { const q = (y + r + 1) * w; for (let x = 0; x < w; x++) a[x] += t[q + x]; n++; }
    if (y - r >= 0) { const q = (y - r) * w; for (let x = 0; x < w; x++) a[x] -= t[q + x]; n--; }
  }
  return o;
}

export const combine = {
  add: (a: Uint8Array, b: Uint8Array) => a.map((v, i) => Math.max(v, b[i])),
  sub: (a: Uint8Array, b: Uint8Array) => a.map((v, i) => Math.round((v * (255 - b[i])) / 255)),
  and: (a: Uint8Array, b: Uint8Array) => a.map((v, i) => Math.round((v * b[i]) / 255)),
  invert: (a: Uint8Array) => a.map((v) => 255 - v),
};

export function resizeMask(m: ArrayLike<number>, w: number, h: number, W: number, H: number): Float32Array {
  const o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      o[y * W + x] = (m[y0 * w + x0] * (1 - tx) + m[y0 * w + x1] * tx) * (1 - ty) + (m[y1 * w + x0] * (1 - tx) + m[y1 * w + x1] * tx) * ty;
    }
  }
  return o;
}

/** Filtre guidé en couleur : le masque (0 à 1, taille du guide) s'accroche aux vrais contours de la photo. */
export const guided = (m: Float32Array, g: Guide, r: number, eps: number): Float32Array => guide({ width: g.w, height: g.h, data: g.data }, r, eps)(m);
/** Le même, préparé une fois pour plusieurs masques de la même photo. */
export function guide(p: { width: number; height: number; data: ArrayLike<number> }, r: number, eps: number): (m: Float32Array) => Float32Array {
  const g = { w: p.width, h: p.height, data: p.data };
  const n = g.w * g.h, B = (f: (i: number) => number) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = f(i); return boxBlur(a, g.w, g.h, r); };
  const R = new Float32Array(n), G = new Float32Array(n), U = new Float32Array(n);
  for (let i = 0; i < n; i++) { R[i] = g.data[i * 4] / 255; G[i] = g.data[i * 4 + 1] / 255; U[i] = g.data[i * 4 + 2] / 255; }
  const mr = boxBlur(R, g.w, g.h, r), mg = boxBlur(G, g.w, g.h, r), mb = boxBlur(U, g.w, g.h, r);
  const rr = B((i) => R[i] * R[i]), rg = B((i) => R[i] * G[i]), rb = B((i) => R[i] * U[i]), gg = B((i) => G[i] * G[i]), gb = B((i) => G[i] * U[i]), bb = B((i) => U[i] * U[i]);
  return (m) => {
  const mp = boxBlur(m, g.w, g.h, r), pr = B((i) => m[i] * R[i]), pg = B((i) => m[i] * G[i]), pb = B((i) => m[i] * U[i]);
  const ar = new Float32Array(n), ag = new Float32Array(n), ab = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = rr[i] - mr[i] * mr[i] + eps, c = rg[i] - mr[i] * mg[i], d = rb[i] - mr[i] * mb[i], e = gg[i] - mg[i] * mg[i] + eps, f = gb[i] - mg[i] * mb[i], k = bb[i] - mb[i] * mb[i] + eps;
    const x = pr[i] - mp[i] * mr[i], y = pg[i] - mp[i] * mg[i], z = pb[i] - mp[i] * mb[i];
    const A = e * k - f * f, C = f * d - c * k, D = c * f - e * d, det = a * A + c * C + d * D || 1e-12;
    ar[i] = (A * x + C * y + D * z) / det; ag[i] = (C * x + (a * k - d * d) * y + (c * d - a * f) * z) / det; ab[i] = (D * x + (c * d - a * f) * y + (a * e - c * c) * z) / det;
    b[i] = mp[i] - ar[i] * mr[i] - ag[i] * mg[i] - ab[i] * mb[i];
  }
  const Ar = boxBlur(ar, g.w, g.h, r), Ag = boxBlur(ag, g.w, g.h, r), Ab = boxBlur(ab, g.w, g.h, r), Bb = boxBlur(b, g.w, g.h, r), o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = Math.min(1, Math.max(0, Ar[i] * R[i] + Ag[i] * G[i] + Ab[i] * U[i] + Bb[i]));
  return o;
  };
}

/** « Améliorer » : contours recalés sur la photo, franchise du bord réglable. Le masque peut être plus grand que le guide. */
export function refine(mask: Uint8Array, w: number, h: number, g: Guide, radius: number, eps = 2e-4, crisp = 1.35): Uint8Array {
  const s = resizeMask(mask, w, h, g.w, g.h); for (let i = 0; i < s.length; i++) s[i] /= 255;
  const f = guided(s, g, Math.max(1, Math.round((radius * g.w) / w)), eps), k = resizeMask(f, g.w, g.h, w, h), o = new Uint8Array(w * h);
  for (let i = 0; i < o.length; i++) o[i] = Math.round(255 * Math.min(1, Math.max(0, (k[i] - 0.5) * crisp + 0.5)));
  return o;
}

export const toLab = (r: number, g: number, b: number): [number, number, number] => {
  const f = (v: number) => (v / 255) ** 2.2, R = f(r), G = f(g), B = f(b);
  const l = Math.cbrt(0.4122 * R + 0.5363 * G + 0.0514 * B), m = Math.cbrt(0.2119 * R + 0.6807 * G + 0.1074 * B), s = Math.cbrt(0.0883 * R + 0.2817 * G + 0.63 * B);
  return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
};

const d2 = (lab: Float32Array, i: number, c: number[]) => 0.55 * (lab[i * 3] - c[0]) ** 2 + 2.4 * ((lab[i * 3 + 1] - c[1]) ** 2 + (lab[i * 3 + 2] - c[2]) ** 2);
/** Couleurs peintes résumées en 6 groupes au plus, avec ce qui a servi à les trouver. */
export function tints(painted: Uint8Array, w: number, h: number, g: Guide) {
  const n = g.w * g.h, lab = new Float32Array(n * 3), seed = resizeMask(painted, w, h, g.w, g.h), seeds: number[] = [];
  for (let i = 0; i < n; i++) { const c = toLab(g.data[i * 4], g.data[i * 4 + 1], g.data[i * 4 + 2]); lab.set(c, i * 3); if (seed[i] > 150) seeds.push(i); }
  const K = Math.min(6, seeds.length), C: number[][] = Array.from({ length: K }, (_, k) => { const i = seeds[Math.floor(((k + 0.5) * seeds.length) / K)] * 3; return [lab[i], lab[i + 1], lab[i + 2]]; });
  const sub = seeds.filter((_, i) => i % Math.max(1, Math.floor(seeds.length / 4000)) === 0); let keep = C;
  if (K) for (let it = 0; it < 6; it++) {
    const acc = keep.map(() => [0, 0, 0, 0]);
    for (const i of sub) { let b = 0, bd = Infinity; keep.forEach((c, k) => { const d = d2(lab, i, c); if (d < bd) { bd = d; b = k; } }); const a = acc[b]; a[0] += lab[i * 3]; a[1] += lab[i * 3 + 1]; a[2] += lab[i * 3 + 2]; a[3]++; }
    keep = acc.filter((a) => a[3] > sub.length * 0.04).map((a) => [a[0] / a[3], a[1] / a[3], a[2] / a[3]]);
  }
  return { keep, lab, seeds };
}

/** Pinceau magique : part des couleurs peintes et s'étend à tout ce qui leur ressemble et qui touche.
 *  `painted` : zone peinte à la taille du masque ; `tol` 0 à 100 ; `everywhere` : aussi les zones séparées. */
export function magic(painted: Uint8Array, w: number, h: number, g: Guide, tol: number, everywhere: boolean): Uint8Array {
  const n = g.w * g.h, { keep, lab, seeds } = tints(painted, w, h, g); if (!seeds.length) return new Uint8Array(w * h);
  const T = (0.02 + (tol / 100) * 0.2) ** 2, near = (i: number) => { let m = Infinity; for (const c of keep) m = Math.min(m, d2(lab, i, c)); return m; };
  const out = new Float32Array(n);
  if (everywhere) for (let i = 0; i < n; i++) out[i] = near(i) < T ? 1 : 0;
  else {
    const q = new Int32Array(n), seen = new Uint8Array(n); let a = 0, b = 0;
    for (const i of seeds) { q[b++] = i; seen[i] = 1; out[i] = 1; }
    while (a < b) {
      const i = q[a++], x = i % g.w;
      for (const j of [x > 0 ? i - 1 : -1, x < g.w - 1 ? i + 1 : -1, i - g.w, i + g.w]) {
        if (j < 0 || j >= n || seen[j]) continue; seen[j] = 1;
        // Un bord net arrête l'extension, même entre deux couleurs proches.
        const e = 0.55 * (lab[i * 3] - lab[j * 3]) ** 2 + 2.4 * ((lab[i * 3 + 1] - lab[j * 3 + 1]) ** 2 + (lab[i * 3 + 2] - lab[j * 3 + 2]) ** 2);
        if (near(j) < T && e < T * 0.6) { out[j] = 1; q[b++] = j; }
      }
    }
  }
  // Petits trous bouchés, bord recalé sur la photo.
  const s = boxBlur(out, g.w, g.h, 2); for (let i = 0; i < n; i++) s[i] = s[i] > 0.45 ? 1 : 0;
  const f = guided(s, g, 3, 4e-4), k = resizeMask(f, g.w, g.h, w, h), o = new Uint8Array(w * h);
  for (let i = 0; i < o.length; i++) o[i] = Math.round(255 * Math.min(1, Math.max(0, (k[i] - 0.5) * 1.5 + 0.5)));
  return o;
}
