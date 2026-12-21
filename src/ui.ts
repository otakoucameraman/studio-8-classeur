// Petits outils d'interface, réglages et état partagé.
import { api, Category, Color, Volume, Watermark } from "./api";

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
  let box = $("#toasts");
  if (!box) document.body.append((box = h("div#toasts", { id: "toasts" })));
  // Le même message déjà affiché n'est pas répété.
  if ([...box.children].some((c) => c.firstChild?.textContent === msg && !c.classList.contains("out"))) return;
  const t = h("div.toast." + kind, h("span", msg), action ? h("button.mini.toast-act", { onclick: () => { action.run(); t.remove(); } }, action.label) : null);
  box.append(t);
  setTimeout(() => t.classList.add("out"), ms);
  setTimeout(() => t.remove(), ms + 400);
}

export interface ModalHandle { el: HTMLElement; close: () => void; body: HTMLElement; foot: HTMLElement }
export function modal(title: string, opts: { wide?: boolean; onClose?: () => void } = {}): ModalHandle {
  const body = h("div.modal-body");
  const foot = h("div.modal-foot");
  const box = h("div.modal" + (opts.wide ? ".wide" : ""), h("div.modal-head", h("h2", title), h("button.icon", { title: "Fermer (Échap)", onclick: () => close() }, "✕")), body, foot);
  const back = h("div.backdrop", box);
  const close = () => { back.remove(); document.removeEventListener("keydown", esc, true); opts.onClose?.(); };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  document.addEventListener("keydown", esc, true);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  document.body.append(back);
  return { el: box, close, body, foot };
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

export const fmtSize = (b: number) =>
  b >= 1e9 ? (b / 1e9).toFixed(1).replace(".", ",") + " Go" : b >= 1e6 ? Math.round(b / 1e6) + " Mo" : Math.max(1, Math.round(b / 1e3)) + " Ko";
export const fmtDate = (ms: number) => new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
export const fmtDateTime = (ms: number) => new Date(ms).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString("fr-FR")} ${n > 1 ? many : one}`;
export function ago(ms: number): string {
  const d = Date.now() - ms;
  if (d < 3600_000) return "il y a " + Math.max(1, Math.round(d / 60_000)) + " min";
  if (d < 86_400_000) return "il y a " + Math.round(d / 3600_000) + " h";
  return "il y a " + plural(Math.round(d / 86_400_000), "jour");
}
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const CATEGORY_LABEL: Record<Category, string> = { perso: "Perso", client: "Client", mariage: "Mariage", evenement: "Événement" };
/** Le champ « client » d'un projet : le modèle pour un shooting perso. */
export function personLabel(c: Category | null | undefined): string { return c === "perso" ? "Modèle" : "Client"; }
export function personPlaceholder(c: Category | null | undefined): string { return c === "perso" ? "Nom du modèle" : "Nom du client"; }
/** Nom de dossier proposé d'après le client ou le modèle (même règle que projects.rs). */
export function defaultProjectName(c: Category | null | undefined, who: string): string {
  const base = c === "perso" ? "Shooting perso" : c === "mariage" ? "Mariage" : c === "evenement" ? "Événement" : "Shooting";
  return who.trim() ? `${base} - ${who.trim()}` : base;
}
/** Délai proposé pour un type (0 dans les réglages = sans délai). */
export function defaultDeadline(c: Category): number | null { return settings.deadlines[c] || null; }
export const CATEGORY_ICON: Record<Category, string> = { perso: "✦", client: "◆", mariage: "♥", evenement: "★" };
export const STATUS_LABEL = { tri: "À trier", retouche: "En retouche", a_livrer: "À livrer", livre: "Livré" } as const;

// Arborescence par semaine (même règle que le moteur, pour afficher le chemin à l'avance).
export const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const MONTHS_SHORT = ["janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc"];
export function weekPath(dateStr: string): string[] {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dim = new Date(y, m, 0).getDate();
  const n = Math.min(4, Math.floor((d - 1) / 7)) + 1;
  const a = (n - 1) * 7 + 1, b = n === 5 ? dim : Math.min(a + 6, dim);
  const p2 = (x: number) => String(x).padStart(2, "0");
  return [String(y), `${p2(m)} - ${MONTHS[m - 1]}`, `Semaine ${n} - ${p2(a)} au ${p2(b)} ${MONTHS_SHORT[m - 1]}`];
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
  autostart: boolean;
  notified: Record<string, string>;
  ignoredDrives: string[];
  defaultDrive: string;
  claudeKey: string;
  watermark: Watermark;
  presets: ExportPreset[];
  lastFolder: string;
  tether: { mode: "camera" | "folder"; watch: string; backup: string; pattern: string; keepOnCard: boolean };
  /** Tableau d'équipe : dossier partagé (Drive, Dropbox…) et nom de ce poste. */
  team: { dir: string; name: string; people: string[] };
  /** Sélection client en ligne (serveur Cloudflare du studio). */
  online: { url: string; token: string; studio: string; maxEdge: number; days: number; watermark: boolean };
  /** Couleur choisie pour un dossier (chemin → teinte) ; les sous-dossiers en héritent. */
  folderColors: Record<string, string>;
  /** Numéro WhatsApp du client, par dossier de projet. */
  clientPhones: Record<string, string>;
  /** Symbole choisi pour un dossier (chemin → type, ou "none"). */
  folderIcons: Record<string, string>;
  /** Bibliothèque : vue (icônes, liste, colonnes), aperçu, taille, dernier dossier. */
  libMode: string;
  libInfo: boolean;
  libSize: number;
  libLast: string;
  libFacets: boolean;
  libPairs: boolean;
  libSearches: { name: string; query: string }[];
  libRename: string;
  libQuickInfo: boolean;
  /** Jeux de mots-clés proposés en un clic. */
  libKeywordSets: string[];
  /** Modèle de métadonnées du studio (auteur, copyright, lieu). */
  libIptcPreset: { creator: string; rights: string; city: string; country: string };
  /** Piles : regrouper les rafales (vues à quelques secondes d'écart). */
  libStacks: boolean;
  /** Écart maximal entre deux vues d'une même pile, en secondes. */
  libStackGap: number;
  /** Visionneuse : alertes d'écrêtage et masque de netteté gardés allumés. */
  libClip: boolean;
  libFocus: boolean;
  /** Dernière planche contact (titre mis à part). */
  libContact: { columns: number; page: "A4" | "A3"; landscape: boolean; showNames: boolean; showRating: boolean; footer: string };
}

export const DEFAULTS: Settings = {
  labels: {
    red: { name: "À retoucher", folder: "03_A_RETOUCHER" },
    yellow: { name: "Sélection client", folder: "02_SELECTION" },
    green: { name: "À livrer", folder: "04_LIVRAISON" },
    blue: { name: "Réseaux sociaux", folder: "05_RESEAUX" },
    purple: { name: "En cours", folder: "EN_COURS" },
  },
  autoAdvance: true,
  thumbSize: 190,
  favorites: [],
  recent: [],
  renamePattern: "",
  deadlines: { perso: 14, client: 7, mariage: 30, evenement: 14 },
  notify: true,
  autostart: false,
  notified: {},
  ignoredDrives: [],
  defaultDrive: "",
  claudeKey: "",
  watermark: { text: "© Mon Studio", logo: null, position: "center", opacity: 0.35, scale: 0.45 },
  tether: { mode: "camera", watch: "", backup: "", pattern: "", keepOnCard: true },
  team: { dir: "", name: "", people: [] },
  online: { url: "", token: "", studio: "", maxEdge: 1600, days: 60, watermark: true },
  folderColors: {},
  clientPhones: {},
  folderIcons: {},
  libMode: "icons",
  libInfo: true,
  libSize: 150,
  libLast: "",
  libFacets: false,
  libPairs: false,
  libSearches: [],
  libRename: "{nom}_{n}",
  libQuickInfo: false,
  libKeywordSets: ["Mariage", "Portrait", "Anniversaire", "Corporate", "Studio", "Extérieur", "Famille", "Détails"],
  libIptcPreset: { creator: "Sixtine Studio 8", rights: "© Sixtine Studio 8", city: "Abidjan", country: "Côte d'Ivoire" },
  libStacks: false,
  libStackGap: 2,
  libClip: false,
  libFocus: false,
  libContact: { columns: 5, page: "A4", landscape: false, showNames: true, showRating: true, footer: "© Sixtine Studio 8" },
  presets: [
    { id: "selection", name: "Sélection client", desc: "1600 px · qualité moyenne · filigrane au centre", maxEdge: 1600, quality: 65, watermark: true, position: "center", opacity: 0.35, scale: 0.45, folder: "ENVOI_SELECTION" },
    { id: "protege", name: "Anti-utilisation", desc: "1000 px · très basse qualité · filigrane mosaïque", maxEdge: 1000, quality: 40, watermark: true, position: "tile", opacity: 0.3, scale: 0.3, folder: "ENVOI_SELECTION" },
    { id: "hd", name: "Haute qualité", desc: "Pleine taille · qualité maximale · sans filigrane", maxEdge: null, quality: 95, watermark: false, position: "bottom-right", opacity: 0.6, scale: 0.15, folder: "04_LIVRAISON" },
  ],
  lastFolder: "",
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
    settings.tether = { ...DEFAULTS.tether, ...(s.tether ?? {}) };
    settings.team = { ...DEFAULTS.team, ...(s.team ?? {}) };
    settings.online = { ...DEFAULTS.online, ...(s.online ?? {}) };
    if (!s.folderColors || typeof s.folderColors !== "object") settings.folderColors = {};
    if (!s.clientPhones || typeof s.clientPhones !== "object") settings.clientPhones = {};
    if (!s.folderIcons || typeof s.folderIcons !== "object") settings.folderIcons = {};
    if (!Array.isArray(s.presets) || !s.presets.length) settings.presets = structuredClone(DEFAULTS.presets);
    if (!Array.isArray(s.libKeywordSets)) settings.libKeywordSets = [...DEFAULTS.libKeywordSets];
    settings.libIptcPreset = { ...DEFAULTS.libIptcPreset, ...(s.libIptcPreset ?? {}) };
    settings.libContact = { ...DEFAULTS.libContact, ...(s.libContact ?? {}) };
    if (![1, 2, 5, 10, 30].includes(Number(s.libStackGap))) settings.libStackGap = DEFAULTS.libStackGap;
  }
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
export function progressBar(): { el: HTMLElement; set: (done: number, total: number, name?: string) => void } {
  const fill = h("div.fill");
  const label = h("div.progress-label", "Préparation…");
  const el = h("div.progress", h("div.bar", fill), label);
  return {
    el,
    set(done, total, name) {
      const pct = total ? Math.round((done / total) * 100) : 0;
      fill.style.width = pct + "%";
      label.textContent = total ? `${done} / ${total} · ${pct} %${name ? " · " + name : ""}` : "";
    },
  };
}

/** Accès refusé par macOS : on explique comment autoriser Studio 8 Sélection une fois pour toutes. */
export function isAccessDenied(err: unknown): boolean {
  return /Operation not permitted|os error 1\b|Permission denied|os error 13\b/i.test(String(err));
}

let accessShown = false;
export function accessHelp(err: unknown): boolean {
  if (!isAccessDenied(err)) return false;
  if (accessShown) return true;
  accessShown = true;
  const mac = navigator.userAgent.includes("Mac");
  const m = modal("Autoriser Studio 8 Sélection à lire vos disques", { onClose: () => { accessShown = false; } });
  m.body.append(
    h("p", mac
      ? "macOS empêche Studio 8 Sélection de lire ce dossier. Pour ne plus jamais avoir à autoriser dossier par dossier, donnez-lui l'accès une fois pour toutes :"
      : "Windows refuse l'accès à ce dossier. Vérifiez qu'il n'est pas protégé ou ouvert par un autre logiciel."),
    mac ? h("ol",
      h("li", "Cliquez sur « Ouvrir les Réglages » ci-dessous."),
      h("li", "Dans « Accès complet au disque », activez ", h("strong", "Studio 8 Sélection"), ". S'il n'est pas dans la liste, cliquez sur « + » et choisissez Studio 8 Sélection dans Applications."),
      h("li", "Quittez Studio 8 Sélection (Cmd + Q) et rouvrez-le.")) : null,
    h("p.small.muted", "Détail : " + String(err)),
  );
  m.foot.append(
    h("button", { onclick: () => m.close() }, "Fermer"),
    mac ? h("button.primary", { onclick: () => { api.openDiskAccessSettings().catch(() => {}); } }, "Ouvrir les Réglages") : null,
  );
  return true;
}
