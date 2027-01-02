// Petits outils d'interface, réglages et état partagé.
import type { ScopeKind } from "./scopes";
import { learnAct } from "./learn";
import { signaler } from "./rapports";
import { api, basename, Category, Color, dirname, join, Volume, Watermark } from "./api";

type Attrs = Record<string, unknown> & { class?: string; style?: string };
type Child = Node | string | number | null | undefined | false | Child[];

/** Crée un élément : h("button.primary", { onclick }, "Texte") */
export function h<K extends keyof HTMLElementTagNameMap>(sel: K | string, attrs: Attrs | Child = {}, ...children: Child[]): HTMLElement {
  const [head, ...classes] = sel.split(".");
  const [tag, id] = head.split("#");
  const el = document.createElement(tag || "div");
  if (id) el.id = id;
  if (classes.length) el.className = classes.join(" ");
  if (attrs instanceof Node || typeof attrs !== "object" || Array.isArray(attrs) || attrs === null) {
    children.unshift(attrs as Child);
  } else {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
      else if (k === "class") el.className = [el.className, v].filter(Boolean).join(" ");
      else if (k === "style") el.setAttribute("style", String(v));
      else if (k in el && k !== "list") (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  const add = (c: Child) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}

export const $ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector(s) as T;

export function toast(msg: string, kind: "ok" | "err" | "info" = "info", ms = 3800, action?: { label: string; run: () => void }) {
  if (kind === "err") signaler("alerte", msg);
  let box = $("#toasts");
  if (!box) document.body.append((box = h("div#toasts", { id: "toasts" })));
  // Le même message déjà affiché n'est pas répété.
  if ([...box.children].some((c) => c.firstChild?.textContent === msg && !c.classList.contains("out"))) return;
  const t = h("div.toast." + kind, h("span", msg), action ? h("button.mini.toast-act", { onclick: () => { action.run(); t.remove(); } }, action.label) : null);
  box.append(t);
  setTimeout(() => t.classList.add("out"), ms);
  setTimeout(() => t.remove(), ms + 400);
}

/** Où se trouve maintenant ce dossier, après des déplacements [ancien, nouveau] faits dans cet ordre. */
export function followPath(path: string, moves: [string, string][]): string {
  let p = path;
  for (const [from, to] of moves) {
    if (p === from || p.startsWith(from + (from.includes("\\") ? "\\" : "/"))) p = to + p.slice(from.length);
  }
  return p;
}

export interface ModalHandle {
  el: HTMLElement; close: () => void; body: HTMLElement; foot: HTMLElement;
  /** Retire la fenêtre de l'écran sans la fermer, puis la remet telle quelle. */
  hide: () => void; show: () => void;
  /** Rend faux pour refuser la fermeture (✕, Échap, clic à côté, close()). */
  beforeClose?: () => boolean;
}
export function modal(title: string, opts: { wide?: boolean; onClose?: () => void } = {}): ModalHandle {
  const body = h("div.modal-body");
  const foot = h("div.modal-foot");
  const box = h("div.modal" + (opts.wide ? ".wide" : ""), h("div.modal-head", h("h2", title), h("button.icon", { title: "Fermer (Échap)", onclick: () => close() }, "✕")), body, foot);
  const back = h("div.backdrop", box);
  const hide = () => { back.remove(); document.removeEventListener("keydown", esc, true); };
  const show = () => { document.body.append(back); document.addEventListener("keydown", esc, true); };
  const close = () => { if (m.beforeClose && !m.beforeClose()) return; hide(); opts.onClose?.(); };
  // Échap ne ferme que la fenêtre du dessus.
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || [...document.querySelectorAll(".backdrop")].pop() !== back) return;
    e.stopImmediatePropagation(); close();
  };
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  const m: ModalHandle = { el: box, close, body, foot, hide, show };
  show();
  return m;
}

export function confirmBox(title: string, text: string, ok = "Confirmer", danger = false): Promise<boolean> {
  return new Promise((res) => {
    let done = false;
    const m = modal(title, { onClose: () => !done && res(false) });
    m.body.append(h("p", text));
    m.foot.append(
      h("button", { onclick: () => m.close() }, "Annuler"),
      h("button." + (danger ? "danger" : "primary"), { onclick: () => { done = true; m.close(); res(true); } }, ok),
    );
  });
}

/** Le chiffre frappé, même sans Maj sur un clavier AZERTY (& é " ' ( …) ; pas avec Alt, qui y écrit [ et ]. */
export const chiffre = (e: KeyboardEvent): string | undefined =>
  e.altKey || e.getModifierState("AltGraph") ? undefined : /^(Digit|Numpad)([0-9])$/.exec(e.code)?.[2] ?? (/^[0-9]$/.test(e.key) ? e.key : undefined);

/** Sous Windows, ces touches rechargeraient ou imprimeraient la page entière : un import préparé serait perdu. */
export function touchesPage(e: KeyboardEvent) {
  if (/^F[357]$/.test(e.key) || ((e.metaKey || e.ctrlKey) && /^[rp]$/i.test(e.key))) e.preventDefault();
}

export const fmtSize = (b: number) =>
  b >= 1e12 ? (b / 1e12).toFixed(2).replace(".", ",") + " To" : b >= 1e9 ? (b / 1e9).toFixed(1).replace(".", ",") + " Go" : b >= 1e6 ? Math.round(b / 1e6) + " Mo" : Math.max(1, Math.round(b / 1e3)) + " Ko";
export const fmtDate = (ms: number) => new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
export const fmtDateTime = (ms: number) => new Date(ms).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString("fr-FR")} ${n > 1 ? many : one}`;
export function ago(ms: number): string {
  const d = Date.now() - ms;
  if (d < 3600_000) return "il y a " + Math.max(1, Math.round(d / 60_000)) + " min";
  if (d < 86_400_000) return "il y a " + Math.round(d / 3600_000) + " h";
  return "il y a " + plural(Math.round(d / 86_400_000), "jour");
}
/** Dossiers où l'application vient d'exporter, du plus récent au plus ancien. */
export interface RecentExport { dir: string; name: string; count: number; at: number }
export const recentExports = (): RecentExport[] => JSON.parse(localStorage.getItem("s8.exports") ?? "[]") as RecentExport[];
export function noteExport(dir: string, name: string, count: number) {
  learnAct("export", "", dir, count);
  localStorage.setItem("s8.exports", JSON.stringify([{ dir, name, count, at: Date.now() }, ...recentExports().filter((x) => x.dir !== dir)].slice(0, 12)));
}
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const CATEGORY_LABEL: Record<Category, string> = { perso: "Perso", client: "Client", mariage: "Mariage", evenement: "Événement" };
/** Le champ « client » d'un projet : le modèle pour un shooting perso. */
export function personLabel(c: Category | null | undefined): string { return c === "perso" ? "Modèle" : "Client"; }
/** Nom des photos et des vidéos d'un shooting : celui du modèle ou du client (« Awa_0001.NEF »). */
export const shotPattern = (who: string) => `${who.replace(/[{}]/g, "").trim()}_{nnnn}`;
export function shotNames(who: string, ext = "NEF"): string { const n = who.replace(/[\\/:*?"<>|{}]/g, "").trim() || "Awa"; return `${n}_0001.${ext}, ${n}_0002.${ext}…`; }
export function personPlaceholder(c: Category | null | undefined): string { return c === "perso" ? "Nom du modèle" : "Nom du client"; }
/** Nom proposé : celui du client ou du modèle, tel quel ; sans nom, le type (même règle que projects.rs). */
export function defaultProjectName(c: Category | null | undefined, who: string): string {
  const base = c === "perso" ? "Shooting perso" : c === "mariage" ? "Mariage" : c === "evenement" ? "Événement" : "Shooting";
  return who.trim() || base;
}
/** Délai proposé pour un type (0 dans les réglages = sans délai). */
export function defaultDeadline(c: Category): number | null { return settings.deadlines[c] || null; }
export const CATEGORY_ICON: Record<Category, string> = { perso: "✦", client: "◆", mariage: "♥", evenement: "★" };
export const STATUS_LABEL = { tri: "À trier", retouche: "En retouche", a_livrer: "À livrer", livre: "Livré" } as const;

// Arborescence des séances (même règle que le moteur drives.rs, pour afficher le chemin à l'avance).
// Par nom (défaut, valeur « nom ») : CLIENTS › Awa › PHOTOS › Shooting 1 › RAW, SELECTION, TIF, JPEG ;
// CLIENTS › Awa › VIDEOS › Tournage 1 › RUSHES, MONTAGE, EXPORTS. Les retouches restent avec la personne.
// Par client et date (ancien, valeur « jour ») : 2026 › Décembre › Awa - 12 décembre, photos directement
// dans le dossier du client (+ 02_SELECTION créé vide). Mariages et événements : un dossier par client
// directement sous l'année (2026 › Stella). Les retouches et exports vont dans un dossier à part, à la
// racine du disque : PHOTOS RETOUCHEES › 2026 › Décembre › Stella - 12 décembre (voir exportFolderPath).
// Par semaine (ancien) : 2026 › 12 - Décembre › Semaine 3 - 15 au 21 déc. Par mois : 2026 › 12 - Décembre.
export const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const MONTHS_SHORT = ["janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc"];
/** Rangement choisi pour un disque : « nom » si rien n'est dit. */
export function layoutTree(layout?: { tree?: string; weekly?: boolean }): "nom" | "jour" | "semaine" | "mois" {
  const t = layout?.tree;
  return t === "jour" || t === "semaine" || t === "mois" ? t : "nom";
}
/** Mariages et événements : un seul dossier par client, directement sous l'année (Layout::by_client). */
const byClient = (layout?: { tree?: string }, category?: string) => layoutTree(layout) === "jour" && (category === "mariage" || category === "evenement");
export function shootPath(dateStr: string, layout?: { tree?: string; weekly?: boolean }, category?: string): string[] {
  const [y, m, d] = dateStr.split("-").map(Number);
  const p2 = (x: number) => String(x).padStart(2, "0");
  const tree = layoutTree(layout);
  if (byClient(layout, category)) return [String(y)];
  if (tree === "jour") return [String(y), MONTHS[m - 1]];
  const month = `${p2(m)} - ${MONTHS[m - 1]}`;
  if (tree === "mois") return [String(y), month];
  const dim = new Date(y, m, 0).getDate();
  const n = Math.min(4, Math.floor((d - 1) / 7)) + 1;
  const a = (n - 1) * 7 + 1, b = n === 5 ? dim : Math.min(a + 6, dim);
  return [String(y), month, `Semaine ${n} - ${p2(a)} au ${p2(b)} ${MONTHS_SHORT[m - 1]}`];
}
/** Ancien nom, gardé pour compatibilité : même chose que shootPath (rangement par client et date). */
export const weekPath = (d: string) => shootPath(d);
// ---- Lecture des dates dans les noms : même règle que shoots.rs (fold, day_of, project_date,
// trailing_date) et drives.rs (project_folder_name), pour que l'aperçu = le dossier réellement créé. ----
const foldName = (s: string) => s.toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const nameWords = (s: string) => foldName(s).split(/[^a-z0-9]+/).filter(Boolean);
const isDigits = (w: string) => /^[0-9]+$/.test(w);
const isYearWord = (w: string) => /^(19|20)\d\d$/.test(w);
function lev(a: string, b: string): number {
  const A = [...a], B = [...b];
  let prev = Array.from({ length: B.length + 1 }, (_, i) => i);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[B.length];
}
/** Même mot à une ou deux fautes près (mots d'au moins 5 lettres, même première lettre). */
function nearWord(w: string, t: string): boolean {
  if (w === t) return true;
  const n = Math.min([...w].length, [...t].length);
  if (n < 5 || w[0] !== t[0]) return false;
  return lev(w, t) <= (n >= 7 ? 2 : 1);
}
const MONTHS_LONG = ["janvier", "fevrier", "avril", "juillet", "septembre", "octobre", "novembre", "decembre", "january", "february", "april", "august", "september", "october", "november", "december"];
const MONTHS_EXACT = ["aout", "mars", "mai", "juin", "march", "may", "june", "july", "janv", "fevr", "juil", "sept", "oct", "nov", "dec"];
const isMonthWord = (w: string) => MONTHS_EXACT.includes(w) || MONTHS_LONG.some((m) => nearWord(w, m));
const MONTH_NUM: [string, number][] = [
  ["janvier", 1], ["january", 1], ["janv", 1], ["jan", 1], ["fevrier", 2], ["february", 2], ["fevr", 2], ["fev", 2], ["feb", 2],
  ["mars", 3], ["march", 3], ["mar", 3], ["avril", 4], ["april", 4], ["avr", 4], ["apr", 4], ["mai", 5], ["may", 5], ["juin", 6],
  ["june", 6], ["juillet", 7], ["july", 7], ["juil", 7], ["aout", 8], ["august", 8], ["aug", 8], ["septembre", 9], ["september", 9],
  ["sept", 9], ["sep", 9], ["octobre", 10], ["october", 10], ["oct", 10], ["novembre", 11], ["november", 11], ["nov", 11],
  ["decembre", 12], ["december", 12], ["dec", 12],
];
const monthNum = (w: string) => (MONTH_NUM.find(([k]) => k === w) ?? MONTH_NUM.find(([k]) => k.length >= 5 && nearWord(w, k)))?.[1] ?? null;
/** « 12 décembre », « 1er déc », « 12 décembre 2026 » -> [jour, mois]. */
function dayOf(name: string): [number, number] | null {
  const ws = nameWords(name.trim());
  if (!(ws.length === 2 || (ws.length === 3 && isYearWord(ws[2])))) return null;
  const d = ["1er", "1re", "1ere", "01er"].includes(ws[0]) ? 1 : /^\d{1,2}$/.test(ws[0]) ? +ws[0] : 0;
  const m = monthNum(ws[1]);
  return m && d >= 1 && d <= 31 ? [d, m] : null;
}
const WORK_EXACT = ["captureone", "capture", "selects", "output", "trash", "cache", "proxies", "thumbnails", "raw", "raws", "raf", "brut", "bruts", "jpg", "jpeg", "jpegs", "jpgs", "tif", "tiff", "png", "ext", "export", "exports", "exportes", "dcim", "civil", "dot", "rushes", "selection", "selections", "select", "retouche", "retouches", "retouchees", "retouchee", "aretoucher", "livraison", "originaux", "originals", "original", "sources", "rejets", "hd", "web", "edit", "edits", "final", "finals", "finales", "audio", "lowres", "highres", "asset", "assets", "montage", "montages"];
function isWorkName(name: string): boolean {
  const ws = nameWords(name);
  // « SELECTION CLIENT AWA » (shoots::is_named_selection).
  if (ws.length > 2 && ws[0] === "selection" && ws[1] === "client") return true;
  let i = 0;
  while (i < ws.length && ws.length > 1 && isDigits(ws[i])) i++;
  const core = ws.slice(i).join("");
  if (!core) return false;
  if (WORK_EXACT.includes(core)) return true;
  const camera = core.length === 8 && /^\d{3}/.test(core) && /[a-z]/.test(core.slice(3));
  return camera || ["settings", "orievoto", "aretoucher", "selection", "selections", "export", "jpg", "raw"].some((p) => core.startsWith(p) && isDigits(core.slice(p.length) || "0"))
    || core.startsWith("photosselection") || core.startsWith("selectionphoto");
}
// Mots de rangement (shoots::category_word et generic_word).
const SORT_WORDS = ["client", "clients", "wedding", "weddings", "mariage", "mariages", "perso", "personnel", "personnels", "evenement", "evenements", "event", "events", "anniversaire", "anniversaires", "anniv",
  "photo", "photos", "video", "videos", "images", "livraison", "livraisons", "retouche", "retouches", "retouchees", "exportees", "archive", "archives", "backup", "sauvegarde", "sauvegardes", "divers", "shootings", "projet", "projets", "seances"];
/** Un vrai nom de client (« Stella »), qui ne se confond pas avec un mois, un type ou un dossier de
 *  travail (shoots::classify == Name). Sinon le dossier garde sa date. */
function isPlainName(name: string): boolean {
  const ws = nameWords(name);
  if (!ws.length) return true;
  if (!projectBase(name) || ws.some(isMonthWord)) return false;
  return !(ws.every((w) => isDigits(w) || SORT_WORDS.some((k) => nearWord(w, k))) && ws.some((w) => !isDigits(w)));
}
/** Le nom devant la date peut-il être celui d'un projet ? (shoots::project_base) */
function projectBase(base: string): boolean {
  const t = base.trim();
  if (!t) return false;
  const ws = nameWords(t);
  if (!ws.length) return true;
  if (ws[0] === "semaine" || ws[0] === "week") return false;
  const toks = t.split(" ").filter(Boolean);
  if (toks.length === 2 && /^\d{1,2}$/.test(toks[0]) && +toks[0] >= 1 && +toks[0] <= 31 && /^[a-z]+$/.test(foldName(toks[1])) && isMonthWord(foldName(toks[1]))) return false;
  if (ws.length === 3 && ws.every(isDigits) && ws.some(isYearWord)) return false;
  if (ws.every(isYearWord)) return false;
  if (isWorkName(t)) return false;
  if (ws.some(isMonthWord) && ws.every((w) => isDigits(w) || isMonthWord(w))) return ws.length === 1 && /^[a-z]+$/.test(ws[0]);
  return true;
}
/** « Awa - 12 décembre » -> [nom, jour, mois] (shoots::project_date). */
function projectDate(name: string): [string, number, number] | null {
  const t = name.trim();
  let best: [string, string] | null = null;
  for (const sep of [" - ", " – ", " — "]) {
    const i = t.lastIndexOf(sep);
    if (i >= 0 && (!best || i > best[0].length)) best = [t.slice(0, i), t.slice(i + sep.length)];
  }
  if (!best) return null;
  const base = best[0].trim(), date = best[1].trim();
  if (nameWords(date).length !== 2 || date.includes("-")) return null;
  const dm = dayOf(date);
  return dm && projectBase(base) ? [base, dm[0], dm[1]] : null;
}
/** Date au bout d'un nom saisi, sous toutes ses formes (shoots::trailing_date). */
function trailingDate(name: string): { base: string; day: number; month: number; year: number | null; exact: boolean } | null {
  const t = name.trim();
  const clean = (b: string) => {
    let x = b.trim().replace(/[-–—, ]+$/u, "").trim();
    const m = x.match(/^(.*) (le|du|au|Le|Du|LE|DU)$/u);
    if (m) x = m[1].replace(/[-–—, ]+$/u, "").trim();
    return x;
  };
  let best: [string, string] | null = null;
  for (const sep of [" - ", " – ", " — "]) {
    const i = t.lastIndexOf(sep);
    if (i >= 0 && (!best || i > best[0].length)) best = [t.slice(0, i), t.slice(i + sep.length)];
  }
  if (best) {
    const date = best[1].trim();
    const dm = date.includes("-") ? null : dayOf(date);
    if (dm) {
      const ws = nameWords(date);
      const base = clean(best[0]);
      if (projectBase(base)) return { base, day: dm[0], month: dm[1], year: ws.length === 3 ? +ws[2] : null, exact: true };
    }
  }
  const toks = t.split(/\s+/).filter(Boolean);
  const last = toks[toks.length - 1];
  if (last) {
    const nums = last.split(/[-/.:]/);
    if (nums.length === 3 && nums.every((x) => /^\d+$/.test(x))) {
      const v = nums.map(Number);
      const [y, m, d] = nums[0].length === 4 ? [v[0], v[1], v[2]] : nums[2].length === 4 ? [v[2], v[1], v[0]] : [0, 0, 0];
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900) {
        const base = clean(toks.slice(0, -1).join(" "));
        if (projectBase(base)) return { base, day: d, month: m, year: y, exact: true };
      }
    }
  }
  for (const n of [3, 2]) {
    if (toks.length <= n) continue;
    const tail = toks.slice(-n).join(" ");
    const dm = dayOf(tail);
    const ws = nameWords(tail);
    if (!dm || ws.length !== n) continue;
    const base = clean(toks.slice(0, -n).join(" "));
    if (projectBase(base)) return { base, day: dm[0], month: dm[1], year: n === 3 ? +ws[2] : null, exact: false };
  }
  return null;
}
/** Nom du dossier d'une séance : « Awa - 12 décembre » (même règle que project_folder_name dans drives.rs).
 *  Une date déjà au bout du nom n'est jamais doublée : gardée si elle est du mois du shooting et au bon
 *  format, remise au format sinon (« Awa le 12 décembre », « … 12 décembre 2026 »), remplacée par celle
 *  du shooting si elle est d'un autre mois. Sans tiret, seulement si c'est le jour même du shooting. */
export function projectFolderName(name: string, dateStr: string): string {
  const n = name.trim();
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return n;
  const dim = new Date(y, m, 0).getDate();
  const shootDay = Math.min(Math.max(d, 1), dim);
  const fmt = (day: number) => `${String(day).padStart(2, "0")} ${MONTHS[m - 1].toLowerCase()}`;
  const t = trailingDate(n);
  if (t) {
    const sameMonth = t.month === m && t.day <= dim && (t.year === null || t.year === y);
    if (t.exact || (sameMonth && t.day === shootDay)) {
      if (sameMonth && t.year === null && projectDate(n)) return n;
      return `${t.base} - ${fmt(sameMonth ? t.day : shootDay)}`;
    }
  }
  return n ? `${n} - ${fmt(shootDay)}` : fmt(shootDay);
}
/** Chemin, sous la catégorie, du dossier d'une séance : ["2026", "Décembre", "Awa - 12 décembre"]
 *  en rangement par client et date, ["2026", "Stella"] pour un mariage ou un événement ; sinon
 *  l'ancien chemin suivi du nom tel quel. */
export function shootFolderPath(dateStr: string, name: string, layout?: { tree?: string; weekly?: boolean }, category?: string): string[] {
  const n = name.trim() || "…";
  if (byClient(layout, category)) return [...shootPath(dateStr, layout, category), isPlainName(n) ? n : projectFolderName(n, dateStr)];
  // Modèle : sous son nom, toutes ses séances ensemble (Layout::by_name).
  const own = (trailingDate(n.replace(/\s*\(\d+\)$/, ""))?.base ?? n.replace(/\s*\(\d+\)$/, "")).replace(/[\\/:*?"<>|]/g, "-");
  if (category === "perso" && layoutTree(layout) === "jour" && name.trim() && isPlainName(own)) return [own, dateStr.slice(0, 4), projectFolderName(n, dateStr)];
  return [...shootPath(dateStr, layout), layoutTree(layout) === "jour" && name.trim() ? projectFolderName(n, dateStr) : n];
}
type Lay = { tree?: string; weekly?: boolean; photos?: string; videos?: string; categories?: { key: string; folder: string }[]; videoSubdirs?: string[]; photoExports?: string; videoExports?: string };
/** Nom du dossier d'une personne : « Awa - 12 décembre » -> « Awa », « Mariage de Stella et Marc » (un mariage)
 *  -> « Stella et Marc » (drives::person_name). */
export function personName(name: string, category?: string): string {
  const n = name.trim().replace(/\s*\(\d+\)$/, "");
  let who = trailingDate(n)?.base ?? n;
  const m = category === "mariage" || category === "evenement" ? who.match(/^(?:mariage|wedding) (?:de |des |du |d['’]|- )?\s*(\D.*)$/i) : null;
  if (m) who = m[1].trim();
  return who && isPlainName(who) ? who.replace(/[\\/:*?"<>|]/g, "-") : "";
}
/** Chemin d'une séance depuis la racine du disque : ["CLIENTS", "Awa", "PHOTOS", "Shooting 1"] par nom,
 *  ["PHOTOS", "CLIENTS", "2026", "Décembre", "Awa - 12 décembre"] dans les anciens rangements.
 *  `no` : son numéro, quand la personne est déjà venue. */
export function projectPath(dateStr: string, name: string, layout?: Lay, category = "client", video = false, no = 1): string[] {
  const named = layoutTree(layout) === "nom";
  const cat = layout?.categories?.find((c) => c.key === category)?.folder ?? ({ perso: named ? "MODELES" : "PERSO", client: "CLIENTS", mariage: "MARIAGES", evenement: "EVENEMENTS" } as Record<string, string>)[category] ?? "CLIENTS";
  const side = (video ? layout?.videos : layout?.photos) || (video ? "VIDEOS" : "PHOTOS");
  return named ? [cat, name.trim() ? personName(name, category) || "Sans nom" : "…", side, `${video ? "Tournage" : "Shooting"} ${no}`] : [side, cat, ...shootFolderPath(dateStr, name, layout, category)];
}
/** Où vont les photos retouchées (ou les vidéos finales) d'une séance, depuis la racine du disque : dans le
 *  shooting, par nom (CLIENTS › Awa › PHOTOS › Shooting 1 › JPEG) ; sinon dans le dossier à part
 *  ["PHOTOS RETOUCHEES", "2026", "Décembre", "Stella - 12 décembre"] (Layout::export_rel, toujours daté). */
export function exportFolderPath(dateStr: string, name: string, layout?: Lay, video = false, category = "client", no = 1): string[] {
  if (layoutTree(layout) === "nom") return [...projectPath(dateStr, name, layout, category, video, no), video ? layout?.videoSubdirs?.find(isExportFolder) ?? "EXPORTS" : "JPEG"];
  const [y, m] = dateStr.split("-").map(Number);
  const month = layoutTree(layout) === "jour" ? MONTHS[m - 1] : `${String(m).padStart(2, "0")} - ${MONTHS[m - 1]}`;
  const root = (video ? layout?.videoExports : layout?.photoExports) || (video ? "VIDEOS EXPORTEES" : "PHOTOS RETOUCHEES");
  return [root, String(y), month, projectFolderName(name.trim() || "…", dateStr)];
}
/** Nom d'un dossier de retouches ou d'exports (« Retouches », « Export », ancien 04_LIVRAISON…) : ces
 *  fichiers vont dans le dossier à part, jamais dans le projet (drives::is_export_subdir). */
export function isExportFolder(name: string): boolean {
  const f = nameWords(name).join("");
  if (f.includes("aretoucher") || f.includes("retoucheafaire") || f.includes("finalcut")) return false;
  return ["livr", "deliver", "export", "retouch", "final"].some((k) => f.includes(k));
}
const namedDisk = (path: string) => {
  // Windows : « D:\ » finit par sa barre, et Looks écrit « D:/CLIENTS ».
  const plain = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase() + "/";
  return app.volumes.find((x) => x.config && layoutTree(x.config.layout) === "nom" && plain(path).startsWith(plain(x.path)));
};
/** Disque rangé par nom : on n'y propose ni dossier d'année, ni de mois, ni de jour (c'est « Par mois » dans la Bibliothèque). */
export const onNamedDisk = (path: string) => !!namedDisk(path);
/** Dans un shooting rangé par nom, le chemin est-il (dans) ses JPEG, ses TIF ou ses vidéos finales ?
 *  « Retouches - Shooting 1 » : gardées quand le shooting a été supprimé (clients.rs, shelter). */
export function inNamedExports(path: string): boolean {
  const v = namedDisk(path);
  if (!v) return false;
  const l = v.config!.layout, seg = path.slice(v.path.length).split(/[\\/]+/).filter(Boolean), same = (a: string, b: string) => foldName(a) === foldName(b);
  if (!l.categories.some((c) => same(c.folder, seg[0] ?? ""))) return false;
  if (seg.slice(1, 4).some((s) => /^retouches - ./i.test(s))) return true;
  return seg.length > 4 && [l.photos, l.videos].some((s) => same(s, seg[2])) && /^(shooting|tournage) \d{1,4}( |$)/i.test(seg[3]) && (["jpeg", "tif"].includes(foldName(seg[4])) || isExportFolder(seg[4]));
}
/** Nom d'un dossier à l'écran : « …/Awa/PHOTOS/Shooting 1 » est « Awa » (shoots::title). */
export function shootTitle(path: string): string {
  const s = path.split(/[\\/]+/).filter(Boolean), n = s.length;
  return n > 2 && /^(shooting|tournage) \d{1,4}( |$)/i.test(s[n - 1].trim()) && nameWords(s[n - 2]).some((w) => /^(photo|video)s?$/.test(w)) ? s[n - 3].trim() : s[n - 1] ?? path;
}
/** Vrai si le chemin est là où vont les retouches et les vidéos finales d'un disque enregistré. */
export function isExportsPlace(path: string): boolean {
  return inNamedExports(path) || app.volumes.some((v) => v.config && [v.config.layout.photoExports || "PHOTOS RETOUCHEES", v.config.layout.videoExports || "VIDEOS EXPORTEES"].some((d) => {
    const place = join(v.path, d);
    return path === place || path.startsWith(place + (place.includes("\\") ? "\\" : "/"));
  }));
}
/** Couleurs dont les copies sont des photos finies (à livrer, réseaux sociaux) : jamais dans le projet,
 *  quel que soit le nom de dossier choisi dans les réglages. */
export const colorApart = (c: Color) => c === "green" || c === "blue" || isExportFolder(settings.labels[c].folder);
/** Ce qu'on peut dire du dossier où vont des photos finies. On ne rassure que si c'est vrai : le dossier
 *  à part d'un disque enregistré. */
export const finishedHint = (d: string) => (!d ? "" : inNamedExports(d) ? "Dans le dossier de la personne, à côté des RAW : supprimer les RAW ne les touche pas." : isExportsPlace(d) ? "Dossier à part : il ne part pas quand vous supprimez les photos brutes."
  : "Attention : ce n'est pas le dossier à part de vos retouches. Regardez où il est avant de supprimer des photos brutes.");
/** Les photos finies de ce dossier iront-elles dans le dossier à part d'un disque enregistré ? */
export const hasExportsPlace = (base: string) => isExportsPlace(base) || app.volumes.some((v) => v.config && /^[\\/]/.test(base.slice(v.path.length)) && base.startsWith(v.path));
/** RAW, ou vidéo encore nommée par la caméra (C0001, DJI_0001…) : jamais avec les photos et vidéos finies. */
export const isUnfinished = (e: { name: string; kind: string }) => e.kind === "raw"
  || (e.kind === "video" && /^_?((DSC[FN]?|IMG|MVI|MOV|VID|PXL|DJI|GOPR|G[HXPLS]|CLIP|NINJV|[A-Z])[_-]?[A-Z]?\d{3,}([_-]?[A-UW-Z]?\d+)*([_-][A-Z]|_[A-Z0-9]{4})?|\d{5,}|\d{8}[_-]\d{6})( \(\d+\))?\.\w+$/.test(e.name));
/** Où ranger un export ou une copie : les photos finies dans le dossier à part (créé au besoin), même
 *  si le dossier ouvert n'est pas suivi comme projet ; le reste dans un sous-dossier de `base`. */
export async function exportDest(base: string, folder: string, color?: Color): Promise<string> {
  if (!base) return "";
  // Déjà dans le dossier à part, ou à la racine d'un disque : rien à éviter.
  if (!(color ? colorApart(color) : isExportFolder(folder)) || isExportsPlace(base) || app.volumes.some((v) => v.path === base)) return join(base, folder);
  const d = await api.deliveryFolder(base);
  if (color !== "blue") return d;
  const net = folder.replace(/^[\d\s_-]+/, "") || "RESEAUX SOCIAUX";
  // Réseaux sociaux : dans les JPEG du shooting (protégés avec eux) ; rangé par mois, juste à côté des
  // retouches, pour ne pas être comptés comme des photos livrées.
  return inNamedExports(d) ? join(d, net) : join(dirname(d), `${basename(d)} - ${net}`);
}
/** Sous-dossier où vont les photos (ou rushes) d'un projet : "" = directement dans le dossier du projet. */
export function rawSubdir(layout: { rawInRoot?: boolean; photoSubdirs: string[]; videoSubdirs: string[] } | undefined | null, video = false): string {
  if (!layout || layout.rawInRoot !== false) return "";
  return (video ? layout.videoSubdirs[0] : layout.photoSubdirs[0]) ?? "";
}

// ---------- réglages ----------

export interface ExportPreset { id: string; name: string; desc: string; maxEdge: number | null; quality: number; watermark: boolean; position: string; opacity: number; scale: number; folder: string }
export interface Settings {
  labels: Record<Color, { name: string; folder: string }>;
  autoAdvance: boolean;
  thumbSize: number;
  favorites: string[];
  recent: string[];
  renamePattern: string;
  deadlines: Record<Category, number | null>;
  notify: boolean;
  /** Envoyer les rapports d'erreur ; vide : pas encore demandé. */
  rapports: "" | "oui" | "non";
  autostart: boolean;
  /** Nom sous lequel le démarrage automatique est inscrit : à refaire quand l'application change de nom. */
  autostartName: string;
  notified: Record<string, string>;
  /** Dossiers à copier sur l'archive dès qu'elle est branchée, et ceux pour lesquels on a dit non. */
  aArchiver: { dir: string; name: string }[];
  archiveNon: string[];
  /** « Avez-vous terminé ? » : par projet, quand le redemander. */
  rappelFini: Record<string, number>;
  /** Sauvegardes progressives, par disque protégé (id) : ne plus proposer, et dernier jour où on l'a proposé. */
  sauvegardes: Record<string, { non?: boolean; vu?: string }>;
  ignoredDrives: string[];
  defaultDrive: string;
  claudeKey: string;
  /** Modèle pour ranger les dossiers et les disques : Fable 5.2 (défaut) ou Opus 5.5. */
  organizeModel: "fable" | "opus";
  watermark: Watermark;
  presets: ExportPreset[];
  lastFolder: string;
  /** Reconnaître les personnes et les décors à chaque dossier ouvert et à l'import. */
  recognize: boolean;
  /** « Exporter… » dans Looks. */
  lookExport: { place: "mois" | "seance" | "origine" | "autre"; to: string; fit: "fill" | "blur" | "white" | "black"; maxEdge: number | null; quality: number; wm: boolean; mark: { position: string; opacity: number; scale: number } };
  tether: { mode: "camera" | "folder"; watch: string; backup: string; keepOnCard: boolean };
  /** Plan de travail du mode connecté : vue, place de la bande, taille des vignettes (bande et grille). */
  shootView: { view: "photo" | "grille" | "comparer"; strip: "auto" | "bas" | "droite" | "gauche" | "cachee"; th: number; grid: number;
    /** Aides : courbe et sa place, zones cramées, fausses couleurs, zones nettes, loupe, repères, cadre, sens de la visée, retardateur. */
    scope: ScopeKind; corner: "hd" | "bd" | "hg"; clip: boolean; fake: boolean; peak: boolean; loupe: boolean; lines: string; ratio: number; turn: number; timer: string };
  /** Tableau d'équipe : dossier partagé (Drive, Dropbox…) et nom de ce poste. */
  team: { dir: string; name: string; people: string[] };
  /** Sélection client en ligne (serveur Cloudflare du studio). */
  online: { url: string; token: string; studio: string; maxEdge: number; days: number; watermark: boolean; mark: { position: string; opacity: number; scale: number }; /** Albums à solder : filigrane en plus de la petite taille, et ses réglages. */ lockWm: boolean; /** Lien Wave et numéro où le client paie le reste. */ wave: string; payPhone: string; lockMark: { position: string; opacity: number; scale: number }; dlDays: number; maxGo: number; thanks: string; /** L'album est dessiné par Claude. */ claude: boolean; /** Les derniers albums envoyés, pour ne jamais refaire le même (du texte : ceux d'avant le dessin animé). */ looks: (string | import("./album-art").Trace)[] };
  /** Couleur choisie pour un dossier (chemin → teinte) ; les sous-dossiers en héritent. */
  folderColors: Record<string, string>;
  /** Numéro WhatsApp du client, par dossier de projet. */
  clientPhones: Record<string, string>;
  /** Symbole choisi pour un dossier (chemin → type, ou "none"). */
  folderIcons: Record<string, string>;
  /** Bibliothèque : vue (icônes, liste, colonnes), aperçu, taille, dernier dossier. */
  libMode: string;
  libInfo: boolean;
  /** Trier : vue choisie au centre. */
  trierVue: "grille" | "image" | "comparer";
  /** Affichage simple (peu de boutons, le reste dans « Plus d'options ») ou complet ; rubriques repliées en affichage simple. */
  affichage: "simple" | "complet"; plisSimple: string[];
  /** Fenêtres (ecrans.ts) : largeurs changées, panneaux cachés, rubriques repliées, deuxième écran, dispositions enregistrées. */
  fenetres: import("./ecrans").Disposition & { plies: string[]; miennes: ({ nom: string } & import("./ecrans").Disposition)[] };
  libSize: number;
  libLast: string;
  /** Redémarrage après une mise à jour : on rouvre là où on était. */
  resume: { tab: string; version: string } | null;
  /** Tri de Trier et de la Bibliothèque : critère et sens (1 = croissant). */
  trierSort: import("./filters").Sort;
  libSort: import("./filters").Sort;
  /** Panneau Filtres : rubriques choisies (vide = celles de départ), rubriques repliées, recherches enregistrées. */
  filterShown: string[];
  filterClosed: string[];
  filterPresets: { name: string; rules: import("./filters").Group }[];
  libPairs: boolean;
  libSearches: { name: string; query: string }[];
  libRename: string;
  libQuickInfo: boolean;
  /** Jeux de mots-clés proposés en un clic. */
  libKeywordSets: string[];
  /** Modèle de métadonnées du studio (auteur, copyright, lieu). */
  libIptcPreset: { creator: string; rights: string; city: string; country: string };
  /** Piles : regrouper les rafales (vues à quelques secondes d'écart). */
  /** Petits sons (travail terminé, bulles). */
  sons: boolean;
  libStacks: boolean;
  /** Écart maximal entre deux vues d'une même pile, en secondes. */
  libStackGap: number;
  /** Visionneuse : alertes d'écrêtage et masque de netteté gardés allumés. */
  libClip: boolean;
  libFocus: boolean;
  /** Dernière planche contact (titre mis à part). */
  libContact: { columns: number; page: "A4" | "A3"; landscape: boolean; showNames: boolean; showRating: boolean; footer: string };
  /** Disques (id) à qui le nettoyage des dossiers vides de l'ancienne version a déjà été proposé. */
  cleanupOffered: string[];
  /** Disques (id de la fiche, ou nom s'il n'est pas enregistré) pour lesquels l'examen au branchement
   *  ne doit plus être proposé (« Ne plus demander pour ce disque »). */
  diskExamSkip: string[];
}

export const DEFAULTS: Settings = {
  labels: {
    red: { name: "À retoucher", folder: "03_A_RETOUCHER" },
    yellow: { name: "Sélection client", folder: "02_SELECTION" },
    green: { name: "À livrer", folder: "PHOTOS RETOUCHEES" },
    blue: { name: "Réseaux sociaux", folder: "RESEAUX SOCIAUX" },
    purple: { name: "En cours", folder: "EN_COURS" },
  },
  autoAdvance: true,
  thumbSize: 190,
  favorites: [],
  recent: [],
  renamePattern: "",
  deadlines: { perso: 14, client: 7, mariage: 30, evenement: 14 },
  notify: true,
  rapports: "",
  autostart: false,
  autostartName: "",
  notified: {}, aArchiver: [], archiveNon: [], rappelFini: {}, sauvegardes: {},
  ignoredDrives: [],
  defaultDrive: "",
  claudeKey: "",
  recognize: false,
  organizeModel: "fable",
  watermark: { text: "© Mon Studio", logo: null, position: "center", opacity: 0.35, scale: 0.45 },
  lookExport: { place: "mois", to: "libre", fit: "fill", maxEdge: null, quality: 95, wm: false, mark: { position: "bottom-right", opacity: 0.7, scale: 0.2 } },
  tether: { mode: "camera", watch: "", backup: "", keepOnCard: true },
  shootView: { view: "photo", strip: "auto", th: 80, grid: 150, scope: "histo", corner: "hd", clip: false, fake: false, peak: false, loupe: false, lines: "", ratio: 0, turn: 0, timer: "" },
  team: { dir: "", name: "", people: [] },
  online: { url: "", token: "", studio: "", maxEdge: 1600, days: 60, watermark: true, mark: { position: "center", opacity: 0.35, scale: 0.45 }, lockWm: true, wave: "", payPhone: "", lockMark: { position: "tile", opacity: 0.45, scale: 0.3 }, dlDays: 14, maxGo: 10, claude: true, looks: [],
    thanks: "Pour votre confiance, et pour ces moments partagés.\nCes images sont à vous : gardez-les, imprimez-les, partagez-les." },
  folderColors: {},
  clientPhones: {},
  folderIcons: {},
  libMode: "icons",
  libInfo: true,
  trierVue: "grille",
  affichage: "simple",
  plisSimple: ["trier.Favoris", "trier.Paniers", "trier.Prise de vue", "trier.Projet", "bibliotheque.Favoris", "bibliotheque.Recherches rapides"],
  fenetres: { tailles: {}, caches: [], ecran: false, plies: [], miennes: [] },
  libSize: 150,
  libLast: "",
  resume: null,
  trierSort: { key: "name", dir: 1 },
  libSort: { key: "name", dir: 1 },
  filterShown: [],
  filterClosed: [],
  filterPresets: [],
  libPairs: false,
  libSearches: [],
  libRename: "{nom}_{n}",
  libQuickInfo: false,
  libKeywordSets: ["Mariage", "Portrait", "Anniversaire", "Corporate", "Studio", "Extérieur", "Famille", "Détails"],
  libIptcPreset: { creator: "Sixtine Studio 8", rights: "© Sixtine Studio 8", city: "Abidjan", country: "Côte d'Ivoire" },
  sons: true,
  libStacks: false,
  libStackGap: 2,
  libClip: false,
  libFocus: false,
  libContact: { columns: 5, page: "A4", landscape: false, showNames: true, showRating: true, footer: "© Sixtine Studio 8" },
  presets: [
    { id: "selection", name: "Sélection client", desc: "1600 px · qualité moyenne · filigrane au centre", maxEdge: 1600, quality: 65, watermark: true, position: "center", opacity: 0.35, scale: 0.45, folder: "ENVOI_SELECTION" },
    { id: "protege", name: "Anti-utilisation", desc: "1000 px · très basse qualité · filigrane mosaïque", maxEdge: 1000, quality: 40, watermark: true, position: "tile", opacity: 0.3, scale: 0.3, folder: "ENVOI_SELECTION" },
    { id: "hd", name: "Haute qualité", desc: "Pleine taille · qualité maximale · sans filigrane", maxEdge: null, quality: 95, watermark: false, position: "bottom-right", opacity: 0.6, scale: 0.15, folder: "PHOTOS RETOUCHEES" },
  ],
  lastFolder: "",
  cleanupOffered: [],
  diskExamSkip: [],
};

export const settings: Settings = structuredClone(DEFAULTS);

export async function loadSettings() {
  const s = (await api.loadSettings()) as Partial<Settings> | null;
  if (s && typeof s === "object") {
    Object.assign(settings, s);
    settings.labels = { ...DEFAULTS.labels, ...(s.labels ?? {}) };
    settings.deadlines = { ...DEFAULTS.deadlines, ...(s.deadlines ?? {}) };
    // Anciens réglages : perso était « sans délai » (null). 0 = sans délai choisi exprès.
    if (settings.deadlines.perso === null) settings.deadlines.perso = DEFAULTS.deadlines.perso;
    settings.watermark = { ...DEFAULTS.watermark, ...(s.watermark ?? {}) };
    settings.lookExport = { ...DEFAULTS.lookExport, ...(s.lookExport ?? {}) };
    settings.tether = { ...DEFAULTS.tether, ...(s.tether ?? {}) };
    settings.shootView = { ...DEFAULTS.shootView, ...(s.shootView ?? {}) };
    settings.fenetres = { ...structuredClone(DEFAULTS.fenetres), ...(s.fenetres ?? {}) };
    settings.team = { ...DEFAULTS.team, ...(s.team ?? {}) };
    settings.online = { ...DEFAULTS.online, ...(s.online ?? {}) };
    if (!s.folderColors || typeof s.folderColors !== "object") settings.folderColors = {};
    if (!s.clientPhones || typeof s.clientPhones !== "object") settings.clientPhones = {};
    if (!s.folderIcons || typeof s.folderIcons !== "object") settings.folderIcons = {};
    if (!Array.isArray(s.presets) || !s.presets.length) settings.presets = structuredClone(DEFAULTS.presets);
    // Anciens réglages : les retouches allaient dans 04_LIVRAISON, à l'intérieur du projet.
    if (settings.labels.green.folder === "04_LIVRAISON") settings.labels.green = { ...settings.labels.green, folder: DEFAULTS.labels.green.folder };
    if (settings.labels.blue.folder === "05_RESEAUX") settings.labels.blue = { ...settings.labels.blue, folder: DEFAULTS.labels.blue.folder };
    settings.presets = settings.presets.map((p) => (p.folder === "04_LIVRAISON" ? { ...p, folder: DEFAULTS.labels.green.folder } : p));
    if (!Array.isArray(s.libKeywordSets)) settings.libKeywordSets = [...DEFAULTS.libKeywordSets];
    settings.libIptcPreset = { ...DEFAULTS.libIptcPreset, ...(s.libIptcPreset ?? {}) };
    settings.libContact = { ...DEFAULTS.libContact, ...(s.libContact ?? {}) };
    if (!Array.isArray(s.cleanupOffered)) settings.cleanupOffered = [];
    if (!Array.isArray(s.diskExamSkip)) settings.diskExamSkip = [];
    if (![1, 2, 5, 10, 30].includes(Number(s.libStackGap))) settings.libStackGap = DEFAULTS.libStackGap;
  }
  if (settings.organizeModel !== "opus") settings.organizeModel = "fable";
  sendAiPrefs();
}

/** Transmet au moteur le modèle choisi pour ranger (au chargement des réglages et à chaque changement). */
export function sendAiPrefs() {
  api.setAiPrefs({ organizeModel: settings.organizeModel }).catch((e) => console.warn("set_ai_prefs", e));
}

let saveTimer = 0;
export function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => api.saveSettings(settings).catch((e) => toast("Réglages non enregistrés : " + e, "err")), 300);
}

// ---------- état partagé ----------

type Listener = () => void;
export const app = {
  volumes: [] as Volume[],
  listeners: new Set<Listener>(),
  onChange(f: Listener) { this.listeners.add(f); },
  emit() { this.listeners.forEach((f) => f()); },
  baladeurs(): Volume[] { return this.volumes.filter((v) => v.config?.role === "baladeur"); },
  archives(): Volume[] { return this.volumes.filter((v) => v.config?.role === "archive"); },
  /** Tous les disques où l'on peut ranger : baladeurs, archives et disques pas encore enregistrés (pas les cartes). */
  disks(): Volume[] { return this.volumes.filter((v) => v.config || !v.isCard).sort((a, b) => (a.config?.role === "baladeur" ? 0 : a.config ? 1 : 2) - (b.config?.role === "baladeur" ? 0 : b.config ? 1 : 2)); },
};

export function stars(n: number): string {
  if (n < 0) return "✕";
  const k = Math.max(0, Math.min(5, Math.round(n) || 0));
  return "★".repeat(k) + "☆".repeat(5 - k);
}

/** Jours restants avant la livraison, en jours de calendrier (minuit local) :
 *  0 = à livrer aujourd'hui, négatif = en retard. */
export function daysLeft(created: number, deadlineDays: number): number {
  const due = new Date(created); due.setHours(0, 0, 0, 0); due.setDate(due.getDate() + deadlineDays);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

/** Barre de progression liée aux évènements « copy-progress ». */
export function progressBar(): { el: HTMLElement; set: (done: number, total: number, name?: string, octets?: boolean) => void } {
  const fill = h("div.fill");
  const label = h("div.progress-label", "Préparation…");
  const el = h("div.progress", h("div.bar", fill), label);
  return {
    el,
    set(done, total, name, octets) {
      const pct = total ? Math.round((done / total) * 100) : 0;
      fill.style.width = pct + "%";
      label.textContent = total ? `${octets ? `${fmtSize(done)} / ${fmtSize(total)}` : `${done} / ${total}`} · ${pct} %${name ? " · " + name : ""}` : "";
    },
  };
}

/** Accès refusé par macOS : on explique comment autoriser Sixtine Studio 8 une fois pour toutes. */
export function isAccessDenied(err: unknown): boolean {
  return /Operation not permitted|os error 1\b|Permission denied|os error 13\b/i.test(String(err));
}

let accessShown = false;
export function accessHelp(err: unknown): boolean {
  if (!isAccessDenied(err)) return false;
  if (accessShown) return true;
  accessShown = true;
  const mac = navigator.userAgent.includes("Mac");
  const m = modal("Autoriser Sixtine Studio 8 à lire vos disques", { onClose: () => { accessShown = false; } });
  m.body.append(
    h("p", mac
      ? "macOS empêche Sixtine Studio 8 de lire ce dossier. Pour ne plus jamais avoir à autoriser dossier par dossier, donnez-lui l'accès une fois pour toutes :"
      : "Windows refuse l'accès à ce dossier. Vérifiez qu'il n'est pas protégé ou ouvert par un autre logiciel."),
    mac ? h("ol",
      h("li", "Cliquez sur « Ouvrir les Réglages » ci-dessous."),
      h("li", "Dans « Accès complet au disque », activez ", h("strong", "Sixtine Studio 8"), ". S'il n'est pas dans la liste, cliquez sur « + » et choisissez Sixtine Studio 8 dans Applications."),
      h("li", "Quittez Sixtine Studio 8 (Cmd + Q) et rouvrez-le.")) : null,
    h("p.small.muted", "Détail : " + String(err)),
  );
  m.foot.append(
    h("button", { onclick: () => m.close() }, "Fermer"),
    mac ? h("button.primary", { onclick: () => { api.openDiskAccessSettings().catch(() => {}); } }, "Ouvrir les Réglages") : null,
  );
  return true;
}

const MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
/** Sur Mac, Ctrl + clic est un clic droit : il ne doit pas toucher à la sélection. */
export const macRightClick = (ev: MouseEvent) => MAC && ev.ctrlKey && !ev.metaKey;
/** Champ où l'on écrit : les raccourcis y sont laissés tranquilles (une case ou une réglette n'en est pas un). */
export const isTyping = (t: HTMLElement | null) => !!t && (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !["checkbox", "radio", "range", "button", "color"].includes((t as HTMLInputElement).type)));

/** Cmd ou Ctrl + A, hors d'un champ où l'on écrit. */
export const isSelectAll = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a" && !isTyping(e.target as HTMLElement);

export interface Area { x0: number; y0: number; x1: number; y1: number }
/** Carré tiré à la souris autour des photos (`item`) de `box`. `begin` reçoit « ajouter » (Maj, Cmd ou Ctrl) et rend ce qu'il faut
 *  faire à chaque mouvement : `hit` dit si un élément est touché, `area` est le carré dans le contenu défilant. `begin` rend null : pas de carré ici.
 *  Là où l'on peut déplacer les fichiers à la souris, l'image elle-même sert à déplacer ; le carré part de tout le reste. */
export function lasso(box: HTMLElement, item: string, begin: (add: boolean) => ((hit: (el: Element) => boolean, area: Area) => void) | null) {
  box.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || macRightClick(e)) return;
    const t = e.target as HTMLElement, it = t.closest<HTMLElement>(item), ctl = t.closest("button, input, select, textarea, a, video, summary");
    if (ctl && ctl !== it && box.contains(ctl)) return;
    let sc = t; while (sc !== box && !/auto|scroll/.test(getComputedStyle(sc).overflow)) sc = sc.parentElement!;
    const r = sc.getBoundingClientRect(); if (e.clientX >= r.left + sc.clientLeft + sc.clientWidth || e.clientY >= r.top + sc.clientTop + sc.clientHeight) return; // barre de défilement
    const move = !!it?.draggable; if (move && onImage(it!, e)) return;
    const X0 = e.clientX - r.left + sc.scrollLeft, Y0 = e.clientY - r.top + sc.scrollTop; let mx = e.clientX, my = e.clientY, frame: HTMLElement | null = null, raf = 0, on: ReturnType<typeof begin> = null;
    const step = () => {
      raf = 0; if (!frame || !on) return;
      const R = sc.getBoundingClientRect(), past = (p: number, a: number, b: number) => (p < a + 8 ? p - a - 8 : p > b - 8 ? p - b + 8 : 0), sx = sc.scrollLeft, sy = sc.scrollTop;
      sc.scrollLeft += past(mx, R.left, R.right) / 3; sc.scrollTop += past(my, R.top, R.bottom) / 3;
      const ox = R.left - sc.scrollLeft, oy = R.top - sc.scrollTop, x1 = mx - ox, y1 = my - oy, a = { x0: Math.min(X0, x1), y0: Math.min(Y0, y1), x1: Math.max(X0, x1), y1: Math.max(Y0, y1) };
      const L = Math.max(a.x0 + ox, R.left), T = Math.max(a.y0 + oy, R.top); Object.assign(frame.style, { left: L + "px", top: T + "px", width: Math.max(0, Math.min(a.x1 + ox, R.right) - L) + "px", height: Math.max(0, Math.min(a.y1 + oy, R.bottom) - T) + "px" });
      on((el) => { const q = el.getBoundingClientRect(); return q.width > 0 && q.right > a.x0 + ox && q.left < a.x1 + ox && q.bottom > a.y0 + oy && q.top < a.y1 + oy; }, a);
      if (sc.scrollLeft !== sx || sc.scrollTop !== sy) raf = requestAnimationFrame(step);
    };
    const drag = (ev: MouseEvent) => {
      if (!ev.buttons) return end(); mx = ev.clientX; my = ev.clientY;
      if (!frame) { if (Math.hypot(mx - e.clientX, my - e.clientY) < 5) return; on = begin(e.shiftKey || e.metaKey || e.ctrlKey); if (!on) return end(); frame = h("div.lasso"); document.body.append(frame); }
      ev.preventDefault(); if (!raf) raf = requestAnimationFrame(step);
    };
    const end = () => {
      window.removeEventListener("mousemove", drag, true); window.removeEventListener("mouseup", end, true); window.removeEventListener("blur", end); window.removeEventListener("dragstart", still, true); if (move) it!.draggable = true;
      if (!frame) return; cancelAnimationFrame(raf); step(); cancelAnimationFrame(raf); frame.remove(); frame = null;
      // Le relâchement ne compte pas comme un clic sur la photo du dessous.
      const no = (c: Event) => { c.stopPropagation(); c.preventDefault(); }; window.addEventListener("click", no, { capture: true, once: true }); setTimeout(() => window.removeEventListener("click", no, true));
    };
    const still = (ev: Event) => ev.preventDefault(); // sinon le navigateur emporte l'image, et le carré s'arrête
    if (move) it!.draggable = false;
    window.addEventListener("dragstart", still, true); window.addEventListener("mousemove", drag, true); window.addEventListener("mouseup", end, true); window.addEventListener("blur", end);
  });
}
/** Vrai si l'on appuie sur l'image elle-même (sans ses marges), ou sur un élément sans vraie vignette : on déplace alors le fichier. */
function onImage(it: HTMLElement, e: MouseEvent): boolean {
  const img = it.querySelector("img"), r = img?.getBoundingClientRect(); if (!img || !r || r.width < 60 || !img.naturalWidth) return true;
  const k = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight), w = (img.naturalWidth * k) / 2, hh = (img.naturalHeight * k) / 2;
  return Math.abs(e.clientX - r.left - r.width / 2) <= w && Math.abs(e.clientY - r.top - r.height / 2) <= hh;
}
