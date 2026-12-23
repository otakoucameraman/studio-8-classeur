// Développer : barbe et tatouages, repérés par leur lumière, leur couleur et leur relief par rapport à la peau autour.
// Aucun modèle de plus à télécharger : tout part de l'analyse des personnes (ia.ts).
import { boxBlur } from "./engine";
import { LIPS_OUT, boxOf, paint, type Scan } from "./ia";
import { guide, resizeMask } from "./masks";
import type { Pt } from "./types";

const ss = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const median = (v: number[]) => (v.length ? v.sort((a, b) => a - b)[v.length >> 1] : NaN);
const blur = (v: Float32Array, w: number, h: number, r: number) => { r = Math.max(1, Math.round(r)); return boxBlur(boxBlur(v, w, h, r), w, h, r); };
/** Moyenne limitée à une zone. */
const inside = (v: Float32Array, m: Float32Array, w: number, h: number, r: number) => { const a = blur(v.map((x, i) => x * m[i]), w, h, r), n = blur(m, w, h, r); return a.map((x, i) => (n[i] > 1e-3 ? x / n[i] : v[i])); };

interface Small { w: number; h: number; L: Float32Array; R: Float32Array; B: Float32Array; six: Float32Array[]; fine: (m: Float32Array) => Float32Array }
const kept = new WeakMap<Scan, Small>();
/** La photo en petit (1100 px) : lumière et couleur en log2, familles de zones à la même taille. */
function small(s: Scan): Small {
  const old = kept.get(s); if (old) return old;
  const k = Math.min(1, 1100 / Math.max(s.guide.w, s.guide.h)), c = document.createElement("canvas"), f = document.createElement("canvas"); f.width = s.guide.w; f.height = s.guide.h;
  f.getContext("2d")!.putImageData(new ImageData(s.guide.data as Uint8ClampedArray<ArrayBuffer>, s.guide.w, s.guide.h), 0, 0);
  const w = (c.width = Math.round(s.guide.w * k)), h = (c.height = Math.round(s.guide.h * k)), x = c.getContext("2d", { willReadFrequently: true })!; x.imageSmoothingQuality = "high"; x.drawImage(f, 0, 0, w, h);
  const g = x.getImageData(0, 0, w, h), T = Float32Array.from({ length: 256 }, (_, i) => Math.max(0.0012, (i / 255) ** 2.2)), L = new Float32Array(w * h), R = new Float32Array(w * h), B = new Float32Array(w * h);
  for (let i = 0; i < L.length; i++) { const r = T[g.data[i * 4]], v = T[g.data[i * 4 + 1]], b = T[g.data[i * 4 + 2]]; L[i] = Math.log2(0.2126 * r + 0.7152 * v + 0.0722 * b); R[i] = Math.log2(r / v); B[i] = Math.log2(b / v); }
  const o = { w, h, L, R, B, six: s.six.map((m) => resizeMask(m, s.w, s.h, w, h)), fine: guide(g, 3, 3e-4) }; kept.set(s, o); return o;
}
const finish = (m: Float32Array, p: Small, w: number, h: number) => Uint8Array.from(resizeMask(p.fine(m), p.w, p.h, w, h), (v) => Math.round(255 * Math.min(1, Math.max(0, (v - 0.5) * 1.3 + 0.5))));

const JAW = [234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 323, 454];

/** Barbe, moustache et bouc. Rien si le menton et la lèvre du haut sont nus. */
export function beardMask(s: Scan, w: number, h: number): Uint8Array {
  const p = small(s), W = p.w, H = p.h, out = new Float32Array(W * H);
  for (const f of s.faces) {
    const t = Math.hypot((f[10][0] - f[152][0]) * W, (f[10][1] - f[152][1]) * H); if (t < 40) continue; const at = (i: number): Pt => f[i], mix = (a: number, b: number, k: number): Pt => [f[a][0] + (f[b][0] - f[a][0]) * k, f[a][1] + (f[b][1] - f[a][1]) * k];
    // Bas du visage : des oreilles au menton, sous le nez et les pommettes ; ni lèvres, ni narines.
    const low = paint(W, H, (x, poly) => { poly([...JAW.map(at), mix(454, 425, 0.3), mix(425, 426, 0.2), mix(358, 426, 0.3), at(327), mix(2, 0, 0.12), at(98), mix(129, 206, 0.3), mix(205, 206, 0.2), mix(234, 205, 0.3)]); x.fillStyle = "#000"; poly(LIPS_OUT.map(at)); });
    const core = paint(W, H, (_x, poly) => { poly([172, 150, 176, 152, 400, 379, 397, 422, 424, 18, 204, 202].map(at)); poly([mix(216, 206, 0.5), at(203), at(98), mix(2, 0, 0.12), at(327), at(423), mix(436, 426, 0.5), at(269), at(0), at(39)]); });
    // Peau nue de la même personne : pommettes et haut du nez.
    const l: number[] = [], r: number[] = [], b: number[] = [], e: number[] = [], bare = paint(W, H, (_x, poly) => { poly([117, 118, 101, 50, 123].map(at)); poly([346, 347, 330, 280, 352].map(at)); poly([6, 197, 195, 5, 4].map(at)); });
    const q = boxOf(f, W, H), z = { x0: Math.max(0, Math.floor(q.x - t * 0.25)), y0: Math.max(0, Math.floor(q.y)), x1: Math.min(W, Math.ceil(q.x + q.w + t * 0.25)), y1: Math.min(H, Math.ceil(q.y + q.h + t * 1.3)) }, zw = z.x1 - z.x0, zh = z.y1 - z.y0; if (zw < 8 || zh < 8) continue;
    const cut = (v: ArrayLike<number>) => { const o = new Float32Array(zw * zh); for (let y = 0, i = 0; y < zh; y++) for (let x = 0; x < zw; x++) o[i++] = v[(y + z.y0) * W + x + z.x0]; return o; };
    const L = cut(p.L), R = cut(p.R), B = cut(p.B), Lo = cut(low), Co = cut(core), Ba = cut(bare), hair = cut(p.six[1]), skin = cut(p.six[3]), body = cut(p.six[2]);
    const g = blur(L, zw, zh, t * 0.008), dev = blur(L.map((v, i) => Math.abs(v - g[i])), zw, zh, t * 0.014), Ls = blur(L, zw, zh, t * 0.006), Rs = blur(R, zw, zh, t * 0.01), Bs = blur(B, zw, zh, t * 0.01);
    for (let i = 0; i < L.length; i++) if (Ba[i] > 200 && hair[i] < 0.4) { l.push(Ls[i]); r.push(Rs[i]); b.push(Bs[i]); e.push(dev[i]); } if (l.length < 12) continue;
    const L0 = median(l), R0 = median(r), B0 = median(b), E0 = Math.max(0.018, Math.min(median(e), e[e.length >> 2] * 1.3)), sc = new Float32Array(L.length); let n = 0, a = 0;
    for (let i = 0; i < L.length; i++) {
      const dark = ss(0.45, 1.35, L0 - Ls[i]), grain = ss(1.8, 4.5, dev[i] / E0), pale = ss(0.1, 0.45, Math.abs(R0) < 0.15 ? 0 : (R0 - Rs[i]) / Math.max(0.35, R0)) + 0.6 * ss(0.15, 0.6, Bs[i] - B0);
      sc[i] = Math.min(1, dark * Math.min(1, 0.1 + 1.1 * Math.max(grain, pale * Math.min(1, grain + 0.35))) + grain * (0.2 + 0.75 * Math.min(1, pale)) + hair[i] * (Lo[i] / 255) * 0.9);
      if (Co[i] > 200) { n++; a += sc[i] > 0.4 ? 1 : 0; }
    }
    if (!n || a / n < 0.32) continue;
    // Longue barbe : on descend sous le menton tant que ce sont des poils qui se touchent.
    const take = new Float32Array(L.length), stack: number[] = [], cx0 = q.x - z.x0 - t * 0.12, cx1 = cx0 + q.w + t * 0.24, chin = f[152][1] * H - z.y0;
    for (let i = 0; i < L.length; i++) if (Lo[i] > 100) { take[i] = sc[i] * (Lo[i] / 255); if (Math.floor(i / zw) > chin - t * 0.14 && sc[i] > 0.5) stack.push(i); }
    const seen = new Uint8Array(L.length); for (const i of stack) seen[i] = 1;
    while (stack.length) { const i = stack.pop()!, x = i % zw, y = (i / zw) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy, j = Y * zw + X; if (X < 0 || Y < 0 || X >= zw || Y >= zh || seen[j] || X < cx0 || X > cx1 || Y < chin - t * 0.3) continue; const v = Math.max(hair[j], (skin[j] + body[j]) * sc[j]); if (v < 0.5) continue; seen[j] = 1; take[j] = Math.max(take[j], Math.min(1, v * 1.2)); stack.push(j); } }
    const soft = blur(take, zw, zh, t * 0.006); for (let y = 0, i = 0; y < zh; y++) for (let x = 0; x < zw; x++, i++) { const o = (y + z.y0) * W + x + z.x0; out[o] = Math.max(out[o], ss(0.22, 0.62, soft[i])); }
  }
  return finish(out, p, w, h);
}

/** Tatouages : encre aux bords nets, plus sombre ou d'une autre couleur que la peau qui l'entoure. */
export function tattooMask(s: Scan, w: number, h: number): Uint8Array {
  const p = small(s), W = p.w, H = p.h, N = W * H, skin = new Float32Array(N), away = new Uint8Array(N);
  // Hors du visage : barbe, sourcils et maquillage ne sont pas de l'encre.
  for (const f of s.faces) { const b = boxOf(f, W, H), k = b.h * 0.12; for (let y = Math.max(0, Math.floor(b.y - b.h * 0.5)); y < Math.min(H, b.y + b.h + k); y++) for (let x = Math.max(0, Math.floor(b.x - k)); x < Math.min(W, b.x + b.w + k); x++) away[y * W + x] = 1; }
  let area = 0; for (let i = 0; i < N; i++) { const v = away[i] ? 0 : ss(0.35, 0.7, p.six[2][i]); skin[i] = v; area += v; } if (area < N * 0.002) return new Uint8Array(w * h);
  const size = Math.sqrt(area), solid = inside(skin, new Float32Array(N).fill(1), W, H, size * 0.012), core = skin.map((v, i) => (solid[i] > 0.85 ? v : 0));
  // Peau nue du voisinage : les plus clairs l'emportent, l'encre ne tire pas la mesure vers le bas.
  let ref = inside(p.L, core, W, H, size * 0.16), m = core; for (let k = 0; k < 3; k++) { m = core.map((v, i) => v * ss(-0.35, 0.05, p.L[i] - ref[i])); ref = inside(p.L, m, W, H, size * (0.16 - k * 0.03)); }
  const r0 = inside(p.R, m, W, H, size * 0.2), b0 = inside(p.B, m, W, H, size * 0.2), rad = Math.max(1, size * 0.004), L = blur(p.L, W, H, rad), R = blur(p.R, W, H, rad * 1.5), B = blur(p.B, W, H, rad * 1.5);
  const deep = blur(skin, W, H, size * 0.022), near = inside(p.L, core, W, H, size * 0.022), ink = new Float32Array(N), edge = new Float32Array(N);
  for (let i = 0; i < N; i++) if (core[i] > 0) { const d = ref[i] - L[i], c = Math.hypot(R[i] - r0[i], 0.7 * (B[i] - b0[i])), cold = Math.max(0, r0[i] - R[i]) + 0.5 * Math.max(0, B[i] - b0[i]); ink[i] = Math.min(1, ss(0.3, 0.9, d) * ss(0.03, 0.24, cold) + ss(0.45, 1, c) * Math.max(ss(0.05, 0.2, cold), 1 - ss(0.3, 0.7, d))); edge[i] = Math.min(1, Math.abs(L[i] - near[i]) * 2.2) * ss(0.86, 0.97, deep[i]); }
  // Un tatouage est une zone d'encre dense et découpée ; une ombre est unie, un grain de beauté est seul.
  const full = blur(ink, W, H, size * 0.03), cutUp = blur(edge.map((v, i) => v * ink[i]), W, H, size * 0.03), on = blur(core, W, H, size * 0.03), out = new Float32Array(N), deepIn = blur(skin, W, H, size * 0.014); let got = 0;
  for (let i = 0; i < N; i++) if (core[i] > 0) { const k = Math.max(0.15, on[i]); out[i] = ss(0.1, 0.26, full[i] / k) * ss(0.045, 0.12, cutUp[i] / k) * (deepIn[i] > 0.8 ? 1 : 0.55 + 0.45 * ss(0.12, 0.2, cutUp[i] / k)); got += out[i]; }
  if (got < area * 0.006) return new Uint8Array(w * h);
  // Une ombre suit le bord du bras ou des doigts ; l'encre est au milieu de la peau.
  const lab = new Uint8Array(N), q: number[] = [];
  for (let i = 0; i < N; i++) if (out[i] > 0.4 && !lab[i]) { q.length = 0; q.push(i); lab[i] = 1; let rim = 0; for (let k = 0; k < q.length; k++) { const j = q[k], x = j % W; if (deep[j] < 0.93) rim++; if (x && out[j - 1] > 0.4 && !lab[j - 1]) { lab[j - 1] = 1; q.push(j - 1); } if (x < W - 1 && out[j + 1] > 0.4 && !lab[j + 1]) { lab[j + 1] = 1; q.push(j + 1); } if (j >= W && out[j - W] > 0.4 && !lab[j - W]) { lab[j - W] = 1; q.push(j - W); } if (j < N - W && out[j + W] > 0.4 && !lab[j + W]) { lab[j + W] = 1; q.push(j + W); } }
    if (rim / q.length > 0.4 || q.length < area * 0.004) for (const j of q) out[j] = 0; }
  // Le reste du dessin : les traits francs tout proches du morceau trouvé.
  for (let k = 0; k < 3; k++) { const c = blur(out, W, H, size * 0.045); for (let i = 0; i < N; i++) if (c[i] > 0.05 && ink[i] > 0.6 && deep[i] > 0.9) out[i] = 1; }
  // Zone pleine, puis bords ramenés sur l'encre visible.
  const wide = blur(ink.map((v, i) => Math.min(1, v * 1.3) * (out[i] > 0.4 ? 1 : 0)), W, H, size * 0.007); for (let i = 0; i < N; i++) out[i] = out[i] * ss(0.12, 0.4, Math.max(wide[i], ink[i])) * Math.min(1, skin[i] * 1.3);
  return finish(out, p, w, h);
}
