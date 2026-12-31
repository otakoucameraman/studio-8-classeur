// Masques intelligents de Looks : la page (public/studio8/index.html) demande ici, par `s8Masque`, une zone de la photo affichée.
import { objectMask, partsMask, personMask, scanPeople, subjectMask, type Part, type Scan } from "./ia";
import { boxBlur, combine, magic, refine, resizeMask, tints, toLab, type Guide, type Pt } from "./zones";

export type Ask = { g: Guide; w: number; h: number } & (
  | { op: "sujet" | "fond" | "ciel" | "sil" } | { op: "pers"; pt: Part[] }
  | { op: "objet"; pts: Pt[] } | { op: "couleur"; painted: Uint8Array; tol: number });

/** L'analyse d'une photo sert à tous ses masques ; elle disparaît avec l'image de repérage. */
const scans = new WeakMap<Guide, Promise<Scan>>();
function scan(g: Guide): Promise<Scan> {
  let s = scans.get(g); if (!s) { s = scanPeople(g); s.catch(() => scans.delete(g)); scans.set(g, s); } return s;
}

/** Couleurs prises sous le trait, pour une vidéo : la page retrouve elle-même tout ce qui leur ressemble dans chaque image. */
export const teintes = (a: { painted: Uint8Array; g: Guide; w: number; h: number }): number[][] => tints(a.painted, a.w, a.h, a.g).keep;

export async function zone(a: Ask): Promise<Uint8Array> {
  const { g, w, h } = a;
  if (a.op === "objet") return objectMask(g, a.pts, w, h);
  if (a.op === "couleur") return magic(a.painted, w, h, g, a.tol, false);
  const s = await scan(g);
  if (a.op === "pers") { if (s.person < 0.002 && !s.faces.length) throw new Error("Personne n'a été trouvé sur cette photo."); return partsMask(s, a.pt, w, h); }
  if (a.op === "sil") return s.person < 0.002 ? new Uint8Array(w * h) : personMask(g, s, w, h);
  if (a.op === "ciel") return sky(g, s, w, h);
  const m = await subjectMask(g, s, w, h); return a.op === "fond" ? combine.invert(m) : m;
}

/** Ciel : part du haut de l'image et s'étend tant que c'est lisse ; s'arrête aux personnes et aux bords nets, puis reprend les trous entre les branches.
 *  shortcut: sans modèle dédié, un plafond ou un mur uni en haut de l'image compte aussi ; à remplacer par un modèle si cela gêne. */
export function sky(g: Guide, s: Pick<Scan, "w" | "h" | "six">, w: number, h: number): Uint8Array {
  const k = Math.min(1, 720 / Math.max(g.w, g.h)), W = Math.round(g.w * k), H = Math.round(g.h * k), n = W * H;
  const ch = [0, 1, 2].map((c) => { const f = new Float32Array(g.w * g.h); for (let i = 0; i < f.length; i++) f[i] = g.data[i * 4 + c]; return resizeMask(f, g.w, g.h, W, H); });
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), back = resizeMask(s.six[0], s.w, s.h, W, H);
  for (let i = 0; i < n; i++) [L[i], A[i], B[i]] = toLab(ch[0][i], ch[1][i], ch[2][i]);
  const l = boxBlur(L, W, H, 2), a = boxBlur(A, W, H, 2), b = boxBlur(B, W, H, 2), rough = boxBlur(L.map((v, i) => Math.abs(v - l[i])), W, H, 2);
  // L'horizon, même brumeux : la couleur moyenne change entre les six lignes du dessus et les six du dessous.
  const step = new Float32Array(n), R = 6;
  for (const [f, c] of [[l, 0.6], [a, 3], [b, 3]] as const) for (let x = 0; x < W; x++) for (let y = R; y < H - R; y++) {
    let d = 0; for (let j = 1; j <= R; j++) d += f[(y - j) * W + x] - f[(y + j) * W + x]; step[y * W + x] += c * (d / R) ** 2;
  }
  // Reconnu sur plus de la moitié de la largeur : c'est la ligne d'horizon. Elle est prolongée là où la brume l'efface.
  const cut = new Int32Array(W).fill(H);
  for (let y = 20; y < H - 14; y++) {
    let c = 0; for (let x = 0; x < W; x++) for (let j = -8; j <= 8; j++) if (step[(y + j) * W + x] > 0.0025) { c++; break; }
    if (c < W * 0.6) continue;
    for (let x = 0; x < W; x++) for (let j = Math.max(R, y - 40); j < Math.min(H, y + 40); j++) if (step[j * W + x] > 0.0025) { cut[x] = j; break; }
    for (let k = 0; k < 2; k++) { let v = H; for (let q = 0; q < W; q++) { const x = k ? W - 1 - q : q; if (cut[x] < H) v = cut[x]; else if (k || v < H) cut[x] = v; } }
    // Le soleil ou une épaule au-dessus de l'horizon ne le remontent pas : le plus bas des alentours compte.
    const c0 = cut.slice(), z = Math.round(W * 0.09); for (let x = 0; x < W; x++) for (let q = Math.max(0, x - z); q <= Math.min(W - 1, x + z); q++) cut[x] = Math.max(cut[x], c0[q]);
    break;
  }
  const green = (i: number) => a[i] < -0.025 && b[i] > 0.02, ok = (i: number) => back[i] > 0.5 && rough[i] < 0.022 && step[i] < 0.0025 && i < cut[i % W] * W && l[i] > 0.22 && !green(i);
  const near = (i: number, x: number, y: number, z: number) => 0.6 * (L[i] - x) ** 2 + 3 * ((A[i] - y) ** 2 + (B[i] - z) ** 2);
  const out = new Float32Array(n), q = new Int32Array(n), seen = new Uint8Array(n); let r = 0, e = 0;
  for (let y = 0; y < Math.max(2, H * 0.03); y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (ok(i)) { q[e++] = i; seen[i] = 1; } }
  while (r < e) {
    const i = q[r++], x = i % W; out[i] = 1;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (j < 0 || j >= n || seen[j]) continue; seen[j] = 1;
      if (ok(j) && 0.6 * (l[i] - l[j]) ** 2 + 3 * ((a[i] - a[j]) ** 2 + (b[i] - b[j]) ** 2) < 0.00035) q[e++] = j;
    }
  }
  if (e < n * 0.015) throw new Error("Pas de ciel trouvé sur cette photo.");
  // Les derniers points avant l'horizon : même couleur que le ciel tout proche.
  let edge = Array.from(q.subarray(0, e), (i) => [i, i]);
  for (let k = 0; k < 9; k++) {
    const next: number[][] = [];
    for (const [i, from] of edge) { const x = i % W; for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < n && !out[j] && back[j] > 0.5 && j < (cut[j % W] + 10) * W && near(j, L[from], A[from], B[from]) < 0.0009) { out[j] = 1; next.push([j, from]); } }
    edge = next;
  }
  // Couleur du ciel, ligne par ligne : ce qui lui ressemble entre deux branches en fait partie.
  let last: number[] | null = null;
  for (let y = 0; y < H; y++) {
    const m = [0, 0, 0, 0]; for (let i = y * W; i < (y + 1) * W; i++) if (out[i] === 1) { m[0] += L[i]; m[1] += A[i]; m[2] += B[i]; m[3]++; }
    if (m[3] > W * 0.04) last = [m[0] / m[3], m[1] / m[3], m[2] / m[3]]; else if (!m[3]) continue; if (!last) continue;
    for (let i = y * W; i < (y + 1) * W; i++) if (!out[i] && back[i] > 0.5 && i < (cut[i % W] + 10) * W && near(i, last[0], last[1], last[2]) < 0.0016) out[i] = 0.99;
  }
  // Le soleil ou un petit nuage entièrement entouré de ciel en fait partie.
  seen.fill(0);
  for (let s0 = 0; s0 < n; s0++) if (!out[s0] && !seen[s0]) {
    let u = 0, v = 0, open = false; q[v++] = s0; seen[s0] = 1;
    while (u < v) { const i = q[u++], x = i % W; if (x === 0 || x === W - 1 || i < W || i >= n - W || back[i] < 0.5) open = true; for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < n && !out[j] && !seen[j]) { seen[j] = 1; q[v++] = j; } }
    if (!open && v < n * 0.01) for (let i = 0; i < v; i++) out[q[i]] = 1;
  }
  return refine(Uint8Array.from(resizeMask(out, W, H, w, h), (v) => Math.round(255 * v)), w, h, g, 5, 1e-4, 1.6);
}
