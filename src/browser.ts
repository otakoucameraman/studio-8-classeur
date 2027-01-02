// Écran « Trier » : dossiers, grille de vignettes, visionneuse, étoiles et couleurs.
import { openMenage } from "./menage";
import { hasLook } from "./looks";
import { canLook } from "./looks-page";
import { folderIcon, kindKeyOf, MAIN_KINDS, setFolderColor, setFolderKind, symbolSvg, TONES } from "./icons";
import { askName, boutonPlus, contextMenu, MenuItem } from "./menu";
import { binFiles, orWipe, runJob, wipeFiles } from "./jobs";
import { arrive } from "./mois";
import { cleanUnused, setDriveRole } from "./settings-view";
import { deliveryDialog } from "./delivery";
import { editFollowDialog, followLine } from "./suivi";
import { dueDate, editDeadlineDialog, leftDays } from "./deadline";
import { api, basename, C1Summary, OpReport, Color, COLORS, dirname, Entry, fileUrl, isTauri, join, pickFolder, Project, reveal } from "./api";
import { learnAct, unlearnMove, usual } from "./learn";
import { openExport, PhotoHome } from "./export-dialog";
import { basculer, plier } from "./ecrans";
import { openOrganizer } from "./organize";
import { openReview } from "./review";
import { disque, proposerArchive } from "./archive";
import { openTri, TriHost, triVif } from "./tri-complet";
import { activeChips, Filters, Host, rateBar, renderPanel, Shots, sideTabs, sortControl, sorter } from "./filters";
import { clientPicks, clientRemarks, pickKey, remarkBadges, remarkCard, recoverSelection, sendToClient } from "./online";
import { delivered, openAlbum } from "./album";
import { isFilm } from "./films";
import { Who } from "./people";
import { changeTypeDialog, untrackProject } from "./projects";
import { openAssignClient } from "./client-dialog";
import { openInC1, exportsHint, exportsLabel, guardExports, openExports, putInSelection, rekeyFolders, screens } from "./retouches";
import {
  $, app, ago, CATEGORY_LABEL, colorApart, confirmBox, exportDest, finishedHint, hasExportsPlace, isExportsPlace, isUnfinished, personLabel, fmtDate, fmtDateTime, fmtSize, h, modal, plural, saveSettings,
  settings, shootTitle, stars, STATUS_LABEL, toast, accessHelp, followPath, isTyping, lasso, macRightClick, chiffre } from "./ui";

type Undo =
  | { t: "meta"; items: { path: string; rating: number; label: Color | null }[] }
  | { t: "moves"; moves: [string, string][]; what: string; tries?: number }
  | { t: "renames"; moves: [string, string][] }
  | { t: "rename"; from: string; to: string };
/** Presse-papiers interne : Ctrl+C / Ctrl+X puis Ctrl+V dans un autre dossier. */
let clip: { mode: "copy" | "cut"; paths: Set<string> } | null = null;
/** Ce qu'on est en train de glisser. */
let dragging: string[] = [];
const sepOf = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const isInside = (p: string, parent: string) => p === parent || p.startsWith(parent + sepOf(parent));
const GAP = 10;
const META_H = 30;

const KEY_OF: Record<Color, string> = { red: "6", yellow: "7", green: "8", blue: "9", purple: "V" };

export class Browser {
  root: HTMLElement;
  folder: string | null = null;
  recursive = false;
  all: Entry[] = [];
  view: Entry[] = [];
  sel = new Set<string>();
  cur = -1;
  anchor = -1;
  /** Étoiles, couleurs, rubriques du panneau Filtres et recherche avancée. */
  f = new Filters();
  shots = new Shots();
  filter = { rejected: "all" as "all" | "hide" | "only", c1: "all" as "all" | "todo" | "edited" | "exported", kind: "all" as "all" | "photo" | "video", picked: false, text: "" };
  project: [string, Project] | null = null;
  undo: Undo[] = [];
  cols = 1; cellW = 180; cellH = 160;
  cells = new Map<number, HTMLElement>();
  videoFailed = new Set<string>();
  hasC1 = false;
  hasPicked = false;
  followCache = new Map<string, { t: number; c: C1Summary }>();
  videoQueue: Entry[] = [];
  videoBusy = 0;
  viewer: Viewer | null = null;
  /** Vue du centre : grille, grande image ou comparaison (la grille devient alors la pellicule du bas). */
  vue: "grille" | "image" | "comparer" = settings.trierVue;
  centre: Viewer | null = null;
  vues = h("div.seg.vues");
  grand = h("div.grand");
  milieu = h("div.grid-wrap");
  infoTimer = 0;
  loading = false;

  side = h("aside.side");
  sideBody = h("div");
  panel = h("div.fpanel");
  who = new Who({ f: this.f, pool: () => this.all, change: () => this.refilter(), client: () => this.project?.[1].client ?? "",
    go: (p) => { this.openTree(dirname(p)); this.f.clear(); this.filter = { rejected: "all", c1: "all", kind: "all", picked: false, text: "" }; void this.open(p); },
    together: (id, name) => void this.openTogether(id, name), tab: () => this.tabs.show(2),
    renamed: (from, id, name) => { if (this.together && from.includes(this.together.id)) { Object.assign(this.together, { id, name }); this.renderCrumbs(); } } });
  /** Toutes les photos d'une personne, venues de plusieurs dossiers (aucun dossier ouvert). */
  together: { id: string; name: string; homes?: PhotoHome[] } | null = null;
  tabs = sideTabs(this.side, this.sideBody, this.panel, () => this.renderPanel(), this.who.box);
  host: Host<Entry> = { f: this.f, pool: () => this.all, shot: (x) => this.shots.get(x), progress: () => this.shots.progress, change: () => this.refilter(), found: () => this.view.length };
  tree = h("div.tree");
  baskets = h("div.baskets");
  crumbs = h("div.crumbs");
  grid = h("div.grid", { tabIndex: 0 });
  sizer = h("div.sizer");
  info = h("aside.info.zone");
  status = h("div.statusbar");
  filterBar = h("div.filters");
  empty = h("div.empty");
  folders = h("div.folders", { style: "display:none" });
  subdirs: { name: string; path: string }[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    this.grid.append(this.sizer);
    lasso(this.grid, ".cell", (add) => {
      const base = add ? [...this.sel] : [];
      return (_hit, a) => {
        const W = this.cellW + GAP, H = this.cellH + GAP, c0 = Math.max(0, Math.ceil((a.x0 - W) / W)), c1 = Math.min(this.cols - 1, Math.floor((a.x1 - GAP) / W)), r0 = Math.max(0, Math.ceil((a.y0 - H) / H)), r1 = Math.floor((a.y1 - GAP) / H);
        this.sel = new Set(base); this.autoSel = ""; let first = -1;
        for (let r = r0; r <= r1 && r * this.cols < this.view.length; r++) for (let c = c0; c <= c1; c++) { const i = r * this.cols + c; if (i < this.view.length) { this.sel.add(this.view[i].path); if (first < 0) first = i; } }
        if (first >= 0) this.cur = this.anchor = first;
        this.repaint(); this.scheduleInfo();
      };
    });
    this.grid.addEventListener("contextmenu", (ev) => this.areaMenu(ev));
    // Un rangement en arrière-plan a déplacé le dossier affiché : on le suit à sa nouvelle place.
    window.addEventListener("planche:picked", () => void this.refreshPicked());
    window.addEventListener("planche:moved", (e) => {
      const to = this.folder && followPath(this.folder, (e as CustomEvent<[string, string][]>).detail);
      if (!to || to === this.folder) return;
      this.viewer?.close();
      void this.open(to);
    });
    window.addEventListener("planche:refresh-tree", () => this.reload([...this.tree.querySelectorAll<HTMLElement>("[data-path]")].map((e) => e.dataset.path!)));
    this.folders.addEventListener("contextmenu", (ev) => { if (ev.target === this.folders) this.areaMenu(ev); });
    this.milieu.append(this.folders, this.grand, h("div.grid-area", this.grid, this.empty));
    root.append(
      this.side,
      h("section.center", h("div.toolbar.zone", h("div.haut", this.crumbs, this.vues), this.filterBar), this.milieu, this.status),
      this.info,
    );
    this.buildSide();
    this.buildFilters();
    this.poserVue(this.vue, false);
    // Deuxième écran ouvert : la grande image y est, la grille reste ici. Fermé : la vue d'avant revient.
    window.addEventListener("planche:ecran", (e) => this.poserVue((e as CustomEvent<boolean>).detail ? "grille" : settings.trierVue, false));
    // Un autre onglet s'ouvre : la vidéo de la grande image se tait.
    new MutationObserver(() => { if (!this.visible) this.centre?.pause(); }).observe(root, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("planche:vue", (e) => this.poserVue((e as CustomEvent<Browser["vue"]>).detail));
    this.grid.addEventListener("wheel", (e) => { if (this.film && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); this.grid.scrollLeft += e.deltaY; } }, { passive: false });
    let raf = 0;
    this.grid.addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; this.render(); }); }, { passive: true });
    new ResizeObserver(() => { const w = this.cellW, c = this.cols; this.layout(); if (w === this.cellW && c === this.cols) return this.render(); if (this.film) this.scrollIntoView(Math.max(0, this.cur)); this.render(true); }).observe(this.grid);
    document.addEventListener("keydown", (e) => this.onKey(e));
    window.addEventListener("planche:affichage", () => { this.autres = null; this.tabs.show(0); this.buildSide(); this.buildFilters(); this.scheduleInfo(); });
    app.onChange(() => { this.buildSide(); if (!this.folder) this.showEmpty(); });
    this.showEmpty();
    // Clients et retouches mises à l'abri : mêmes Ctrl+Z et rafraîchissement que les déplacements faits ici.
    screens.moved = (moves) => { this.undo.push({ t: "moves", moves, what: plural(moves.length, "élément") }); };
    screens.undone = (moves) => { this.undo = this.undo.filter((u) => u.t !== "moves" || u.moves !== moves); };
    screens.refresh = (dirs) => this.reload(dirs);
  }

  get visible() { return this.root.classList.contains("active"); }

  // ---------- panneau gauche ----------

  private autres: boolean | null = null;
  buildSide() {
    const vols = app.volumes;
    const disks = h("div.side-sec", h("h3", "Disques"),
        vols.length ? vols.map((v) => h("div.node.vol", { onclick: () => this.openTree(v.path), title: "Clic droit : dire si c'est un baladeur ou une archive",
          oncontextmenu: (ev: MouseEvent) => { ev.preventDefault(); contextMenu(ev, [
            { label: (v.config?.role === "baladeur" ? "✓ " : "") + "C'est un baladeur (disque de travail)", action: () => setDriveRole(v, "baladeur") },
            { label: (v.config?.role === "archive" ? "✓ " : "") + "C'est une archive", action: () => setDriveRole(v, "archive") },
            "-",
            { label: "🔭 Faire de la place…", disabled: v.isCard, action: () => void openMenage(v.path) },
            { label: "Supprimer les dossiers vides…", disabled: !v.config, action: () => cleanUnused(v) },
          ]); } },
          h("span.ico", v.isCard ? "▣" : v.config?.role === "archive" ? "⛁" : "⛀"),
          h("span.grow", v.config?.name ?? v.name),
          v.config ? h("span.tag." + v.config.role, v.config.role === "archive" ? "Archive" : "Baladeur") : v.isCard ? h("span.tag.carte", "Carte") : h("span.tag.carte", { title: "Clic droit pour choisir" }, "Rôle ?"),
        )) : h("div.muted.small", "Aucun disque externe"));
    const folders = h("div.side-sec", h("h3", "Dossiers", h("button.mini", { title: "Ouvrir un dossier…", onclick: async () => { const p = await pickFolder("Ouvrir un dossier"); if (p) { this.openTree(p); this.open(p); } } }, "＋")), this.tree, h("button.small.mn-side", { title: "Voir ce qui prend de la place, et supprimer ce qu'on a oublié", onclick: () => void openMenage() }, "🔭 Faire de la place…"));
    const favs = h("div.side-sec", h("h3", "Favoris", this.folder ? h("button.mini", { title: "Ajouter le dossier courant", onclick: () => this.toggleFavorite() }, settings.favorites.includes(this.folder) ? "★" : "☆") : null),
        settings.favorites.length ? settings.favorites.map((f) => h("div.node", { onclick: () => this.open(f), title: f }, h("span.ico", "★"), h("span.grow", basename(f))))
          : h("div.muted.small", "☆ pour garder un dossier ici"));
    const baskets = h("div.side-sec", h("h3", "Paniers", h("span.muted.small", "copier par couleur")), this.baskets);
    // Affichage simple : l'onglet Dossiers ne montre que les dossiers ; le reste est sur une seule ligne, dépliée tant qu'aucun dossier n'est ouvert.
    this.sideBody.replaceChildren(...(settings.affichage !== "simple" ? [disks, this.who.side, folders, favs, baskets]
      : [folders, h("details.side-autres", { open: this.autres ?? !(this.tree.childElementCount || settings.lastFolder), }, h("summary", { onclick: (e: Event) => { this.autres = !(e.currentTarget as HTMLElement).closest("details")!.open; } }, "Disques, favoris, paniers"), disks, favs, baskets)]));
    this.renderBaskets(); plier(this.sideBody, "trier");
    if (!this.tree.childElementCount && settings.lastFolder) this.openTree(dirname(settings.lastFolder));
  }

  async openTree(path: string) {
    if (this.autres === null) this.sideBody.querySelector("details.side-autres")?.removeAttribute("open");
    this.tree.replaceChildren(this.treeNode({ name: basename(path) || path, path }, true));
  }

  treeNode(d: { name: string; path: string }, expand = false): HTMLElement {
    const kids = h("div.kids");
    const caret = h("span.caret", "▸");
    let loaded = false;
    const toggle = async () => {
      if (!loaded) {
        loaded = true;
        try {
          const dirs = await api.listDirs(d.path);
          kids.replaceChildren(...dirs.map((x) => this.treeNode(x)));
          if (!dirs.length) caret.style.visibility = "hidden";
        } catch (e) { caret.style.visibility = "hidden"; loaded = false; accessHelp(e); }
      }
      node.classList.toggle("open");
    };
    caret.addEventListener("click", (e) => { e.stopPropagation(); toggle(); });
    const row = h("div.node" + (this.folder === d.path ? ".sel" : ""), { onclick: () => { this.open(d.path); if (!loaded) toggle(); }, title: d.path, "data-path": d.path }, caret, folderIcon(d.name, "s", d.path), h("span.grow", d.name));
    row.addEventListener("contextmenu", (ev) => this.folderMenu(ev, d.path));
    this.dragSource(row, () => [d.path]);
    this.dropTarget(row, d.path);
    const node = h("div.tnode", row, kids);
    if (expand) toggle();
    return node;
  }

  toggleFavorite() {
    if (!this.folder) return;
    const i = settings.favorites.indexOf(this.folder);
    if (i >= 0) settings.favorites.splice(i, 1); else settings.favorites.push(this.folder);
    saveSettings(); this.buildSide();
  }

  /** Panneau Filtres : refait seulement s'il est ouvert ; les infos de prise de vue ne sont lues que si elles servent. */
  renderPanel() {
    triVif.paint?.();
    this.tabs.count(this.f.count);
    if (this.tabs.open) renderPanel(this.panel, this.host);
    if (this.folder && !this.loading && this.f.needs("shot", settings.trierSort, this.tabs.open))
      void this.shots.load(this.all, () => { if (this.f.needs("shot", settings.trierSort, false)) this.refilter(); else this.renderPanel(); });
  }

  renderBaskets() {
    this.renderPanel();
    const counts = new Map<Color, number>();
    for (const e of this.all) if (e.label) counts.set(e.label, (counts.get(e.label) ?? 0) + 1);
    this.baskets.replaceChildren(...COLORS.map((c) => {
      const n = counts.get(c) ?? 0;
      return h("div.basket" + (this.f.get("label").has(c) ? ".on" : ""), { title: "Afficher les photos de ce panier (dossier ouvert et ses sous-dossiers)", onclick: () => this.openBasket(c) },
        h("span.dot." + c), h("span.grow", settings.labels[c].name), h("span.count", n || ""),
        n ? h("button.mini", { title: colorApart(c) ? (hasExportsPlace(this.baseFolder()) ? "Copier les photos finies dans le dossier à part, hors des photos brutes" : "Copier les photos finies hors de la séance") : `Copier dans ${settings.labels[c].folder}`, onclick: (e: Event) => { e.stopPropagation(); this.copyDialog(this.all.filter((x) => x.label === c), c); } }, "Copier →") : null);
    }));
  }

  // ---------- barre de filtres ----------

  buildFilters() {
    const rebuild = () => this.refilter();
    const dots = COLORS.map((c) => h("button.dotbtn" + (this.f.get("label").has(c) ? ".on" : ""), { title: settings.labels[c].name, onclick: () => this.toggleLabelFilter(c) }, h("span.dot." + c)));
    const kind = h("div.seg", ...([["all", "Tout"], ["photo", "Photos"], ["video", "Vidéos"]] as const).map(([v, t]) =>
      h("button" + (this.filter.kind === v ? ".on" : ""), { onclick: () => { this.filter.kind = v; this.refilter(); } }, t)));
    const rej = h("select", { title: "Rejetées", onchange: (e: Event) => { this.filter.rejected = (e.target as HTMLSelectElement).value as never; this.refilter(); } },
      ...[["all", "Avec les rejetées"], ["hide", "Sans les rejetées"], ["only", "Seulement les rejetées"]].map(([v, t]) => h("option", { value: v, selected: this.filter.rejected === v }, t)));
    const c1 = this.hasC1 || this.filter.c1 !== "all" ? h("select", { title: "Retouche dans Capture One", onchange: (e: Event) => { this.filter.c1 = (e.target as HTMLSelectElement).value as never; this.refilter(); } },
      ...[["all", "✎ Retouche : toutes"], ["todo", "✎ Pas encore retouchées"], ["edited", "Retouchées"], ["exported", "Exportées"]].map(([v, t]) => h("option", { value: v, selected: this.filter.c1 === v }, t))) : null;
    const picked = this.hasPicked ? h("button.small" + (this.filter.picked ? ".on" : ""), { title: "Montrer seulement les photos choisies en ligne", onclick: () => { this.filter.picked = !this.filter.picked; this.buildFilters(); this.refilter(); } },
      `♥ Choisies par le ${personLabel(this.project?.[1].category).toLowerCase()} (${this.all.filter((e) => e.picked).length})`) : null;
    const sort = sortControl(settings.trierSort, rebuild);
    const search = h("input.search", { type: "search", placeholder: "Rechercher (Ctrl+F)", value: this.filter.text, oninput: (e: Event) => { this.filter.text = (e.target as HTMLInputElement).value; this.refilter(false); } });
    this.size ??= h("input.taille", { type: "range", min: 110, max: 420, value: settings.thumbSize, title: "Taille des vignettes", oninput: (e: Event) => { settings.thumbSize = +(e.target as HTMLInputElement).value; saveSettings(); this.layout(); this.render(true); } });
    const rec = h("label.check", { title: "Afficher aussi le contenu des sous-dossiers" }, h("input", { type: "checkbox", checked: this.recursive, onchange: (e: Event) => { this.recursive = (e.target as HTMLInputElement).checked; if (this.folder) this.open(this.folder); } }), "Sous-dossiers");
    const active = [this.filter.rejected !== "all", this.recursive, this.filter.kind !== "all", this.filter.c1 !== "all"].filter(Boolean).length;
    const simple = settings.affichage === "simple", colors = simple ? h("div.grp", ...dots) : null;
    const wasOpen = this.filterBar.querySelector("details.more")?.hasAttribute("open");
    const more = h("details.more", wasOpen ? { open: true } : {}, h("summary", { title: "Photos ou vidéos, tri, rejetées, sous-dossiers" }, "Affichage", active ? h("span.count", String(active)) : null, " ▾"),
      h("div.pop", h("div.field", h("span", "Montrer"), kind), colors ? h("div.field", h("span", "Seulement une couleur"), colors) : null, h("div.field", h("span", "Ranger par"), sort), h("label.field", h("span", "Photos rejetées"), rej),
        c1 ? h("label.field", h("span", "Capture One"), c1) : null, rec));
    const tri = h("button.tri-go", { title: "Tous les tris : ordre, date, personne, appareil, réglages, netteté, rangement en dossiers", onclick: () => this.triComplet() }, "⇅ Tri complet", this.f.count ? h("span.count", String(this.f.count)) : null);
    this.filterBar.style.display = this.folder || this.together ? "" : "none";
    this.filterBar.replaceChildren(...[
      h("span.si.muted", "Montrer"), rateBar(this.f, rebuild), simple ? null : h("div.grp", ...dots), picked, search, tri, more, h("div.grow"),
      h("div.actions",
        h("button.or", { title: "Copier les photos choisies (ou toutes les photos étoilées affichées) dans le dossier Sélection du projet, à ouvrir dans Capture One (S)", onclick: () => this.toSelection() }, "Mettre dans Sélection"),
        h("button.rouge", { title: "Mettre les photos choisies à la corbeille (touche supprimer)", onclick: () => void this.trash(this.cibles()) }, "🗑 Supprimer"),
        h("button.av", { "data-g": "Envoyer", "data-nom": "Exporter en JPEG", title: "Exporter des JPEG pour le client (Ctrl+E)", onclick: () => this.exportSel() }, "Exporter JPEG"),
        boutonPlus(() => [
          { label: "Copier la sélection vers…", key: "Ctrl/Cmd+Maj+C", action: () => this.copyDialog(this.targets()) },
          { label: "Livrer au client…", action: () => this.deliver() },
          { label: "Faire choisir ses photos au client…", action: () => this.sendButton().click() }, "-",
          { label: "✦ Trier avec l'aide de Claude…", action: () => this.claudeReview() }])),
      ...(this.f.count ? [h("div.factive", ...activeChips(this.f, rebuild))] : []),
    ].filter((x): x is HTMLElement => !!x));
  }

  /** La fenêtre de tous les tris. */
  triComplet() {
    const host: TriHost<Entry> = { ...this.host, sort: settings.trierSort, view: () => this.view, chosen: () => this.view.filter((e) => this.sel.has(e.path) && (this.sel.size > 1 || e.path !== this.autoSel)), folder: () => this.folder,
      text: { get: () => this.filter.text, set: (v) => { this.filter.text = v; this.refilter(); } },
      deep: { get: () => this.recursive, set: (v) => { this.recursive = v; if (this.folder) void this.open(this.folder); } },
      reset: () => { this.filter = { rejected: "all", c1: "all", kind: "all", picked: false, text: "" }; } };
    openTri(host);
  }

  /** Panier : n'affiche que les photos de cette couleur. Si le dossier ouvert n'en a pas,
   *  on cherche aussi dans ses sous-dossiers (01_RAW, 02_SELECTION…). */
  async openBasket(c: Color) {
    const name = settings.labels[c].name;
    const on = this.f.get("label");
    if (on.has(c) && on.size === 1) { this.f.set("label", []); this.refilter(); return; }
    if (!this.folder && !this.together) { toast(`Ouvrez d'abord un dossier (à gauche) : le panier « ${name} » montrera ses photos.`, "info", 6000); return; }
    this.f.set("label", [c]);
    if (this.folder && !this.all.some((e) => e.label === c) && !this.recursive) {
      this.recursive = true;
      await this.open(this.folder);
    } else this.refilter();
    const n = this.all.filter((e) => e.label === c).length;
    if (!n) toast(`Aucune photo dans le panier « ${name} » ici. Pour en mettre une, sélectionnez-la et appuyez sur ${KEY_OF[c]}.`, "info", 7000);
    else toast(`Panier « ${name} » : ${n} ${n > 1 ? "fichiers" : "fichier"}${this.recursive ? " (avec les sous-dossiers)" : ""}. Cliquez à nouveau pour tout revoir.`, "info", 5000);
  }

  toggleLabelFilter(c: Color) {
    this.f.toggle("label", c, true);
    this.refilter();
  }

  // ---------- chargement ----------

  async open(path: string) {
    if (path !== this.folder) this.f.leaveFolder();
    this.shots.stop();
    this.folder = path; this.together = null;
    this.loading = true;
    this.renderCrumbs();
    this.status.textContent = "Lecture du dossier…";
    this.tree.querySelectorAll(".node.sel").forEach((n) => n.classList.remove("sel"));
    this.tree.querySelector(`[data-path="${CSS.escape(path)}"]`)?.classList.add("sel");
    try {
      const [list, proj, dirs] = await Promise.all([api.listFolder(path, this.recursive), api.projectOf(path).catch(() => null), api.listDirs(path).catch(() => [])]);
      if (this.folder !== path) return;
      this.subdirs = dirs;
      this.all = list;
      this.project = proj;
      this.markPicked();
      if (!this.hasPicked) this.filter.picked = false;
      this.buildFilters();
      settings.lastFolder = path;
      settings.recent = [path, ...settings.recent.filter((r) => r !== path)].slice(0, 12);
      saveSettings();
      this.sel.clear(); this.cur = -1; this.anchor = -1;
      this.refilter();
      this.renderFolders();
      this.showEmpty();
      if (this.view.length) { this.setCursor(0, false); this.autoSel = this.view[0].path; }
      this.grid.scrollTop = 0;
      this.grid.focus();
      // Prépare tous les aperçus en arrière-plan : navigation fluide ensuite.
      api.warmCache(this.view.filter((e) => e.kind !== "video").map((e) => e.path));
      this.who.opened(path);
      this.loadC1(path, list);
      this.loadDelivered(path, list);
    } catch (e) {
      if (!accessHelp(e)) toast("Impossible de lire ce dossier : " + e, "err", 8000);
      this.status.textContent = "";
    } finally {
      this.loading = false; this.showEmpty();
      this.buildSide();
    }
  }

  /** Toutes les photos de cette personne ensemble, d'où qu'elles viennent. */
  async openTogether(id: string, name: string, homes?: PhotoHome[]) {
    const t = this.together = { id, name, homes };
    this.shots.stop(); this.f.clear();
    this.filter = { rejected: "all", c1: "all", kind: "all", picked: false, text: "" };
    this.folder = null; this.project = null; this.subdirs = []; this.hasC1 = this.hasPicked = false;
    this.all = []; this.sel.clear(); this.undo = this.undo.filter((u) => u.t !== "meta");
    this.loading = true;
    this.tree.querySelectorAll(".node.sel").forEach((n) => n.classList.remove("sel"));
    this.renderCrumbs(); this.renderFolders(); this.refilter(); this.buildSide();
    try {
      const list = homes ? (await Promise.all(homes.map((x) => api.listFolder(x.dir, false)))).flat() : await api.peoplePhotos(id);
      if (this.together !== t) return;
      this.all = list; this.loading = false;
      this.cur = this.anchor = -1;
      this.refilter();
      if (this.view.length) { this.setCursor(0, false); this.autoSel = this.view[0].path; }
      this.grid.scrollTop = 0; this.grid.focus();
      api.warmCache(this.view.filter((e) => e.kind !== "video").map((e) => e.path));
      this.who.opened("personne:" + id);
    } catch (e) { toast(String(e), "err", 8000); } finally { if (this.together === t) { this.loading = false; this.showEmpty(); } }
  }

  /** Les photos de plusieurs dossiers ensemble (une carte, plusieurs personnes). Un seul : on l'ouvre. */
  async openMany(homes: PhotoHome[]) {
    if (homes.length < 2) { if (homes[0]) { this.openTree(dirname(homes[0].dir)); await this.open(homes[0].dir); } return; }
    await this.openTogether("dossiers:" + homes.map((x) => x.dir).join("|"), homes.map((x) => x.name).join(", "), homes);
  }

  /** Les sous-dossiers en grandes icônes de couleur, au-dessus des photos. */
  renderFolders() {
    const d = this.subdirs;
    this.folders.classList.toggle("only", !this.all.length && d.length > 0);
    this.folders.style.display = d.length ? "" : "none";
    this.folders.replaceChildren(...d.map((x) => {
      const t = h("button.ftile", { title: x.path, onclick: () => this.open(x.path) }, folderIcon(x.name, "l", x.path), h("span.fname", x.name));
      t.addEventListener("contextmenu", (ev) => this.folderMenu(ev, x.path));
      this.dragSource(t, () => [x.path]);
      this.dropTarget(t, x.path);
      return t;
    }));
    requestAnimationFrame(() => { this.layout(); this.render(true); });
  }

  /** Photos choisies par le client dans sa galerie : marque « ♥ Client » sur l'original. */
  markPicked() {
    const set = clientPicks(this.project);
    this.hasPicked = false;
    const remark = clientRemarks(this.project);
    for (const e of this.all) { e.remark = remark(e.path); e.picked = set.size > 0 && set.has(pickKey(e.path)); this.hasPicked ||= !!e.picked; }
  }

  /** Une sélection vient d'arriver : le dossier ouvert la montre tout de suite. */
  async refreshPicked() {
    const f = this.folder;
    if (!f) return;
    const proj = await api.projectOf(f).catch(() => null);
    if (this.folder !== f || !proj) return;
    this.project = proj;
    this.markPicked(); this.buildFilters(); this.repaint();
  }

  async autoRefresh() { await this.relire(); }
  /** Actualisation toute seule : fichiers arrivés, partis ou notés ailleurs ; sélection et défilement gardés. Faux : pas pu lire. */
  async relire(asked = false): Promise<boolean> {
    const f = this.folder;
    if (!f || this.loading || (this.viewer && !asked)) return false;
    const [list, dirs] = await Promise.all([api.listFolder(f, this.recursive).catch(() => null), api.listDirs(f).catch(() => null)]);
    if (this.folder !== f) return true;
    if (!list || this.loading || (this.viewer && !asked)) return false;
    const sig = (l: Entry[]) => l.map((e) => [e.path, e.size, e.mtime, e.rating, e.label].join("|")).join("\n");
    if (dirs && dirs.map((d) => d.path).join("\n") !== this.subdirs.map((d) => d.path).join("\n")) { this.subdirs = dirs; this.renderFolders(); }
    if (sig(list) === sig(this.all)) return true;
    const old = new Map(this.all.map((e) => [e.path, e])), fresh = list.filter((e) => !old.has(e.path));
    for (const e of list) { const o = old.get(e.path); if (o) { e.c1 = o.c1; e.c1Lu = o.c1Lu; e.delivered = o.delivered; e.people = o.people; e.place = o.place; } }
    const top = this.grid.scrollTop, first = this.view[this.anchor]?.path;
    this.all = list;
    this.markPicked(); this.refilter();
    this.anchor = first ? this.view.findIndex((e) => e.path === first) : -1;
    this.grid.scrollTop = top;
    if (fresh.length) { this.who.opened(f); api.warmCache(fresh.filter((e) => e.kind !== "video").map((e) => e.path)); this.loadC1(f, list); this.loadDelivered(f, list); }
    this.showEmpty();
    return true;
  }

  marksAt = 0;
  /** De retour dans l'application : les étoiles et couleurs posées entre-temps dans Capture One apparaissent. */
  async refreshMarks() {
    const f = this.folder;
    if (!f || this.loading || Date.now() - this.marksAt < 4000 || !(this.recursive || this.subdirs.some((d) => d.name === "CaptureOne"))) return;
    this.marksAt = Date.now();
    const list = await api.listFolder(f, this.recursive).catch(() => null);
    if (!list || this.folder !== f || this.loading) return;
    const now = new Map(list.map((e) => [e.path, e]));
    let changed = false;
    for (const e of this.all) {
      const n = now.get(e.path);
      if (n && (n.rating !== e.rating || n.label !== e.label)) { e.rating = n.rating; e.label = n.label; changed = true; }
    }
    if (changed) this.refilter();
  }

  /** Ouvre un dossier sur les seules photos choisies par le client. */
  async showPicked(path: string) {
    this.f.clear();
    this.filter = { rejected: "all", c1: "all", kind: "all", picked: true, text: "" };
    await this.open(path);
  }

  /** Capture One : quelles photos sont retouchées / exportées (lu après coup, sans ralentir). */
  async loadC1(path: string, list: Entry[]) {
    const dirs = [...new Set(list.filter((e) => e.kind !== "video").map((e) => e.dir))].slice(0, 40);
    let any = false;
    for (const d of dirs) {
      const st = await api.c1Status(d).catch(() => null);
      if (this.folder !== path) return;
      if (!st) continue;
      for (const e of list) if (e.dir === d) { e.c1Lu = true; const v = st[e.name]; if (v) { e.c1 = v; any = true; } else delete e.c1; }
    }
    this.hasC1 = any;
    if (any) { if (this.f.needs("c1", settings.trierSort, false)) this.refilter(); else { this.repaint(); this.buildFilters(); this.renderPanel(); this.scheduleInfo(); } }
  }

  renderCrumbs() {
    const t = this.together;
    if (t?.homes) return this.crumbs.replaceChildren(h("span.crumb", "Photos de"), ...t.homes.map((x) => h("button.small", { title: "Ne voir que ce dossier : " + x.dir, onclick: () => void this.open(x.dir) }, x.name)));
    if (t) return this.crumbs.replaceChildren(h("span.crumb", `Toutes les photos de ${t.name}`), h("button.small", { onclick: () => void this.who.person(t) }, "Voir ses dossiers"));
    if (!this.folder) { this.crumbs.replaceChildren(); return; }
    const parts = this.folder.split(/[\\/]/);
    const isWin = this.folder.includes("\\");
    const els: HTMLElement[] = [];
    let acc = "";
    parts.forEach((p, i) => {
      acc = i === 0 ? (p || "/") : join(acc, p);
      if (!p && i > 0) return;
      const target = isWin && i === 0 ? p + "\\" : acc;
      if (i === 0 && !p) return;
      els.push(h("button.crumb", { onclick: () => this.open(target) }, p));
      if (i < parts.length - 1) els.push(h("span.crumb-sep", "›"));
    });
    this.crumbs.replaceChildren(h("button.icon", { title: "Dossier parent", onclick: () => this.folder && this.open(dirname(this.folder)) }, "↑"), ...els.slice(-9),
      h("button.icon.av", { "data-g": "Ce dossier", title: "Actualiser (F5)", onclick: () => this.folder && this.open(this.folder) }, "↻"),
      h("button.icon.av", { "data-nom": "Voir le dossier sur le disque", title: "Afficher dans le Finder / l'Explorateur", onclick: () => this.folder && reveal(this.folder) }, "⧉"));
  }

  refilter(keepCursor = true) {
    const f = this.filter;
    const t = f.text.trim().toLowerCase();
    const curPath = this.view[this.cur]?.path, was = this.cur, seen = this.viewer?.shown();
    this.view = this.all.filter((e) =>
      (f.rejected === "all" || (f.rejected === "hide" ? e.rating >= 0 : e.rating < 0)) &&
      (f.c1 === "all" || (f.c1 === "todo" ? !e.c1 && e.kind !== "video" : f.c1 === "edited" ? !!e.c1 : e.c1 === "exported")) &&
      (!f.picked || !!e.picked) &&
      (f.kind === "all" || (f.kind === "video" ? e.kind === "video" : e.kind !== "video")) &&
      (!t || e.name.toLowerCase().includes(t) || !!e.keywords?.some((k) => k.toLowerCase().includes(t))) &&
      this.f.test(e, this.shots.get(e)));
    this.view.sort(sorter<Entry>(settings.trierSort, (x) => this.shots.get(x)));
    const visiblePaths = new Set(this.view.map((e) => e.path));
    for (const p of this.sel) if (!visiblePaths.has(p)) this.sel.delete(p);
    this.cur = keepCursor && curPath ? this.view.findIndex((e) => e.path === curPath) : -1;
    // La photo n'est plus là (supprimée, filtrée) : on reste au même endroit, pas au début.
    if (this.cur < 0 && this.view.length) this.cur = keepCursor && curPath ? Math.min(was, this.view.length - 1) : 0;
    this.viewer?.recale(seen);
    this.buildFilters();
    this.renderBaskets();
    this.layout();
    this.render(true);
    this.updateStatus();
    this.showEmpty();
    this.scheduleInfo();
  }

  showEmpty() {
    this.empty.style.display = this.view.length || (!this.all.length && this.subdirs.length && !this.loading) ? "none" : "flex";
    this.empty.replaceChildren(
      !this.folder && !this.together ? this.welcome()
        : this.loading ? h("p.muted", "Lecture…")
          : this.all.length ? h("div", h("p", "Aucun fichier ne correspond aux filtres."), h("button", { onclick: () => { this.f.clear(); this.filter = { rejected: "all", c1: "all", kind: "all", picked: false, text: "" }; this.refilter(); } }, "Retirer les filtres"))
            : h("p.muted", this.together ? "Aucune de ses photos n'est sur un disque branché." : "Ce dossier est vide."),
    );
  }

  /** Accueil : les disques et les derniers dossiers, en grandes tuiles. */
  welcome(): HTMLElement {
    const go = (p: string) => { this.openTree(p); this.open(p); };
    const vols = app.volumes.filter((v) => v.config || v.isCard);
    const tone = (v: typeof vols[number]) => v.isCard && !v.config ? "carte" : v.config?.role ?? "baladeur";
    return h("div.welcome",
      h("h2", "Que voulez-vous regarder ?"),
      vols.length ? h("div.wtiles", ...vols.map((v) => h("button.wtile." + tone(v), { onclick: () => go(v.path) },
        h("span.wico", v.isCard && !v.config ? "▣" : v.config?.role === "archive" ? "⛁" : "⛀"),
        h("span.wname", v.config?.name ?? v.name),
        h("span.wsub", v.isCard && !v.config ? "Carte mémoire" : v.config?.role === "archive" ? "Disque d'archive" : "Disque de travail")))) : null,
      settings.recent.length ? h("h3", "Ouverts récemment") : null,
      settings.recent.length ? h("div.wtiles", ...settings.recent.slice(0, 8).map((r) => h("button.ftile", { title: r, onclick: () => go(r) }, folderIcon(basename(r), "l", r), h("span.fname", basename(r))))) : null,
      h("p.muted.small", "Ou choisissez un dossier dans la colonne de gauche."));
  }

  updateStatus() {
    const photos = this.view.filter((e) => e.kind !== "video").length;
    const bytes = this.view.reduce((s, e) => s + e.size, 0);
    const p = this.project;
    this.status.replaceChildren(
      this.all.length ? h("span", plural(photos, "photo"), " · ", plural(this.view.length - photos, "vidéo"), bytes ? " · " + fmtSize(bytes) : "") : null,
      this.all.length !== this.view.length ? h("span.muted", ` (filtré sur ${this.all.length})`) : null,
      this.sel.size > 1 ? h("span.selcount", plural(this.sel.size, "sélectionnée", "sélectionnées")) : null,
      h("div.grow"),
      p ? h("span.projtag", CATEGORY_LABEL[p[1].category], " · ", p[1].name) : null,
      h("span.muted.small.aide", "0–5 étoiles · 6–9 couleurs · X rejeter · Espace plein écran"),
      this.size,
    );
    this.suivreVue();
  }

  // ---------- vues : grille, grande image, comparer ----------

  size: HTMLElement | null = null;
  get film() { return this.vue !== "grille" && this.view.length > 0; }

  poserVue(v: Browser["vue"], garder = true) {
    if (garder) { settings.trierVue = v; saveSettings(); }
    this.vue = v; this.centre?.arret(); this.centre = null;
    this.vues.replaceChildren(...([["grille", "▦", "Grille", "Toutes les vignettes (G)"], ["image", "▣", "Grande image", "Une photo ou une vidéo en grand, les autres en bas (E)"], ["comparer", "◫", "Comparer", "2 à 4 photos côte à côte (C)"]] as const)
      .map(([k, ic, t, tip]) => h("button" + (v === k ? ".on" : ""), { title: tip, "data-vue": k, onclick: () => this.poserVue(k) }, ic, h("span", t))));
    this.layout(); this.render(true);
    if (this.cur >= 0) { this.scrollIntoView(this.cur); this.render(); }
    this.repaint();
  }

  /** Le centre montre toujours la photo en cours (ou les photos comparées). Appelé à chaque changement de la grille. */
  suivreVue() {
    if (this.viewer) return;
    if (!this.film) { this.centre?.arret(); this.centre = null; return; }
    const v = this.centre ??= new Viewer(this, this.cur, this.vue === "comparer" ? [] : null, this.grand);
    if (v.compare) this.aComparer(v); else v.i = Math.max(0, this.cur);
    v.suivre();
  }

  /** Les photos choisies ; une seule choisie remplace celle qui est active, comme dans Lightroom. */
  private aComparer(v: Viewer) {
    const choisies = this.view.filter((e) => this.sel.has(e.path) && e.kind !== "video").slice(0, 4), une = this.view[this.cur];
    let l = choisies;
    if (l.length < 2) {
      const par = new Map(this.view.map((e) => [e.path, e]));
      l = v.compare!.flatMap((e) => par.get(e.path) ?? []);
      if (une && une.kind !== "video" && !l.includes(une)) l = l.length > 1 ? l.map((e, k) => (k === v.active ? une : e)) : [...l, une];
      const pres = [...this.view.slice(this.cur + 1), ...this.view.slice(0, Math.max(0, this.cur)).reverse()];
      if (l.length < 2) l = [...l, ...pres.filter((e) => e.kind !== "video" && !l.includes(e)).slice(0, 2 - l.length)];
    }
    v.compare = l;
    const k = une ? l.indexOf(une) : -1; v.active = k >= 0 ? k : Math.max(0, Math.min(v.active, l.length - 1));
  }

  /** Photos visées par une note ou une touche : en comparaison, seulement celle qui est entourée. */
  cibles(): Entry[] { return this.centre?.compare ? this.centre.targets() : this.targets(); }

  /** Étoiles, rejet et couleurs sous la grande image. */
  notes(e: Entry): HTMLElement {
    return h("div.notes", ...[1, 2, 3, 4, 5].map((n) => h("button.star" + (e.rating >= n ? ".on" : ""), { title: `${n} (touche ${n})`, onclick: () => this.rate(this.cibles(), e.rating === n ? 0 : n) }, "★")),
      h("button.rej" + (e.rating < 0 ? ".on" : ""), { title: "Rejeter (X)", onclick: () => this.reject(this.cibles()) }, "✕"),
      ...COLORS.map((c) => h("button.dotbtn" + (e.label === c ? ".on" : ""), { title: `${settings.labels[c].name} (${KEY_OF[c]})`, onclick: () => this.label(this.cibles(), c) }, h("span.dot." + c))));
  }

  /** Plein écran : la photo en cours, ou la comparaison affichée. */
  pleinEcran() {
    const l = this.centre?.compare;
    if (!l) return this.openViewer(this.cur);
    const k = this.centre!.active; this.viewer = new Viewer(this, this.cur, [...l]); this.viewer.active = k; this.viewer.refresh();
  }

  // ---------- grille virtuelle ----------

  layout() {
    const film = this.film;
    this.root.classList.toggle("film", film); this.size?.classList.toggle("hors", film);
    if (film) {
      this.cols = this.view.length;
      this.cellH = Math.max(40, this.grid.clientHeight - GAP * 2);
      this.cellW = Math.round(Math.max(30, this.cellH - META_H) * 1.3);
      this.sizer.style.cssText = `width:${this.cols * (this.cellW + GAP) + GAP}px;height:1px`;
      return;
    }
    this.sizer.style.width = "";
    const w = this.grid.clientWidth - GAP * 2;
    const target = settings.thumbSize;
    this.cols = Math.max(1, Math.floor((w + GAP) / (target + GAP)));
    this.cellW = Math.floor((w - GAP * (this.cols - 1)) / this.cols);
    this.cellH = Math.round(this.cellW * 0.78) + META_H;
    const rows = Math.ceil(this.view.length / this.cols);
    this.sizer.style.height = rows * (this.cellH + GAP) + GAP + "px";
  }

  render(force = false) {
    if (force) { this.cells.forEach((c) => c.remove()); this.cells.clear(); }
    const top = this.grid.scrollTop, hgt = this.grid.clientHeight;
    const rowH = this.cellH + GAP;
    const film = this.film, colW = this.cellW + GAP, x = this.grid.scrollLeft;
    const first = film ? Math.max(0, Math.floor(x / colW) - 4) : Math.max(0, Math.floor(top / rowH) - 2) * this.cols;
    const last = Math.min(this.view.length, film ? Math.ceil((x + this.grid.clientWidth) / colW) + 4 : (Math.ceil((top + hgt) / rowH) + 2) * this.cols);
    for (const [i, el] of this.cells) if (i < first || i >= last) { el.remove(); this.cells.delete(i); }
    for (let i = first; i < last; i++) {
      if (this.cells.has(i)) continue;
      const el = this.makeCell(i);
      this.cells.set(i, el);
      this.grid.append(el);
    }
  }

  makeCell(i: number): HTMLElement {
    const e = this.view[i];
    const x = GAP + (i % this.cols) * (this.cellW + GAP);
    const y = GAP + Math.floor(i / this.cols) * (this.cellH + GAP);
    const img = h("img", { loading: "lazy", decoding: "async", draggable: false }) as HTMLImageElement;
    const thumb = h("div.thumb", img);
    if (e.kind === "video" && this.videoFailed.has(e.path)) thumb.append(h("div.ph", "▶ " + e.ext.toUpperCase()));
    else {
      img.src = fileUrl("thumb", e.path, e.mtime);
      img.onerror = () => {
        if (e.kind === "video") this.queueVideo(e);
        else { img.remove(); thumb.append(h("div.ph", e.ext.toUpperCase())); }
      };
    }
    if (e.kind === "video") thumb.append(h("span.play", "▶"));
    const el = h("div.cell", { style: `transform:translate(${x}px,${y}px);width:${this.cellW}px;height:${this.cellH}px`, "data-i": i },
      thumb,
      h("div.meta", h("span.stars", e.rating < 0 ? "" : "★".repeat(e.rating)), h("span.name", e.name), h("span.ext", e.ext.toUpperCase())));
    this.paintCell(el, e, i);
    // Appuyer sur une photo déjà choisie peut commencer un déplacement : la sélection ne change qu'au relâchement.
    let late = false;
    el.addEventListener("mousedown", (ev) => { late = ev.button === 0 && !ev.shiftKey && this.sel.size > 1 && this.sel.has(e.path); if (!late) this.onCellClick(ev, i); });
    el.addEventListener("click", (ev) => { if (late) { late = false; this.onCellClick(ev, i); } });
    el.addEventListener("contextmenu", (ev) => this.cellMenu(ev, i));
    el.draggable = true;
    this.dragSource(el, () => {
      if (!this.sel.has(e.path)) { this.sel.clear(); this.sel.add(e.path); this.repaint(); }
      return this.view.filter((x) => this.sel.has(x.path)).map((x) => x.path);
    });
    el.addEventListener("dblclick", () => this.openViewer(i));
    return el;
  }

  paintCell(el: HTMLElement, e: Entry, i: number) {
    el.classList.toggle("sel", this.sel.has(e.path));
    el.classList.toggle("cur", i === this.cur);
    el.classList.toggle("rejected", e.rating < 0);
    COLORS.forEach((c) => el.classList.toggle("l-" + c, e.label === c));
    let b = el.querySelector(".c1") as HTMLElement | null;
    if (e.c1) {
      if (!b) { b = h("span.c1"); el.querySelector(".thumb")?.append(b); }
      b.className = "c1 " + e.c1;
      b.textContent = e.c1 === "exported" ? "✓ Exportée" : "✎ Retouchée";
    } else b?.remove();
    const pk = el.querySelector(".pick");
    if (e.picked && !pk) el.querySelector(".thumb")?.append(h("span.pick", { title: "Choisie en ligne" }, "♥ " + personLabel(this.project?.[1].category)));
    else if (!e.picked) pk?.remove();
    el.querySelector(".remarks")?.remove();
    if (e.remark) el.querySelector(".thumb")?.append(h("span.remarks", ...remarkBadges(e.remark)));
    let d = el.querySelector(".dlv") as HTMLElement | null;
    if (e.delivered && !d) el.querySelector(".thumb")?.append(h("span.dlv", { title: "Déjà dans le dossier de livraison" }, "Livrée"));
    else if (!e.delivered) d?.remove();
    const lk = el.querySelector(".lookb"), has = hasLook(e.path);
    if (has && !lk) el.querySelector(".thumb")?.append(h("span.lookb", { title: "Enregistrée avec un look" }, "Look")); else if (!has) lk?.remove();
    el.classList.toggle("cut", !!clip && clip.mode === "cut" && clip.paths.has(e.path));
    const st = el.querySelector(".stars");
    if (st) st.textContent = e.rating < 0 ? "Rejetée" : "★".repeat(e.rating);
  }

  repaint() {
    for (const [i, el] of this.cells) if (this.view[i]) this.paintCell(el, this.view[i], i);
    this.updateStatus();
  }

  scrollIntoView(i: number) {
    if (this.film) { this.grid.scrollLeft = GAP + i * (this.cellW + GAP) - (this.grid.clientWidth - this.cellW) / 2; return; }
    const rowH = this.cellH + GAP;
    const y = Math.floor(i / this.cols) * rowH;
    if (y < this.grid.scrollTop) this.grid.scrollTop = y;
    else if (y + rowH + GAP > this.grid.scrollTop + this.grid.clientHeight) this.grid.scrollTop = y + rowH + GAP - this.grid.clientHeight;
  }

  // ---------- vignettes vidéo (fabriquées par le moteur vidéo du système) ----------

  queueVideo(e: Entry) {
    if (!this.videoQueue.includes(e)) this.videoQueue.push(e);
    this.pumpVideo();
  }

  pumpVideo() {
    while (this.videoBusy < 2 && this.videoQueue.length) {
      const e = this.videoQueue.pop()!;
      this.videoBusy++;
      makeVideoThumb(e).then((ok) => {
        if (!ok) this.videoFailed.add(e.path);
        const i = this.view.indexOf(e);
        const old = this.cells.get(i);
        if (old) { const n = this.makeCell(i); old.replaceWith(n); this.cells.set(i, n); if (ok) (n.querySelector("img") as HTMLImageElement).src = fileUrl("thumb", e.path, e.mtime + "r"); }
      }).finally(() => { this.videoBusy--; this.pumpVideo(); });
    }
  }

  // ---------- sélection ----------

  onCellClick(ev: MouseEvent, i: number) {
    if (ev.button !== 0 || macRightClick(ev)) return;
    this.autoSel = "";
    const p = this.view[i].path;
    if (ev.shiftKey && this.anchor >= 0 && this.anchor < this.view.length) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      if (!(ev.metaKey || ev.ctrlKey)) this.sel.clear();
      for (let k = a; k <= b; k++) this.sel.add(this.view[k].path);
    } else if (ev.metaKey || ev.ctrlKey) {
      if (this.sel.has(p)) this.sel.delete(p); else this.sel.add(p);
      this.anchor = i;
    } else {
      this.sel.clear(); this.sel.add(p); this.anchor = i;
    }
    this.cur = i;
    this.repaint();
    this.scheduleInfo();
    this.grid.focus();
  }

  /** Première photo, choisie d'office à l'ouverture d'un dossier : personne ne l'a encore demandée. */
  autoSel = "";
  toutChoisir() { this.autoSel = ""; this.view.forEach((x) => this.sel.add(x.path)); this.repaint(); }
  setCursor(i: number, extend: boolean) {
    if (!this.view.length) return;
    this.autoSel = "";
    i = Math.max(0, Math.min(this.view.length - 1, i));
    if (extend) {
      if (this.anchor < 0) this.anchor = this.cur;
      this.sel.clear();
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      for (let k = a; k <= b; k++) this.sel.add(this.view[k].path);
    } else {
      this.sel.clear(); this.sel.add(this.view[i].path); this.anchor = i;
    }
    this.cur = i;
    this.scrollIntoView(i);
    this.render();
    this.repaint();
    this.scheduleInfo();
  }

  /** Fichiers concernés par une action : la sélection, sinon le fichier courant. */
  targets(): Entry[] {
    const s = this.view.filter((e) => this.sel.has(e.path));
    return s.length ? s : this.view[this.cur] ? [this.view[this.cur]] : [];
  }

  // ---------- étoiles et couleurs ----------

  /** record = false : pas d'entrée Ctrl+Z (l'appelant en fait une seule) et l'erreur d'écriture remonte. */
  async applyMeta(list: Entry[], change: { rating?: number; label?: Color | null }, advance = true, record = true) {
    if (!list.length) return;
    if (record) this.undo.push({ t: "meta", items: list.map((e) => ({ path: e.path, rating: e.rating, label: e.label })) });
    if (this.undo.length > 100) this.undo.shift();
    // Un RAW et son JPEG partagent le même XMP : on met les deux à jour.
    const twinKey = (e: Entry) => e.dir + "/" + e.name.replace(/\.[^.]*$/, "").toLowerCase();
    const keys = new Set(list.map(twinKey));
    const before: [Entry, Entry["rating"], Entry["label"]][] = [];
    for (const e of this.all) {
      if (!keys.has(twinKey(e))) continue;
      before.push([e, e.rating, e.label]);
      if (change.rating !== undefined) e.rating = change.rating;
      if (change.label !== undefined) e.label = change.label;
    }
    this.repaint(); this.renderBaskets(); this.scheduleInfo(); this.viewer?.refresh();
    // On avance tout de suite, sans attendre l'écriture sur le disque.
    if (advance && settings.autoAdvance && list.length === 1) {
      if (this.viewer && !this.viewer.compare) this.viewer.go(1);
      else if (!this.viewer && !this.centre?.compare) this.setCursor(this.cur + 1, false);
    }
    try {
      await api.setMeta(list.map((e) => e.path), change.rating ?? null, change.label === undefined ? null : change.label ?? "");
    } catch (err) {
      if (!record) throw err;
      // Rien n'est enregistré (disque en cours de rangement, protégé…) : l'écran ne doit pas dire le contraire.
      if (list.length === 1 || String(err).includes("en cours de rangement")) {
        for (const [e, rating, label] of before) {
          if (change.rating !== undefined && e.rating === change.rating) e.rating = rating;
          if (change.label !== undefined && e.label === change.label) e.label = label;
        }
        this.repaint(); this.renderBaskets(); this.scheduleInfo(); this.viewer?.refresh();
      }
      toast("Note pas enregistrée : " + err, "err", 7000);
    }
  }

  rate(list: Entry[], n: number) { this.applyMeta(list, { rating: n }); }
  label(list: Entry[], c: Color) {
    const all = list.every((e) => e.label === c);
    this.applyMeta(list, { label: all ? null : c });
  }
  reject(list: Entry[]) {
    const all = list.every((e) => e.rating < 0);
    this.applyMeta(list, { rating: all ? 0 : -1 });
  }

  async undoLast() {
    const u = this.undo.pop();
    if (!u) return toast("Rien à annuler");
    if (u.t === "moves") {
      try { const n = await api.undoMoves(u.moves); unlearnMove(u.moves.map((x) => x[1])); this.rekeyColors(u.moves.map(([a, b]) => [b, a])); toast(`Annulé : ${plural(n, "élément")} remis à sa place`, "ok"); }
      catch (e) {
        // Une partie est peut-être revenue : Ctrl+Z reprend le reste (trois essais, pour ne pas bloquer les autres).
        u.tries = (u.tries ?? 0) + 1;
        const again = u.tries < 3;
        if (again) this.undo.push(u);
        toast(`Annulation incomplète : ${e}${again ? ". Ctrl+Z pour réessayer." : ""}`, "err", 9000);
      }
      return this.reload(u.moves.flatMap(([a, b]) => [dirname(a), dirname(b)]));
    }
    if (u.t === "renames") {
      let n = 0, bad = "";
      // À l'envers : un nom libéré par un fichier a pu être repris par le suivant.
      for (const [from, to] of [...u.moves].reverse()) try { await api.renamePath(to, basename(from)); this.rekeyColors([[to, from]]); n++; } catch (e) { bad ||= String(e); }
      toast(bad ? `Annulation incomplète : ${bad}` : `Annulé : ${plural(n, "nom")} d'origine`, bad ? "err" : "ok", bad ? 9000 : 3000);
      return this.reload(u.moves.map(([from]) => dirname(from)));
    }
    if (u.t === "rename") {
      try { await api.renamePath(u.to, basename(u.from)); this.rekeyColors([[u.to, u.from]]); toast("Nom d'origine rétabli", "ok"); }
      catch (e) { toast("Impossible d'annuler : " + e, "err"); }
      return this.reload([dirname(u.from)]);
    }
    const here = new Map(this.all.map((e) => [e.path, e])), bad: string[] = [];
    for (const it of u.items) {
      try { await api.setMeta([it.path], it.rating, it.label ?? ""); } catch (e) { bad.push(String(e)); continue; }
      const e = here.get(it.path);
      if (e) { e.rating = it.rating; e.label = it.label; }
    }
    this.repaint(); this.renderBaskets(); this.scheduleInfo(); this.viewer?.refresh();
    if (bad.length) toast(`Annulation incomplète (${bad.length} sur ${u.items.length}) : ${bad[0]}`, "err", 9000);
    else toast(u.items.length === 1 ? `Annulé : étoiles et couleur de « ${basename(u.items[0].path)} »` : `Annulé : étoiles et couleurs de ${plural(u.items.length, "photo")}`);
  }

  async trash(list: Entry[]) {
    if (!list.length) return toast("Cliquez d'abord sur la photo à supprimer (Cmd ou Ctrl + clic pour en choisir plusieurs).");
    // Toujours une confirmation (cahier des charges) ; les fichiers restent dans la corbeille.
    if (!(await confirmBox("Mettre à la corbeille", `${list.length === 1 ? "« " + list[0].name + " »" : plural(list.length, "fichier")} (et ${list.length === 1 ? "son XMP" : "leurs XMP"}) ${list.length === 1 ? "ira" : "iront"} à la corbeille. Vous pourrez ${list.length === 1 ? "la" : "les"} récupérer depuis la corbeille du système.`, "Mettre à la corbeille", true))) return;
    // L'écran est mis à jour d'abord ; en cas d'échec, les fichiers reviennent.
    const before = this.all, where = this.folder;
    const gone = new Set(list.map((e) => e.path));
    this.all = this.all.filter((e) => !gone.has(e.path));
    this.sel.clear();
    this.refilter();
    if (this.cur >= 0) this.setCursor(Math.min(this.cur, this.view.length - 1), false);
    if (this.viewer) this.viewer.reset();
    try {
      const paths = list.map((e) => e.path);
      toast(plural(list.length, "fichier") + ((await orWipe(paths, () => binFiles(paths))) ? " supprimé(s) pour de bon" : " à la corbeille"), "ok", 2500);
    } catch (e) {
      // Une partie a pu partir : on relit le disque au lieu de tout remettre à l'écran.
      if (this.folder === where && where) await this.open(where); else if (!where) { this.all = before; this.refilter(); this.viewer?.reset(); }
      toast("Mise à la corbeille : " + e, "err", 9000);
    }
  }

  /** Suppression définitive, sans corbeille : confirmation avec aperçu des fichiers. */
  async deleteForever(list: Entry[]) {
    if (!list.length) return toast("Sélectionnez d'abord les photos à supprimer");
    const ok = await new Promise<boolean>((resolve) => {
      let done = false;
      const end = (v: boolean) => { if (!done) { done = true; resolve(v); m.close(); } };
      const m = modal("Supprimer définitivement ?", { wide: true, onClose: () => { if (!done) { done = true; resolve(false); } } });
      const shown = list.slice(0, 60);
      const bytes = list.reduce((n, e) => n + e.size, 0);
      m.body.append(
        h("p", h("strong", plural(list.length, "fichier")), ` (${fmtSize(bytes)}) et leurs XMP seront effacés du disque.`),
        h("p.err-text", "Ils ne passent pas par la corbeille : impossible de les récupérer ensuite."),
        h("div.del-grid", ...shown.map((e) => h("figure.del-item",
          e.kind === "video" ? h("div.del-vid", "▶") : h("img", { src: fileUrl("thumb", e.path, e.mtime), loading: "lazy" }),
          h("figcaption", e.name)))),
        list.length > shown.length ? h("p.small.muted", `… et ${plural(list.length - shown.length, "autre")}`) : null,
      );
      const cancel = h("button", { onclick: () => end(false) }, "Annuler") as HTMLButtonElement;
      m.foot.append(
        h("button", { title: "Ouvrir le dossier dans le Finder / l'Explorateur pour vérifier", onclick: () => reveal(list[0].path) }, "Voir dans le dossier"),
        h("div.grow"), cancel,
        h("button.danger", { onclick: () => end(true) }, "Supprimer définitivement"));
      cancel.focus(); // Entrée par réflexe = annuler
    });
    if (!ok) return;
    const gone = new Set(list.map((e) => e.path));
    this.all = this.all.filter((e) => !gone.has(e.path));
    this.sel.clear();
    this.refilter();
    if (this.cur >= 0) this.setCursor(Math.min(this.cur, this.view.length - 1), false);
    if (this.viewer) this.viewer.reset();
    try {
      await wipeFiles([...gone]);
      toast(plural(list.length, "fichier") + " supprimé(s) définitivement", "ok", 2000);
    } catch (e) {
      toast("Suppression : " + e, "err", 8000);
      if (this.folder) this.open(this.folder);
    }
  }

  // ---------- fichiers et dossiers : clic droit, presse-papiers, glisser-déposer ----------

  starsRow(list: Entry[]): HTMLElement {
    return h("div.row", h("span.lbl", "Étoiles"),
      ...[0, 1, 2, 3, 4, 5].map((n) => h("button.st", { title: n ? `${n} étoile(s) — touche ${n}` : "Sans étoile — touche 0", onclick: () => { document.querySelector(".ctx")?.remove(); this.rate(list, n); } }, n ? "★".repeat(n) : "0")));
  }

  labelRow(list: Entry[]): HTMLElement {
    const keys: Partial<Record<Color, string>> = { red: "6", yellow: "7", green: "8", blue: "9", purple: "V" };
    return h("div.row", h("span.lbl", "Couleur"),
      ...COLORS.map((c) => h("button.tone-dot.t-" + ({ red: "red", yellow: "yellow", green: "green", blue: "blue", purple: "purple" } as Record<string, string>)[c] + (list.every((e) => e.label === c) ? ".on" : ""),
        { title: `${settings.labels[c].name} — touche ${keys[c]}`, onclick: () => { document.querySelector(".ctx")?.remove(); this.label(list, c); } })));
  }

  toneRow(path: string): HTMLElement {
    const cur = settings.folderColors[path] ?? null;
    const pick = (t: string | null) => {
      document.querySelector(".ctx")?.remove();
      setFolderColor(path, t); saveSettings();
      this.renderFolders(); this.refreshTreeIcons();
      toast(t ? "Couleur appliquée au dossier et à ses sous-dossiers" : "Couleur automatique rétablie", "ok", 1800);
    };
    return h("div.row", h("span.lbl", "Couleur"),
      ...TONES.map(([t, name]) => h("button.tone-dot.t-" + t + (cur === t ? ".on" : ""), { title: name, onclick: () => pick(t) })),
      h("button.tone-dot.none", { title: "Couleur automatique (celle du dossier parent)", onclick: () => pick(null) }));
  }

  iconRow(path: string): HTMLElement {
    const cur = settings.folderIcons[path] ?? null;
    const auto = kindKeyOf(path);
    const pick = (k: string | null) => {
      document.querySelector(".ctx")?.remove();
      setFolderKind(path, k); saveSettings();
      this.renderFolders(); this.refreshTreeIcons();
    };
    const btn = (k: string, title: string, inner: string) => {
      const b = h("button.ico-pick" + ((cur ?? auto) === k || (k === "none" && cur === "none") ? ".on" : ""), { title, onclick: () => pick(k) });
      b.innerHTML = inner; return b;
    };
    return h("div.row.icon-row", h("span.lbl", "Icône"),
      ...MAIN_KINDS.map((k) => btn(k.key, k.label, symbolSvg(k.key))),
      btn("none", "Aucune icône", "∅"),
      cur ? h("button.ico-pick", { title: "Automatique (d'après le nom du dossier)", onclick: () => pick(null) }, "A") : null);
  }

  cellMenu(ev: MouseEvent, i: number) {
    const e = this.view[i];
    if (!e) return;
    if (!this.sel.has(e.path)) { this.sel.clear(); this.sel.add(e.path); this.anchor = i; this.setCursor(i, false); }
    else { this.cur = i; this.repaint(); }
    const list = this.view.filter((x) => this.sel.has(x.path));
    const paths = list.map((x) => x.path);
    const n = list.length;
    const items = [
      list.some(canLook) ? { label: "Ouvrir dans Looks", key: "D", action: () => this.toLooks() } : null,
      { label: n > 1 ? `Ouvrir (${n})` : "Ouvrir en grand", key: "Espace", action: () => this.openViewer(i) },
      { label: "Ouvrir ce dossier dans Capture One", action: () => void openInC1(e.dir) },
      "-",
      { row: this.starsRow(list) },
      { row: this.labelRow(list) },
      { label: list.every((x) => x.rating < 0) ? "Ne plus rejeter" : "Rejeter", key: "X", action: () => this.reject(list) },
      "-",
      { label: "Copier", key: "Ctrl+C", action: () => this.toClipboard(paths, "copy") },
      { label: "Couper", key: "Ctrl+X", action: () => this.toClipboard(paths, "cut") },
      { label: clip ? `Coller ici (${clip.paths.size})` : "Coller ici", key: "Ctrl+V", disabled: !clip, action: () => this.folder && this.pasteInto(this.folder) },
      { label: "Copier vers…", key: "Ctrl+Maj+C", action: () => this.copyDialog(list) },
      ...this.usualItems(list, paths),
      list.some((x) => x.kind !== "video") ? { label: "Mettre dans Sélection", key: "S", action: () => this.toSelection(list) } : null,
      { label: "C'est pour un client…", action: () => openAssignClient(paths) },
      { label: "Livrer au client…", disabled: !list.some((e) => e.kind !== "video" || isFilm(e)), action: () => void this.sendAlbum(list, list[0].dir) },
      ...this.who.menu(list),
      ...(this.who.data ? ["-"] : []),
      { label: "Renommer…", key: "F2", disabled: n !== 1, action: () => this.renameItem(e.path) },
      { label: "Nouveau dossier…", key: "Ctrl+Maj+N", action: () => this.folder && this.newFolderIn(this.folder) },
      { label: "Afficher dans le dossier", action: () => reveal(e.path) },
      "-",
      { label: "Mettre à la corbeille", key: "Suppr", danger: true, action: () => this.trash(list) },
      { label: "Supprimer définitivement…", key: "Maj+Suppr", danger: true, action: () => this.deleteForever(list) },
    ].filter(Boolean) as MenuItem[];
    contextMenu(ev, items);
  }

  folderMenu(ev: MouseEvent, path: string) {
    const items: MenuItem[] = [
      { label: "Ouvrir", action: () => this.open(path) },
      { label: "Ouvrir dans Capture One", action: () => void openInC1(path) },
      { label: "Nouveau dossier dedans…", key: "Ctrl+Maj+N", action: () => this.newFolderIn(path) },
      { row: this.toneRow(path) },
      { row: this.iconRow(path) },
      "-",
      { label: "Copier", key: "Ctrl+C", action: () => this.toClipboard([path], "copy") },
      { label: "Couper", key: "Ctrl+X", action: () => this.toClipboard([path], "cut") },
      { label: clip ? `Coller dedans (${clip.paths.size})` : "Coller dedans", key: "Ctrl+V", disabled: !clip, action: () => this.pasteInto(path) },
      { label: "Renommer…", key: "F2", action: () => this.renameItem(path) },
      { label: settings.favorites.includes(path) ? "Retirer des favoris" : "Ajouter aux favoris", action: () => {
        const k = settings.favorites.indexOf(path);
        if (k >= 0) settings.favorites.splice(k, 1); else settings.favorites.push(path);
        saveSettings(); this.buildSide();
      } },
      { label: "Afficher dans le Finder / l'Explorateur", action: () => reveal(path) },
      { label: "C'est pour un client…", action: () => openAssignClient([path]) },
      { label: "Copier sur l'archive…", action: () => void proposerArchive([path], shootTitle(path), true) },
      { label: "Faire choisir le client…", action: () => void sendToClient(path, { onChange: () => this.afterSend() }) },
      { label: "Livrer au client…", action: () => void openAlbum(path, [], () => this.afterSend()) },
      { label: "♥ Récupérer la sélection", action: () => void recoverSelection(path, () => void this.reload([path, dirname(path)])) },
      { label: "✦ Ranger avec Claude…", action: () => openOrganizer(path, { refresh: () => { this.refreshTreeIcons(); void this.reload([path, dirname(path)]); } }) },
    ];
    if (!app.volumes.some((v) => v.path === path)) items.push("-", { label: "Supprimer le dossier…", key: "Suppr", danger: true, action: () => this.deleteFolder(path) });
    contextMenu(ev, items);
  }

  areaMenu(ev: MouseEvent) {
    if (!this.folder) return;
    const here = this.folder;
    contextMenu(ev, [
      { label: "Nouveau dossier…", key: "Ctrl+Maj+N", action: () => this.newFolderIn(here) },
      { label: clip ? `Coller ici (${clip.paths.size})` : "Coller ici", key: "Ctrl+V", disabled: !clip, action: () => this.pasteInto(here) },
      { label: "♥ Récupérer la sélection", action: () => void recoverSelection(here, () => void this.reload([here])) },
      { label: "Tout sélectionner", key: "Ctrl+A", action: () => this.toutChoisir() },
      { label: "Actualiser", key: "F5", action: () => this.open(here) },
      { label: "Ouvrir dans Capture One", action: () => void openInC1(here) },
      { label: "Afficher dans le Finder / l'Explorateur", action: () => reveal(here) },
      "-",
      { row: this.toneRow(here) },
    ]);
  }

  toClipboard(paths: string[], mode: "copy" | "cut") {
    if (!paths.length) return toast("Sélectionnez d'abord des fichiers");
    clip = { mode, paths: new Set(paths) };
    this.repaint();
    toast(`${plural(paths.length, "élément")} ${mode === "cut" ? "coupé(s)" : "copié(s)"} — Ctrl+V dans le dossier de destination`, "info", 2200);
  }

  async pasteInto(dest: string) {
    if (!clip) return toast("Rien à coller : Ctrl+C ou Ctrl+X d'abord");
    const { mode, paths } = clip;
    const ok = await this.transfer([...paths], dest, mode === "cut" ? "move" : "copy");
    if (ok && mode === "cut") { clip = null; this.repaint(); }
  }

  /** Séance d'où partent ces fichiers. */
  private actBase(paths: string[]) { const b = this.baseFolder(); return b && paths.every((p) => p !== b && isInside(p, b)) ? b : dirname(paths[0]); }

  /** « Copier dans X », « Déplacer dans Y » : ses places habituelles, si leur disque est branché. */
  private usualItems(list: Entry[], paths: string[]): MenuItem[] {
    const there = (d: string) => !d.startsWith("/Volumes/") || app.volumes.some((v) => isInside(d, v.path));
    return (["copie", "deplace"] as const).flatMap((w) => usual(w, this.actBase(paths))
      .filter((d) => there(d) && !paths.some((p) => dirname(p) === d) && !(isExportsPlace(d) && list.some(isUnfinished))).slice(0, 1)
      .map((d) => ({ label: `★ ${w === "copie" ? "Copier" : "Déplacer"} dans « ${basename(d)} »`, action: async () => {
        // Le dossier habituel d'une nouvelle séance n'existe pas encore.
        try { if (w === "deplace") await api.makeDir(d); } catch (e) { return void toast("Dossier impossible à créer : " + e, "err", 7000); }
        await this.transfer(paths, d, w === "copie" ? "copy" : "move");
      } })));
  }

  /** Déplace ou copie des fichiers / dossiers. Jamais d'écrasement : un nom déjà pris devient « nom (2) ». */
  async transfer(paths: string[], dest: string, how: "move" | "copy"): Promise<boolean> {
    paths = paths.filter((p) => !(how === "move" && dirname(p) === dest));
    if (!paths.length) { toast("Déjà dans ce dossier"); return false; }
    if (paths.some((p) => isInside(dest, p))) { toast("Impossible de mettre un dossier dans lui-même", "err"); return false; }
    let r: OpReport | null = null;
    try {
      r = await runJob(`${how === "move" ? "Déplacement" : "Copie"} de ${plural(paths.length, "élément")} → ${basename(dest)}`,
        (job) => how === "move" ? api.movePaths(paths, dest, job) : api.copyPaths(paths, dest, job),
        (x) => `${plural(x.done, "élément")} ${how === "move" ? "déplacé(s)" : "copié(s)"}${x.failed.length ? ` · ${x.failed.length} échec(s)` : ""}`);
    } catch (e) { toast("Échec : " + e, "err", 8000); }
    if (!r) return false;
    if (how === "move" && r.moves.length) {
      this.undo.push({ t: "moves", moves: r.moves, what: plural(r.moves.length, "élément") });
      this.rekeyColors(r.moves);
    }
    // Un déplacement est déjà annoncé par rekeyColors.
    if (how === "copy" && r.done) void arrive([...paths.map(basename), ...r.renamed.map((x) => x[1])].map((n) => join(dest, n)));
    learnAct(how === "move" ? "deplace" : "copie", this.actBase(paths), dest, r.done);
    const msg = `${plural(r.done, "élément")} ${how === "move" ? "déplacé(s)" : "copié(s)"} vers « ${basename(dest)} »` + (r.renamed.length ? ` · ${r.renamed.length} renommé(s) pour ne rien écraser` : "") + (how === "move" ? " · Ctrl+Z pour annuler" : "");
    if (r.failed.length) toast(`${msg} — ${r.failed.length} échec(s) : ${r.failed[0][1]}`, "err", 9000); else toast(msg, "ok", 3500);
    await this.reload([dest, ...paths.map(dirname)]);
    void this.doubler(paths, dest, r);
    return true;
  }

  /** Un client ou un dossier vient d'arriver d'un autre disque : on propose la deuxième copie, sur l'archive. */
  private async doubler(paths: string[], dest: string, r: OpReport) {
    if (!r.done || r.failed.length || paths.every((p) => disque(p) === disque(dest))) return;
    const proj = await api.projectOf(dest).catch(() => null);
    if (proj) { if (proj[1].category !== "perso") await proposerArchive([proj[0]], shootTitle(proj[0]) === basename(proj[0]) ? proj[1].name : shootTitle(proj[0])); return; }
    // Renommé pour ne rien écraser, ou de simples fichiers : on ne devine pas quel dossier copier.
    const dirs = r.renamed.length ? [] : (await api.listDirs(dest).catch(() => [])).filter((d) => paths.some((p) => basename(p) === d.name)).map((d) => d.path);
    if (dirs.length) await proposerArchive(dirs, dirs.length > 1 ? plural(dirs.length, "dossier") : shootTitle(dirs[0]));
  }

  /** Les couleurs et icônes choisies suivent un dossier déplacé ou renommé. */
  rekeyColors(moves: [string, string][]) { rekeyFolders(moves); }

  async renameItem(path: string) {
    const old = basename(path);
    const name = await askName("Renommer", old, "Renommer");
    if (!name || name === old) return;
    try {
      const to = await api.renamePath(path, name);
      this.undo.push({ t: "rename", from: path, to });
      this.rekeyColors([[path, to]]);
      toast("Renommé · Ctrl+Z pour annuler", "ok", 2000);
      if (this.folder && isInside(this.folder, path)) return this.open(to + this.folder.slice(path.length));
      await this.reload([dirname(path)]);
    } catch (e) { toast("Impossible de renommer : " + e, "err", 6000); }
  }

  async newFolderIn(parent: string) {
    const name = await askName("Nouveau dossier dans « " + basename(parent) + " »", "Nouveau dossier", "Créer");
    if (!name) return;
    try {
      const p = await api.newFolder(parent, name);
      toast(`Dossier « ${basename(p)} » créé`, "ok", 1800);
      await this.reload([parent]);
    } catch (e) { toast("Impossible de créer le dossier : " + e, "err", 6000); }
  }

  async deleteFolder(path: string) {
    if (app.volumes.some((v) => v.path === path)) return void toast("Par sécurité, un disque entier ne peut pas être supprimé", "err");
    const st = await api.dirStats(path).catch(() => null);
    const how = await new Promise<"trash" | "forever" | null>((resolve) => {
      let done = false;
      const end = (v: "trash" | "forever" | null) => { if (!done) { done = true; resolve(v); m.close(); } };
      const m = modal("Supprimer le dossier « " + basename(path) + " » ?", { onClose: () => { if (!done) { done = true; resolve(null); } } });
      m.body.append(
        h("p.path", path),
        st ? h("p", st.files || st.dirs ? [h("strong", plural(st.files, "fichier")), st.dirs ? ` dans ${plural(st.dirs, "sous-dossier")}` : "", ` · ${fmtSize(st.bytes)}`, st.photos || st.videos ? ` (${plural(st.photos, "photo")}, ${plural(st.videos, "vidéo")})` : ""] : "Ce dossier est vide.") : null,
        isExportsPlace(path) ? h("p.err-text", "Attention : ce sont vos photos retouchées ou vos vidéos finales, pas des photos brutes.") : null,
        h("p.small.muted", "Par défaut, le dossier va à la corbeille : vous pourrez le récupérer."),
      );
      const cancel = h("button", { onclick: () => end(null) }, "Annuler") as HTMLButtonElement;
      m.foot.append(h("button.danger", { title: "Sans corbeille : impossible à récupérer", onclick: () => end("forever") }, "Supprimer définitivement"), h("div.grow"), cancel,
        h("button.primary", { onclick: () => end("trash") }, "Mettre à la corbeille"));
      cancel.focus();
    });
    if (!how) return;
    if (how === "forever" && !(await confirmBox("Vraiment définitivement ?", `« ${basename(path)} » et tout son contenu seront effacés du disque, sans passer par la corbeille.`, "Effacer", true))) return;
    const rescued = await guardExports([path]);
    if (!rescued) return;
    try {
      const forever = how === "forever" ? (await wipeFiles([path], true), true) : await orWipe([path], () => api.deleteDir(path, false), true);
      setFolderColor(path, null); saveSettings();
      toast(forever ? "Dossier effacé" : "Dossier mis à la corbeille", "ok", 2000);
      if (this.folder && isInside(this.folder, path)) return this.open(dirname(path));
      await this.reload([dirname(path)]);
    } catch (e) {
      if (rescued.length) screens.moved(rescued); // dossier resté là : la mise à l'abri s'annule avec Ctrl+Z
      toast("Impossible de supprimer : " + e, "err", 8000);
    }
  }

  /** Recharge le dossier ouvert s'il est touché, et les branches de l'arbre concernées. */
  async reload(dirs: string[]) {
    const set = new Set(dirs);
    for (const d of set) {
      const row = this.tree.querySelector(`[data-path="${CSS.escape(d)}"]`);
      const node = row?.parentElement;
      const kids = node?.querySelector(":scope > .kids");
      if (!node || !kids || !node.classList.contains("open")) continue;
      const list = await api.listDirs(d).catch(() => null);
      if (list) kids.replaceChildren(...list.map((x) => this.treeNode(x)));
    }
    if (this.folder && (set.has(this.folder) || [...set].some((d) => isInside(this.folder!, d)))) {
      const f = this.folder;
      // Même dossier : sélection, place et annulations gardées. Illisible : open() dit pourquoi.
      if (!(await this.relire(true))) await this.open(f);
      else {
        const proj = await api.projectOf(f).catch(() => null);
        if (this.folder === f) { this.project = proj; this.markPicked(); this.repaint(); this.scheduleInfo(); this.buildSide(); }
      }
    }
    else if (this.together) await this.openTogether(this.together.id, this.together.name, this.together.homes);
    window.dispatchEvent(new Event("planche:fs-changed"));
  }

  refreshTreeIcons() {
    this.tree.querySelectorAll<HTMLElement>(".node[data-path]").forEach((row) => {
      const p = row.dataset.path!;
      row.querySelector(".ficon")?.replaceWith(folderIcon(basename(p) || p, "s", p));
    });
  }

  dragSource(el: HTMLElement, paths: () => string[]) {
    el.draggable = true;
    el.addEventListener("dragstart", (ev) => {
      dragging = paths();
      ev.dataTransfer?.setData("text/plain", dragging.join("\n"));
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "copyMove";
      if (dragging.length > 1 && ev.dataTransfer) {
        const n = h("div.dragn", plural(dragging.length, "élément"));
        document.body.append(n); ev.dataTransfer.setDragImage(n, -10, -10); setTimeout(() => n.remove());
      }
    });
    el.addEventListener("dragend", () => { dragging = []; document.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop")); });
  }

  /** Lâcher sur un dossier : déplacer (Alt / Option ou Ctrl : copier). */
  dropTarget(el: HTMLElement, dest: string) {
    el.addEventListener("dragover", (ev) => {
      if (!dragging.length || dragging.includes(dest) || dragging.some((p) => isInside(dest, p))) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = ev.altKey || ev.ctrlKey ? "copy" : "move";
      el.classList.add("drop");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop"));
    el.addEventListener("drop", (ev) => {
      ev.preventDefault(); el.classList.remove("drop");
      const list = dragging; dragging = [];
      if (list.length) this.transfer(list, dest, ev.altKey || ev.ctrlKey ? "copy" : "move");
    });
  }

  /** Photos déjà copiées dans le dossier Livraison du projet : badge « Livrée ». */
  async loadDelivered(path: string, list: Entry[]) {
    if (!this.project) return;
    const dirs = [...new Set(list.filter((e) => e.kind !== "video").map((e) => e.dir))].slice(0, 40);
    let any = false;
    for (const d of dirs) {
      const names = await api.deliveredIn(d).catch(() => [] as string[]);
      if (this.folder !== path) return;
      const set = new Set(names);
      for (const e of list) if (e.dir === d) { e.delivered = set.has(e.name); any ||= e.delivered; }
    }
    if (any) this.repaint();
  }

  // ---------- clavier ----------

  onKey(e: KeyboardEvent) {
    if (!this.visible || document.querySelector(".backdrop, .ctx")) return;
    const t = e.target as HTMLElement;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && t && !isTyping(t)) t.blur();
    else if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) {
      if (e.key === "Escape") t.blur();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const list = this.viewer ? this.viewer.targets() : this.cibles();
    const k = e.key;
    if (mod && k.toLowerCase() === "z") { e.preventDefault(); this.undoLast(); return; }
    if (mod && k.toLowerCase() === "a") { e.preventDefault(); this.toutChoisir(); return; }
    if (mod && k.toLowerCase() === "d") { e.preventDefault(); this.sel.clear(); this.repaint(); return; }
    if (mod && k.toLowerCase() === "f") { e.preventDefault(); ($(".search", this.filterBar) as HTMLInputElement)?.focus(); return; }
    if (mod && k.toLowerCase() === "e") { e.preventDefault(); this.exportSel(); return; }
    if (mod && e.shiftKey && k.toLowerCase() === "c") { e.preventDefault(); this.copyDialog(this.viewer ? list : this.targets()); return; }
    if (mod && e.shiftKey && k.toLowerCase() === "n") { e.preventDefault(); if (this.folder) this.newFolderIn(this.folder); return; }
    if (mod && !e.shiftKey && (k.toLowerCase() === "c" || k.toLowerCase() === "x")) {
      if (window.getSelection()?.toString()) return; // texte sélectionné : copie normale
      e.preventDefault(); this.toClipboard(list.map((x) => x.path), k.toLowerCase() === "x" ? "cut" : "copy"); return;
    }
    if (mod && !e.shiftKey && k.toLowerCase() === "v") { e.preventDefault(); if (this.folder) this.pasteInto(this.folder); return; }
    if (k === "F2") { e.preventDefault(); if (list.length === 1) this.renameItem(list[0].path); else if (list.length > 1) toast("Choisissez une seule photo à renommer"); return; }
    if ((k === "Delete" || k === "Backspace") && e.shiftKey && (k === "Delete" || mod)) { e.preventDefault(); this.deleteForever(list); return; }
    if (k === "Delete" || (k === "Backspace" && e.metaKey)) { e.preventDefault(); this.trash(list); return; }
    if (mod) return;
    const digit = chiffre(e);
    if (digit && +digit <= 5) { e.preventDefault(); this.rate(list, +digit); return; }
    const colorKey: Record<string, Color> = { "6": "red", "7": "yellow", "8": "green", "9": "blue" };
    if (digit && colorKey[digit]) { e.preventDefault(); this.label(list, colorKey[digit]); return; }
    if (k === "v" || k === "V") { e.preventDefault(); this.label(list, "purple"); return; }
    if (k === "x" || k === "X") { e.preventDefault(); this.reject(list); return; }
    if (k === "d" || k === "D") { e.preventDefault(); this.toLooks(); return; }
    if (k === "s" || k === "S") { e.preventDefault(); this.toSelection(this.viewer ? list : undefined); return; }
    if (k === "F5") { e.preventDefault(); if (this.folder) this.open(this.folder); else if (this.together) void this.openTogether(this.together.id, this.together.name, this.together.homes); return; }
    if (this.viewer) { this.viewer.onKey(e); return; }
    if (this.centre?.touche(e)) { e.preventDefault(); return; }
    const pas = this.film ? 1 : this.cols, page = this.film ? Math.max(1, Math.floor(this.grid.clientWidth / (this.cellW + GAP))) : this.cols * Math.max(1, Math.floor(this.grid.clientHeight / (this.cellH + GAP)));
    switch (k) {
      case "ArrowRight": e.preventDefault(); this.setCursor(this.cur + 1, e.shiftKey); break;
      case "ArrowLeft": e.preventDefault(); this.setCursor(this.cur - 1, e.shiftKey); break;
      case "ArrowDown": e.preventDefault(); this.setCursor(this.cur + pas, e.shiftKey); break;
      case "ArrowUp": e.preventDefault(); this.setCursor(this.cur - pas, e.shiftKey); break;
      case "Home": e.preventDefault(); this.setCursor(0, e.shiftKey); break;
      case "End": e.preventDefault(); this.setCursor(this.view.length - 1, e.shiftKey); break;
      case "PageDown": e.preventDefault(); this.setCursor(this.cur + page, e.shiftKey); break;
      case "PageUp": e.preventDefault(); this.setCursor(this.cur - page, e.shiftKey); break;
      case " ": case "Enter": e.preventDefault(); if (this.cur >= 0) this.pleinEcran(); break;
      case "g": case "G": e.preventDefault(); this.poserVue("grille"); break;
      case "e": case "E": e.preventDefault(); this.poserVue("image"); break;
      case "c": case "C": e.preventDefault(); this.poserVue("comparer"); break;
      // Sur un Mac, la touche « supprimer » envoie Backspace : elle supprime (après confirmation), elle ne change pas de dossier.
      case "Backspace": e.preventDefault(); void this.trash(list); break;
      case "Tab": e.preventDefault(); basculer("trier"); setTimeout(() => { this.layout(); this.render(true); }, 0); break;
    }
  }

  // ---------- panneau d'infos ----------

  scheduleInfo() {
    clearTimeout(this.infoTimer);
    this.infoTimer = window.setTimeout(() => this.renderInfo(), 90);
  }

  async renderInfo() {
    const e = this.view[this.cur];
    const proj = this.project;
    const projBox = proj ? this.projectCard(proj[0], proj[1]) : this.folder ? h("div.card.soft",
      h("div.muted.small", "Ce dossier n'est pas suivi comme projet."),
      h("div.row.wrap", h("button.small", { title: "Délai de livraison et rappels pour ce dossier", onclick: (ev: MouseEvent) => contextMenu(ev, (["client", "evenement", "mariage", "perso"] as const).map((c) => ({ label: CATEGORY_LABEL[c], action: async () => {
        const p = await api.trackProject(this.folder!, c, this.all.some((x) => x.kind === "video") && !this.all.some((x) => x.kind !== "video") ? "video" : "photo").catch((e) => { toast("Impossible de suivre ce dossier : " + e, "err", 8000); return null; });
        if (!p) return;
        this.project = [this.folder!, p]; this.renderInfo(); toast("Projet suivi : délai et rappels activés", "ok");
      } }))) }, "Suivre comme projet ▾"),
        h("button.small", { title: "Livrer les photos finies : un album en ligne, à télécharger en haute définition. Pas besoin d'un projet", onclick: () => this.deliver() }, "Livrer au client"), this.sendButton())) : null;
    if (!e) { this.info.replaceChildren(projBox ?? h("div")); return; }
    const sel = this.sel.size;
    const exif = h("dl.exif");
    this.info.replaceChildren(
      h("div.info-thumb", e.kind === "video" ? h("div.ph", "▶") : h("img", { src: fileUrl("thumb", e.path, e.mtime) })),
      h("div.info-name", { title: e.path }, e.name),
      h("div.muted.small", fmtSize(e.size), " · ", fmtDateTime(e.mtime), sel > 1 ? ` · ${sel} sélectionnées` : ""),
      h("div.rate-edit", ...[1, 2, 3, 4, 5].map((n) => h("button.star" + (e.rating >= n ? ".on" : ""), { title: `${n} (touche ${n})`, onclick: () => this.rate(this.cibles(), e.rating === n ? 0 : n) }, "★")),
        h("button.rej" + (e.rating < 0 ? ".on" : ""), { title: "Rejeter (X)", onclick: () => this.reject(this.cibles()) }, "✕")),
      h("div.label-edit", ...COLORS.map((c) => h("button.lab" + (e.label === c ? ".on" : ""), { title: `${settings.labels[c].name} (${{ red: 6, yellow: 7, green: 8, blue: 9, purple: "V" }[c]})`, onclick: () => this.label(this.cibles(), c) }, h("span.dot." + c), settings.labels[c].name))),
      remarkCard(e.remark) ?? "",
      e.kind === "video" ? "" : h("div.side-sec", h("h3", "Prise de vue"), exif),
      h("div.row.wrap", h("button.small.av", { "data-g": "Le fichier", "data-nom": "Voir le fichier sur le disque", title: "Afficher le fichier", onclick: () => reveal(e.path) }, "Afficher le fichier"), h("button.small" + (canLook(e) ? ".av" : ""), { "data-nom": "Agrandir (Espace)", onclick: () => this.openViewer(this.cur) }, "Agrandir"), canLook(e) ? h("button.small.action", { title: "Ouvrir dans Looks (D)", onclick: () => this.toLooks() }, h("span.co", "Looks"), h("span.si", "Donner un look")) : null),
      h("div.row",
        h("button.small.av", { "data-g": "Enlever", "data-nom": "Mettre à la corbeille", title: "Corbeille (Suppr)", onclick: () => this.trash(this.cibles()) }, "Corbeille"),
        h("button.small.danger.av", { "data-nom": "Supprimer pour toujours…", title: "Sans corbeille, après confirmation (Maj + Suppr)", onclick: () => this.deleteForever(this.cibles()) }, "Supprimer…"), boutonPlus(undefined, ".small.si")),
      projBox ? h("div.side-sec", h("h3", "Projet"), projBox) : "",
    );
    plier(this.info, "trier");
    if (e.kind !== "video") {
      const path = e.path;
      const rows = await api.exifInfo(path).catch(() => []);
      if (this.view[this.cur]?.path !== path) return;
      if (!rows.length) exif.parentElement!.hidden = true;
      exif.replaceChildren(...rows.flatMap(([k, v]) => [h("dt", k), h("dd", v)]));
    }
  }

  /** « Capture One : 120 retouchées sur 300 · 80 exportées » pour le dossier affiché. */
  c1Line(): HTMLElement {
    const photos = this.all.filter((e) => e.kind === "raw" || (e.kind !== "video" && !this.all.some((x) => x.kind === "raw")));
    const ed = photos.filter((e) => e.c1).length, ex = photos.filter((e) => e.c1 === "exported").length;
    const pct = photos.length ? Math.round((ed / photos.length) * 100) : 0;
    return h("div.c1-line", h("div.small", h("strong", "Capture One"), ` · ${ed} retouchées sur ${photos.length} · ${ex} exportées`),
      h("div.tl", h("div.tl-fill.c1fill", { style: `width:${pct}%` })));
  }

  /** Photos à livrer, sélection, retouche et responsable du projet affiché. */
  followBox(path: string, p: Project): HTMLElement {
    const box = h("div.follow-box");
    const fill = (c: C1Summary | null) => box.replaceChildren(
      followLine(p, c) ?? h("span.small.muted", "Nombre de photos à livrer et responsable : pas encore indiqués."),
      h("button.small", { onclick: () => editFollowDialog(p, c, async (patch) => {
        Object.assign(p, patch);
        await api.updateProject(path, patch).then(() => toast("Suivi enregistré", "ok"), (e) => toast("Échec : " + e, "err"));
        this.renderInfo();
      }) }, "Suivi…"));
    const hit = this.followCache.get(path);
    if (hit && Date.now() - hit.t < 30_000) fill(hit.c);
    else { fill(null); api.c1Summary(path).then((c) => { this.followCache.set(path, { t: Date.now(), c }); fill(c); }, () => {}); }
    return box;
  }

  /** Sélection en ligne du dossier ouvert (le suit comme projet si besoin). */
  sendButton(folder = this.folder): HTMLElement {
    const who = personLabel(this.project?.[1].category).toLowerCase();
    return h("button.small", { title: `Mettre les photos en ligne : le ${who} reçoit un lien et choisit ses préférées`, onclick: () => folder && sendToClient(folder, { onChange: () => this.afterSend() }) }, `Faire choisir le ${who}`);
  }

  async afterSend() {
    if (!this.folder) return;
    const f = this.folder;
    const proj = await api.projectOf(f).catch(() => null);
    if (this.folder !== f) return;
    this.project = proj; this.renderInfo();
  }

  projectCard(path: string, p: Project): HTMLElement {
    const left = leftDays(p);
    const status = h("select.small.av", { "data-g": "Le projet", "data-nom": "Où en est-il ?", onchange: async (ev: Event) => {
      const status = (ev.target as HTMLSelectElement).value as Project["status"], deliveredAt = status === "livre" ? Date.now() : p.deliveredAt;
      try { await api.updateProject(path, { status, deliveredAt: deliveredAt ?? null }); Object.assign(p, { status, deliveredAt }); toast("Statut : " + STATUS_LABEL[status], "ok"); }
      catch (e) { toast("Statut pas enregistré : " + e, "err", 7000); }
      this.renderInfo();
    } }, ...Object.entries(STATUS_LABEL).map(([v, t]) => h("option", { value: v, selected: p.status === v }, t)));
    return h("div.card.soft.zone",
      h("div.small.muted", "Projet " + CATEGORY_LABEL[p.category]),
      h("div.strong", p.name),
      p.status === "livre" ? h("div.pill.ok", "Livré") : left === null ? null : h("div.pill" + (left < 0 ? ".late" : left <= 2 ? ".warn" : ""), left < 0 ? `En retard de ${plural(-left, "jour")}` : left === 0 ? "À livrer aujourd'hui" : `Livraison dans ${plural(left, "jour")}`),
      left !== null && p.status !== "livre" ? h("div.small.muted", "Livraison le " + fmtDate(dueDate(p)!) + " · " + p.deadlineDays + " j après le shooting") : null,
      this.hasC1 ? this.c1Line() : null,
      this.followBox(path, p),
      h("div.small.muted", "Dernière activité " + ago(p.lastActivity)),
      h("div.row.wrap", p.media !== "video" ? this.sendButton() : null, h("button.small" + (p.album?.url || delivered.has(path) ? ".on" : ""), { title: "Livrer les photos finies : un album en ligne, à télécharger en haute définition", onclick: () => void openAlbum(path, [], () => this.afterSend()) }, `Livrer au ${personLabel(p.category).toLowerCase()}`), h("button.small.av", { "data-g": "Livraison", title: `Comparer les photos retouchées avec la sélection du ${personLabel(p.category).toLowerCase()}`, onclick: () => deliveryDialog(path, p.name, async () => {
        const fait = { status: "livre" as const, deliveredAt: Date.now() };
        try { await api.updateProject(path, fait); Object.assign(p, fait); toast("Projet marqué livré", "ok"); } catch (e) { toast("Pas enregistré : " + e, "err", 7000); }
        this.renderInfo();
      }) }, "Vérifier la livraison")),
      h("div.row", h("button.small.av", { title: exportsHint(p), onclick: () => void openExports(path, p) }, exportsLabel(p))),
      h("div.small.muted", exportsHint(p)),
      h("div.row", status, h("button.small.av", { "data-nom": "Changer le délai…", title: "Changer le délai (compté depuis le jour du shooting)", onclick: () => editDeadlineDialog(p, async (patch) => {
        Object.assign(p, patch);
        await api.updateProject(path, patch).then(() => toast("Délai enregistré", "ok"), (e) => toast("Échec : " + e, "err"));
        this.renderInfo();
      }) }, "Délai…")),
      h("div.row",
        h("button.small.av", { "data-nom": "Changer le type…", title: "Corriger le type : client, mariage, événement ou perso", onclick: () => changeTypeDialog(p, async (patch) => {
          const ok = await api.updateProject(path, patch).then(() => true, (e) => { toast("Échec : " + e, "err"); return false; });
          if (ok) Object.assign(p, patch);
          this.renderInfo();
          return ok;
        }) }, "Type…"),
        h("button.small.av", { title: "Ne plus suivre ce dossier comme projet (les fichiers ne bougent pas)", onclick: async () => {
          if (!(await untrackProject([path], p))) return;
          if (this.project?.[0] === path) this.project = null;
          this.renderInfo();
        } }, "Ne plus suivre")), boutonPlus(undefined, ".small.si"));
  }

  // ---------- visionneuse ----------

  /** Looks s'ouvre sur la photo courante et les photos choisies, avec toute la liste affichée ici. */
  toLooks() {
    this.viewer?.close();
    if (!this.targets().some(canLook)) return toast("Looks ouvre les photos et les vidéos : choisissez-en une.");
    window.dispatchEvent(new Event("planche:looks"));
  }
  /** Se place sur ce fichier s'il est affiché. */
  point(path: string): boolean {
    const i = this.view.findIndex((e) => e.path === path), v = this.viewer;
    if (i >= 0 && v && !v.compare) { if (v.i !== i) { v.i = i; v.zoomed = false; v.show(); } }
    else if (i >= 0 && i !== this.cur) this.setCursor(i, false);
    return i >= 0;
  }
  /** Montre ce fichier dans son dossier. */
  async reveal(path: string) {
    if (this.point(path)) return;
    this.openTree(dirname(path)); await this.open(dirname(path));
    if (!this.point(path) && this.all.some((e) => e.path === path)) toast("Cette photo est cachée par les filtres du moment.");
  }

  openViewer(i: number) {
    if (!this.view[i]) return;
    this.viewer?.close(); this.centre?.pause();
    this.viewer = new Viewer(this, i, null);
  }

  // ---------- copie ----------

  /** « Mettre dans Sélection » : les photos données (visionneuse, clic droit), sinon celles choisies ou les étoilées. */
  toSelection(list?: Entry[]) {
    const photos = (l: Entry[]) => l.filter((e) => e.kind !== "video").map((e) => e.path);
    if (list) {
      const chosen = photos(list);
      if (!chosen.length) return toast(list.length ? "La sélection, c'est pour les photos." : "Choisissez d'abord des photos.");
      return void putInSelection({ chosen, starred: [] });
    }
    // Trier garde toujours une photo choisie (le curseur) : une seule ne veut pas dire que c'est voulu.
    void putInSelection({ chosen: photos(this.view.filter((e) => this.sel.has(e.path))), starred: photos(this.view.filter((e) => e.rating > 0)), cursor: this.sel.size <= 1 });
  }

  baseFolder(): string {
    return this.project?.[0] ?? this.folder ?? this.view[this.cur]?.dir ?? "";
  }

  copyDialog(list: Entry[], color?: Color) {
    if (!list.length) return toast("Rien à copier : sélectionnez des fichiers");
    // Plusieurs personnes : une couleur va chez chacune ; un autre dossier, lui, est choisi pour tous.
    const homes = this.byHome(list), many = homes.length > 1, base = homes[0]?.base ?? this.baseFolder();
    const m = modal(`Copier ${plural(list.length, "fichier")}`);
    let dest = "", asked: Color | null = null;
    const destLabel = h("div.path", "Choisissez une destination");
    const destHint = h("span.hint", ""), leftOut = h("p.small", "");
    // Un RAW ou un rush n'est pas une photo finie : il ne va jamais avec les retouches.
    const apart = () => (!!asked && colorApart(asked)) || isExportsPlace(dest);
    const chosen = () => (apart() ? list.filter((e) => !isUnfinished(e)) : list);
    const show = () => {
      destHint.textContent = apart() ? finishedHint(dest) : "";
      const n = list.length - chosen().length;
      leftOut.textContent = !n ? "" : n === list.length
        ? "Il n'y a ici que des photos brutes (RAW) ou des rushes : ils ne vont pas avec les photos finies. Exportez d'abord ces photos en JPEG."
        : `${plural(n, "photo brute (RAW) ou rush ne sera pas copié", "photos brutes (RAW) ou rushes ne seront pas copiés")} : ici, seulement des photos et vidéos finies.`;
    };
    // Retouches et réseaux sociaux vont dans un dossier à part : son chemin est demandé au moteur.
    const pickColor = async (c: Color) => {
      asked = c; dest = ""; destLabel.textContent = "…"; show();
      const d = await exportDest(base, settings.labels[c].folder, c).catch((e) => { toast("Dossier introuvable : " + e, "err", 7000); return ""; });
      if (asked === c) { dest = d; destLabel.textContent = d && many ? `Chacun dans son dossier : ${homes.map((x) => x.name).join(", ")}` : d || "Choisissez une destination"; show(); if (d && many) destHint.textContent = ""; }
    };
    if (color) void pickColor(color);
    const opts = COLORS.map((c) => h("button.choice" + (color === c ? ".on" : ""), { onclick: (ev: Event) => {
      void pickColor(c);
      m.body.querySelectorAll(".choice").forEach((b) => b.classList.remove("on")); (ev.currentTarget as HTMLElement).classList.add("on");
    } }, h("span.dot." + c), h("span", settings.labels[c].name), h("span.muted.small", colorApart(c) ? (hasExportsPlace(base) ? "Dossier à part" : "Hors de la séance") : settings.labels[c].folder)));
    const other = h("button.choice", { onclick: async () => { const p = await pickFolder("Copier vers…", base); if (p) { asked = null; dest = p; destLabel.textContent = p; show(); m.body.querySelectorAll(".choice").forEach((b) => b.classList.remove("on")); } } }, "📁 Autre dossier…");
    const mine = (many ? [] : usual("copie", base)).map((d) => h("button.choice", { title: d, onclick: (ev: Event) => {
      asked = null; dest = d; destLabel.textContent = d; show();
      m.body.querySelectorAll(".choice").forEach((b) => b.classList.remove("on")); (ev.currentTarget as HTMLElement).classList.add("on");
    } }, h("span", "★ " + basename(d)), h("span.muted.small", "Comme d'habitude")));
    const rename = h("input", { type: "text", placeholder: "Laisser vide pour garder les noms d'origine", value: settings.renamePattern }) as HTMLInputElement;
    m.body.append(
      h("p.muted.small", this.project ? `Pour le projet « ${this.project[1].name} »` : many ? `Photos de ${homes.map((x) => x.name).join(", ")}` : "Dans le dossier courant"),
      h("div.choices", ...mine, ...opts, other), destLabel, destHint, leftOut,
      h("label.field", h("span", "Renommer (facultatif)"), rename,
        h("span.hint", "{projet} nom du projet · {n} numéro 001 · {date} date · {nom} nom d'origine. Exemple : {projet}_{n}")),
      h("p.muted.small", "Chaque copie est relue et vérifiée. Les XMP (étoiles, couleurs) suivent les fichiers. Les fichiers déjà présents à l'identique sont ignorés. La progression s'affiche en bas à droite : vous pouvez continuer à travailler et lancer d'autres copies."),
    );
    const go = h("button.primary", { onclick: async () => {
      if (!dest) return toast("Choisissez une destination");
      const files = chosen();
      if (!files.length) return toast("Rien à copier ici : ce sont des photos brutes (RAW) ou des rushes. Exportez d'abord ces photos en JPEG.", "info", 7000);
      settings.renamePattern = rename.value; saveSettings();
      m.close();
      const project = this.project, each = asked && many ? { color: asked, homes: homes.map((x) => ({ ...x, list: x.list.filter((e) => files.includes(e)) })).filter((x) => x.list.length) } : null;
      try {
        const sets = each ? await Promise.all(each.homes.map(async (x) => ({ base: x.base, name: x.name, files: x.list, dest: await exportDest(x.base, settings.labels[each.color].folder, each.color) }))) : [{ base, name: project?.[1].name ?? (homes.length ? homes[0].name : basename(base)), files, dest }];
        let copied = 0, skipped = 0; const failed: [string, string][] = [];
        for (const s of sets) try {
          const r = await runJob(`Copie${color ? ` du panier « ${settings.labels[color].name} »` : ""} de ${plural(s.files.length, "fichier")} → ${each ? s.name + " › " : ""}${basename(s.dest)}`,
            (job) => api.copyFiles(s.files.map((e) => e.path), s.dest, rename.value || null, s.name, job),
            (x) => `${plural(x.copied, "fichier copié", "fichiers copiés")}${x.failed.length ? ` · ${x.failed.length} en échec` : ""}`);
          copied += r.copied; skipped += r.skipped; failed.push(...r.failed);
          if (r.copied) void arrive([s.dest]);
          if (!asked) learnAct("copie", s.base, s.dest, r.copied);
        } catch (e) { if (!each) throw e; failed.push([s.name, String(e)]); }
        if (failed.length) toast(`${copied} copiés, ${failed.length} en échec : « ${failed[0][0]} » (${failed[0][1]})`, "err", 9000);
        else toast(`${plural(copied, "fichier copié et vérifié", "fichiers copiés et vérifiés")}${skipped ? `, ${skipped} déjà présents` : ""}`, "ok");
        if (color === "green" && project && project[1].status !== "livre") {
          project[1].status = "a_livrer"; await api.updateProject(project[0], { status: "a_livrer" }).catch(() => {}); this.renderInfo();
        }
      } catch (e) { toast("Échec de la copie : " + e, "err"); }
    } }, "Copier");
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), go);
  }

  /** Album de livraison : les photos et vidéos choisies, sinon celles que le filtre montre (sans les rushs). */
  deliver() {
    const from = this.folder ?? this.view[0]?.dir;
    if (!from) return toast("Rien à livrer ici.");
    const sel = this.view.filter((e) => (e.kind !== "video" || isFilm(e)) && this.sel.has(e.path) && e.path !== this.autoSel), pool = this.view.filter((e) => e.kind !== "video" || (isFilm(e) && !isUnfinished(e)));
    if (!pool.length && !sel.length) return toast("Rien à livrer dans ce dossier.");
    void this.sendAlbum(sel.length ? sel : pool, from);
  }
  /** Ces photos, personne par personne, quand plusieurs dossiers sont ouverts ensemble. */
  private byHome(list: Entry[]) { return (this.together?.homes ?? []).map((x) => ({ ...x, list: list.filter((e) => e.dir === x.dir || isInside(e.dir, x.dir)) })).filter((x) => x.list.length); }
  /** Un album va à une seule personne : les photos d'une autre ne partent jamais avec. */
  private async sendAlbum(list: Entry[], from: string) {
    const go = (dir: string, l: Entry[]) => void openAlbum(dir, l.map((e) => e.path), () => this.afterSend());
    const homes = this.byHome(list);
    if (homes.length < 2) return go(homes[0]?.dir ?? from, homes[0]?.list ?? list);
    const m = modal("Livrer à qui ?");
    m.body.append(h("p", "Ces photos sont à plusieurs personnes. Choisissez-en une : seules ses photos iront dans son album."),
      h("div.choices", ...homes.map((x) => h("button.choice", { onclick: () => { m.close(); go(x.dir, x.list); } }, h("strong", x.name), h("span.muted.small", plural(x.list.length, "fichier"))))));
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"));
  }

  exportSel() {
    // Dans la visionneuse ou avec une sélection : ces photos sont déjà cochées. Sinon, celles que le filtre montre.
    const pool = this.view.filter((e) => e.kind !== "video");
    const sel = (this.viewer?.targets() ?? this.targets()).filter((e) => e.kind !== "video" && e.path !== this.autoSel);
    const filtered = !this.viewer && this.view.length < this.all.length;
    openExport(pool, (sel.length > 1 || !filtered ? sel : pool).map((e) => e.path), this.baseFolder(), this.project?.[1].name ?? shootTitle(this.baseFolder()), this.together?.homes);
  }

  // ---------- Claude ----------

  /** Tri avec l'IA (src/review.ts) : analyse gratuite de toute la série, puis Claude par lots, sans limite. */
  claudeReview() {
    const list = this.targets().filter((e) => e.kind !== "video");
    // Un RAW et son JPEG = une seule photo (on garde le RAW) : sinon l'analyse les prend pour des doublons.
    const twinKey = (e: Entry) => e.dir + "/" + e.name.replace(/\.[^.]*$/, "").toLowerCase();
    const one = new Map<string, Entry>();
    for (const e of list.length > 1 ? list : this.view.filter((e) => e.kind !== "video")) {
      const k = twinKey(e), had = one.get(k);
      if (!had || (e.kind === "raw" && had.kind !== "raw")) one.set(k, e);
    }
    const photos = [...one.values()];
    if (!photos.length) return toast("Aucune photo à analyser");
    const byPath = new Map(photos.map((e) => [e.path, e]));
    openReview(photos.map((e) => ({ path: e.path, name: e.name, mtime: e.mtime, rating: e.rating, kind: e.kind })), {
      onApplied: () => {}, // review.ts affiche déjà « N notes appliquées »
      // applyMeta par note (met aussi à jour le jumeau RAW/JPEG), avec UNE seule entrée Ctrl+Z pour tout.
      applyRatings: async (changes) => {
        const byRating = new Map<number, Entry[]>();
        for (const c of changes) { const e = byPath.get(c.path); if (e) byRating.set(c.rating, [...(byRating.get(c.rating) ?? []), e]); }
        const keys = new Set([...byRating.values()].flat().map(twinKey));
        this.undo.push({ t: "meta", items: this.all.filter((e) => keys.has(twinKey(e))).map((e) => ({ path: e.path, rating: e.rating, label: e.label })) });
        if (this.undo.length > 100) this.undo.shift();
        for (const [r, l] of byRating) await this.applyMeta(l, { rating: r }, false, false);
      },
    });
  }
}

// ---------- visionneuse : plein écran, ou au centre de Trier (`box`) ----------

class Viewer {
  b: Browser; i: number; compare: Entry[] | null; active = 0;
  el = h("div.viewer");
  stage = h("div.stage");
  bar = h("div.vbar");
  zoomed = false;

  private vu = "";

  constructor(b: Browser, i: number, compare: Entry[] | null, private box?: HTMLElement) {
    this.b = b; this.i = i; this.compare = compare;
    this.el.append(this.bar, this.stage);
    (box ?? document.body).append(this.el);
    if (box) this.el.classList.add("centre"); else this.show();
  }

  // Au centre de Trier : la grille décide de la photo, la visionneuse suit.
  /** Ne recharge que si la photo a changé ; sinon seules les notes sont redessinées. */
  suivre() {
    const l = this.compare ?? [this.b.view[this.i]], cle = l.map((e) => e.path + e.mtime).join("|");
    if (cle && cle === this.vu) return this.refresh();
    this.vu = cle; this.zoomed = false; this.show();
  }
  pause() { this.stage.querySelector("video")?.pause(); }
  arret() { this.pause(); panAbort?.abort(); this.el.remove(); }
  /** Comparaison : on passe d'une photo à l'autre sans défaire le choix. */
  activer(k: number) {
    this.active = k; if (!this.box) return this.refresh();
    const e = this.compare![k], b = this.b;
    if (b.sel.size < 2) b.sel = new Set([e.path]);
    b.cur = b.view.indexOf(e); b.scrollIntoView(b.cur); b.render(); b.repaint(); b.scheduleInfo();
  }
  /** Touches propres à la grande image ; les autres restent celles de la grille. */
  touche(e: KeyboardEvent): boolean {
    const n = this.compare?.length, d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (n && d && !e.shiftKey) this.activer((this.active + d + n) % n);
    else if (e.key.toLowerCase() === "z" && !n) this.toggleZoom();
    else if (e.key === "Escape") { if (this.zoomed) this.toggleZoom(); else this.b.poserVue("grille"); }
    else return false;
    return true;
  }

  shown() { return this.b.view[this.i]?.path; }
  /** La liste a changé derrière : la photo affichée reste celle que les touches visent. */
  recale(path?: string) {
    if (this.compare) {
      const now = new Map(this.b.all.map((e) => [e.path, e]));
      this.compare = this.compare.map((e) => now.get(e.path) ?? e); return;
    }
    const k = this.b.view.findIndex((e) => e.path === path);
    if (k >= 0) this.i = k; else this.reset();
  }

  targets(): Entry[] {
    if (this.compare) return [this.compare[this.active]].filter(Boolean);
    return [this.b.view[this.i]].filter(Boolean);
  }

  close() {
    panAbort?.abort(); this.el.remove(); this.b.viewer = null;
    // Après une comparaison : la photo active, pas celle de départ.
    const e = this.compare?.[this.active], c = this.b.centre;
    if (e && c?.compare?.includes(e)) return c.activer(c.compare.indexOf(e));
    const k = e ? this.b.view.indexOf(e) : -1;
    this.b.setCursor(Math.min(k >= 0 ? k : this.i, this.b.view.length - 1), false);
  }

  /** Après une suppression : on recale sur une photo qui existe encore. */
  reset() {
    if (this.compare) {
      const alive = new Set(this.b.view.map((e) => e.path));
      this.compare = this.compare.filter((e) => alive.has(e.path));
      this.active = Math.min(this.active, this.compare.length - 1);
      if (this.compare.length < 1) return this.close();
    } else {
      if (!this.b.view.length) return this.close();
      this.i = Math.min(this.i, this.b.view.length - 1);
    }
    this.zoomed = false;
    this.show();
  }

  go(d: number) {
    if (this.compare) { this.active = (this.active + d + this.compare.length) % this.compare.length; this.refresh(); return; }
    const n = Math.max(0, Math.min(this.b.view.length - 1, this.i + d));
    if (n !== this.i) { this.i = n; this.zoomed = false; this.show(); }
  }

  show() {
    this.stage.replaceChildren();
    this.stage.className = "stage" + (this.compare ? " compare n" + this.compare.length : "");
    if (this.compare) {
      if (!this.compare.length) { this.bar.replaceChildren(); this.stage.append(h("p.muted", "Il n'y a pas de photo à comparer ici.")); }
      this.compare.forEach((e, k) => {
        const pane = h("div.pane" + (k === this.active ? ".on" : ""), { onclick: () => this.activer(k) },
          h("img", { src: fileUrl("preview", e.path, e.mtime) }), h("div.pane-meta"));
        this.stage.append(pane);
      });
    } else {
      const e = this.b.view[this.i];
      if (e.kind === "video") {
        this.stage.append(h("video", { src: fileUrl("media", e.path), controls: true, autoplay: !this.box }));
      } else {
        const low = h("img.low", { src: fileUrl("thumb", e.path, e.mtime) });
        const hi = h("img.hi", { src: fileUrl(this.zoomed ? "full" : "preview", e.path, e.mtime), onload: () => low.remove() }) as HTMLImageElement;
        const wrap = h("div.imgwrap" + (this.zoomed ? ".zoom" : ""), low, hi);
        wrap.addEventListener("click", (ev) => this.toggleZoom(ev as MouseEvent));
        if (this.zoomed) enablePan(wrap);
        this.stage.append(wrap);
        // Préchargement des voisines.
        for (const d of [1, -1, 2]) { const n = this.b.view[this.i + d]; if (n && n.kind !== "video") new Image().src = fileUrl("preview", n.path, n.mtime); }
      }
    }
    this.refresh();
  }

  toggleZoom(ev?: MouseEvent) {
    const wrap = this.stage.querySelector(".imgwrap") as HTMLElement | null;
    if (!wrap) return;
    // Où l'on a cliqué dans la photo elle-même, sans les bandes noires autour.
    const im = ev?.target as HTMLImageElement | undefined, k = im?.naturalWidth ? Math.min(im.clientWidth / im.naturalWidth, im.clientHeight / im.naturalHeight) : 0;
    const part = (o: number, boite: number, n: number) => (k ? Math.max(0, Math.min(1, (o - (boite - n * k) / 2) / (n * k))) : 0.5);
    const rx = part(ev?.offsetX ?? 0, im?.clientWidth ?? 0, im?.naturalWidth ?? 0), ry = part(ev?.offsetY ?? 0, im?.clientHeight ?? 0, im?.naturalHeight ?? 0);
    this.zoomed = !this.zoomed;
    this.show();
    if (this.zoomed) {
      const w2 = this.stage.querySelector(".imgwrap") as HTMLElement;
      const img = w2.querySelector("img.hi") as HTMLImageElement;
      const center = () => { w2.scrollLeft = img.clientWidth * rx - w2.clientWidth / 2; w2.scrollTop = img.clientHeight * ry - w2.clientHeight / 2; };
      img.addEventListener("load", center, { once: true });
    }
  }

  refresh() {
    const list = this.compare ?? [this.b.view[this.i]];
    const e = this.compare ? this.compare[this.active] : this.b.view[this.i];
    if (!e) return;
    if (this.compare) {
      this.stage.querySelectorAll(".pane").forEach((p, k) => {
        p.classList.toggle("on", k === this.active);
        const x = list[k];
        (p.querySelector(".pane-meta") as HTMLElement).replaceChildren(h("span", x.name), h("span.stars", stars(x.rating)), x.label ? h("span.dot." + x.label) : null);
      });
    }
    if (this.box) {
      const n = this.b.sel.size, video = e.kind === "video";
      this.bar.replaceChildren(h("span.strong", e.name), h("span.muted.small", this.compare ? `${this.active + 1} sur ${list.length}` : `${this.i + 1} / ${this.b.view.length}`),
        !this.compare && n > 1 ? h("span.pill", { title: "Les étoiles et les couleurs vont à toutes les photos choisies" }, `${n} choisies`) : null,
        h("div.grow"), this.b.notes(e), h("div.grow"),
        this.compare || video ? null : h("button.small" + (this.zoomed ? ".on" : ""), { title: "Taille réelle (Z, ou clic sur la photo)", onclick: () => this.toggleZoom() }, "100 %"),
        h("button.small", { title: "Plein écran (Espace)", onclick: () => this.b.pleinEcran() }, "⛶ Plein écran"));
      return;
    }
    this.bar.replaceChildren(
      h("button.icon", { title: "Fermer (Échap)", onclick: () => this.close() }, "✕"),
      h("span.strong", e.name),
      this.compare ? h("span.muted", `Comparaison · ${this.active + 1}/${list.length}`) : h("span.muted", `${this.i + 1} / ${this.b.view.length}`),
      h("span.stars.big", e.rating < 0 ? "Rejetée" : stars(e.rating)),
      e.label ? h("span.pill", h("span.dot." + e.label), settings.labels[e.label].name) : null,
      h("div.grow"),
      h("span.muted.small", this.compare ? "←→ changer de photo · 0–5 · 6–9 · X · Échap" : "←→ naviguer · Z zoom 100 % · 0–5 étoiles · 6–9 couleurs · X rejeter · Échap"),
      canLook(e) ? h("button", { title: "Ouvrir dans Looks (D)", onclick: () => this.b.toLooks() }, "Looks") : null,
    );
  }

  onKey(e: KeyboardEvent) {
    switch (e.key) {
      case "Escape": e.preventDefault(); if (this.zoomed) { this.zoomed = false; this.show(); } else this.close(); break;
      case "ArrowRight": case "ArrowDown": e.preventDefault(); this.go(1); break;
      case "ArrowLeft": case "ArrowUp": e.preventDefault(); this.go(-1); break;
      case "z": case "Z": e.preventDefault(); if (!this.compare) this.toggleZoom(); break;
      case " ": case "Enter": e.preventDefault(); this.close(); break;
    }
  }
}

let panAbort: AbortController | null = null;

function enablePan(el: HTMLElement) {
  // Un seul jeu d'écouteurs sur window à la fois.
  panAbort?.abort();
  panAbort = new AbortController();
  const signal = panAbort.signal;
  let sx = 0, sy = 0, sl = 0, st = 0, down = false, moved = false;
  el.addEventListener("mousedown", (e) => { down = true; moved = false; sx = e.clientX; sy = e.clientY; sl = el.scrollLeft; st = el.scrollTop; e.preventDefault(); });
  window.addEventListener("mousemove", (e) => { if (!down) return; if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 4) moved = true; el.scrollLeft = sl - (e.clientX - sx); el.scrollTop = st - (e.clientY - sy); }, { signal });
  window.addEventListener("mouseup", () => { down = false; }, { signal });
  el.addEventListener("click", (e) => { if (moved) e.stopImmediatePropagation(); }, true);
}

/** Vignette d'une vidéo : une image prise à 1 s par le lecteur vidéo du système, puis mise en cache. */
export function makeVideoThumb(e: Entry): Promise<boolean> {
  if (!isTauri) return Promise.resolve(false);
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous";
    let done = false;
    const finish = (ok: boolean) => { if (done) return; done = true; v.removeAttribute("src"); v.load(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 12000);
    v.addEventListener("error", () => { clearTimeout(timer); finish(false); });
    v.addEventListener("loadedmetadata", () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); });
    v.addEventListener("seeked", async () => {
      try {
        const w = 512, hh = Math.round((w * v.videoHeight) / Math.max(1, v.videoWidth));
        const c = document.createElement("canvas"); c.width = w; c.height = hh || 288;
        c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
        const blob: Blob | null = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8));
        if (!blob) throw new Error("vide");
        await api.saveVideoThumb(e.path, Array.from(new Uint8Array(await blob.arrayBuffer())));
        clearTimeout(timer); finish(true);
      } catch { clearTimeout(timer); finish(false); }
    }, { once: true });
    v.src = fileUrl("media", e.path);
  });
}
