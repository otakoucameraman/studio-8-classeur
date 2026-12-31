// Reconnaissance des personnes, du sujet et des objets, sur l'ordinateur (aucune photo envoyée).
// Modèles Google MediaPipe (Apache 2.0), téléchargés une fois par people.rs.
import type { FaceLandmarker, ImageSegmenter, InteractiveSegmenter, NormalizedLandmark } from "@mediapipe/tasks-vision";
import { combine, refine, resizeMask, type Guide, type Pt } from "./zones";
import { beardMask, tattooMask } from "./marques";

/** Une surface de dessin, dans la page comme dans un fil de calcul à part. */
export const toile = (w = 1, h = 1): HTMLCanvasElement => { if (typeof document === "undefined") return new OffscreenCanvas(w, h) as unknown as HTMLCanvasElement; const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
let looksModel: (name: string) => Promise<Uint8Array> = () => Promise.reject(new Error("L'outil des masques n'est pas prêt."));
/** D'où viennent les modèles : l'application les lit sur le disque, le fil à part les lui demande. */
export const modelsFrom = (f: typeof looksModel) => { looksModel = f; };

export const PARTS = [
  ["corps", "Peau du corps"], ["visage", "Peau du visage"], ["iris", "Pupille et iris"], ["sclere", "Sclère"],
  ["sourcils", "Sourcils"], ["levres", "Lèvres"], ["cheveux", "Cheveux"], ["barbe", "Barbe"], ["tatouages", "Tatouages"], ["vetements", "Vêtements"],
] as const;
export type Part = (typeof PARTS)[number][0];

type Files = { wasmLoaderPath: string; wasmBinaryPath: string };
let fileset: Promise<Files> | null = null;
async function files(): Promise<Files> {
  fileset ??= (async () => {
    const [js, wasm] = await Promise.all([import("../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url"), import("../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url")]);
    return { wasmLoaderPath: js.default, wasmBinaryPath: wasm.default };
  })();
  return fileset;
}
const lib = () => import("@mediapipe/tasks-vision");
const once = <T>(f: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= f().catch((e) => { p = null; throw e; })); };

/** Un vrai canevas : celui « hors écran » choisi par défaut n'a pas de carte graphique dans WebKit (l'application sur Mac). */
const surface = () => ({ canvas: toile() });
const peopleOn = async (delegate: "CPU" | "GPU") => (await lib()).ImageSegmenter.createFromOptions(await files(), { ...surface(), baseOptions: { modelAssetBuffer: await looksModel("personnes"), delegate }, runningMode: "IMAGE", outputConfidenceMasks: true, outputCategoryMask: false });
export const people = once<ImageSegmenter>(() => peopleOn("CPU"));
export const faces = once<FaceLandmarker>(async () => (await lib()).FaceLandmarker.createFromOptions(await files(), { ...surface(), baseOptions: { modelAssetBuffer: await looksModel("visage"), delegate: "CPU" }, runningMode: "IMAGE", numFaces: 12, minFaceDetectionConfidence: 0.4 }));
const thing = once<InteractiveSegmenter>(async () => (await lib()).InteractiveSegmenter.createFromOptions(await files(), { ...surface(), baseOptions: { modelAssetBuffer: await looksModel("objet"), delegate: "CPU" }, outputConfidenceMasks: true, outputCategoryMask: false }));

export const canvasOf = (g: Guide) => { const c = toile(g.w, g.h); c.getContext("2d", { willReadFrequently: true })!.putImageData(new ImageData(g.data as Uint8ClampedArray<ArrayBuffer>, g.w, g.h), 0, 0); return c; };
export type Box = { x: number; y: number; w: number; h: number };
export function cut(c: HTMLCanvasElement, b: Box, size: number) { const o = toile(size, size), x = o.getContext("2d", { willReadFrequently: true })!; x.imageSmoothingQuality = "high"; x.drawImage(c, b.x, b.y, b.w, b.h, 0, 0, size, size); return o; }

/** Six familles : fond, cheveux, peau du corps, peau du visage, vêtements, accessoires. */
export type Six = Float32Array[];
export function segment(s: ImageSegmenter, c: HTMLCanvasElement): { w: number; h: number; m: Six } {
  const r = s.segment(c), ms = r.confidenceMasks!, o = { w: ms[0].width, h: ms[0].height, m: ms.map((m) => m.getAsFloat32Array().slice()) }; r.close(); return o;
}
/** Pour une vidéo : la carte graphique si elle donne la même zone que le processeur, et plus vite ; sinon le processeur. Vérifié une fois, sur l'image du moment. */
let quick: ImageSegmenter | null = null;
export async function fastPeople(c: HTMLCanvasElement): Promise<ImageSegmenter> {
  if (quick) return quick; const cpu = await people(); quick = cpu;
  if (typeof document !== "undefined") return cpu; // jamais d'essai sur le fil de l'écran
  let gpu: ImageSegmenter | null = null;
  try {
    gpu = await peopleOn("GPU"); segment(gpu, c); segment(cpu, c);
    let t = performance.now(); const a = segment(cpu, c); const tc = performance.now() - t; t = performance.now(); const b = segment(gpu, c), tg = performance.now() - t;
    let d = 0; for (let k = 0; k < 6; k++) for (let i = 0; i < a.m[k].length; i++) d += Math.abs(a.m[k][i] - b.m[k][i]); d /= a.m[0].length * 6;
    console.info(`masques vidéo : processeur ${tc.toFixed(0)} ms, carte graphique ${tg.toFixed(0)} ms, écart ${d.toFixed(4)}`);
    if (a.w === b.w && a.h === b.h && d < 0.01 && tg < tc * 0.8) { quick = gpu; gpu = null; }
  } catch (e) { console.info("masques vidéo : processeur seul", e); }
  gpu?.close(); return quick;
}
/** La carte graphique a lâché : on finit au processeur. */
export async function slowPeople(): Promise<boolean> { const c = await people(), was = quick !== c; quick = c; return was; }
/** Remplace la zone `b` par une analyse plus précise, fondue sur les bords. */
export function blend(out: Six, W: number, H: number, b: Box, s: { w: number; h: number; m: Six }) {
  const x0 = Math.max(0, Math.round(b.x)), y0 = Math.max(0, Math.round(b.y)), x1 = Math.min(W, Math.round(b.x + b.w)), y1 = Math.min(H, Math.round(b.y + b.h));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const u = (x + 0.5 - b.x) / b.w, v = (y + 0.5 - b.y) / b.h, edge = (a: number, lo: boolean, hi: boolean) => Math.min(lo ? 1 : a / 0.12, hi ? 1 : (1 - a) / 0.12, 1);
    const k = Math.max(0, edge(u, b.x <= 0, b.x + b.w >= W)) * Math.max(0, edge(v, b.y <= 0, b.y + b.h >= H)); if (k <= 0) continue;
    const fx = Math.min(s.w - 1.001, Math.max(0, u * s.w - 0.5)), fy = Math.min(s.h - 1.001, Math.max(0, v * s.h - 0.5)), a = Math.floor(fx), c = Math.floor(fy), tx = fx - a, ty = fy - c, q = c * s.w + a, i = y * W + x;
    for (let n = 0; n < 6; n++) { const m = s.m[n], z = (m[q] * (1 - tx) + m[q + 1] * tx) * (1 - ty) + (m[q + s.w] * (1 - tx) + m[q + s.w + 1] * tx) * ty; out[n][i] += (z - out[n][i]) * k; }
  }
}

export interface Scan { w: number; h: number; six: Six; faces: Pt[][]; guide: Guide; person: number }

export const boxOf = (f: Pt[], w: number, h: number): Box => { const xs = f.map((p) => p[0] * w), ys = f.map((p) => p[1] * h), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };

/** Visages de l'image entière, puis de quatre quarts agrandis (photos de groupe, plans larges). */
export function findFaces(d: FaceLandmarker, c: HTMLCanvasElement): Pt[][] {
  const W = c.width, H = c.height, out: Pt[][] = [];
  const add = (l: NormalizedLandmark[], b: Box) => {
    const f = l.map((p) => [(b.x + p.x * b.w) / W, (b.y + p.y * b.h) / H] as Pt), n = boxOf(f, W, H), cx = n.x + n.w / 2, cy = n.y + n.h / 2;
    if (!out.some((o) => { const q = boxOf(o, W, H); return Math.abs(q.x + q.w / 2 - cx) < q.w * 0.6 && Math.abs(q.y + q.h / 2 - cy) < q.h * 0.6; })) out.push(f);
  };
  d.detect(c).faceLandmarks.forEach((l) => add(l, { x: 0, y: 0, w: W, h: H }));
  const big = Math.max(0, ...out.map((f) => boxOf(f, W, H).h)) / H;
  if (big < 0.3) {
    const n = big < 0.12 ? 3 : 2, s = Math.round(Math.min(W, H) / n * 1.35), nx = Math.max(1, Math.ceil(W / (s * 0.75))), ny = Math.max(1, Math.ceil(H / (s * 0.75)));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const b = { x: nx > 1 ? ((W - s) * i) / (nx - 1) : (W - s) / 2, y: ny > 1 ? ((H - s) * j) / (ny - 1) : (H - s) / 2, w: s, h: s }; d.detect(cut(c, b, 640)).faceLandmarks.forEach((l) => add(l, b)); }
  }
  return out;
}

/** Analyse complète d'une photo : `g` = image développée, entière, 1600 px environ. */
export async function scanPeople(g: Guide): Promise<Scan> {
  const s = await people(), d = await faces(), c = canvasOf(g), all = segment(s, c), W = Math.round(g.w / 2), H = Math.round(g.h / 2);
  const six = all.m.map((m) => resizeMask(m, all.w, all.h, W, H)), fs = findFaces(d, c), k = 0.5;
  // Les personnes puis les têtes sont ré-analysées de près : contours bien plus fins.
  let x0 = W, y0 = H, x1 = 0, y1 = 0; for (let i = 0; i < W * H; i++) if (six[0][i] < 0.5) { const x = i % W, y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const zoom = (b: Box) => blend(six, W, H, b, segment(s, cut(c, { x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k }, 512)));
  if (x1 > x0 && (x1 - x0) * (y1 - y0) < W * H * 0.55) { const S = Math.max(x1 - x0, y1 - y0) * 1.15; zoom({ x: (x0 + x1 - S) / 2, y: (y0 + y1 - S) / 2, w: S, h: S }); }
  for (const f of fs) { const b = boxOf(f, W, H), S = Math.max(b.w, b.h) * 5.2; if (S < Math.max(W, H) * 0.8) zoom({ x: b.x + b.w / 2 - S / 2, y: b.y + b.h * 1.25 - S / 2, w: S, h: S }); }
  for (const f of fs) { const b = boxOf(f, W, H), S = Math.max(b.w, b.h) * 2.4; if (S < Math.max(W, H) * 0.8) zoom({ x: b.x + b.w / 2 - S / 2, y: b.y + b.h * 0.42 - S / 2, w: S, h: S }); }
  let p = 0; for (let i = 0; i < W * H; i++) p += six[0][i] < 0.5 ? 1 : 0;
  return { w: W, h: H, six, faces: fs, guide: g, person: p / (W * H) };
}

export const LIPS_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
export const LIPS_IN = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191];
export const EYES = [[33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]];
export const BROWS = [[70, 63, 105, 66, 107, 55, 65, 52, 53, 46], [300, 293, 334, 296, 336, 285, 295, 282, 283, 276]];
export const IRIS = [[468, 469, 470, 471, 472], [473, 474, 475, 476, 477]];

/** Dessine des formes blanches sur noir à la taille du masque. */
export function paint(w: number, h: number, f: (x: CanvasRenderingContext2D, path: (pts: Pt[]) => void) => void): Uint8Array {
  const c = toile(w, h), x = c.getContext("2d", { willReadFrequently: true })!;
  x.fillStyle = "#000"; x.fillRect(0, 0, w, h); x.fillStyle = "#fff";
  const smooth = (p: Pt[]) => { x.beginPath(); p.forEach((a, i) => { const b = p[(i + 1) % p.length], mx = ((a[0] + b[0]) / 2) * w, my = ((a[1] + b[1]) / 2) * h; if (!i) { const z = p[p.length - 1]; x.moveTo(((z[0] + a[0]) / 2) * w, ((z[1] + a[1]) / 2) * h); } x.quadraticCurveTo(a[0] * w, a[1] * h, mx, my); }); x.closePath(); x.fill(); };
  f(x, smooth);
  const d = x.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h); for (let i = 0; i < m.length; i++) m[i] = d[i * 4]; return m;
}

/** Masque d'une ou plusieurs parties, à la taille des masques. */
export function partsMask(s: Scan, parts: Part[], w: number, h: number): Uint8Array {
  const has = (p: Part) => parts.includes(p); let out = new Uint8Array(w * h);
  const cls = [["cheveux", 1], ["corps", 2], ["visage", 3], ["vetements", 4]] as const, want = cls.filter(([p]) => has(p)).map(([, i]) => i as number);
  const pick = (id: number[]) => s.faces.map((f) => id.map((i) => f[i]));
  if (want.length) {
    const m = new Uint8Array(s.w * s.h); for (let i = 0; i < m.length; i++) { let v = 0; for (const k of want) v += s.six[k][i]; m[i] = Math.round(255 * Math.min(1, Math.max(0, (v - 0.5) * 1.6 + 0.5))); }
    const big = Uint8Array.from(resizeMask(m, s.w, s.h, w, h), Math.round); out = Uint8Array.from(refine(big, w, h, s.guide, has("cheveux") ? 10 : 6));
    // La peau du visage s'arrête aux yeux, aux sourcils et aux lèvres.
    if (has("visage")) {
      const holes = paint(w, h, (_x, p) => { const cutOut = [has("levres") ? [] : [LIPS_OUT], has("sourcils") ? [] : BROWS, EYES].flat(); for (const id of cutOut) pick(id).forEach(p); });
      const soft = s.faces.length ? softly(holes, w, h, s, 0.012) : holes; out = combine.sub(out, soft) as Uint8Array<ArrayBuffer>;
    }
  }
  const add = (m: Uint8Array, k: number) => { out = combine.add(out, softly(m, w, h, s, k)) as Uint8Array<ArrayBuffer>; };
  if (has("barbe")) out = combine.add(out, beardMask(s, w, h)) as Uint8Array<ArrayBuffer>;
  if (has("tatouages")) out = combine.add(out, tattooMask(s, w, h)) as Uint8Array<ArrayBuffer>;
  if (has("levres")) add(paint(w, h, (x, p) => { pick(LIPS_OUT).forEach(p); x.fillStyle = "#000"; pick(LIPS_IN).forEach(p); }), 0.012);
  if (has("sourcils")) add(refine(paint(w, h, (_x, p) => BROWS.forEach((b) => pick(b).forEach(p))), w, h, s.guide, 4), 0.012);
  const eyes = has("iris") || has("sclere") ? paint(w, h, (_x, p) => EYES.forEach((e) => pick(e).forEach(p))) : null;
  if (eyes) {
    const iris = paint(w, h, (x) => s.faces.forEach((f) => IRIS.forEach((q) => { if (!f[q[4]]) return; const c = f[q[0]], r = q.slice(1).reduce((a, i) => a + Math.hypot((f[i][0] - c[0]) * w, (f[i][1] - c[1]) * h), 0) / 4; x.beginPath(); x.arc(c[0] * w, c[1] * h, r * 1.04, 0, 7); x.fill(); })));
    if (has("iris")) add(combine.and(iris, eyes), 0.006);
    if (has("sclere")) add(combine.sub(eyes, iris), 0.006);
  }
  return out;
}

/** Bord adouci en proportion de la taille des visages. */
function softly(m: Uint8Array, w: number, h: number, s: Scan, k: number): Uint8Array {
  const size = s.faces.length ? s.faces.reduce((a, f) => a + boxOf(f, w, h).h, 0) / s.faces.length : 0, r = size * k; if (r < 0.6) return m;
  return blurGray(m, w, h, r);
}
function blurGray(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const R = Math.max(1, Math.round(r)), o = new Uint8Array(m.length), t = new Float32Array(m.length);
  for (let y = 0; y < h; y++) { let a = 0; const q = y * w; for (let x = -R; x <= R; x++) a += m[q + Math.min(w - 1, Math.max(0, x))]; for (let x = 0; x < w; x++) { t[q + x] = a / (2 * R + 1); a += m[q + Math.min(w - 1, x + R + 1)] - m[q + Math.max(0, x - R)]; } }
  for (let x = 0; x < w; x++) { let a = 0; for (let y = -R; y <= R; y++) a += t[Math.min(h - 1, Math.max(0, y)) * w + x]; for (let y = 0; y < h; y++) { o[y * w + x] = Math.round(a / (2 * R + 1)); a += t[Math.min(h - 1, y + R + 1) * w + x] - t[Math.max(0, y - R) * w + x]; } }
  return o;
}

/** Pinceau IA : l'objet touché par le trait (points en fraction de l'image). */
export async function objectMask(g: Guide, pts: Pt[], w: number, h: number): Promise<Uint8Array> {
  const it = await thing(), c = canvasOf(g), step = Math.max(1, Math.floor(pts.length / 24)), p = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  // Autour du trait d'abord (petits objets nets), sauf s'il traverse déjà l'image.
  const xs = p.map((q) => q[0] * g.w), ys = p.map((q) => q[1] * g.h), span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const run = (b: Box) => {
    const q = p.map(([x, y]) => ({ x: Math.min(0.999, Math.max(0.001, (x * g.w - b.x) / b.w)), y: Math.min(0.999, Math.max(0.001, (y * g.h - b.y) / b.h)) }));
    const r = it.segment(cut(c, b, 512), q.length > 1 ? { scribble: q } : { keypoint: q[0] }), m = r.confidenceMasks![0], o = { w: m.width, h: m.height, f: m.getAsFloat32Array().slice() }; r.close(); return o;
  };
  const full: Box = { x: 0, y: 0, w: g.w, h: g.h }; let b = full, r = run(full);
  const S = Math.max(span * 2.6, Math.max(g.w, g.h) * 0.3);
  // L'objet trouvé est petit : on le regarde de plus près.
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0; for (let i = 0; i < r.f.length; i++) if (r.f[i] > 0.5) { const x = (i % r.w) / r.w, y = ((i / r.w) | 0) / r.h; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const bw = (x1 - x0) * g.w, bh = (y1 - y0) * g.h, Z = Math.max(bw, bh, span) * 1.35;
  if (x1 <= x0 || Z < Math.max(g.w, g.h) * 0.6) {
    const side = x1 <= x0 ? S : Math.max(Z, S * 0.6), cx = x1 <= x0 ? xs.reduce((a, v) => a + v, 0) / xs.length : ((x0 + x1) / 2) * g.w, cy = x1 <= x0 ? ys.reduce((a, v) => a + v, 0) / ys.length : ((y0 + y1) / 2) * g.h;
    b = { x: cx - side / 2, y: cy - side / 2, w: side, h: side }; r = run(b);
  }
  const m = new Uint8Array(w * h), kx = g.w / w, ky = g.h / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = ((x + 0.5) * kx - b.x) / b.w, v = ((y + 0.5) * ky - b.y) / b.h; if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
    const fx = Math.min(r.w - 1.001, Math.max(0, u * r.w - 0.5)), fy = Math.min(r.h - 1.001, Math.max(0, v * r.h - 0.5)), a = Math.floor(fx), d = Math.floor(fy), tx = fx - a, ty = fy - d, q = d * r.w + a;
    m[y * w + x] = Math.round(255 * ((r.f[q] * (1 - tx) + r.f[q + 1] * tx) * (1 - ty) + (r.f[q + r.w] * (1 - tx) + r.f[q + r.w + 1] * tx) * ty));
  }
  return refine(m, w, h, g, 6);
}

/** Les personnes, entières. */
export function personMask(g: Guide, s: Scan, w: number, h: number): Uint8Array {
  const p = new Uint8Array(s.w * s.h); for (let i = 0; i < p.length; i++) p[i] = Math.round(255 * Math.min(1, Math.max(0, (0.5 - s.six[0][i]) * 1.6 + 0.5)));
  return refine(Uint8Array.from(resizeMask(p, s.w, s.h, w, h), Math.round), w, h, g, 8);
}

/** Sujet : les personnes et ce qu'elles tiennent ; à défaut, l'objet au centre. */
export async function subjectMask(g: Guide, s: Scan, w: number, h: number): Promise<Uint8Array> {
  if (s.person < 0.004) return objectMask(g, [[0.42, 0.5], [0.5, 0.42], [0.58, 0.5], [0.5, 0.6]], w, h);
  const person = personMask(g, s, w, h);
  // Points bien à l'intérieur des personnes : l'objet entier (casque, bouquet, sac) suit.
  const pts: Pt[] = []; for (let j = 1; j < 9; j++) for (let i = 1; i < 9; i++) { const x = Math.floor((i / 9) * s.w), y = Math.floor((j / 9) * s.h); if (s.six[0][y * s.w + x] < 0.08) pts.push([x / s.w, y / s.h]); }
  if (pts.length < 2 || s.faces.length > 1) return person;
  const o = await objectMask(g, pts, w, h); let a = 0, b = 0, c = 0; for (let i = 0; i < o.length; i += 7) { a += o[i] > 127 ? 1 : 0; b += person[i] > 127 ? 1 : 0; c += o[i] > 127 && person[i] > 127 ? 1 : 0; }
  // Seulement si l'objet trouvé contient bien la personne et ne déborde pas sur le décor.
  return c > b * 0.85 && a < b * 1.6 ? combine.add(person, o) : person;
}
