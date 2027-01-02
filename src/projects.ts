import { runJob } from "./jobs";
// Écran « Projets » : délais de livraison, comptes à rebours, rappels, archivage.
import { api, basename, C1Summary, Category, notify, pickFolder, Project, ProjectEntry, reveal, Status } from "./api";
import { publishTeam } from "./team";
import { deliveryDialog } from "./delivery";
import { openNewClient } from "./client-dialog";
import { exportsHint, exportsLabel, openExports } from "./retouches";
import { editFollowDialog, followLine, step } from "./suivi";
import { editDeadlineDialog, elapsed, leftDays } from "./deadline";
import { delivered, openAlbum, openAlbums, readDelivered, watchAlbums } from "./album";
import { boutonPlus, contextMenu, lieuItems } from "./menu";
import { applyValidated, fetchSelection, galleryChip, onlineReady, openGallery, selCache } from "./online";
import { ago, app, CATEGORY_ICON, CATEGORY_LABEL, confirmBox, defaultDeadline, defaultProjectName, fmtDate, h, modal, personLabel, personPlaceholder, plural, saveSettings, settings, STATUS_LABEL, toast, ymd } from "./ui";

const DAY = 86_400_000;

/** Un projet photo et sa vidéo (même import) sont regroupés. */
export interface Group { id: string; main: ProjectEntry; parts: ProjectEntry[] }

export function daysLeft(p: ProjectEntry): number | null {
  if (!p.deadlineDays || p.status === "livre") return null;
  return leftDays(p);
}
export function touched(p: ProjectEntry): boolean {
  return p.lastActivity > p.created + 10 * 60_000 || p.lastFileChange > p.created + 10 * 60_000;
}
function lastTouch(p: ProjectEntry): number { return Math.max(p.lastActivity, p.lastFileChange > p.created ? p.lastFileChange : 0); }

export class Projects {
  root: HTMLElement;
  list: ProjectEntry[] = [];
  filter: "all" | Category = "all";
  showDelivered = false;
  loading = false;

  constructor(root: HTMLElement) {
    this.root = root;
    app.onChange(() => this.refresh());
  }

  async refresh() {
    this.c1Cache.clear();
    this.loading = true;
    this.render();
    try { this.list = await api.listProjects(); } catch (e) { toast("Projets illisibles : " + e, "err"); }
    this.loading = false;
    await readDelivered();
    const fixed = await api.projectRepairs().catch(() => null);
    if (fixed?.retired.length) toast(`J'ai corrigé ${plural(fixed.retired.length, "projet")} mal reconnu${fixed.retired.length > 1 ? "s" : ""} : les dossiers de mois, d'année et de catégorie ne sont plus des projets, chaque séance a le sien.`, "ok", 9000);
    if (fixed?.flagged.length) toast(`${plural(fixed.flagged.length, "dossier")} de rangement porte${fixed.flagged.length > 1 ? "nt" : ""} une galerie ou des notes : cliquez sur « Corriger » en haut de Projets.`, "info", 9000);
    this.render();
    checkReminders(this.list);
    this.publish();
  }

  /** Tableau d'équipe : publie une fois les avancements Capture One lus. */
  async publish() {
    const photos = this.list.filter((p) => p.media !== "video" && !this.c1Cache.has(p.path) && (settings.team.dir || p.deliverCount));
    for (const p of photos) this.c1Cache.set(p.path, await api.c1Summary(p.path).catch(() => null));
    followReminders(this.list, this.c1Cache);
    this.pollSelections();
    if (settings.team.dir && settings.team.name) publishTeam(this.list, this.c1Cache);
  }

  polling = false;
  /** Sélections en ligne : relues en arrière-plan. Quand le client valide, ses photos vont toutes
   *  seules dans le dossier Sélection, et une notification le dit. */
  async pollSelections() {
    if (!onlineReady() || this.polling) return;
    void watchAlbums(this.list);
    this.polling = true;
    try { if (await this.readSelections()) this.render(); } finally { this.polling = false; }
  }

  private async readSelections(): Promise<boolean> {
    const today = ymd(new Date());
    let changed = false;
    for (const p of this.list.filter((x) => x.gallery?.id && x.status !== "livre")) {
      const before = JSON.stringify(selCache.get(p.path) ?? null);
      const s = await fetchSelection(p);
      changed ||= before !== JSON.stringify(s);
      let late = false;
      const got = await applyValidated(p, s).catch(() => { late = true; return null; });
      changed ||= !!got;
      if (got) toast(`${p.client || p.name} a choisi ses photos : ${plural(got.copied + got.already, "photo")} dans « ${basename(got.dest)} »${got.missing.length ? ` (${got.missing.length} introuvable(s))` : ""}.`, got.missing.length ? "err" : "ok", 10000);
      // Disque occupé (rangement en cours…) : on réessaie au prochain passage.
      if (late) continue;
      const key = "sel:" + p.id;
      if (s?.validated && settings.notify && !settings.notified[key]) {
        settings.notified[key] = today; saveSettings();
        notify("Sixtine Studio 8 · sélection reçue", `${p.client || p.name} a choisi ${plural(s.picked.length, "photo")}. ${p.gallery?.appliedAt ? "Elles sont déjà dans le dossier Sélection." : "Ouvrez Projets → En ligne."}`);
      }
    }
    return changed;
  }

  groups(): Group[] {
    const m = new Map<string, ProjectEntry[]>();
    for (const p of this.list.filter((x) => !x.misplaced)) (m.get(p.id) ?? m.set(p.id, []).get(p.id)!).push(p);
    return [...m.entries()].map(([id, parts]) => ({ id, parts, main: parts.find((p) => p.media === "photo") ?? parts[0] }));
  }

  /** Prévient l'accueil quand la liste change. */
  change: () => void = () => {};

  /** La seule prochaine étape d'un shooting, en mots de tous les jours : ce qu'il reste, le bouton, ce qu'il fait. */
  etape(g: Group): { dit: string; fait: string; go: () => void } {
    const p = g.main, photo = g.parts.find((x) => x.media !== "video"), c = photo && this.c1Cache.get(photo.path), qui = personLabel(p.category).toLowerCase();
    const go = () => window.dispatchEvent(new CustomEvent("planche:open", { detail: p.path }));
    if (p.status === "livre") return { dit: "Photos livrées", fait: "Revoir", go };
    if (!photo) return { dit: `${plural(p.fileCount, "vidéo")} à regarder`, fait: "Ouvrir", go };
    const n = c?.selected ?? 0, fini = c ? Math.max(c.selExported, c.selEdited) : 0, veut = p.deliverCount ?? 0;
    if (p.status === "a_livrer" || (n && fini >= Math.max(n, veut))) return { dit: "Les photos sont prêtes à partir", fait: `Livrer au ${qui}`, go: () => void openAlbum(p.path, [], () => this.refresh()) };
    if (p.gallery?.id && !n && !selCache.get(p.path)?.validated) return { dit: `Le ${qui} choisit ses photos`, fait: "Voir ses choix", go: () => openGallery(p, () => this.render()) };
    if (n && n < veut) return { dit: `${n} photos choisies sur ${veut} : il en reste ${veut - n} à choisir`, fait: "Continuer", go };
    if (n) return { dit: `Il reste ${plural(n - fini, "photo")} à retoucher sur ${n}`, fait: "Continuer", go };
    return { dit: `${plural(p.fileCount, "photo")} à trier${veut ? `, ${veut} à livrer` : ""}`, fait: g.parts.some(touched) ? "Continuer" : "Commencer", go };
  }

  render() {
    this.change();
    const gs = this.groups();
    const open = gs.filter((g) => g.main.status !== "livre");
    const late = open.filter((g) => (daysLeft(g.main) ?? 1) < 0);
    const soon = open.filter((g) => { const d = daysLeft(g.main); return d !== null && d >= 0 && d <= 3; });
    const untouched = open.filter((g) => !g.parts.some(touched));
    const shown = gs
      .filter((g) => (this.filter === "all" || g.main.category === this.filter) && (this.showDelivered || g.main.status !== "livre"))
      .sort((a, b) => (daysLeft(a.main) ?? 9999) - (daysLeft(b.main) ?? 9999) || b.main.created - a.main.created);

    this.root.replaceChildren(h("div.proj",
      h("div.proj-head.zone",
        h("h2", "Projets"),
        h("div.grow"),
        h("div.seg" + (this.filter === "all" ? ".av" : ""), { "data-g": "Montrer" }, ...(["all", "client", "evenement", "mariage", "perso"] as const).map((f) => h("button" + (this.filter === f ? ".on" : ""), { onclick: () => { this.filter = f; this.render(); } }, f === "all" ? "Tous" : CATEGORY_LABEL[f]))),
        h("label.check" + (this.showDelivered ? "" : ".av"), h("input", { type: "checkbox", checked: this.showDelivered, onchange: (e: Event) => { this.showDelivered = (e.target as HTMLInputElement).checked; this.render(); } }), "Afficher les livrés"),
        h("button.small.primary", { title: "Créer les dossiers d'un client (photos, vidéos ou les deux), puis y ranger des fichiers déjà copiés", onclick: () => openNewClient() }, "+ Nouveau client"),
        h("button.small.av", { "data-g": "Ajouter, livrer", title: "Suivre un dossier comme projet : client, mariage, événement ou shooting perso avec un modèle", onclick: () => this.newProject() }, "+ Nouveau projet"),
        h("button.small.av", { title: "Envoyer un lien pour livrer les photos finies, depuis n'importe quel dossier", onclick: () => void openAlbums() }, "Livrer des photos…"),
        h("button.icon.av", { title: "Actualiser", onclick: () => this.refresh() }, "↻"), boutonPlus(undefined, ".si")),
      h("div.kpis",
        kpi(late.length, "en retard", "late"), kpi(soon.length, "à livrer sous 3 jours", "warn"),
        kpi(untouched.length, "pas encore touchés", "idle"), kpi(open.length, "en cours", "")),
      !this.loading && !this.list.length ? h("div.card.soft.center",
        h("p.strong", "Aucun projet trouvé sur les disques branchés"),
        h("p.muted", "Cliquez sur « + Nouveau client » pour créer un client et lui donner ses photos. Les imports et les dossiers déjà rangés dans PHOTOS et VIDEOS (CLIENTS, MARIAGES, EVENEMENTS, PERSO) deviennent aussi des projets, tout seuls.")) : null,
      this.loading && !this.list.length ? h("div.loading", h("div.spinner"), "Recherche des projets sur les disques…") : null,
      ...this.list.filter((p) => p.misplaced).map((p) => this.misplacedRow(p)),
      h("div.plist", ...shown.map((g) => this.row(g))),
      !this.loading && this.list.length && !shown.length ? h("p.muted.center", "Aucun projet dans ce filtre. Cochez « Afficher les livrés » pour voir les anciens.") : null,
    ));
  }

  row(g: Group): HTMLElement {
    const p = g.main;
    const left = daysLeft(p);
    const isTouched = g.parts.some(touched);
    const pill = p.status === "livre" ? h("span.pill.ok", "Livré " + (p.deliveredAt ? fmtDate(p.deliveredAt) : ""))
      : left === null ? h("span.pill", "Sans délai")
        : h("span.pill" + (left < 0 ? ".late" : left <= 2 ? ".warn" : ""), left < 0 ? `En retard · ${plural(-left, "jour")}` : left === 0 ? "Aujourd'hui" : `J-${left}`);
    const bar = p.deadlineDays && p.status !== "livre"
      ? h("div.tl", h("div.tl-fill" + ((left ?? 1) < 0 ? ".late" : (left ?? 9) <= 2 ? ".warn" : ""), { style: `width:${Math.min(100, Math.max(3, elapsed(p) * 100))}%` }))
      : null;
    const statusSel = h("select.small.av", { "data-g": "Où en est ce projet", "data-nom": "Statut", onchange: (e: Event) => this.setStatus(g, (e.target as HTMLSelectElement).value as Status) },
      ...Object.entries(STATUS_LABEL).map(([v, t]) => h("option", { value: v, selected: p.status === v }, t)));
    const archives = app.archives(), e = this.etape(g);
    const dit = h("div.si.etape-dit", e.dit), suite = h("button.etape", { onclick: () => this.etape(g).go() }, e.fait + " →");
    return h("div.prow.zone." + p.category, { oncontextmenu: (ev: MouseEvent) => contextMenu(ev, lieuItems(p.path)) },
      h("div.pcat", { title: CATEGORY_LABEL[p.category] }, CATEGORY_ICON[p.category]),
      h("div.pmain",
        h("div.pname", p.name, p.client && p.category !== "perso" && !p.name.includes(p.client) ? h("span.muted", " · " + p.client) : null),
        h("div.small.muted",
          CATEGORY_LABEL[p.category], p.category === "perso" && p.client ? h("span.model", " · Modèle : ", h("strong", p.client)) : null, " · shooting du ", p.shootDate ? fmtDate(new Date(p.shootDate + "T12:00").getTime()) : "?", " · ", p.driveName,
          " · ", g.parts.map((x) => `${x.media === "video" ? "vidéo" : "photos"} (${x.fileCount})`).join(" + ")),
        bar,
        this.c1Badge(g, () => { const e = this.etape(g); dit.textContent = e.dit; suite.textContent = e.fait + " →"; this.change(); }),
        galleryChip(p, selCache.get(p.path)),
        dit,
        h("div.small" + (isTouched || p.status === "livre" ? ".muted" : ".idle-text"), isTouched ? "Dernière activité " + ago(Math.max(...g.parts.map(lastTouch))) : p.status === "livre" ? "" : "Pas encore touché depuis l'import · " + ago(p.created)),
      ),
      h("div.pside",
        pill,
        statusSel,
        h("div.row.si", suite, boutonPlus(undefined, ".small", "Plus")),
        h("div.row",
          h("button.small.av", { "data-g": "Les photos", "data-nom": "Ouvrir les photos", title: "Ouvrir pour trier", onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: p.path })) }, "Ouvrir"),
          h("button.small.av", { "data-nom": "Suivi : photos à livrer, qui retouche", title: `${personLabel(p.category)}, photos à livrer et personne qui retouche`, onclick: () => this.editFollow(g) }, "Suivi"),
          p.media !== "video" ? h("button.small.av" + (p.gallery?.id ? ".on" : ""), { "data-g": "Le " + personLabel(p.category).toLowerCase(), "data-nom": "Faire choisir ses photos en ligne", title: `Envoyer un lien au ${personLabel(p.category).toLowerCase()} pour choisir ses photos`, onclick: () => openGallery(p, () => this.render()) }, "En ligne") : null,
          h("button.small.av" + (p.album?.url || delivered.has(p.path) ? ".on" : ""), { title: `Livrer les photos finies au ${personLabel(p.category).toLowerCase()} : un album en ligne, à télécharger en haute définition`, onclick: () => void openAlbum(p.path, [], () => this.refresh()) }, `Livrer au ${personLabel(p.category).toLowerCase()}`),
          p.media !== "video" ? h("button.small.av", { "data-nom": "Vérifier la livraison", title: `Comparer les photos retouchées avec la sélection du ${personLabel(p.category).toLowerCase()}`, onclick: () => deliveryDialog(p.path, p.name, async () => {
            await api.updateProject(p.path, { status: "livre", deliveredAt: Date.now() }).then(() => toast("Projet marqué livré", "ok"), (e) => toast("Échec : " + e, "err"));
            this.refresh();
          }) }, "Livraison") : null,
          ...g.parts.map((x) => h("button.small.av", { title: exportsHint(x), onclick: () => void openExports(x.path, x) }, exportsLabel(x))),
          h("button.small.av", { "data-g": "Le projet", "data-nom": "Changer le délai", title: "Changer le délai (express, délai supplémentaire…), compté depuis le jour du shooting", onclick: () => this.editDeadline(g) }, "Délai"),
          h("button.small.av", { "data-nom": "Changer le type (client, mariage, perso…)", title: "Corriger le type : client, mariage, événement ou perso", onclick: () => changeTypeDialog(p, async (patch) => { const ok = await this.save(g, patch); if (ok) { delete settings.notified[g.id]; saveSettings(); } return ok; }) }, "Type…"),
          h("button.small.av", { "data-nom": "Ne plus suivre ce projet", title: "Ne plus suivre ce dossier comme projet (les fichiers ne bougent pas)", onclick: async () => { if (await untrackProject(g.parts.map((x) => x.path), p)) this.refresh(); } }, "Ne plus suivre"),
          h("button.small.av", { "data-nom": "Voir le dossier sur le disque", title: "Afficher dans le Finder / l'Explorateur", onclick: () => reveal(p.path) }, "⧉"),
          p.status === "livre" && archives.length ? h("button.small.av", { "data-nom": p.archivedAt ? "Archivé" : "Archiver sur un autre disque", title: "Copier ce projet sur le disque d'archive", onclick: () => this.archive(g) }, p.archivedAt ? "Archivé ✓" : "Archiver") : null)),
    );
  }

  /** Fiche posée sur un dossier de rangement (mois, catégorie…) qui porte une galerie ou des notes. */
  misplacedRow(p: ProjectEntry): HTMLElement {
    const name = basename(p.path).trim();
    return h("div.card.soft.warn-card",
      h("div.strong", `⚠ « ${name} » n'est pas une séance`),
      h("div.small.muted", p.misplaced!.reason, " Il était suivi comme un projet", p.gallery?.id ? " et a une galerie en ligne" : "", p.notes ? " et des notes" : "", "."),
      h("div.row",
        h("button.small.primary", { onclick: () => this.fixMisplaced(p) }, "Corriger"),
        h("button.small", { onclick: () => reveal(p.path) }, "⧉")));
  }

  fixMisplaced(p: ProjectEntry) {
    const name = basename(p.path).trim();
    const m = modal(`Corriger « ${name} »`);
    let target: string | null = p.misplaced!.shoots[0] ?? null;
    const list = h("div.col");
    const paint = () => list.replaceChildren(...p.misplaced!.shoots.map((s) => h("label.check", h("input", { type: "radio", name: "fixto", checked: s === target, onchange: () => { target = s; } }), basename(s).trim())));
    const ok = h("button.primary", { onclick: async () => {
      (ok as HTMLButtonElement).disabled = true;
      try {
        await api.fixMisplacedProject(p.path, target);
        m.close(); toast(target ? `Galerie et notes rattachées à « ${basename(target).trim()} »` : `« ${name} » n'est plus un projet`, "ok"); this.refresh();
      } catch (e) { toast("Correction impossible : " + e, "err", 8000); (ok as HTMLButtonElement).disabled = false; }
    } }, "Rattacher à cette séance");
    const drop = p.gallery?.id ? null : h("button", { onclick: async () => {
      try { await api.fixMisplacedProject(p.path, null); m.close(); toast(`« ${name} » n'est plus un projet`, "ok"); this.refresh(); } catch (e) { toast("Correction impossible : " + e, "err", 8000); }
    } }, "Ne plus le suivre");
    m.body.append(
      h("p", p.misplaced!.reason, " Ses données (", [p.gallery?.id ? "galerie en ligne" : "", p.notes ? "notes" : "", p.client ? "client" : "", p.assignee ? "retoucheur" : ""].filter(Boolean).join(", ") || "réglages", ") peuvent passer à la bonne séance :"),
      p.misplaced!.shoots.length ? list : h("p.muted", "Aucune séance trouvée dessous."),
      h("p.small.muted", "La fiche du dossier n'est pas effacée : elle est renommée « .planche.json.ancien »."));
    if (!p.misplaced!.shoots.length) (ok as HTMLButtonElement).disabled = true;
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), drop ?? h("span"), h("div.grow"), ok);
    paint();
  }

  c1Cache = new Map<string, C1Summary | null>();
  /** Avancement de la retouche (Capture One), lu en arrière-plan. */
  c1Badge(g: Group, lu: () => void): HTMLElement {
    const part = g.parts.find((x) => x.media !== "video");
    const el = h("div.c1-wrap");
    const fill = (c: C1Summary | null) => {
      const follow = followLine(g.main, c);
      const pct = c && c.total ? Math.round((c.edited / c.total) * 100) : 0;
      el.replaceChildren(
        follow ?? h("span"),
        c && c.total && c.edited && !g.main.deliverCount ? h("div.small.c1-prog", h("span", `✎ Retouche ${c.edited}/${c.total}`, c.exported ? ` · ✓ ${c.exported} exportées` : ""), h("span.mini-bar", h("span", { style: `width:${pct}%` }))) : h("span"));
    };
    if (!part) { fill(null); return el; }
    if (this.c1Cache.has(part.path)) fill(this.c1Cache.get(part.path)!);
    else { fill(null); api.c1Summary(part.path).then((c) => { this.c1Cache.set(part.path, c); fill(c); lu(); }, () => this.c1Cache.set(part.path, null)); }
    return el;
  }

  editFollow(g: Group) {
    const part = g.parts.find((x) => x.media !== "video");
    editFollowDialog(g.main, part ? this.c1Cache.get(part.path) : null, async (patch) => {
      if (!(await this.save(g, patch))) return;
      if (part) this.c1Cache.delete(part.path);
      toast("Suivi enregistré", "ok");
      this.publish();
    });
  }

  /** N'envoie que les champs modifiés : le reste est relu sur le disque. Faux : pas enregistré partout. */
  async save(g: Group, patch: Partial<Project>): Promise<boolean> {
    let ok = true;
    for (const part of g.parts) {
      try {
        await api.updateProject(part.path, patch);
        Object.assign(part, patch);
      } catch (e) { toast("Échec : " + e, "err"); ok = false; }
    }
    this.render();
    return ok;
  }

  async setStatus(g: Group, s: Status) {
    const ok = await this.save(g, { status: s, deliveredAt: s === "livre" ? Date.now() : null, lastActivity: Date.now() });
    if (ok) toast(`${g.main.name} : ${STATUS_LABEL[s]}`, "ok");
  }

  editDeadline(g: Group) {
    editDeadlineDialog(g.main, async (patch) => {
      if (!(await this.save(g, patch))) return;
      delete settings.notified[g.id]; saveSettings();
      toast(patch.deadlineDays ? "Nouveau délai : " + plural(patch.deadlineDays, "jour") + " après le shooting" : "Délai retiré", "ok");
    });
  }

  /** « Nouveau projet » : un dossier existant devient un projet suivi (client, mariage, événement ou perso). */
  newProject() {
    const m = modal("Nouveau projet");
    let folder = "", cat: Category = "perso", nameAuto = true;
    let days: number | null = defaultDeadline(cat);
    const path = h("div.path.grow", "Aucun dossier choisi");
    const name = h("input", { id: "np-name", type: "text", placeholder: "Awa" }) as HTMLInputElement;
    const person = h("input", { id: "np-person", type: "text" }) as HTMLInputElement;
    const personSpan = h("span");
    const daysIn = h("input.num", { id: "np-days", type: "number", min: 1, max: 730 }) as HTMLInputElement;
    const ok = h("button.primary", { id: "np-ok" }, "Créer le projet") as HTMLButtonElement;
    const types = h("div.types.small-types");
    const sync = () => {
      types.replaceChildren(...(["client", "mariage", "evenement", "perso"] as Category[]).map((c) => h("button.type." + c + (cat === c ? ".on" : ""), { onclick: () => {
        cat = c; days = defaultDeadline(c); if (nameAuto) autoName(); sync();
      } }, h("span.type-ico", CATEGORY_ICON[c]), h("span", CATEGORY_LABEL[c]))));
      personSpan.textContent = `Nom du ${personLabel(cat).toLowerCase()} (obligatoire)`;
      person.placeholder = personPlaceholder(cat);
      daysIn.value = days ? String(days) : "";
      ok.disabled = !folder || !person.value.trim() || !name.value.trim();
    };
    const autoName = () => { name.value = person.value.trim() ? defaultProjectName(cat, person.value) : folder ? basename(folder) : ""; };
    person.addEventListener("input", () => { if (nameAuto) autoName(); sync(); });
    name.addEventListener("input", () => { nameAuto = !name.value.trim(); sync(); });
    daysIn.addEventListener("input", () => { const v = Math.round(+daysIn.value); days = v > 0 ? v : null; });
    m.body.append(
      h("label.field", h("span", "Dossier des photos"), h("div.row", path, h("button.small", { onclick: async () => {
        const p = await pickFolder("Dossier du shooting (déjà sur le disque)");
        if (!p) return;
        const found = await api.projectOf(p).catch(() => null);
        if (found && found[0] !== p) { toast(`Ce dossier fait déjà partie du projet « ${found[1].name} ». Choisissez le dossier de la séance.`, "err"); return; }
        folder = p; path.textContent = p;
        if (found) {
          // Déjà un projet : on reprend ses réglages au lieu de les écraser.
          const e = found[1];
          cat = e.category; days = e.deadlineDays ?? null; person.value = e.client ?? ""; name.value = e.name; nameAuto = false;
          ok.textContent = "Enregistrer";
          toast("Ce dossier est déjà un projet : ses réglages sont repris", "ok");
        } else {
          ok.textContent = "Créer le projet";
          if (nameAuto && !person.value.trim()) name.value = basename(p);
        }
        sync();
      } }, "Choisir…"))),
      h("label.field", h("span", "Type"), types),
      h("label.field", personSpan, person),
      h("label.field", h("span", "Nom du projet (libre)"), name),
      h("div.row.wrap",
        h("label.field.inline", h("span", "Délai"), daysIn, h("span", "jours après le shooting")),
        h("button.small", { onclick: () => { days = null; sync(); } }, "Sans délai")),
      h("p.small.muted", "Le dossier et ses photos ne sont ni déplacés ni renommés : ils sont seulement suivis dans Projets."));
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        await api.trackProject(folder, cat, "photo");
        await api.updateProject(folder, { category: cat, name: name.value.trim(), client: person.value.trim(), deadlineDays: days });
        m.close();
        toast(`Projet « ${name.value.trim()} » ajouté`, "ok");
        if (this.filter !== "all") this.filter = cat;
        this.refresh();
      } catch (e) { toast("Création impossible : " + e, "err"); ok.disabled = false; }
    };
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), h("div.grow"), ok);
    sync();
  }

  async archive(g: Group) {
    const archives = app.archives();
    const target = archives[0];
    if (!(await confirmBox("Archiver", `Copier « ${g.main.name} » (${g.parts.length > 1 ? "photos et vidéos" : g.main.media === "video" ? "vidéos" : "photos"}) sur ${target.config!.name} ? La copie est vérifiée ; rien n'est supprimé du disque Baladeur.`, "Archiver"))) return;
    try {
      let copied = 0, failed = 0;
      for (const part of g.parts) {
        const r = await runJob(`Archivage « ${part.name} » → ${target.config!.name}`, (job) => api.archiveProject(part.path, target.path, job),
          (x) => `${plural(x.copied, "fichier")} archivé(s)${x.failed.length ? ` · ${x.failed.length} en échec` : ""}`);
        copied += r.copied; failed += r.failed.length;
      }
      toast(failed ? `${failed} fichiers en échec pendant l'archivage` : `Archivé et vérifié : ${plural(copied, "fichier")}`, failed ? "err" : "ok", 7000);
      this.refresh();
    } catch (e) { toast("Archivage impossible : " + e, "err"); }
  }
}

/** « Type… » : corriger le type d'un projet (client, mariage, événement, perso).
 *  En passant en perso, on propose de retirer le délai (pas de rappel pour un projet perso).
 *  `onPatch` rend faux si rien n'a été enregistré. */
export function changeTypeDialog(p: Project, onPatch: (patch: Partial<Project>) => unknown) {
  const m = modal("Type du projet");
  let cat: Category = p.category;
  let keepDeadline = false;
  const types = h("div.types.small-types");
  const extra = h("div");
  const ok = h("button.primary", "Enregistrer") as HTMLButtonElement;
  const sync = () => {
    types.replaceChildren(...(["client", "mariage", "evenement", "perso"] as Category[]).map((c) => h("button.type." + c + (cat === c ? ".on" : ""), { onclick: () => { cat = c; sync(); } },
      h("span.type-ico", CATEGORY_ICON[c]), h("span", CATEGORY_LABEL[c]))));
    // Délai en cours et passage en perso : on demande s'il faut le garder.
    extra.replaceChildren(cat === "perso" && p.category !== "perso" && p.deadlineDays ? h("div.row.wrap",
      h("span.small", `Délai actuel : ${plural(p.deadlineDays, "jour")} après le shooting.`),
      h("button.small" + (!keepDeadline ? ".on" : ""), { onclick: () => { keepDeadline = false; sync(); } }, "Sans délai"),
      h("button.small" + (keepDeadline ? ".on" : ""), { onclick: () => { keepDeadline = true; sync(); } }, "Garder le délai")) : null);
    ok.disabled = cat === p.category;
  };
  ok.onclick = async () => {
    const patch: Partial<Project> = { category: cat };
    if (cat === "perso" && p.category !== "perso" && p.deadlineDays && !keepDeadline) patch.deadlineDays = null;
    m.close();
    if ((await onPatch(patch)) === false) return;
    toast(`Type : ${CATEGORY_LABEL[cat]}${patch.deadlineDays === null ? " · sans délai" : ""}`, "ok");
  };
  m.body.append(types, extra, h("p.small.muted", `Le dossier ne bouge pas. ${personLabel(cat)} : le nom de la personne reste le même.`));
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), h("div.grow"), ok);
  sync();
}

/** « Ne plus suivre » : enlève la fiche du projet, les fichiers ne bougent pas. Renvoie true si fait. */
export async function untrackProject(paths: string[], p: Project): Promise<boolean> {
  if (p.gallery?.id) { toast("Une galerie est en ligne pour ce projet : supprimez d'abord la galerie (bouton « En ligne »).", "err", 8000); return false; }
  if (!(await confirmBox("Ne plus suivre", `« ${p.name} » ne sera plus un projet : plus de délai ni de rappel. Les photos et vidéos restent dans leur dossier, rien n'est supprimé.`, "Ne plus suivre"))) return false;
  try {
    for (const path of paths) await api.untrackProject(path);
    toast(`« ${p.name} » n'est plus suivi`, "ok");
    window.dispatchEvent(new CustomEvent("planche:fs-changed"));
    return true;
  } catch (e) { toast("Impossible : " + e, "err", 8000); return false; }
}

function kpi(n: number, label: string, cls: string) {
  return h("div.kpi" + (cls ? "." + cls : "") + (n ? "" : ".zero"), h("div.kpi-n", String(n)), h("div.kpi-l", label));
}

/** Rappels : une notification par projet et par jour au maximum. */
export function checkReminders(list: ProjectEntry[]) {
  if (!settings.notify) return;
  const today = ymd(new Date());
  const msgs: string[] = [];
  const seen = new Set<string>();
  for (const p of list) {
    if (seen.has(p.id) || p.status === "livre" || !p.deadlineDays) continue;
    seen.add(p.id);
    if (settings.notified[p.id] === today) continue;
    const left = daysLeft(p)!;
    const parts = list.filter((x) => x.id === p.id);
    const isTouched = parts.some(touched);
    const age = Math.floor((Date.now() - p.created) / DAY);
    let msg = "";
    if (left < 0) msg = `${p.name} : en retard de ${plural(-left, "jour")}`;
    else if (left <= 2) msg = `${p.name} : livraison ${left === 0 ? "aujourd'hui" : `dans ${plural(left, "jour")}`}${isTouched ? "" : ", pas encore touché"}`;
    else if (!isTouched && age >= 2) msg = `${p.name} : pas touché depuis ${plural(age, "jour")} (livraison dans ${plural(left, "jour")})`;
    if (msg) { msgs.push(msg); settings.notified[p.id] = today; }
  }
  if (!msgs.length) return;
  saveSettings();
  if (msgs.length <= 3) msgs.forEach((m) => notify("Sixtine Studio 8 · rappel", m));
  else notify(`Sixtine Studio 8 · ${msgs.length} projets à surveiller`, msgs.slice(0, 4).join("\n") + (msgs.length > 4 ? "\n…" : ""));
}

/** Relances du suivi : sélection attendue, retouche finie à livrer. Une fois par jour et par projet. */
export function followReminders(list: ProjectEntry[], c1: Map<string, C1Summary | null>) {
  if (!settings.notify) return;
  const today = ymd(new Date());
  const msgs: string[] = [];
  for (const p of list) {
    if (p.media === "video" || !p.deliverCount || p.status === "livre") continue;
    const key = "suivi:" + p.id;
    if (settings.notified[key] === today) continue;
    const c = c1.get(p.path);
    const st = step(p, c);
    const who = p.assignee ? ` (${p.assignee})` : "";
    const age = Math.floor((Date.now() - p.created) / DAY);
    let msg = "";
    if (st === "pret") msg = `${p.name} : les ${p.deliverCount} photos sont retouchées, prêtes à livrer${who}`;
    else if (st === "retouche" && c) { const l = daysLeft(p); if (l !== null && l <= 3) msg = `${p.name} : retouche ${Math.max(c.selEdited, c.selExported)}/${c.selected}, livraison ${l < 0 ? "en retard" : l === 0 ? "aujourd'hui" : `dans ${plural(l, "jour")}`}${who}`; }
    else if ((st === "selection" || st === "selection_part") && age >= 3) msg = `${p.name} : sélection du ${personLabel(p.category).toLowerCase()} ${c?.selected ? `incomplète (${c.selected}/${p.deliverCount})` : "toujours attendue"}`;
    if (msg) { msgs.push(msg); settings.notified[key] = today; }
  }
  if (!msgs.length) return;
  saveSettings();
  if (msgs.length <= 3) msgs.forEach((m) => notify("Sixtine Studio 8 · suivi", m));
  else notify(`Sixtine Studio 8 · ${msgs.length} projets à suivre`, msgs.slice(0, 4).join("\n") + "\n…");
}
