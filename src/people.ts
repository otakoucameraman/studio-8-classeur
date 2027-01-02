// « Personnes » de Trier. Partout : les visages connus, un clic donne tous les dossiers où la personne est.
// Dans le dossier ouvert : visages à nommer, décors, clic pour ne voir que ces photos.
// Tout est reconnu sur l'ordinateur ; seul le bouton « Claude nomme les décors » envoie des images.
import { api, basename, dirname, Entry, fileUrl, isTauri, listen, People, PersonCard, PersonSpot, pickFolder } from "./api";
import { background } from "./background";
import { Filters, known } from "./filters";
import { where } from "./find";
import { askName, contextMenu, MenuItem } from "./menu";
import { openReunir } from "./reunir";
import { app, confirmBox, h, modal, plural, saveSettings, settings, toast } from "./ui";

type Kind = "p" | "d";
const KEY = { p: "person", d: "place" } as const;
const WHO = { p: "Personne", d: "Décor" } as const;
/** Mêmes noms écrits autrement (« awa », « Awa ») : c'est la même personne. */
export const sameName = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

interface Host {
  f: Filters; pool: () => Entry[]; change: () => void; client: () => string;
  /** Ouvre ce dossier sur les photos de la personne ; toutes ses photos ensemble ; l'onglet Personnes. */
  go: (path: string) => void; together: (id: string, name: string) => void; tab: () => void;
  /** Ces visages portent maintenant ce nom. */
  renamed: (from: string[], id: string, name: string) => void;
}
const HINT = "Nom du dossier où c'est le visage le plus vu. Cliquer pour le garder ou le corriger.";
const stem = (n: string) => n.replace(/\.[^.]+$/, "").toLowerCase();
const fr = (n: number) => n.toLocaleString("fr-FR");

export function faceImg(c: PersonCard, kind: Kind = "p"): HTMLElement {
  return h("img", { src: kind === "p" && c.face ? c.face : fileUrl("thumb", c.cover), draggable: false, alt: c.name ?? "" });
}

let names: Promise<string[]> | null = null;
/** Noms déjà connus (visages retenus, modèles et clients des projets), proposés pendant la frappe. */
export function whoKnown(): HTMLElement {
  const l = h("datalist#who-known", { id: "who-known" });
  names ??= Promise.all([api.peopleKnown().catch(() => []), api.listProjects().then((p) => p.map((x) => x.client.trim())).catch(() => [])])
    .then(([a, b]) => { setTimeout(() => { names = null; }, 60_000); return [...new Map([...a, ...b].filter(Boolean).map((n) => [n.toLowerCase(), n])).values()]; });
  void names.then((v) => l.replaceChildren(...v.map((n) => h("option", { value: n }))));
  return l;
}

export class Who {
  private everyone = h("div.who-all");
  private here = h("div");
  box = h("div.who", this.everyone, this.here);
  /** « Personnes » dans la colonne Dossiers : toujours là, même sans dossier ouvert. */
  side = h("div.side-sec.who-side");
  private all: PersonCard[] = [];
  private looked = 0;
  private scanning = false;
  private want: { path: string; id: string; name: string; names: Set<string> } | null = null;
  data: People | null = null;
  private busy: { done: number; total: number } | null = null;
  private error = "";
  private tok = 0;
  private solo = false;
  private folder = "";
  constructor(private host: Host) {
    void listen<[number, number]>("people-progress", ([done, total]) => {
      if (!this.busy) return;
      this.busy = { done, total };
      const b = this.box.querySelector<HTMLElement>(".who-prog i"), t = this.box.querySelector(".who-prog-t");
      if (b) b.style.width = `${total ? (done / total) * 100 : 0}%`;
      if (t) t.textContent = `${done} sur ${plural(total, "fichier")}`;
    });
    this.render();
    void this.loadAll();
  }

  // ---------- partout ----------

  private async loadAll() {
    try { const r = await api.peopleAll(); this.all = r.persons; this.looked = r.photos; } catch (e) { toast(String(e), "err", 8000); }
    this.renderAll();
  }

  private renderAll() {
    const named = this.all.filter((c) => c.name), lost = this.all.filter((c) => !c.name);
    const look = (cls = "") => h("button.small" + cls, { disabled: this.scanning, title: "Regarde tous les dossiers d'un disque, sans rien envoyer sur internet", onclick: () => this.scan() }, this.scanning ? "Je cherche les visages…" : "Chercher sur mes disques…");
    const none = h("p.small.muted", lost.length ? "Donnez un nom à un visage : il restera ici, avec tous ses dossiers." : "Je cherche les visages dans vos dossiers. Vous donnez les noms, puis un clic sur un visage montre tous ses dossiers.");
    this.side.replaceChildren(
      h("h3", "Personnes", h("button.mini", { title: "Voir toutes les personnes", onclick: () => this.host.tab() }, "Tout voir")),
      named.length ? h("div.who-grid.p", ...named.slice(0, 12).map((c) => this.face(c))) : none,
      ...(lost.some((c) => c.hint) ? [this.keepBtn(lost)] : []),
      ...(lost.length ? [h("button.small.who-go", { onclick: () => this.host.tab() }, `${plural(lost.length, "visage")} à nommer`)] : []),
      ...(named.length || lost.length ? [] : [look()]));
    this.everyone.replaceChildren(
      h("h3", `Mes personnes (${named.length})`),
      named.length ? h("div.who-grid.p", ...named.map((c) => this.face(c))) : none.cloneNode(true),
      ...(lost.length ? [h("h3", `À nommer (${lost.length})`), lost.some((c) => c.hint) ? this.keepBtn(lost) : null, h("div.who-grid.p", ...lost.map((c) => this.face(c)))] : []),
      h("div.who-look", look(named.length ? "" : ".primary"),
        this.all.length ? h("button.small", { title: "Le même visage dans plusieurs dossiers : un seul dossier à son nom. Vous voyez la liste avant que quelque chose bouge.", onclick: () => void openReunir(() => void this.loadAll(), () => this.scan()) }, "Réunir par personne…") : null,
        this.looked ? h("span.small.muted", `${plural(this.looked, "photo déjà regardée", "photos déjà regardées")}`) : null));
  }

  private face(c: PersonCard): HTMLElement {
    return h("div.who-tile", {
      role: "button", tabIndex: 0, "data-id": c.id, title: "Voir tous les dossiers où cette personne apparaît",
      onclick: () => void this.person(c),
      onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) void this.person(c); },
      oncontextmenu: (e: MouseEvent) => contextMenu(e, [
        { label: "Voir ses dossiers", action: () => void this.person(c) },
        { label: "Voir toutes ses photos", action: () => this.host.together(c.id, c.name ?? "cette personne") },
        "-",
        { label: c.name ? "Changer le nom…" : "Donner un nom…", action: () => void this.name("p", [c.id]) },
        { label: "C'est la même personne que…", disabled: this.all.length < 2, action: () => this.choose("p", "Personne : la même que…", (id, n) => api.peopleName("p", id ? [id, c.id] : [c.id], n || null), [c.id], this.all) },
        "-",
        { label: "Oublier cette personne…", danger: true, disabled: !c.id.startsWith("n"), action: () => void this.forget("p", c) },
      ]),
    }, faceImg(c), h("span.who-n", fr(c.count)),
    c.name ? h("span.who-name", c.name) : h("button.who-name" + (c.hint ? ".maybe" : ".no"), { title: c.hint ? HINT : "Cliquer pour écrire le nom", onclick: (e: Event) => { e.stopPropagation(); void this.name("p", [c.id]); } }, c.hint ? `${c.hint} ?` : "Qui est-ce ?"));
  }

  private keepBtn(lost: PersonCard[]) {
    const n = lost.filter((c) => c.hint).length;
    return h("button.small.primary.who-go", { title: "Je propose le nom du dossier au visage le plus vu dedans", onclick: () => this.keep(lost.filter((c) => c.hint)) }, n > 1 ? `Vérifier les ${n} noms trouvés` : "Vérifier le nom trouvé");
  }

  /** Les noms lus dans les dossiers : le photographe corrige ce qui est faux, puis garde tout d'un coup. */
  private keep(list: PersonCard[]) {
    const m = modal("Noms trouvés dans vos dossiers");
    const used = new Set(this.all.flatMap((c) => c.name ? [c.name.trim().toLowerCase()] : []));
    const rows = list.map((c) => {
      // Un nom déjà pris réunirait deux visages : cela se choisit, jamais d'office.
      const key = c.hint!.trim().toLowerCase(), twice = used.has(key);
      used.add(key);
      const input = h("input", { type: "text", value: twice ? "" : c.hint!, placeholder: "Laisser sans nom", spellcheck: false, list: "who-known" }) as HTMLInputElement;
      const same = twice ? h("button.small", { title: `Réunir ce visage avec ${c.hint}`, onclick: () => { input.value = c.hint!; same!.remove(); } }, `C'est aussi ${c.hint}`) : null;
      return { c, input, row: h("div.who-row.p", faceImg(c), input, same, h("span.small.muted", plural(c.count, "photo"))) };
    });
    m.body.append(whoKnown(), h("p.small.muted", "J'ai donné au visage le plus vu le nom de son dossier. Corrigez ce qui est faux, videz ce que vous ne savez pas."), h("div.who-rows", ...rows.map((r) => r.row)));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => {
      m.close();
      void this.act(async () => { for (const { c, input } of rows) { const n = input.value.trim(); if (!n) continue; const id = await api.peopleName("p", [c.id], n); this.follow("p", [c.id], id); this.host.renamed([c.id], id, n); } });
    } }, "Garder ces noms"));
  }

  private async forget(k: Kind, c: PersonCard) {
    if (await confirmBox("Oublier", `Oublier « ${c.name ?? this.title(k, c)} » ? Aucune photo n'est supprimée ; le nom ne sera plus reconnu.`, "Oublier")) await this.act(() => api.peopleForget(c.id));
  }

  /** Tous les dossiers où cette personne apparaît, sur tous les disques. */
  async person(c: { id: string; name: string | null }) {
    const m = modal(c.name ?? "Personne sans nom", { wide: true });
    m.body.append(h("div.loading", h("div.spinner"), "Je cherche ses dossiers…"));
    let r;
    try { r = await api.peopleWhere(c.id); } catch (e) { m.body.replaceChildren(h("p.err-text", String(e))); return; }
    const who = r.name ?? "cette personne", id = r.id;
    const off = r.folders.filter((f) => !f.path), on = r.folders.filter((f) => f.path);
    const row = (f: PersonSpot) => h("button.find-row", { disabled: !f.path, title: f.path || `Branchez « ${f.disk} » pour ouvrir ce dossier`, onclick: () => {
      m.close();
      this.want = { path: f.path, id, name: who, names: new Set(f.names.map(stem)) };
      this.host.go(f.path);
    } }, h("span.find-pic", f.path ? h("img", { src: fileUrl("thumb", f.cover), draggable: false, loading: "lazy" }) : "⏏"),
      h("span.grow", h("b", basename(f.rel) || f.disk), h("span.small.muted", f.path ? where(dirname(f.path)) : `${f.disk} (débranché)`)),
      h("span.small", plural(f.count, "photo")));
    m.body.replaceChildren(
      h("p", r.folders.length ? `${plural(r.photos, "photo")} dans ${plural(r.folders.length, "dossier")}. Cliquez sur un dossier pour l'ouvrir sur ses photos.` : `Aucun dossier trouvé pour l'instant. Cherchez sur vos disques : je retiendrai où est ${who}.`),
      h("div.find-list", ...on.map(row), ...off.map(row)),
      ...(r.moved ? [h("p.small.muted", `${plural(r.moved, "photo n'est plus à sa place", "photos ne sont plus à leur place")}. Cherchez à nouveau sur le disque pour ${r.moved > 1 ? "les" : "la"} retrouver.`)] : []),
      h("p.small.muted", "Seuls les dossiers déjà regardés sont montrés."));
    m.foot.append(
      h("button", { onclick: () => { m.close(); void this.name("p", [id]); } }, r.name ? "Changer le nom…" : "Donner un nom…"),
      h("button", { disabled: this.scanning, onclick: () => { m.close(); this.scan(); } }, "Chercher sur mes disques…"), h("div.grow"),
      h("button.primary", { disabled: !on.length, onclick: () => { m.close(); this.host.together(id, who); } }, "Voir toutes ses photos"));
  }

  /** Regarder un disque ou un dossier entier, en arrière-plan. */
  scan() {
    const m = modal("Chercher les visages sur mes disques");
    const bg = background(m, "Recherche des visages");
    const roots = new Map<string, boolean>(app.disks().map((v) => [v.path, true]));
    const list = h("div.find-roots");
    const run = h("button.primary", { onclick: () => void start([...roots].filter((x) => x[1]).map((x) => x[0])) }, "Commencer") as HTMLButtonElement;
    const paint = () => {
      list.replaceChildren(...[...roots].map(([p, on]) => h("label.check", h("input", { type: "checkbox", checked: on, onchange: (e: Event) => { roots.set(p, (e.target as HTMLInputElement).checked); paint(); } }), where(p))));
      run.disabled = ![...roots.values()].some(Boolean);
    };
    const start = async (dirs: string[]) => {
      const id = "visages-" + Date.now().toString(36), bar = h("p", "Je compte les photos…");
      const stop = () => void api.peopleScanStop();
      let shown = Date.now();
      const off = await listen<{ done: number; total: number; name: string; job: string }>("copy-progress", (p) => {
        if (p.job !== id) return;
        bg.progress(p.done, p.total, p.name);
        bar.textContent = `${fr(p.done)} photos sur ${fr(p.total)} · ${p.name}`;
        // Les visages trouvés apparaissent au fur et à mesure.
        if (Date.now() - shown > 60_000) { shown = Date.now(); void this.loadAll(); }
      });
      m.body.replaceChildren(bar, h("p.small.muted", "Vous pouvez continuer à travailler. Si vous arrêtez, ce qui est fait est gardé et vous reprendrez plus tard."));
      m.foot.replaceChildren(h("button", { onclick: stop }, "Arrêter"), bg.button());
      bg.start("Je cherche les visages…", { label: "Arrêter", run: stop });
      this.scanning = true; this.renderAll();
      let text = "", bad = false;
      try {
        const r = await api.peopleScan(dirs, id);
        bad = !!r.error;
        text = (r.new ? `${plural(r.new, "nouvelle photo regardée", "nouvelles photos regardées")}.` : r.stopped || r.error ? "" : r.photos ? "Tout était déjà à jour." : "Aucune photo dans ces dossiers.")
          + (r.unread ? ` ${plural(r.unread, "photo illisible", "photos illisibles")}, laissée${r.unread > 1 ? "s" : ""} de côté.` : "")
          + (r.error ? ` ${r.error}` : r.stopped ? " Arrêté : relancez quand vous voulez pour continuer." : "");
      } catch (e) { bad = true; text = String(e); }
      off();
      this.scanning = false;
      bg.end(text.trim(), bad);
      m.body.replaceChildren(h("div.card" + (bad ? ".err" : ".soft"), text.trim()));
      m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Fermer"), h("button.primary", { onclick: () => { m.close(); this.host.tab(); } }, "Voir les personnes"));
      await this.loadAll();
    };
    m.body.append(
      h("p", "Je regarde toutes les photos, sous-dossiers compris, et je retiens où est chaque personne. C'est long la première fois sur un gros disque ; ensuite, seulement les nouvelles photos."),
      h("p.small.muted", "Tout se passe sur cet ordinateur : aucune photo n'est envoyée, vos fichiers ne sont pas modifiés. La première fois, 53 Mo à télécharger. Les vidéos ne sont pas regardées ici."),
      list,
      h("button.small", { onclick: async () => { const p = await pickFolder("Choisir un dossier"); if (p) { for (const k of roots.keys()) roots.set(k, false); roots.set(p, true); paint(); } } }, "＋ Un seul dossier…"));
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), run);
    paint();
  }

  /** Le dossier vient d'être ouvert pour une personne : ses photos seules, tout de suite, sans attendre l'analyse. */
  private only(w: NonNullable<Who["want"]>) {
    for (const x of this.host.pool()) if (w.names.has(stem(x.name)) && !x.people?.includes(w.id)) x.people = [...(x.people ?? []), w.id];
    known.person.set(w.id, w.name);
    this.host.f.set("person", [w.id]);
    this.host.change();
  }
  /** L'analyse du dossier a pu donner un autre numéro à un visage sans nom. */
  private settle(w: NonNullable<Who["want"]>) {
    if (!this.data || this.data.persons.some((c) => c.id === w.id)) return;
    const n = new Map<string, number>();
    for (const x of this.host.pool()) if (w.names.has(stem(x.name))) for (const id of this.data.photos[x.path]?.[0] ?? []) n.set(id, (n.get(id) ?? 0) + 1);
    const best = [...n].sort((a, b) => b[1] - a[1])[0];
    if (best && this.host.f.get("person").has(w.id)) this.host.f.set("person", [best[0]]);
  }

  // ---------- dans le dossier ouvert ----------

  /** Dossier ouvert ou changé. Rien ne part tout seul tant que le photographe ne l'a pas demandé une fois. */
  opened(folder: string) {
    if (folder !== this.folder) { this.data = null; this.error = ""; this.folder = folder; this.mark(); }
    if (this.want && this.want.path !== folder) this.want = null;
    if (this.want) this.only(this.want);
    // Un disque entier ouvert avec ses sous-dossiers ne se lance que si on le demande.
    const n = this.host.pool().length;
    if (settings.recognize && n && n <= 3000) void this.load();
    else { this.want = null; if (this.busy) this.stop(); this.render(); }
  }

  private stop() { this.tok++; this.busy = null; void api.peopleStop(); }

  async load() {
    const tok = ++this.tok, quiet = !!this.data;
    if (this.busy) await api.peopleStop();
    this.busy = { done: 0, total: 0 }; this.error = "";
    if (!quiet) this.render();
    let data: People | null = null, error = "";
    try { data = await api.peopleAnalyze(this.host.pool().map((x) => x.path)); } catch (e) { error = String(e); }
    if (tok !== this.tok) return;
    this.busy = null; this.error = error;
    if (data) {
      this.data = data; this.mark();
      if (this.want) { this.settle(this.want); this.want = null; }
      this.host.change();
      void this.loadAll();
    }
    this.render();
  }

  private cards(k: Kind) { return (k === "p" ? this.data?.persons : this.data?.places) ?? []; }
  private title(k: Kind, c: PersonCard) { return c.name ?? (k === "p" ? "Sans nom" : `Décor ${this.cards("d").filter((x) => !x.name).indexOf(c) + 1}`); }

  /** Pose sur chaque photo qui est dessus et où : les filtres s'en servent. */
  private mark() {
    for (const k of ["p", "d"] as Kind[]) known[KEY[k]] = new Map(this.cards(k).map((c) => [c.id, this.title(k, c)]));
    for (const x of this.host.pool()) { const v = this.data?.photos[x.path]; x.people = v?.[0]; x.place = v?.[1]; }
  }

  /** Un groupe trouvé devient un groupe gardé : le filtre posé dessus le suit. */
  private follow(k: Kind, from: string[], to: string) {
    const set = this.host.f.get(KEY[k]);
    if (from.some((x) => set.has(x))) this.host.f.set(KEY[k], [...[...set].filter((x) => !from.includes(x)), to]);
  }

  private async act(what: () => Promise<unknown>) {
    try { await what(); names = null; await Promise.all([this.loadAll(), this.data ? this.load() : null]); } catch (e) { toast(String(e), "err", 8000); void this.loadAll(); }
  }

  async name(k: Kind, ids: string[]) {
    const list = k === "p" ? [...this.all, ...this.cards(k)] : this.cards(k);
    const c = list.find((x) => x.id === ids[0]);
    const client = k === "p" && !c?.name && !list.some((x) => sameName(x.name, this.host.client())) ? this.host.client() : "";
    const n = await askName(k === "p" ? "Qui est-ce ?" : "Quel est ce décor ?", c?.name ?? c?.hint ?? client, "Enregistrer", [...new Set(list.map((x) => x.name).filter((x): x is string => !!x))]);
    if (!n) return;
    await this.act(async () => {
      const id = await api.peopleName(k, ids, n);
      this.follow(k, ids, id);
      if (k !== "p") return;
      this.host.renamed(ids, id, n);
      // Dossier ouvert pour cette personne sans l'avoir analysé : ses photos restent à elle.
      if (!this.data && this.host.f.get("person").has(id)) {
        for (const x of this.host.pool()) if (x.people?.some((p) => ids.includes(p))) x.people = [id];
        known.person.set(id, n); this.host.change();
      }
      // Nommée ou renommée : tous ses dossiers se montrent d'eux-mêmes.
      void this.person({ id, name: n });
    });
  }

  /** « C'est… » : choisir une personne (ou un décor) connue, ou en écrire une nouvelle. */
  choose(k: Kind, title: string, pick: (id: string | null, name: string) => Promise<unknown>, not: string[] = [], cards = this.cards(k)) {
    const m = modal(title);
    const go = (id: string | null, n: string) => { m.close(); void this.act(() => pick(id, n)); };
    const input = h("input", { type: "text", placeholder: k === "p" ? "Un autre nom…" : "Un autre décor…", spellcheck: false }) as HTMLInputElement;
    const ok = () => {
      const n = input.value.trim();
      if (n) go(cards.find((c) => sameName(c.name, n))?.id ?? null, n);
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    m.body.append(h("div.who-grid." + k, ...cards.filter((c) => !not.includes(c.id) && (c.name || c.count > 1)).slice(0, 60)
      .map((c) => h("button.who-tile", { onclick: () => go(c.id, "") }, faceImg(c, k), h("span.who-name" + (c.name ? "" : ".no"), this.title(k, c))))), h("div.row", input, h("button.primary", { onclick: ok }, "C'est ce nom")));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"));
  }

  /** Lignes du clic droit sur des photos. */
  menu(list: Entry[]): MenuItem[] {
    if (!this.data) return [];
    const paths = list.map((x) => x.path);
    const put = (k: Kind) => this.choose(k, k === "p" ? "Qui est sur ces photos ?" : "Dans quel décor ?", async (id, n) => {
      const g = await api.peopleCorrect(k, paths, id ?? "", true);
      if (id) return;
      const to = await api.peopleName(k, [g], n);
      if (k === "p") void this.person({ id: to, name: n });
    });
    const ids = [...new Set(list.flatMap((x) => x.people ?? []))].slice(0, 4);
    return ["-", { label: "C'est… (personne)", action: () => put("p") },
      ...ids.map((id) => ({ label: `Ce n'est pas ${known.person.get(id) === "Sans nom" ? "cette personne" : known.person.get(id)}`, action: () => void this.act(() => api.peopleCorrect("p", paths.filter((p) => this.data?.photos[p]?.[0].includes(id)), id, false)) })),
      { label: "Décor…", action: () => put("d") }];
  }

  private tile(k: Kind, c: PersonCard): HTMLElement {
    const on = this.host.f.get(KEY[k]).has(c.id);
    const t = h("div.who-tile" + (on ? ".on" : ""), {
      role: "button", tabIndex: 0, "data-id": c.id, title: "Cliquer : ne voir que ces photos. Cmd/Ctrl + clic : en choisir plusieurs.",
      onclick: (e: MouseEvent) => { this.host.f.toggle(KEY[k], c.id, e.metaKey || e.ctrlKey); this.host.change(); this.render(); },
      onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) (e.currentTarget as HTMLElement).click(); },
      oncontextmenu: (e: MouseEvent) => contextMenu(e, [
        ...(k === "p" ? [{ label: "Voir tous ses dossiers", action: () => void this.person(c) }, "-" as const] : []),
        { label: c.name ? "Changer le nom…" : "Donner un nom…", action: () => void this.name(k, [c.id]) },
        { label: k === "p" ? "C'est la même personne que…" : "C'est le même décor que…", disabled: this.cards(k).length < 2, action: () => this.choose(k, `${WHO[k]} : la même que…`, async (id, n) => {
          const ids = id ? [id, c.id] : [c.id];
          this.follow(k, ids, await api.peopleName(k, ids, n || null));
        }, [c.id]) },
        "-",
        { label: k === "p" ? "Oublier cette personne…" : "Oublier ce décor…", danger: true, disabled: !c.id.startsWith("n"), action: () => void this.forget(k, c) },
      ]),
    }, faceImg(c, k), h("span.who-n", String(c.count)),
    h("button.who-name" + (c.name ? "" : c.hint ? ".maybe" : ".no"), { title: !c.name && c.hint ? HINT : "Cliquer pour écrire le nom", onclick: (e: Event) => { e.stopPropagation(); void this.name(k, [c.id]); } }, c.name ?? (c.hint ? `${c.hint} ?` : k === "p" ? "Qui est-ce ?" : this.title(k, c))));
    return t;
  }

  private question(): HTMLElement | null {
    const q = this.data?.asks[0];
    const a = q && this.cards(q.kind).find((c) => c.id === q.a), b = q && this.cards(q.kind).find((c) => c.id === q.b);
    if (!q || !a || !b) return null;
    const next = (f: () => Promise<unknown>) => { this.data!.asks.shift(); this.render(); void this.act(f); };
    return h("div.who-ask", h("div.strong.small", q.kind === "p" ? "Est-ce la même personne ?" : "Est-ce le même décor ?"),
      h("div.who-pair." + q.kind, faceImg(a, q.kind), faceImg(b, q.kind)),
      a.name || b.name ? h("div.small.muted.center", `${this.title(q.kind, a)} et ${this.title(q.kind, b)}`) : null,
      h("div.row", h("button.small.grow.yes", { onclick: () => next(async () => this.follow(q.kind, [a.id, b.id], await api.peopleName(q.kind, [a.id, b.id], null))) }, "Oui"),
        h("button.small.grow.no", { onclick: () => next(() => api.peopleDiffer(a.id, b.id)) }, "Non"),
        h("button.small", { title: "Passer cette question", onclick: () => { this.data!.asks.shift(); this.render(); } }, "Je ne sais pas")));
  }

  render() {
    const start = () => { settings.recognize = true; saveSettings(); void this.load(); };
    const title = h("h3", "Dans le dossier ouvert");
    if (this.busy) {
      return this.here.replaceChildren(title, h("p.small", "Je regarde les visages et les décors. Vous pouvez continuer à trier."),
        h("div.who-prog", h("i")), h("div.small.muted.who-prog-t", "Préparation… (53 Mo à télécharger la première fois)"),
        h("button.small", { onclick: () => { this.stop(); this.error = "Arrêté. Ce qui est déjà regardé est gardé."; this.render(); } }, "Arrêter"));
    }
    if (!this.data) {
      const n = this.host.pool().length;
      if (!n) return this.here.replaceChildren();
      return this.here.replaceChildren(title,
        ...(this.error ? [h("p.small.err-text", this.error)] : []),
        h("p.small", "Je retrouve qui est sur chaque photo et dans quel décor. Vous donnez les noms, puis un clic montre toutes les photos d'une personne ou d'une pièce."),
        h("button.primary.who-go", { onclick: start }, "Reconnaître les personnes"),
        h("p.small.muted", "Tout se passe sur cet ordinateur : aucune photo n'est envoyée. La première fois, 53 Mo à télécharger."));
    }
    const main = this.cards("p").filter((c) => c.name || c.count > 1), once = this.cards("p").filter((c) => !c.name && c.count < 2);
    const places = this.cards("d").filter((c) => c.name || c.count > 1), rare = this.cards("d").length - places.length;
    const details = h("details.who-once", this.solo ? { open: true } : {}, h("summary", `Vues une seule fois (${once.length})`), h("div.who-grid.p", ...once.map((c) => this.tile("p", c))));
    details.addEventListener("toggle", () => { this.solo = (details as HTMLDetailsElement).open; });
    this.here.replaceChildren(...[
      this.question(),
      h("h3", `Dans ce dossier (${main.length})`),
      main.length ? h("div.who-grid.p", ...main.map((c) => this.tile("p", c))) : h("p.small.muted", once.length ? "Aucune personne vue plusieurs fois." : "Aucun visage trouvé ici."),
      once.length ? details : null,
      h("h3", `Décors (${places.length})`),
      places.length ? h("div.who-grid.d", ...places.map((c) => this.tile("d", c))) : h("p.small.muted", "Aucun décor vu plusieurs fois."),
      rare ? h("p.small.muted", `${plural(rare, "photo")} dans un décor à part.`) : null,
      places.length ? h("button.claude.small", { title: "Envoie à Claude une petite photo par décor", onclick: () => void this.claude(places) }, "✦ Claude nomme les décors") : null,
      this.data.unread ? h("p.small.muted", `${plural(this.data.unread, "fichier illisible", "fichiers illisibles")}, laissé${this.data.unread > 1 ? "s" : ""} de côté.`) : null,
      h("div.who-foot",
        h("label.check.small", h("input", { type: "checkbox", checked: settings.recognize, onchange: (e: Event) => { settings.recognize = (e.target as HTMLInputElement).checked; saveSettings(); } }), "Reconnaître à chaque dossier ouvert"),
        h("button.mini", { onclick: async () => {
          if (!(await confirmBox("Tout oublier", "Effacer tous les visages, les noms et les décors gardés sur cet ordinateur ? Vos photos ne sont pas touchées.", "Tout oublier"))) return;
          try { await api.peopleForget(null); settings.recognize = false; saveSettings(); this.data = null; this.mark(); for (const k of ["person", "place"]) this.host.f.set(k, []); this.host.change(); this.render(); await this.loadAll(); } catch (e) { toast(String(e), "err", 8000); }
        } }, "Tout oublier…")),
    ].filter((x): x is HTMLElement => !!x));
  }

  /** Claude propose les noms, le photographe corrige et valide. Deux noms identiques réunissent les décors. */
  private async claude(places: PersonCard[]) {
    if (!settings.claudeKey && isTauri) return toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000);
    const list = places.slice(0, 30);
    if (!(await confirmBox("Claude nomme les décors", `Une petite photo de chaque décor (${list.length} en tout) sera envoyée à Claude, avec les personnes qui sont dessus. Vous pourrez corriger les noms avant de les garder.`, "Envoyer"))) return;
    const m = modal("Noms des décors");
    m.body.append(h("div.loading", h("div.spinner"), "Claude regarde les décors…"));
    try {
      const r = await api.aiPlaces(settings.claudeKey, list.map((c) => c.cover));
      const inputs = list.map((c, i) => h("input", { type: "text", value: r.places.find((p) => p.index === i + 1)?.name ?? c.name ?? "", spellcheck: false }) as HTMLInputElement);
      m.body.replaceChildren(h("p.small.muted", "Corrigez si besoin. Le même nom deux fois réunit les deux décors. Vide : laissé sans nom."),
        ...list.map((c, i) => h("div.who-row", faceImg(c, "d"), inputs[i], h("span.small.muted", plural(c.count, "photo")))));
      m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => {
        m.close();
        void this.act(async () => { for (const [i, c] of list.entries()) { const n = inputs[i].value.trim(); if (n && n !== c.name) this.follow("d", [c.id], await api.peopleName("d", [c.id], n)); } });
      } }, "Garder ces noms"));
    } catch (e) { m.body.replaceChildren(h("p.err-text", String(e))); }
  }
}
