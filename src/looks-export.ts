// « Exporter… » dans Looks : des JPEG prêts à partir (taille, filigrane), dans le dossier du mois des photos retouchées.
import { livePreview } from "./live-preview";
import { api, dirname, join, pickFolder } from "./api";
import { looksFinish } from "./looks";
import { h, isExportFolder, isExportsPlace, modal, MONTHS, plural, saveSettings, settings } from "./ui";
import { watermarkBox } from "./watermark-box";

/** `dir` vide : dans le dossier d'origine de chaque photo, ou son sous-dossier `sub`. */
export interface LookExport { dir: string; sub: string; maxEdge: number | null; quality: number; watermark: ReturnType<typeof markOf> }
/** Rien ne change après le calcul de Looks : ses octets partent tels quels, à la qualité demandée. Sinon il rend au mieux, et la qualité est appliquée une seule fois, à la fin. */
export const lookQuality = (o: Pick<LookExport, "maxEdge" | "quality" | "watermark">) => (o.maxEdge || o.watermark ? 98 : o.quality);
const markOf = (on: boolean) => { const w = settings.watermark, m = settings.lookExport.mark; return on ? { ...w, text: w.text || "©", ...m } : null; };

/** `home` : dossier à part de la séance ; `photo` : la photo ouverte ; `render` : son JPEG par Looks ; `project` : elle est d'une séance suivie. */
export function openLookExport(o: { n: number; photo: string; home: string; project: boolean; render: (quality: number) => Promise<Uint8Array>; other: () => void; go: (r: LookExport) => void }) {
  const st = settings.lookExport, m = modal(o.n > 1 ? `Exporter ${o.n} photos` : "Exporter la photo", { wide: true, onClose: () => live.stop() });
  const now = new Date(), last = o.home.split(/[\\/]/).pop()!;
  // Photo déjà dans « PHOTOS RETOUCHEES › 2026 › Décembre › Stella » : ses exports restent avec elle.
  const shoot = o.project || (isExportsPlace(o.home) && !isExportFolder(last) && !/^\d{1,4}( - .*)?$/.test(last) && !MONTHS.some((x) => x.toLowerCase() === last.toLowerCase())) ? last : "";
  let month = "", other = "", small: Promise<Uint8Array> | null = null;

  // ---------- aperçu : la vraie photo avec son look, réduite et signée par le moteur ----------
  const img = h("img", { alt: "" }) as HTMLImageElement, note = h("p.muted.small", "Calcul de l'aperçu…");
  const live = livePreview(img, async () => {
    const base = await (small ??= o.render(98).then(async (b) => new Uint8Array(await looksFinish(b, { maxEdge: 2048, quality: 96, watermark: null }))));
    return looksFinish(base, { maxEdge: Math.min(st.maxEdge ?? 2048, 2048), quality: st.quality, watermark: markOf(st.wm) });
  }, (err) => { if (err) small = null; note.textContent = err ? "Aperçu impossible : " + String(err).replace(/^Error: /, "") : o.n > 1 ? "La photo ouverte, telle qu'elle sera exportée ; les autres suivent les mêmes réglages." : "La photo telle qu'elle sera exportée."; });
  const draw = () => void live.draw();

  // ---------- où ----------
  const path = h("div.path"), sub = h("input", { type: "text", value: shoot, placeholder: "Aucun : directement dans le dossier", oninput: () => place() }) as HTMLInputElement;
  const go = h("button.primary", { onclick: () => { saveSettings(); m.close(); o.go({ dir: st.place === "origine" ? "" : to(), sub: clean(), maxEdge: st.maxEdge, quality: st.quality, watermark: markOf(st.wm) }); } }, o.n > 1 ? `Exporter ${o.n} photos` : "Exporter") as HTMLButtonElement;
  const clean = () => sub.value.replace(/[\\/:*?"<>|]/g, " ").trim();
  const to = () => { const base = st.place === "seance" ? o.home : st.place === "origine" ? dirname(o.photo) : st.place === "autre" ? other : month, s = clean(); return base && s && st.place !== "seance" ? join(base, s) : base; };
  const subRow = h("label.field", h("span", "Sous-dossier"), sub);
  const place = () => { const d = to(); path.textContent = d ? d + (st.place === "origine" && o.n > 1 ? " (chaque photo dans son propre dossier)" : "") : (st.place === "autre" ? "Choisissez un dossier." : "…"); go.disabled = !d; subRow.style.display = st.place === "seance" ? "none" : ""; };
  const where = h("select", { onchange: async () => {
    if (where.value === "autre") { const d = await pickFolder("Exporter vers…", other || month); if (d) other = d; else if (!other) { where.value = st.place; return; } }
    if ((where.value === "origine") !== (st.place === "origine")) sub.value = where.value === "origine" ? "" : shoot;
    st.place = where.value as typeof st.place; place();
  } }, ...[["mois", `Dossier du mois (${MONTHS[now.getMonth()]} ${now.getFullYear()})`], ...(o.project ? [["seance", "Dossier de la séance"]] : []), ["origine", o.n > 1 ? "Dossier d'origine de chaque photo" : "Dossier d'origine de la photo"], ["autre", "Autre dossier…"]].map(([v, t]) => h("option", { value: v }, t))) as HTMLSelectElement;
  // « Autre dossier » se choisit à chaque fois ; sans séance suivie, le mois.
  if (st.place === "autre" || (st.place === "seance" && !o.project)) st.place = "mois"; if (st.place === "origine") sub.value = ""; where.value = st.place; place();
  api.exportsMonth(o.photo, now.getFullYear(), now.getMonth() + 1).then((d) => { month = d; place(); }, (e) => { path.textContent = "Dossier introuvable : " + e; });

  // ---------- taille, qualité, filigrane ----------
  const size = h("select", { onchange: () => { st.maxEdge = +size.value || null; draw(); } }, ...[["", "Taille d'origine"], ["4096", "4096 px"], ["3000", "3000 px"], ["2048", "2048 px (réseaux sociaux)"], ["1600", "1600 px"], ["1080", "1080 px"]].map(([v, t]) => h("option", { value: v, selected: String(st.maxEdge ?? "") === v }, t))) as HTMLSelectElement;
  const val = h("span.val", String(st.quality)), q = h("input", { type: "range", min: 40, max: 100, value: st.quality, oninput: () => { st.quality = +q.value; val.textContent = q.value; draw(); } }) as HTMLInputElement;
  const box = watermarkBox(settings.watermark, st.mark, draw); box.show(st.wm);
  m.body.append(h("div.export-grid.look-exp",
    h("div", h("div.wm-preview", img), note),
    h("div.export-form",
      h("div.field", h("span", "Où"), where, path), subRow,
      h("div.grid2", h("label.field", h("span", "Taille"), size), h("label.field", h("span", "Qualité JPEG ", val), q)),
      h("label.check", h("input", { type: "checkbox", checked: st.wm, onchange: (e: Event) => { st.wm = (e.target as HTMLInputElement).checked; box.show(st.wm); draw(); } }), "Filigrane"), box.el)));
  m.foot.append(h("button", { title: "TIFF 16 bits, LUT, DaVinci Resolve…", onclick: () => { saveSettings(); m.close(); o.other(); } }, "TIFF, LUT…"), h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), go);
  draw();
}
export const exportedWords = (n: number, dir: string) => `${plural(n, "photo exportée", "photos exportées")} dans « ${dir.split(/[\\/]/).slice(-2).join(" › ")} ».`;
