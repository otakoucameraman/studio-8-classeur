// Masques sur une vidéo : la zone est refaite pour chaque image reçue, dans l'ordre, et suit les personnes d'une image à l'autre.
import { blend, boxOf, canvasOf, cut, faces, fastPeople, findFaces, partsMask, personMask, segment, slowPeople, type Box, type Part, type Scan, type Six } from "./ia";
import { sky } from "./index";
import { boxBlur, combine, resizeMask, type Guide, type Pt } from "./zones";

/** `sil` : les personnes seules, pour poser un titre derrière elles. */
export interface Want { op: "sujet" | "fond" | "ciel" | "pers" | "sil"; pt?: Part[]; soft?: number }
/** `reset` : autre clip ou saut dans le temps, rien n'est repris de l'image d'avant. */
export interface Follow { g: Guide; reset: boolean; want: Want[]; /** en lecture : pas de recherche poussée des petits visages */ fast?: boolean }
export interface Zones { w: number; h: number; z: Uint8Array[]; who: boolean; sky: boolean }

interface Track { w: number; h: number; n: number; rgb: Uint8Array; look: Float32Array; six: Six; box: Box | null; faces: Pt[][]; lost: number; sky: Uint8Array | null; near: boolean }
let last: Track | null = null;

/** L'image à la moitié de sa taille (moins de grain), et son aperçu en 16 × 9 cases pour voir un changement de plan. */
function small(g: Guide, W: number, H: number) {
  const rgb = new Uint8Array(W * H * 3), look = new Float32Array(16 * 9 * 3), d = g.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = (y * 2 * g.w + x * 2) * 4, b = a + g.w * 4, o = (y * W + x) * 3, q = (((y * 9) / H) | 0) * 16 + (((x * 16) / W) | 0);
    for (let c = 0; c < 3; c++) { const v = (d[a + c] + d[a + 4 + c] + d[b + c] + d[b + 4 + c]) >> 2; rgb[o + c] = v; look[q * 3 + c] += v; }
  }
  const k = 144 / (W * H); for (let i = 0; i < look.length; i++) look[i] *= k; return { rgb, look };
}
const newShot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length > 20; };

/** Cadre des personnes ; quelques points isolés ne comptent pas. */
function bounds(back: Float32Array, W: number, H: number): Box | null {
  const xs = new Int32Array(W), ys = new Int32Array(H); for (let i = 0; i < back.length; i++) if (back[i] < 0.5) { xs[i % W]++; ys[(i / W) | 0]++; }
  const ends = (a: Int32Array, m: number) => { let i = 0, j = a.length - 1; while (i < j && a[i] < m) i++; while (j > i && a[j] < m) j--; return [i, j]; };
  const m = Math.max(2, H * 0.012), [x0, x1] = ends(xs, m), [y0, y1] = ends(ys, m); return x1 - x0 < 3 || y1 - y0 < 3 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
const union = (a: Box | null, b: Box | null): Box | null => { if (!a || !b) return a ?? b; const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };
const clip = (b: Box, W: number, H: number): Box => { const x = Math.max(0, b.x), y = Math.max(0, b.y); return { x, y, w: Math.max(1, Math.min(W, b.x + b.w) - x), h: Math.max(1, Math.min(H, b.y + b.h) - y) }; };
/** Carré à regarder autour d'elles : assez large pour le mouvement de l'image suivante. */
const square = (b: Box, W: number, H: number): Box | null => { const S = Math.max(b.w, b.h, 24) * 1.3; return S > Math.max(W, H) ? null : { x: b.x + b.w / 2 - S / 2, y: b.y + b.h / 2 - S / 2, w: S, h: S }; };
/** Le carré gardé d'une image à l'autre convient encore (il bouge le moins possible : c'est lui qui ferait trembler les bords). */
function fits(s: Box, b: Box, W: number, H: number) {
  const m = s.w * 0.07, big = Math.max(b.w, b.h) / s.w;
  return big > 0.4 && (b.x > s.x + m || b.x < 2) && (b.y > s.y + m || b.y < 2) && (b.x + b.w < s.x + s.w - m || b.x + b.w > W - 3) && (b.y + b.h < s.y + s.h - m || b.y + b.h > H - 3);
}

/** Petites taches isolées prises à tort pour quelqu'un (un toit, un rocher) : effacées, sauf s'il y a un visage dedans. */
function tidy(six: Six, W: number, H: number, fs: Pt[][]) {
  const id = new Int32Array(W * H), q = new Int32Array(W * H), size = [0], face = new Set<number>(); let n = 0;
  for (let s = 0; s < id.length; s++) if (!id[s] && six[0][s] < 0.9) {
    let a = 0, b = 0; id[s] = ++n; q[b++] = s;
    while (a < b) { const i = q[a++], x = i % W; for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < id.length && !id[j] && six[0][j] < 0.9) { id[j] = n; q[b++] = j; } }
    size.push(b);
  }
  if (n < 2) return; const min = Math.max(...size) * 0.1;
  for (const f of fs) { const b = boxOf(f, W, H), i = Math.round(b.y + b.h / 2) * W + Math.round(b.x + b.w / 2); if (id[i]) face.add(id[i]); }
  for (let i = 0; i < id.length; i++) if (id[i] && size[id[i]] < min && !face.has(id[i])) for (let k = 0; k < 6; k++) six[k][i] = k ? 0 : 1;
}

/** Contours des personnes, calés sur l'image : seulement autour d'elles, le reste de l'image est vide. */
function outline(g: Guide, s: Scan): Uint8Array {
  const out = new Uint8Array(g.w * g.h), b = s.six[0]; let x0 = s.w, y0 = s.h, x1 = -1, y1 = -1;
  for (let i = 0; i < b.length; i++) if (b[i] < 0.9) { const x = i % s.w, y = (i / s.w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return out; const m = 20; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(s.w, x1 + m + 1); y1 = Math.min(s.h, y1 + m + 1);
  const w = x1 - x0, h = y1 - y0, data = new Uint8ClampedArray(w * h * 16), back = new Float32Array(w * h);
  for (let y = 0; y < h; y++) back.set(b.subarray((y + y0) * s.w + x0, (y + y0) * s.w + x1), y * w);
  for (let y = 0; y < h * 2; y++) { const a = ((y + y0 * 2) * g.w + x0 * 2) * 4; data.set(g.data.subarray(a, a + w * 8), y * w * 8); }
  const r = personMask({ ...g, w: w * 2, h: h * 2, data }, { ...s, w, h, six: [back] as unknown as Six }, w * 2, h * 2);
  for (let y = 0; y < h * 2; y++) out.set(r.subarray(y * w * 2, (y + 1) * w * 2), (y + y0 * 2) * g.w + x0 * 2);
  return out;
}

/** Ressemblance de deux zones, de 0 à 1. */
function same(a: Float32Array, b: Float32Array) { let I = 0, U = 0; for (let i = 0; i < a.length; i += 3) { const p = a[i] < 0.5, q = b[i] < 0.5; if (p || q) { U++; if (p && q) I++; } } return U ? I / U : 1; }

/** Là où l'image n'a pas bougé, la zone d'avant compte encore : c'est ce qui supprime le scintillement. Là où elle bouge, seule la nouvelle compte. */
function steady(rgb: Uint8Array, was: Uint8Array): Float32Array {
  const k = new Float32Array(rgb.length / 3);
  for (let i = 0; i < k.length; i++) { const d = Math.max(Math.abs(rgb[i * 3] - was[i * 3]), Math.abs(rgb[i * 3 + 1] - was[i * 3 + 1]), Math.abs(rgb[i * 3 + 2] - was[i * 3 + 2])); k[i] = d > 26 ? 0 : 0.6 * (1 - d / 26); }
  return k;
}
function hold(now: Float32Array, was: Float32Array, k: Float32Array) { for (let i = 0; i < now.length; i++) now[i] += (was[i] - now[i]) * k[i]; }

const HEAD: Part[] = ["cheveux", "visage", "corps"], FACE: Part[] = ["visage", "iris", "sclere", "sourcils", "levres", "barbe", "tatouages"];

export async function follow(a: Follow): Promise<Zones> {
  try { return await step(a); } catch (e) { if (!(await slowPeople())) throw e; last = null; return step({ ...a, reset: true }); }
}
async function step({ g, reset, want, fast }: Follow): Promise<Zones> {
  const W = g.w >> 1, H = g.h >> 1, k = 0.5, { rgb, look } = small(g, W, H), c = canvasOf(g), seg = await fastPeople(c);
  const parts = want.flatMap((w) => (w.op === "pers" ? w.pt ?? [] : [])), near = parts.some((p) => HEAD.includes(p)), needFaces = parts.some((p) => FACE.includes(p)) || near;
  let s = last; if (reset || !s || s.w !== W || s.h !== H || newShot(s.look, look)) s = null;
  const whole = () => { const r = segment(seg, c); return r.m.map((m) => resizeMask(m, r.w, r.h, W, H)); };
  let box = s?.box ?? null, full: Six | null = null, fs = s?.faces ?? [], lost = s?.lost ?? 0; const look2 = !s || s.n % 8 === 0;
  // De temps en temps, ou tant qu'il n'y a personne : toute l'image, pour voir qui arrive.
  if (look2 || !box) {
    full = whole(); let seen = bounds(full[0], W, H);
    const d = await faces(), f = !fast && (!s || needFaces) ? findFaces(d, c) : d.detect(c).faceLandmarks.map((l) => l.map((p) => [p.x, p.y] as Pt));
    for (const q of f) { const b = boxOf(q, W, H), S = Math.max(b.w, b.h); seen = union(seen, clip({ x: b.x + b.w / 2 - S * 2.2, y: b.y - S * 0.7, w: S * 4.4, h: S * 8 }, W, H)); } // un visage trouvé : tout le corps est à regarder
    if (f.length >= fs.length) { fs = f; lost = 0; }
    const known = box; box = known && seen && seen.x >= known.x - 2 && seen.y >= known.y - 2 && seen.x + seen.w <= known.x + known.w + 2 && seen.y + seen.h <= known.y + known.h + 2 ? known : seen && !known ? square(seen, W, H) ?? { x: 0, y: 0, w: W, h: H } : known && seen ? square(union(clip(known, W, H), seen)!, W, H) ?? { x: 0, y: 0, w: W, h: H } : known;
  }
    let six: Six | null = null;
  const look1 = (b: Box) => { const o = Array.from({ length: 6 }, (_, i) => new Float32Array(W * H).fill(i ? 0 : 1)); blend(o, W, H, b, segment(seg, cut(c, { x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k }, 512))); return o; };
  // Le carré suivi, regardé de près : contours bien plus fins que l'image entière, et personne n'y est perdu.
  for (let t = 0; t < 3 && box; t++) {
    const b: Box = box; six = b.w >= W && b.h >= H ? full ?? whole() : look1(b);
    const n = bounds(six[0], W, H); if (!n) { box = null; break; }
    if (b.w >= W && b.h >= H ? !square(n, W, H) : fits(b, n, W, H)) break;
    box = square(n, W, H) ?? { x: 0, y: 0, w: W, h: H };
  }
  // Un morceau de la personne disparaît d'un coup, sans changement de plan : le modèle hésite. On regarde d'un peu plus loin puis d'un peu plus près, et on garde ce qui ressemble le plus à l'image d'avant.
  if (s && six && s.box) {
    let best = same(six[0], s.six[0]);
    for (const z of best < 0.8 ? [1.22, 0.87] : []) { const q = box ?? s.box, S = q.w * z, o = look1({ x: q.x + (q.w - S) / 2, y: q.y + (q.h - q.h * z) / 2, w: S, h: q.h * z }), v = same(o[0], s.six[0]); if (v > best) { best = v; six = o; box ??= q; } if (best > 0.88) break; }
  }
    six ??= full ?? whole(); if (!box) six = six.map((_, i) => new Float32Array(W * H).fill(i ? 0 : 1));
  if (needFaces && fs.length) {
    const d = await faces(), next: Pt[][] = [];
    for (const f of fs) {
      const b = boxOf(f, g.w, g.h), S = Math.max(b.w, b.h) * 2.6, q: Box = { x: b.x + b.w / 2 - S / 2, y: b.y + b.h / 2 - S / 2, w: S, h: S };
      const l = d.detect(cut(c, q, 512)).faceLandmarks.map((l) => l.map((p) => [(q.x + p.x * S) / g.w, (q.y + p.y * S) / g.h] as Pt))
        .sort((m, o) => far(m, f, g) - far(o, f, g))[0];
      if (!l) { if (s && lost < 3) next.push(f); continue; }
      // Visage presque immobile : ses points sont lissés, sinon les lèvres et les yeux trembleraient.
      const e = s ? 0.6 * Math.max(0, 1 - far(l, f, g) / (0.035 * Math.max(b.w, b.h))) : 0; next.push(e ? l.map((p, i) => [p[0] + (f[i][0] - p[0]) * e, p[1] + (f[i][1] - p[1]) * e] as Pt) : l);
    }
    lost = next.length < fs.length || (s && next.some((n) => fs.includes(n))) ? lost + 1 : 0; fs = next;
    if (near) for (const f of fs.slice(0, 2)) { const b = boxOf(f, W, H), S = Math.max(b.w, b.h) * 2.4; if (S < (box?.w ?? W) * 0.8) { const q = { x: b.x + b.w / 2 - S / 2, y: b.y + b.h * 0.42 - S / 2, w: S, h: S }; blend(six, W, H, q, segment(seg, cut(c, { x: q.x / k, y: q.y / k, w: S / k, h: S / k }, 512))); } }
  }
  tidy(six, W, H, fs);
  const calm = s ? steady(rgb, s.rgb) : null; if (s && calm && s.near === near) for (let i = 0; i < 6; i++) hold(six[i], s.six[i], calm);
  let p = 0; for (let i = 0; i < W * H; i++) p += six[0][i] < 0.5 ? 1 : 0;
  const scan: Scan = { w: W, h: H, six, faces: fs, guide: g, person: p / (W * H) }, none = () => new Uint8Array(g.w * g.h); let who: Uint8Array | null = null, air: Uint8Array | null = null, seenSky = true;
  const z = want.map((w) => {
    let m: Uint8Array;
    if (w.op === "pers") m = scan.person < 0.0015 && !fs.length ? none() : partsMask(scan, w.pt ?? [], g.w, g.h);
    else if (w.op === "ciel") {
      if (!air) { try { air = sky(g, scan, g.w, g.h); } catch { air = none(); seenSky = false; } if (s?.sky && calm) { const f = Float32Array.from(air), q = resizeMask(calm, W, H, g.w, g.h); hold(f, Float32Array.from(s.sky), q); air = Uint8Array.from(f, Math.round); } }
      m = air;
    } else { who ??= scan.person < 0.0015 ? none() : outline(g, scan); m = w.op === "fond" ? combine.invert(who) : who; }
    if (w.soft) { const r = Math.round(w.soft * w.soft * 0.06 * Math.max(g.w, g.h) + 1); m = Uint8Array.from(boxBlur(boxBlur(Float32Array.from(m), g.w, g.h, r), g.w, g.h, r), Math.round); }
    return m;
  });
    last = { w: W, h: H, n: (s?.n ?? 0) + 1, rgb, look, six, box, faces: fs, lost, sky: (air as Uint8Array | null)?.slice() ?? null, near };
  return { w: g.w, h: g.h, z, who: scan.person >= 0.0015 || fs.length > 0, sky: seenSky };
}
/** Distance entre deux visages, en pixels : du milieu à l'autre milieu. */
function far(a: Pt[], b: Pt[], g: Guide) { const p = boxOf(a, g.w, g.h), q = boxOf(b, g.w, g.h); return Math.hypot(p.x + p.w / 2 - q.x - q.w / 2, p.y + p.h / 2 - q.y - q.h / 2); }
