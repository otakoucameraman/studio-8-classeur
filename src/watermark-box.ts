// Réglages du filigrane, les mêmes partout où il se pose : export JPEG, export de Looks, photos à choisir en ligne.
import { api, basename, type FontInfo, pickFile, type Watermark } from "./api";
import { h } from "./ui";

type Mark = Pick<Watermark, "position" | "opacity" | "scale">;
const PLACES: [string, string][] = [["center", "Au centre"], ["tile", "Partout (mosaïque)"], ["bottom", "En bas"], ["bottom-right", "En bas à droite"], ["bottom-left", "En bas à gauche"],
  ["top", "En haut"], ["top-right", "En haut à droite"], ["top-left", "En haut à gauche"], ["left", "À gauche"], ["right", "À droite"]];
const DEFAULT = "Police de Sixtine Studio 8";
let list: Promise<FontInfo[]> | null = null;
const fonts = () => (list ??= api.fonts().catch((e) => { list = null; throw e; }));

/** `wm` : texte, logo, police et couleur, communs à toute l'application ; `mark` : place, visibilité et taille, propres à chaque fenêtre (ou `wm` lui-même). */
export function watermarkBox(wm: Watermark, mark: Mark, changed: () => void) {
  const hint = h("span.small.warn"), logo = h("div.row");
  const text = h("input", { type: "text", value: wm.text, placeholder: "© Votre studio", oninput: () => { wm.text = text.value; paint(); changed(); } }) as HTMLInputElement;

  // ---------- police : chaque nom écrit dans sa propre police ----------
  const family = h("button.wm-font", { type: "button", onclick: () => void open() }), style = h("select", { "aria-label": "Style de la police", onchange: () => { wm.font = style.value || null; changed(); } }) as HTMLSelectElement;
  const search = h("input", { type: "search", placeholder: "Chercher une police…", oninput: () => fill() }) as HTMLInputElement, rows = h("div.wm-fonts"), drop = h("div.wm-drop", search, rows);
  let all: FontInfo[] = [];
  const of = (id?: string | null) => all.find((f) => f.id === id);
  const usual = (l: FontInfo[]) => l.find((f) => /^(regular|roman|book|)$/i.test(f.style)) ?? l[0];
  const named = () => {
    const f = of(wm.font), same = f ? all.filter((x) => x.family === f.family) : [];
    family.textContent = f ? f.family : wm.font && all.length ? `${DEFAULT} (« ${wm.font} » absente de cet ordinateur)` : DEFAULT; family.style.fontFamily = f ? `"${f.family}"` : "";
    style.replaceChildren(...same.map((x) => h("option", { value: x.id, selected: x.id === wm.font }, x.style || "Normal"))); style.style.display = same.length > 1 ? "" : "none";
  };
  const fill = () => {
    const q = search.value.trim().toLowerCase(), by = new Map<string, FontInfo[]>(); for (const f of all) if (f.family.toLowerCase().includes(q)) by.set(f.family, [...(by.get(f.family) ?? []), f]);
    const row = (name: string, id: string | null, on: boolean) => h("button" + (on ? ".on" : ""), { type: "button", style: id ? `font-family:"${name}"` : "", onclick: () => { wm.font = id; drop.classList.remove("on"); named(); changed(); } }, name);
    rows.replaceChildren(...(q ? [] : [row(DEFAULT, null, !of(wm.font))]), ...[...by].map(([n, l]) => row(n, usual(l).id, of(wm.font)?.family === n)));
    if (!rows.childElementCount) rows.append(h("p.muted.small", "Aucune police de ce nom sur cet ordinateur."));
  };
  const load = () => fonts().then((l) => { all = l; named(); });
  const open = async () => {
    if (!drop.classList.toggle("on")) return;
    rows.replaceChildren(h("p.muted.small", "Recherche des polices de cet ordinateur…")); search.value = "";
    try { await load(); fill(); rows.querySelector(".on")?.scrollIntoView({ block: "center" }); search.focus(); } catch (e) { rows.replaceChildren(h("p.muted.small", "Polices illisibles : " + e)); }
  };
  const color = h("input", { type: "color", value: wm.color || "#ffffff", oninput: () => { wm.color = color.value; changed(); } }) as HTMLInputElement;

  // ---------- logo, place ----------
  const paint = () => {
    text.disabled = !!wm.logo; words.style.display = wm.logo ? "none" : ""; if (wm.logo) drop.classList.remove("on");
    hint.textContent = !wm.logo && wm.text === "© Mon Studio" ? "« Mon Studio » est un nom d'exemple : écrivez le vôtre." : "";
    logo.replaceChildren(h("button.small", { onclick: async () => { const f = await pickFile("Logo (PNG transparent)", ["png"]); if (f) { wm.logo = f; paint(); changed(); } } }, wm.logo ? "Changer de logo…" : "Mettre un logo…"),
      ...(wm.logo ? [h("span.muted.small", basename(wm.logo)), h("button.small", { onclick: () => { wm.logo = null; paint(); changed(); } }, "Revenir au texte")] : []));
  };
  const slider = (min: number, max: number, k: "opacity" | "scale") => h("input", { type: "range", min, max, value: Math.round(mark[k] * 100), oninput: (e: Event) => { mark[k] = +(e.target as HTMLInputElement).value / 100; changed(); } }) as HTMLInputElement;
  const seen = slider(5, 100, "opacity"), size = slider(5, 90, "scale");
  const place = h("select", { onchange: () => { mark.position = place.value; changed(); } }, ...PLACES.map(([v, t]) => h("option", { value: v, selected: mark.position === v }, t))) as HTMLSelectElement;
  const words = h("div", h("div.field", h("span", "Police"), h("div.row", family, style, color), drop));
  const el = h("div.wm-box", h("label.field", h("span", "Texte"), text, hint), words, logo,
    h("label.field", h("span", "Position"), place), h("p.muted.small", "Le filigrane évite toujours les visages."),
    h("div.grid2", h("label.field", h("span", "Visibilité"), seen), h("label.field", h("span", "Taille"), size)));
  paint(); named(); if (wm.font) void load().catch(() => {});
  /** Un réglage tout prêt vient de changer `mark`, ou le texte a changé ailleurs. */
  const sync = () => { text.value = wm.text; seen.value = String(Math.round(mark.opacity * 100)); size.value = String(Math.round(mark.scale * 100)); place.value = mark.position; paint(); };
  return { el, sync, show: (on: boolean) => el.classList.toggle("off", !on) };
}
