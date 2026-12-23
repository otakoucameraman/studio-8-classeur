// Retouche › cheveux : mèches alignées (lissage) et cheveux isolés à effacer (visage, cou, autour de la coiffure).
// Comme le reste du portrait : l'analyse produit deux cartes, les curseurs ne font que les doser dans le rendu.
import { boxBlur } from "./engine";

const ss = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const blur = (s: Float32Array, w: number, h: number, sigma: number) => { const r = Math.max(1, Math.round(sigma)); return boxBlur(boxBlur(boxBlur(s, w, h, r), w, h, r), w, h, r); };
/** Moyenne autour du point, en ne comptant que ce que le masque garde. */
function among(v: Float32Array, m: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const a = new Float32Array(v.length); for (let i = 0; i < a.length; i++) a[i] = v[i] * m[i];
  const n = blur(m, w, h, sigma), s = blur(a, w, h, sigma), o = new Float32Array(v.length); for (let i = 0; i < o.length; i++) o[i] = n[i] > 0.02 ? s[i] / n[i] : v[i]; return o;
}

export interface HairMaps {
  /** Lumière visée (log2) : ce qu'il y a sous un cheveu isolé. */
  target: Float32Array;
  /** Lissage des cheveux : écart de lumière (log2) à ajouter pour suivre la mèche. */
  smooth: Float32Array;
  /** Cheveux isolés trouvés, 0 à 1. */
  stray: Float32Array;
}

/**
 * L : lumière (log2) à la taille des masques. hair, skin, keep : 0 à 1 (keep : yeux, sourcils, lèvres, barbe, tatouages,
 * où un trait fin n'est pas un cheveu égaré). ref : hauteur d'un visage en pixels.
 */
export function hairMaps(L: Float32Array, hair: Float32Array, skin: Float32Array, keep: Float32Array, W: number, H: number, ref: number): HairMaps {
  const N = W * H, target = L.slice(), stray = new Float32Array(N), smooth = new Float32Array(N);
  let x0 = W, y0 = H, x1 = -1, y1 = -1, any = false;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) if (hair[i] > 0.05 || skin[i] > 0.3) { any = true; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (!any) return { target, stray, smooth };

  // ----- Lissage : chaque point prend la moyenne le long de sa mèche. Les cheveux qui croisent s'effacent, les mèches restent.
  const g = blur(L, W, H, 1), jxx = new Float32Array(N), jyy = new Float32Array(N), jxy = new Float32Array(N);
  for (let y = Math.max(1, y0); y <= Math.min(H - 2, y1); y++) for (let x = Math.max(1, x0), i = y * W + x; x <= Math.min(W - 2, x1); x++, i++) { const dx = g[i + 1] - g[i - 1], dy = g[i + W] - g[i - W]; jxx[i] = dx * dx; jyy[i] = dy * dy; jxy[i] = dx * dy; }
  const st = Math.max(2, ref * 0.012), a = blur(jxx, W, H, st), b = blur(jyy, W, H, st), c = blur(jxy, W, H, st);
  const len = Math.max(4, ref * 0.02), n = Math.min(16, Math.ceil(len)), step = len / n, wt = new Float32Array(n + 1); for (let k = 0; k <= n; k++) wt[k] = Math.exp(-(k * k) / (0.5 * n * n));
  for (let y = y0; y <= y1; y++) for (let x = x0, i = y * W + x0; x <= x1; x++, i++) {
    const m = hair[i]; if (m < 0.03) continue;
    // Sans direction nette (boucles serrées, mèches croisées) : on retire seulement le grain, pour ne pas laisser d'îlot piqué au milieu du lissé.
    const d = a[i] - b[i], e = 2 * c[i], q = Math.hypot(d, e), co = q / (a[i] + b[i] + 1e-6), soft = (g[i] - L[i]) * 0.7; if (co < 0.2) { smooth[i] = soft; continue; }
    // La lumière change le plus en travers de la mèche : la mèche court à angle droit.
    const ang = 0.5 * Math.atan2(e, d), ux = -Math.sin(ang) * step, uy = Math.cos(ang) * step; let s = L[i] * m, t = m;
    for (let k = 1; k <= n; k++) for (const sg of [-1, 1]) { const px = Math.round(x + ux * k * sg), py = Math.round(y + uy * k * sg); if (px < 0 || py < 0 || px >= W || py >= H) continue; const j = py * W + px, w = wt[k] * hair[j]; s += L[j] * w; t += w; }
    const k = ss(0.2, 0.55, co); smooth[i] = (s / t - L[i]) * k + soft * (1 - k);
  }

  // ----- Cheveux isolés : des traits fins et longs, sombres ou clairs, sur la peau ou sur un fond calme près de la coiffure.
  const sk = new Float32Array(N), free = new Float32Array(N), out = new Float32Array(N);
  for (let i = 0; i < N; i++) { sk[i] = skin[i] * (1 - hair[i]); out[i] = hair[i] > 0.3 || skin[i] > 0.3 ? 0 : 1; }
  const inner = blur(sk, W, H, Math.max(1, ref * 0.008)), away = blur(keep, W, H, Math.max(2, ref * 0.02)), nearHair = blur(hair, W, H, Math.max(4, ref * 0.1));
  const calm = Math.max(3, ref * 0.02), mb = among(L, out, W, H, calm), sq = new Float32Array(N); for (let i = 0; i < N; i++) sq[i] = (L[i] - mb[i]) ** 2; const dev = among(sq, out, W, H, calm);
  for (let i = 0; i < N; i++) {
    const guard = 1 - ss(0.02, 0.15, away[i]), onSkin = ss(0.8, 0.95, inner[i]) * guard, around = out[i] * guard * ss(0.03, 0.2, nearHair[i]) * (1 - ss(0.2, 0.42, Math.sqrt(dev[i])));
    free[i] = Math.max(onSkin, around * 1.8);
  }
  const ridge = new Float32Array(N), fine = Math.max(1, ref * 0.0016);
  for (const sc of [fine, fine * 2]) {
    const r = Math.max(1, Math.round(sc)), G = blur(L, W, H, r), k = r * (r + 1);
    for (let y = Math.max(1, y0 - 40); y <= Math.min(H - 2, y1 + 40); y++) for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) {
      if (free[i] < 0.05) continue;
      const xx = G[i + 1] + G[i - 1] - 2 * G[i], yy = G[i + W] + G[i - W] - 2 * G[i], xy = (G[i + W + 1] + G[i - W - 1] - G[i + W - 1] - G[i - W + 1]) / 4;
      const m = (xx + yy) / 2, q = Math.hypot((xx - yy) / 2, xy), l1 = m + q, l2 = m - q, v = Math.max(l1 - 1.6 * Math.abs(l2), -l2 - 1.6 * Math.abs(l1)) * k * free[i];
      if (v > ridge[i]) ridge[i] = v;
    }
  }
  // Seuil haut pour partir, seuil bas pour suivre le trait ; on ne garde que ce qui est long et fin.
  const HI = 0.16, LO = 0.07, seen = new Uint8Array(N), stack: number[] = [], kept = new Float32Array(N), minLen = Math.max(14, ref * 0.045);
  for (let i0 = 0; i0 < N; i0++) {
    if (ridge[i0] < HI || seen[i0]) continue; stack.length = 0; stack.push(i0); seen[i0] = 1; const comp: number[] = []; let ax = W, ay = H, bx = 0, by = 0;
    while (stack.length) { const i = stack.pop()!, x = i % W, y = (i / W) | 0; comp.push(i); if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const j = Y * W + X; if (!seen[j] && ridge[j] >= LO) { seen[j] = 1; stack.push(j); } } }
    const long = Math.hypot(bx - ax + 1, by - ay + 1); if (long < minLen || comp.length > long * (3 + fine * 3)) continue; for (const i of comp) kept[i] = 1;
  }
  const soft = blur(kept, W, H, 1), wide = blur(kept, W, H, Math.max(2, fine * 2)), clear = new Float32Array(N), ks = new Float32Array(N), kb = new Float32Array(N);
  for (let i = 0; i < N; i++) { clear[i] = wide[i] > 0.04 ? 0 : 1; ks[i] = clear[i] * (sk[i] > 0.5 ? 1 : 0); kb[i] = clear[i] * out[i]; }
  const fill = Math.max(2.5, ref * 0.006), ts = among(L, ks, W, H, fill), tb = among(L, kb, W, H, fill);
  for (let i = 0; i < N; i++) { if (hair[i] > 0.5) continue; stray[i] = hair[i] > 0.3 ? 0 : Math.min(1, soft[i] * 2.6) * Math.min(1, free[i] * 1.5); if (wide[i] > 0.01) target[i] = sk[i] > 0.5 ? ts[i] : tb[i]; }
  return { target, stray, smooth };
}
