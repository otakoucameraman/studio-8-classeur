// Bibliothèque : naviguer dans tous les fichiers comme dans le Finder, en icônes,
// en liste ou en colonnes, les regarder, les noter et les ranger.
import { api, basename, Color, COLORS, dirname, Entry, fileUrl, Kind, pickFolder, reveal } from "./api";
import type { Browser } from "./browser";
import { makeVideoThumb } from "./browser";
import { folderIcon } from "./icons";
import { askName, contextMenu, MenuItem } from "./menu";
import { accessHelp, app, confirmBox, fmtDateTime, fmtSize, h, modal, plural, saveSettings, settings, toast } from "./ui";

export interface Item { name: string; path: string; isDir: boolean; ext: string; kind: Kind | null; size: number; mtime: number; rating: number; label: Color | null; pair?: Item }
type Mode = "icons" | "list" | "columns" | "film";
type SortKey = "name" | "date" | "size" | "type" | "rating";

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
const dayKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dayLabel = (k: string) => new Date(k + "T12:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const isPlayable = (it: Item) => !!it.kind || AUDIO.has(it.ext) || it.ext === "pdf";

/** Icône d'un fichier qui n'a pas de vignette. */
function fileIcon(it: Item, big = true): HTMLElement {
  if (it.isDir) return folderIcon(it.name, big ? "l" : "s", it.path);
  const cls = it.kind === "video" ? "video" : it.kind ? "photo" : AUDIO.has(it.ext) ? "audio" : DOCS.has(it.ext) ? "doc" : "other";
  return h("div.fic." + cls + (big ? "" : ".small"), h("span", it.ext ? it.ext.toUpperCase().slice(0, 5) : "?"));
}

/** Recherche « intelligente » : on écrit comme on parle. */
function parseQuery(q: string) {
  const words = q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\s+/).filter(Boolean);
  const f = { kinds: new Set<string>(), minRating: 0, label: null as Color | null, since: 0, minSize: 0, dirs: false, text: [] as string[] };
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
    else if (/^(de|du|des|les|la|le|en|cette|ce|avec|et|a|plus)$/.test(w)) continue;
    else f.text.push(w);
  }
  return f;
}

function matches(it: Item, f: ReturnType<typeof parseQuery>): boolean {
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
  if (f.text.length) {
    const n = it.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (!f.text.every((t) => n.includes(t))) return false;
  }
  return true;
}

const fromEntry = (e: Entry): Item => ({ name: e.name, path: e.path, isDir: false, ext: e.ext, kind: e.kind, size: e.size, mtime: e.mtime, rating: e.rating, label: e.label });

export class Library {
  root: HTMLElement;
  cwd: string | null = null;
  colRoot: string | null = null;
  items: Item[] = [];
  shown: Item[] = [];
  sel = new Set<string>();
  cur = -1;
  anchor = -1;
  hist: string[] = [];
  hi = -1;
  mode: Mode;
  sortKey: SortKey = "name";
  sortDir = 1;
  query = "";
  deep = false;
  clip: { mode: "copy" | "cut"; paths: string[] } | null = null;
  cache = new Map<string, Item[]>();
  loadToken = 0;
  quick: QuickLook | null = null;
  facets = { exts: new Set<string>(), minRating: 0, rejected: false, labels: new Set<Color>(), days: new Set<string>() };
  facetBox = h("div.lib-facets");

  side = h("aside.lib-side");
  bar = h("div.lib-bar");
  crumbs = h("div.lib-crumbs");
  main = h("div.lib-main", { tabIndex: 0 });
  info = h("aside.lib-info");
  status = h("div.lib-status");
  search!: HTMLInputElement;

  constructor(root: HTMLElement, private browser: Browser) {
    this.root = root;
    this.mode = (settings.libMode as Mode) || "icons";
    root.classList.add("library");
    root.append(this.side, h("section.lib-center", this.bar, this.crumbs, this.facetBox, this.main, this.status), this.info);
    this.facetBox.style.display = settings.libFacets ? "" : "none";
    this.buildBar();
    this.buildSide();
    app.onChange(() => this.buildSide());
    document.addEventListener("keydown", (e) => this.onKey(e));
    this.main.addEventListener("contextmenu", (ev) => { if (ev.target === this.main || (ev.target as HTMLElement).classList.contains("lib-grid")) this.bgMenu(ev); });
    this.main.addEventListener("click", (ev) => { if (ev.target === this.main || (ev.target as HTMLElement).matches(".lib-grid, .lib-list")) { this.sel.clear(); this.cur = -1; this.paint(); } });
    // Ce qui est déplacé, renommé ou supprimé ailleurs (Trier, Claude) se voit ici aussi.
    window.addEventListener("planche:fs-changed", () => { if (this.visible) this.refresh(); else this.cache.clear(); });
    this.togglePanel(settings.libInfo !== false);
  }

  get visible() { return this.root.classList.contains("active"); }

  show() {
    if (!this.cwd) {
      const start = settings.libLast || settings.lastFolder || app.volumes[0]?.path;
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
    const fwd = h("button.nav", { title: "Suivant (Cmd/Ctrl + ])", onclick: () => this.forward() }, "›");
    const up = h("button.nav", { title: "Dossier parent (Cmd/Ctrl + ↑)", onclick: () => this.up() }, "↑");
    const modes = h("div.seg.lib-modes", ...([["icons", "▦", "Icônes (Cmd/Ctrl + 1)"], ["list", "☰", "Liste (Cmd/Ctrl + 2)"], ["columns", "▥", "Colonnes (Cmd/Ctrl + 3)"], ["film", "▭", "Pellicule (Cmd/Ctrl + 4)"]] as [Mode, string, string][])
      .map(([m, ic, t]) => h("button" + (this.mode === m ? ".on" : ""), { title: t, "data-mode": m, onclick: () => this.setMode(m) }, ic, h("span", t.split(" (")[0]))));
    const sort = h("select", { title: "Trier par", onchange: (e: Event) => { this.sortKey = (e.target as HTMLSelectElement).value as SortKey; this.apply(); } },
      ...([["name", "Nom"], ["date", "Date"], ["size", "Taille"], ["type", "Type"], ["rating", "Étoiles"]] as const).map(([v, t]) => h("option", { value: v, selected: this.sortKey === v }, "Tri : " + t)));
    this.search = h("input.search", { type: "search", placeholder: "Rechercher : « vidéos semaine », « 5 étoiles », « rouge »…", oninput: (e: Event) => { this.query = (e.target as HTMLInputElement).value; this.apply(); } }) as HTMLInputElement;
    const deep = h("label.check", { title: "Chercher aussi dans les sous-dossiers (photos et vidéos)" }, h("input", { type: "checkbox", onchange: (e: Event) => { this.deep = (e.target as HTMLInputElement).checked; this.refresh(); } }), "Sous-dossiers");
    const size = h("input.lib-size", { type: "range", min: 90, max: 320, value: settings.libSize || 150, title: "Taille des icônes", oninput: (e: Event) => { settings.libSize = +(e.target as HTMLInputElement).value; saveSettings(); this.root.style.setProperty("--lib-cell", settings.libSize + "px"); } });
    this.root.style.setProperty("--lib-cell", (settings.libSize || 150) + "px");
    const save = h("button.icon", { title: "Enregistrer cette recherche à gauche (collection intelligente)", onclick: () => this.saveSearch() }, "☆");
    const facets = h("button" + (settings.libFacets ? ".on" : ""), { title: "Filtres par type, étoiles, couleur et jour, avec les nombres", onclick: (e: Event) => { settings.libFacets = !settings.libFacets; saveSettings(); (e.currentTarget as HTMLElement).classList.toggle("on", settings.libFacets); this.facetBox.style.display = settings.libFacets ? "" : "none"; this.renderFacets(); } }, "⚲ Filtres");
    const pairs = h("label.check", { title: "Une seule vignette pour un RAW et son JPEG (comme Capture One et Bridge)" }, h("input", { type: "checkbox", checked: settings.libPairs, onchange: (e: Event) => { settings.libPairs = (e.target as HTMLInputElement).checked; saveSettings(); this.apply(); } }), "RAW+JPEG ensemble");
    this.bar.replaceChildren(
      h("div.grp", back, fwd, up), modes, sort, this.search, save, facets, deep, pairs, h("div.grow"), size,
      h("button", { title: "Nouveau dossier (Cmd/Ctrl + Maj + N)", onclick: () => this.newFolder() }, "＋ Dossier"),
      h("button", { title: "Ouvrir ce dossier dans Trier (vignettes, étoiles, export)", onclick: () => this.cwd && window.dispatchEvent(new CustomEvent("planche:open", { detail: this.cwd })) }, "Trier ici"),
      h("button.claude", { title: "Demander à Claude de chercher, trier ou ranger ici", onclick: () => this.askClaude() }, "✦ Claude"),
      h("button.icon", { title: "Afficher / masquer l'aperçu (Cmd/Ctrl + I)", onclick: () => this.togglePanel() }, "ⓘ"),
    );
  }

  togglePanel(on?: boolean) {
    const v = on ?? this.root.classList.contains("info-off");
    this.root.classList.toggle("info-off", !v);
    settings.libInfo = v; saveSettings();
    this.renderInfo();
  }

  setMode(m: Mode) {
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
    this.side.replaceChildren(
      h("div.side-sec", h("h3", "Disques"), vols.length ? vols.map((v) => node(v.isCard ? "▣" : v.config?.role === "archive" ? "⛁" : "⛀", v.config?.name ?? v.name, v.path,
        v.config ? h("span.tag." + v.config.role, v.config.role === "archive" ? "Archive" : "Baladeur") : v.isCard ? h("span.tag.carte", "Carte") : null)) : h("div.muted.small", "Aucun disque externe")),
      h("div.side-sec", h("h3", "Cet ordinateur"), homes.map((d) => node("⌂", d.name, d.path))),
      h("div.side-sec", h("h3", "Favoris", this.cwd ? h("button.mini", { title: "Ajouter / retirer le dossier ouvert", onclick: () => this.toggleFav() }, settings.favorites.includes(this.cwd) ? "★" : "☆") : null),
        settings.favorites.length ? settings.favorites.map((f) => node("★", basename(f), f)) : h("div.muted.small", "☆ pour garder le dossier ouvert ici")),
      h("div.side-sec", h("h3", "Recherches rapides"),
        ...settings.libSearches.map((q, i) => h("div.node", { onclick: () => this.runSearch(q.query), title: q.query }, h("span.ico", "✦"), h("span.grow", q.name),
          h("button.mini", { title: "Retirer", onclick: (e: Event) => { e.stopPropagation(); settings.libSearches.splice(i, 1); saveSettings(); this.buildSide(); } }, "✕"))),
        ...[["★★★★★", "5 étoiles"], ["photos semaine", "Photos de la semaine"], ["vidéos", "Toutes les vidéos"], ["rouge", "À retoucher (rouge)"], ["vert", "À livrer (vert)"], ["gros", "Fichiers de plus de 1 Go"]].map(([q, t]) =>
          h("div.node", { onclick: () => this.runSearch(q) }, h("span.ico", "⌕"), h("span.grow", t)))),
    );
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
    const from = this.cwd;
    this.cwd = path;
    settings.libLast = path; saveSettings();
    this.sel.clear(); this.cur = -1;
    await this.load();
    // En remontant, on resélectionne le dossier d'où l'on vient.
    if (from && dirname(from) === path) this.select(this.shown.findIndex((x) => x.path === from), false);
    this.buildSide();
  }

  back() { if (this.hi > 0) { this.hi--; this.go(this.hist[this.hi], false); } }
  forward() { if (this.hi < this.hist.length - 1) { this.hi++; this.go(this.hist[this.hi], false); } }
  up() { if (this.cwd && dirname(this.cwd) !== this.cwd) this.go(dirname(this.cwd)); }

  async list(path: string): Promise<Item[]> {
    const hit = this.cache.get(path);
    if (hit) return hit;
    const v = (await api.listAll(path)) as Item[];
    this.cache.set(path, v);
    if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value!);
    return v;
  }

  async load() {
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
      if (tok !== this.loadToken) return;
      this.items = items;
    } catch (e) {
      if (tok !== this.loadToken) return;
      this.items = [];
      if (!accessHelp(e)) toast("Impossible d'ouvrir ce dossier : " + e, "err", 6000);
    }
    this.apply();
  }

  async refresh() {
    if (!this.cwd) return;
    this.cache.clear();
    const keep = new Set(this.sel), curPath = this.shown[this.cur]?.path;
    await this.load();
    this.sel = new Set([...keep].filter((p) => this.shown.some((x) => x.path === p)));
    this.cur = curPath ? this.shown.findIndex((x) => x.path === curPath) : -1;
    this.paint();
  }

  apply() {
    const f = parseQuery(this.query);
    const s = this.sortDir;
    const by: Record<SortKey, (a: Item, b: Item) => number> = {
      name: (a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }),
      date: (a, b) => a.mtime - b.mtime,
      size: (a, b) => a.size - b.size,
      type: (a, b) => typeName(a).localeCompare(typeName(b)) || a.name.localeCompare(b.name, "fr", { numeric: true }),
      rating: (a, b) => a.rating - b.rating,
    };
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
    this.renderFacets(pool);
    const fc = this.facets;
    pool = pool.filter((it) => {
      if (fc.exts.size && (it.isDir || !fc.exts.has(it.ext))) return false;
      if (fc.minRating && (it.isDir || it.rating < fc.minRating)) return false;
      if (fc.rejected && (it.isDir || it.rating >= 0)) return false;
      if (fc.labels.size && (!it.label || !fc.labels.has(it.label))) return false;
      if (fc.days.size && (it.isDir || !fc.days.has(dayKey(it.mtime)))) return false;
      return true;
    });
    this.shown = pool.filter((it) => matches(it, f)).sort((a, b) => (Number(b.isDir) - Number(a.isDir)) || s * by[this.sortKey](a, b) * (this.sortKey === "name" || this.sortKey === "type" ? 1 : -1));
    this.render();
  }

  // ---------- filtres (comme le panneau Filtres de Bridge et Capture One) ----------

  facetPool: Item[] = [];
  renderFacets(pool = this.facetPool) {
    this.facetPool = pool;
    if (!settings.libFacets) return;
    const files = pool.filter((x) => !x.isDir);
    const fc = this.facets;
    const count = <K>(get: (x: Item) => K | null) => { const m = new Map<K, number>(); for (const x of files) { const k = get(x); if (k !== null) m.set(k, (m.get(k) ?? 0) + 1); } return m; };
    const exts = [...count((x) => x.ext || null)].sort((a, b) => b[1] - a[1]);
    const labels = count((x) => x.label);
    const days = [...count((x) => (x.mtime ? dayKey(x.mtime) : null))].sort((a, b) => (a[0] < b[0] ? 1 : -1));
    const chip = (on: boolean, label: Node | string, n: number, click: () => void) => h("button.fchip" + (on ? ".on" : ""), { onclick: () => { click(); this.apply(); } }, label, h("span.n", String(n)));
    const toggle = <T>(set: Set<T>, v: T) => () => { if (set.has(v)) set.delete(v); else set.add(v); };
    const any = fc.exts.size + fc.labels.size + fc.days.size + fc.minRating + Number(fc.rejected);
    this.facetBox.replaceChildren(
      h("div.fgrp", h("span.flabel", "Type"), ...exts.map(([e, n]) => chip(fc.exts.has(e), e.toUpperCase(), n, toggle(fc.exts, e)))),
      h("div.fgrp", h("span.flabel", "Note"), ...[1, 2, 3, 4, 5].map((r) => chip(fc.minRating === r, "★".repeat(r) + (r < 5 ? "+" : ""), files.filter((x) => x.rating >= r).length, () => { fc.minRating = fc.minRating === r ? 0 : r; fc.rejected = false; })),
        chip(fc.rejected, "✕ Rejetées", files.filter((x) => x.rating < 0).length, () => { fc.rejected = !fc.rejected; fc.minRating = 0; })),
      h("div.fgrp", h("span.flabel", "Couleur"), ...COLORS.filter((c) => labels.get(c)).map((c) => chip(fc.labels.has(c), h("span.dot." + c), labels.get(c)!, toggle(fc.labels, c)))),
      h("div.fgrp", h("span.flabel", "Jour"), ...days.slice(0, 14).map(([d, n]) => chip(fc.days.has(d), dayLabel(d), n, toggle(fc.days, d)))),
      any ? h("button.mini", { onclick: () => { fc.exts.clear(); fc.labels.clear(); fc.days.clear(); fc.minRating = 0; fc.rejected = false; this.apply(); } }, "Tout effacer") : null,
    );
  }

  // ---------- renommer en série (Bridge, FastStone, Lightroom) ----------

  async batchRename(list = this.targets().filter((x) => !x.isDir)) {
    if (!list.length) return;
    const m = modal(`Renommer ${plural(list.length, "fichier")}`);
    const pat = h("input", { type: "text", value: settings.libRename || "{nom}_{n}", spellcheck: false }) as HTMLInputElement;
    const start = h("input", { type: "number", value: 1, min: 0, style: "width:80px" }) as HTMLInputElement;
    const digits = h("input", { type: "number", value: 3, min: 1, max: 6, style: "width:60px" }) as HTMLInputElement;
    const prev = h("div.rn-prev");
    const make = (it: Item, i: number) => {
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
      let ok = 0; const fails: string[] = [];
      for (const [it, name] of all) { if (name === it.name) { ok++; continue; } try { await api.renamePath(it.path, name); ok++; } catch (e) { fails.push(`${it.name} : ${e}`); } }
      toast(`${plural(ok, "fichier")} renommé(s)` + (fails.length ? ` · ${fails.length} échec(s) : ${fails[0]}` : ""), fails.length ? "err" : "ok", fails.length ? 9000 : 3000);
      this.refresh();
    } }, "Renommer"));
    pat.focus();
  }

  // ---------- affichage ----------

  render() {
    this.root.classList.toggle("cols-mode", this.mode === "columns");
    if (!this.cwd) return this.renderEmpty();
    this.renderCrumbs();
    if (this.mode === "columns") this.renderColumns();
    else if (this.mode === "list") this.renderList();
    else if (this.mode === "film") this.renderFilm();
    else this.renderIcons();
    this.paint();
    this.renderStatus();
  }

  renderCrumbs() {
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
    const dirs = this.shown.filter((x) => x.isDir).length;
    const files = this.shown.length - dirs;
    const bytes = this.shown.reduce((s, x) => s + x.size, 0);
    const sel = this.sel.size ? ` · ${plural(this.sel.size, "sélectionné")}` : "";
    this.status.textContent = `${plural(dirs, "dossier")} · ${plural(files, "fichier")} · ${fmtSize(bytes)}${this.items.length !== this.shown.length ? ` (filtré sur ${this.items.length})` : ""}${sel}`;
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
    return h("span.badges", it.pair ? h("span.pair", "+" + it.pair.ext.toUpperCase()) : null, it.rating > 0 ? h("span.stars", "★".repeat(it.rating)) : it.rating < 0 ? h("span.rej", "✕") : null, it.label ? h("span.dot." + it.label) : null);
  }

  wire(el: HTMLElement, it: Item, i: number) {
    el.dataset.path = it.path;
    el.addEventListener("mousedown", (ev) => { if (ev.button === 0) this.click(i, ev); });
    el.addEventListener("dblclick", () => this.openItem(it));
    el.addEventListener("contextmenu", (ev) => { if (!this.sel.has(it.path)) this.select(i, false); this.itemMenu(ev); });
    this.browser.dragSource(el, () => { if (!this.sel.has(it.path)) this.select(i, false); return this.withPairs(this.targets()).map((x) => x.path); });
    if (it.isDir) this.browser.dropTarget(el, it.path);
  }

  renderIcons() {
    const grid = h("div.lib-grid");
    this.shown.forEach((it, i) => {
      const el = h("div.lib-cell" + (it.isDir ? ".dir" : ""), h("div.thumb", this.thumb(it)), h("div.name", { title: it.name }, it.name), this.badges(it));
      this.wire(el, it, i);
      grid.append(el);
    });
    this.main.replaceChildren(this.shown.length ? grid : this.emptyNote());
  }

  /** Pellicule : une grande image et la bande des vignettes en dessous (Bridge, Lightroom). */
  renderFilm() {
    if (this.cur < 0) { const i = this.shown.findIndex((x) => !!x.kind); if (i >= 0) { this.cur = i; this.sel = new Set([this.shown[i].path]); } }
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

  emptyNote() { return h("div.lib-empty", h("p", this.query ? "Rien ne correspond à cette recherche." : "Ce dossier est vide.")); }

  renderList() {
    const cols: [SortKey | null, string, string][] = [["name", "Nom", "c-name"], ["type", "Type", "c-type"], ["size", "Taille", "c-size"], ["date", "Modifié", "c-date"], ["rating", "Note", "c-rate"]];
    const head = h("div.lrow.lhead", ...cols.map(([k, t, c]) => h("div." + c, { onclick: () => { if (!k) return; if (this.sortKey === k) this.sortDir *= -1; else { this.sortKey = k; this.sortDir = 1; } this.apply(); } },
      t, this.sortKey === k ? (this.sortDir > 0 ? " ▲" : " ▼") : "")));
    const body = h("div.lbody");
    this.shown.forEach((it, i) => {
      const el = h("div.lrow" + (it.isDir ? ".dir" : ""),
        h("div.c-name", h("span.lth", this.thumb(it, "mini")), h("span.nm", { title: it.name }, it.name)),
        h("div.c-type", typeName(it)), h("div.c-size", it.isDir ? "—" : fmtSize(it.size)), h("div.c-date", it.mtime ? fmtDateTime(it.mtime) : ""),
        h("div.c-rate", this.badges(it)));
      this.wire(el, it, i);
      body.append(el);
    });
    this.main.replaceChildren(h("div.lib-list", head, this.shown.length ? body : this.emptyNote()));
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

  paint() {
    this.main.querySelectorAll<HTMLElement>("[data-path]").forEach((el) => {
      el.classList.toggle("sel", this.sel.has(el.dataset.path!));
      el.classList.toggle("cut", !!this.clip && this.clip.mode === "cut" && this.clip.paths.includes(el.dataset.path!));
    });
    const cur = this.shown[this.cur];
    const el = cur && this.main.querySelector<HTMLElement>(`[data-path="${CSS.escape(cur.path)}"]`);
    this.main.querySelectorAll(".cur").forEach((x) => x.classList.remove("cur"));
    if (el) { el.classList.add("cur"); el.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    this.renderStatus();
    this.renderInfo();
    if (this.mode === "film") this.filmBig();
  }

  // ---------- aperçu à droite ----------

  infoTok = 0;
  async renderInfo() {
    const it = this.shown[this.cur] ?? null;
    const target = this.mode === "columns" ? this.main.querySelector<HTMLElement>(".lprev") : this.info;
    if (this.mode === "columns") this.info.replaceChildren(); 
    if (!target || (this.mode !== "columns" && this.root.classList.contains("info-off"))) return;
    const tok = ++this.infoTok;
    if (!it) {
      target.replaceChildren(this.sel.size > 1 ? h("div.pi-multi", h("div.big", String(this.sel.size)), h("p", "éléments sélectionnés"), this.metaEditor([...this.sel])) : this.mode === "columns" ? "" : h("div.muted.small.pad", "Cliquez sur un fichier pour le voir ici."));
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
      it.kind ? this.metaEditor([it.path]) : null,
      table,
      h("div.pi-actions",
        it.isDir ? h("button.primary", { onclick: () => this.go(it.path) }, "Ouvrir") : isPlayable(it) ? h("button.primary", { onclick: () => this.quickLook() }, "Regarder (Espace)") : null,
        it.isDir ? null : h("button", { onclick: () => this.openDefault(it) }, "Ouvrir avec l'application"),
        h("button", { onclick: () => reveal(it.path) }, navigator.userAgent.includes("Windows") ? "Afficher dans l'Explorateur" : "Afficher dans le Finder")),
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

  // ---------- sélection ----------

  click(i: number, ev: MouseEvent) {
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
    const sel = this.targets().filter((x) => x.kind && x.kind !== "video");
    this.quick = new QuickLook(this, target, compare && sel.length >= 2 ? sel.slice(0, 4) : null);
  }

  slideshow() {
    const first = this.shown.find((x) => this.sel.has(x.path) && isPlayable(x)) ?? this.shown.find((x) => isPlayable(x));
    if (!first) return toast("Aucune photo ni vidéo ici.");
    this.quickLook(first);
    this.quick?.play();
  }

  // ---------- étoiles et couleurs ----------

  async rate(n: number) {
    const list = this.withPairs(this.targets().filter((x) => x.kind));
    if (!list.length) return;
    try {
      await api.setMeta(list.map((x) => x.path), n, null);
      list.forEach((x) => (x.rating = n));
      this.render();
      toast(n > 0 ? `${"★".repeat(n)} pour ${plural(list.length, "fichier")}` : n < 0 ? `${plural(list.length, "fichier")} rejeté(s)` : "Note retirée", "ok", 1400);
    } catch (e) { toast("Impossible de noter : " + e, "err"); }
  }

  async labelSel(c: Color) {
    const list = this.withPairs(this.targets().filter((x) => x.kind));
    if (!list.length) return;
    const off = list.every((x) => x.label === c);
    try {
      await api.setMeta(list.map((x) => x.path), null, off ? "" : c);
      list.forEach((x) => (x.label = off ? null : c));
      this.render();
      toast(off ? "Couleur retirée" : `${settings.labels[c].name} · ${plural(list.length, "fichier")}`, "ok", 1400);
    } catch (e) { toast("Impossible de changer la couleur : " + e, "err"); }
  }

  // ---------- rangement ----------

  async newFolder() {
    if (!this.cwd) return;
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
      const to = await api.renamePath(it.path, name);
      await this.refresh();
      this.select(this.shown.findIndex((x) => x.path === to), false);
    } catch (e) { toast("Impossible de renommer : " + e, "err", 6000); }
  }

  async trash() {
    const list = this.withPairs(this.targets());
    if (!list.length) return;
    if (list.length === 1 && list[0].isDir) { await this.browser.deleteFolder(list[0].path); return this.refresh(); }
    const dirs = list.filter((x) => x.isDir).length;
    if (!(await confirmBox("Mettre à la corbeille ?", `${plural(list.length, "élément")}${dirs ? ` dont ${plural(dirs, "dossier")} avec tout leur contenu` : ""}. Vous pourrez les récupérer dans la corbeille.`, "Mettre à la corbeille", true))) return;
    try {
      await api.trashFiles(list.map((x) => x.path));
      toast(`${plural(list.length, "élément")} mis à la corbeille`, "ok", 2000);
    } catch (e) { toast("Impossible de supprimer : " + e, "err", 8000); }
    const i = this.cur;
    await this.refresh();
    this.select(Math.min(i, this.shown.length - 1), false);
  }

  copy(mode: "copy" | "cut") {
    const list = this.withPairs(this.targets());
    if (!list.length) return;
    this.clip = { mode, paths: list.map((x) => x.path) };
    toast(`${plural(list.length, "élément")} ${mode === "cut" ? "coupé(s)" : "copié(s)"} · Cmd/Ctrl + V dans le dossier voulu`, "info", 2500);
    this.paint();
  }

  async paste(dest = this.cwd) {
    if (!this.clip || !dest) return;
    const { mode, paths } = this.clip;
    const ok = await this.browser.transfer(paths, dest, mode === "cut" ? "move" : "copy");
    if (ok && mode === "cut") this.clip = null;
    await this.refresh();
  }

  // ---------- menus ----------

  itemMenu(ev: MouseEvent) {
    const list = this.targets();
    const one = list.length === 1 ? list[0] : null;
    const media = list.filter((x) => x.kind);
    const items: MenuItem[] = [
      one?.isDir ? { label: "Ouvrir", key: "Entrée", action: () => this.go(one.path) } : null,
      one && !one.isDir && isPlayable(one) ? { label: "Regarder", key: "Espace", action: () => this.quickLook(one) } : null,
      one && !one.isDir ? { label: "Ouvrir avec l'application", key: "Cmd/Ctrl+O", action: () => this.openDefault(one) } : null,
      one ? { label: navigator.userAgent.includes("Windows") ? "Afficher dans l'Explorateur" : "Afficher dans le Finder", action: () => reveal(one.path) } : null,
      one?.isDir ? { label: "Trier ce dossier", action: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: one.path })) } : null,
      "-",
      media.length ? { row: h("div.ctx-meta", ...[1, 2, 3, 4, 5].map((n) => h("button.star", { title: `${n} étoile(s)`, onclick: () => { this.rate(n); } }, "★")), h("span.grow"), ...COLORS.map((c) => h("button.dotbtn", { title: settings.labels[c].name, onclick: () => this.labelSel(c) }, h("span.dot." + c)))) } : null,
      media.length ? "-" : null,
      { label: "Copier", key: "Cmd/Ctrl+C", action: () => this.copy("copy") },
      { label: "Couper", key: "Cmd/Ctrl+X", action: () => this.copy("cut") },
      { label: "Coller ici", key: "Cmd/Ctrl+V", disabled: !this.clip, action: () => this.paste(one?.isDir ? one.path : this.cwd) },
      one ? { label: "Renommer…", key: "F2", action: () => this.rename(one) } : null,
      list.filter((x) => !x.isDir).length > 1 ? { label: "Renommer en série…", key: "Maj+F2", action: () => this.batchRename() } : null,
      media.length >= 2 && media.length <= 4 ? { label: `Comparer les ${media.length}`, key: "C", action: () => this.quickLook(undefined, true) } : null,
      { label: "Diaporama", key: "P", action: () => this.slideshow() },
      { label: "Nouveau dossier…", key: "Cmd/Ctrl+Maj+N", action: () => this.newFolder() },
      "-",
      { label: "Demander à Claude…", action: () => this.askClaude() },
      "-",
      { label: "Mettre à la corbeille", key: "Suppr", danger: true, action: () => this.trash() },
    ].filter(Boolean) as MenuItem[];
    contextMenu(ev, items);
  }

  bgMenu(ev: MouseEvent) {
    contextMenu(ev, [
      { label: "Nouveau dossier…", key: "Cmd/Ctrl+Maj+N", action: () => this.newFolder() },
      { label: "Coller ici", key: "Cmd/Ctrl+V", disabled: !this.clip, action: () => this.paste() },
      "-",
      { label: "Icônes", key: "Cmd/Ctrl+1", action: () => this.setMode("icons") },
      { label: "Liste", key: "Cmd/Ctrl+2", action: () => this.setMode("list") },
      { label: "Colonnes", key: "Cmd/Ctrl+3", action: () => this.setMode("columns") },
      "-",
      { label: "Trier ce dossier", action: () => this.cwd && window.dispatchEvent(new CustomEvent("planche:open", { detail: this.cwd })) },
      { label: "Actualiser", key: "Cmd/Ctrl+R", action: () => this.refresh() },
    ]);
  }

  // ---------- Claude ----------

  context(): { text: string; label: string } {
    if (!this.cwd) return { text: "", label: "" };
    const sel = this.targets().filter((x) => this.sel.has(x.path));
    const lines = [`Dossier ouvert dans la Bibliothèque : ${this.cwd}`];
    if (sel.length) lines.push(`Éléments sélectionnés (${sel.length}) :`, ...sel.slice(0, 200).map((e) => (e.isDir ? "[dossier] " : "") + e.path));
    return { text: lines.join("\n"), label: `« ${basename(this.cwd)} »` + (sel.length ? ` et ${sel.length} sélectionné(s)` : "") };
  }

  askClaude() {
    const ideas = ["Range ce dossier : un sous-dossier par date de prise de vue", "Sépare les photos et les vidéos dans deux dossiers", "Trouve les doublons et dis-moi lesquels supprimer", "Fais le point : combien de photos, de vidéos, et ce qui prend le plus de place", "Renomme les fichiers sélectionnés proprement avec le nom du client"];
    const m = h("div.lib-ask");
    const input = h("textarea", { rows: 2, placeholder: "Ex. : range les vidéos de ce dossier par jour de tournage" }) as HTMLTextAreaElement;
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
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) { if (e.key === "Escape") t.blur(); return; }
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    const lk = k.toLowerCase();
    if (this.quick) return this.quick.onKey(e);
    const n = this.shown.length;
    const step = (d: number) => { e.preventDefault(); this.select(this.cur < 0 ? 0 : Math.max(0, Math.min(n - 1, this.cur + d)), e.shiftKey); };
    if (mod && ["1", "2", "3", "4"].includes(k)) { e.preventDefault(); return this.setMode((["icons", "list", "columns", "film"] as Mode[])[+k - 1]); }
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
    if (mod && lk === "r") { e.preventDefault(); return void this.refresh(); }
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
      case "Backspace": if (!this.targets().length || this.mode === "columns") { e.preventDefault(); this.up(); return; } break;
      case "Delete": e.preventDefault(); return void this.trash();
      case "F2": { e.preventDefault(); if (e.shiftKey || this.targets().length > 1) return void this.batchRename(); const it = this.shown[this.cur]; if (it) this.rename(it); return; }
      case "c": case "C": e.preventDefault(); return this.quickLook(undefined, true);
      case "p": case "P": e.preventDefault(); return this.slideshow();
      case "Escape": this.sel.clear(); this.paint(); return;
    }
    if (/^[0-5]$/.test(k)) { e.preventDefault(); return void this.rate(+k); }
    if (KEY_COLOR[lk]) { e.preventDefault(); return void this.labelSel(KEY_COLOR[lk]); }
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

  constructor(private lib: Library, private it: Item, private compare: Item[] | null = null) {
    this.el.append(this.bar, h("div.q-body", this.stage, this.side));
    this.el.addEventListener("click", (e) => { if (e.target === this.el || e.target === this.stage) this.close(); });
    document.body.append(this.el);
    this.render();
  }

  close() {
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
      const img = h("img" + (zoom ? ".zoom" : ""), { src: fileUrl(zoom ? "full" : "preview", it.path, it.mtime), onclick: () => { if (small) return; this.zoomed = !this.zoomed; this.render(); } }) as HTMLImageElement;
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
      h("span.muted.small.q-help", "← → suivant · 0-5 étoiles · 6-9 couleurs · X rejeter · I infos · P diaporama"),
      this.compare ? null : h("button" + (this.playing ? ".on" : ""), { title: "Diaporama (P)", onclick: () => (this.playing ? this.stop() : this.play(), this.render()) }, this.playing ? "❚❚ Pause" : "▶ Diaporama"),
      this.playing ? h("select.small", { title: "Durée par photo", onchange: (e: Event) => { this.delay = +(e.target as HTMLSelectElement).value; } }, ...[2, 3, 4, 6, 10].map((n) => h("option", { value: n, selected: n === this.delay }, n + " s"))) : null,
      h("button" + (this.infoOn ? ".on" : ""), { title: "Infos et histogramme (I)", onclick: () => this.toggleInfo() }, "ⓘ Infos"),
      h("button", { onclick: () => this.lib.openDefault(it) }, "Ouvrir avec l'application"),
      h("button.icon", { title: "Fermer (Échap)", onclick: () => this.close() }, "✕"));
    this.renderSide();
  }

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
    if ((k === "p" || k === "P") && !this.compare) { e.preventDefault(); this.playing ? this.stop() : this.play(); this.render(); return; }
    if (k === "x" || k === "X") { e.preventDefault(); this.lib.rate(this.it.rating < 0 ? 0 : -1).then(() => this.render()); return; }
    if (/^[0-5]$/.test(k)) { e.preventDefault(); this.lib.rate(+k).then(() => this.render()); return; }
    const c = KEY_COLOR[k.toLowerCase()];
    if (c) { e.preventDefault(); this.lib.labelSel(c).then(() => this.render()); return; }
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
