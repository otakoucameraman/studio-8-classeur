// Bibliothèque : naviguer dans tous les fichiers comme dans le Finder, en icônes,
// en liste ou en colonnes, les regarder, les noter et les ranger.
import { api, basename, bumpVersion, Color, COLORS, ContactOpts, dirname, Entry, fileUrl, Iptc, IptcPatch, isTauri, Kind, pickFolder, reveal, Shot } from "./api";
import type { Browser } from "./browser";
import { makeVideoThumb } from "./browser";
import { hasLook } from "./looks";
import { canLook } from "./looks-page";
import { folderIcon } from "./icons";
import { aJour, aRelire, arrive, carteMois, type Demande, dansMois, horsLigne, lecture, lireVue, listeNoms, moisDe, moisDemande, moisTitre, nomContient, PAR_MOIS, PAR_NOM, relire, trouver, virtuel } from "./mois";
import { binFiles, orWipe, runJob } from "./jobs";
import { openOrganizer } from "./organize";
import { diskNews, diskOrganizerMenuItems, isDriveRoot, undoLastDiskRun } from "./diskorg";
import { clientPicks, clientRemarks, pickKey, recoverSelection, remarkBadges, remarkCard } from "./online";
import { openAlbum } from "./album";
import { isFilm } from "./films";
import { openReview } from "./review";
import { openExport } from "./export-dialog";
import { openTri, triVif } from "./tri-complet";
import { activeChips, Filters, Host, rateBar, renderPanel, sideTabs, sortControl, sorter, turned } from "./filters";
import { sendToClient } from "./online";
import { buildStacks, flattenStacks, Stack, stackCounts, stackIndex } from "./stacks";
import { attachLoupe, clipOverlay, focusOverlay, showOverlay } from "./viewtools";
import { askName, boutonPlus, contextMenu, MenuItem } from "./menu";
import { plier } from "./ecrans";
import { openAssignClient, openNewClient } from "./client-dialog";
import { openInC1, guardExports, putInSelection, rekeyFolders, screens } from "./retouches";
import { accessHelp, app, confirmBox, fmtDateTime, fmtSize, followPath, h, isExportsPlace, modal, plural, saveSettings, settings, toast, isTyping, lasso, macRightClick, chiffre } from "./ui";

export interface Item { name: string; path: string; isDir: boolean; ext: string; kind: Kind | null; size: number; mtime: number; rating: number; label: Color | null; keywords: string[]; c1?: "edited" | "exported"; c1Lu?: boolean; remark?: import("./api").Remark; picked?: boolean; pair?: Item;
  /** Vue « Par mois » : la personne, et si la date est celle du fichier faute de mieux. */
  who?: string; byFile?: boolean;
  /** Autres disques où une copie a été vue, et si celle-ci est celle de l'archive. */
  copies?: string[]; onArchive?: boolean }
type Mode = "icons" | "list" | "columns" | "film";

const sepOf = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const isInside = (p: string, parent: string) => p === parent || p.startsWith(parent.replace(/[\\/]$/, "") + sepOf(parent));
const KEY_COLOR: Record<string, Color> = { "6": "red", "7": "yellow", "8": "green", "9": "blue", v: "purple" };
const COLOR_WORDS: Record<string, Color> = { rouge: "red", jaune: "yellow", vert: "green", verte: "green", bleu: "blue", bleue: "blue", violet: "purple", violette: "purple" };
const AUDIO = new Set(["mp3", "wav", "m4a", "aac", "flac", "aif", "aiff", "ogg"]);
const DOCS = new Set(["pdf", "doc", "docx", "txt", "rtf", "pages", "xls", "xlsx", "numbers", "csv", "ppt", "pptx", "key"]);
const KIND_NAME: Record<Kind, string> = { raw: "Photo RAW", image: "Photo", psd: "Photoshop", video: "Vidéo" };

function typeName(it: Item): string {
  if (it.isDir) return "Dossier";
  if (it.kind) return `${KIND_NAME[it.kind]} ${it.ext.toUpperCase()}`;
  if (AUDIO.has(it.ext)) return `Son ${it.ext.toUpperCase()}`;
  if (DOCS.has(it.ext)) return `Document ${it.ext.toUpperCase()}`;
  return it.ext ? `Fichier ${it.ext.toUpperCase()}` : "Fichier";
}
const stemOf = (n: string) => n.replace(/\.[^.]+$/, "").toLowerCase();
const isPlayable = (it: Item) => !!it.kind || AUDIO.has(it.ext) || it.ext === "pdf";
/** Photo (RAW, JPEG, PSD…) : a des infos de prise de vue, des mots-clés et une fiche IPTC. */
const isPhoto = (it: Item) => !it.isDir && (it.kind === "raw" || it.kind === "image" || it.kind === "psd");
const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const takenMs = (t: string | null | undefined) => { if (!t) return NaN; const m = /^(\d{4})[-:](\d\d)[-:](\d\d)[ T](\d\d):(\d\d):?(\d\d)?/.exec(t); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime() : NaN; };
/** « Mariage, Détails » → ["Mariage", "Détails"] sans doublon. */
function splitKeywords(t: string): string[] {
  const out: string[] = [];
  for (const k of t.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)) if (!out.some((o) => o.toLowerCase() === k.toLowerCase())) out.push(k);
  return out;
}

/** Icône d'un fichier qui n'a pas de vignette. */
function fileIcon(it: Item, big = true): HTMLElement {
  if (it.isDir) return folderIcon(it.name, big ? "l" : "s", it.path);
  const cls = it.kind === "video" ? "video" : it.kind ? "photo" : AUDIO.has(it.ext) ? "audio" : DOCS.has(it.ext) ? "doc" : "other";
  return h("div.fic." + cls + (big ? "" : ".small"), h("span", it.ext ? it.ext.toUpperCase().slice(0, 5) : "?"));
}

/** Recherche « intelligente » : on écrit comme on parle. */
function parseQuery(q: string) {
  const quand = moisDemande(q), words = quand ? quand.reste : norm(q).split(/\s+/).filter(Boolean);
  const f = { quand, kinds: new Set<string>(), minRating: 0, label: null as Color | null, since: 0, minSize: 0, dirs: false, text: [] as string[], iso: null as null | { op: string; v: number }, focal: 0 };
  const day = 864e5, now = Date.now();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const n = parseInt(w);
    if (/^photos?$/.test(w)) f.kinds.add("photo");
    else if (/^videos?$|^films?$|^clips?$/.test(w)) f.kinds.add("video");
    else if (w === "raw") f.kinds.add("raw");
    else if (/^jpe?g$/.test(w)) f.kinds.add("jpg");
    else if (/^dossiers?$/.test(w)) f.dirs = true;
    else if (/^(sons?|audio)$/.test(w)) f.kinds.add("audio");
    else if (/^documents?$|^pdf$/.test(w)) f.kinds.add("doc");
    else if (/^★+$/.test(w)) f.minRating = w.length;
    else if (n >= 1 && n <= 5 && /^etoiles?$/.test(words[i + 1] ?? "")) { f.minRating = n; i++; }
    else if (COLOR_WORDS[w]) f.label = COLOR_WORDS[w];
    else if (w === "aujourd'hui" || w === "aujourdhui") f.since = new Date().setHours(0, 0, 0, 0);
    else if (w === "hier") f.since = new Date().setHours(0, 0, 0, 0) - day;
    else if (w === "semaine") f.since = now - 7 * day;
    else if (w === "mois") f.since = now - 31 * day;
    else if (/^gros$|^lourds?$/.test(w)) f.minSize = 1e9;
    else if (/^iso([<>]=?|=)?\d+$/.test(w)) { const m = /^iso([<>]=?|=)?(\d+)$/.exec(w)!; f.iso = { op: m[1] || "=", v: +m[2] }; }
    else if (w === "iso" && /^([<>]=?|=)?\d+$/.test(words[i + 1] ?? "")) { const m = /^([<>]=?|=)?(\d+)$/.exec(words[++i])!; f.iso = { op: m[1] || "=", v: +m[2] }; }
    else if (/^\d+(,\d+)?mm$/.test(w)) f.focal = parseFloat(w.replace(",", "."));
    else if (/^(de|du|des|les|la|le|en|cette|ce|avec|et|a|plus)$/.test(w)) continue;
    else f.text.push(w);
  }
  return f;
}

function matches(it: Item, f: ReturnType<typeof parseQuery>, shot?: Shot): boolean {
  if (f.quand && !f.quand.mots.every((w) => norm(it.name).includes(w)) && (it.isDir || !dansMois(f.quand, moisDe(takenMs(shot?.taken) || it.mtime)))) return false;
  if (f.quand && !f.quand.mots.length && it.isDir) return false;
  if (f.dirs && !it.isDir) return false;
  if (f.kinds.size) {
    const ok = (f.kinds.has("photo") && (it.kind === "raw" || it.kind === "image" || it.kind === "psd"))
      || (f.kinds.has("video") && it.kind === "video") || (f.kinds.has("raw") && it.kind === "raw")
      || (f.kinds.has("jpg") && /^jpe?g$/.test(it.ext)) || (f.kinds.has("audio") && AUDIO.has(it.ext)) || (f.kinds.has("doc") && DOCS.has(it.ext));
    if (!ok) return false;
  }
  if (f.minRating && it.rating < f.minRating) return false;
  if (f.label && it.label !== f.label) return false;
  if (f.since && it.mtime < f.since) return false;
  if (f.minSize && it.size < f.minSize) return false;
  if (f.iso) {
    const v = shot?.iso;
    if (!v) return false;
    const { op, v: x } = f.iso;
    if (!(op === "=" ? v === x : op === ">" ? v > x : op === ">=" ? v >= x : op === "<" ? v < x : v <= x)) return false;
  }
  if (f.focal && (!shot?.focal || Math.round(shot.focal) !== Math.round(f.focal))) return false;
  if (f.text.length) {
    const n = norm([it.name, it.who ?? "", ...(it.keywords ?? []), shot?.camera ?? "", shot?.lens ?? ""].join(" "));
    if (!f.text.every((t) => n.includes(t))) return false;
  }
  return true;
}

const fromEntry = (e: Entry): Item => ({ name: e.name, path: e.path, isDir: false, ext: e.ext, kind: e.kind, size: e.size, mtime: e.mtime, rating: e.rating, label: e.label, keywords: e.keywords ?? [] });

export class Library {
  root: HTMLElement;
  cwd: string | null = null;
  /** Dossier de l'application ouvert (« mois: », « mois:2026-12 », « nom: ») ; `cwd` est alors vide. */
  virt: string | null = null;
  /** Dossiers du disque d'où viennent les photos du mois affiché. */
  virtDirs = new Set<string>();
  virtOff: import("./api").Off[] = [];
  moisBox = h("div.mo-trouve");
  colRoot: string | null = null;
  items: Item[] = [];
  shown: Item[] = [];
  sel = new Set<string>();
  cur = -1;
  anchor = -1;
  hist: string[] = [];
  hi = -1;
  mode: Mode;
  query = "";
  deep = false;
  clip: { mode: "copy" | "cut"; paths: string[] } | null = null;
  cache = new Map<string, Item[]>();
  loadToken = 0;
  quick: QuickLook | null = null;
  /** Étoiles, rubriques du panneau Filtres et recherche avancée (les mêmes que dans Trier). */
  f = new Filters();
  sideBody = h("div");
  panel = h("div.fpanel");
  host: Host<Item> = { f: this.f, pool: () => this.facetPool, shot: (x) => this.shotOf(x), progress: () => this.shotProg, change: () => { void this.loadC1(); this.apply(); }, found: () => this.shown.filter((x) => !x.isDir).length };
  sortBox = h("div.sortrate");
  triBox = h("div");
  /** Infos de prise de vue déjà lues (clé « chemin|mtime »). */
  shots = new Map<string, Shot>();
  /** EXIF déjà lu des photos qu'on vient de pivoter : il suit la nouvelle date du fichier au prochain chargement. */
  carryShots = new Map<string, Shot>();
  shotTok = 0;
  shotProg: { done: number; total: number } | null = null;
  iptcOpen = false;
  /** Ce qui a été tapé dans la fiche IPTC et pas encore enregistré (gardé si le panneau se refait). */
  iptcDraft: { key: string; vals: Record<string, string> } = { key: "", vals: {} };
  facetBox = h("div.factive");
  /** Piles (rafales) : celles du dossier affiché, l'index chemin → pile, et les piles ouvertes. */
  stacks: Stack<Item>[] = [];
  stackOf = new Map<string, Stack<Item>>();
  expanded = new Set<string>();

  side = h("aside.lib-side");
  tabs = sideTabs(this.side, this.sideBody, this.panel, () => { this.renderFacets(); void this.loadC1(); });
  bar = h("div.lib-bar.zone");
  crumbs = h("div.lib-crumbs");
  main = h("div.lib-main", { tabIndex: 0 });
  info = h("aside.lib-info");
  status = h("div.lib-status");
  search!: HTMLInputElement;

  constructor(root: HTMLElement, private browser: Browser) {
    this.root = root;
    this.mode = (settings.libMode as Mode) || "icons";
    root.classList.add("library");
    root.append(this.side, h("section.lib-center", this.bar, this.crumbs, this.facetBox, this.moisBox, this.main, this.status), this.info);
    this.buildBar();
    this.buildSide();
    const branches = () => app.volumes.map((v) => v.path).join("|");
    let disques = branches();
    app.onChange(() => {
      this.buildSide();
      // Disque branché ou débranché : les mois et les noms le montrent, et un nouveau disque est lu.
      if (disques === (disques = branches()) || !this.virt || !this.visible || this.quick) return;
      const top = this.main.scrollTop;
      void this.load().then(() => { this.main.scrollTop = top; void relire(true); });
    });
    document.addEventListener("keydown", (e) => this.onKey(e));
    this.main.addEventListener("contextmenu", (ev) => { if (ev.target === this.main || (ev.target as HTMLElement).classList.contains("lib-grid")) void this.bgMenu(ev); });
    this.main.addEventListener("click", (ev) => { if (ev.target === this.main || (ev.target as HTMLElement).matches(".lib-grid, .lib-list")) { this.sel.clear(); this.cur = -1; this.paint(); } });
    // Ce qui est déplacé, renommé ou supprimé ailleurs (Trier, Claude) se voit ici aussi.
    window.addEventListener("planche:moved", (e) => {
      const moves = (e as CustomEvent<[string, string][]>).detail;
      this.cache.clear();
      if (this.cwd) this.cwd = followPath(this.cwd, moves);
      if (this.colRoot) this.colRoot = followPath(this.colRoot, moves);
      this.hist = this.hist.map((p) => followPath(p, moves));
      if (settings.libLast) settings.libLast = followPath(settings.libLast, moves);
      saveSettings();
      void arrive(moves.flat());
    });
    window.addEventListener("planche:mois", (e) => {
      if (!this.visible || !this.virt) return;
      // Le mois ouvert n'est refait qu'à la fin de la lecture, et jamais pendant un geste.
      const fin = (e as CustomEvent).detail === "change", top = this.main.scrollTop;
      // Seul le compteur avance : les cartes ne clignotent pas.
      const dit = this.main.querySelector(".mo-lit .mo-texte");
      if (!this.virtMonth) void lireVue().then((v) => {
        if (!this.virt || this.virtMonth) return;
        if (v === this.vue && dit && lecture().enCours) { dit.textContent = lecture().texte + " Vous pouvez continuer à travailler."; return; }
        this.vue = v; this.renderVirt(); this.renderStatus();
      }, () => {}); else if (fin && !this.sel.size && !this.quick) void this.load().then(() => { this.main.scrollTop = top; }); else this.renderStatus();
    });
    lasso(this.main, ".lib-cell, .film-cell, .lrow", (add) => {
      if (this.mode === "columns" || !this.shown.length) return null;
      const base = add ? [...this.sel] : [], els = new Map([...this.main.querySelectorAll<HTMLElement>("[data-path]")].map((el) => [el.dataset.path!, el]));
      return (hit) => {
        const got = this.shown.flatMap((x, i) => (els.has(x.path) && hit(els.get(x.path)!) ? [i] : []));
        this.sel = new Set([...base, ...got.map((i) => this.shown[i].path)]); if (got.length) this.cur = this.anchor = got[0];
        this.paint();
      };
    });
    window.addEventListener("planche:picked", () => { if (this.visible) void this.refresh(); });
    window.addEventListener("planche:fs-changed", () => { aRelire(); if (this.visible) this.refresh(); else this.cache.clear(); });
    this.togglePanel(settings.libInfo !== false);
  }

  get visible() { return this.root.classList.contains("active"); }

  show() {
    if (!this.cwd && !this.virt) {
      const start = settings.libLast || settings.lastFolder || (app.volumes.length ? PAR_NOM : "");
      if (start) this.go(start); else this.renderEmpty();
    } else this.refresh();
    setTimeout(() => this.main.focus(), 0);
  }

  renderEmpty() {
    this.main.replaceChildren(h("div.lib-empty", h("div.big", "📁"), h("p", "Choisissez un disque ou un dossier à gauche."),
      h("button.primary", { onclick: async () => { const p = await pickFolder("Ouvrir un dossier"); if (p) this.go(p); } }, "Ouvrir un dossier…")));
  }

  // ---------- barre d'outils ----------

  buildBar() {
    const back = h("button.nav", { title: "Précédent (Cmd/Ctrl + [)", onclick: () => this.back() }, "‹");
    const fwd = h("button.nav.av", { "data-g": "Se déplacer", "data-nom": "Dossier suivant", title: "Suivant (Cmd/Ctrl + ])", onclick: () => this.forward() }, "›");
    const up = h("button.nav", { title: "Dossier parent (Cmd/Ctrl + ↑)", onclick: () => this.up() }, "↑");
    const modes = h("div.seg.lib-modes", ...([["icons", "▦", "Icônes (Cmd/Ctrl + 1)"], ["list", "☰", "Liste (Cmd/Ctrl + 2)"], ["columns", "▥", "Colonnes (Cmd/Ctrl + 3)"], ["film", "▭", "Pellicule (Cmd/Ctrl + 4)"]] as [Mode, string, string][])
      .map(([m, ic, t]) => h("button" + (this.mode === m ? ".on" : "") + (m === "columns" || m === "film" ? ".av" : ""), { "data-g": "Présentation", title: t, "data-mode": m, onclick: () => this.setMode(m) }, ic, h("span", t.split(" (")[0]))));
    const vues = h("div.seg.lib-vues", ...([[PAR_NOM, "Par nom", "Tout le monde, de A à Z"], [PAR_MOIS, "Par mois", "Vos photos mois par mois. Rien ne bouge sur vos disques."]] as const).map(([v, t, dit]) => h("button", { title: dit, "data-vue": v, onclick: () => { this.viderRecherche(); void this.go(v); } }, t)));
    this.search = h("input.search", { type: "search", placeholder: "Rechercher : « décembre », « Awa décembre », « 5 étoiles »…", oninput: (e: Event) => { this.query = (e.target as HTMLInputElement).value; this.apply(); } }) as HTMLInputElement;
    const deepBox = h("input", { type: "checkbox", onchange: (e: Event) => { this.deep = (e.target as HTMLInputElement).checked; this.refresh(); } }) as HTMLInputElement;
    const deep = h("label.check", { title: "Chercher aussi dans les sous-dossiers (photos et vidéos)" }, deepBox, "Sous-dossiers");
    const files = () => this.shown.filter((x) => !x.isDir);
    const tri = h("button.tri-go", { title: "Tous les tris : ordre, date, personne, appareil, réglages, netteté, rangement en dossiers", onclick: () => openTri<Item>({ ...this.host, sort: settings.libSort, view: files, chosen: () => this.withAll(files().filter((x) => this.sel.has(x.path))), folder: () => this.cwd,
      text: { get: () => this.query, set: (v) => this.runSearch(v) }, deep: { get: () => this.deep, set: (v) => { this.deep = deepBox.checked = v; this.refresh(); } }, reset: () => this.runSearch("") }) }, "⇅ Tri complet");
    const size = h("input.lib-size.av", { "data-g": "Présentation", type: "range", min: 90, max: 320, value: settings.libSize || 150, title: "Taille des icônes", oninput: (e: Event) => { settings.libSize = +(e.target as HTMLInputElement).value; saveSettings(); this.root.style.setProperty("--lib-cell", settings.libSize + "px"); } });
    this.root.style.setProperty("--lib-cell", (settings.libSize || 150) + "px");
    const save = h("button.icon.av", { "data-g": "Chercher", "data-nom": "Garder cette recherche", title: "Enregistrer cette recherche à gauche (collection intelligente)", onclick: () => this.saveSearch() }, "☆");
    const pairs = h("label.check", { title: "Une seule vignette pour un RAW et son JPEG (comme Capture One et Bridge)" }, h("input", { type: "checkbox", checked: settings.libPairs, onchange: (e: Event) => { settings.libPairs = (e.target as HTMLInputElement).checked; saveSettings(); this.apply(); } }), "RAW+JPEG ensemble");
    const gap = h("select.small.lib-gap", { title: "Écart maximal entre deux vues d'une même pile", style: settings.libStacks ? "" : "display:none",
      onchange: (e: Event) => { settings.libStackGap = +(e.target as HTMLSelectElement).value; saveSettings(); this.reapply(); } },
      ...[1, 2, 5, 10, 30].map((n) => h("option", { value: n, selected: settings.libStackGap === n }, `≤ ${n} s`)));
    const stacks = h("label.check", { title: "Regrouper les rafales (photos prises à quelques secondes d'écart) en une seule vignette. G pour ouvrir ou fermer une pile." },
      h("input", { type: "checkbox", checked: settings.libStacks, onchange: (e: Event) => { settings.libStacks = (e.target as HTMLInputElement).checked; saveSettings(); gap.style.display = settings.libStacks ? "" : "none"; this.reapply(); } }), "Piles");
    this.bar.replaceChildren(
      h("div.grp", back, fwd, up), vues, modes, this.search, save, h("div.grow"), size, h("i.saut"), this.sortBox, tri,
      h("details.more", h("summary", { title: "Tri, sous-dossiers, RAW et JPEG ensemble, piles" }, "Affichage ▾"), h("div.pop", h("div.field", h("span", "Ranger par"), this.triBox), deep, pairs, h("div.row", stacks, gap))), h("div.grow"),
      h("button.or", { title: "Ouvrir ce dossier dans Trier (vignettes, étoiles, export)", onclick: () => this.cwd ? window.dispatchEvent(new CustomEvent("planche:open", { detail: this.cwd })) : this.ouvrirDAbord() }, "Trier ici"),
      h("button.av", { "data-g": "Les photos choisies", title: "Copier les photos choisies (ou toutes les photos étoilées affichées) dans le dossier Sélection du projet, à ouvrir dans Capture One (S)", onclick: () => this.toSelection() }, "★ Mettre dans Sélection"),
      h("button", { title: "Livrer les photos finies : le client reçoit un lien et télécharge en haute définition (photos choisies, ou tout le dossier)", onclick: () => void this.livrer(this.withAll(this.targets().filter((x) => this.sel.has(x.path)))) }, "Livrer au client"),
      h("button.rouge", { title: "Mettre ce qui est choisi à la corbeille (touche supprimer)", onclick: () => void this.trash() }, "🗑 Supprimer"),
      boutonPlus((ev) => [
        { label: "Nouveau dossier…", key: "Ctrl/Cmd+Maj+N", action: () => this.newFolder() },
        { label: "Nouveau client…", action: () => openNewClient({ drive: app.volumes.find((v) => this.cwd && isInside(this.cwd, v.path))?.path }) }, "-",
        { label: "Faire choisir ses photos au client…", action: () => this.sendToClient() },
        { label: "Planche contact en PDF…", action: () => this.contactSheet() }, "-",
        { label: "✨ Ranger ce dossier avec Claude…", title: "Claude regarde ce dossier et propose un rangement : arborescence, noms et couleurs. Rien n'est fait sans votre accord. À la racine d'un disque : ranger tout le disque.", action: () => void this.organizeMenu(ev) },
        { label: "✦ Trier les photos avec l'IA…", title: "Netteté, doublons, exposition, puis Claude en option. Rien n'est appliqué sans votre clic.", action: () => this.aiSort() },
        { label: "✦ Demander à Claude…", action: () => this.askClaude() },
      ]),
      h("button.icon.av", { "data-g": "Présentation", "data-nom": "Montrer ou cacher l'aperçu à droite", title: "Afficher / masquer l'aperçu (Cmd/Ctrl + I)", onclick: () => this.togglePanel() }, "ⓘ"),
    );
  }

  viderRecherche() { this.query = this.search.value = ""; }
  /** Le mois ouvert (« 2026-12 »), s'il y en a un. */
  get virtMonth() { return this.virt?.startsWith(PAR_MOIS) ? this.virt.slice(PAR_MOIS.length) : ""; }
  ouvrirDAbord() { if (this.virt) toast("Ouvrez d'abord le dossier d'une personne : un mois existe seulement dans l'application, pas sur le disque.", "info", 6000); }
  /** Ce qui part chez un client, ou dans son dossier, doit venir d'une seule personne. Le doute arrête, ou demande. */
  async uneSeule(l: Item[]): Promise<boolean> {
    const non = (t: string) => { toast(t, "err", 7000); return false; };
    if (!l.length) return non("Choisissez d'abord des photos.");
    const dirs = [...new Set(l.map((x) => dirname(x.path)))];
    if (dirs.length === 1) return true;
    const eux = await api.monthsOwners(dirs).catch(() => null);
    if (!eux) return non("Je n'ai pas pu vérifier à qui sont ces photos. Choisissez celles d'un seul dossier.");
    if (new Set(eux.map(([, n]) => norm(n))).size > 1) return non("Ces photos sont à plusieurs personnes. Choisissez celles d'une seule personne.");
    // Dossiers qui ne nomment personne : sûr seulement à l'intérieur du dossier ouvert.
    if (!eux[0][1]) return !this.virt || non("Ces photos viennent de plusieurs dossiers sans nom de personne. Choisissez celles d'un seul dossier.");
    const places = new Map(eux.map(([cle], i) => [cle, dirs[i]]));
    return places.size === 1 || confirmBox("Est-ce la même personne ?", `Ces photos viennent de ${places.size} dossiers au nom de « ${eux[0][1]} » : ${[...places.values()].slice(0, 6).join(" ; ")}. Continuez seulement si c'est bien une seule personne.`, "Oui, la même personne");
  }
  async livrer(l: Item[]) {
    const ph = l.filter((x) => isPhoto(x) || (!x.isDir && isFilm(x))), d = l.length === 1 && l[0].isDir ? l[0].path : this.cwd;
    if (ph.length || !d) { if (await this.uneSeule(ph)) void openAlbum(dirname(ph[0].path), ph.map((x) => x.path)); } else void openAlbum(d);
  }

  togglePanel(on?: boolean) {
    const v = on ?? this.root.classList.contains("info-off");
    this.root.classList.toggle("info-off", !v);
    settings.libInfo = v; saveSettings();
    this.renderInfo();
  }

  setMode(m: Mode) {
    if (this.virt && m === "columns") return toast("Les colonnes montrent les dossiers du disque : ouvrez d'abord un dossier.", "info", 4000);
    this.mode = m; settings.libMode = m; saveSettings();
    this.bar.querySelectorAll<HTMLElement>(".lib-modes button").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
    if (m === "columns" && this.cwd && (!this.colRoot || !isInside(this.cwd, this.colRoot))) this.colRoot = this.locationOf(this.cwd);
    this.render();
  }

  // ---------- emplacements ----------

  async buildSide() {
    const node = (ic: HTMLElement | string, label: string, path: string, tag?: HTMLElement | null) => {
      const el = h("div.node" + (this.cwd && isInside(this.cwd, path) && path.length > 1 ? ".sel" : ""), { title: path, onclick: () => { this.colRoot = path; this.go(path); } },
        typeof ic === "string" ? h("span.ico", ic) : ic, h("span.grow", label), tag ?? null);
      this.browser.dropTarget(el, path);
      return el;
    };
    const homes = await api.homeDirs().catch(() => []);
    const vols = app.volumes;
    this.sideBody.replaceChildren(
      h("div.side-sec", h("h3", "Disques"), vols.length ? vols.map((v) => {
        const el = node(v.isCard ? "▣" : v.config?.role === "archive" ? "⛁" : "⛀", v.config?.name ?? v.name, v.path,
          v.config ? h("span.tag." + v.config.role, v.config.role === "archive" ? "Archive" : "Baladeur") : v.isCard ? h("span.tag.carte", "Carte") : null);
        // Clic droit sur un disque : le ranger en entier avec Claude.
        if (v.isCard) return el;
        el.addEventListener("contextmenu", (ev) => void this.driveMenu(ev, v.path));
        // Déjà rangé par Studio 8 : le retour à l'état d'origine reste sous les yeux.
        const back = h("div.node.disk-back", { style: "display:none", title: "Tout ce que Studio 8 a rangé sur ce disque retourne à sa première place. Rien n'est supprimé.", onclick: async () => { await undoLastDiskRun(v.path, true); void this.buildSide(); } },
          h("span.ico", "↩"), h("span.grow", "Remettre comme avant"));
        void diskNews(v.path).then((n) => { if (n.canUndo) back.style.display = ""; }, () => {});
        return h("div", el, back);
      }) : h("div.muted.small", "Aucun disque externe")),
      h("div.side-sec", h("h3", "Cet ordinateur"), homes.map((d) => node("⌂", d.name, d.path))),
      h("div.side-sec", h("h3", "Favoris", this.cwd ? h("button.mini", { title: "Ajouter / retirer le dossier ouvert", onclick: () => this.toggleFav() }, settings.favorites.includes(this.cwd) ? "★" : "☆") : null),
        settings.favorites.length ? settings.favorites.map((f) => node("★", basename(f), f)) : h("div.muted.small", "☆ pour garder le dossier ouvert ici")),
      h("div.side-sec", h("h3", "Recherches rapides"),
        ...settings.libSearches.map((q, i) => h("div.node", { onclick: () => this.runSearch(q.query), title: q.query }, h("span.ico", "✦"), h("span.grow", q.name),
          h("button.mini", { title: "Retirer", onclick: (e: Event) => { e.stopPropagation(); settings.libSearches.splice(i, 1); saveSettings(); this.buildSide(); } }, "✕"))),
        ...[["★★★★★", "5 étoiles"], ["photos semaine", "Photos de la semaine"], ["vidéos", "Toutes les vidéos"], ["rouge", "À retoucher (rouge)"], ["vert", "À livrer (vert)"], ["gros", "Fichiers de plus de 1 Go"]].map(([q, t]) =>
          h("div.node", { onclick: () => this.runSearch(q) }, h("span.ico", "⌕"), h("span.grow", t)))),
    );
    plier(this.sideBody, "bibliotheque");
  }

  runSearch(q: string) { this.search.value = q; this.query = q; this.apply(); }

  async saveSearch() {
    const q = this.query.trim();
    if (!q) return toast("Tapez d'abord une recherche, par exemple « vidéos semaine » ou « 5 étoiles rouge ».", "info", 5000);
    const name = await askName("Nom de cette recherche", q, "Enregistrer");
    if (!name) return;
    settings.libSearches.push({ name, query: q }); saveSettings(); this.buildSide();
    toast("Recherche enregistrée à gauche : elle marche dans n'importe quel dossier.", "ok", 3000);
  }

  toggleFav() {
    if (!this.cwd) return;
    const i = settings.favorites.indexOf(this.cwd);
    if (i >= 0) settings.favorites.splice(i, 1); else settings.favorites.push(this.cwd);
    saveSettings(); this.buildSide();
  }

  locationOf(path: string): string {
    const roots = [...app.volumes.map((v) => v.path), ...settings.favorites].filter((r) => isInside(path, r)).sort((a, b) => b.length - a.length);
    return roots[0] ?? dirname(path);
  }

  // ---------- navigation ----------

  async go(path: string, push = true) {
    if (push) { this.hist = this.hist.slice(0, this.hi + 1); this.hist.push(path); this.hi = this.hist.length - 1; }
    if (this.mode === "columns" && (!this.colRoot || !isInside(path, this.colRoot))) this.colRoot = this.locationOf(path);
    const from = this.cwd ?? this.virt, app = virtuel(path);
    this.cwd = app ? null : path; this.virt = app ? path : null;
    // Pas de colonnes dans un mois : elles reviennent en rouvrant un dossier du disque.
    const mode = app && this.mode === "columns" ? "icons" : app ? this.mode : ((settings.libMode as Mode) || "icons");
    if (mode !== this.mode) { this.mode = mode; this.bar.querySelectorAll<HTMLElement>(".lib-modes button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode)); }
    settings.libLast = path; saveSettings();
    this.sel.clear(); this.cur = -1;
    if (path !== from) this.f.leaveFolder();
    await this.load();
    // En remontant, on resélectionne le dossier d'où l'on vient.
    if (from && dirname(from) === path) this.select(this.shown.findIndex((x) => x.path === from), false);
    this.buildSide();
  }

  back() { if (this.hi > 0) { this.hi--; this.go(this.hist[this.hi], false); } }
  forward() { if (this.hi < this.hist.length - 1) { this.hi++; this.go(this.hist[this.hi], false); } }
  up() { if (this.virtMonth) { this.viderRecherche(); void this.go(PAR_MOIS); return; } if (this.cwd && dirname(this.cwd) !== this.cwd) this.go(dirname(this.cwd)); }

  async list(path: string): Promise<Item[]> {
    const hit = this.cache.get(path);
    if (hit) return hit;
    const v = (await api.listAll(path)) as Item[];
    for (const x of v) if (!Array.isArray(x.keywords)) x.keywords = [];
    this.cache.set(path, v);
    if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value!);
    return v;
  }

  /** Photos choisies par le client (galerie en ligne) dans le projet du dossier ouvert. */
  picks = new Set<string>();
  async load() {
    if (this.virt) return this.loadVirt();
    if (!this.cwd) return;
    const tok = ++this.loadToken;
    this.status.textContent = "Lecture…";
    try {
      let items = await this.list(this.cwd);
      if (this.deep) {
        const deep = await api.listFolder(this.cwd, true);
        const here = new Set(items.map((x) => x.path));
        items = [...items, ...deep.filter((e) => !here.has(e.path)).map(fromEntry)];
      }
      const proj = await api.projectOf(this.cwd).catch(() => null), picks = clientPicks(proj), remark = clientRemarks(proj);
      if (tok !== this.loadToken) return;
      this.picks = picks;
      this.items = items;
      for (const x of items) x.remark = x.kind ? remark(x.path) : undefined;
      for (const x of items) x.picked = picks.size > 0 && !!x.kind && picks.has(pickKey(x.path));
      for (const x of items) { const sh = this.carryShots.get(x.path); if (sh && !this.shots.has(this.shotKey(x))) this.shots.set(this.shotKey(x), sh); }
      this.carryShots.clear();
    } catch (e) {
      if (tok !== this.loadToken) return;
      this.items = [];
      if (!accessHelp(e)) toast("Impossible d'ouvrir ce dossier : " + e, "err", 6000);
    }
    this.apply();
    void this.loadC1();
    void this.loadShots();
  }

  /** « Par mois », « Par nom », ou les photos d'un mois. */
  async loadVirt() {
    const tok = ++this.loadToken, month = this.virtMonth;
    if (!month) {
      this.items = []; this.picks = new Set(); this.virtDirs.clear();
      const v = await lireVue(true).catch((e) => { toast("Impossible de lire la liste des photos : " + e, "err", 6000); return null; });
      if (tok !== this.loadToken) return;
      if (v) this.vue = v;
      this.apply();
      void relire();
      return;
    }
    this.status.textContent = "Lecture…";
    try {
      const r = await api.monthsPhotos(month);
      // Cœurs et notes du client : ceux de chaque shooting du mois.
      const dirs = [...new Set(r.items.map((x) => x.dir))], projs = await Promise.all(dirs.slice(0, 200).map((d) => api.projectOf(d).catch(() => null)));
      if (tok !== this.loadToken) return;
      const says = new Map(dirs.map((d, i) => [d, clientRemarks(projs[i] ?? null)]));
      this.picks = new Set([...new Map(projs.flatMap((p) => (p ? [[p[0], p] as const] : []))).values()].flatMap((p) => [...clientPicks(p)]));
      this.items = r.items.map((e) => ({ ...fromEntry(e), who: e.who, byFile: e.byFile, copies: e.copies, onArchive: e.onArchive, remark: says.get(e.dir)?.(e.path), picked: this.picks.has(pickKey(e.path)) }));
      for (const d of dirs) this.virtDirs.add(d);
      this.virtOff = r.off;
    } catch (e) { if (tok !== this.loadToken) return; this.items = []; if (!accessHelp(e)) toast("Impossible d'ouvrir ce mois : " + e, "err", 6000); }
    this.apply();
    void this.loadC1();
    void this.loadShots();
    void relire();
  }
  vue: import("./api").MonthsView | null = null;

  /** Ouvre un mois ; `q` : ne garder que « awa ». */
  openMonth(id: string, q = "") { this.query = this.search.value = q; return this.go(PAR_MOIS + id); }

  /** Recherche « décembre » : les mois trouvés passent devant les fichiers du dossier. */
  async renderTrouve(d: Demande | null) {
    const v = d && !(this.virt === PAR_MOIS) ? await lireVue().catch(() => null) : null;
    if (d !== this.demande) return;
    const l = d && v ? trouver(v, d).filter((m) => m.id !== this.virtMonth) : [];
    this.moisBox.replaceChildren(...(l.length ? [h("div.mo-cartes", ...l.slice(0, 12).map((m) => carteMois(m, d, () => void this.openMonth(m.id, d!.reste.join(" ")))))]
      : d && v && (!v.months.length || v.unread.length) ? [h("p.small.muted", v.months.length ? `Pas encore lu mois par mois : ${v.unread.map((x) => `« ${x} »`).join(", ")}. ` : "Vos disques n'ont pas encore été lus mois par mois. "), h("button.small", { onclick: () => { this.viderRecherche(); void this.go(PAR_MOIS); } }, "Ouvrir « Par mois »")] : []));
  }
  demande: Demande | null = null;

  renderVirt() {
    const v = this.vue, { enCours, texte } = lecture(), q = this.query.trim(), d = this.demande;
    const attente = enCours ? h("div.card.soft.mo-lit", h("div.spinner"), h("span.grow.mo-texte", texte + " Vous pouvez continuer à travailler."), h("button.small", { onclick: () => void api.monthsStop() }, "Arrêter")) : null;
    const jamais = v?.unread.length && !enCours ? h("div.card.soft.mo-lit", h("span.grow", `Pas encore lu en entier : ${v.unread.map((x) => `« ${x} »`).join(", ")}.`), h("button.small", { onclick: () => void relire(true) }, "Lire maintenant")) : null;
    const top = this.main.scrollTop;
    let corps: HTMLElement[];
    if (this.virt === PAR_MOIS) {
      const l = !v ? [] : d ? trouver(v, d) : q ? v.months.filter((m) => m.names.some(([n]) => nomContient(n, q))) : v.months;
      corps = l.length ? [h("div.mo-cartes", ...l.map((m) => carteMois(m, d ?? (q ? { mois: [], sansDate: false, mots: [], reste: norm(q).split(/\s+/) } : null), () => void this.openMonth(m.id, d ? d.reste.join(" ") : q))))]
        : [h("div.lib-empty", h("p", q ? "Aucun mois ne correspond à cette recherche." : enCours ? "Les mois vont apparaître ici." : "Aucune photo trouvée. Branchez un disque."))];
    } else {
      const l = !v ? [] : v.people.filter((p) => !q || nomContient(p.name, q));
      corps = l.length ? listeNoms(l, (p, ev) => this.openPerson(p, ev)) : [h("div.lib-empty", h("p", q ? "Personne ne porte ce nom." : enCours ? "Les noms vont apparaître ici." : "Aucun dossier trouvé. Branchez un disque."))];
    }
    this.main.replaceChildren(h("div.mo-vue", attente, jamais, ...corps));
    this.main.scrollTop = top;
  }

  openPerson(p: import("./api").PersonSum, ev: MouseEvent) {
    const l = p.places.filter((x) => x.path), aller = (path: string) => { this.viderRecherche(); this.colRoot = null; void this.go(path); };
    if (!l.length) return toast(`Branchez « ${[...new Set(p.places.map((x) => x.disk))].join(" » ou « ")} » pour ouvrir ce dossier.`, "info", 5000);
    if (l.length === 1) return aller(l[0].path);
    contextMenu(ev, l.map((x) => ({ label: `Sur « ${x.disk} » : ${basename(dirname(x.path))} › ${basename(x.path)}`, title: x.path, action: () => aller(x.path) })));
  }

  // ---------- infos de prise de vue (appareil, objectif, ISO, focale) ----------

  shotKey(it: Item) { return it.path + "|" + it.mtime; }
  shotOf(it: Item): Shot | undefined { return this.shots.get(this.shotKey(it)); }

  /** Lit les infos EXIF des photos du dossier par paquets, sans bloquer l'affichage. */
  async loadShots() {
    const tok = ++this.shotTok;
    const want = this.items.filter((x) => isPhoto(x) && !this.shots.has(this.shotKey(x)));
    if (!want.length) { this.shotProg = null; this.renderFacets(); return; }
    this.shotProg = { done: 0, total: want.length };
    this.renderFacets();
    for (let i = 0; i < want.length; i += 150) {
      const part = want.slice(i, i + 150);
      // En cas d'échec (disque débranché…), on ne garde rien : un nouvel essai reste possible.
      const res = await api.shotInfos(part.map((x) => x.path)).catch(() => null);
      if (tok !== this.shotTok) return;
      if (res) for (const x of part) this.shots.set(this.shotKey(x), res[x.path] ?? {});
      this.shotProg = i + 150 < want.length ? { done: i + part.length, total: want.length } : null;
      this.afterShots();
    }
  }

  c1For = "";
  /** État Capture One (retouchée, exportée), lu seulement si un filtre ou le tri s'en sert. */
  async loadC1() {
    const ici = () => (this.cwd ?? this.virtMonth) + "|" + this.loadToken, key = ici();
    if (!(this.cwd || this.virtMonth) || this.c1For === key || !this.f.needs("c1", settings.libSort, this.tabs.open)) return;
    this.c1For = key;
    for (const d of [...new Set(this.items.filter(isPhoto).map((x) => dirname(x.path)))]) {
      const st = await api.c1Status(d).catch(() => null);
      if (this.c1For !== key || ici() !== key) return;
      if (st) for (const x of this.items) if (dirname(x.path) === d) { x.c1Lu = true; if (st[x.name]) x.c1 = st[x.name]; }
    }
    this.reapply();
  }

  afterShots() {
    if (this.f.needs("shot", settings.libSort, false) || this.query.trim() || settings.libStacks) this.reapply();
    else this.renderFacets();
  }

  /** Refait le filtre et le tri en gardant la sélection, le fichier courant et le défilement. */
  reapply() {
    const curPath = this.shown[this.cur]?.path;
    const top = this.main.scrollTop, left = this.main.scrollLeft;
    this.apply();
    this.sel = new Set([...this.sel].filter((p) => this.shown.some((x) => x.path === p)));
    this.cur = curPath ? this.shown.findIndex((x) => x.path === curPath) : -1;
    this.main.scrollTop = top; this.main.scrollLeft = left;
    this.paint(false);
  }

  marksAt = 0;
  /** De retour dans l'application : étoiles et couleurs posées entre-temps dans Capture One. */
  async refreshMarks() {
    if (!this.visible || Date.now() - this.marksAt < 4000 || !this.items.some((x) => x.isDir && x.name === "CaptureOne")) return;
    this.marksAt = Date.now();
    await this.refresh();
  }

  /** Actualisation toute seule : rien ne bouge à l'écran si rien n'a changé, le défilement est gardé. */
  async autoRefresh() {
    const cwd = this.cwd;
    if (!cwd || this.quick) return;
    const top = this.main.scrollTop, left = this.main.scrollLeft;
    await this.refresh();
    if (this.cwd === cwd) { this.main.scrollTop = top; this.main.scrollLeft = left; }
  }

  async refresh() {
    if (!this.cwd && !this.virt) return;
    this.cache.clear();
    // Mois ouvert : on relit les dossiers d'où viennent ses photos (supprimées, remises, renommées…).
    if (this.virtMonth) await aJour();
    if (this.virtMonth) await api.monthsUpdate([...this.virtDirs], false).catch(() => null);
    await this.load();
  }

  apply() {
    const curPath = this.shown[this.cur]?.path;
    const f = parseQuery(this.query);
    this.demande = f.quand; void this.renderTrouve(f.quand);
    let pool = this.items.map((it) => { delete it.pair; return it; });
    if (settings.libPairs) {
      const byStem = new Map<string, Item[]>();
      for (const it of pool) if (it.kind) { const k = dirname(it.path) + "|" + stemOf(it.name); byStem.set(k, [...(byStem.get(k) ?? []), it]); }
      const hide = new Set<string>();
      for (const g of byStem.values()) {
        const raw = g.find((x) => x.kind === "raw");
        const jpg = g.find((x) => x.kind === "image");
        if (raw && jpg) { raw.pair = jpg; hide.add(jpg.path); }
      }
      pool = pool.filter((x) => !hide.has(x.path));
    }
    this.facetPool = pool;
    const on = this.f.count > 0;
    const tri = sorter<Item>(settings.libSort, (x) => this.shotOf(x));
    // Un mois : par personne, de A à Z, puis le tri choisi. Sans nom : à la fin.
    const rang = new Map(this.virtMonth ? [...new Set(pool.map((x) => x.who ?? ""))].sort((a, b) => Number(!a) - Number(!b) || a.localeCompare(b, "fr", { numeric: true })).map((n, i) => [n, i]) : []);
    const by = this.virtMonth ? (a: Item, b: Item) => rang.get(a.who ?? "")! - rang.get(b.who ?? "")! || tri(a, b) : tri;
    this.shown = pool.filter((it) => matches(it, f, it.isDir ? undefined : this.shotOf(it)) && (!on || (!it.isDir && this.f.test(it, this.shotOf(it)))))
      .sort((a, b) => (Number(b.isDir) - Number(a.isDir)) || (a.isDir ? a.name.localeCompare(b.name, "fr", { numeric: true }) * (settings.libSort.key === "name" ? settings.libSort.dir : 1) : by(a, b)));
    // Piles : sur ce qui reste visible (après RAW+JPEG, filtres et recherche), par heure de prise de vue.
    // Une photo dont l'EXIF n'est pas encore lu n'est pas empilée (la pile se forme à la lecture).
    // RAW+JPEG non regroupés : un RAW et son JPEG sont UNE vue (même heure), pas une rafale.
    // On empile les RAW seuls, puis chaque JPEG jumeau rejoint la pile de son RAW.
    const twin = new Map<string, Item>();
    if (settings.libStacks && !settings.libPairs) {
      const raws = new Map<string, Item>();
      for (const it of this.shown) if (it.kind === "raw") raws.set(dirname(it.path) + "|" + stemOf(it.name), it);
      for (const it of this.shown) if (it.kind === "image") { const r = raws.get(dirname(it.path) + "|" + stemOf(it.name)); if (r) twin.set(r.path, it); }
    }
    const twins = new Set(twin.values());
    this.stacks = settings.libStacks ? buildStacks(this.shown, {
      gapMs: (settings.libStackGap || 2) * 1000,
      key: (it) => (this.shotOf(it)?.taken ? this.takenOf(it) : null),
      dirOf: (it) => dirname(it.path),
      eligible: (it) => isPhoto(it) && !twins.has(it),
    }) : [];
    if (twin.size) for (const st of this.stacks) st.members = st.members.flatMap((m) => { const j = twin.get(m.path); return j ? [m, j] : [m]; });
    this.stackOf = stackIndex(this.stacks);
    // Une pile ouverte disparue reste ouverte si sa photo attend seulement la lecture de son EXIF (après une rotation…).
    for (const id of [...this.expanded]) if (!this.stacks.some((x) => x.id === id)) {
      const it = this.items.find((x) => x.path === id);
      if (!it || this.shotOf(it)) this.expanded.delete(id);
    }
    if (this.stacks.length) this.shown = flattenStacks(this.shown, this.stacks, this.expanded);
    // Le fichier courant reste le même fichier après un tri, une recherche ou un filtre.
    this.cur = curPath ? this.shown.findIndex((x) => x.path === curPath) : -1;
    this.sel = new Set([...this.sel].filter((p) => this.shown.some((x) => x.path === p)));
    this.render();
  }

  takenOf(it: Item): number { const t = takenMs(this.shotOf(it)?.taken); return Number.isNaN(t) ? it.mtime : t; }

  // ---------- filtres (le panneau est partagé avec Trier : filters.ts) ----------

  facetPool: Item[] = [];
  renderFacets() {
    const change = () => { void this.loadC1(); this.apply(); };
    triVif.paint?.();
    this.tabs.count(this.f.count);
    if (this.tabs.open) renderPanel(this.panel, this.host);
    this.sortBox.replaceChildren(rateBar(this.f, change)); this.triBox.replaceChildren(sortControl(settings.libSort, change));
    this.facetBox.replaceChildren(...activeChips(this.f, change));
  }

  // ---------- renommer en série (Bridge, FastStone, Lightroom) ----------

  async batchRename(list = this.withStacks(this.targets()).filter((x) => !x.isDir)) {
    if (!list.length) return;
    const m = modal(`Renommer ${plural(list.length, "fichier")}`);
    const pat = h("input", { type: "text", value: settings.libRename || "{nom}_{n}", spellcheck: false }) as HTMLInputElement;
    const start = h("input", { type: "number", value: 1, min: 0, style: "width:80px" }) as HTMLInputElement;
    const digits = h("input", { type: "number", value: 3, min: 1, max: 6, style: "width:60px" }) as HTMLInputElement;
    const prev = h("div.rn-prev");
    // Un même numéro pour les fichiers de même nom (RAW + JPEG), même sans « RAW+JPEG ensemble ».
    const groupOf = new Map<string, number>();
    const num = list.map((it) => { const g = dirname(it.path) + "|" + stemOf(it.name).toLowerCase(); if (!groupOf.has(g)) groupOf.set(g, groupOf.size); return groupOf.get(g)!; });
    const make = (it: Item, idx: number) => {
      const i = num[idx] ?? idx;
      const d = new Date(it.mtime);
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const n = String((+start.value || 0) + i).padStart(+digits.value || 1, "0");
      const base = pat.value.replace(/\{nom\}/g, it.name.replace(/\.[^.]+$/, "")).replace(/\{n\}/g, n).replace(/\{date\}/g, date).replace(/\{dossier\}/g, basename(dirname(it.path))).replace(/[\\/:*?"<>|]/g, "-");
      return base + (it.ext ? "." + it.name.split(".").pop() : "");
    };
    const upd = () => prev.replaceChildren(...list.slice(0, 5).map((it, i) => h("div", h("span.muted", it.name), " → ", h("b", make(it, i)))), list.length > 5 ? h("div.muted", "…") : "");
    [pat, start, digits].forEach((x) => x.addEventListener("input", upd)); upd();
    m.body.append(
      h("label.field", h("span", "Modèle"), pat), h("p.small.muted", "{nom} = nom actuel · {n} = numéro · {date} = date du fichier · {dossier} = nom du dossier. Ex. : Mariage-Kone_{n}"),
      h("div.row", h("label.field", h("span", "Commencer à"), start), h("label.field", h("span", "Chiffres"), digits)), prev,
      h("p.small.muted", "Les fichiers XMP (étoiles, couleurs) suivent. Le RAW et son JPEG gardent le même nom."));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: async () => {
      settings.libRename = pat.value; saveSettings(); m.close();
      const all = list.flatMap((it, i) => [[it, make(it, i)] as [Item, string], ...(it.pair ? [[it.pair, make(it, i).replace(/\.[^.]+$/, "." + it.pair.name.split(".").pop())] as [Item, string]] : [])]);
      let ok = 0; const fails: string[] = [], moves: [string, string][] = [];
      for (const [it, name] of all) { if (name === it.name) { ok++; continue; } try { moves.push([it.path, await api.renamePath(it.path, name)]); ok++; } catch (e) { fails.push(`« ${it.name} » : ${e}`); } }
      rekeyFolders(moves); if (moves.length) this.browser.undo.push({ t: "renames", moves });
      toast(`${plural(ok, "fichier")} renommé(s)` + (fails.length ? ` · ${fails.length} échec(s) : ${fails[0]}` : ""), fails.length ? "err" : "ok", fails.length ? 9000 : 3000);
      this.refresh();
    } }, "Renommer"));
    pat.focus();
  }

  // ---------- affichage ----------

  render() {
    this.renderFacets();
    this.root.classList.toggle("cols-mode", this.mode === "columns");
    this.bar.querySelectorAll<HTMLElement>(".lib-vues button").forEach((b) => b.classList.toggle("on", b.dataset.vue === (this.virt?.startsWith(PAR_MOIS) ? PAR_MOIS : PAR_NOM)));
    if (!this.cwd && !this.virt) return this.renderEmpty();
    this.renderCrumbs();
    if (this.virt && !this.virtMonth) { this.renderVirt(); this.renderInfo(); this.renderStatus(); return; }
    if (this.mode === "columns") this.renderColumns();
    else if (this.mode === "list") this.renderList();
    else if (this.mode === "film") this.renderFilm();
    else this.renderIcons();
    this.paint();
    this.renderStatus();
  }

  renderCrumbs() {
    if (this.virt) {
      const m = this.virtMonth, b = (t: string, go: string) => h("button.crumb", { onclick: () => { this.viderRecherche(); void this.go(go); } }, t);
      return this.crumbs.replaceChildren(b(this.virt === PAR_NOM ? "Par nom" : "Par mois", this.virt === PAR_NOM ? PAR_NOM : PAR_MOIS), ...(m ? [h("span.sep", "›"), b(moisTitre(m), this.virt)] : []),
        h("span.small.muted.mo-dit", m ? "Dossier de l'application : rien n'a bougé sur vos disques." : ""));
    }
    const parts: { name: string; path: string }[] = [];
    let p = this.cwd!;
    for (let i = 0; i < 40; i++) {
      parts.unshift({ name: basename(p) || p, path: p });
      const d = dirname(p);
      if (!d || d === p) break;
      p = d;
    }
    this.crumbs.replaceChildren(...parts.flatMap((x, i) => {
      const b = h("button.crumb", { onclick: () => this.go(x.path), title: x.path }, x.name);
      this.browser.dropTarget(b, x.path);
      return i ? [h("span.sep", "›"), b] : [b];
    }));
  }

  renderStatus() {
    if (this.virt && !this.virtMonth) {
      const v = this.vue, n = v?.months.reduce((t, m) => t + m.photos, 0) ?? 0;
      this.status.textContent = v ? `${plural(this.virt === PAR_NOM ? v.people.length : v.months.length, this.virt === PAR_NOM ? "nom" : "mois", this.virt === PAR_NOM ? "noms" : "mois")} · ${plural(n, "photo")}. Une photo copiée sur deux disques ne compte qu'une fois.` : "Lecture…";
      return;
    }
    const dirs = this.shown.filter((x) => x.isDir).length;
    const files = this.shown.length - dirs;
    const bytes = this.shown.reduce((s, x) => s + x.size, 0);
    const sel = this.sel.size ? ` · ${plural(this.sel.size, "sélectionné")}` : "";
    const st = stackCounts(this.stacks, this.expanded);
    // Les JPEG des photos cachées dans une pile fermée (RAW+JPEG ensemble) ne sont pas filtrés non plus.
    const hiddenPairs = this.stacks.filter((x) => !this.expanded.has(x.id)).flatMap((x) => x.members.filter((m) => m !== x.top && m.pair).map((m) => m.pair!));
    const bytesAll = bytes + hiddenPairs.reduce((t, m) => t + m.size, 0) + this.stacks.reduce((t, x) => t + (this.expanded.has(x.id) ? 0 : x.members.reduce((u, m) => u + (m === x.top ? 0 : m.size), 0)), 0);
    const pile = st.stacks ? ` · ${plural(st.stacks, "pile")}${st.hidden ? ` (${plural(st.hidden, "photo")} dedans)` : ""}` : "";
    // Les photos rangées dans une pile fermée ne sont pas « filtrées » : on les compte.
    const visible = this.shown.length + st.hidden + this.shown.filter((x) => x.pair).length + hiddenPairs.length;
    this.status.textContent = `${this.virt ? "" : plural(dirs, "dossier") + " · "}${plural(files + st.hidden, "fichier")} · ${fmtSize(bytesAll)}${pile}${this.items.length !== visible ? ` (filtré sur ${this.items.length})` : ""}${sel}${this.virt && lecture().enCours ? " · " + lecture().texte : ""}`;
  }

  thumb(it: Item, cls = "img"): HTMLElement {
    if (it.isDir || !it.kind) return fileIcon(it, cls === "img");
    const img = h("img." + cls, { loading: "lazy", decoding: "async", draggable: false, src: fileUrl("thumb", it.path, it.mtime) }) as HTMLImageElement;
    let tried = false;
    img.onerror = async () => {
      if (it.kind === "video" && !tried) {
        tried = true;
        if (await makeVideoThumb({ path: it.path } as Entry)) { img.src = fileUrl("thumb", it.path, Date.now()); return; }
      }
      img.replaceWith(fileIcon(it, cls === "img"));
    };
    if (it.kind !== "video") return img;
    return h("div.vwrap", img, h("span.play", "▶"));
  }

  badges(it: Item): HTMLElement | null {
    if (it.isDir || !it.kind) return null;
    const pk = this.picks.size > 0 && this.picks.has(pickKey(it.path));
    const stk = this.stackOf.get(it.path);
    const open = !!stk && this.expanded.has(stk.id);
    const sb = stk && (open ? stk.members[0] === it : stk.top === it)
      ? h("span.stackb" + (open ? ".open" : ""), { title: open ? "Réduire la pile (G)" : `Pile de ${stk.members.length} vues prises en rafale · cliquer pour l'ouvrir (G)`,
        onmousedown: (e: Event) => e.stopPropagation(), onclick: (e: Event) => { e.stopPropagation(); this.toggleStack(stk); } }, (open ? "▾ " : "▤ ") + stk.members.length)
      : null;
    return h("span.badges", sb, it.byFile ? h("span.pair", { title: "Date du fichier : la date de prise de vue n'est pas écrite dedans, ou la photo est restée en ligne" }, "≈") : null, it.onArchive ? h("span.pair", { title: "Cette photo est sur le disque d'archive : pas d'autre copie sur un disque de travail branché" }, "Archive") : null, pk ? h("span.pickb", { title: "Choisie par le client dans sa galerie en ligne" }, "♥ Client") : null, hasLook(it.path) ? h("span.lookb", { title: "Enregistrée avec un look" }, "Look") : null, ...remarkBadges(it.remark), it.pair ? h("span.pair", "+" + it.pair.ext.toUpperCase()) : null, it.rating > 0 ? h("span.stars", "★".repeat(it.rating)) : it.rating < 0 ? h("span.rej", "✕") : null, it.label ? h("span.dot." + it.label) : null);
  }

  wire(el: HTMLElement, it: Item, i: number) {
    el.dataset.path = it.path;
    const stk = this.stackOf.get(it.path);
    if (stk) {
      if (!this.expanded.has(stk.id)) el.classList.add("stk-top");
      else { el.classList.add("stk-open"); if (stk.members[0] === it) el.classList.add("stk-start"); if (stk.members[stk.members.length - 1] === it) el.classList.add("stk-end"); }
    }
    el.addEventListener("mousedown", (ev) => { if (ev.button === 0) this.click(i, ev); });
    // Simple clic sur une photo d'un groupe choisi : il ne reste qu'elle (au relâchement, le groupe a pu être déplacé).
    el.addEventListener("click", (ev) => { if (!ev.shiftKey && !ev.metaKey && !ev.ctrlKey && this.sel.size > 1 && this.sel.has(it.path)) this.select(i, false); });
    el.addEventListener("dblclick", () => this.openItem(it));
    el.addEventListener("contextmenu", (ev) => { if (!this.sel.has(it.path)) this.select(i, false); this.itemMenu(ev); });
    this.browser.dragSource(el, () => { if (!this.sel.has(it.path)) this.select(i, false); return this.withAll(this.targets()).map((x) => x.path); });
    if (it.isDir) this.browser.dropTarget(el, it.path);
  }

  /** Mois ouvert : le nom de la personne au-dessus de ses photos. */
  titreGroupe(i: number): HTMLElement | null {
    const it = this.shown[i], who = it.who ?? "";
    if (!this.virtMonth || (i && (this.shown[i - 1].who ?? "") === who)) return null;
    const ici = this.shown.filter((x) => (x.who ?? "") === who), dirs = [...new Set(ici.map((x) => dirname(x.path)))];
    return h("div.mo-groupe", h("h3", who || "Sans nom"), h("span.small.muted", plural(ici.length, "fichier")),
      h("button.small", { onclick: () => { this.sel = new Set(ici.map((x) => x.path)); this.cur = this.anchor = i; this.paint(false); } }, "Tout choisir"),
      h("button.small", { title: dirs.join("\n"), onclick: (ev: MouseEvent) => dirs.length > 1 ? contextMenu(ev, dirs.slice(0, 20).map((d) => ({ label: d.split(/[\\/]/).slice(-3).join(" › "), title: d, action: () => void this.go(d) }))) : void this.go(dirs[0]) }, "Ouvrir son dossier"));
  }
  /** Ce qu'il faut savoir en haut d'un mois : disque débranché, dates prises sur le fichier. */
  avisMois(): HTMLElement | null {
    if (!this.virtMonth) return null;
    const n = this.items.filter((x) => x.byFile).length;
    return !this.virtOff.length && !n ? null : h("div.mo-avis",
      this.virtOff.length ? h("div.mo-off", `⚠ Il en manque : ${horsLigne(this.virtOff)}. Branchez le disque pour les voir. `, ...this.virtOff.filter((o) => o.id).map((o) => h("button.small", { title: "Disque perdu, vendu ou remis à neuf : ne plus l'annoncer ici", onclick: () => void this.oublier(o) }, `Oublier « ${o.disk} »`))) : null,
      n ? h("div.small.muted", `${plural(n, "fichier est rangé", "fichiers sont rangés")} ici d'après la date du fichier (marque ≈) : la date de prise de vue n'est pas écrite dedans.`) : null);
  }

  async oublier(o: import("./api").Off) {
    if (!(await confirmBox(`Oublier le disque « ${o.disk} » ?`, "Ses photos ne seront plus comptées dans la Bibliothèque. Rien n'est effacé sur le disque : si vous le rebranchez, il sera relu.", "Oublier ce disque"))) return;
    try { await api.monthsForget(o.id); await this.load(); } catch (e) { toast("Impossible : " + e, "err", 6000); }
  }

  renderIcons() {
    const grid = h("div.lib-grid", this.avisMois());
    this.shown.forEach((it, i) => {
      const t = this.titreGroupe(i); if (t) grid.append(t);
      const el = h("div.lib-cell" + (it.isDir ? ".dir" : ""), h("div.thumb", this.thumb(it)), h("div.name", { title: it.name }, it.name), this.badges(it));
      this.wire(el, it, i);
      grid.append(el);
    });
    this.main.replaceChildren(...(this.shown.length ? [grid] : [this.avisMois(), this.emptyNote()].filter((x) => x !== null)));
  }

  /** Pellicule : une grande image et la bande des vignettes en dessous (Bridge, Lightroom). */
  renderFilm() {
    if (this.cur < 0) { const i = this.shown.findIndex((x) => !!x.kind); if (i >= 0) { this.cur = i; if (!this.sel.size) this.sel = new Set([this.shown[i].path]); } }
    const big = h("div.film-big");
    const strip = h("div.film-strip");
    this.shown.forEach((it, i) => {
      const el = h("div.film-cell" + (it.isDir ? ".dir" : ""), { title: it.name }, h("div.thumb", this.thumb(it, it.isDir || !it.kind ? "img" : "img")), h("div.name", it.name), this.badges(it));
      this.wire(el, it, i);
      strip.append(el);
    });
    strip.addEventListener("wheel", (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { strip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    this.main.replaceChildren(h("div.lib-film", big, strip));
    this.filmBig();
  }

  filmBig() {
    const big = this.main.querySelector<HTMLElement>(".film-big");
    if (!big) return;
    const it = this.shown[this.cur];
    if (!it) return big.replaceChildren(h("div.muted", "Choisissez une image dans la bande."));
    if (it.isDir) return big.replaceChildren(h("div.film-dir", folderIcon(it.name, "l", it.path), h("p", it.name), h("button.primary", { onclick: () => this.go(it.path) }, "Ouvrir le dossier")));
    if (it.kind === "video") { const v = h("video", { controls: true, src: fileUrl("media", it.path), poster: fileUrl("thumb", it.path, it.mtime) }) as HTMLVideoElement; v.onerror = () => v.replaceWith(h("div.pi-cant", "Ce format vidéo ne se lit pas ici.", h("button", { onclick: () => this.openDefault(it) }, "Ouvrir avec l'application"))); return big.replaceChildren(v); }
    if (it.kind) { const img = h("img", { src: fileUrl("preview", it.path, it.mtime), ondblclick: () => this.quickLook() }) as HTMLImageElement; img.onerror = () => { if (!img.dataset.alt) { img.dataset.alt = "1"; img.src = fileUrl("media", it.path); } }; return big.replaceChildren(img); }
    big.replaceChildren(h("div.film-dir", fileIcon(it), h("p", it.name), h("button", { onclick: () => this.openItem(it) }, isPlayable(it) ? "Regarder" : "Ouvrir avec l'application")));
  }

  emptyNote() { return h("div.lib-empty", h("p", this.query.trim() ? "Rien ne correspond à cette recherche." : this.f.count && this.items.length ? "Aucun fichier ne correspond aux filtres." : this.virtMonth ? "Aucune photo de ce mois sur les disques branchés." : "Ce dossier est vide.")); }

  renderList() {
    const so = settings.libSort;
    const cols: [string, string, string][] = [["name", "Nom", "c-name"], ["ext", "Type", "c-type"], ["size", "Taille", "c-size"], ["mtime", "Modifié", "c-date"], ["rating", "Note", "c-rate"]];
    const head = h("div.lrow.lhead", ...cols.map(([k, t, c]) => h("div." + c, { onclick: () => { if (so.key === k) so.dir *= -1; else { so.key = k; so.dir = k === "name" || k === "ext" ? 1 : -1; } saveSettings(); this.apply(); } },
      t, so.key === k ? (so.dir > 0 ? " ▲" : " ▼") : "")));
    const body = h("div.lbody");
    this.shown.forEach((it, i) => {
      const t = this.titreGroupe(i); if (t) body.append(t);
      const el = h("div.lrow" + (it.isDir ? ".dir" : ""),
        h("div.c-name", h("span.lth", this.thumb(it, "mini")), h("span.nm", { title: it.name }, it.name)),
        h("div.c-type", typeName(it)), h("div.c-size", it.isDir ? "—" : fmtSize(it.size)), h("div.c-date", it.mtime ? fmtDateTime(it.mtime) : ""),
        h("div.c-rate", this.badges(it)));
      this.wire(el, it, i);
      body.append(el);
    });
    this.main.replaceChildren(h("div.lib-list", this.avisMois(), head, this.shown.length ? body : this.emptyNote()));
  }

  async renderColumns() {
    const root = this.colRoot && isInside(this.cwd!, this.colRoot) ? this.colRoot : this.cwd!;
    const chain: string[] = [];
    for (let p = this.cwd!; ; p = dirname(p)) { chain.unshift(p); if (p === root || dirname(p) === p || chain.length > 30) break; }
    const wrap = h("div.lib-cols");
    const tok = this.loadToken;
    for (let k = 0; k < chain.length; k++) {
      const dir = chain[k];
      const last = k === chain.length - 1;
      const next = chain[k + 1];
      const col = h("div.lcol" + (last ? ".active" : ""));
      wrap.append(col);
      const list = last ? this.shown : await this.list(dir).catch(() => [] as Item[]);
      if (tok !== this.loadToken) return;
      list.forEach((it, i) => {
        const el = h("div.crow" + (it.isDir ? ".dir" : "") + (it.path === next ? ".open" : ""), h("span.lth", this.thumb(it, "mini")), h("span.nm", { title: it.name }, it.name), this.badges(it), it.isDir ? h("span.arrow", "›") : null);
        if (last) this.wire(el, it, i);
        else {
          el.addEventListener("click", () => it.isDir ? this.go(it.path) : this.go(dir).then(() => this.select(this.shown.findIndex((x) => x.path === it.path), false)));
          if (it.isDir) this.browser.dropTarget(el, it.path);
        }
        col.append(el);
      });
      if (!list.length) col.append(h("div.muted.small.pad", last && this.query ? "Aucun résultat" : "Vide"));
    }
    const prev = h("div.lcol.lprev");
    wrap.append(prev);
    this.main.replaceChildren(wrap);
    this.paint();
    requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });
  }

  paint(scroll = true) {
    this.main.querySelectorAll<HTMLElement>("[data-path]").forEach((el) => {
      el.classList.toggle("sel", this.sel.has(el.dataset.path!));
      el.classList.toggle("cut", !!this.clip && this.clip.mode === "cut" && this.clip.paths.includes(el.dataset.path!));
    });
    const cur = this.shown[this.cur];
    const el = cur && this.main.querySelector<HTMLElement>(`[data-path="${CSS.escape(cur.path)}"]`);
    this.main.querySelectorAll(".cur").forEach((x) => x.classList.remove("cur"));
    if (el) { el.classList.add("cur"); if (scroll) el.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    this.renderStatus();
    this.renderInfo();
    if (this.mode === "film") this.filmBig();
  }

  // ---------- aperçu à droite ----------

  infoTok = 0;
  infoKey = "";
  infoTarget() { return this.mode === "columns" ? this.main.querySelector<HTMLElement>(".lprev") : this.info; }

  /** Photos visées par les mots-clés et la fiche IPTC : la sélection, ou la photo ouverte. */
  photoTargets(): Item[] {
    const cur = this.shown[this.cur];
    if (this.sel.size > 1 && (!cur || this.sel.has(cur.path))) return this.shown.filter((x) => this.sel.has(x.path) && isPhoto(x));
    return cur && isPhoto(cur) ? [cur] : [];
  }

  async renderInfo(force = false) {
    const it = this.shown[this.cur] ?? null;
    const target = this.infoTarget();
    if (this.mode === "columns") this.info.replaceChildren(); 
    if (!target || (this.mode !== "columns" && this.root.classList.contains("info-off"))) return;
    // On ne refait pas le panneau pendant qu'on y tape (mot-clé, fiche IPTC).
    const key = this.mode + "|" + (it?.path ?? "") + "|" + [...this.sel].join("\n");
    const ae = document.activeElement;
    if (!force && key === this.infoKey && ae && target.contains(ae) && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;
    this.infoKey = key;
    const tok = ++this.infoTok;
    const photos = this.photoTargets();
    if (!it) {
      target.replaceChildren(this.sel.size > 1 ? h("div.pi-multi", h("div.big", String(this.sel.size)), h("p", "éléments sélectionnés"), this.metaEditor([...this.sel]),
        photos.length ? this.kwEditor(photos) : null, photos.length ? this.iptcBox(photos) : null) : this.mode === "columns" ? "" : h("div.muted.small.pad", "Cliquez sur un fichier pour le voir ici."));
      return;
    }
    let media: HTMLElement;
    if (it.isDir) media = h("div.pi-media.dir", folderIcon(it.name, "l", it.path));
    else if (it.kind === "video") {
      const v = h("video", { controls: true, preload: "metadata", src: fileUrl("media", it.path), poster: fileUrl("thumb", it.path, it.mtime) }) as HTMLVideoElement;
      v.onerror = () => v.replaceWith(h("div.pi-cant", "Ce format vidéo ne se lit pas ici.", h("button", { onclick: () => this.openDefault(it) }, "Ouvrir avec l'application")));
      media = h("div.pi-media", v);
    } else if (it.kind) {
      const img = h("img", { src: fileUrl("preview", it.path, it.mtime), onclick: () => this.quickLook() }) as HTMLImageElement;
      img.onerror = () => { if (!img.dataset.alt) { img.dataset.alt = "1"; img.src = fileUrl("media", it.path); } else img.replaceWith(fileIcon(it)); };
      media = h("div.pi-media", img);
    } else media = h("div.pi-media", fileIcon(it));
    const rows: [string, string][] = [["Type", typeName(it)], ...(it.isDir ? [] : [["Taille", fmtSize(it.size)] as [string, string]]), ["Modifié", it.mtime ? fmtDateTime(it.mtime) : "—"]];
    const table = h("div.pi-rows", ...rows.map(([k, v]) => h("div.pi-row", h("span", k), h("b", v))));
    target.replaceChildren(h("div.pi",
      media,
      h("div.pi-name", it.name),
      remarkCard(it.remark),
      it.kind ? this.metaEditor(photos.length > 1 ? photos.map((x) => x.path) : [it.path]) : null,
      photos.length ? this.kwEditor(photos) : null,
      photos.length ? this.iptcBox(photos) : null,
      table,
      h("div.pi-actions.zone",
        it.isDir ? h("button.primary", { onclick: () => this.go(it.path) }, "Ouvrir") : isPlayable(it) ? h("button.primary", { onclick: () => this.quickLook() }, "Regarder (Espace)") : null,
        canLook(it) ? h("button", { onclick: () => this.toLooks() }, "Ouvrir dans Looks (D)") : null,
        it.isDir ? null : h("button.av", { onclick: () => this.openDefault(it) }, "Ouvrir avec l'application"),
        isPhoto(it) ? h("div.grp.pi-rot.av", h("button", { title: "Pivoter à gauche ([)", onclick: () => this.rotate(-1) }, "↺"), h("button", { title: "Pivoter à droite (])", onclick: () => this.rotate(1) }, "↻")) : null,
        h("button.av", { onclick: () => reveal(it.path) }, navigator.userAgent.includes("Windows") ? "Afficher dans l'Explorateur" : "Afficher dans le Finder"), boutonPlus(undefined, ".si")),
    ));
    if (it.isDir) {
      const st = await api.dirStats(it.path).catch(() => null);
      if (st && tok === this.infoTok) table.append(h("div.pi-row", h("span", "Contenu"), h("b", `${plural(st.files, "fichier")} · ${fmtSize(st.bytes)}`)), st.photos || st.videos ? h("div.pi-row", h("span", "Dont"), h("b", `${plural(st.photos, "photo")}, ${plural(st.videos, "vidéo")}`)) : "");
    } else if (it.kind) {
      const ex = await api.exifInfo(it.path).catch(() => [] as [string, string][]);
      if (tok === this.infoTok) table.append(...ex.slice(0, 10).map(([k, v]) => h("div.pi-row", h("span", k), h("b", v))));
    }
  }

  metaEditor(paths: string[]): HTMLElement | null {
    const list = this.items.filter((x) => paths.includes(x.path) && x.kind);
    if (!list.length) return null;
    const r = list.every((x) => x.rating === list[0].rating) ? list[0].rating : -9;
    return h("div.pi-meta",
      h("div.grp", ...[1, 2, 3, 4, 5].map((n) => h("button.star" + (r >= n ? ".on" : ""), { title: `${n} étoile(s) (touche ${n})`, onclick: () => this.rate(r === n ? 0 : n) }, "★"))),
      h("div.grp", ...COLORS.map((c) => h("button.dotbtn" + (list.every((x) => x.label === c) ? ".on" : ""), { title: settings.labels[c].name, onclick: () => this.labelSel(c) }, h("span.dot." + c)))));
  }

  // ---------- mots-clés et fiche IPTC (Bridge, Lightroom, Capture One) ----------

  kwEditor(list: Item[]): HTMLElement {
    const have = new Map<string, number>();
    for (const x of list) for (const k of x.keywords) {
      const known = [...have.keys()].find((o) => o.toLowerCase() === k.toLowerCase()) ?? k;
      have.set(known, (have.get(known) ?? 0) + 1);
    }
    const lower = new Set([...have.keys()].map((k) => k.toLowerCase()));
    const seen = new Set<string>(lower);
    const sugg: string[] = [];
    for (const raw of [...this.items.flatMap((x) => x.keywords ?? []), ...settings.libKeywordSets]) {
      const k = raw.trim(), lk = k.toLowerCase();
      if (k && !seen.has(lk)) { seen.add(lk); sugg.push(k); }
    }
    const input = h("input.kw-input", { type: "text", placeholder: list.length > 1 ? `Ajouter aux ${list.length} photos…` : "Ajouter un mot-clé…", list: "kw-sugg", spellcheck: false, autocomplete: "off" }) as HTMLInputElement;
    const commit = () => { const ks = splitKeywords(input.value); input.value = ""; if (ks.length) void this.addKeywords(list, ks, true); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(); } });
    input.addEventListener("input", () => { if (input.value.includes(",")) commit(); });
    const n = list.length;
    return h("div.pi-sec.kw-sec",
      h("div.pi-sec-head", h("b", "Mots-clés"), n > 1 ? h("span.muted.small", `${n} photos`) : null),
      h("div.kw-list", have.size ? [...have].map(([k, c]) => h("span.kw" + (c < n ? ".part" : ""), { title: c < n ? `Sur ${c} photo(s) sur ${n}` : k },
        h("span", k), c < n ? h("small", `${c}/${n}`) : null,
        h("button.kw-x", { title: "Retirer ce mot-clé", onclick: () => this.removeKeyword(list, k) }, "✕"))) : h("span.muted.small", "Aucun mot-clé pour l'instant.")),
      input, h("datalist", { id: "kw-sugg" }, ...sugg.map((k) => h("option", { value: k }))),
      h("div.kw-sets", ...settings.libKeywordSets.map((k) => h("button.kw-set" + (have.get(k) === n ? ".on" : ""), { title: `Ajouter « ${k} »`, onclick: () => this.addKeywords(list, [k]) }, "+ " + k)),
        h("button.linkish", { onclick: () => this.editKeywordSets() }, "Modifier les jeux…")));
  }

  iptcBox(list: Item[]): HTMLElement {
    const fields: [Exclude<keyof Iptc, "keywords">, string][] = [["title", "Titre"], ["description", "Description"], ["creator", "Auteur"], ["rights", "Copyright"], ["city", "Ville"], ["country", "Pays"]];
    const multi = list.length > 1;
    let loaded: Iptc | null = null;
    const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
    const dkey = list.map((x) => x.path).join("\n");
    if (this.iptcDraft.key !== dkey) this.iptcDraft = { key: dkey, vals: {} };
    const draft = this.iptcDraft.vals;
    for (const [k] of fields) {
      const el = (k === "description" ? h("textarea", { rows: 2, spellcheck: false }) : h("input", { type: "text", spellcheck: false })) as HTMLInputElement | HTMLTextAreaElement;
      if (draft[k] !== undefined) el.value = draft[k];
      el.addEventListener("input", () => { draft[k] = el.value; });
      el.placeholder = multi ? "Inchangé" : k === "creator" ? settings.libIptcPreset.creator : k === "rights" ? settings.libIptcPreset.rights : "";
      inputs.set(k, el);
    }
    const note = h("p.small.muted", multi ? `Pour les ${list.length} photos. Un champ vide ne change rien.` : "Lecture de la fiche…");
    const save = async () => {
      const patch: IptcPatch = {};
      for (const [k] of fields) {
        const v = inputs.get(k)!.value.trim();
        if (loaded ? v !== (loaded[k] ?? "") : v) patch[k] = v;
      }
      if (!Object.keys(patch).length) return toast("Rien à changer.", "info", 1800);
      const ok = await this.writeMeta(list, patch, `Fiche IPTC enregistrée · ${plural(list.length, "photo")}`);
      if (ok) { if (loaded) Object.assign(loaded, patch); for (const k of Object.keys(draft)) delete draft[k]; }
    };
    const load = () => {
      if (multi || loaded) return;
      const tok = this.infoTok;
      api.readIptc(list[0].path).then((r) => {
        if (tok !== this.infoTok) return;
        loaded = { ...{ title: "", description: "", creator: "", rights: "", city: "", country: "", keywords: [] as string[] }, ...r } as Iptc;
        // Un champ déjà modifié par l'utilisateur n'est pas écrasé par la lecture.
        for (const [k] of fields) if (draft[k] === undefined) inputs.get(k)!.value = loaded[k] ?? "";
        note.textContent = "Écrit dans le fichier XMP, lu par Lightroom, Bridge et Capture One.";
      }).catch((e) => { if (tok === this.infoTok) note.textContent = "Fiche illisible : " + e; });
    };
    const det = h("details.pi-sec.iptc", { open: this.iptcOpen },
      h("summary", h("b", "Fiche IPTC"), h("span.muted.small", " titre, auteur, copyright, lieu")),
      h("div.iptc-body",
        ...fields.map(([k, label]) => h("label.ifield", h("span", label), inputs.get(k)!)),
        note,
        h("div.iptc-actions", h("button.primary", { onclick: save }, "Enregistrer"), h("button", { title: Object.values(settings.libIptcPreset).filter(Boolean).join(" · "), onclick: () => this.applyPreset(list) }, "Appliquer mon modèle studio")),
        h("button.linkish", { onclick: () => this.editPreset() }, "Modifier le modèle…"))) as HTMLDetailsElement;
    det.addEventListener("toggle", () => { this.iptcOpen = det.open; if (det.open) load(); });
    if (this.iptcOpen) load();
    return det;
  }

  /** Écrit dans les XMP (avec les JPEG cachés derrière leur RAW) puis met à jour l'affichage. */
  async writeMeta(list: Item[], patch: IptcPatch, okMsg: string): Promise<boolean> {
    const all = this.withPairs(list);
    if (!all.length) return false;
    const fails = await api.writeIptc(all.map((x) => x.path), patch).catch((e) => all.map((x) => [x.path, String(e)] as [string, string]));
    const bad = new Set((fails ?? []).map((f) => f[0]));
    const add = patch.keywordsAdd ?? [], del = new Set((patch.keywordsRemove ?? []).map((k) => k.toLowerCase()));
    for (const x of all) {
      if (bad.has(x.path)) continue;
      let kw = x.keywords.filter((k) => !del.has(k.toLowerCase()));
      for (const k of add) if (!kw.some((o) => o.toLowerCase() === k.toLowerCase())) kw = [...kw, k];
      x.keywords = kw;
    }
    if (bad.size) toast(`${plural(bad.size, "fichier")} non modifié(s) · « ${basename(fails[0][0])} » : ${fails[0][1]}`, "err", 9000);
    else toast(okMsg, "ok", 1800);
    if (this.f.get("keyword").size || this.f.rulesOn || this.query.trim()) this.reapply(); else this.renderFacets();
    this.renderInfo(true);
    return bad.size < all.length;
  }

  async addKeywords(list: Item[], ks: string[], refocus = false) {
    if (!list.length || !ks.length) return;
    await this.writeMeta(list, { keywordsAdd: ks }, `${ks.map((k) => "« " + k + " »").join(", ")} ajouté${ks.length > 1 ? "s" : ""} · ${plural(list.length, "photo")}`);
    if (refocus) this.infoTarget()?.querySelector<HTMLInputElement>(".kw-input")?.focus();
  }

  removeKeyword(list: Item[], k: string) {
    return this.writeMeta(list, { keywordsRemove: [k] }, `« ${k} » retiré · ${plural(list.length, "photo")}`);
  }

  applyPreset(list = this.photoTargets()) {
    if (!list.length) return;
    const p = settings.libIptcPreset;
    const patch: IptcPatch = {};
    for (const k of ["creator", "rights", "city", "country"] as const) if (p[k].trim()) patch[k] = p[k].trim();
    if (!Object.keys(patch).length) return void this.editPreset();
    return this.writeMeta(list, patch, `Modèle studio appliqué · ${plural(list.length, "photo")}`);
  }

  editPreset() {
    const m = modal("Modèle studio");
    const p = settings.libIptcPreset;
    const inp = (v: string) => h("input", { type: "text", value: v, spellcheck: false }) as HTMLInputElement;
    const f = { creator: inp(p.creator), rights: inp(p.rights), city: inp(p.city), country: inp(p.country) };
    m.body.append(h("p.small.muted", "Ces infos sont écrites d'un clic sur les photos choisies. Un champ vide n'est pas écrit."),
      h("label.field", h("span", "Auteur"), f.creator), h("label.field", h("span", "Copyright"), f.rights),
      h("div.row", h("label.field", h("span", "Ville"), f.city), h("label.field", h("span", "Pays"), f.country)));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => {
      settings.libIptcPreset = { creator: f.creator.value.trim(), rights: f.rights.value.trim(), city: f.city.value.trim(), country: f.country.value.trim() };
      saveSettings(); m.close(); this.renderInfo(true); toast("Modèle enregistré.", "ok", 1500);
    } }, "Enregistrer"));
    f.creator.focus();
  }

  editKeywordSets() {
    const m = modal("Jeux de mots-clés");
    const ta = h("textarea", { rows: 4, spellcheck: false, style: "width:100%" }) as HTMLTextAreaElement;
    ta.value = settings.libKeywordSets.join(", ");
    m.body.append(h("p.small.muted", "Séparez les mots-clés par des virgules. Ils s'ajoutent d'un clic."), ta);
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => {
      settings.libKeywordSets = splitKeywords(ta.value); saveSettings(); m.close(); this.renderInfo(true);
    } }, "Enregistrer"));
    ta.focus();
  }

  addKeywordsDialog(list = this.photoTargets()) {
    if (!list.length) return;
    const m = modal(`Mots-clés pour ${plural(list.length, "photo")}`);
    const input = h("input", { type: "text", placeholder: "Ex. : Mariage, Cérémonie, Kouamé", spellcheck: false }) as HTMLInputElement;
    const go = () => { const ks = splitKeywords(input.value); m.close(); if (ks.length) void this.addKeywords(list, ks); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    const addSet = (k: string) => { const cur = splitKeywords(input.value); if (!cur.some((o) => o.toLowerCase() === k.toLowerCase())) input.value = [...cur, k].join(", "); input.focus(); };
    m.body.append(h("label.field", h("span", "Mots-clés (séparés par des virgules)"), input),
      h("div.kw-sets", ...settings.libKeywordSets.map((k) => h("button.kw-set", { onclick: () => addSet(k) }, "+ " + k))));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: go }, "Ajouter"));
    input.focus();
  }

  // ---------- sélection ----------

  click(i: number, ev: MouseEvent) {
    if (macRightClick(ev)) return;
    const p = this.shown[i].path;
    if (ev.shiftKey && this.anchor >= 0) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      if (!(ev.metaKey || ev.ctrlKey)) this.sel.clear();
      for (let k = a; k <= b; k++) this.sel.add(this.shown[k].path);
    } else if (ev.metaKey || ev.ctrlKey) {
      if (this.sel.has(p)) this.sel.delete(p); else this.sel.add(p);
      this.anchor = i;
    } else if (!this.sel.has(p) || this.sel.size === 1) {
      this.sel.clear(); this.sel.add(p); this.anchor = i;
    }
    this.cur = i;
    this.paint();
    if (this.mode === "columns" && this.shown[i].isDir && !ev.shiftKey && !(ev.metaKey || ev.ctrlKey)) this.go(this.shown[i].path);
  }

  select(i: number, extend: boolean) {
    if (i < 0 || i >= this.shown.length) return;
    if (extend && this.anchor >= 0) {
      this.sel.clear();
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      for (let k = a; k <= b; k++) this.sel.add(this.shown[k].path);
    } else { this.sel.clear(); this.sel.add(this.shown[i].path); this.anchor = i; }
    this.cur = i;
    this.paint();
    this.quick?.follow();
  }

  targets(): Item[] {
    const s = this.shown.filter((x) => this.sel.has(x.path));
    return s.length ? s : this.shown[this.cur] ? [this.shown[this.cur]] : [];
  }

  /** La sélection avec les JPEG cachés derrière leur RAW. */
  withPairs(list: Item[]): Item[] { return list.flatMap((x) => (x.pair ? [x, x.pair] : [x])); }

  /** La sélection avec toutes les vues des piles fermées (comme Bridge : une pile fermée = toutes ses photos). */
  withStacks(list: Item[]): Item[] {
    const seen = new Set<string>();
    return list.flatMap((x) => { const st = this.stackOf.get(x.path); return st && !this.expanded.has(st.id) && st.top === x ? st.members : [x]; })
      .filter((x) => !seen.has(x.path) && !!seen.add(x.path));
  }

  /** Pour copier, déplacer, supprimer… : piles fermées dépliées, puis JPEG des paires. */
  withAll(list: Item[]): Item[] { return this.withPairs(this.withStacks(list)); }

  /** Ouvre ou ferme une pile en gardant la photo courante. */
  toggleStack(st: Stack<Item>, open = !this.expanded.has(st.id)) {
    if (open) this.expanded.add(st.id); else this.expanded.delete(st.id);
    const cur = this.shown[this.cur];
    const keep = cur && st.members.includes(cur) ? (open ? cur : st.top) : cur;
    if (!open) for (const m of st.members) if (m !== st.top) this.sel.delete(m.path);
    this.reapply();
    if (keep) { this.cur = this.shown.indexOf(keep); this.paint(); }
  }

  toggleAllStacks(open: boolean) {
    if (open) this.stacks.forEach((x) => this.expanded.add(x.id)); else this.expanded.clear();
    this.reapply();
  }

  gridCols(): number {
    const cells = this.main.querySelectorAll<HTMLElement>(".lib-cell");
    if (cells.length < 2) return 1;
    const top = cells[0].offsetTop;
    let n = 0;
    for (const c of cells) { if (c.offsetTop !== top) break; n++; }
    return Math.max(1, n);
  }

  // ---------- ouvrir ----------

  openItem(it: Item) {
    if (it.isDir) return this.go(it.path);
    if (isPlayable(it)) return this.quickLook(it);
    this.openDefault(it);
  }

  async openDefault(it: Item) {
    try { await api.openDefault(it.path); }
    catch (e) { toast("Impossible d'ouvrir : " + e, "err", 6000); }
  }

  quickLook(it?: Item, compare = false) {
    const target = it ?? this.shown[this.cur];
    if (!target || target.isDir) return;
    if (!isPlayable(target)) return this.openDefault(target);
    this.quick?.close();
    const sel = this.withStacks(this.targets()).filter((x) => x.kind && x.kind !== "video");
    this.quick = new QuickLook(this, target, compare && sel.length >= 2 ? sel.slice(0, 4) : null);
  }

  /** Looks s'ouvre sur la photo courante et les photos choisies, avec toute la liste affichée ici. */
  toLooks() {
    this.quick?.close();
    if (!this.targets().some(canLook)) return toast("Looks ouvre les photos et les vidéos : choisissez-en une.");
    window.dispatchEvent(new Event("planche:looks"));
  }
  /** Se place sur ce fichier s'il est affiché. */
  point(path: string): boolean {
    const i = this.shown.findIndex((x) => x.path === path);
    if (i >= 0 && i !== this.cur) this.select(i, false);
    return i >= 0;
  }
  /** Montre ce fichier dans son dossier. */
  async reveal(path: string) {
    if (this.point(path)) return;
    await this.go(dirname(path));
    if (!this.point(path)) toast("Cette photo est cachée par la recherche ou les filtres du moment.");
  }

  slideshow() {
    const first = this.shown.find((x) => this.sel.has(x.path) && isPlayable(x)) ?? this.shown.find((x) => isPlayable(x));
    if (!first) return toast("Aucune photo ni vidéo ici.");
    this.quickLook(first);
    this.quick?.play();
  }

  // ---------- étoiles et couleurs ----------

  /** Étoiles et couleurs d'avant, pour « Annuler ». */
  private retenir(list: Item[]) { this.browser.undo.push({ t: "meta", items: list.map((x) => ({ path: x.path, rating: x.rating, label: x.label })) }); }

  async rate(n: number, only?: Item[]) {
    const list = this.withPairs((only ?? this.targets()).filter((x) => x.kind));
    if (!list.length) return;
    try {
      await api.setMeta(list.map((x) => x.path), n, null); this.retenir(list);
      list.forEach((x) => (x.rating = n));
      this.render();
      toast(n > 0 ? `${"★".repeat(n)} pour ${plural(list.length, "fichier")}` : n < 0 ? `${plural(list.length, "fichier")} rejeté(s)` : "Note retirée", "ok", 1400);
    } catch (e) { toast("Impossible de noter : " + e, "err"); }
  }

  async labelSel(c: Color, only?: Item[]) {
    const list = this.withPairs((only ?? this.targets()).filter((x) => x.kind));
    if (list.length) await this.setLabel(list, list.every((x) => x.label === c) ? null : c);
  }
  async setLabel(only: Item[], c: Color | null) {
    const list = this.withPairs(only);
    try {
      await api.setMeta(list.map((x) => x.path), null, c ?? ""); this.retenir(list);
      list.forEach((x) => (x.label = c));
      this.render();
      toast(c ? `${settings.labels[c].name} · ${plural(list.length, "fichier")}` : "Couleur retirée", "ok", 1400);
    } catch (e) { toast("Impossible de changer la couleur : " + e, "err"); }
  }

  // ---------- rangement ----------

  async newFolder() {
    if (!this.cwd) return this.ouvrirDAbord();
    const name = await askName("Nouveau dossier dans « " + basename(this.cwd) + " »", "Nouveau dossier", "Créer");
    if (!name) return;
    try {
      const p = await api.newFolder(this.cwd, name);
      await this.refresh();
      this.select(this.shown.findIndex((x) => x.path === p), false);
    } catch (e) { toast("Impossible de créer le dossier : " + e, "err", 6000); }
  }

  async rename(it: Item) {
    const name = await askName("Renommer", it.name, "Renommer");
    if (!name || name === it.name) return;
    try {
      const to = await api.renamePath(it.path, name); rekeyFolders([[it.path, to]]); this.browser.undo.push({ t: "rename", from: it.path, to });
      await this.refresh();
      this.select(this.shown.findIndex((x) => x.path === to), false);
    } catch (e) { toast("Impossible de renommer : " + e, "err", 6000); }
  }

  async trash() {
    const list = this.withAll(this.targets());
    if (!list.length) return void toast("Cliquez d'abord sur ce que vous voulez supprimer (Cmd ou Ctrl + clic pour en choisir plusieurs).");
    if (list.length === 1 && list[0].isDir) { await this.browser.deleteFolder(list[0].path); return this.refresh(); }
    const dirs = list.filter((x) => x.isDir).length;
    const doubles = list.filter((x) => x.copies?.length), disques = [...new Set(doubles.flatMap((x) => x.copies!))].map((x) => `« ${x} »`).join(" ou ");
    const ailleurs = doubles.length ? ` D'après la dernière lecture, ${list.length === 1 ? "une copie reste" : `${plural(doubles.length, "fichier a", "fichiers ont")} une autre copie, qui reste`} sur ${disques}.` : "";
    const seules = list.filter((x) => x.onArchive && !x.copies?.length).length;
    if (!(await confirmBox("Mettre à la corbeille ?", `${list.length === 1 ? `« ${list[0].name} »` : plural(list.length, "élément")}${dirs ? ` dont ${plural(dirs, "dossier")} avec tout leur contenu` : ""}. Vous pourrez les récupérer dans la corbeille.${ailleurs}${seules ? ` Attention : ${plural(seules, "fichier est", "fichiers sont")} sur le disque d'archive, sans autre copie connue.` : ""}${list.some((x) => isExportsPlace(x.path)) ? " Attention : il y a vos photos retouchées ou vos vidéos finales dedans." : ""}`, "Mettre à la corbeille", true))) return;
    // Des retouches restées dans un de ces dossiers : on propose de les mettre à l'abri d'abord.
    const rescued = dirs ? await guardExports(list.filter((x) => x.isDir).map((x) => x.path)) : [];
    if (!rescued) return this.refresh();
    try {
      const paths = list.map((x) => x.path);
      toast(`${plural(list.length, "élément")} ${(await orWipe(paths, () => binFiles(paths), dirs > 0)) ? "supprimé(s) pour de bon" : "mis à la corbeille"}`, "ok", 2000);
    } catch (e) {
      if (rescued.length) screens.moved(rescued); // dossiers restés là : la mise à l'abri s'annule
      toast("Impossible de supprimer : " + e, "err", 8000);
    }
    const i = this.cur;
    await this.refresh();
    this.select(Math.min(i, this.shown.length - 1), false);
  }

  /** « Mettre dans Sélection » : les photos choisies, sinon toutes les photos étoilées affichées. */
  toSelection(only?: Item[]) {
    const list = only ?? this.shown.filter((x) => this.sel.has(x.path));
    const chosen = this.withAll(list).filter(isPhoto);
    if (list.length && !chosen.length) return toast("La sélection, c'est pour les photos : choisissez des photos, ou ouvrez leur dossier.", "info", 5000);
    void putInSelection({ chosen: chosen.map((x) => x.path), starred: this.withAll(this.shown).filter((x) => isPhoto(x) && x.rating > 0).map((x) => x.path) });
  }

  copy(mode: "copy" | "cut") {
    const list = this.withAll(this.targets());
    if (!list.length) return;
    this.clip = { mode, paths: list.map((x) => x.path) };
    toast(`${plural(list.length, "élément")} ${mode === "cut" ? "coupé(s)" : "copié(s)"} · Cmd/Ctrl + V dans le dossier voulu`, "info", 2500);
    this.paint();
  }

  async paste(dest = this.cwd) {
    if (this.clip && !dest) return this.ouvrirDAbord();
    if (!this.clip || !dest) return;
    const { mode, paths } = this.clip;
    const ok = await this.browser.transfer(paths, dest, mode === "cut" ? "move" : "copy");
    if (ok && mode === "cut") this.clip = null;
    await this.refresh();
  }

  // ---------- rotation sans perte ----------

  /** Pivote d'un quart de tour (1 = à droite, -1 = à gauche) : EXIF du JPEG ou XMP, jamais les pixels du RAW. */
  async rotate(turns: number, only?: Item[]) {
    // Depuis la visionneuse (only) : la photo vue et son JPEG ; sinon la sélection, piles fermées comprises.
    const list = (only ? this.withPairs(only) : this.withAll(this.targets())).filter(isPhoto);
    if (!list.length) return toast("Choisissez d'abord une photo.");
    const fails = await api.rotateFiles(list.map((x) => x.path), turns).catch((e) => list.map((x) => [x.path, String(e)] as [string, string]));
    const bad = new Set(fails.map((f) => f[0]));
    for (const x of list) if (!bad.has(x.path)) bumpVersion(x.path);
    // L'heure de prise de vue ne change pas en pivotant : l'EXIF déjà lu suit le fichier (la pile reste formée et ouverte).
    for (const x of list) { const sh = this.shotOf(x); if (sh && !bad.has(x.path)) { const t = turns % 2 ? turned(sh) : sh; this.shots.set(this.shotKey(x), t); this.carryShots.set(x.path, t); } }
    const ok = list.length - bad.size;
    if (bad.size) toast(`${plural(ok, "photo")} pivotée(s) · ${bad.size} échec(s) : « ${basename(fails[0][0])} » : ${fails[0][1]}`, "err", 8000);
    else toast(`${turns > 0 ? "↻" : "↺"} ${plural(ok, "photo")} pivotée(s)`, "ok", 1400);
    // La date d'un JPEG change (balise EXIF réécrite) : on relit le dossier.
    await this.refresh();
    this.quick?.reload();
  }

  /** Export JPEG : les photos affichées sont proposées, celles de `list` déjà cochées. */
  async exportJpeg(list: Item[]) {
    if (this.virt && !(await this.uneSeule(list))) return;
    const siens = new Set(list.map((x) => dirname(x.path)));
    const dir = this.cwd ?? (list[0] && dirname(list[0].path));
    if (!dir) return;
    const proj = await api.projectOf(dir).catch(() => null);
    openExport(this.shown.filter((x) => isPhoto(x) && (!this.virt || siens.has(dirname(x.path)))), list.map((x) => x.path), proj?.[0] ?? dir, proj?.[1].name ?? (list[0]?.who || basename(dir)));
  }

  // ---------- planche contact PDF ----------

  contactSheet(list?: Item[]) {
    if (!list) {
      const sel = this.targets().filter((x) => this.sel.has(x.path));
      list = this.withStacks(sel.length > 1 ? sel : this.shown).filter((x) => x.kind);
    }
    if (!list.length) return toast("Aucune photo ni vidéo ici pour la planche.");
    const files = list;
    const c = settings.libContact;
    const m = modal(`Planche contact · ${plural(files.length, "fichier")}`);
    const title = h("input", { type: "text", value: this.cwd ? basename(this.cwd) : "Planche contact" }) as HTMLInputElement;
    const cols = h("select", ...[3, 4, 5, 6, 7, 8].map((n) => h("option", { value: n, selected: c.columns === n }, `${n} par ligne`))) as HTMLSelectElement;
    const page = h("select", ...(["A4", "A3"] as const).map((p) => h("option", { value: p, selected: c.page === p }, p))) as HTMLSelectElement;
    const check = (on: boolean) => h("input", { type: "checkbox", checked: on }) as HTMLInputElement;
    const land = check(c.landscape), names = check(c.showNames), stars = check(c.showRating);
    const footer = h("input", { type: "text", value: c.footer }) as HTMLInputElement;
    let dest = this.cwd ?? "";
    const destLabel = h("div.path", dest || "—");
    m.body.append(
      h("label.field", h("span", "Titre"), title),
      h("div.row", h("label.field", h("span", "Colonnes"), cols), h("label.field", h("span", "Format"), page)),
      h("div.row", h("label.check", land, "Paysage"), h("label.check", names, "Noms des fichiers"), h("label.check", stars, "Étoiles")),
      h("label.field", h("span", "Bas de page"), footer),
      h("div.field", h("span", "Enregistrer dans"), destLabel, h("button.small", { onclick: async () => { const p = await pickFolder("Enregistrer la planche dans…", dest || undefined); if (p) { dest = p; destLabel.textContent = p; } } }, "Changer…")),
      h("p.small.muted", "Un fichier PDF à envoyer au client ou à imprimer. Un PDF déjà là n'est jamais remplacé : le nouveau prend « (2) »."));
    m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: async () => {
      if (!dest) return toast("Choisissez où enregistrer la planche.");
      settings.libContact = { columns: +cols.value, page: page.value as "A4" | "A3", landscape: land.checked, showNames: names.checked, showRating: stars.checked, footer: footer.value };
      saveSettings(); m.close();
      const opts: ContactOpts = { title: title.value.trim() || "Planche contact", ...settings.libContact };
      try {
        const pdf = await runJob(`Planche contact · ${plural(files.length, "fichier")}`, (job) => api.contactSheet(files.map((x) => x.path), dest, opts, job), (p) => basename(p));
        toast(`Planche contact prête : ${basename(pdf)}`, "ok", 9000, { label: "Ouvrir", run: () => void api.openDefault(pdf).catch((e) => toast("Impossible d'ouvrir : " + e, "err")) });
        if (dest === this.cwd) void this.refresh();
      } catch (e) { toast("Planche contact impossible : " + e, "err", 8000); }
    } }, "Créer le PDF"));
    title.focus(); title.select();
  }

  // ---------- ranger avec Claude ----------

  /** Sélection en ligne : les photos choisies (paires et piles comprises), sinon le dossier choisi ou ouvert. */
  async sendToClient(only?: Item[]) {
    const list = only ?? this.targets().filter((x) => this.sel.has(x.path));
    const photos = this.withAll(list).filter(isPhoto);
    const dirs = list.filter((x) => x.isDir);
    const onChange = () => window.dispatchEvent(new Event("planche:fs-changed"));
    if (photos.length) {
      // Photos de plusieurs sous-dossiers (Sous-dossiers, piles) : elles doivent venir d'une seule séance.
      const folders = [...new Set(photos.map((x) => dirname(x.path)))];
      let folder = folders[0];
      if (folders.length > 1) {
        if (!(await this.uneSeule(photos))) return;
        const roots = new Set(await Promise.all(folders.map((f) => api.projectOf(f).then((r) => r?.[0] ?? "", () => ""))));
        if (roots.size > 1) return toast("Choisissez des photos d'une seule séance.", "err", 6000);
        const [root] = roots;
        folder = root || this.cwd || folder;
      }
      return void sendToClient(folder, { files: photos.map((x) => x.path), onChange });
    }
    const folder = dirs.length === 1 ? dirs[0].path : this.cwd;
    if (!folder) return toast(this.virt ? "Choisissez d'abord les photos d'une seule personne." : "Ouvrez d'abord un dossier.");
    void sendToClient(folder, { onChange });
  }

  /** Menu d'un disque (barre latérale) : ouvrir, ranger tout le disque, ranger les nouveautés. */
  async driveMenu(ev: MouseEvent, root: string) {
    ev.preventDefault(); ev.stopPropagation();
    const news = await diskNews(root).catch(() => null);
    contextMenu(ev, [
      { label: "Ouvrir", action: () => { this.colRoot = root; this.go(root); } },
      "-",
      ...diskOrganizerMenuItems(root, news),
    ]);
  }

  /** Bouton « Ranger avec Claude » : à la racine d'un disque, on propose aussi de ranger tout le disque. */
  async organizeMenu(ev: MouseEvent) {
    const root = this.cwd;
    if (!root && this.virt) return this.ouvrirDAbord();
    if (!root || !isDriveRoot(root)) return this.organize();
    const news = await diskNews(root).catch(() => null);
    contextMenu(ev, [
      { label: "Ranger ce dossier seulement…", action: () => this.organize() },
      "-",
      ...diskOrganizerMenuItems(root, news),
    ]);
  }

  organize(root = this.cwd) {
    if (!root) return toast("Ouvrez d'abord un dossier.");
    if (!isTauri && !settings.claudeKey) toast("Démo : Claude n'est pas appelé, le plan affiché est un exemple.", "info", 4000);
    // L'évènement recharge la Bibliothèque (et les autres vues qui l'écoutent).
    void openOrganizer(root, { refresh: () => window.dispatchEvent(new Event("planche:fs-changed")) });
  }

  // ---------- menus ----------

  itemMenu(ev: MouseEvent) {
    const list = this.targets();
    const one = list.length === 1 ? list[0] : null;
    const media = list.filter((x) => x.kind);
    const photos = list.filter(isPhoto), goods = list.filter((x) => isPhoto(x) || (!x.isDir && isFilm(x)));
    const cmp = this.withStacks(list).filter((x) => x.kind && x.kind !== "video");
    const stk = one ? this.stackOf.get(one.path) : undefined;
    const rot = this.withStacks(list).filter(isPhoto);
    const items: MenuItem[] = [
      one?.isDir ? { label: "Ouvrir", key: "Entrée", action: () => this.go(one.path) } : null,
      one && !one.isDir && isPlayable(one) ? { label: "Regarder", key: "Espace", action: () => this.quickLook(one) } : null,
      list.some(canLook) ? { label: "Ouvrir dans Looks", key: "D", action: () => this.toLooks() } : null,
      one?.isDir ? { label: "Ouvrir dans Capture One", action: () => void openInC1(one.path) } : photos.length ? { label: this.virt ? "Ouvrir son dossier dans Capture One" : "Ouvrir ce dossier dans Capture One", action: () => void openInC1(dirname(photos[0].path)) } : null,
      one && !one.isDir ? { label: "Ouvrir avec l'application", key: "Cmd/Ctrl+O", action: () => this.openDefault(one) } : null,
      one && this.virt ? { label: "Aller dans son dossier", action: () => { const p = one.path; this.viderRecherche(); void this.go(dirname(p)).then(() => this.point(p)); } } : null,
      one ? { label: navigator.userAgent.includes("Windows") ? "Afficher dans l'Explorateur" : "Afficher dans le Finder", action: () => reveal(one.path) } : null,
      one?.isDir ? { label: "Trier ce dossier", action: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: one.path })) } : null,
      { label: "C'est pour un client…", action: () => openAssignClient(this.withAll(list).map((x) => x.path)) },
      photos.length ? { label: "Mettre dans Sélection", key: "S", action: () => this.toSelection(photos) } : null,
      one?.isDir ? { label: "Faire choisir le client…", action: () => this.sendToClient([one]) } : photos.length ? { label: "Faire choisir le client…", action: () => this.sendToClient(photos) } : null,
      one?.isDir ? { label: "Livrer au client…", action: () => void openAlbum(one.path) } : goods.length ? { label: "Livrer au client…", action: () => void this.livrer(goods) } : null,
      one?.isDir ? { label: "♥ Récupérer la sélection", action: () => void recoverSelection(one.path, () => window.dispatchEvent(new Event("planche:fs-changed"))) } : null,
      "-",
      media.length ? { row: h("div.ctx-meta", ...[1, 2, 3, 4, 5].map((n) => h("button.star", { title: `${n} étoile(s)`, onclick: () => { this.rate(n); } }, "★")), h("span.grow"), ...COLORS.map((c) => h("button.dotbtn", { title: settings.labels[c].name, onclick: () => this.labelSel(c) }, h("span.dot." + c)))) } : null,
      media.length ? "-" : null,
      photos.length ? { label: "Ajouter des mots-clés…", action: () => this.addKeywordsDialog(photos) } : null,
      photos.length ? { label: "Appliquer le modèle studio (auteur, copyright)", action: () => void this.applyPreset(photos) } : null,
      rot.length ? { label: "Pivoter à gauche", key: "[", action: () => void this.rotate(-1) } : null,
      rot.length ? { label: "Pivoter à droite", key: "]", action: () => void this.rotate(1) } : null,
      stk ? { label: this.expanded.has(stk.id) ? "Réduire la pile" : `Développer la pile (${stk.members.length})`, key: "G", action: () => this.toggleStack(stk) } : null,
      this.stacks.length > 1 ? { label: this.expanded.size ? "Tout réduire" : "Tout développer", action: () => this.toggleAllStacks(!this.expanded.size) } : null,
      photos.length || stk ? "-" : null,
      { label: "Copier", key: "Cmd/Ctrl+C", action: () => this.copy("copy") },
      { label: "Couper", key: "Cmd/Ctrl+X", action: () => this.copy("cut") },
      { label: "Coller ici", key: "Cmd/Ctrl+V", disabled: !this.clip, action: () => this.paste(one?.isDir ? one.path : this.cwd) },
      one ? { label: "Renommer…", key: "F2", action: () => this.rename(one) } : null,
      list.filter((x) => !x.isDir).length > 1 ? { label: "Renommer en série…", key: "Maj+F2", action: () => this.batchRename() } : null,
      cmp.length >= 2 && cmp.length <= 4 ? { label: `Comparer les ${cmp.length}`, key: "C", action: () => this.quickLook(undefined, true) } : null,
      { label: "Diaporama", key: "P", action: () => this.slideshow() },
      photos.length ? { label: "Exporter en JPEG…", action: () => void this.exportJpeg(photos) } : null,
      media.length ? { label: "Planche contact PDF…", action: () => this.contactSheet(this.withStacks(list).filter((x) => x.kind)) } : null,
      { label: "Nouveau dossier…", key: "Cmd/Ctrl+Maj+N", action: () => this.newFolder() },
      "-",
      one?.isDir ? { label: "✨ Ranger avec Claude…", action: () => this.organize(one.path) } : null,
      cmp.length ? { label: "✦ Trier avec l'IA…", action: () => this.aiSort() } : null,
      { label: "Demander à Claude…", action: () => this.askClaude() },
      "-",
      { label: "Mettre à la corbeille", key: "Suppr", danger: true, action: () => this.trash() },
    ].filter(Boolean) as MenuItem[];
    contextMenu(ev, items);
  }

  async bgMenu(ev: MouseEvent) {
    ev.preventDefault(); ev.stopPropagation();
    // À la racine d'un disque : état du rangement (« Ranger les nouveautés » seulement si déjà rangé).
    const news = this.cwd && isDriveRoot(this.cwd) ? await diskNews(this.cwd).catch(() => null) : null;
    if (this.virt) return contextMenu(ev, [
      { label: "Tout choisir", key: "Cmd/Ctrl+A", disabled: !this.shown.length, action: () => { this.shown.forEach((x) => this.sel.add(x.path)); this.paint(false); } },
      { label: "Relire les disques", action: () => void relire(true) },
      { label: "Actualiser", key: "Cmd/Ctrl+R", action: () => this.refresh() },
    ]);
    contextMenu(ev, [
      { label: "Nouveau dossier…", key: "Cmd/Ctrl+Maj+N", action: () => this.newFolder() },
      { label: "Coller ici", key: "Cmd/Ctrl+V", disabled: !this.clip, action: () => this.paste() },
      { label: "Mettre les photos étoilées dans Sélection", key: "S", action: () => this.toSelection([]) },
      this.cwd && !isDriveRoot(this.cwd) ? { label: "Ce dossier est pour un client…", action: () => openAssignClient([this.cwd!]) } : null,
      "-",
      { label: "Icônes", key: "Cmd/Ctrl+1", action: () => this.setMode("icons") },
      { label: "Liste", key: "Cmd/Ctrl+2", action: () => this.setMode("list") },
      { label: "Colonnes", key: "Cmd/Ctrl+3", action: () => this.setMode("columns") },
      "-",
      this.cwd ? { label: "Ouvrir dans Capture One", action: () => void openInC1(this.cwd!) } : null,
      { label: "Trier ce dossier", action: () => this.cwd && window.dispatchEvent(new CustomEvent("planche:open", { detail: this.cwd })) },
      { label: "Exporter en JPEG…", action: () => void this.exportJpeg([]) },
      { label: "Planche contact PDF…", action: () => this.contactSheet() },
      { label: "Faire choisir le client…", action: () => this.sendToClient([]) },
      this.cwd ? { label: "Livrer au client…", action: () => void openAlbum(this.cwd!) } : null,
      this.cwd ? { label: "♥ Récupérer la sélection", action: () => void recoverSelection(this.cwd!, () => window.dispatchEvent(new Event("planche:fs-changed"))) } : null,
      { label: "✨ Ranger avec Claude…", action: () => this.organize() },
      ...(this.cwd && isDriveRoot(this.cwd) ? diskOrganizerMenuItems(this.cwd, news) : []),
      { label: "✦ Trier avec l'IA…", action: () => this.aiSort() },
      this.stacks.length ? { label: this.expanded.size ? "Réduire toutes les piles" : "Développer toutes les piles", action: () => this.toggleAllStacks(!this.expanded.size) } : null,
      { label: "Actualiser", key: "Cmd/Ctrl+R", action: () => this.refresh() },
    ].filter(Boolean) as MenuItem[]);
  }

  // ---------- Claude ----------

  /** Tri avec l'IA (src/review.ts) sur la sélection, ou sur tout le dossier affiché. */
  aiSort() {
    const sel = this.withStacks(this.targets()).filter((x) => x.kind && x.kind !== "video");
    const photos = sel.length > 1 ? sel : this.withStacks(this.shown).filter((x) => x.kind && x.kind !== "video");
    if (!photos.length) return toast("Aucune photo à trier ici.");
    const byPath = new Map(photos.map((x) => [x.path, x]));
    openReview(photos.map((x) => ({ path: x.path, name: x.name, mtime: x.mtime, rating: x.rating, kind: x.kind ?? "" })), {
      onApplied: () => this.render(),
      undoable: false, // la Bibliothèque n'a pas d'historique Ctrl+Z pour les notes
      // Écriture directe (sans les toasts de rate()) : une erreur remonte jusqu'à la fenêtre de tri.
      applyRatings: async (changes) => {
        const byRating = new Map<number, Item[]>();
        for (const c of changes) { const x = byPath.get(c.path); if (x) byRating.set(c.rating, [...(byRating.get(c.rating) ?? []), x]); }
        try {
          for (const [r, l] of byRating) {
            const list = this.withPairs(l);
            await api.setMeta(list.map((x) => x.path), r, null);
            list.forEach((x) => (x.rating = r));
          }
        } finally { this.render(); } // même en cas d'échec partiel
      },
    });
  }

  context(): { text: string; label: string } {
    if (!this.cwd && !this.virtMonth) return { text: "", label: "" };
    const ici = this.cwd ? `Dossier ouvert dans la Bibliothèque : ${this.cwd}` : `Vue de la Bibliothèque, qui n'est pas un dossier du disque : ${moisTitre(this.virtMonth)}`;
    const sel = this.targets().filter((x) => this.sel.has(x.path));
    const lines = [ici];
    if (sel.length) lines.push(`Éléments sélectionnés (${sel.length}) :`, ...sel.slice(0, 200).map((e) => (e.isDir ? "[dossier] " : "") + e.path));
    return { text: lines.join("\n"), label: `« ${this.cwd ? basename(this.cwd) : moisTitre(this.virtMonth)} »` + (sel.length ? ` et ${sel.length} sélectionné(s)` : "") };
  }

  askClaude() {
    const ideas = ["Range ce dossier : un dossier par personne, de A à Z", "Sépare les photos et les vidéos dans deux dossiers", "Trouve les doublons et dis-moi lesquels supprimer", "Fais le point : combien de photos, de vidéos, et ce qui prend le plus de place", "Renomme les fichiers sélectionnés proprement avec le nom du client"];
    const m = h("div.lib-ask");
    const input = h("textarea", { rows: 2, placeholder: "Ex. : mets les vidéos de ce dossier dans le dossier de la bonne personne" }) as HTMLTextAreaElement;
    const send = (t: string) => { if (!t.trim()) return; close(); window.dispatchEvent(new CustomEvent("planche:ask-claude", { detail: t.trim() })); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input.value); } if (e.key === "Escape") close(); });
    const close = () => m.remove();
    m.append(h("div.row", h("b", "✦ Demander à Claude"), h("span.muted.small", this.context().label), h("div.grow"), h("button.mini", { onclick: close }, "✕")),
      input, h("div.ideas", ...ideas.map((t) => h("button.as-ex", { onclick: () => send(t) }, t))),
      h("div.row", h("span.muted.small", "Claude voit ce dossier et la sélection. Il demande avant de déplacer ou supprimer."), h("div.grow"), h("button.primary", { onclick: () => send(input.value) }, "Envoyer")));
    this.root.querySelector(".lib-ask")?.remove();
    this.root.querySelector(".lib-center")!.append(m);
    input.focus();
  }

  // ---------- clavier ----------

  onKey(e: KeyboardEvent) {
    if (!this.visible || document.querySelector(".backdrop") || document.querySelector(".ctx")) return;
    const t = e.target as HTMLElement;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && t && !isTyping(t)) t.blur();
    else if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) { if (e.key === "Escape") t.blur(); return; }
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    const lk = k.toLowerCase();
    if (this.quick) return this.quick.onKey(e);
    const n = this.shown.length;
    const step = (d: number) => { e.preventDefault(); this.select(this.cur < 0 ? 0 : Math.max(0, Math.min(n - 1, this.cur + d)), e.shiftKey); };
    const d = chiffre(e);
    if (mod && d && "1234".includes(d)) { e.preventDefault(); return this.setMode((["icons", "list", "columns", "film"] as Mode[])[+d - 1]); }
    if (mod && k === "ArrowUp") { e.preventDefault(); return this.up(); }
    if (mod && k === "ArrowDown") { e.preventDefault(); const it = this.shown[this.cur]; if (it) this.openItem(it); return; }
    if (mod && k === "[") { e.preventDefault(); return this.back(); }
    if (mod && k === "]") { e.preventDefault(); return this.forward(); }
    if (mod && lk === "a") { e.preventDefault(); this.shown.forEach((x) => this.sel.add(x.path)); return this.paint(); }
    if (mod && lk === "c") { e.preventDefault(); return this.copy("copy"); }
    if (mod && lk === "x") { e.preventDefault(); return this.copy("cut"); }
    if (mod && lk === "v") { e.preventDefault(); return void this.paste(); }
    if (mod && lk === "z") { e.preventDefault(); this.browser.undoLast().then(() => this.refresh()); return; }
    if (mod && lk === "f") { e.preventDefault(); return this.search.focus(); }
    if (mod && lk === "i") { e.preventDefault(); return this.togglePanel(); }
    if (k === "F5" || (mod && lk === "r")) { e.preventDefault(); return void this.refresh(); }
    if (mod && lk === "o") { e.preventDefault(); const it = this.shown[this.cur]; if (it) it.isDir ? this.go(it.path) : this.openDefault(it); return; }
    if (mod && e.shiftKey && lk === "n") { e.preventDefault(); return void this.newFolder(); }
    if (mod) return;
    switch (k) {
      case "ArrowRight":
        if (this.mode === "columns") { e.preventDefault(); const it = this.shown[this.cur]; if (it?.isDir) this.go(it.path); return; }
        if (this.mode === "icons" || this.mode === "film") return step(1);
        return;
      case "ArrowLeft":
        if (this.mode === "columns") { e.preventDefault(); if (this.cwd && this.colRoot && this.cwd !== this.colRoot) this.up(); return; }
        if (this.mode === "icons" || this.mode === "film") return step(-1);
        return;
      case "ArrowDown": return step(this.mode === "icons" ? this.gridCols() : 1);
      case "ArrowUp": return step(this.mode === "icons" ? -this.gridCols() : -1);
      case "Home": return step(-n);
      case "End": return step(n);
      case "Enter": { e.preventDefault(); const it = this.shown[this.cur]; if (it) this.openItem(it); return; }
      case " ": e.preventDefault(); return this.quickLook();
      // Sur un Mac, la touche « supprimer » envoie Backspace.
      case "Backspace": case "Delete": e.preventDefault(); return void this.trash();
      case "F2": { e.preventDefault(); if (e.shiftKey || this.targets().length > 1) return void this.batchRename(); const it = this.shown[this.cur]; if (it) this.rename(it); return; }
      case "c": case "C": e.preventDefault(); return this.quickLook(undefined, true);
      case "p": case "P": e.preventDefault(); return this.slideshow();
      case "s": case "S": e.preventDefault(); return this.toSelection();
      case "d": case "D": e.preventDefault(); return this.toLooks();
      case "[": e.preventDefault(); return void this.rotate(-1);
      case "]": e.preventDefault(); return void this.rotate(1);
      case "g": case "G": { e.preventDefault(); const it = this.shown[this.cur]; const st = it && this.stackOf.get(it.path); if (st) this.toggleStack(st); else if (this.stacks.length) toast("Cette photo n'est pas dans une pile."); return; }
      case "Escape": this.sel.clear(); this.paint(); return;
    }
    if (d && +d <= 5) { e.preventDefault(); return void this.rate(+d); }
    const c = KEY_COLOR[d ?? lk];
    if (c) { e.preventDefault(); return void this.labelSel(c); }
    if (lk === "x") { e.preventDefault(); const it = this.shown[this.cur]; return void this.rate(it && it.rating < 0 ? 0 : -1); }
    if (k === "Backspace" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); return void this.trash(); }
  }
}

/** Regarder en grand : photo, vidéo, son, PDF ; comparer jusqu'à 4 photos ; diaporama ;
 *  histogramme et infos de prise de vue (comme FastStone et Bridge). */
class QuickLook {
  el = h("div.quick");
  stage = h("div.q-stage");
  bar = h("div.q-bar");
  side = h("div.q-side");
  zoomed = false;
  timer = 0;
  delay = 4;
  infoOn = !!settings.libQuickInfo;
  /** Aides à la lecture : loupe (L), écrêtage (J), netteté (F). */
  loupeOn = false;
  clipOn = !!settings.libClip;
  focusOn = !!settings.libFocus;
  loupe: { destroy(): void } | null = null;
  offs: (() => void)[] = [];
  toolTok = 0;

  constructor(private lib: Library, private it: Item, private compare: Item[] | null = null) {
    this.el.append(this.bar, h("div.q-body", this.stage, this.side));
    this.el.addEventListener("click", (e) => { if (e.target === this.el || e.target === this.stage) this.close(); });
    document.body.append(this.el);
    this.render();
  }

  /** Retire loupe et calques (avant de changer d'image ou de fermer). */
  clearTools() {
    this.toolTok++;
    this.loupe?.destroy(); this.loupe = null;
    this.offs.forEach((f) => f()); this.offs = [];
  }

  /** Pose les aides sur les images affichées (photos seulement, pas vidéo, PDF ni son). */
  tools() {
    this.clearTools();
    const tok = this.toolTok;
    const imgs = [...this.stage.querySelectorAll<HTMLImageElement>("img.q-img")];
    if (!imgs.length) return;
    // En comparaison, chaque case a ses calques (images réduites : c'est rapide).
    for (const img of imgs) {
      const put = (c: HTMLCanvasElement | null) => { if (c && img.isConnected && tok === this.toolTok) this.offs.push(showOverlay(img, c)); };
      if (this.clipOn) void clipOverlay(img).then(put);
      if (this.focusOn) void focusOverlay(img).then(put);
    }
    if (this.loupeOn && !this.compare && !this.zoomed) this.loupe = attachLoupe(this.stage, imgs[0], fileUrl("full", this.it.path, this.it.mtime));
  }

  get path() { return this.it.path; }

  toggleTool(t: "loupe" | "clip" | "focus") {
    if (t === "loupe") { this.loupeOn = !this.loupeOn; if (this.loupeOn && this.zoomed) { this.zoomed = false; } }
    if (t === "clip") { this.clipOn = !this.clipOn; settings.libClip = this.clipOn; saveSettings(); }
    if (t === "focus") { this.focusOn = !this.focusOn; settings.libFocus = this.focusOn; saveSettings(); }
    if (!this.isPhotoView()) toast("Ces aides marchent sur les photos seulement.", "info", 2000);
    this.render();
  }

  isPhotoView() { return (this.compare ?? [this.it]).some((x) => x.kind && x.kind !== "video"); }

  /** Après une rotation ou un rechargement : reprend les mêmes fichiers dans la nouvelle liste. */
  reload() {
    const byPath = new Map(this.lib.shown.map((x) => [x.path, x]));
    for (const st of this.lib.stacks) for (const m of st.members) if (!byPath.has(m.path)) byPath.set(m.path, m);
    this.it = byPath.get(this.it.path) ?? this.it;
    if (this.compare) this.compare = this.compare.map((x) => byPath.get(x.path) ?? x);
    this.render();
  }

  close() {
    this.clearTools();
    this.stop();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.stage.querySelectorAll("video,audio").forEach((m) => (m as HTMLMediaElement).pause());
    this.el.remove(); this.lib.quick = null; this.lib.main.focus();
  }

  follow() {
    const it = this.lib.shown[this.lib.cur];
    if (!it || it.isDir || this.compare) return;
    this.it = it; this.zoomed = false; this.render();
  }

  // ---------- diaporama ----------
  play() {
    this.stop();
    this.el.classList.add("playing");
    document.documentElement.requestFullscreen?.().catch(() => {});
    const tick = () => {
      const v = this.stage.querySelector("video") as HTMLVideoElement | null;
      if (v && !v.ended && !v.error) { this.timer = window.setTimeout(tick, 1000); return; }
      if (!this.step(1)) { this.stop(); return; }
      this.timer = window.setTimeout(tick, this.delay * 1000);
    };
    this.timer = window.setTimeout(tick, this.delay * 1000);
    this.render();
  }
  stop() { clearTimeout(this.timer); this.timer = 0; this.el.classList.remove("playing"); }
  get playing() { return this.el.classList.contains("playing"); }

  step(d: number): boolean {
    const list = this.lib.shown;
    let i = list.indexOf(this.it);
    // Photo rechargée (autre objet) ou cachée dans une pile fermée : on repart de son chemin, sinon de la tête de sa pile.
    if (i < 0) i = list.findIndex((x) => x.path === this.it.path);
    if (i < 0) { const st = this.lib.stackOf.get(this.it.path); if (st) i = list.indexOf(st.top); }
    do { i += d; } while (i >= 0 && i < list.length && (list[i].isDir || !isPlayable(list[i])));
    if (i < 0 || i >= list.length) return false;
    this.lib.select(i, false);
    return true;
  }

  view(it: Item, small = false): HTMLElement {
    const cant = (msg: string) => h("div.q-cant", h("p", msg), h("button.primary", { onclick: () => this.lib.openDefault(it) }, "Ouvrir avec l'application"));
    if (it.kind === "video") {
      const v = h("video", { controls: true, autoplay: true, src: fileUrl("media", it.path) }) as HTMLVideoElement;
      v.onerror = () => v.replaceWith(cant(`Ce format (${it.ext.toUpperCase()}) ne se lit pas directement ici, souvent un codec pro (BRAW, R3D, ProRes RAW, N-RAW…).`));
      return v;
    }
    if (it.kind) {
      const zoom = this.zoomed && !small;
      // crossOrigin AVANT src : les aides (écrêtage, netteté) lisent les pixels sans recharger l'image.
      const img = h("img.q-img" + (zoom ? ".zoom" : ""), { crossOrigin: "anonymous", src: fileUrl(zoom ? "full" : "preview", it.path, it.mtime), onclick: () => { if (small) return; this.zoomed = !this.zoomed; this.render(); } }) as HTMLImageElement;
      img.onerror = () => { if (!img.dataset.alt) { img.dataset.alt = "1"; img.src = fileUrl("media", it.path); } else img.replaceWith(cant("Aperçu impossible pour ce fichier.")); };
      return img;
    }
    if (it.ext === "pdf") return h("iframe.q-pdf", { src: fileUrl("media", it.path) });
    const a = h("audio", { controls: true, autoplay: true, src: fileUrl("media", it.path) }) as HTMLAudioElement;
    a.onerror = () => a.replaceWith(cant("Ce son ne se lit pas ici."));
    return h("div.q-audio", h("div.big", "♪"), a);
  }

  render() {
    const it = this.it;
    this.clearTools();
    this.stage.querySelectorAll("video,audio").forEach((m) => (m as HTMLMediaElement).pause());
    if (this.compare) {
      this.stage.replaceChildren(h("div.q-compare.n" + this.compare.length, ...this.compare.map((x) => {
        const cell = h("div.q-cmp" + (x.path === it.path ? ".on" : ""), { onclick: () => { this.it = x; this.lib.select(this.lib.shown.indexOf(x), false); this.render(); } },
          this.view(x, true), h("div.q-cmp-name", x.name, " ", x.rating > 0 ? h("span.stars", "★".repeat(x.rating)) : "", x.label ? h("span.dot." + x.label) : ""));
        return cell;
      })));
    } else {
      this.stage.replaceChildren(this.view(it));
      const i = this.lib.shown.indexOf(it);
      for (const d of [1, -1]) { const n = this.lib.shown[i + d]; if (n?.kind && n.kind !== "video") new Image().src = fileUrl("preview", n.path, n.mtime); }
    }
    const i = this.lib.shown.indexOf(it);
    const media = it.kind ? it : null;
    this.bar.replaceChildren(
      h("b.q-name", it.name), h("span.muted", this.compare ? `Comparaison de ${this.compare.length} · cliquez pour choisir` : `${i + 1} / ${this.lib.shown.length} · ${fmtSize(it.size)}`),
      media ? h("span.q-meta", media.rating > 0 ? "★".repeat(media.rating) : media.rating < 0 ? "✕ rejetée" : "", media.label ? h("span.dot." + media.label) : "") : null,
      h("div.grow"),
      h("span.muted.small.q-help", "← → suivant · 0-5 étoiles · 6-9 couleurs · X rejeter · [ ] pivoter · L loupe · J écrêtage · F netteté · I infos · P diaporama"),
      ...(this.isPhotoView() ? [
        h("button" + (this.loupeOn ? ".on" : ""), { title: "Loupe : survolez l'image, molette pour 100 / 200 / 400 % (L)", disabled: !!this.compare, onclick: () => this.toggleTool("loupe") }, "🔍 Loupe"),
        h("button" + (this.clipOn ? ".on" : ""), { title: "Alertes d'écrêtage : blancs brûlés en rouge, noirs bouchés en bleu (J)", onclick: () => this.toggleTool("clip") }, "Écrêtage"),
        h("button" + (this.focusOn ? ".on" : ""), { title: "Masque de netteté : les zones nettes en vert (F)", onclick: () => this.toggleTool("focus") }, "Netteté"),
        h("div.grp", h("button.icon", { title: "Pivoter à gauche ([)", onclick: () => this.rotate(-1) }, "↺"), h("button.icon", { title: "Pivoter à droite (])", onclick: () => this.rotate(1) }, "↻")),
      ] : []),
      this.compare ? null : h("button" + (this.playing ? ".on" : ""), { title: "Diaporama (P)", onclick: () => (this.playing ? this.stop() : this.play(), this.render()) }, this.playing ? "❚❚ Pause" : "▶ Diaporama"),
      this.playing ? h("select.small", { title: "Durée par photo", onchange: (e: Event) => { this.delay = +(e.target as HTMLSelectElement).value; } }, ...[2, 3, 4, 6, 10].map((n) => h("option", { value: n, selected: n === this.delay }, n + " s"))) : null,
      h("button" + (this.infoOn ? ".on" : ""), { title: "Infos et histogramme (I)", onclick: () => this.toggleInfo() }, "ⓘ Infos"),
      canLook(it) ? h("button", { title: "Ouvrir dans Looks (D)", onclick: () => this.lib.toLooks() }, "Looks") : null,
      h("button", { onclick: () => this.lib.openDefault(it) }, "Ouvrir avec l'application"),
      h("button.icon", { title: "Fermer (Échap)", onclick: () => this.close() }, "✕"));
    this.renderSide();
    this.tools();
  }

  /** Pivote la photo affichée (en comparaison : la photo choisie seulement). */
  rotate(turns: number) { if (this.it.kind && this.it.kind !== "video") void this.lib.rotate(turns, [this.it]); }

  toggleInfo() { this.infoOn = !this.infoOn; settings.libQuickInfo = this.infoOn; saveSettings(); this.render(); }

  sideTok = 0;
  async renderSide() {
    this.side.style.display = this.infoOn ? "" : "none";
    if (!this.infoOn) return;
    const it = this.it;
    const tok = ++this.sideTok;
    const canvas = h("canvas.q-histo", { width: 256, height: 100 }) as HTMLCanvasElement;
    const rows = h("div.pi-rows");
    this.side.replaceChildren(it.kind && it.kind !== "video" ? h("div", h("h3", "Histogramme"), canvas) : "", h("h3", "Infos"), rows);
    rows.append(h("div.pi-row", h("span", "Fichier"), h("b", it.name)), h("div.pi-row", h("span", "Taille"), h("b", fmtSize(it.size))), h("div.pi-row", h("span", "Modifié"), h("b", fmtDateTime(it.mtime))));
    if (it.kind && it.kind !== "video") drawHistogram(canvas, fileUrl("thumb", it.path, it.mtime));
    if (it.kind) {
      const ex = await api.exifInfo(it.path).catch(() => [] as [string, string][]);
      if (tok === this.sideTok) rows.append(...ex.map(([k, v]) => h("div.pi-row", h("span", k), h("b", v))));
    }
  }

  onKey(e: KeyboardEvent) {
    const k = e.key;
    if (k === "Escape" || k === " ") { e.preventDefault(); if (this.playing && k === " ") { this.stop(); this.render(); return; } return this.close(); }
    if (k === "ArrowRight" || k === "ArrowDown") { e.preventDefault(); if (this.compare) return this.cycle(1); this.step(1); return; }
    if (k === "ArrowLeft" || k === "ArrowUp") { e.preventDefault(); if (this.compare) return this.cycle(-1); this.step(-1); return; }
    if (k === "i" || k === "I") { e.preventDefault(); return this.toggleInfo(); }
    if (!(e.metaKey || e.ctrlKey)) {
      if (k === "l" || k === "L") { e.preventDefault(); return this.toggleTool("loupe"); }
      if (k === "j" || k === "J") { e.preventDefault(); return this.toggleTool("clip"); }
      if (k === "f" || k === "F") { e.preventDefault(); return this.toggleTool("focus"); }
      if (k === "[" || k === "]") { e.preventDefault(); return this.rotate(k === "]" ? 1 : -1); }
    }
    if ((k === "s" || k === "S") && !(e.metaKey || e.ctrlKey)) { e.preventDefault(); return this.lib.toSelection([this.it]); }
    if ((k === "d" || k === "D") && !(e.metaKey || e.ctrlKey)) { e.preventDefault(); return this.lib.toLooks(); }
    if ((k === "p" || k === "P") && !this.compare) { e.preventDefault(); this.playing ? this.stop() : this.play(); this.render(); return; }
    // On note la photo à l'écran, jamais tout le groupe choisi dans la grille.
    const only = [this.it], d = chiffre(e);
    if (k === "x" || k === "X") { e.preventDefault(); this.lib.rate(this.it.rating < 0 ? 0 : -1, only).then(() => this.render()); return; }
    if (d && +d <= 5) { e.preventDefault(); this.lib.rate(+d, only).then(() => this.render()); return; }
    const c = KEY_COLOR[d ?? k.toLowerCase()];
    if (c) { e.preventDefault(); this.lib.labelSel(c, only).then(() => this.render()); return; }
    if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === "o") { e.preventDefault(); this.lib.openDefault(this.it); }
  }

  cycle(d: number) {
    const list = this.compare!;
    const i = (list.indexOf(this.it) + d + list.length) % list.length;
    this.it = list[i];
    this.lib.select(this.lib.shown.indexOf(this.it), false);
    this.lib.sel = new Set(list.map((x) => x.path)); this.lib.paint();
    this.render();
  }
}

/** Histogramme RVB d'une image, dessiné dans un petit canevas. */
function drawHistogram(c: HTMLCanvasElement, url: string) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const w = 256, hh = Math.max(1, Math.round((256 * img.height) / Math.max(1, img.width)));
      const t = document.createElement("canvas"); t.width = w; t.height = hh;
      const tx = t.getContext("2d")!; tx.drawImage(img, 0, 0, w, hh);
      const d = tx.getImageData(0, 0, w, hh).data;
      const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256);
      for (let i = 0; i < d.length; i += 4) { r[d[i]]++; g[d[i + 1]]++; b[d[i + 2]]++; }
      const max = Math.max(...r.slice(2, 254), ...g.slice(2, 254), ...b.slice(2, 254), 1);
      const ctx = c.getContext("2d")!;
      ctx.clearRect(0, 0, 256, 100);
      ctx.globalCompositeOperation = "lighter";
      for (const [arr, col] of [[r, "#e5484d"], [g, "#46a758"], [b, "#3e8ed0"]] as const) {
        ctx.fillStyle = col; ctx.globalAlpha = 0.75;
        for (let x = 0; x < 256; x++) { const v = Math.min(100, (arr[x] / max) * 100); ctx.fillRect(x, 100 - v, 1, v); }
      }
    } catch { /* image protégée : pas d'histogramme */ }
  };
  img.src = url;
}
