// Développer : ce qu'on garde pour une photo (fichier « DSC_1.NEF.s8dev », à côté d'elle).

import { newRemodel, readRemodel, remodelActive, type Remodel } from "./remodeler";

/** Réglages communs à l'image et aux calques : -100 à 100 (exposition : en diaphragmes). */
export const KEYS = ["ev", "con", "hi", "sh", "wh", "bl", "temp", "tint", "sat", "vib", "hue", "clar", "tex", "haze", "sharp", "nr", "soft"] as const;
export type Key = (typeof KEYS)[number];
export type Adj = Record<Key, number>;
export const noAdj = (): Adj => Object.fromEntries(KEYS.map((k) => [k, 0])) as Adj;

export const BANDS = ["Rouges", "Oranges", "Jaunes", "Verts", "Turquoises", "Bleus", "Violets", "Magentas"];
export type Pt = [number, number];

/** Retouche : trait (fractions de l'image), rayon (fraction du grand côté), décalage de la source. */
export interface Heal { pts: Pt[]; r: number; dx: number; dy: number; soft: number; op: number; clone: boolean; rim: number[][] }

export type Shape =
  | { t: "linear"; a: Pt; b: Pt }
  | { t: "radial"; c: Pt; rx: number; ry: number; ang: number; feather: number; out: boolean };

export interface Layer {
  id: number; name: string; on: boolean; op: number; adj: Adj;
  /** Dégradé encore modifiable ; dès qu'on peint dessus, il devient un masque ordinaire. */
  shape?: Shape;
  /** Plage de luminosité : le calque n'agit qu'entre ces deux valeurs (0 à 1). */
  lum?: [number, number];
  /** Masque en niveaux de gris, à la taille maskSize() ; partagé entre les étapes d'annulation, jamais modifié sur place une fois enregistré. */
  mask: Uint8Array;
}

export interface Grade { h: number; s: number; l: number }
/** Rendu de départ (couleurs.ts) : la base sur laquelle s'ajoutent les réglages. */
export const RENDUS = ["standard", "portrait", "paysage", "vif", "neutre", "lineaire"] as const;
export type Rendu = (typeof RENDUS)[number];
/** Encres de la correction sélective : cyan, magenta, jaune, noir (-100 à 100). */
export type Ink = [number, number, number, number];
export const newSel = (): Ink[] => Array.from({ length: 9 }, () => [0, 0, 0, 0]);
/** Éditeur avancé : couleur prélevée (teinte en radians, saturation, lumière, en OKLab), étendue et douceur (0 à 100), puis teinte, saturation, luminosité (-100 à 100). */
export interface Plage { h: number; c: number; l: number; w: number; f: number; dh: number; ds: number; dl: number }
export const MAX_PLAGES = 6;
export interface Crop { cx: number; cy: number; w: number; h: number; angle: number }

/** Retouche portrait : 0 à 100, sauf texture, lumière, chaleur (-100 à 100). f_ : visage, b_ : cou et corps. */
export const PKEYS = ["f_even", "f_soft", "f_tex", "f_tone", "b_even", "b_soft", "b_tex", "b_tone", "f_shine", "f_light", "f_warm", "f_spot", "b_shine", "b_light", "b_warm", "b_spot",
  "w_front", "w_eyes", "w_smile", "circles", "iris_l", "iris_c", "iris_s", "scl_l", "scl_w", "teeth_l", "teeth_w", "match", "lip_c", "lip_l", "blush", "brow", "contour", "glow", "hair_shine", "hair_l", "hair_c", "beard_l", "beard_s", "tattoo", "hair_soft", "hair_fly", "t_hue", "t_sat", "t_lum", "w_lion", "w_mario", "w_neck"] as const;
export type PKey = (typeof PKEYS)[number];
export interface Portrait {
  on: boolean; impact: number; v: Record<PKey, number>;
  /** Grains de beauté gardés ; taches gardées une par une (position). */
  moles: boolean; keep: Pt[];
  /** Couleurs choisies (rang dans les nuanciers). */
  lip: number; blush: number; hair: number;
  /** Teint de référence choisi à la pipette (log2 R/V, log2 B/V, lumière) ; null : celui du visage. */
  tone: [number, number, number] | null;
}
export const newPortrait = (v: Partial<Record<PKey, number>> = {}): Portrait => ({ on: false, impact: 100, v: { ...(Object.fromEntries(PKEYS.map((k) => [k, 0])) as Record<PKey, number>), ...v }, moles: true, keep: [], lip: 0, blush: 0, hair: 0, tone: null });
/** Quelque chose à faire ? Sinon, aucune analyse n'est lancée. */
export const portraitActive = (p: Portrait) => p.on && p.impact > 0 && PKEYS.some((k) => p.v[k] !== 0);

export type Chan = "rgb" | "luma" | "r" | "g" | "b";
export const CHANS: Chan[] = ["rgb", "luma", "r", "g", "b"];
export type LChan = "rgb" | "r" | "g" | "b";
export const LCHANS: LChan[] = ["rgb", "r", "g", "b"];
export type Curves = Record<Chan, Pt[]>;
/** Niveaux d'une couche : noir d'entrée, milieu (−100…100), blanc d'entrée, noir de sortie, blanc de sortie (0…255). */
export type Lev = [number, number, number, number, number];
export type Levels = Record<LChan, Lev>;
export const newLev = (): Lev => [0, 0, 255, 0, 255];
export const newCurves = (): Curves => ({ rgb: [[0, 0], [1, 1]], luma: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] });
export const newLevels = (): Levels => ({ rgb: newLev(), r: newLev(), g: newLev(), b: newLev() });
export const flatCurve = (p: Pt[]) => p.length === 2 && p[0][0] === 0 && p[0][1] === 0 && p[1][0] === 1 && p[1][1] === 1;
export const flatLev = (l: Lev) => l[0] === 0 && l[1] === 0 && l[2] === 255 && l[3] === 0 && l[4] === 255;

/** Une retouche IA posée sur la photo : laquelle (rangée dans « photo.s8ia »), visible ou non, à quelle intensité (0 à 1). */
export interface IaRef { id: string; on: boolean; k: number }
export const iaRefs = (v: unknown): IaRef[] => (Array.isArray(v) ? v : []).filter((r) => r && typeof r.id === "string" && /^[0-9a-f]{1,16}$/.test(r.id)).slice(0, 8).map((r) => ({ id: r.id, on: r.on !== false, k: Math.min(1, Math.max(0, typeof r.k === "number" && Number.isFinite(r.k) ? r.k : 1)) }));
/** Celles qui se voient, dans l'ordre où elles sont posées. */
export const iaOn = (l: IaRef[]): IaRef[] => l.filter((r) => r.on && r.k > 0);

export interface Dev {
  portrait: Portrait;
  adj: Adj;
  /** Courbes par couche (points de 0 à 1) ; `luma` change la lumière sans toucher aux couleurs. */
  curves: Curves;
  levels: Levels;
  hsl: [number, number, number][];
  grade: [Grade, Grade, Grade];
  /** Roue « Général » : toute l'image, en plus des trois autres. */
  master: Grade;
  rendu: Rendu;
  /** Correction sélective : rouges, jaunes, verts, cyans, bleus, magentas, blancs, neutres, noirs. */
  sel: Ink[];
  plages: Plage[];
  vig: number; grain: number; bw: boolean;
  /** Centre et taille en fraction de l'image (avant rotation), angle en degrés. null : image entière. */
  crop: Crop | null;
  heals: Heal[];
  /** Remodeler : gestes au pinceau et curseurs du visage. */
  remodel: Remodel;
  layers: Layer[];
  /** Retouches IA, posées sur la photo avant tout le reste. Propres à cette photo : jamais copiées sur une autre. */
  ia: IaRef[];
}

export const newDev = (): Dev => ({
  portrait: newPortrait(),
  adj: noAdj(), curves: newCurves(), levels: newLevels(), hsl: BANDS.map(() => [0, 0, 0]),
  grade: [{ h: 220, s: 0, l: 0 }, { h: 30, s: 0, l: 0 }, { h: 45, s: 0, l: 0 }], master: { h: 30, s: 0, l: 0 },
  rendu: "standard", sel: newSel(), plages: [],
  vig: 0, grain: 0, bw: false, crop: null, heals: [], remodel: newRemodel(), layers: [], ia: [],
});

export const MAX_LAYERS = 16;

/** Taille des masques : 2048 points sur le grand côté. */
export function maskSize(fullW: number, fullH: number): [number, number] {
  const k = 2048 / Math.max(fullW, fullH);
  return [Math.max(8, Math.round(fullW * k)), Math.max(8, Math.round(fullH * k))];
}

/** Copie pour l'annulation : les masques sont partagés, tout le reste est recopié. */
export function cloneDev(d: Dev): Dev {
  const layers = d.layers.map((l) => ({ ...l, adj: { ...l.adj }, shape: l.shape ? structuredClone(l.shape) : undefined, lum: l.lum ? ([...l.lum] as [number, number]) : undefined }));
  return { ...structuredClone({ ...d, layers: [] }), layers };
}

const isNeutral = (a: Adj) => KEYS.every((k) => !a[k]);
/** Rien n'a été touché : pas besoin de garder un fichier. */
export function untouched(d: Dev): boolean {
  return isNeutral(d.adj) && PKEYS.every((k) => !d.portrait.v[k]) && d.portrait.tone === null && d.portrait.moles && d.portrait.impact === 100 && !d.layers.length && !d.heals.length && !remodelActive(d.remodel) && !d.ia.length && !d.crop && !d.vig && !d.grain && !d.bw
    && d.hsl.every((b) => b.every((v) => !v)) && [...d.grade, d.master].every((g) => !g.s && !g.l) && d.rendu === "standard" && d.sel.every((q) => q.every((v) => !v)) && !d.plages.length && CHANS.every((c) => flatCurve(d.curves[c]))
    && LCHANS.every((c) => flatLev(d.levels[c]));
}

// ---------- masques <-> texte (PNG en niveaux de gris) ----------

async function maskToText(m: Uint8Array, w: number, h: number): Promise<string> {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d")!, d = x.createImageData(w, h), p = new Uint32Array(d.data.buffer);
  for (let i = 0; i < m.length; i++) p[i] = 0xff000000 | (m[i] * 0x010101);
  x.putImageData(d, 0, 0);
  return c.toDataURL("image/png");
}

async function textToMask(s: string, w: number, h: number): Promise<Uint8Array> {
  const im = new Image(); im.src = s; await im.decode();
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true })!; x.drawImage(im, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4];
  return m;
}

const textCache = new WeakMap<Uint8Array, string>();
export async function toFile(d: Dev, w: number, h: number): Promise<unknown> {
  const layers = [];
  for (const l of d.layers) {
    let t = l.shape ? "" : textCache.get(l.mask);
    if (t === undefined) { t = await maskToText(l.mask, w, h); textCache.set(l.mask, t); }
    layers.push({ ...l, mask: t });
  }
  return { v: 1, app: "Studio 8", ...d, layers };
}

export async function fromFile(o: unknown, w: number, h: number, raster: (s: Shape) => Uint8Array): Promise<Dev> {
  const d = newDev();
  if (!o || typeof o !== "object") return d;
  const s = o as Partial<Dev> & { layers?: (Omit<Layer, "mask"> & { mask: string })[] };
  Object.assign(d.adj, s.adj);
  const pts = (v: unknown): v is Pt[] => Array.isArray(v) && v.length >= 2 && v.every((q) => Array.isArray(q) && q.length === 2 && q.every((n) => typeof n === "number" && n >= 0 && n <= 1));
  // Fichiers d'avant les courbes par couche : une seule courbe, celle de l'ensemble.
  const old = (s as { curve?: unknown }).curve; if (pts(old)) d.curves.rgb = old;
  if (s.curves) for (const c of CHANS) if (pts(s.curves[c])) d.curves[c] = s.curves[c];
  if (s.levels) for (const c of LCHANS) { const l = s.levels[c]; if (Array.isArray(l) && l.length === 5 && l.every((n) => typeof n === "number" && Number.isFinite(n))) d.levels[c] = [...l] as Lev; }
  if (Array.isArray(s.hsl) && s.hsl.length === 8) d.hsl = s.hsl;
  if (Array.isArray(s.grade) && s.grade.length === 3) d.grade = s.grade;
  // Absents des fichiers plus anciens : on garde alors la valeur neutre.
  const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);
  if (s.master) d.master = { h: num(s.master.h, 0, 360), s: num(s.master.s, 0, 100), l: num(s.master.l, -100, 100) };
  if (RENDUS.includes(s.rendu as Rendu)) d.rendu = s.rendu as Rendu;
  if (Array.isArray(s.sel)) d.sel = d.sel.map((q, i) => q.map((_, k) => num(s.sel![i]?.[k], -100, 100)) as Ink);
  if (Array.isArray(s.plages)) d.plages = s.plages.filter((q) => q && typeof q.h === "number").slice(0, MAX_PLAGES).map((q) => ({ h: num(q.h, 0, 6.2832), c: num(q.c, 0, 0.5), l: num(q.l, 0, 1), w: num(q.w, 0, 100), f: num(q.f, 0, 100), dh: num(q.dh, -100, 100), ds: num(q.ds, -100, 100), dl: num(q.dl, -100, 100) }));
  d.vig = +(s.vig ?? 0) || 0; d.grain = +(s.grain ?? 0) || 0; d.bw = !!s.bw; d.crop = s.crop ?? null;
  d.heals = Array.isArray(s.heals) ? s.heals : []; d.ia = iaRefs(s.ia); d.remodel = readRemodel(s.remodel);
  if (s.portrait) d.portrait = { ...d.portrait, ...s.portrait, v: { ...d.portrait.v, ...s.portrait.v } };
  for (const l of s.layers ?? []) {
    const mask = l.shape ? raster(l.shape) : await textToMask(l.mask, w, h);
    d.layers.push({ ...l, adj: { ...noAdj(), ...l.adj }, mask });
  }
  return d;
}
