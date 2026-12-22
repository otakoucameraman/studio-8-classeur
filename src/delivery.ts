// Contrôle de la livraison : les photos retouchées (dossier à part, PHOTOS RETOUCHEES) comparées à la
// sélection du client.
import { api, copyText, DeliveryCheck, pickFolder, reveal } from "./api";
import { h, modal, plural, toast } from "./ui";

export async function deliveryDialog(project: string, title: string, onDelivered?: () => void) {
  const m = modal("Vérifier la livraison · " + title, { wide: true });
  let sel: string | null = null, dlv: string | null = null;

  const run = async () => {
    m.body.replaceChildren(h("p.muted", "Comparaison en cours…"));
    m.foot.replaceChildren();
    let r: DeliveryCheck;
    try { r = await api.checkDelivery(project, sel, dlv); } catch (e) { m.body.replaceChildren(h("p.err-text", String(e))); return; }
    sel = r.selection_dir; dlv = r.delivery_dir;
    const pick = (which: "sel" | "dlv") => async () => {
      const p = await pickFolder(which === "sel" ? "Dossier de la sélection du client" : "Dossier des photos retouchées");
      if (!p) return;
      if (which === "sel") sel = p; else dlv = p;
      run();
    };
    const where = (label: string, p: string | null, which: "sel" | "dlv") => h("div.row",
      h("span.small.muted", { style: "min-width:120px" }, label),
      p ? h("span.path.grow", p) : h("span.warn-text.grow", which === "sel" ? "Pas encore de dossier Sélection dans le projet" : "Pas encore de photos retouchées pour ce projet"),
      h("button.small", { onclick: pick(which) }, "Changer…"),
      p ? h("button.small", { title: "Ouvrir le dossier", onclick: () => reveal(p) }, "⧉") : null);

    const allGood = !!(sel && dlv) && !r.missing.length && !r.extra.length && !r.duplicates.length && r.selected > 0;
    const list = (cls: string, head: string, help: string, names: string[]) => names.length ? h("div.card." + cls,
      h("div.strong", head), h("div.small.muted", help),
      h("div.namelist", ...names.slice(0, 300).map((n) => h("span", n))),
      names.length > 300 ? h("div.small.muted", `… et ${names.length - 300} autres`) : null) : null;

    m.body.replaceChildren(
      where("Sélection", sel, "sel"),
      where("Photos retouchées", dlv, "dlv"),
      h("div.dlv-sum",
        h("div.dlv-num", h("b", String(r.selected)), h("span", "choisies")),
        h("div.dlv-num", h("b", String(r.delivered)), h("span", "livrées")),
        h("div.dlv-num.ok", h("b", String(r.ok.length)), h("span", "bonnes")),
        h("div.dlv-num" + (r.missing.length ? ".bad" : ""), h("b", String(r.missing.length)), h("span", "manquantes")),
        h("div.dlv-num" + (r.extra.length ? ".warn" : ""), h("b", String(r.extra.length)), h("span", "en trop")),
        h("div.dlv-num" + (r.duplicates.length ? ".warn" : ""), h("b", String(r.duplicates.length)), h("span", "doublons"))),
      allGood ? h("div.ok-box", "✓ Tout est bon : chaque photo choisie a été livrée, rien en trop, aucun doublon.") : null,
      list("bad", "Choisies mais pas livrées", "Le client les a choisies, elles ne sont pas dans le dossier des photos retouchées.", r.missing),
      list("warn", "Livrées mais hors sélection", "Elles sont avec les photos retouchées sans avoir été choisies.", r.extra),
      r.duplicates.length ? h("div.card.warn", h("div.strong", "Doublons"), h("div.small.muted", "Une même photo livrée plusieurs fois."),
        ...r.duplicates.map(([k, v]) => h("div.small", h("b", k), " → ", v.join(", ")))) : null,
      h("p.small.muted", "La comparaison se fait sur le nom des fichiers, sans l'extension : DSC_0012.CR3 choisie = DSC_0012.jpg livrée, et « Awa - DSC_0012.jpg » aussi."),
    );
    const report = () => [
      `Livraison ${title}`, `Choisies : ${r.selected} · Livrées : ${r.delivered}`,
      r.missing.length ? `Manquantes (${r.missing.length}) : ${r.missing.join(", ")}` : "Manquantes : aucune",
      r.extra.length ? `En trop (${r.extra.length}) : ${r.extra.join(", ")}` : "En trop : aucune",
      r.duplicates.length ? `Doublons : ${r.duplicates.map(([k, v]) => `${k} (${v.join(", ")})`).join(" ; ")}` : "Doublons : aucun",
    ].join("\n");
    m.foot.append(
      h("button", { onclick: () => { copyText(report()); toast("Rapport copié", "ok"); } }, "Copier le rapport"),
      h("button", { onclick: run }, "Recomparer"),
      h("div.grow"),
      allGood && onDelivered ? h("button.primary", { onclick: () => { m.close(); onDelivered(); } }, "Marquer le projet comme livré") : null,
      h("button", { onclick: () => m.close() }, "Fermer"));
  };
  run();
}

/** Ligne courte pour une carte : « 32/40 livrées ». */
export function deliveryChip(r: DeliveryCheck): string {
  if (!r.selected) return r.delivered ? plural(r.delivered, "photo") + " livrée(s)" : "";
  return `${r.ok.length}/${r.selected} livrées` + (r.missing.length || r.extra.length ? " · à vérifier" : "");
}
