// Tris et filtres « comme Capture One », partagés par Trier et la Bibliothèque :
// tri dans les deux sens, étoiles avec ≥ = ≤, panneau Filtres avec les nombres, recherche avancée.
import { api, basename, Color, COLORS, dirname, Kind, Shot } from "./api";
import { askName, contextMenu } from "./menu";
import { h, modal, plural, saveSettings, settings, toast } from "./ui";

/** Ce qu'il faut savoir d'un fichier pour le filtrer (Entry de Trier, Item de la Bibliothèque). */
export interface Photo {
  name: string; path: string; ext: string; kind: Kind | null; size: number; mtime: number; rating: number; label: Color | null;
  keywords?: string[]; c1?: "edited" | "exported"; /** L'état Capture One de son dossier a été lu. */ c1Lu?: boolean; picked?: boolean; remark?: { love: boolean; text: string }; isDir?: boolean;
  /** Personnes et décor reconnus (onglet Personnes). */
  people?: string[]; place?: string | null;
}
/** Noms des personnes et des décors du dossier ouvert. */
export const known = { person: new Map<string, string>(), place: new Map<string, string>() };
/** Netteté (0 à 100) et défauts trouvés par « Tri complet », par « chemin|date » : une photo modifiée est à revoir. */
export const quality = new Map<string, { sharp: number; flaws: string[] }>();
export const qualityKey = (x: Photo) => x.path + "|" + x.mtime;
/** Ordre des photos : un critère, puis un deuxième pour départager. */
export interface Sort { key: string; dir: number; key2?: string; dir2?: number }
export type Op = "eq" | "ne" | "ge" | "le" | "gt" | "lt" | "has" | "nothas" | "starts" | "ends";
type RateOp = "ge" | "eq" | "le" | "gt" | "lt" | "ne";
type CType = "num" | "rating" | "wide" | "slow" | "text" | "choice" | "bool" | "date" | "month" | "year";
export interface Rule { key: string; op: Op; value: string }
export interface Group { all: boolean; rules: (Rule | Group)[] }
export interface Preset { name: string; rules: Group }
type S = Shot | undefined;

export interface Crit {
  key: string; group: string; label: string; type: CType;
  /** Demande l'EXIF, ou l'état Capture One. */
  need?: "shot" | "c1";
  unit?: string;
  num?: (x: Photo, s: S) => number | null | undefined;
  text?: (x: Photo, s: S) => string | null | undefined;
  list?: (x: Photo) => string[];
  bool?: (x: Photo, s: S) => boolean;
  choices?: () => [string, string][];
  fmt?: (v: number) => string;
  /** Visible dans le panneau Filtres ; "off" = proposé mais masqué au départ. */
  facet?: "on" | "off";
}

const isPhotoKind = (x: Photo) => x.kind === "raw" || x.kind === "image" || x.kind === "psd";
const pad = (n: number) => String(n).padStart(2, "0");
const nb = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
/** Jour de prise de vue « 2026-12-22 » ; à défaut, la date du fichier. */
export function dayOf(x: Photo, s: S): string {
  if (s?.taken) return s.taken.slice(0, 10).replace(/:/g, "-");
  const d = new Date(x.mtime);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function takenMs(x: Photo, s: S): number {
  const m = /^(\d{4})[-:](\d\d)[-:](\d\d)[ T](\d\d):(\d\d):?(\d\d)?/.exec(s?.taken ?? "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime() : x.mtime;
}
const orient = (s: S) => (!s?.width || !s.height ? null : s.width > s.height ? "Paysage" : s.width < s.height ? "Portrait" : "Carré");
const fixed = (...v: string[]) => () => v.map((x) => [x, x] as [string, string]);
const shutterText = (v: number) => (v >= 0.3 ? `${nb(v)} s` : `1/${Math.round(1 / v)}`);

const moment = (s: S) => { const t = s?.taken ? +s.taken.slice(11, 13) : NaN; return Number.isNaN(t) ? null : t < 5 || t >= 22 ? "Nuit" : t < 12 ? "Matin" : t < 18 ? "Après-midi" : "Soir"; };
export const FLAWS: [string, string][] = [["flou", "Floue"], ["surexposee", "Trop claire"], ["sousexposee", "Trop sombre"], ["doublon", "Presque la même qu'une autre"], ["meilleure", "La meilleure de sa rafale"], ["bonne", "Aucun défaut trouvé"]];
const G = { base: "Base", cam: "Appareil", expo: "Exposition", c1: "Suivi" };
const CRITS: Crit[] = [
  { key: "rating", group: G.base, label: "Étoiles", type: "rating", num: (x) => x.rating, facet: "on" },
  { key: "label", group: G.base, label: "Couleur", type: "choice", text: (x) => x.label ?? "none", facet: "on",
    choices: () => [...COLORS.map((c) => [c, settings.labels[c].name] as [string, string]), ["none", "Sans couleur"]] },
  { key: "date", group: G.base, label: "Date", type: "date", need: "shot", text: dayOf, facet: "on" },
  { key: "month", group: G.base, label: "Date (mois)", type: "month", need: "shot", text: (x, s) => dayOf(x, s).slice(0, 7) },
  { key: "year", group: G.base, label: "Date (année)", type: "year", need: "shot", text: (x, s) => dayOf(x, s).slice(0, 4) },
  { key: "person", group: G.base, label: "Personne", type: "choice", list: (x) => x.people ?? [], choices: () => [...known.person], facet: "on" },
  { key: "place", group: G.base, label: "Décor", type: "choice", list: (x) => (x.place ? [x.place] : []), choices: () => [...known.place], facet: "on" },
  { key: "keyword", group: G.base, label: "Mots-clés", type: "text", list: (x) => x.keywords ?? [], facet: "on" },
  { key: "name", group: G.base, label: "Nom du fichier", type: "text", text: (x) => x.name },
  { key: "ext", group: G.base, label: "Format", type: "text", text: (x) => x.ext.toUpperCase() || null, facet: "on" },
  { key: "kind", group: G.base, label: "Photo ou vidéo", type: "choice", text: (x) => (x.kind === "video" ? "Vidéo" : "Photo"), choices: fixed("Photo", "Vidéo") },
  { key: "folder", group: G.base, label: "Dossier", type: "text", text: (x) => basename(dirname(x.path)) },
  { key: "moment", group: G.base, label: "Moment de la journée", type: "choice", need: "shot", text: (_, s) => moment(s), choices: fixed("Matin", "Après-midi", "Soir", "Nuit") },
  { key: "flaw", group: G.base, label: "Défauts", type: "choice", list: (x) => quality.get(qualityKey(x))?.flaws ?? [], choices: () => FLAWS },
  { key: "sharp", group: G.base, label: "Netteté", type: "num", num: (x) => quality.get(qualityKey(x))?.sharp, fmt: (v) => v + " sur 100" },
  { key: "size", group: G.base, label: "Taille du fichier", type: "num", unit: "Mo", num: (x) => x.size / 1e6, fmt: (v) => nb(v) + " Mo" },
  { key: "orientation", group: G.base, label: "Orientation", type: "choice", need: "shot", text: (_, s) => orient(s), choices: fixed("Paysage", "Portrait", "Carré"), facet: "on" },
  { key: "width", group: G.base, label: "Largeur", type: "num", unit: "px", need: "shot", num: (_, s) => s?.width },
  { key: "height", group: G.base, label: "Hauteur", type: "num", unit: "px", need: "shot", num: (_, s) => s?.height },
  { key: "rejected", group: G.c1, label: "Rejetée", type: "bool", bool: (x) => x.rating < 0 },
  { key: "adjusted", group: G.c1, label: "Retouchée", type: "bool", need: "c1", bool: (x) => !!x.c1, facet: "off" },
  { key: "processed", group: G.c1, label: "Exportée", type: "bool", need: "c1", bool: (x) => x.c1 === "exported", facet: "off" },
  { key: "picked", group: G.c1, label: "Choisie par le client", type: "bool", bool: (x) => !!x.picked },
  { key: "love", group: G.c1, label: "Coup de cœur du client", type: "bool", bool: (x) => !!x.remark?.love },
  { key: "note", group: G.c1, label: "Note du client", type: "bool", bool: (x) => !!x.remark?.text },
  { key: "camera", group: G.cam, label: "Appareil", type: "text", need: "shot", text: (_, s) => s?.camera, facet: "on" },
  { key: "make", group: G.cam, label: "Marque", type: "text", need: "shot", text: (_, s) => s?.make, facet: "off" },
  { key: "lens", group: G.cam, label: "Objectif", type: "text", need: "shot", text: (_, s) => s?.lens, facet: "on" },
  { key: "serial", group: G.cam, label: "Numéro de série", type: "text", need: "shot", text: (_, s) => s?.serial, facet: "off" },
  { key: "owner", group: G.cam, label: "Propriétaire", type: "text", need: "shot", text: (_, s) => s?.owner, facet: "off" },
  { key: "iso", group: G.expo, label: "ISO", type: "num", need: "shot", num: (_, s) => s?.iso, fmt: (v) => String(v), facet: "on" },
  { key: "aperture", group: G.expo, label: "Ouverture", type: "wide", unit: "f/", need: "shot", num: (_, s) => s?.aperture, fmt: (v) => "f/" + nb(v), facet: "on" },
  { key: "shutter", group: G.expo, label: "Vitesse", type: "slow", unit: "s", need: "shot", num: (_, s) => s?.shutterSec, fmt: shutterText, facet: "off" },
  { key: "focal", group: G.expo, label: "Focale", type: "num", unit: "mm", need: "shot", num: (_, s) => (s?.focal ? Math.round(s.focal) : null), fmt: (v) => v + " mm", facet: "on" },
  { key: "bias", group: G.expo, label: "Correction d'exposition", type: "num", unit: "IL", need: "shot", num: (_, s) => s?.bias, fmt: (v) => (v > 0 ? "+" : "") + nb(v), facet: "off" },
  { key: "program", group: G.expo, label: "Programme d'exposition", type: "choice", need: "shot", text: (_, s) => s?.program, facet: "off",
    choices: fixed("Manuel", "Programme", "Priorité ouverture", "Priorité vitesse", "Créatif", "Action", "Portrait", "Paysage") },
  { key: "mode", group: G.expo, label: "Mode d'exposition", type: "choice", need: "shot", text: (_, s) => s?.mode, choices: fixed("Auto", "Manuel", "Bracketing auto"), facet: "off" },
  { key: "metering", group: G.expo, label: "Mesure de la lumière", type: "choice", need: "shot", text: (_, s) => s?.metering, facet: "off",
    choices: fixed("Matricielle", "Pondérée centrale", "Spot", "Multi-spot", "Moyenne", "Partielle") },
  { key: "flash", group: G.expo, label: "Flash", type: "choice", need: "shot", text: (_, s) => s?.flash, choices: fixed("Déclenché", "Non déclenché"), facet: "off" },
  { key: "wb", group: G.expo, label: "Balance des blancs", type: "choice", need: "shot", text: (_, s) => s?.wb, choices: fixed("Auto", "Manuelle"), facet: "off" },
  { key: "gps", group: G.expo, label: "Position GPS", type: "bool", need: "shot", bool: (_, s) => !!s?.gps },
];
export const CRIT = new Map(CRITS.map((c) => [c.key, c]));

const NUM_OPS: [Op, string][] = [["eq", "est égal à"], ["ne", "est différent de"], ["ge", "est supérieur ou égal à"], ["le", "est inférieur ou égal à"], ["lt", "est inférieur à"], ["gt", "est supérieur à"]];
const TEXT_OPS: [Op, string][] = [["has", "contient"], ["nothas", "ne contient pas"], ["starts", "commence par"], ["ends", "finit par"], ["eq", "est égal à"], ["ne", "est différent de"]];
const DATE_OPS: [Op, string][] = [["eq", "est le"], ["ne", "n'est pas le"], ["gt", "est après"], ["lt", "est avant"]];
const OPS: Record<CType, [Op, string][]> = {
  num: NUM_OPS, rating: NUM_OPS, text: TEXT_OPS, date: DATE_OPS, month: DATE_OPS, year: DATE_OPS,
  // Un grand nombre f/ est une ouverture plus fermée ; une grande durée, une vitesse plus lente.
  wide: [["eq", "est"], ["ge", "est plus fermée ou égale à"], ["le", "est plus ouverte ou égale à"], ["lt", "est plus ouverte que"], ["gt", "est plus fermée que"]],
  slow: [["eq", "est"], ["ge", "est plus lente ou égale à"], ["le", "est plus rapide ou égale à"], ["lt", "est plus rapide que"], ["gt", "est plus lente que"]],
  choice: [["eq", "est"], ["ne", "n'est pas"]],
  bool: [["eq", "est"]],
};
const RATE_OPS: [RateOp, string, string][] = [["ge", "≥", "supérieur ou égal"], ["eq", "=", "égal"], ["le", "≤", "inférieur ou égal"], ["gt", ">", "supérieur"], ["lt", "<", "inférieur"], ["ne", "≠", "différent"]];

export const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
/** « 1/200 », « 0,5 », « 2 s », « f/2,8 » → nombre. */
export function parseNum(t: string): number {
  const s = t.trim().replace(/^f\/?/i, "").replace(/\s/g, "").replace(",", ".");
  const f = /^([\d.]+)\/([\d.]+)/.exec(s);
  return f ? +f[1] / +f[2] : parseFloat(s);
}
function cmpNum(type: CType, a: number, op: Op, b: number): boolean {
  const tol = type === "slow" ? 0.02 * b : type === "wide" ? 0.01 * b : 0.051 * +(Math.abs(b) < 20 && !Number.isInteger(b)) + 1e-6;
  const eq = Math.abs(a - b) <= tol;
  return op === "eq" ? eq : op === "ne" ? !eq : op === "ge" ? eq || a > b : op === "le" ? eq || a < b : op === "gt" ? !eq && a > b : !eq && a < b;
}
/** Les étoiles ne concernent pas les photos rejetées : elles ont leur propre filtre. */
const rateOk = (r: number, op: Op, n: number) => r >= 0 && cmpNum("rating", r, op, n);

const isGroup = (r: Rule | Group): r is Group => "rules" in r;
/** Une règle pas encore remplie ne filtre rien. */
const filled = (r: Rule | Group): boolean => (isGroup(r) ? r.rules.some(filled)
  : !!CRIT.get(r.key) && r.value.trim() !== "" && (!["num", "wide", "slow"].includes(CRIT.get(r.key)!.type) || Number.isFinite(parseNum(r.value))));

function testRule(r: Rule, x: Photo, s: S): boolean {
  const c = CRIT.get(r.key)!;
  // EXIF pas encore lu (ou vidéo) : on ne sait pas, donc on ne montre pas. La date a celle du fichier en secours.
  if (c.need === "shot" && !s && !["date", "month", "year"].includes(c.type)) return false;
  if (c.type === "bool") return c.bool!(x, s) === (r.value === "1");
  if (c.type === "rating") return rateOk(x.rating, r.op, +r.value);
  if (c.num) { const v = c.num(x, s); return v == null ? r.op === "ne" : cmpNum(c.type, v, r.op, parseNum(r.value)); }
  const want = fold(r.value);
  const vals = (c.list ? c.list(x) : [c.text!(x, s) ?? ""]).map(fold);
  if (c.type === "date" || c.type === "month" || c.type === "year") {
    const v = vals[0];
    return r.op === "eq" ? v === want : r.op === "ne" ? v !== want : r.op === "gt" ? v > want : v < want;
  }
  switch (r.op) {
    case "has": return vals.some((v) => v.includes(want));
    case "nothas": return !vals.some((v) => v.includes(want));
    case "starts": return vals.some((v) => v.startsWith(want));
    case "ends": return vals.some((v) => v.endsWith(want));
    case "ne": return !vals.includes(want);
    default: return vals.includes(want);
  }
}
export function testGroup(g: Group, x: Photo, s: S): boolean {
  const on = g.rules.filter(filled);
  if (!on.length) return true;
  const ok = (r: Rule | Group) => (isGroup(r) ? testGroup(r, x, s) : testRule(r, x, s));
  return g.all ? on.every(ok) : on.some(ok);
}
const keysOf = (g: Group): string[] => g.rules.filter(filled).flatMap((r) => (isGroup(r) ? keysOf(r) : [r.key]));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Valeurs d'un fichier pour une rubrique du panneau. */
export function facetKeys(c: Crit, x: Photo, s: S): string[] {
  if (c.key === "rating") return [String(Math.max(-1, x.rating))];
  if (c.list) return c.list(x);
  if (c.type === "bool") return [c.bool!(x, s) ? "1" : "0"];
  if (c.num) { const v = c.num(x, s); return v == null ? [] : [String(+v.toPrecision(6))]; }
  const v = c.text!(x, s);
  return v ? [v] : [];
}
const hits = (c: Crit, set: Set<string>, x: Photo, s: S) =>
  facetKeys(c, x, s).some((k) => set.has(k) || (c.key === "date" && (set.has(k.slice(0, 7)) || set.has(k.slice(0, 4)))));

export class Filters {
  facets = new Map<string, Set<string>>();
  /** Réunir les rubriques : toutes (vrai) ou au moins une. */
  all = true;
  rate: { op: RateOp; n: number } | null = null;
  rateOp: RateOp = "ge";
  rules: Group = { all: true, rules: [] };
  /** « De … à … » : nombres et dates ; vide = pas de limite de ce côté. */
  between = new Map<string, [string, string]>();
  /** « Tri complet » est ouvert : toutes les infos servent. */
  full = false;

  span(key: string, lo: string, hi: string) { if (lo.trim() || hi.trim()) this.between.set(key, [lo, hi]); else this.between.delete(key); }
  set(key: string, vals: Iterable<string>) { const s = new Set(vals); if (s.size) this.facets.set(key, s); else this.facets.delete(key); }
  get(key: string): Set<string> { return this.facets.get(key) ?? new Set(); }
  toggle(key: string, v: string, multi: boolean) {
    const cur = this.get(key), had = cur.has(v);
    if (multi) { const s = new Set(cur); if (had) s.delete(v); else s.add(v); this.set(key, s); }
    else this.set(key, had && cur.size === 1 ? [] : [v]);
  }
  get rulesOn() { return this.rules.rules.some(filled); }
  get count() { return [...this.facets.values()].reduce((n, s) => n + s.size, 0) + (this.rate ? 1 : 0) + (this.rulesOn ? 1 : 0) + this.between.size; }
  clear() { this.facets.clear(); this.between.clear(); this.rate = null; this.rules = { all: true, rules: [] }; }
  /** Autre dossier : ses dates, appareils et mots-clés n'ont plus de sens ici. */
  leaveFolder() { for (const k of [...this.facets.keys()]) if (!["rating", "label", "ext", "orientation", "kind", "moment", "flaw"].includes(k)) this.facets.delete(k); this.between.clear(); }
  needs(what: "shot" | "c1", sort: Sort, panel: boolean): boolean {
    if (this.full) return true;
    const keys = [sort.key, sort.key2 ?? "", ...this.between.keys(), ...this.facets.keys(), ...(this.rulesOn ? keysOf(this.rules) : []), ...(panel ? shownFacets().map((c) => c.key) : [])];
    return keys.some((k) => CRIT.get(k)?.need === what);
  }
  test(x: Photo, s: S): boolean {
    if (this.rate && !rateOk(x.rating, this.rate.op, this.rate.n)) return false;
    if (this.facets.size) {
      const on = [...this.facets].filter(([k]) => CRIT.has(k));
      const ok = ([k, set]: [string, Set<string>]) => hits(CRIT.get(k)!, set, x, s);
      if (on.length && !(this.all ? on.every(ok) : on.some(ok))) return false;
    }
    for (const [k, [lo, hi]] of this.between) if (!inSpan(CRIT.get(k)!, lo, hi, x, s)) return false;
    return testGroup(this.rules, x, s);
  }
}
/** Entre les deux limites, comprises. Sans l'information, la photo ne s'affiche pas. */
function inSpan(c: Crit, lo: string, hi: string, x: Photo, s: S): boolean {
  if (c.type === "date") { const d = c.text!(x, s)!; return (!lo || d >= lo) && (!hi || d <= hi); }
  const v = c.num!(x, s), a = parseNum(lo), b = parseNum(hi);
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  return v != null && (Number.isNaN(a) || cmpNum(c.type, v, "ge", a)) && (Number.isNaN(b) || cmpNum(c.type, v, "le", b));
}

// ---------- tri ----------

/** Mêmes tris que Capture One. */
export const SORTS: [string, string][] = [
  ["name", "Nom"], ["date", "Date"], ["rating", "Étoiles"], ["label", "Couleur"], ["lens", "Objectif"], ["iso", "ISO"], ["focal", "Focale"], ["width", "Largeur"], ["height", "Hauteur"],
  ["size", "Taille du fichier"], ["processed", "Exportée"], ["aperture", "Ouverture"], ["shutter", "Vitesse"], ["ext", "Extension"], ["camera", "Appareil"], ["mtime", "Date de modification"],
  ["person", "Personne"], ["place", "Décor"], ["keyword", "Mots-clés"], ["kind", "Photo ou vidéo"], ["folder", "Dossier"], ["orientation", "Orientation"], ["sharp", "Netteté"], ["make", "Marque"], ["bias", "Correction d'exposition"],
  ["program", "Programme d'exposition"], ["flash", "Flash"], ["wb", "Balance des blancs"], ["picked", "Choisie par le client"], ["love", "Coup de cœur du client"], ["adjusted", "Retouchée"],
];
const coll = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });
export function sorter<T extends Photo>(by: Sort, shot: (x: T) => S): (a: T, b: T) => number {
  const one = compare<T>(by.key, by.dir, shot), two = by.key2 && by.key2 !== by.key ? compare<T>(by.key2, by.dir2 ?? 1, shot) : null;
  return (a, b) => one(a, b) || two?.(a, b) || coll.compare(a.name, b.name) || coll.compare(a.path, b.path);
}
/** Un seul critère ; 0 = à égalité. */
function compare<T extends Photo>(key: string, dir: number, shot: (x: T) => S): (a: T, b: T) => number {
  const c = CRIT.get(key);
  const val = (x: T): number | string | null => {
    const s = shot(x);
    if (key === "date") return takenMs(x, s);
    if (key === "mtime") return x.mtime;
    if (key === "label") return x.label ? COLORS.indexOf(x.label) : null;
    if (!c) return x.name;
    if (c.type === "bool") return c.bool!(x, s) ? 1 : 0;
    if (c.list) { const l = c.list(x).map((v) => valueLabel(c, v)).sort(coll.compare); return l[0] ?? null; }
    return (c.num ? c.num(x, s) : c.text!(x, s)) || (key === "rating" || key === "bias" ? 0 : null);
  };
  const memo = new Map<T, number | string | null>();
  const v = (x: T) => { let r = memo.get(x); if (r === undefined) { r = val(x); memo.set(x, r); } return r; };
  return (a, b) => {
    const p = v(a), q = v(b);
    // Ce qui n'a pas l'information reste à la fin, dans les deux sens.
    if (p === null || q === null) { if (p !== q) return p === null ? 1 : -1; }
    else { const d = typeof p === "number" && typeof q === "number" ? p - q : coll.compare(String(p), String(q)); if (d) return d * dir; }
    return 0;
  };
}
export function sortControl(cur: Sort, change: () => void): HTMLElement {
  return h("div.sortctl",
    h("select", { title: "Trier par", onchange: (e: Event) => { cur.key = (e.target as HTMLSelectElement).value; delete cur.key2; saveSettings(); change(); } },
      ...SORTS.map(([v, t]) => h("option", { value: v, selected: cur.key === v }, "Tri : " + t))),
    h("button.sortdir", { title: cur.dir > 0 ? "Ordre croissant : cliquer pour inverser" : "Ordre décroissant : cliquer pour inverser", onclick: () => { cur.dir *= -1; saveSettings(); change(); } }, cur.dir > 0 ? "↑" : "↓"));
}

// ---------- étoiles : ≥ = ≤ ----------

export function rateBar(f: Filters, change: () => void): HTMLElement {
  const on = f.rate;
  return h("div.grp.ratebar" + (on ? ".on" : ""),
    h("button.rateop", { title: "Comment comparer les étoiles : supérieur ou égal, égal, inférieur ou égal…", onclick: (e: MouseEvent) => contextMenu(e, RATE_OPS.map(([v, s, t]) => ({
      label: `${f.rateOp === v ? "✓ " : ""}${s}   ${t[0].toUpperCase() + t.slice(1)}`, action: () => { f.rateOp = v; if (f.rate) f.rate = { ...f.rate, op: v }; change(); } }))) }, RATE_OPS.find(([v]) => v === f.rateOp)![1] + " ▾"),
    ...[1, 2, 3, 4, 5].map((n) => h("button.star" + (on && n <= on.n ? ".on" : ""), {
      title: `${RATE_OPS.find(([v]) => v === f.rateOp)![2]} à ${n} étoile${n > 1 ? "s" : ""}`,
      onclick: () => { f.rate = on?.n === n ? null : { op: f.rateOp, n }; change(); },
    }, "★")));
}

/** Les filtres actifs en toutes lettres, chacun avec sa croix. */
export function activeChips(f: Filters, change: () => void): HTMLElement[] {
  const chip = (t: string, off: () => void) => h("button.fchip.on", { title: "Retirer ce filtre", onclick: () => { off(); change(); } }, t, h("span.n", "✕"));
  const out: HTMLElement[] = [];
  if (f.rate) out.push(chip(`${RATE_OPS.find(([v]) => v === f.rate!.op)![1]} ${"★".repeat(f.rate.n)}`, () => { f.rate = null; }));
  for (const [k, set] of f.facets) { const c = CRIT.get(k); if (c) out.push(chip(`${c.label} : ${[...set].map((v) => valueLabel(c, v)).join(", ")}`, () => f.facets.delete(k))); }
  for (const [k, [lo, hi]] of f.between) { const c = CRIT.get(k)!, t = (v: string) => (c.type === "date" ? valueLabel(c, v) : v + (c.unit && c.key !== "aperture" ? " " + c.unit : ""));
    out.push(chip(`${c.label} : ${lo && hi ? `de ${t(lo)} à ${t(hi)}` : lo ? `à partir de ${t(lo)}` : `jusqu'à ${t(hi)}`}`, () => f.between.delete(k))); }
  if (f.rulesOn) out.push(chip("Recherche avancée", () => { f.rules = { all: true, rules: [] }; }));
  if (out.length) out.push(h("button.mini.clear", { onclick: () => { f.clear(); change(); } }, "Tout effacer"));
  return out;
}

// ---------- panneau Filtres ----------

export function valueLabel(c: Crit, v: string): string {
  if (c.key === "rating") return v === "-1" ? "Rejetées" : v === "0" ? "Sans étoile" : "★".repeat(+v);
  if (c.choices) return c.choices().find(([k]) => k === v)?.[1] ?? v;
  if (c.type === "bool") return v === "1" ? "Oui" : "Non";
  if (c.key === "date") {
    const d = new Date(+v.slice(0, 4), +(v.slice(5, 7) || 1) - 1, +(v.slice(8, 10) || 1), 12);
    return v.length === 4 ? v : d.toLocaleDateString("fr-FR", v.length === 7 ? { month: "long", year: "numeric" } : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  return c.fmt ? c.fmt(+v) : v;
}
const shownFacets = () => CRITS.filter((c) => c.facet && (settings.filterShown.length ? settings.filterShown.includes(c.key) : c.facet === "on"));

/** Ce que le panneau doit savoir de l'écran qui l'affiche. */
export interface Host<T extends Photo> {
  f: Filters;
  pool: () => T[];
  shot: (x: T) => S;
  progress: () => { done: number; total: number } | null;
  change: () => void;
  found: () => number;
}
const openMonths = new Set<string>();

export function renderPanel<T extends Photo>(box: HTMLElement, host: Host<T>) {
  const { f } = host;
  const pool = host.pool().filter((x) => !x.isDir);
  const top = box.parentElement?.scrollTop ?? 0;
  const redraw = () => renderPanel(box, host);
  const row = (c: Crit, v: string, n: number, label: Node | string, cls = "", lead: Node | null = null) => {
    const on = f.get(c.key).has(v);
    return h("div.frow" + (on ? ".on" : "") + cls, { "data-v": v, title: "Cliquer : ne montrer que ça. Cmd/Ctrl + clic : en choisir plusieurs.",
      onclick: (e: MouseEvent) => { f.toggle(c.key, v, e.metaKey || e.ctrlKey); host.change(); } }, lead, h("span.grow", label), h("span.n", String(n)), h("span.fdot"));
  };
  const section = (c: Crit) => {
    const m = new Map<string, number>();
    for (const x of pool) for (const k of facetKeys(c, x, host.shot(x))) m.set(k, (m.get(k) ?? 0) + 1);
    let rows: HTMLElement[] = [];
    if (c.key === "rating") rows = ["5", "4", "3", "2", "1", "0", "-1"].map((v) => row(c, v, m.get(v) ?? 0, valueLabel(c, v), +v > 0 ? ".stars" : ""));
    else if (c.key === "label") rows = c.choices!().map(([v, t]) => row(c, v, m.get(v) ?? 0, t, "", h("span.dot." + v)));
    else if (c.key === "date") {
      const months = new Map<string, number>(), years = new Map<string, number>();
      for (const [d, n] of m) { months.set(d.slice(0, 7), (months.get(d.slice(0, 7)) ?? 0) + n); years.set(d.slice(0, 4), (years.get(d.slice(0, 4)) ?? 0) + n); }
      const desc = (x: Map<string, number>) => [...x].sort((a, b) => (a[0] < b[0] ? 1 : -1));
      const auto = months.size === 1;
      for (const [y, n] of desc(years)) {
        rows.push(row(c, y, n, y));
        for (const [mo, k] of desc(months).filter(([v]) => v.startsWith(y))) {
          const open = auto || openMonths.has(mo);
          rows.push(row(c, mo, k, valueLabel(c, mo), ".in1", h("button.fcaret", { title: "Voir les jours", onclick: (e: Event) => { e.stopPropagation(); if (open) openMonths.delete(mo); else openMonths.add(mo); redraw(); } }, open ? "▾" : "▸")));
          if (open) rows.push(...desc(m).filter(([d]) => d.startsWith(mo)).map(([d, q]) => row(c, d, q, valueLabel(c, d), ".in2")));
        }
      }
    } else {
      // Un filtre actif reste visible même s'il ne trouve rien ici.
      for (const v of f.get(c.key)) if (!m.has(v)) m.set(v, 0);
      const num = !!c.num;
      rows = [...m].sort((a, b) => (num ? +a[0] - +b[0] : coll.compare(a[0], b[0]))).map(([v, n]) => row(c, v, n, valueLabel(c, v)));
    }
    if (!rows.length) return null;
    const shut = settings.filterClosed.includes(c.key);
    return h("details.fsec", { "data-k": c.key, ...(shut ? {} : { open: true }), ontoggle: (e: Event) => {
      const open = (e.target as HTMLDetailsElement).open;
      if (open === !settings.filterClosed.includes(c.key)) return;
      settings.filterClosed = open ? settings.filterClosed.filter((k) => k !== c.key) : [...settings.filterClosed, c.key]; saveSettings();
    } }, h("summary", c.label, f.get(c.key).size ? h("span.fdot.on") : null), ...rows);
  };
  const prog = host.progress();
  const choose = h("details.fchoose", h("summary", "Afficher / masquer des filtres"),
    ...CRITS.filter((c) => c.facet).map((c) => h("label.check", h("input", { type: "checkbox", checked: shownFacets().includes(c), onchange: (e: Event) => {
      const now = new Set(shownFacets().map((x) => x.key));
      if ((e.target as HTMLInputElement).checked) now.add(c.key); else { now.delete(c.key); f.facets.delete(c.key); }
      settings.filterShown = now.size ? [...now] : ["rating"]; saveSettings(); chooseOpen = true; host.change();
    } }), c.label)));
  if (chooseOpen) choose.setAttribute("open", "");
  choose.addEventListener("toggle", () => { chooseOpen = (choose as HTMLDetailsElement).open; });
  box.replaceChildren(
    h("div.fhead", h("button.adv" + (f.rulesOn ? ".on" : ""), { title: "Plusieurs règles : étoiles supérieures ou égales à, ISO inférieur à, objectif contient…", onclick: () => openAdvanced(host) }, "Recherche avancée…"),
      f.count ? h("button.mini", { onclick: () => { f.clear(); host.change(); } }, "Effacer") : null),
    h("label.check.fall", { title: "Décoché : une photo s'affiche dès qu'elle répond à une seule des rubriques choisies" },
      h("input", { type: "checkbox", checked: f.all, onchange: (e: Event) => { f.all = (e.target as HTMLInputElement).checked; host.change(); } }), "Répondre à toutes les rubriques"),
    settings.filterPresets.length ? h("details.fsec", { open: true }, h("summary", "Mes recherches"), ...settings.filterPresets.map((p, i) =>
      h("div.frow", { onclick: () => { f.rules = clone(p.rules); host.change(); } }, h("span.grow", "✦ " + p.name),
        h("button.mini", { title: "Retirer", onclick: (e: Event) => { e.stopPropagation(); settings.filterPresets.splice(i, 1); saveSettings(); redraw(); } }, "✕")))) : "",
    prog ? h("div.fprog", `Lecture des infos… ${nb(prog.done)}/${nb(prog.total)}`) : "",
    ...shownFacets().map(section).filter((x): x is HTMLElement => !!x), choose);
  if (box.parentElement) box.parentElement.scrollTop = top;
}
let chooseOpen = false;

/** Onglets « Dossiers | Filtres » (et « Personnes » dans Trier) en haut de la colonne de gauche. */
export function sideTabs(side: HTMLElement, folders: HTMLElement, panel: HTMLElement, onShow: () => void, who?: HTMLElement) {
  const boxes = [folders, panel, ...(who ? [who] : [])];
  let at = 0;
  const show = (i: number) => {
    at = i;
    tabs.forEach((t, k) => t.classList.toggle("on", k === i));
    boxes.forEach((b, k) => { b.style.display = k === i ? "" : "none"; });
    side.scrollTop = 0;
    if (i === 1) onShow();
  };
  const tabs = ["Dossiers", "Filtres", "Personnes"].slice(0, boxes.length).map((t, i) => h("button" + (i === 1 && who ? ".av" : ""), { onclick: () => show(i) }, t));
  side.append(h("div.seg.sidetabs", ...tabs), ...boxes);
  show(0);
  return { show, get open() { return at === 1; }, count: (n: number) => tabs[1].replaceChildren("Filtres", n ? h("span.count", String(n)) : "") };
}

// ---------- recherche avancée ----------

const BUILTIN: [string, Group][] = [
  ["3 étoiles et plus", { all: true, rules: [{ key: "rating", op: "ge", value: "3" }] }],
  ["2 étoiles et moins", { all: true, rules: [{ key: "rating", op: "le", value: "2" }] }],
  ["5 étoiles ou vert", { all: false, rules: [{ key: "rating", op: "eq", value: "5" }, { key: "label", op: "eq", value: "green" }] }],
  ["4 étoiles et plus, pas encore exportées", { all: true, rules: [{ key: "rating", op: "ge", value: "4" }, { key: "processed", op: "eq", value: "0" }] }],
  ["Portraits en hauteur", { all: true, rules: [{ key: "orientation", op: "eq", value: "Portrait" }] }],
];
const DEFAULT_VAL: Partial<Record<CType, string>> = { rating: "3", bool: "1" };
const newRule = (key = "rating"): Rule => { const c = CRIT.get(key)!; return { key, op: c.type === "rating" ? "ge" : OPS[c.type][0][0], value: DEFAULT_VAL[c.type] ?? c.choices?.()[0]?.[0] ?? "" }; };

export function openAdvanced<T extends Photo>(host: Host<T>) {
  const { f } = host;
  const m = modal("Recherche avancée", { wide: true });
  const found = h("span.muted");
  const list = h("div.advrules");
  if (!f.rules.rules.length) f.rules = { all: true, rules: [newRule()] };
  const live = () => { host.change(); found.textContent = `${plural(host.found(), "fichier")} ${host.found() > 1 ? "trouvés" : "trouvé"}`; };

  const valueInput = (r: Rule, c: Crit): HTMLElement => {
    const set = (v: string) => { r.value = v; live(); };
    const pick = (opts: [string, string][]) => {
      if (!opts.some(([v]) => v === r.value)) r.value = opts[0]?.[0] ?? "";
      return h("select.val", { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, ...opts.map(([v, t]) => h("option", { value: v, selected: v === r.value }, t)));
    };
    if (c.type === "rating") return pick([0, 1, 2, 3, 4, 5].map((n) => [String(n), n ? "★".repeat(n) : "Sans étoile"]));
    if (c.type === "bool") return pick([["1", "vrai"], ["0", "faux"]]);
    if (c.choices) return pick(c.choices());
    const type = c.type === "date" ? "date" : c.type === "month" ? "month" : "text";
    const known = c.type === "text" ? [...new Set(host.pool().filter((x) => !x.isDir).flatMap((x) => facetKeys(c, x, host.shot(x))))].sort(coll.compare).slice(0, 200) : [];
    const id = "adv" + Math.random().toString(36).slice(2);
    const ph = c.key === "shutter" ? "1/200" : c.key === "aperture" ? "2,8" : c.type === "year" ? "2026" : c.key === "iso" ? "800" : c.type === "month" ? "2026-12" : "";
    return h("span.val", h("input", { type, value: r.value, placeholder: ph, ...(known.length && c.key !== "name" ? { list: id } : {}), oninput: (e: Event) => set((e.target as HTMLInputElement).value) }),
      known.length && c.key !== "name" ? h("datalist", { id }, ...known.map((v) => h("option", { value: v }))) : null,
      c.unit && c.key !== "aperture" ? h("span.muted", c.unit) : null);
  };
  const ruleRow = (g: Group, r: Rule): HTMLElement => {
    const c = CRIT.get(r.key)!;
    const groups = [...new Set(CRITS.map((x) => x.group))];
    return h("div.advrow",
      h("select.crit", { onchange: (e: Event) => { Object.assign(r, newRule((e.target as HTMLSelectElement).value)); draw(); } },
        ...groups.map((n) => h("optgroup", { label: n }, ...CRITS.filter((x) => x.group === n).map((x) => h("option", { value: x.key, selected: x.key === r.key }, x.label))))),
      h("select.op", { onchange: (e: Event) => { r.op = (e.target as HTMLSelectElement).value as Op; live(); } }, ...OPS[c.type].map(([v, t]) => h("option", { value: v, selected: v === r.op }, t))),
      valueInput(r, c),
      h("button.icon", { title: "Retirer cette règle", onclick: () => { g.rules.splice(g.rules.indexOf(r), 1); draw(); } }, "−"),
      h("button.icon", { title: "Ajouter une règle", onclick: () => { g.rules.splice(g.rules.indexOf(r) + 1, 0, newRule()); draw(); } }, "＋"));
  };
  const groupBox = (g: Group, parent: Group | null): HTMLElement => h("div.advgroup" + (parent ? ".in" : ""),
    h("div.advmatch", "Répondre à ", h("select", { onchange: (e: Event) => { g.all = (e.target as HTMLSelectElement).value === "1"; live(); } },
      h("option", { value: "1", selected: g.all }, "toutes les règles"), h("option", { value: "0", selected: !g.all }, "au moins une règle")),
      parent ? h("button.mini", { onclick: () => { parent.rules.splice(parent.rules.indexOf(g), 1); draw(); } }, "Retirer le groupe") : null),
    ...g.rules.map((r) => (isGroup(r) ? groupBox(r, g) : ruleRow(g, r))),
    h("div.advadd", h("button.small", { onclick: () => { g.rules.push(newRule()); draw(); } }, "＋ Règle"),
      parent ? null : h("button.small", { title: "Mélanger « toutes » et « au moins une »", onclick: () => { g.rules.push({ all: false, rules: [newRule(), newRule("label")] }); draw(); } }, "＋ Groupe de règles")));
  const draw = () => { list.replaceChildren(groupBox(f.rules, null)); live(); };

  const presets = h("select", { onchange: (e: Event) => {
    const i = +(e.target as HTMLSelectElement).value;
    const p = i < BUILTIN.length ? BUILTIN[i][1] : settings.filterPresets[i - BUILTIN.length]?.rules;
    (e.target as HTMLSelectElement).value = "";
    if (p) { f.rules = clone(p); draw(); }
  } });
  const fillPresets = () => presets.replaceChildren(h("option", { value: "" }, "Recherches prêtes…"), h("optgroup", { label: "Modèles" }, ...BUILTIN.map(([n], i) => h("option", { value: i }, n))),
    ...(settings.filterPresets.length ? [h("optgroup", { label: "Mes recherches" }, ...settings.filterPresets.map((p, i) => h("option", { value: BUILTIN.length + i }, p.name)))] : []));
  fillPresets();
  m.body.append(h("div.advtop", presets), list);
  m.foot.append(found, h("div.grow"),
    h("button", { onclick: () => { f.rules = { all: true, rules: [] }; host.change(); m.close(); } }, "Effacer"),
    h("button", { onclick: async () => {
      if (!f.rulesOn) return toast("Remplissez d'abord une règle.", "info");
      const name = await askName("Nom de cette recherche", "", "Enregistrer");
      if (!name) return;
      settings.filterPresets.push({ name, rules: clone(f.rules) }); saveSettings(); fillPresets(); host.change();
      toast("Enregistrée : retrouvez-la dans « Mes recherches », dans tous les dossiers.", "ok", 3500);
    } }, "Enregistrer…"),
    h("button.primary", { onclick: () => m.close() }, "Terminé"));
  draw();
}

// ---------- lecture des infos de prise de vue ----------

/** Après une rotation d'un quart de tour, largeur et hauteur s'échangent. */
export const turned = (s: Shot): Shot => ({ ...s, width: s.height, height: s.width });

/** Infos EXIF d'un dossier, lues par paquets sans bloquer l'écran (Trier). */
export class Shots {
  private map = new Map<string, Shot>();
  private tok = 0;
  private busy = false;
  /** Lecture impossible (disque débranché) : on n'insiste pas avant la prochaine ouverture du dossier. */
  private failed = false;
  progress: { done: number; total: number } | null = null;
  private key(x: Photo) { return x.path + "|" + x.mtime; }
  get(x: Photo): S { return this.map.get(this.key(x)); }
  stop() { this.tok++; this.busy = false; this.failed = false; this.progress = null; }
  async load(list: Photo[], step: () => void) {
    if (this.busy || this.failed) return;
    const want = list.filter((x) => isPhotoKind(x) && !this.map.has(this.key(x)));
    if (!want.length) return;
    const tok = ++this.tok;
    this.busy = true;
    if (this.map.size > 60_000) this.map.clear();
    let shown = 0;
    for (let i = 0; i < want.length; i += 150) {
      const part = want.slice(i, i + 150);
      this.progress = { done: i, total: want.length };
      if (!i || Date.now() - shown > 900) { shown = Date.now(); step(); }
      const res = await api.shotInfos(part.map((x) => x.path)).catch(() => null);
      if (tok !== this.tok) return;
      if (!res) { this.failed = true; break; }
      for (const x of part) this.map.set(this.key(x), res[x.path] ?? {});
    }
    this.busy = false; this.progress = null;
    step();
  }
}
