// Icônes dessinées (SVG) : dossiers en couleur, onglets, disques.
import { h } from "./ui";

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

export function folderIcon(name: string, size: "s" | "l" = "l"): HTMLElement {
  const tone = folderTone(name);
  const el = h("span.ficon." + size);
  el.innerHTML = FOLDER(tone);
  const b = folderBadge(tone);
  if (b && size === "l") el.append(h("span.fbadge", b));
  return el;
}

const ICONS: Record<string, string> = {
  projets: `<path d="M5 4h14v16H5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 9h6M9 13h6M9 17h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  trier: `<rect x="3" y="3" width="8" height="8" rx="2" fill="currentColor"/><rect x="13" y="3" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="3" y="13" width="8" height="8" rx="2" fill="currentColor" opacity=".55"/><rect x="13" y="13" width="8" height="8" rx="2" fill="currentColor"/>`,
  importer: `<path d="M12 3v11m0 0-4-4m4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 15v3a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  studio: `<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/>`,
  equipe: `<circle cx="9" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="9" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M17 14c2.5 0 4.5 2 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  reglages: `<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
};

export function icon(name: keyof typeof ICONS | string): HTMLElement {
  const el = h("span.ico-svg");
  el.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  return el;
}
