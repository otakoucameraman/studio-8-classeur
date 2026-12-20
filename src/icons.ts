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

const FOLDER = (tone: string) => `<svg viewBox="0 0 64 52" aria-hidden="true" class="fsvg t-${tone}">
<path class="back" d="M4 8a4 4 0 0 1 4-4h15.5a4 4 0 0 1 3 1.4L30 9.5h26a4 4 0 0 1 4 4V44a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/>
<path class="paper" d="M9 13h46v10H9z"/>
<path class="front" d="M4 18a4 4 0 0 1 4-4h48a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/></svg>`;

const W = `fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`;
/** Dossiers principaux du studio : couleur par défaut et icône (seulement sur eux, pas les sous-dossiers). */
export const MAIN_KINDS: { key: string; label: string; re: RegExp; tone: string; svg: string }[] = [
  { key: "livraison", label: "Livraison client", re: /livraison|deliver/, tone: "green",
    svg: `<rect x="3" y="7" width="18" height="10" rx="1.5" ${W}/><circle cx="12" cy="12" r="2.4" ${W}/><path d="M6 7v-2h12v2M6 19h12" ${W}/>` },
  { key: "perso", label: "Projet perso", re: /projets?.?perso|^perso/, tone: "teal",
    svg: `<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 1.6 1 2.5 2 3 0-3 .5-5.5 1-8.5z" ${W}/>` },
  { key: "retouche", label: "Photo retouchée", re: /retouch/, tone: "red",
    svg: `<rect x="4" y="4" width="7" height="7" rx="1" ${W}/><rect x="13" y="4" width="7" height="7" rx="1" ${W}/><rect x="4" y="13" width="7" height="7" rx="1" ${W}/><rect x="13" y="13" width="7" height="7" rx="1" ${W}/>` },
  { key: "video", label: "Vidéo", re: /^videos?\b|^\d*[ _-]*videos?$/, tone: "purple",
    svg: `<rect x="5" y="3" width="14" height="18" rx="1.5" ${W}/><path d="M8 3v18M16 3v18M5 8h3M5 12h3M5 16h3M16 8h3M16 12h3M16 16h3" ${W}/>` },
  { key: "cedro", label: "Cedro", re: /cedro/, tone: "forest",
    svg: `<path d="M8 3 3.5 12H6l-2.5 5h9L10 12h2.5zM8 17v4M16 6l-3.5 7h2L12 18h8l-2.5-5h2zM16 18v3" ${W}/>` },
  { key: "wedding", label: "Wedding", re: /wedding|mariage/, tone: "pink",
    svg: `<circle cx="9" cy="14" r="5" ${W}/><circle cx="15" cy="14" r="5" ${W}/><path d="M7.5 5.5 9 4l1.5 1.5L9 7z" ${W}/>` },
  { key: "7jours", label: "7 jours", re: /^7.?jours?|^sept jours/, tone: "amber",
    svg: `<rect x="4" y="5" width="16" height="15" rx="2" ${W}/><path d="M4 10h16M8 3v4M16 3v4" ${W}/><path d="M10 13h4l-2.5 5" ${W}/>` },
  { key: "client", label: "Client", re: /^clients?\b|^\d*[ _-]*clients?$/, tone: "sky",
    svg: `<path d="M2.5 11 6 7.5l3 1 3-2 3 1 3.5-.5L21.5 11M6 7.5 3 13l4 4M18.5 7l2.5 6-4 4M9 8.5l-2 3.5c1 1 2.4.8 3-.2l1.2-1.6 5.3 4.8-1.3 1.5M13 13l-2 2.2M11.5 11.8l-2 2.2M14.5 14.2l-2 2.3" ${W}/>` },
];

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);
const sep = (path: string) => (path.includes("\\") && !path.includes("/") ? "\\" : "/");

export function mainKind(name: string) { const n = norm(name); return MAIN_KINDS.find((k) => k.re.test(n)) ?? null; }

/** Préfixes du chemin, du dossier lui-même jusqu'à la racine. */
function ancestors(path: string): string[] {
  const ps = parts(path); const s = sep(path); const lead = path.startsWith(s) ? s : "";
  const out: string[] = [];
  for (let i = ps.length; i >= 1; i--) out.push(lead + ps.slice(0, i).join(s));
  return out;
}

/** Un dossier principal : son nom est un type connu et aucun dossier parent ne l'est. */
export function isMainFolder(path: string): boolean {
  const ps = parts(path);
  if (!ps.length || !mainKind(ps[ps.length - 1])) return false;
  return !ps.slice(0, -1).some((p) => mainKind(p));
}

/** Couleur d'un dossier : la sienne, sinon celle du parent le plus proche (couleur choisie ou dossier principal). */
export function folderToneFor(path: string): string {
  const anc = ancestors(path);
  const ps = parts(path);
  for (let i = 0; i < anc.length; i++) {
    const c = settings.folderColors[anc[i]];
    if (c) return c;
    const k = mainKind(ps[ps.length - 1 - i]);
    if (k && !ps.slice(0, ps.length - 1 - i).some((p) => mainKind(p))) return k.tone;
  }
  return folderTone(ps[ps.length - 1] ?? path);
}

/** Change la couleur d'un dossier : ses sous-dossiers suivent (leurs couleurs à eux sont retirées). */
export function setFolderColor(path: string, tone: string | null) {
  const s = sep(path);
  for (const p of Object.keys(settings.folderColors)) if (p.startsWith(path + s)) delete settings.folderColors[p];
  if (tone) settings.folderColors[path] = tone; else delete settings.folderColors[path];
}

export const TONES: [string, string][] = [["red", "Rouge"], ["amber", "Orange"], ["yellow", "Jaune"], ["green", "Vert"], ["forest", "Forêt"], ["teal", "Turquoise"], ["sky", "Ciel"], ["blue", "Bleu"], ["purple", "Violet"], ["pink", "Rose"], ["slate", "Gris"]];

export function folderIcon(name: string, size: "s" | "l" = "l", path?: string): HTMLElement {
  const tone = path ? folderToneFor(path) : folderTone(name);
  const el = h("span.ficon." + size);
  el.innerHTML = FOLDER(tone);
  const k = path && isMainFolder(path) ? mainKind(name) : null;
  if (k) {
    const b = h("span.fsym" + (size === "s" ? ".s" : ""), { title: k.label });
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${k.svg}</svg>`;
    el.append(b);
  } else if (!path && size === "l") {
    const b = folderBadge(tone);
    if (b) el.append(h("span.fbadge", b));
  }
  return el;
}

const ICONS: Record<string, string> = {
  projets: `<path d="M5 4h14v16H5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 9h6M9 13h6M9 17h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  trier: `<rect x="3" y="3" width="8" height="8" rx="2" fill="currentColor"/><rect x="13" y="3" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="3" y="13" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="13" y="13" width="8" height="8" rx="2" fill="currentColor"/>`,
  importer: `<path d="M12 3v11m0 0-4-4m4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 15v3a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  studio: `<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/>`,
  equipe: `<circle cx="9" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="9" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M17 14c2.5 0 4.5 2 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  assistant: `<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor" opacity=".7"/>`,
  reglages: `<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
};

export function icon(name: keyof typeof ICONS | string): HTMLElement {
  const el = h("span.ico-svg");
  el.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  return el;
}
