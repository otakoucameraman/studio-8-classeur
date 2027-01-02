// « Réunir par personne » : les shootings où l'on voit le même visage, rangés dans des dossiers différents,
// rejoignent un seul dossier à son nom. Rien ne bouge avant que la liste (d'où → où) soit vue et cochée.
import { api, fileUrl, ReunirPerson, ReunirPlan, ReunirRow } from "./api";
import { diskUndo } from "./diskorg";
import { runJob } from "./jobs";
import { whoKnown } from "./people";
import { failedList, rekeyFolders, screens } from "./retouches";
import { fmtDate, h, modal, plural, toast } from "./ui";

type Cat = "client" | "perso";
interface Card { p: ReunirPerson; cat: Cat; on: Set<string>; plan: ReunirPlan | null; error: string; other: boolean; turn: number; el: HTMLElement }
const nice = (rel: string) => rel.split("/").map((x) => x.trim()).join(" › ");
const day = (d: string) => { const t = Date.parse(d + "T12:00:00"); return isNaN(t) ? "" : fmtDate(t); };

/** `changed` : des visages ont reçu un nom, ou des dossiers ont bougé. */
export async function openReunir(changed: () => void, scan: () => void) {
  const m = modal("Réunir par personne", { wide: true });
  const go = h("button.primary", { disabled: true }, "Déplacer") as HTMLButtonElement;
  const close = h("button", { onclick: () => m.close() }, "Fermer");
  let cards: Card[] = [];

  const count = () => cards.reduce((n, c) => n + (c.plan?.moves.length ?? 0), 0);
  const foot = () => { const n = count(); go.disabled = !n || cards.some((c) => c.on.size > 0 && !c.plan && !c.error); go.textContent = n ? `Déplacer ${plural(n, "dossier")}` : "Déplacer"; };

  /** Demande au moteur où irait chaque ligne cochée, et le montre. */
  const replan = async (c: Card) => {
    const turn = ++c.turn;
    c.plan = null; c.error = "";
    if (!c.p.name || !c.on.size) { draw(c); foot(); return; }
    foot();
    try {
      const pl = await api.reunirPlan(c.p.root, c.p.id, c.p.name, c.cat, c.p.rows.filter((r) => c.on.has(r.rel)).map((r) => r.rel));
      if (turn !== c.turn) return;
      // Ce dossier est peut-être à une autre personne du même nom : on prévient, et c'est au photographe de cocher.
      if (pl.other && !c.other) { c.other = true; c.on.clear(); } else { c.other = pl.other; c.plan = pl; }
    } catch (e) { if (turn !== c.turn) return; c.error = String(e); }
    draw(c); foot();
  };

  const row = (c: Card, r: ReunirRow) => {
    const on = c.on.has(r.rel), mv = c.plan?.moves.find((x) => x.from === r.rel), stays = c.plan?.stay.includes(r.rel);
    const k = c.plan?.moves.findIndex((x) => x.from === r.rel) ?? -1, next = c.plan?.moves[k + 1];
    // Les vidéos du même jour suivent leur shooting, juste après lui dans la liste du moteur.
    const video = mv && next && !c.p.rows.some((x) => x.rel === next.from) ? next : null;
    return h("label.reu-row" + (on ? ".on" : ""),
      h("input", { type: "checkbox", checked: on, disabled: !c.p.name, onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) c.on.add(r.rel); else c.on.delete(r.rel); void replan(c); } }),
      h("img", { src: r.cover ? fileUrl("thumb", r.cover) : "", alt: "", loading: "lazy" }),
      h("div.grow",
        h("div", h("span", nice(r.rel)), on && mv ? h("strong.reu-to", " → ", nice(mv.to)) : stays ? h("span.muted", " · y est déjà") : on ? null : h("span.muted", " · ne bouge pas")),
        video ? h("div.small", "avec ses vidéos : ", nice(video.from), h("strong.reu-to", " → ", nice(video.to))) : null,
        h("div.small.muted", [day(r.date), plural(r.photos, "photo de cette personne", "photos de cette personne")].filter(Boolean).join(" · ")),
        r.why ? h("div.small.reu-doubt", "Je ne suis pas sûr. ", r.why) : null));
  };

  const draw = (c: Card) => {
    const face = h("img.reu-face", { src: c.p.face ?? "", alt: c.p.name ?? "", draggable: false });
    const input = h("input", { type: "text", placeholder: "Qui est-ce ?", value: c.p.hint ?? "", list: "who-known", spellcheck: false }) as HTMLInputElement;
    const keep = async () => {
      const n = input.value.trim();
      if (!n) { input.focus(); return; }
      // Un nom déjà connu réunit les deux visages : on relit tout.
      try { await api.peopleName("p", [c.p.id], n); changed(); await load(); } catch (e) { toast(String(e), "err", 8000); }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") void keep(); });
    c.el.replaceChildren(
      h("div.reu-head", face,
        c.p.name
          ? h("div.grow", h("strong", c.p.name), h("div.small.muted", `${plural(c.p.rows.length, "shooting")} sur ${c.p.drive}`, c.plan ? ` · son dossier : ${nice(c.plan.folder)}${c.plan.exists ? "" : " (nouveau)"}` : ""))
          : h("div.grow", h("div", "Qui est-ce ? Écrivez son nom, puis je prépare son dossier."), h("div.row", input, h("button.primary.small", { onclick: () => void keep() }, "C'est elle ou lui"))),
        c.p.name ? h("div.seg", ...(["client", "perso"] as const).map((k) => h("button.small" + (c.cat === k ? ".on" : ""), { onclick: () => { if (c.cat !== k) { c.cat = k; void replan(c); } } }, k === "client" ? "Client" : "Modèle"))) : null),
      ...(c.other ? [h("p.small.reu-doubt", `Le dossier de ${c.p.name} contient surtout les photos d'une autre personne. Est-ce bien la même ? Cochez seulement si oui.`)] : []),
      ...(c.error ? [h("p.small.err-text", c.error)] : []),
      ...c.p.rows.map((r) => row(c, r)));
  };

  const load = async () => {
    const r = await api.reunirFind();
    const old = new Map(cards.map((c) => [c.p.root + c.p.id, c]));
    cards = r.persons.map((p) => {
      const was = old.get(p.root + p.id), named = was?.p.name && p.rows.length === was.p.rows.length;
      // Décoché quand je ne suis pas sûr, ou quand je ne sais pas encore qui c'est.
      return { p, cat: was?.cat ?? p.category, on: named ? was!.on : new Set(p.name ? p.rows.filter((x) => !x.why).map((x) => x.rel) : []), plan: null, error: "", other: !!named && was!.other, turn: 0, el: h("section.reu-card") };
    });
    const loose = r.loose ? h("p.small.muted", `${plural(r.loose, "shooting n'est pas encore rangé", "shootings ne sont pas encore rangés")} au nom d'une personne : clic droit sur le disque, puis « Ranger tout le disque ».`) : null;
    if (!cards.length) {
      m.body.replaceChildren(...[
        h("p", r.photos ? "Rien à réunir : chaque personne que je connais a déjà un seul dossier sur chaque disque." : "Je n'ai pas encore regardé vos photos."),
        h("p.small.muted", "Je compare seulement les shootings que j'ai déjà regardés. Tout se passe sur cet ordinateur."), loose,
        h("button", { onclick: () => { m.close(); scan(); } }, "Chercher sur mes disques…")].filter((x): x is HTMLElement => !!x));
    } else {
      m.body.replaceChildren(...[whoKnown(),
        h("p.small.muted", "Le même visage, dans plusieurs dossiers. Regardez la liste, décochez ce qui est faux. Rien ne bouge avant votre clic, et tout peut s'annuler."), loose,
        ...cards.map((c) => c.el),
        h("p.small.muted", "Étoiles, réglages Capture One, fiches et liens suivent le dossier. Si vous utilisez un catalogue Capture One ou Lightroom, il faudra lui montrer la nouvelle place.")].filter((x): x is HTMLElement => !!x));
    }
    cards.forEach(draw);
    await Promise.all(cards.map(replan));
  };

  go.addEventListener("click", async () => {
    const roots = [...new Set(cards.map((c) => c.p.root))];
    const sets = roots.map((root) => ({ root, sets: cards.filter((c) => c.p.root === root && c.plan?.moves.length).map((c) => ({ name: c.p.name!, category: c.cat, moves: c.plan!.moves })) })).filter((x) => x.sets.length);
    go.disabled = true; close.setAttribute("disabled", "");
    m.body.replaceChildren(h("div.loading", h("div.spinner"), "Je déplace les dossiers… Ne débranchez pas le disque."));
    const moves: [string, string][] = [], failed: [string, string][] = [], back: string[] = [];
    for (const x of sets) try {
      const r = await runJob("Réunir par personne", (job) => api.reunirApply(x.root, x.sets, job), (y) => plural(y.done, "dossier déplacé", "dossiers déplacés"));
      moves.push(...r.moves); failed.push(...r.failed.map(([p, why]): [string, string] => [nice(p), why]));
      if (r.done) back.push(x.root);
    } catch (e) { failed.push([x.root, String(e)]); }
    await follow(moves);
    close.removeAttribute("disabled");
    const undo = h("button", { onclick: async () => {
      undo.setAttribute("disabled", "");
      for (const root of [...back]) try {
        const u = await diskUndo(root);
        await follow(u.moves);
        if (u.failed.length) { toast(`${plural(u.failed.length, "dossier n'a pas pu revenir", "dossiers n'ont pas pu revenir")} : ${u.failed[0][1]}`, "err", 9000); undo.removeAttribute("disabled"); return; }
        back.splice(back.indexOf(root), 1);
      } catch (e) { toast("Annulation incomplète : " + e, "err", 9000); undo.removeAttribute("disabled"); return; }
      toast("Tout est revenu à sa place.", "ok"); m.close();
    } }, "Tout remettre comme avant");
    m.body.replaceChildren(
      h("h3", failed.length && !moves.length ? "Rien n'a bougé" : `${plural(moves.length, "dossier réuni", "dossiers réunis")}`),
      ...moves.map(([, to]) => h("div.small", "✓ ", to)),
      ...(failed.length ? [h("p.small", "Ceux-ci sont restés à leur place :"), failedList(failed)] : []),
      ...(back.length ? [h("p.small.muted", "Plus tard aussi, vous pourrez annuler : clic droit sur le disque, puis « Annuler seulement le dernier rangement » (ou « Revenir au disque d'origine »).")] : []));
    go.remove();
    if (back.length) m.foot.prepend(undo);
  });
  const follow = async (moves: [string, string][]) => {
    if (!moves.length) return;
    rekeyFolders(moves); changed();
    await screens.refresh(moves.flat().map((p) => p.replace(/[\\/][^\\/]+$/, "")));
  };

  m.foot.append(h("div.grow"), close, go);
  m.body.append(h("div.loading", h("div.spinner"), "Je compare les visages…"));
  try { await load(); } catch (e) { m.body.replaceChildren(h("p.err-text", String(e))); }
}
