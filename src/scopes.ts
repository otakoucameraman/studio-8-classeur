// Aides à l'exposition de l'écran « En connecté » : histogramme, forme d'onde, parade, fausses couleurs, repères de cadrage.
// Tout est mesuré sur l'image affichée (aperçu de l'appareil), en pourcentage : 0 = noir, 100 = blanc.

const luma = (d: Uint8ClampedArray, j: number) => d[j] * 0.2126 + d[j + 1] * 0.7152 + d[j + 2] * 0.0722;

export type ScopeKind = "" | "histo" | "wave" | "parade";
export interface Counts { r: Uint32Array; g: Uint32Array; b: Uint32Array; l: Uint32Array; /** Parts cramée et bouchée (0-1). */ hi: number; lo: number }

export function count(px: ImageData): Counts {
  const d = px.data, n = d.length >> 2;
  const [r, g, b, l] = [0, 1, 2, 3].map(() => new Uint32Array(256));
  let hi = 0, lo = 0;
  for (let j = 0; j < d.length; j += 4) {
    r[d[j]]++; g[d[j + 1]]++; b[d[j + 2]]++; l[Math.round(luma(d, j))]++;
    if (d[j] >= 250 || d[j + 1] >= 250 || d[j + 2] >= 250) hi++; else if (d[j] <= 5 && d[j + 1] <= 5 && d[j + 2] <= 5) lo++;
  }
  return { r, g, b, l, hi: hi / n, lo: lo / n };
}

export function drawScope(c: HTMLCanvasElement, px: ImageData, k: Counts, kind: ScopeKind) {
  const W = c.width, H = c.height, x = c.getContext("2d")!;
  x.globalCompositeOperation = "source-over";
  x.fillStyle = "#0c0c0e"; x.fillRect(0, 0, W, H);
  if (kind === "histo") {
    // Les bords (tout noir, tout blanc) n'écrasent pas le reste de la courbe.
    const top = Math.max(1, ...[k.r, k.g, k.b].map((a) => [...a.subarray(3, 252)].sort((p, q) => q - p)[2]));
    const path = (a: Uint32Array) => { x.beginPath(); x.moveTo(0, H); for (let i = 0; i < 256; i++) x.lineTo(i / 255 * W, H - Math.min(1, Math.sqrt(a[i] / top)) * (H - 4)); x.lineTo(W, H); };
    x.globalCompositeOperation = "lighter";
    for (const [a, col] of [[k.r, "#8c1f24"], [k.g, "#1c6b30"], [k.b, "#22409c"]] as const) { path(a); x.fillStyle = col; x.fill(); }
    x.globalCompositeOperation = "source-over";
    path(k.l); x.strokeStyle = "rgba(255,255,255,.75)"; x.lineWidth = Math.max(1, W / 340); x.stroke();
  } else {
    // Forme d'onde : de gauche à droite comme la photo, de bas (noir) en haut (blanc).
    const { width: w, height: hh, data: d } = px, parts = kind === "parade" ? 3 : 1, out = x.getImageData(0, 0, W, H), o = out.data;
    const gain = 26 * (H / hh) + 22;
    // Chaque colonne de la courbe lit une colonne de l'image : aucune rayure, quelle que soit sa largeur.
    const cols = Math.floor(W / parts);
    for (let y = 0; y < hh; y++) for (let i = 0; i < cols; i++) for (let p = 0; p < parts; p++) {
      const j = (y * w + Math.floor(i / cols * w)) * 4;
      const v = parts === 3 ? d[j + p] : luma(d, j);
      const at = ((H - 1 - Math.round(v / 255 * (H - 1))) * W + p * cols + i) * 4;
      if (parts === 3) { o[at + p] += gain * 1.4; o[at + (p + 1) % 3] += gain * 0.35; o[at + (p + 2) % 3] += gain * 0.35; } else { o[at] += gain * 0.75; o[at + 1] += gain; o[at + 2] += gain * 0.8; }
    }
    x.putImageData(out, 0, 0);
  }
  x.fillStyle = "rgba(255,255,255,.16)";
  for (const f of [0.25, 0.5, 0.75]) if (kind === "histo") x.fillRect(Math.round(f * W), 0, 1, H); else x.fillRect(0, Math.round(f * H), W, 1);
}

/** Fausses couleurs : [jusqu'à %, couleur, nom]. Sans couleur : l'image reste en gris. */
export const FALSE: [number, [number, number, number] | null, string][] = [
  [3, [120, 40, 170], "bouché"], [10, [40, 80, 220], "très sombre"], [24, null, ""], [36, [190, 105, 40], "peau foncée"], [43, null, ""],
  [50, [60, 185, 75], "gris moyen"], [58, null, ""], [70, [240, 150, 175], "peau claire"], [90, null, ""], [98, [245, 225, 60], "presque blanc"], [101, [230, 30, 30], "cramé"],
];

export function falseColor(px: ImageData): ImageData {
  const out = new ImageData(px.width, px.height), s = px.data, d = out.data;
  const table = Array.from({ length: 256 }, (_, v) => FALSE.find((f) => v / 2.55 < f[0])![1]);
  for (let j = 0; j < s.length; j += 4) {
    const v = Math.round(luma(s, j)), c = table[v];
    if (c) { d[j] = c[0]; d[j + 1] = c[1]; d[j + 2] = c[2]; } else d[j] = d[j + 1] = d[j + 2] = v;
    d[j + 3] = 255;
  }
  return out;
}

/** Clarté du visage (0-100) : milieu des joues et du nez, sans les cheveux ni le fond. `b` : zone rendue par `faceZones`. */
export function faceLight(px: ImageData, b: number[]): number | null {
  const x0 = Math.floor((b[0] + b[2] * 0.32) * px.width), x1 = Math.ceil((b[0] + b[2] * 0.68) * px.width);
  const y0 = Math.floor((b[1] + b[3] * 0.42) * px.height), y1 = Math.ceil((b[1] + b[3] * 0.72) * px.height), v: number[] = [];
  for (let y = Math.max(0, y0); y < Math.min(px.height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(px.width, x1); x++) v.push(luma(px.data, (y * px.width + x) * 4));
  return v.length < 4 ? null : v.sort((p, q) => p - q)[v.length >> 1] / 2.55;
}

/** Écart de lumière entre deux clartés, en diaphragmes (« IL »). */
export function stops(a: number, b: number): number {
  const lin = (p: number) => { const v = Math.max(0.5, p) / 100; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return Math.log2(lin(a) / lin(b));
}

/** Tiers, croix du centre, et cadre de recadrage (le reste est assombri). `ratio` : grand côté / petit côté. */
export function drawGuides(x: CanvasRenderingContext2D, w: number, h: number, lines: string, ratio: number) {
  let [fx, fy, fw, fh] = [0, 0, w, h];
  if (ratio) {
    const r = w >= h ? ratio : 1 / ratio;
    if (w / h > r) { fw = h * r; fx = (w - fw) / 2; } else { fh = w / r; fy = (h - fh) / 2; }
    x.fillStyle = "rgba(0,0,0,.62)";
    x.fillRect(0, 0, w, fy); x.fillRect(0, fy + fh, w, h - fy - fh); x.fillRect(0, fy, fx, fh); x.fillRect(fx + fw, fy, w - fx - fw, fh);
  }
  const t = Math.max(1, Math.round(Math.max(w, h) / 1100));
  const line = (a: number, b: number, c: number, d: number) => { x.fillStyle = "rgba(0,0,0,.45)"; x.fillRect(a - 1, b - 1, c + 2, d + 2); x.fillStyle = "rgba(255,255,255,.8)"; x.fillRect(a, b, c, d); };
  for (const f of lines === "tiers" ? [1 / 3, 2 / 3] : lines === "croix" ? [1 / 2] : []) { line(fx + fw * f, fy, t, fh); line(fx, fy + fh * f, fw, t); }
}
