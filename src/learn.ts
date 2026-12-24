// Ce que l'application apprend de la façon de travailler du photographe : où il copie, déplace, exporte, et quelles
// séances il importe. Reste sur cet ordinateur (localStorage). La place des imports, elle, est apprise par disque (habits.rs).
import { basename, dirname } from "./api";

export type ActKind = "import" | "copie" | "deplace" | "export";
/** `from` : dossier de la séance (le projet s'il y en a un). */
export interface Act { at: number; what: ActKind; from: string; to: string; n: number; cat?: string }
const KEY = "s8.habitudes", OFF = "s8.habitudes.off", MAX = 500, DAY = 86_400_000;

const read = (): Act[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Act[]; } catch { return []; } };
const write = (l: Act[]) => localStorage.setItem(KEY, JSON.stringify(l.slice(-MAX)));
export const learning = () => !localStorage.getItem(OFF);
export const setLearning = (on: boolean) => { if (on) localStorage.removeItem(OFF); else localStorage.setItem(OFF, "1"); };
export const forgetAll = () => localStorage.removeItem(KEY);

export function learnAct(what: ActKind, from: string, to: string, n: number, cat?: string) {
  if (learning() && to && n > 0) write([...read(), { at: Date.now(), what, from, to, n, ...(cat ? { cat } : {}) }]);
}
/** Déplacement annulé : ce n'est pas une habitude. */
export function unlearnMove(tos: string[]) {
  const dirs = new Set(tos.map(dirname)), l = read(), i = l.map((a) => a.what === "deplace" && dirs.has(a.to)).lastIndexOf(true);
  if (i >= 0) { l.splice(i, 1); write(l); }
}

const sep = (p: string) => (p.includes("\\") ? "\\" : "/");
/** Le même geste refait depuis un autre dossier : un sous-dossier de la séance, un dossier à son nom ailleurs, ou une place fixe. */
function shape(a: Act): { key: string; at: (from: string) => string } {
  const s = sep(a.to);
  if (a.from && a.to.startsWith(a.from + s)) { const rel = a.to.slice(a.from.length); return { key: "dans la séance :" + rel, at: (f) => f + rel }; }
  if (a.from && basename(a.to) === basename(a.from)) { const up = dirname(a.to); return { key: "à son nom :" + up, at: (f) => up + s + basename(f) }; }
  return { key: a.to, at: () => a.to };
}

/** Dossiers où il copie (ou déplace) d'habitude depuis ce genre d'endroit, du plus fréquent au moins fréquent.
 *  Deux fois au moins, sur les trois derniers mois. */
export function usual(what: "copie" | "deplace", from: string, acts = read(), now = Date.now()): string[] {
  if (!learning()) return [];
  const seen = new Map<string, { n: number; last: number; to: string }>();
  for (const a of acts) {
    if (a.what !== what || now - a.at > 90 * DAY) continue;
    const p = shape(a), o = seen.get(p.key) ?? { n: 0, last: 0, to: p.at(from) };
    o.n++; o.last = a.at; seen.set(p.key, o);
  }
  return [...new Set([...seen.values()].filter((o) => o.n > 1 && o.to !== from).sort((a, b) => b.n - a.n || b.last - a.last).map((o) => o.to))].slice(0, 3);
}

const CAT: Record<string, string> = { perso: "perso", client: "pour un client", mariage: "de mariage", evenement: "d'événement" };
/** Ce qui a été compris, en phrases : montré dans les Réglages et donné à Claude quand on lui parle. */
export function learned(acts = read(), now = Date.now()): string[] {
  if (!learning()) return [];
  const l = acts.filter((a) => now - a.at < 180 * DAY), of = (w: ActKind) => l.filter((a) => a.what === w), out: string[] = [];
  const top = (keys: string[]) => { const m = new Map<string, number>(); for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
  const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
  const imports = of("import");
  if (imports.length > 1) {
    const [cat, n] = top(imports.map((a) => a.cat ?? ""))[0];
    out.push(`Vous importez surtout des séances ${CAT[cat] ?? "variées"} (${n} sur ${imports.length}), d'environ ${mid(imports.map((a) => a.n))} fichiers.`);
    for (const [c] of top(imports.map((a) => a.cat ?? ""))) {
      const [dir, k] = top(imports.filter((a) => (a.cat ?? "") === c).map((a) => dirname(a.to)))[0];
      if (k > 1) out.push(`Vos séances ${CAT[c] ?? "variées"} vont dans « ${dir} » (${k} fois).`);
    }
  }
  for (const [w, verb] of [["copie", "copiez"], ["deplace", "déplacez"]] as const)
    for (const [key, n] of top(of(w).map((a) => shape(a).key)).filter((x) => x[1] > 1).slice(0, 3)) {
      const [, how, where] = /^(dans la séance|à son nom) :(.*)$/.exec(key) ?? [null, "", key];
      out.push(`Vous ${verb} souvent des fichiers ${how === "dans la séance" ? `dans « ${where!.replace(/^[\\/]/, "")} », à l'intérieur de la séance` : how ? `dans « ${where!} », dans un dossier au nom de la séance` : `dans « ${where} »`} (${n} fois).`);
    }
  const ex = of("export");
  if (ex.length > 1) {
    const [dir, n] = top(ex.map((a) => dirname(a.to)))[0];
    out.push(`Vous exportez environ ${mid(ex.map((a) => a.n))} photos par séance${n > 1 ? `, le plus souvent dans « ${dir} »` : ""}.`);
  }
  return out;
}

/** Pour les messages envoyés à Claude. */
export function habitsNote(): string {
  const l = learned();
  return l.length ? "Habitudes de travail observées par l'application (à suivre par défaut) :\n- " + l.join("\n- ") : "";
}
