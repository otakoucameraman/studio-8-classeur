// « Exporter… » dans Looks : des JPEG prêts à partir (taille, filigrane), dans le dossier du mois des photos retouchées.
import { livePreview } from "./live-preview";
import { api, dirname, join, pickFolder } from "./api";
import { type Frame, looksFinish } from "./looks";
import { h, inNamedExports, isExportFolder, isExportsPlace, modal, MONTHS, onNamedDisk, plural, saveSettings, settings } from "./ui";
import { watermarkBox } from "./watermark-box";

/** Destinations toutes prêtes. Tailles lues sur les pages d'aide d'Instagram et de WhatsApp (décembre 2026). `edge` : bord long, sans recadrage. */
const IG = "Instagram garde 1080 pixels de large, pas plus : la photo part déjà à cette taille, c'est ici qu'elle est réduite, proprement.", IGQ = "Dans Instagram, activez une fois « Qualité du média › Importer en qualité maximale » (menu du profil).";
const TO: { id: string; name: string; sub: string; w?: number; h?: number; edge?: number; q?: number; tips: string[] }[] = [
  { id: "libre", name: "Réglages libres", sub: "Taille au choix", tips: [] },
  { id: "post", name: "Instagram", sub: "Portrait 4:5", w: 1080, h: 1350, q: 95, tips: ["Le format le plus sûr pour une publication. Il prend plus de place dans le fil que le carré.", IG, IGQ] },
  { id: "grille", name: "Instagram", sub: "Portrait 3:4", w: 1080, h: 1440, q: 95, tips: ["Le plus haut format accepté, et celui de la grille du profil : la photo y est montrée entière.", IG, IGQ] },
  { id: "carre", name: "Instagram", sub: "Carré 1:1", w: 1080, h: 1080, q: 95, tips: ["Dans un carrousel, la première photo donne le format de toutes les autres : exportez-les toutes pareil.", IG] },
  { id: "story", name: "Story", sub: "Statut WhatsApp · 9:16", w: 1080, h: 1920, q: 95, tips: ["Gardez le visage et le texte au milieu : en haut et en bas, le nom et les boutons passent dessus.", "Photo horizontale ? « Entière, fond flou » évite de la couper."] },
  { id: "face", name: "Facebook", sub: "2048 px", edge: 2048, q: 92, tips: ["Photo entière, sans recadrage, à une taille que Facebook affiche en haute qualité."] },
  { id: "whats", name: "WhatsApp", sub: "Léger · 1600 px", edge: 1600, q: 88, tips: ["Vite reçu, même avec peu de réseau.", "Pour livrer la pleine qualité, envoyez la photo en « Document », ou passez par le lien d'album."] },
  { id: "tirage", name: "Tirage", sub: "Pleine taille", q: 100, tips: ["Taille d'origine, presque pas compressée : pour le labo photo.", "Pensez à couper le filigrane."] },
];

/** `dir` vide : dans le dossier d'origine de chaque photo, ou son sous-dossier `sub`. */
export interface LookExport { dir: string; sub: string; frame: Frame | null; maxEdge: number | null; quality: number; watermark: ReturnType<typeof markOf> }
/** Rien ne change après le calcul de Looks : ses octets partent tels quels, à la qualité demandée. Sinon il rend au mieux, et la qualité est appliquée une seule fois, à la fin. */
export const lookQuality = (o: Pick<LookExport, "frame" | "maxEdge" | "quality" | "watermark">) => (o.frame || o.maxEdge || o.watermark ? 98 : o.quality);
const markOf = (on: boolean) => { const w = settings.watermark, m = settings.lookExport.mark; return on ? { ...w, text: w.text || "©", ...m } : null; };

/** `home` : dossier à part de la séance ; `photo` : la photo ouverte ; `render` : son JPEG par Looks ; `project` : elle est d'une séance suivie. */
export function openLookExport(o: { n: number; photo: string; home: string; project: boolean; render: (quality: number) => Promise<Uint8Array>; other: () => void; go: (r: LookExport) => void }) {
  const st = settings.lookExport, m = modal(o.n > 1 ? `Exporter ${o.n} photos` : "Exporter la photo", { wide: true, onClose: () => live.stop() });
  const now = new Date(), last = o.home.split(/[\\/]/).pop()!;
  // Disque rangé par nom : plus de dossier du mois, les retouches vont avec la personne.
  const named = inNamedExports(o.home), noMonth = onNamedDisk(o.home);
  // Photo déjà dans « PHOTOS RETOUCHEES › 2026 › Décembre › Stella » : ses exports restent avec elle.
  const shoot = named ? "" : o.project || (isExportsPlace(o.home) && !isExportFolder(last) && !/^\d{1,4}( - .*)?$/.test(last) && !MONTHS.some((x) => x.toLowerCase() === last.toLowerCase())) ? last : "";
  let month = "", other = "", small: Promise<Uint8Array> | null = null, pos: number | null = null;
  const dest = () => TO.find((x) => x.id === st.to) ?? TO[0];
  const out = () => { const d = dest(); return { frame: d.w ? { w: d.w, h: d.h!, fit: st.fit, pos } : null, maxEdge: d.w ? null : d.id === "libre" ? st.maxEdge : d.edge ?? null, quality: d.q ?? st.quality, watermark: markOf(st.wm) }; };

  // ---------- aperçu : la vraie photo avec son look, réduite et signée par le moteur ----------
  const img = h("img", { alt: "" }) as HTMLImageElement, note = h("p.muted.small", "Calcul de l'aperçu…");
  const live = livePreview(img, async () => {
    const base = await (small ??= o.render(98).then(async (b) => new Uint8Array(await looksFinish(b, { maxEdge: 2048, quality: 96, watermark: null }))));
    const e = out(); return looksFinish(base, { ...e, maxEdge: Math.min(e.maxEdge ?? 2048, 2048) });
  }, (err) => { if (err) small = null; note.textContent = err ? "Aperçu impossible : " + String(err).replace(/^Error: /, "") : o.n > 1 ? "La photo ouverte, telle qu'elle sera exportée ; les autres suivent les mêmes réglages." : "La photo telle qu'elle sera exportée."; });
  const draw = () => void live.draw();

  // ---------- où ----------
  const path = h("div.path"), sub = h("input", { type: "text", value: shoot, placeholder: "Aucun : directement dans le dossier", oninput: () => place() }) as HTMLInputElement;
  const go = h("button.primary", { onclick: () => { saveSettings(); m.close(); o.go({ dir: st.place === "origine" ? "" : to(), sub: clean(), ...out() }); } }, o.n > 1 ? `Exporter ${o.n} photos` : "Exporter") as HTMLButtonElement;
  const clean = () => sub.value.replace(/[\\/:*?"<>|]/g, " ").trim();
  const to = () => { const base = st.place === "seance" ? o.home : st.place === "origine" ? dirname(o.photo) : st.place === "autre" ? other : month, s = clean(); return base && s && st.place !== "seance" ? join(base, s) : base; };
  const subRow = h("label.field", h("span", "Sous-dossier"), sub);
  const place = () => { const d = to(); path.textContent = d ? d + (st.place === "origine" && o.n > 1 ? " (chaque photo dans son propre dossier)" : "") : (st.place === "autre" ? "Choisissez un dossier." : "…"); go.disabled = !d; subRow.style.display = st.place === "seance" ? "none" : ""; };
  const where = h("select", { onchange: async () => {
    if (where.value === "autre") { const d = await pickFolder("Exporter vers…", other || month); if (d) other = d; else if (!other) { where.value = st.place; return; } }
    if ((where.value === "origine") !== (st.place === "origine")) sub.value = where.value === "origine" ? "" : shoot;
    st.place = where.value as typeof st.place; place();
  } }, ...[...(noMonth ? [] : [["mois", `Dossier du mois (${MONTHS[now.getMonth()]} ${now.getFullYear()})`]]), ...(o.project || named ? [["seance", named ? "Avec ses retouches (JPEG du shooting)" : "Dossier de la séance"]] : []), ["origine", o.n > 1 ? "Dossier d'origine de chaque photo" : "Dossier d'origine de la photo"], ["autre", "Autre dossier…"]].map(([v, t]) => h("option", { value: v }, t))) as HTMLSelectElement;
  // « Autre dossier » se choisit à chaque fois ; sans séance suivie, le mois.
  if (named && st.place !== "origine") st.place = "seance"; else if (st.place === "autre" || (st.place === "seance" && !o.project)) st.place = "mois"; if (noMonth && st.place === "mois") st.place = o.project ? "seance" : "origine"; if (st.place === "origine") sub.value = ""; where.value = st.place; place();
  api.exportsMonth(o.photo, now.getFullYear(), now.getMonth() + 1).then((d) => { month = d; place(); }, (e) => { path.textContent = "Dossier introuvable : " + e; });

  // ---------- taille, qualité, filigrane ----------
  const size = h("select", { onchange: () => { st.maxEdge = +size.value || null; draw(); } }, ...[["", "Taille d'origine"], ["4096", "4096 px"], ["3000", "3000 px"], ["2048", "2048 px (réseaux sociaux)"], ["1600", "1600 px"], ["1080", "1080 px"]].map(([v, t]) => h("option", { value: v, selected: String(st.maxEdge ?? "") === v }, t))) as HTMLSelectElement;
  const val = h("span.val", String(st.quality)), q = h("input", { type: "range", min: 40, max: 100, value: st.quality, oninput: () => { st.quality = +q.value; val.textContent = q.value; draw(); } }) as HTMLInputElement;
  const box = watermarkBox(settings.watermark, st.mark, draw); box.show(st.wm);
  // ---------- pour où : réglages tout prêts, cadrage, conseils ----------
  const cells = TO.map((d) => h("button" + (d.id === st.to ? ".on" : ""), { onclick: () => { st.to = d.id; pos = null; pick(); draw(); } }, d.name, h("small", d.sub)));
  const fits = ([["fill", "Remplir (recadrée)"], ["blur", "Entière, fond flou"], ["white", "Marges blanches"], ["black", "Marges noires"]] as const).map(([v, t]) => h("button.small", { onclick: () => { st.fit = v; pick(); draw(); } }, t));
  const at = h("input", { type: "range", min: 0, max: 100, value: 50, title: "Position du cadrage", oninput: () => { pos = +at.value / 100; pick(); draw(); } }) as HTMLInputElement;
  const auto = h("button.small", { title: "Le cadrage suit les visages, photo par photo", onclick: () => { pos = null; pick(); draw(); } }, "Auto (visages)");
  const cut = h("div.field", h("span", "Cadrage"), h("div.seg-row", ...fits), h("div.seg-row.at", auto, at)), tips = h("ul.tips"), manual = h("div.grid2", h("label.field", h("span", "Taille"), size), h("label.field", h("span", "Qualité JPEG ", val), q));
  const pick = () => {
    const d = dest(); cells.forEach((c, i) => c.classList.toggle("on", TO[i] === d)); fits.forEach((b, i) => b.classList.toggle("on", ["fill", "blur", "white", "black"][i] === st.fit)); auto.classList.toggle("on", pos === null); if (pos === null) at.value = "50";
    cut.style.display = d.w ? "" : "none"; (cut.lastElementChild as HTMLElement).style.display = st.fit === "fill" ? "" : "none"; manual.style.display = d.id === "libre" ? "" : "none";
    tips.replaceChildren(...d.tips.map((t) => h("li", t))); tips.style.display = d.tips.length ? "" : "none";
  };
  pick();
  m.body.append(h("div.export-grid.look-exp",
    h("div", h("div.wm-preview", img), note, tips),
    h("div.export-form",
      h("div.field", h("span", "Pour où ?"), h("div.dests", ...cells)), cut,
      h("div.field", h("span", "Où"), where, path), subRow,
      manual,
      h("label.check", h("input", { type: "checkbox", checked: st.wm, onchange: (e: Event) => { st.wm = (e.target as HTMLInputElement).checked; box.show(st.wm); draw(); } }), "Filigrane"), box.el)));
  m.foot.append(h("button", { title: "TIFF 16 bits, LUT, DaVinci Resolve…", onclick: () => { saveSettings(); m.close(); o.other(); } }, "TIFF, LUT…"), h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), go);
  draw();
}
export const exportedWords = (n: number, dir: string) => `${plural(n, "photo exportée", "photos exportées")} dans « ${dir.split(/[\\/]/).slice(-2).join(" › ")} ».`;
