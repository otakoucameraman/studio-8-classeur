// Import d'une carte où plusieurs personnes se suivent (perso et client) : une carte par personne, à nommer,
// cocher, réunir ou corriger avant la copie. Tout est reconnu sur l'ordinateur ; rien n'est nommé tout seul.
import { api, fileUrl, listen, PeopleSplit, PersonCard, ReunirHome, SourceFile } from "./api";
import { contextMenu } from "./menu";
import { faceImg, sameName, whoKnown } from "./people";
import { h, modal, plural, settings, shotPattern } from "./ui";

/** Tout ensemble (comme d'habitude), un projet avec un dossier par personne, un projet par personne. */
export type How = "ensemble" | "dossiers" | "projets";
/** `id` vide : « À vérifier ». */
export interface Someone { id: string; ids: string[]; name: string; card: PersonCard | null; files: SourceFile[]; on: boolean }
export const UNSURE = "À vérifier";

interface Host {
  /** Fichiers à répartir (jours cochés, sans les doublons). */
  files: () => SourceFile[];
  /** Perso ou client, reconnaissance permise. */
  wanted: () => boolean;
  /** Ajout à un shooting déjà copié : un seul projet possible. */
  adding: () => boolean;
  /** Disque rangé par nom : chaque personne a son propre dossier, même dans une seule copie. */
  named: () => boolean;
  render: () => void;
  /** Disque et type choisis pour cette copie. */
  place: () => { drive: string; category: string | null };
  /** Un nom est tapé : tout suit, sans redessiner le champ. */
  typed: () => void;
}
const stem = (p: string) => p.replace(/\.[^.\\/]+$/, "").toLowerCase();
/** Heure en secondes : prise de vue, sinon date du fichier (vidéos). */
const seconds = (f: SourceFile) => Math.round((f.taken ? new Date(f.taken.replace(" ", "T")).getTime() || f.mtime : f.mtime) / 1000);

export class Crew {
  mode: How = "ensemble";
  /** Affichage simple : aucune réponse n'est choisie d'avance, la copie attend celle du photographe. */
  private answered = false;
  /** Retenir les visages nommés ici pour les prochaines cartes. */
  keep = true;
  state: "" | "cherche" | "fait" | "arret" | "erreur" = "";
  private r: PeopleSplit | null = null;
  /** Les dossiers que les personnes reconnues ont déjà. */
  private homes = new Map<string, ReunirHome[]>();
  private error = "";
  private key = "";
  private busy: [number, number] = [0, 0];
  // Ce que le photographe a changé ; gardé quand il ajoute un jour ou change les heures.
  private names = new Map<string, string>();
  /** Dossier choisi avec « Ranger dedans ». Ce n'est pas le nom de la personne : il peut être celui d'une marque. */
  private inside = new Map<string, ReunirHome>();
  private off = new Set<string>();
  private into = new Map<string, string>();
  private moved = new Map<string, string>();

  constructor(private host: Host) {
    void listen<[number, number]>("split-progress", (p) => { this.busy = p; this.paintBusy?.(); });
  }

  reset() {
    if (this.state === "cherche") void api.peopleSplitStop();
    this.mode = "ensemble"; this.answered = false; this.keep = true; this.state = ""; this.r = null; this.key = "";
    this.names.clear(); this.inside.clear(); this.off.clear(); this.into.clear(); this.moved.clear();
  }

  /** Cherche en arrière-plan ; une nouvelle demande remplace la précédente, déjà lu = pas relu. */
  async find() {
    if (!this.host.wanted()) {
      // Mariage, événement… : on arrête ; revenir à Client ou Perso reprend tout seul.
      if (this.state === "cherche") { this.state = ""; this.key = ""; void api.peopleSplitStop(); }
      return;
    }
    const files = this.host.files(), key = files.map((f) => f.path).join("\n");
    if (key === this.key) return;
    this.key = key;
    if (!files.some((f) => f.kind !== "video")) { this.r = null; this.state = ""; return; }
    this.state = "cherche"; this.busy = [0, files.length]; this.paint?.();
    try {
      const r = await api.peopleSplit(files.map((f) => [f.path, seconds(f)]));
      if (key !== this.key) return;
      this.r = r; this.state = "fait"; this.homes.clear();
      void Promise.all(r.persons.filter((p) => p.name).map(async (p) => { this.homes.set(p.id, await api.reunirHomes(p.id).catch(() => []) ?? []); })).then(() => { if (key === this.key && this.homes.size) this.host.render(); });
    } catch (e) {
      if (key !== this.key || this.state !== "cherche") return;
      this.state = "erreur"; this.error = String(e);
    }
    this.host.render();
  }
  stop() { this.state = "arret"; void api.peopleSplitStop(); this.host.render(); }
  private again() { this.key = ""; void this.find(); }

  /** Au moins deux personnes nettes : les cartes sont montrées. */
  active(): boolean { return !!this.r && this.r.persons.length > 1 && this.host.wanted(); }
  get how(): How { return !this.active() ? "ensemble" : this.mode === "projets" && this.host.adding() ? "ensemble" : this.mode; }
  /** Répartition à attendre (des photos viennent d'être ajoutées) ; « tout ensemble » n'attend jamais. */
  waiting(): boolean { return this.how !== "ensemble" && this.state === "cherche"; }

  /** « C'est le même shooting ? » attend une réponse. */
  asking(): boolean { return settings.affichage === "simple" && !this.answered && this.active(); }

  private root(id: string): string { while (this.into.has(id)) id = this.into.get(id)!; return id; }
  cards(): Someone[] {
    if (!this.active()) return [];
    const r = this.r!, by = new Map(r.persons.map((p) => [p.id, p])), out = new Map<string, Someone>();
    const add = (id: string) => out.get(id) ?? out.set(id, { id, ids: [], name: this.names.get(id) ?? by.get(id)?.name ?? "", card: by.get(id) ?? null, files: [], on: !this.off.has(id) }).get(id)!;
    for (const p of r.persons) add(this.root(p.id)).ids.push(p.id);
    for (const f of this.host.files()) {
      const hand = this.moved.get(f.path);
      const id = this.root(hand !== undefined && (!hand || by.has(hand)) ? hand : r.of[f.path] ?? "");
      add(id).files.push(f);
    }
    const all = [...out.values()].filter((c) => c.files.length);
    return [...all.filter((c) => c.id), ...all.filter((c) => !c.id)];
  }
  /** Fichiers des personnes décochées : ni copiés, ni effacés. */
  leftOut(): Set<string> { return new Set(this.cards().filter((c) => !c.on).flatMap((c) => c.files.map((f) => f.path))); }
  title(c: Someone, l = this.cards()): string { return !c.id ? UNSURE : c.name.trim() || `Personne ${l.findIndex((x) => x.id === c.id) + 1}`; }

  /** Ce qui sera copié, personne par personne ; un même nom écrit deux fois est une seule personne. */
  plan(): { id: string; name: string; folder: string; files: string[] }[] {
    const l = this.cards(), out: { id: string; name: string; folder: string; files: string[] }[] = [];
    for (const c of l.filter((c) => c.on)) {
      const name = this.title(c, l), same = out.find((x) => !!x.id === !!c.id && sameName(x.name, name));
      if (same) same.files.push(...c.files.map((f) => f.path)); else out.push({ id: c.id, name, folder: this.chosen(c)?.name ?? name, files: c.files.map((f) => f.path) });
    }
    return out;
  }
  /** Le dossier choisi, tant que la copie va sur ce disque et ce type. */
  private chosen(c: Someone): ReunirHome | undefined {
    const at = this.host.place(), x = this.inside.get(c.id);
    return x && this.host.named() && x.root === at.drive && x.category === at.category ? x : undefined;
  }
  groups() { return this.plan().map((p) => ({ folder: p.folder, rename: p.id ? shotPattern(p.name) : null, files: p.files })); }
  /** Un projet par personne : chacune doit avoir un nom. */
  named(): boolean { const l = this.cards().filter((c) => c.on); return l.length > 0 && l.every((c) => !c.id || c.name.trim()); }
  /** « Awa et Koffi », pour le nom du projet. */
  together(): string {
    const n = this.plan().filter((p) => p.id).map((p) => p.name);
    return n.length > 3 ? `${n.slice(0, 2).join(", ")} et ${n.length - 2} autres` : n.length > 1 ? `${n.slice(0, -1).join(", ")} et ${n[n.length - 1]}` : n[0] ?? "";
  }
  /** Phrase du bilan : ce qui reste seulement sur la carte. */
  left(): string {
    const l = this.cards(), out = l.filter((c) => !c.on), n = out.reduce((s, c) => s + c.files.length, 0);
    return n ? `${plural(n, "fichier")} non ${n > 1 ? "copiés" : "copié"} (${out.map((c) => this.title(c, l)).join(", ")}) : toujours sur la carte, rien n'a été effacé.` : "";
  }
  /** Les noms écrits ici sont retenus avec leurs visages. */
  async remember() {
    if (!this.keep) return;
    for (const c of this.cards()) if (c.id && c.name.trim() && (c.ids.length > 1 || c.name.trim() !== c.card?.name)) await api.peopleName("p", c.ids, c.name.trim()).catch(() => {});
  }

  // ---------- à l'écran ----------

  private paint: (() => void) | null = null;
  private paintBusy: (() => void) | null = null;
  box(quiet = false): HTMLElement {
    const box = h("div.crew");
    const paint = () => { this.paintBusy = null; box.replaceChildren(...(this.host.wanted() ? this.parts(quiet) : [])); };
    this.paint = paint; paint();
    return box;
  }
  private parts(quiet: boolean): HTMLElement[] {
    const line = (text: string, label: string, go: () => void) => h("div.row.small.crew-line", h("span.muted.grow", text), h("button.small", { onclick: go }, label));
    const out: HTMLElement[] = [];
    if (this.state === "cherche") {
      const bar = h("i"), l = line("", "Arrêter", () => this.stop()), t = l.firstElementChild!;
      this.paintBusy = () => { const [d, n] = this.busy; bar.style.width = `${n ? (d / n) * 100 : 0}%`; t.textContent = `Je cherche les personnes, photo par photo… ${d} / ${n}. Vous pouvez continuer.`; };
      this.paintBusy();
      out.push(h("div", l, h("div.who-prog", bar)));
    }
    if (this.state === "arret") out.push(line("Recherche des personnes arrêtée.", "Reprendre", () => this.again()));
    if (this.state === "erreur" && !quiet) out.push(line("Je n'ai pas pu chercher les personnes : " + this.error, "Réessayer", () => this.again()));
    if (!this.active()) return out;
    const l = this.cards(), who = l.filter((c) => c.id).length, how = this.how;
    const simple = settings.affichage === "simple", choose = (m: How) => () => { this.mode = m; this.answered = true; this.host.typed(); this.host.render(); };
    const left = l.some((c) => !c.on) ? h("div.small.crew-left", "Les personnes décochées restent sur la carte : elles ne sont ni copiées, ni effacées.") : null;
    const keep = h("label.check.small", h("input#crew-keep", { type: "checkbox", checked: this.keep, onchange: (e: Event) => { this.keep = (e.target as HTMLInputElement).checked; } }), "Retenir ces visages et leurs noms pour la prochaine fois");
    if (simple) {
      const big = (m: How, text: string, dit: string) => h("button.choice" + (how === m && this.answered ? ".on" : ""), { onclick: choose(m) }, h("strong", text), h("span.small.muted", dit));
      out.push(h("div.crew-q" + (this.answered ? "" : ".attend"), h("strong", `J'ai trouvé ${plural(who, "personne")}. C'est le même shooting ?`),
        h("div.choices", big("dossiers", "Oui, un dossier par personne", this.host.named() ? "Chacun a son propre dossier, à son nom." : "Un seul projet, et chacun a son dossier dedans."),
          this.host.adding() ? null : big("projets", "Non, des shootings différents", "Un projet pour chaque personne."),
          big("ensemble", "Tout copier ensemble", "Un seul dossier, sans séparer."))),
        ...this.asks(l), h("div.crew-list", ...l.map((c) => this.card(c, l))));
      if (left) out.push(left);
      out.push(keep, ...(how === "projets" ? [whoKnown()] : []));
      return out;
    }
    const pick = (m: How, text: string) => h("button.small" + (how === m ? ".on.primary" : ""), { onclick: choose(m) }, text);
    out.push(h("div.card.soft",
      h("div.strong", `${plural(who, "personne")} sur ces photos`),
      ...this.asks(l),
      h("div.crew-list", ...l.map((c) => this.card(c, l))),
      h("div.strong.small", "C'est le même shooting ?"),
      h("div.row.wrap", pick("dossiers", "Oui, un dossier par personne"), this.host.adding() ? null : pick("projets", "Non, des shootings différents"), pick("ensemble", "Tout copier ensemble")),
      h("div.small.muted", how === "dossiers" ? (this.host.named() ? "Chaque personne a son propre dossier, à son nom." : "Un seul projet, avec un dossier au nom de chaque personne.") : how === "projets" ? "Un projet par personne, chacun avec son nom. Écrivez le nom de chaque personne cochée." : "Un seul dossier pour toutes les photos, comme d'habitude."),
      left, keep,
      how === "projets" ? whoKnown() : null));
    return out;
  }

  /** « C'est la même personne ? » : une seule question à la fois, jamais réuni sans réponse. */
  private asks(l: Someone[]): HTMLElement[] {
    const at = (id: string) => l.find((c) => c.id && c.id === this.root(id));
    for (const q of this.r!.asks) {
      const a = at(q.a), b = at(q.b);
      if (!a?.card || !b?.card || a === b) continue;
      return [h("div.met-line.crew-ask", faceImg(a.card), faceImg(b.card), h("div.grow.small", "C'est la même personne ?"),
        h("button.small", { onclick: () => this.join(a, b) }, "Oui"),
        h("button.small", { onclick: () => { this.r!.asks = this.r!.asks.filter((x) => x !== q); void api.peopleDiffer(q.a, q.b).catch(() => {}); this.host.render(); } }, "Non"))];
    }
    return [];
  }
  /** Réunit deux cartes ; celle qui a un nom le garde. */
  private join(a: Someone, b: Someone) {
    const [from, to] = !a.id || (b.id && b.name) || !a.name ? [a, b] : [b, a];
    this.into.set(from.id, to.id); this.host.typed(); this.host.render();
  }

  /** « Elle a déjà un dossier » : proposé, jamais imposé. */
  private home(c: Someone): HTMLElement | null {
    const at = this.host.place(), list = this.homes.get(c.id) ?? [];
    const x = list.find((y) => y.root === at.drive && y.category === at.category) ?? list.find((y) => y.root === at.drive);
    if (!x || !this.host.named() || this.how === "ensemble") return null;
    const where = x.folder.split("/").join(" › ");
    if (x.category !== at.category) return h("div.small.met-home", `A déjà un dossier : ${where}. Pour y ranger ces photos, choisissez « ${x.category === "perso" ? "Perso" : "Client"} ».`);
    const redo = (on: boolean) => () => { if (on) this.inside.set(c.id, x); else this.inside.delete(c.id); this.host.typed(); this.host.render(); };
    if (this.chosen(c) && !sameName(c.name, x.name)) return h("div.small.met-home", `✓ Ira dans : ${where}. `, h("button.mini", { onclick: redo(false) }, "Non, dans son propre dossier"));
    if (sameName(c.name, x.name)) return h("div.small.met-home", `✓ Dans son dossier, à la suite : ${where}`);
    return h("div.small.met-home", `A déjà un dossier : ${where}. `, h("button.mini", { onclick: redo(true) }, "Ranger dedans"));
  }

  private card(c: Someone, l: Someone[]): HTMLElement {
    const videos = c.files.filter((f) => f.kind === "video").length, photos = c.files.length - videos;
    const n = [photos ? plural(photos, "photo") : "", videos ? plural(videos, "vidéo") : ""].filter(Boolean).join(", ");
    const parts = [...this.into].filter(([a, b]) => b === c.id && (!a || this.r!.persons.some((p) => p.id === a)));
    return h("div.crew-card" + (c.on ? "" : ".off"),
      h("input", { type: "checkbox", checked: c.on, title: "Copier ces photos", onchange: () => { if (c.on) this.off.add(c.id); else this.off.delete(c.id); this.host.typed(); this.host.render(); } }),
      c.card ? faceImg(c.card) : h("span.crew-none", "?"),
      h("div.grow",
        c.id ? h("input.crew-name", { type: "text", list: "who-known", value: c.name, placeholder: this.title({ ...c, name: "" }, l) + " : son nom", oninput: (e: Event) => { this.names.set(c.id, (e.target as HTMLInputElement).value); this.host.typed(); } }) : h("strong", UNSURE),
        h("div.small.muted", n, c.id ? "" : " · de dos, à plusieurs, ou entre deux personnes"), this.home(c)),
      h("button.small", { title: "Voir ces photos et déplacer celles qui sont mal rangées", onclick: () => this.look(c, l) }, settings.affichage === "simple" ? "Voir ses photos" : "Voir"),
      l.length > 1 ? h("button.small", { onclick: (e: MouseEvent) => contextMenu(e, [
        ...l.filter((x) => x !== c && x.id).map((x) => ({ label: (settings.affichage === "simple" ? "" : "Réunir avec ") + this.title(x, l), action: () => this.join(c, x) })),
        ...(parts.length ? ["-" as const, { label: "Séparer à nouveau", action: () => { parts.forEach(([a]) => this.into.delete(a)); this.host.typed(); this.host.render(); } }] : []),
      ]) }, settings.affichage === "simple" ? "C'est la même personne que…" : "Réunir…") : null);
  }

  /** Les photos d'une carte ; celles choisies passent sur une autre, le RAW avec son JPEG. */
  private look(c: Someone, l: Someone[]) {
    const m = modal(this.title(c, l), { wide: true }), picked = new Set<string>();
    const say = h("span.small.muted.grow"), to = h("div.row.wrap");
    const paint = () => { say.textContent = picked.size ? `${plural(picked.size, "photo choisie", "photos choisies")} : mettre avec…` : "Cliquez sur les photos mal rangées."; to.querySelectorAll("button").forEach((b) => { b.disabled = !picked.size; }); };
    const go = (id: string) => {
      const with_ = new Set(c.files.filter((f) => picked.has(f.path)).map((f) => stem(f.path) + (f.kind === "video")));
      for (const f of c.files) if (with_.has(stem(f.path) + (f.kind === "video"))) this.moved.set(f.path, id);
      m.close(); this.host.typed(); this.host.render();
    };
    m.body.append(h("div.crew-grid", ...c.files.map((f) => {
      const b = h("button.crew-shot", { title: f.name, onclick: () => { if (!picked.delete(f.path)) picked.add(f.path); b.classList.toggle("on", picked.has(f.path)); paint(); } },
        h("img", { src: fileUrl("thumb", f.path, f.mtime), loading: "lazy", alt: "" }), h("span.small", f.name));
      return b;
    })));
    to.append(...l.filter((x) => x !== c && x.id).map((x) => h("button.small", { onclick: () => go(x.id) }, this.title(x, l))), ...(c.id ? [h("button.small", { onclick: () => go("") }, UNSURE)] : []));
    m.foot.append(say, to, h("button.primary", { onclick: () => m.close() }, "Fermer"));
    paint();
  }
}
