// « Tri complet » : une seule fenêtre pour mettre les photos dans l'ordre, n'en montrer qu'une partie,
// trouver les ratées et les ranger en dossiers. Partagée par Trier et la Bibliothèque.
import { api, dirname, join, pickFolder } from "./api";
import { cleanName } from "./diskorg";
import { Crit, CRIT, dayOf, facetKeys, fold, Host, openAdvanced, Photo, quality, qualityKey, rateBar, Sort, SORTS, valueLabel } from "./filters";
import { runJob } from "./jobs";
import { rekeyFolders, screens } from "./retouches";
import { qualityAnalyze, qualityCancel } from "./review";
import { h, modal, onNamedDisk, plural, saveSettings, settings, toast } from "./ui";

export interface TriHost<T extends Photo> extends Host<T> {
  sort: Sort;
  /** Ce que l'écran affiche, et ce qui y est choisi. */
  view(): T[];
  chosen(): T[];
  folder(): string | null;
  /** Recherche par nom et sous-dossiers, propres à chaque écran. */
  text: { get(): string; set(v: string): void };
  deep: { get(): boolean; set(v: boolean): void };
  /** Remet aussi à zéro les filtres propres à l'écran. */
  reset(): void;
}
/** La fenêtre ouverte se remet à jour quand l'écran change derrière elle (infos lues, photos arrivées). */
export const triVif: { paint: (() => void) | null } = { paint: null };

// ---------- l'ordre ----------

const ORDRES: [string, string[]][] = [
  ["Le plus utile", ["name", "date", "rating", "label", "size", "mtime"]],
  ["Qui et où", ["person", "place", "keyword", "folder"]],
  ["Le fichier", ["kind", "ext", "orientation", "width", "height", "sharp"]],
  ["L'appareil", ["camera", "make", "lens"]],
  ["Les réglages", ["iso", "aperture", "shutter", "focal", "bias", "program", "flash", "wb"]],
  ["Le client et la retouche", ["picked", "love", "adjusted", "processed"]],
];
const nom = (k: string) => SORTS.find(([v]) => v === k)?.[1] ?? k;
/** Le sens, dans les mots de chaque critère : [croissant, décroissant]. */
function sens(k: string): [string, string] {
  const c = CRIT.get(k);
  if (k === "date" || k === "mtime") return ["Les plus anciennes d'abord", "Les plus récentes d'abord"];
  if (k === "rating") return ["Les moins étoilées d'abord", "Les plus étoilées d'abord"];
  if (k === "sharp") return ["Les plus floues d'abord", "Les plus nettes d'abord"];
  if (k === "label") return ["Du rouge au violet", "Du violet au rouge"];
  if (k === "aperture") return ["Les plus ouvertes d'abord", "Les plus fermées d'abord"];
  if (k === "shutter") return ["Les plus rapides d'abord", "Les plus lentes d'abord"];
  if (c?.type === "bool") return ["Oui à la fin", "Oui d'abord"];
  return c?.num ? ["Du plus petit au plus grand", "Du plus grand au plus petit"] : ["De A à Z", "De Z à A"];
}
const naturel = (k: string) => (k === "rating" || k === "sharp" || CRIT.get(k)?.type === "bool" ? -1 : 1);

// ---------- les rubriques ----------

const VOIR: { id: string; titre: string; dit: string; keys: string[] }[] = [
  { id: "notes", titre: "Étoiles et couleurs", dit: "Ce que vous avez noté.", keys: ["rating", "label"] },
  { id: "date", titre: "Date et heure", dit: "Le jour et le moment où la photo a été prise.", keys: ["date", "moment"] },
  { id: "qui", titre: "Personnes et lieux", dit: "Les visages, décors et mots-clés déjà reconnus.", keys: ["person", "place", "keyword", "folder"] },
  { id: "fichier", titre: "Fichier", dit: "Photo ou vidéo, format, sens, taille.", keys: ["kind", "ext", "orientation", "size", "width", "height"] },
  { id: "appareil", titre: "Appareil et objectif", dit: "Le matériel utilisé.", keys: ["camera", "make", "lens", "serial", "owner"] },
  { id: "reglages", titre: "Réglages de prise de vue", dit: "ISO, ouverture, vitesse, focale, flash…", keys: ["iso", "aperture", "shutter", "focal", "bias", "program", "mode", "metering", "flash", "wb", "gps"] },
  { id: "client", titre: "Client et retouche", dit: "Ce que le client a choisi, ce qui est retouché ou exporté.", keys: ["picked", "love", "note", "adjusted", "processed"] },
  { id: "ratees", titre: "Netteté et ratées", dit: "Floues, trop claires, trop sombres, presque pareilles.", keys: ["flaw", "sharp"] },
];
/** Trop de valeurs différentes pour des boutons : seulement « de … à … ». */
const MESURES = ["size", "width", "height", "sharp"], DEUX = [...MESURES, "date", "iso", "aperture", "shutter", "focal", "bias"];

// ---------- ranger en dossiers ----------

type Nommer = (x: Photo, s: ReturnType<Host<Photo>["shot"]>) => string | null;
const DOSSIERS: [string, string, Nommer][] = [
  ["day", "Jour", (x, s) => dayOf(x, s)],
  ["month", "Mois", (x, s) => dayOf(x, s).slice(0, 7)],
  ["year", "Année", (x, s) => dayOf(x, s).slice(0, 4)],
  ["moment", "Moment de la journée", (x, s) => CRIT.get("moment")!.text!(x, s) ?? null],
  ["person", "Personne", (x) => { const l = (x.people ?? []).map((p) => valueLabel(CRIT.get("person")!, p)); return l.length > 1 ? "Plusieurs personnes" : l[0] ?? null; }],
  ["place", "Décor", (x) => (x.place ? valueLabel(CRIT.get("place")!, x.place) : null)],
  ["rating", "Étoiles", (x) => (x.rating < 0 ? "Rejetées" : x.rating ? plural(x.rating, "étoile") : "Sans étoile")],
  ["label", "Couleur", (x) => (x.label ? settings.labels[x.label].name : "Sans couleur")],
  ["kind", "Photos et vidéos", (x) => (x.kind === "video" ? "VIDEOS" : "PHOTOS")],
  ["ext", "Format", (x) => x.ext.toUpperCase() || null],
  ["orientation", "Orientation", (x, s) => CRIT.get("orientation")!.text!(x, s) ?? null],
  ["camera", "Appareil", (_, s) => s?.camera ?? null],
  ["lens", "Objectif", (_, s) => s?.lens ?? null],
  ["iso", "ISO", (_, s) => (s?.iso ? "ISO " + s.iso : null)],
  ["focal", "Focale", (_, s) => (s?.focal ? Math.round(s.focal) + " mm" : null)],
  ["flaw", "Nettes et ratées", (x) => { const f = quality.get(qualityKey(x))?.flaws; return f ? (f.includes("flou") ? "Floues" : f.includes("surexposee") ? "Trop claires" : f.includes("sousexposee") ? "Trop sombres" : f.includes("doublon") ? "Presque pareilles" : "Bonnes") : null; }],
  ["picked", "Choix du client", (x) => (x.picked ? "Choisies par le client" : "Pas choisies")],
  ["adjusted", "Retouche", (x) => (x.c1 ? "Retouchées" : x.c1Lu || x.kind === "video" ? "Pas retouchées" : null)],
];
const DATES = ["day", "month", "year"];
const nommer = new Map(DOSSIERS.map(([k, , f]) => [k, f]));

export interface Plan<T> { to: [string, T[]][]; rest: T[] }
/** Où irait chaque photo. Sans l'information demandée, elle reste où elle est. */
export function planFolders<T extends Photo>(list: T[], levels: string[], base: string, shot: Host<T>["shot"]): Plan<T> {
  const m = new Map<string, T[]>(), names = new Map<string, string>(), rest: T[] = [];
  for (const x of list) {
    const parts = levels.map((k) => cleanName(nommer.get(k)!(x, shot(x)) ?? ""));
    if (parts.some((p) => !p)) { rest.push(x); continue; }
    // « Awa » et « AWA » sont le même dossier sur Mac et Windows.
    const id = fold(parts.join("/")), dir = names.get(id) ?? join(base, ...parts);
    names.set(id, dir);
    if (dirname(x.path) !== dir) m.set(dir, [...(m.get(dir) ?? []), x]);
  }
  return { to: [...m].sort((a, b) => a[0].localeCompare(b[0], "fr", { numeric: true })), rest };
}

// ---------- la fenêtre ----------

let dernier = "ordre";

export function openTri<T extends Photo>(host: TriHost<T>) {
  const { f, sort } = host;
  let at = dernier, stop = false, job = "", fini = "";
  const levels: [string, string] = ["day", ""];
  let base = host.folder(), how: "move" | "copy" = "move";
  const grand = new Set<string>();
  const m = modal("Tri complet", { wide: true, onClose: () => { stop = true; if (job) void qualityCancel(job).catch(() => {}); triVif.paint = null; f.full = false; host.change(); } });
  m.el.classList.add("tri-modal");
  const nav = h("nav.tri-nav"), box = h("div.tri-box"), foot = h("div.tri-foot"), pool = () => host.pool().filter((x) => !x.isDir);
  m.body.append(nav, box); m.foot.append(foot);
  // change() fait redessiner l'écran, qui rappelle paint().
  const change = () => { host.change(); paint(); };
  const go = (id: string) => { at = dernier = id; paint(); box.scrollTop = 0; };

  const compte = (keys: string[]) => keys.reduce((n, k) => n + f.get(k).size + (f.between.has(k) ? 1 : 0) + (k === "rating" && f.rate ? 1 : 0), 0);
  const puce = (on: boolean, label: Node | string, go: () => void, n?: number, title = "") => h("button.tri-chip" + (on ? ".on" : ""), { title, onclick: go, "aria-pressed": String(on) }, label, n === undefined ? null : h("span.n", n.toLocaleString("fr-FR")));
  const titre = (t: string, dit: string) => [h("h2", t), h("p.muted", dit)];

  const entre = (c: Crit) => {
    const [lo, hi] = f.between.get(c.key) ?? ["", ""], date = c.type === "date";
    const champ = (v: string, ph: string) => h("input", { type: date ? "date" : "text", value: v, placeholder: ph, "aria-label": `${c.label} ${ph}` }) as HTMLInputElement;
    const a = champ(lo, "minimum"), b = champ(hi, "maximum"), set = () => { f.span(c.key, a.value, b.value); change(); };
    a.oninput = b.oninput = set;
    return h("div.tri-span", h("span", "de"), a, h("span", "à"), b, c.unit && c.key !== "aperture" ? h("span.muted", c.unit) : null,
      lo || hi ? h("button.mini", { onclick: () => { f.between.delete(c.key); change(); } }, "Effacer") : null);
  };
  const ligne = (label: string, corps: (Node | string | null)[]) => h("div.tri-line", h("div.tri-label", label), h("div.tri-vals", ...corps));

  const rubrique = (c: Crit): HTMLElement[] => {
    const count = new Map<string, number>(), list = pool();
    for (const x of list) for (const k of facetKeys(c, x, host.shot(x))) count.set(k, (count.get(k) ?? 0) + 1);
    const chips = (vals: [string, number][], id = c.key) => {
      // Un filtre actif reste visible même s'il ne trouve rien ici.
      const rows = vals, big = grand.has(id), cut = big ? rows : rows.slice(0, 24);
      return [...cut.map(([v, n]) => puce(f.get(c.key).has(v), c.key === "label" ? h("span.row", h("span.dot." + v), valueLabel(c, v)) : valueLabel(c, v), () => { f.toggle(c.key, v, true); change(); }, n)),
        rows.length > cut.length ? h("button.linkish", { onclick: () => { grand.add(id); paint(); } }, `Voir les ${rows.length - cut.length} autres`) : null];
    };
    if (c.key === "rating") return [
      ligne("Étoiles", chips(["5", "4", "3", "2", "1", "0", "-1"].map((v) => [v, count.get(v) ?? 0]))),
      ligne("À partir de", [rateBar(f, change)])];
    if (c.key === "date") {
      const by = (n: number) => { const o = new Map<string, number>(); for (const [d, k] of count) o.set(d.slice(0, n), (o.get(d.slice(0, n)) ?? 0) + k); return [...o].sort((a, b) => (a[0] < b[0] ? 1 : -1)) as [string, number][]; };
      return [ligne("Année", chips(by(4), "y")), ligne("Mois", chips(by(7), "mo")), ligne("Jour", chips(by(10), "d")), ligne("Entre deux dates", [entre(c)])];
    }
    for (const v of f.get(c.key)) if (!count.has(v)) count.set(v, 0);
    const fixe = ["label", "kind", "flaw"].includes(c.key) ? c.choices!().map(([v]) => v) : c.type === "bool" ? ["1", "0"] : null;
    const vals: [string, number][] = fixe ? fixe.map((v) => [v, count.get(v) ?? 0]) : [...count].sort((a, b) => (c.num ? +a[0] - +b[0] : valueLabel(c, a[0]).localeCompare(valueLabel(c, b[0]), "fr", { numeric: true })));
    const out: (Node | string | null)[] = MESURES.includes(c.key) ? [] : count.size ? chips(vals) : [h("span.muted", host.progress() ? "Lecture en cours…" : "Aucune information sur ces photos.")];
    if (DEUX.includes(c.key)) out.push(entre(c));
    return [ligne(c.label, out)];
  };

  // ---------- netteté ----------
  const analyse = async () => {
    const todo = pool().filter((x) => x.kind !== "video" && !quality.has(qualityKey(x)));
    if (!todo.length || job) return;
    const keys = new Map(todo.map((x) => [x.path, qualityKey(x)]));
    job = "tri-" + Date.now(); fini = `0 sur ${todo.length}`; paint();
    try {
      // Toute la série d'un coup : la netteté et les rafales se jugent entre photos voisines.
      const r = await qualityAnalyze(todo.map((x) => x.path), job, (p) => { fini = `${p.done.toLocaleString("fr-FR")} sur ${p.total.toLocaleString("fr-FR")}`; const el = box.querySelector(".tri-prog"); if (el) el.textContent = fini; });
      let bad = 0;
      for (const q of r) {
        const k = keys.get(q.path); if (!k) continue;
        if (q.erreur) { bad++; continue; }
        const flaws = [q.flou ? "flou" : "", q.surexposee ? "surexposee" : "", q.sousexposee ? "sousexposee" : "", q.doublonDe ? "doublon" : "", q.meilleureDuGroupe ? "meilleure" : ""].filter(Boolean);
        quality.set(k, { sharp: Math.round(q.sharpness), flaws: flaws.some((x) => x !== "meilleure") ? flaws : [...flaws, "bonne"] });
      }
      if (bad) toast(`${plural(bad, "photo")} impossible${bad > 1 ? "s" : ""} à lire`, "err", 6000);
    } catch (e) { if (!stop) toast("Analyse arrêtée : " + e, "err", 7000); }
    job = ""; fini = ""; if (!stop) change();
  };

  // ---------- ranger ----------
  const rangerBox = (): (Node | string | null)[] => {
    const sansDates = !base || onNamedDisk(base), dossiers = DOSSIERS.filter(([k]) => !sansDates || !DATES.includes(k));
    if (sansDates) { if (DATES.includes(levels[0])) levels[0] = "kind"; if (DATES.includes(levels[1])) levels[1] = ""; }
    const choix = host.chosen(), list = choix.length ? choix : host.view(), use = levels.filter(Boolean);
    const plan = base ? planFolders(list, use, base, host.shot) : null, total = plan?.to.reduce((n, [, l]) => n + l.length, 0) ?? 0;
    const select = (i: 0 | 1) => h("select", { "aria-label": i ? "Deuxième niveau de dossiers" : "Premier niveau de dossiers", onchange: (e: Event) => { levels[i] = (e.target as HTMLSelectElement).value; paint(); } },
      i ? h("option", { value: "", selected: !levels[1] }, "rien d'autre") : null,
      ...dossiers.filter(([k]) => !i || k !== levels[0]).map(([k, t]) => h("option", { value: k, selected: levels[i] === k }, t)));
    if (levels[1] === levels[0]) levels[1] = "";
    const lus = host.progress();
    const faire = h("button.primary", { disabled: !total || !!lus, onclick: () => void ranger(plan!) }, `${how === "move" ? "Déplacer" : "Copier"} ${plural(total, "fichier")} dans ${plural(plan?.to.length ?? 0, "dossier")}`);
    return [
      ligne("Quoi", [h("strong", choix.length ? `${plural(list.length, "fichier choisi", "fichiers choisis")}` : `${plural(list.length, "fichier affiché", "fichiers affichés")}`), h("span.muted", choix.length ? "Votre sélection." : "Tout ce que les filtres laissent voir.")]),
      ligne("Un dossier par", [select(0), h("span", "puis par"), select(1)]),
      sansDates ? h("p.muted.small", "Pas de dossiers par mois ici : la Bibliothèque a la vue « Par mois ».") : null,
      ligne("Dans", [h("span.path", base ?? "Aucun dossier choisi"), h("button.small", { onclick: async () => { const d = await pickFolder("Où créer les dossiers"); if (d) { base = d; paint(); } } }, "Changer…")]),
      ligne("Comment", [puce(how === "move", "Déplacer", () => { how = "move"; paint(); }), puce(how === "copy", "Copier (les originaux restent)", () => { how = "copy"; paint(); })]),
      lus ? h("p.muted", `Lecture des infos des photos : ${lus.done.toLocaleString("fr-FR")} sur ${lus.total.toLocaleString("fr-FR")}. Attendez la fin pour ranger.`) : null,
      h("div.tri-plan", ...(plan?.to ?? []).map(([d, l]) => h("div.frow", h("span.grow", d.slice(base!.length).replace(/^[\\/]+/, "").split(/[\\/]/).join(" › ")), h("span.n", plural(l.length, "fichier")))),
        plan && !total ? h("p.muted", list.length ? "Rien à ranger : tout est déjà à sa place, ou l'information manque." : "Aucune photo affichée.") : null),
      plan?.rest.length ? h("p.muted", `${plural(plan.rest.length, "fichier")} sans cette information ${plan.rest.length > 1 ? "restent" : "reste"} où ${plan.rest.length > 1 ? "ils sont" : "il est"}.`) : null,
      h("div.row", faire, h("span.muted.small", how === "move" ? "Rien n'est écrasé. Ctrl+Z pour tout remettre." : "Rien n'est écrasé.")),
    ];
  };
  const ranger = async (plan: Plan<T>) => {
    m.close();
    const moves: [string, string][] = [], failed: [string, string][] = []; let done = 0, arret = "";
    const from = plan.to.flatMap(([, l]) => l.map((x) => dirname(x.path)));
    try {
      await runJob(`Rangement en ${plural(plan.to.length, "dossier")}`, async (id) => {
        for (const [dir, l] of plan.to) {
          await api.makeDir(dir);
          const r = how === "move" ? await api.movePaths(l.map((x) => x.path), dir, id) : await api.copyPaths(l.map((x) => x.path), dir, id);
          moves.push(...r.moves); failed.push(...r.failed); done += r.done;
        }
      }, () => `${plural(done, "fichier")} rangé${done > 1 ? "s" : ""}`);
    } catch (e) { arret = String(e); }
    // Même arrêté au milieu, ce qui est parti peut revenir.
    if (how === "move" && moves.length) { rekeyFolders(moves); screens.moved(moves); }
    const dit = `${plural(done, "fichier")} rangé${done > 1 ? "s" : ""} en dossiers${how === "move" && moves.length ? " · Ctrl+Z pour annuler" : ""}`;
    if (arret || failed.length) toast(`${dit}. ${arret ? "Arrêté : " + arret : `${plural(failed.length, "échec")} : ${failed[0][1]}`}`, "err", 10000); else toast(dit, "ok", 5000);
    await screens.refresh([...new Set([...from, ...(base ? [base] : []), ...plan.to.map(([d]) => d)])]);
  };

  const contenu = (): (Node | string | null)[] => {
    if (at === "ordre") {
      const sens2 = (k: string, dir: number, set: (d: number) => void) => sens(k).map((t, i) => puce(dir === (i ? -1 : 1), t, () => set(i ? -1 : 1)));
      const save = () => { saveSettings(); change(); };
      return [...titre("Dans quel ordre ?", "Choisissez un critère. Les photos se rangent tout de suite derrière cette fenêtre."),
        ...ORDRES.map(([t, keys]) => ligne(t, keys.map((k) => puce(sort.key === k, nom(k), () => { sort.key = k; sort.dir = naturel(k); if (sort.key2 === k) delete sort.key2; save(); })))),
        ligne("Sens", sens2(sort.key, sort.dir, (d) => { sort.dir = d; save(); })),
        ligne("Puis, à égalité", [h("select", { "aria-label": "Deuxième critère", onchange: (e: Event) => { const k = (e.target as HTMLSelectElement).value; if (k) { sort.key2 = k; sort.dir2 = naturel(k); } else delete sort.key2; save(); } },
          h("option", { value: "", selected: !sort.key2 }, "Nom du fichier"), ...SORTS.filter(([k]) => k !== sort.key && k !== "name").map(([k, t]) => h("option", { value: k, selected: sort.key2 === k }, t))),
          ...(sort.key2 ? sens2(sort.key2, sort.dir2 ?? 1, (d) => { sort.dir2 = d; save(); }) : [])]),
        sort.key === "sharp" && !pool().some((x) => quality.has(qualityKey(x))) ? h("p", "La netteté n'est pas encore mesurée. ", h("button.linkish", { onclick: () => go("ratees") }, "La mesurer")) : null];
    }
    if (at === "dossiers") return [...titre("Ranger en dossiers", "Les photos vont dans des dossiers créés pour vous. Regardez la liste avant de lancer."), ...rangerBox()];
    const r = VOIR.find((x) => x.id === at)!;
    const out: (Node | string | null)[] = [...titre(r.titre, r.dit)];
    if (at === "ratees") {
      const photos = pool().filter((x) => x.kind !== "video"), reste = photos.filter((x) => !quality.has(qualityKey(x))).length;
      out.push(job ? h("div.row", h("strong", "Analyse en cours :"), h("span.tri-prog", fini), h("button.small", { onclick: () => void qualityCancel(job).catch(() => {}) }, "Arrêter"))
        : reste ? h("div.row", h("button.primary", { onclick: () => void analyse() }, `Analyser ${plural(reste, "photo")}`), h("span.muted.small", "Gratuit, sur votre ordinateur, sans internet. Vos photos ne changent pas.")) : h("p.muted", photos.length ? "Toutes les photos sont analysées." : "Aucune photo ici."));
      if (reste === photos.length) return out;
    }
    if (at === "fichier") {
      const s = h("input", { type: "search", value: host.text.get(), placeholder: "un mot du nom ou un mot-clé", "aria-label": "Nom du fichier", oninput: (e: Event) => { host.text.set((e.target as HTMLInputElement).value); paint(); } });
      out.push(ligne("Le nom contient", [s]));
    }
    return [...out, ...r.keys.flatMap((k) => rubrique(CRIT.get(k)!)),
      at === "notes" || at === "qui" ? h("label.check", h("input", { type: "checkbox", checked: host.deep.get(), onchange: (e: Event) => host.deep.set((e.target as HTMLInputElement).checked) }), "Chercher aussi dans les sous-dossiers") : null];
  };

  function paint() {
    const item = (id: string, t: string, n = 0) => h("button" + (at === id ? ".on" : ""), { "data-id": id, onclick: () => go(id) }, h("span.grow", t), n ? h("span.count", String(n)) : null);
    nav.replaceChildren(h("h3", "Ordre"), item("ordre", "Mettre dans l'ordre"), h("h3", "Ne montrer que"), ...VOIR.map((r) => item(r.id, r.titre, compte(r.keys))), h("h3", "Ranger"), item("dossiers", "Ranger en dossiers"));
    const n = host.found(), all = pool().length, prog = host.progress();
    foot.replaceChildren(...[
      h("strong", n === all ? plural(all, "fichier") : `${n.toLocaleString("fr-FR")} sur ${plural(all, "fichier")}`), prog ? h("span.muted", `Lecture des infos ${prog.done.toLocaleString("fr-FR")}/${prog.total.toLocaleString("fr-FR")}`) : null,
      f.facets.size > 1 ? h("label.check", h("input", { type: "checkbox", checked: !f.all, onchange: (e: Event) => { f.all = !(e.target as HTMLInputElement).checked; change(); } }), "Une seule condition suffit") : null,
      h("div.grow"), h("button", { title: "Composer des règles : étoiles et ISO et objectif…, et les garder sous un nom", onclick: () => { m.close(); openAdvanced(host); } }, "Recherche avancée…"),
      h("button", { onclick: () => { f.clear(); host.reset(); Object.assign(sort, { key: "name", dir: 1 }); delete sort.key2; saveSettings(); change(); } }, "Tout remettre à zéro"),
      h("button.primary", { onclick: () => m.close() }, "Voir les photos")].filter((x): x is HTMLElement => !!x));
    // On n'efface pas un champ pendant qu'on y écrit.
    const ici = document.activeElement;
    if (ici instanceof HTMLInputElement && ici.type !== "checkbox" && box.contains(ici) && box.dataset.at === at) return;
    const top = box.scrollTop, garde = box.dataset.at === at;
    box.dataset.at = at; box.replaceChildren(...contenu().filter((x): x is Node | string => !!x)); if (garde) box.scrollTop = top;
  }
  triVif.paint = paint; f.full = true; change();
}
