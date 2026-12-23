// Onglet « Personnes » de Trier : visages à nommer, décors, clic pour ne voir que ces photos.
// Tout est reconnu sur l'ordinateur ; seul le bouton « Claude nomme les décors » envoie des images.
import { api, Entry, fileUrl, isTauri, listen, People, PersonCard } from "./api";
import { Filters, known } from "./filters";
import { askName, contextMenu, MenuItem } from "./menu";
import { confirmBox, h, modal, plural, saveSettings, settings, toast } from "./ui";

type Kind = "p" | "d";
const KEY = { p: "person", d: "place" } as const;
const WHO = { p: "Personne", d: "Décor" } as const;
/** Mêmes noms écrits autrement (« awa », « Awa ») : c'est la même personne. */
export const sameName = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

interface Host { f: Filters; pool: () => Entry[]; change: () => void; client: () => string }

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
  box = h("div.who");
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
  }

  /** Dossier ouvert ou changé. Rien ne part tout seul tant que le photographe ne l'a pas demandé une fois. */
  opened(folder: string) {
    if (folder !== this.folder) { this.data = null; this.error = ""; this.folder = folder; this.mark(); }
    // Un disque entier ouvert avec ses sous-dossiers ne se lance que si on le demande.
    const n = this.host.pool().length;
    if (settings.recognize && n && n <= 3000) void this.load();
    else { if (this.busy) this.stop(); this.render(); }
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
    if (data) { this.data = data; this.mark(); this.host.change(); }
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
    try { await what(); await this.load(); } catch (e) { toast(String(e), "err", 8000); }
  }

  async name(k: Kind, ids: string[]) {
    const c = this.cards(k).find((x) => x.id === ids[0]);
    const client = k === "p" && !c?.name && !this.cards("p").some((x) => sameName(x.name, this.host.client())) ? this.host.client() : "";
    const n = await askName(k === "p" ? "Qui est-ce ?" : "Quel est ce décor ?", c?.name ?? client, "Enregistrer", this.cards(k).map((x) => x.name).filter((x): x is string => !!x));
    if (!n) return;
    await this.act(async () => this.follow(k, ids, await api.peopleName(k, ids, n)));
  }

  /** « C'est… » : choisir une personne (ou un décor) connue, ou en écrire une nouvelle. */
  choose(k: Kind, title: string, pick: (id: string | null, name: string) => Promise<unknown>, not: string[] = []) {
    const m = modal(title);
    const go = (id: string | null, n: string) => { m.close(); void this.act(() => pick(id, n)); };
    const input = h("input", { type: "text", placeholder: k === "p" ? "Un autre nom…" : "Un autre décor…", spellcheck: false }) as HTMLInputElement;
    const ok = () => {
      const n = input.value.trim();
      if (n) go(this.cards(k).find((c) => sameName(c.name, n))?.id ?? null, n);
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    m.body.append(h("div.who-grid." + k, ...this.cards(k).filter((c) => !not.includes(c.id) && (c.name || c.count > 1)).slice(0, 60)
      .map((c) => h("button.who-tile", { onclick: () => go(c.id, "") }, faceImg(c, k), h("span.who-name" + (c.name ? "" : ".no"), this.title(k, c))))), h("div.row", input, h("button.primary", { onclick: ok }, "C'est ce nom")));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"));
  }

  /** Lignes du clic droit sur des photos. */
  menu(list: Entry[]): MenuItem[] {
    if (!this.data) return [];
    const paths = list.map((x) => x.path);
    const put = (k: Kind) => this.choose(k, k === "p" ? "Qui est sur ces photos ?" : "Dans quel décor ?", async (id, n) => {
      const g = await api.peopleCorrect(k, paths, id ?? "", true);
      if (!id) await api.peopleName(k, [g], n);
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
        { label: c.name ? "Changer le nom…" : "Donner un nom…", action: () => void this.name(k, [c.id]) },
        { label: k === "p" ? "C'est la même personne que…" : "C'est le même décor que…", disabled: this.cards(k).length < 2, action: () => this.choose(k, `${WHO[k]} : la même que…`, async (id, n) => {
          const ids = id ? [id, c.id] : [c.id];
          this.follow(k, ids, await api.peopleName(k, ids, n || null));
        }, [c.id]) },
        "-",
        { label: k === "p" ? "Oublier cette personne…" : "Oublier ce décor…", danger: true, disabled: !c.id.startsWith("n"), action: async () => {
          if (await confirmBox("Oublier", `Oublier « ${this.title(k, c)} » ? Aucune photo n'est supprimée ; le nom ne sera plus reconnu.`, "Oublier")) await this.act(() => api.peopleForget(c.id));
        } },
      ]),
    }, faceImg(c, k), h("span.who-n", String(c.count)),
    h("button.who-name" + (c.name ? "" : ".no"), { title: "Cliquer pour écrire le nom", onclick: (e: Event) => { e.stopPropagation(); void this.name(k, [c.id]); } }, c.name ?? (k === "p" ? "Qui est-ce ?" : this.title(k, c))));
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
    if (this.busy) {
      return this.box.replaceChildren(h("p.small", "Je regarde les visages et les décors. Vous pouvez continuer à trier."),
        h("div.who-prog", h("i")), h("div.small.muted.who-prog-t", "Préparation… (53 Mo à télécharger la première fois)"),
        h("button.small", { onclick: () => { this.stop(); this.error = "Arrêté. Ce qui est déjà regardé est gardé."; this.render(); } }, "Arrêter"));
    }
    if (!this.data) {
      const n = this.host.pool().length;
      return this.box.replaceChildren(
        ...(this.error ? [h("p.small.err-text", this.error)] : []),
        h("p.small", "Je retrouve qui est sur chaque photo et dans quel décor. Vous donnez les noms, puis un clic montre toutes les photos d'une personne ou d'une pièce."),
        h("button.primary.who-go", { disabled: !n, onclick: start }, "Reconnaître les personnes"),
        h("p.small.muted", n ? "Tout se passe sur cet ordinateur : aucune photo n'est envoyée. La première fois, 53 Mo à télécharger." : "Ouvrez d'abord un dossier de photos."));
    }
    const main = this.cards("p").filter((c) => c.name || c.count > 1), once = this.cards("p").filter((c) => !c.name && c.count < 2);
    const places = this.cards("d").filter((c) => c.name || c.count > 1), rare = this.cards("d").length - places.length;
    const details = h("details.who-once", this.solo ? { open: true } : {}, h("summary", `Vues une seule fois (${once.length})`), h("div.who-grid.p", ...once.map((c) => this.tile("p", c))));
    details.addEventListener("toggle", () => { this.solo = (details as HTMLDetailsElement).open; });
    this.box.replaceChildren(...[
      this.question(),
      h("h3", `Personnes (${main.length})`),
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
          try { await api.peopleForget(null); settings.recognize = false; saveSettings(); this.data = null; this.mark(); for (const k of ["person", "place"]) this.host.f.set(k, []); this.host.change(); this.render(); } catch (e) { toast(String(e), "err", 8000); }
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
