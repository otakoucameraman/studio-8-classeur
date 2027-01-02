// Icônes dessinées (SVG) : dossiers en couleur, onglets, disques.
import { h, settings } from "./ui";

/** Couleur d'un dossier d'après son nom : chacun s'y retrouve d'un coup d'œil. */
export function folderTone(name: string): string {
  const n = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/raw|brut|capture|dcim|^\d{3}[a-z_]{0,5}$/.test(n)) return "blue";
  if (/select|choix|tri/.test(n)) return "yellow";
  if (/retouch|edit|photoshop/.test(n)) return "red";
  if (/livr|export|output|final|jpe?g|client.*envoi/.test(n)) return "green";
  if (/video|film|clip|rush|montage/.test(n)) return "purple";
  if (/mariage|wedding/.test(n)) return "pink";
  if (/perso/.test(n)) return "teal";
  if (/client/.test(n)) return "sky";
  if (/semaine|janv|fevr|mars|avril|mai|juin|juil|aout|sept|oct|nov|dec|^\d{4}$|^\d{2} - /.test(n)) return "amber";
  if (/archive|backup|sauvegarde/.test(n)) return "slate";
  return "plain";
}

/** Emoji discret posé sur le dossier pour les cas connus. */
function folderBadge(tone: string): string {
  return { blue: "◉", yellow: "★", red: "✎", green: "✓", purple: "▶", pink: "♥", teal: "✦", sky: "◆", amber: "▦", slate: "⛁", plain: "" }[tone] ?? "";
}

/** Dossier ; le symbole éventuel est gravé dans la face avant, comme sur Mac. */
const FOLDER = (tone: string, sym = "") => `<svg viewBox="0 0 64 52" aria-hidden="true" class="fsvg t-${tone}">
<path class="back" d="M4 8a4 4 0 0 1 4-4h15.5a4 4 0 0 1 3 1.4L30 9.5h26a4 4 0 0 1 4 4V44a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/>
<path class="paper" d="M9 13h46v10H9z"/>
<path class="front" d="M4 18a4 4 0 0 1 4-4h48a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/>${sym ? `
<g transform="translate(22.4 21.6) scale(.8)" fill="none" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
<g class="sym-light" transform="translate(0 .8)">${sym}</g><g class="sym">${sym}</g></g>` : ""}</svg>`;

/** Dossiers principaux du studio : couleur par défaut et symbole (seulement sur eux, pas les sous-dossiers). */
export const MAIN_KINDS: { key: string; label: string; re: RegExp; tone: string; svg: string }[] = [
  { key: "livraison", label: "Livraison client", re: /livr|deliver/, tone: "green",
    svg: `<rect x="2.5" y="6.5" width="19" height="11" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M5.5 9.5v5M18.5 9.5v5"/>` },
  { key: "perso", label: "Projet perso", re: /perso/, tone: "teal",
    svg: `<path d="M12 2.5c.8 3.6 5.5 5.6 5.5 11a5.5 5.5 0 0 1-11 0c0-2.4 1.2-4 2.4-5 .3 1.8 1.1 2.8 2.1 3.3.1-3.6.4-6 1-9.3z"/>` },
  { key: "retouche", label: "Photo retouchée", re: /retouch/, tone: "red",
    svg: `<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>` },
  { key: "video", label: "Vidéo", re: /^\d*[ _-]*videos?\b/, tone: "purple",
    svg: `<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M9 2.5v19M15 2.5v19M5 7.5h4M5 12h4M5 16.5h4M15 7.5h4M15 12h4M15 16.5h4"/>` },
  { key: "cedro", label: "Cedro", re: /c[ae]dr|sedr|sedj|cedj|sejr/, tone: "forest",
    svg: `<path d="M8 3 3.5 11.5h2.8L3 17h10l-3.3-5.5h2.8zM8 17v4"/><path d="M16.5 6.5 13.6 12h2L13.5 16H20l-2.1-4h2z"/><path d="M16.8 16v5"/>` },
  { key: "wedding", label: "Wedding", re: /wedding|mariage/, tone: "pink",
    svg: `<circle cx="9" cy="14.5" r="5"/><circle cx="15" cy="14.5" r="5"/><path d="M9.6 6.5 11 4.2h2l1.4 2.3L12 9.4z"/>` },
  { key: "evenement", label: "Événement", re: /evenement|event|anniv/, tone: "amber",
    svg: `<path d="M12 3.5l2.5 5.2 5.7.8-4.1 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4.1-4 5.7-.8z"/>` },
  { key: "7jours", label: "7 jours", re: /^7.?jours?|sept jours/, tone: "amber",
    svg: `<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M10 13.5h4.2l-2.6 5"/>` },
  { key: "client", label: "Client", re: /^\d*[ _-]*clients?\b/, tone: "sky",
    svg: `<path d="M2 11.5 5.8 7.8l3.4 1"/><path d="M22 11.5l-3.8-3.7-4 1.2-4.2 3.3a1.4 1.4 0 0 0 1.9 2l2.4-1.8 4.3 3.9"/><path d="M5.8 7.8 2 13.5l4.4 4.2 1.6-1.5"/><path d="M18.2 7.8l3.8 5.7-3.7 3.5"/><path d="M8 16.2l1.6 1.6a1.2 1.2 0 0 0 1.7-1.7M10.4 14.5l2.2 2.2a1.2 1.2 0 0 0 1.7-1.7l-1.2-1.2M16.6 17 15.4 15.8"/>` },
];

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);
const sep = (path: string) => (path.includes("\\") && !path.includes("/") ? "\\" : "/");

export function mainKind(name: string) { const n = norm(name); return MAIN_KINDS.find((k) => k.re.test(n)) ?? null; }

/** Type d'un dossier : choisi à la main (clic droit → Icône), sinon d'après son nom. */
function kindAt(path: string) {
  const chosen = settings.folderIcons?.[path];
  if (chosen === "none") return null;
  if (chosen) return MAIN_KINDS.find((k) => k.key === chosen) ?? null;
  const ps = parts(path);
  return ps.length ? mainKind(ps[ps.length - 1]) : null;
}

/** Préfixes du chemin, du dossier lui-même jusqu'à la racine. */
function ancestors(path: string): string[] {
  const ps = parts(path); const s = sep(path); const lead = path.startsWith(s) ? s : "";
  const out: string[] = [];
  for (let i = ps.length; i >= 1; i--) out.push(lead + ps.slice(0, i).join(s));
  return out;
}

/** Le dossier principal le plus haut au-dessus de (ou égal à) ce chemin. */
function mainAncestor(path: string): string | null {
  const anc = ancestors(path);
  for (let i = anc.length - 1; i >= 0; i--) if (kindAt(anc[i])) return anc[i];
  return null;
}

/** Un dossier principal : son type est connu et aucun dossier parent n'en a. */
export function isMainFolder(path: string): boolean { return mainAncestor(path) === path; }

/** Couleur d'un dossier : la sienne, sinon celle du parent le plus proche (couleur choisie ou dossier principal). */
export function folderToneFor(path: string): string {
  const main = mainAncestor(path);
  for (const a of ancestors(path)) {
    const c = settings.folderColors[a];
    if (c) return c;
    if (a === main) return kindAt(a)!.tone;
  }
  const ps = parts(path);
  return folderTone(ps[ps.length - 1] ?? path);
}

/** Change la couleur d'un dossier : ses sous-dossiers suivent (leurs couleurs à eux sont retirées). */
export function setFolderColor(path: string, tone: string | null) {
  const s = sep(path);
  for (const p of Object.keys(settings.folderColors)) if (p.startsWith(path + s)) delete settings.folderColors[p];
  if (tone) settings.folderColors[path] = tone; else delete settings.folderColors[path];
}

/** Choisit le symbole d'un dossier (null : automatique d'après le nom, "none" : aucun). */
export function setFolderKind(path: string, key: string | null) {
  settings.folderIcons ??= {};
  if (key) settings.folderIcons[path] = key; else delete settings.folderIcons[path];
}
export function kindKeyOf(path: string): string | null { return kindAt(path)?.key ?? null; }

export function symbolSvg(key: string): string {
  const k = MAIN_KINDS.find((x) => x.key === key);
  return k ? `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${k.svg}</svg>` : "";
}

export const TONES: [string, string][] = [["red", "Rouge"], ["amber", "Orange"], ["yellow", "Jaune"], ["green", "Vert"], ["forest", "Forêt"], ["teal", "Turquoise"], ["sky", "Ciel"], ["blue", "Bleu"], ["purple", "Violet"], ["pink", "Rose"], ["slate", "Gris"]];

export function folderIcon(name: string, size: "s" | "l" = "l", path?: string): HTMLElement {
  const tone = path ? folderToneFor(path) : folderTone(name);
  const k = path && size === "l" && isMainFolder(path) ? kindAt(path) : null;
  const el = h("span.ficon." + size, k ? { title: k.label } : {});
  el.innerHTML = FOLDER(tone, k?.svg ?? "");
  if (!path && size === "l") {
    const b = folderBadge(tone);
    if (b) el.append(h("span.fbadge", b));
  }
  return el;
}

const ICONS: Record<string, string> = {
  projets: `<path d="M5 4h14v16H5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 9h6M9 13h6M9 17h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  bibliotheque: `<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 13h8M8 16.5h5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  looks: `<rect x="3.5" y="4" width="17" height="16" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 4v16M16 4v16M3.5 9.3H8M3.5 14.7H8M16 9.3h4.5M16 14.7h4.5" stroke="currentColor" stroke-width="1.8"/>`,
  trier: `<rect x="3" y="3" width="8" height="8" rx="2" fill="currentColor"/><rect x="13" y="3" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="3" y="13" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="13" y="13" width="8" height="8" rx="2" fill="currentColor"/>`,
  sauvegarde: `<path d="M4.6 9A8 8 0 1 1 4 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M4 4.5V9h4.5M12 8v4.5l3 1.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  importer: `<path d="M12 3v11m0 0-4-4m4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 15v3a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  studio: `<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/>`,
  equipe: `<circle cx="9" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="9" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M17 14c2.5 0 4.5 2 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  assistant: `<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor" opacity=".7"/>`,
  chercher: `<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m15.5 15.5 5.5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  accueil: `<path d="M4 11.5 12 4l8 7.500M6 10v9.500h12V10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  montage: `<path d="M3 5h18v14H3zM3 9h18M3 15h18M9 9v6M15 9v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>`,
  envoyer: `<path d="M21 4 3 11l7 3 3 7zM10 14l11-10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  menu: `<path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="2.200" stroke-linecap="round"/>`,
  fenetres: `<rect x="2.5" y="4" width="19" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M8 4v14M16.5 4v14M9 21h6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>`,
  reglages: `<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
};

export function icon(name: keyof typeof ICONS | string): HTMLElement {
  const el = h("span.ico-svg");
  el.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  return el;
}
