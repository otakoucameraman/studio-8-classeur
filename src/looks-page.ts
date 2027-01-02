// Onglet « Looks » : les photos et vidéos de Trier ou de la Bibliothèque, avec les outils de Studio 8 (looks.ts).
import { openAlbum } from "./album";
import { api, COLORS, type Color, dirname, join, type Entry, fileUrl, isTauri, reveal } from "./api";
import { makeVideoThumb } from "./browser";
import { forLooks, hasLook, keepLook, lookMap, type LookPhoto, Looks, looksCopy, looksExists, looksMkdir, looksPut, looksStamp, looksTurned, slash } from "./looks";
import { exportedWords, lookQuality, openLookExport } from "./looks-export";
import { ecran, montrer, type Regard } from "./ecrans";
import { boutonPlus, closeMenu, contextMenu, type MenuItem } from "./menu";
import { putInSelection } from "./retouches";
import { h, isSelectAll, isTyping, lasso, macRightClick, noteExport, settings, toast } from "./ui";

export type LookItem = Pick<Entry, "path" | "name" | "kind" | "mtime" | "rating" | "label">;
/** D'où viennent les photos : Trier ou la Bibliothèque. Notes et couleurs passent par lui, comme si on y était. */
export interface LookHost {
  name: string;
  /** Ce qu'il montre en ce moment, la photo courante et les photos choisies. */
  now(): { list: LookItem[]; cur: string | null; sel: string[] };
  rate(list: LookItem[], n: number): unknown;
  label(list: LookItem[], c: Color | null): unknown;
  /** Y retourner, sur cette photo. */
  back(path: string): void;
  /** Y choisir cette photo, sans changer d'onglet. */
  point(path: string): void;
}

/** Réglages vides : seules la date et la rotation de la photo changent la clé. Même écriture qu'avant, pour retrouver les copies déjà faites. */
const keyOf = (e: LookItem, turned: number) => `4.2087897566.${e.mtime}` + (turned ? "." + turned : "");
export const canLook = (e: { path: string; kind: string | null }) => e.kind === "raw" || e.kind === "image" || (e.kind === "video" && forLooks(e.path));
const why = (err: unknown) => String(err).replace(/^Error: /, "");
const svg = (d: string) => { const s = h("span.dv-ic"); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`; return s; };
const HAND = `<path d="M9 11V5.500a1.500 1.500 0 0 1 3 0V10m0-1V4.500a1.500 1.500 0 0 1 3 0V10m0-3.500a1.500 1.500 0 0 1 3 0V14c0 4-2 7-6 7-3 0-4.500-1.500-6-4l-2-3.500c-.6-1.200 1-2.300 2-1.300L9 14z"/>`;
const KEYS: Record<string, Color> = { "6": "red", "7": "yellow", "8": "green", "9": "blue", v: "purple" };

export class LooksPage {
  readonly looks: Looks;
  private host: LookHost | null = null; private list: LookItem[] = []; private entry: LookItem | null = null; private picked = new Set<string>(); private cells = new Map<string, HTMLElement>();
  private bar = h("div.dv-tools"); private opts = h("div.dv-opts.zone"); private stage = h("div.dv-stage"); private wait = h("div.dv-wait"); private strip = h("div.dv-strip"); private panel = h("div.dv-panel");
  private hist = h("canvas.dv-hist", { width: 256, height: 72 }) as unknown as HTMLCanvasElement;
  private visible = false; private working = false; private turn = 0; private rec: { path: string; file: string; home: string; project?: boolean } | null = null; private histTimer = 0; private edge = 0;

  constructor(private root: HTMLElement) {
    root.classList.add("lk", "lk-wait"); root.append(this.bar, h("div.dv-mid", this.opts, this.stage, this.strip), this.panel);
    this.looks = new Looks(root);
    this.looks.onState = () => { if (this.visible) { this.drawTools(); this.drawPanel(); } };
    this.looks.onImage = (c, r) => { this.lookHist(c, r); if (!this.looks.busy) ecran.dessine(c, r); }; this.looks.onKey = (e) => !document.querySelector(".backdrop, .ctx") && this.key(e);
    lasso(this.strip, ".dv-th", (add) => { const base = add ? [...this.picked] : []; return (hit) => { this.picked = new Set([...base, ...this.list.filter((e) => hit(this.cells.get(e.path)!)).map((e) => e.path)]); if (this.entry) this.picked.add(this.entry.path); this.paint(); this.drawPanel(); }; });
    const bars = new ResizeObserver(() => this.place()); for (const x of [this.opts, this.strip, this.panel]) bars.observe(x);
    root.addEventListener("looks-page", () => this.place());
    document.addEventListener("keydown", (e) => {
      if (!this.visible || this.looks.kind !== "photo" || document.querySelector(".backdrop, .ctx") || isTyping(e.target as HTMLElement) || (e.target as HTMLElement).tagName === "SELECT") return;
      if (this.key(e)) { e.preventDefault(); e.stopPropagation(); }
    });
    if (!isTauri) (window as unknown as { __looks: LooksPage }).__looks = this;
  }

  /** Pour le deuxième écran : le rendu en direct, ou l'aperçu tant que la photo s'ouvre. */
  regard(): Regard {
    const montage = this.looks.kind === "montage", l = this.entry ? [this.entry] : [];
    return { cur: this.entry, sel: this.targets(), liste: this.list, montage, direct: montage || !this.root.classList.contains("lk-wait"),
      aller: (p) => { const e = this.list.find((x) => x.path === p); if (e && e !== this.entry && !montage) { this.picked = new Set([p]); this.open(e); } }, noter: (n) => { void this.host?.rate(l, n); l.forEach((e) => (e.rating = n)); this.paint(); }, colorer: (c) => { void this.host?.label(l, c); l.forEach((e) => (e.label = c)); this.paint(); } };
  }
  get busy() { return this.working || this.looks.busy; }

  // ---------- venir d'un autre onglet, y retourner ----------

  /** Montre ce que l'autre onglet a sous les yeux : sa photo courante, sa liste, ses photos choisies. */
  show(host: LookHost) {
    this.visible = true; const { list, cur, sel } = host.now(), l = list.filter(canLook);
    // Rien à montrer là-bas : on garde les photos déjà ouvertes ici.
    if (l.length || !this.list.length) {
      this.host = host; this.list = l; const want = l.find((e) => e.path === cur) ?? l.find((e) => sel.includes(e.path)) ?? l[0] ?? null;
      this.picked = new Set(want ? [want.path, ...(sel.includes(want.path) ? l.filter((e) => sel.includes(e.path)).map((e) => e.path) : [])] : []);
      this.fill(); this.looks.show(); if (this.looks.kind !== "photo") { this.entry = want; this.rec = null; this.paint(); this.drawTools(); return; }
      if (want && (want.path !== this.entry?.path || want.mtime !== this.entry.mtime)) return this.open(want);
      this.entry = want;
    } else this.looks.show();
    if (this.entry) return this.toLook();
    this.root.classList.add("lk-wait"); this.drawTools(); this.drawPanel();
    this.stage.replaceChildren(h("div.dv-empty", h("p.strong", "Aucune photo à montrer"), h("p.muted", "Dans Trier ou dans la Bibliothèque, ouvrez un dossier de photos ou de vidéos, puis appuyez sur D."), h("button.primary.si", { onclick: () => this.host?.back("") }, "Choisir une photo")));
  }
  hide() { if (!this.visible) return; this.visible = false; closeMenu(); this.looks.hide(); if (this.entry) this.host?.point(this.entry.path); }

  // ---------- ouvrir ----------

  private get index() { return this.list.findIndex((e) => e.path === this.entry?.path); }
  private open(e: LookItem) {
    this.entry = e; this.rec = null; if (!this.picked.has(e.path)) this.picked = new Set([e.path]); this.edge = this.index;
    this.paint(); this.cells.get(e.path)?.scrollIntoView({ block: "nearest", inline: "nearest" }); this.toLook();
  }
  private setWait(t: string) { this.wait.replaceChildren(...(t ? [h("span.dv-spin"), t] : [])); this.wait.classList.toggle("on", !!t); }

  /** La photo telle que Looks l'ouvre : le fichier lui-même, ou pour un RAW sa copie de travail (TIFF 16 bits), refaite seulement si le fichier a changé. */
  private async forLook(e: LookItem): Promise<LookPhoto> {
    const pr = await api.projectOf(e.path).catch(() => null), home = slash(pr ? await api.deliveryFolder(pr[0]) : dirname(e.path)), had = lookMap()[e.path];
    // Look posé avec une version d'avant (0.1.48 et moins) : il est repris.
    const alt = had?.file || slash((JSON.parse(localStorage.getItem("s8.versLooks") ?? "{}") as Record<string, { file: string }>)[e.path]?.file ?? "");
    const src = slash(dirname(e.path)), turned = e.kind === "video" ? 0 : await looksTurned(e.path);
    if (forLooks(e.path) && !turned) return { path: slash(e.path), alt, src, home, project: !!pr, fresh: false, lm: e.mtime };
    const key = keyOf(e, turned), now = had?.file ? await looksStamp(had.file) : null;
    if (had && now !== null && had.key === key) return { path: had.file, alt: slash(e.path), src, home, project: !!pr, fresh: false };
    const [file, note] = await looksCopy(e.path, had && now !== null ? [had.file, now] : null); if (note) toast(note, "info", 7000);
    keepLook(e.path, { ...had, file, key }); return { path: file, alt: alt && alt !== file ? alt : slash(e.path), src, home, project: !!pr, fresh: true };
  }
  /** Amène la photo ouverte dans Looks. En attendant, son aperçu reste à l'écran. */
  private async toLook(): Promise<void> {
    const turn = ++this.turn, e = this.entry; if (!e) return; const now = () => turn === this.turn && this.visible && !this.monte; // le montage demandé entre-temps passe avant la photo
    this.root.classList.add("lk-wait"); this.drawTools(); this.drawPanel();
    this.stage.replaceChildren(h("img.lk-pic", { src: fileUrl(e.kind === "video" ? "thumb" : "preview", e.path, e.mtime), alt: "", onerror: (ev: Event) => (ev.target as HTMLElement).remove() }), this.wait); this.setWait("Ouverture…");
    if (this.working) return; // la demande en cours reprendra avec cette photo
    this.working = true;
    try {
      const o = await this.forLook(e);
      if (now()) { const said = this.looks.ask("toast.n||0"), ok = await this.looks.photo(o); if (now()) { if (!ok) throw new Error((this.looks.ask("toast.n||0") !== said && String(this.looks.ask("$('#toast').textContent") ?? "").trim()) || "fichier illisible ou disque débranché."); this.rec = { path: e.path, file: o.path, home: o.home, project: o.project }; this.root.classList.remove("lk-wait"); if (this.looks.kind === "photo" && !document.querySelector(".backdrop, .ctx")) this.looks.focus(); } }
    } catch (err) { if (now()) toast("Looks n'a pas pu ouvrir ce fichier : " + why(err), "err", 9000); }
    finally { this.working = false; }
    if (turn !== this.turn) return this.toLook(); this.setWait(""); this.drawTools(); this.drawPanel();
  }

  // ---------- bande de photos ----------

  private fill() {
    this.cells = new Map(this.list.map((e) => {
      const img = h("img", { loading: "lazy", src: fileUrl("thumb", e.path, e.mtime), alt: e.name, draggable: false }) as HTMLImageElement;
      if (e.kind === "video") img.onerror = async () => { img.onerror = null; if (await makeVideoThumb(e as Entry)) img.src = fileUrl("thumb", e.path, Date.now()); };
      return [e.path, h("button.dv-th", { title: e.name, "data-path": e.path, onclick: (ev: MouseEvent) => { if (!macRightClick(ev)) this.pick(e, ev); }, oncontextmenu: (ev: MouseEvent) => this.menu(e, ev) },
        img, e.kind === "video" ? h("i.lk-play", "▶") : null, h("span.lk-marks"), h("span", e.name))];
    }));
    this.strip.replaceChildren(...this.cells.values()); this.paint(); const c = this.entry && this.cells.get(this.entry.path); c?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  private paint() {
    for (const e of this.list) {
      const c = this.cells.get(e.path)!; c.className = "dv-th" + (e.path === this.entry?.path ? " cur" : "") + (this.picked.has(e.path) ? " sel" : "") + (e.rating < 0 ? " rejected" : "");
      c.querySelector(".lk-marks")!.replaceChildren(...(e.label ? [h("span.dot." + e.label)] : []), ...(e.rating > 0 ? [h("span.stars", "★".repeat(e.rating))] : []), ...(hasLook(e.path) ? [h("span.lookb", { title: "Enregistrée avec un look" }, "Look")] : []));
    }
  }
  private pick(e: LookItem, ev: MouseEvent) {
    if (ev.metaKey || ev.ctrlKey) { if (this.picked.has(e.path) && e !== this.entry) this.picked.delete(e.path); else this.picked.add(e.path); }
    else if (ev.shiftKey) return this.upTo(this.list.indexOf(e));
    else { this.picked = new Set([e.path]); if (e.path !== this.entry?.path) return this.open(e); }
    this.paint(); this.drawPanel();
  }
  /** Maj : de la photo ouverte jusqu'à celle-ci. */
  private upTo(j: number) { const i = Math.max(0, this.index); this.edge = j; this.picked = new Set(this.list.slice(Math.min(i, j), Math.max(i, j) + 1).map((x) => x.path)); this.paint(); this.drawPanel(); this.cells.get(this.list[j].path)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  private targets() { return this.list.filter((e) => this.picked.has(e.path)); }
  private menu(e: LookItem, ev: MouseEvent) {
    if (!this.picked.has(e.path)) { this.picked = new Set([e.path]); if (e !== this.entry) this.open(e); }
    const l = this.targets(), n = l.length, photos = l.filter((x) => x.kind !== "video"), go = (to: string) => { this.hide(); window.dispatchEvent(new CustomEvent("planche:reveal", { detail: { to, path: e.path } })); };
    const items: (MenuItem | null)[] = [
      { row: h("div.ctx-meta", ...[1, 2, 3, 4, 5].map((k) => h("button.star", { title: `${k} étoile(s)`, onclick: () => { closeMenu(); this.rate(k); } }, "★")), h("span.grow"), ...COLORS.map((c) => h("button.dotbtn", { title: settings.labels[c].name, onclick: () => { closeMenu(); this.label(c); } }, h("span.dot." + c)))) },
      { label: l.every((x) => x.rating < 0) ? "Ne plus rejeter" : "Rejeter", key: "X", action: () => this.reject() }, "-",
      photos.length ? { label: "Mettre dans Sélection", key: "S", action: () => this.toSelection() } : null,
      photos.length ? { label: n > 1 ? "Livrer ces photos au client…" : "Livrer cette photo au client…", action: () => void this.deliver(photos) } : null,
      photos.length ? "-" : null,
      { label: "Voir dans Trier", action: () => go("trier") }, { label: "Voir dans la Bibliothèque", action: () => go("bibliotheque") },
      { label: navigator.userAgent.includes("Windows") ? "Afficher dans l'Explorateur" : "Afficher dans le Finder", action: () => reveal(e.path) },
    ]; contextMenu(ev, items.filter((x): x is MenuItem => !!x));
  }
  /** La version avec look quand elle est enregistrée, sinon la photo elle-même. */
  private async deliver(l: LookItem[]) {
    const all = lookMap(), out: string[] = []; for (const e of l) { const o = all[e.path]?.out; out.push(o && (await looksExists(o).catch(() => false)) ? o : e.path); }
    void openAlbum(dirname(out[0]), out);
  }

  // ---------- étoiles, couleurs, sélection ----------

  private rate(n: number) { const l = this.targets(); void this.host?.rate(l, n); l.forEach((e) => (e.rating = n)); this.paint(); }
  private reject() { this.rate(this.targets().every((e) => e.rating < 0) ? 0 : -1); }
  private label(c: Color) { const l = this.targets(), to = l.every((e) => e.label === c) ? null : c; void this.host?.label(l, to); l.forEach((e) => (e.label = to)); this.paint(); }
  private toSelection() { const chosen = this.targets().filter((e) => e.kind !== "video").map((e) => e.path); if (chosen.length) void putInSelection({ chosen, starred: [] }); else toast("La sélection, c'est pour les photos."); }

  // ---------- barres ----------

  private place() { this.looks.place(this.opts.offsetHeight, this.strip.offsetHeight, this.panel.offsetHeight); }
  /** Rien tant que la photo arrive : les boutons agiraient encore sur la précédente. */
  private state() { return this.root.classList.contains("lk-wait") ? null : this.looks.state(); }
  get monte() { return this.looks.kind === "montage"; }
  /** « Annuler » de la barre d'aide : photo ou montage. */
  annuler() { this.looks.ask("$('#bUndo').click()"); }
  async montage(on: boolean) {
    if (on) await this.looks.montage(this.targets().filter((e) => e.kind === "video").map((e) => e.path)); else { await this.looks.setKind("photo"); if (this.entry) void this.toLook(); }
    this.drawTools();
  }
  private drawTools() {
    const l = this.looks, s = this.state(), mt = l.kind === "montage", tool = (name: string, tip: string, on: boolean, icon: string, go: () => void, off = false) => h("button.dv-tool" + (on ? ".on" : ""), { title: tip, "aria-label": name, disabled: off, onclick: go }, svg(icon), h("span", name));
    const mod = (id: string) => () => { montrer("looks.d"); l.ask(`modOpen('${id}')`); }, no = mt || !s;
    window.dispatchEvent(new Event("planche:aide"));
    // Au montage, en affichage simple, les outils de photo éteints ne sont pas montrés.
    this.bar.classList.toggle("mt", mt);
    this.bar.replaceChildren(
      tool("Photo", mt ? "Quitter le montage" : "La photo ouverte", !mt && !s?.split, HAND, () => { if (mt) void this.montage(false); else if (s?.split) l.ask("$('#bSplit').click()"); }, !this.entry),
      tool("Comparer", "Rideau avant / après", !mt && !!s?.split, `<rect x="3.500" y="4.500" width="17" height="15" rx="1.500"/><path d="M12 2.500v19M6 12h3m6 0h3"/>`, () => l.ask("$('#bSplit').click()"), no),
      tool("Référence", "Copier le rendu d'une autre photo", false, `<rect x="3" y="6" width="13" height="13" rx="1.500"/><path d="M8 6V4.500A1.500 1.500 0 0 1 9.500 3h10A1.500 1.500 0 0 1 21 4.500v10a1.500 1.500 0 0 1-1.500 1.500H16"/>`, mod("ref"), no),
      tool("Protéger", "Garder une zone nette et sans effet", false, `<circle cx="12" cy="12" r="8.500" stroke-dasharray="2.500 2.500"/><circle cx="12" cy="10" r="2.500"/><path d="M7.500 16.500c1-2.500 8-2.500 9 0"/>`, mod("zone"), no),
      h("div.dv-sep"),
      tool("Montage", "Assembler plusieurs vidéos", mt, `<path d="M3 8h18M3 16h18M3 4.500h18v15H3zM9 8v8M15 8v8"/>`, () => void this.montage(true)));
    this.opts.replaceChildren(this.host ? h("button.small", { title: `Revenir à cette photo dans ${this.host.name} (Échap)`, onclick: () => this.leave() }, "‹ " + this.host.name) : "", this.entry ? h("span.strong.dv-name", this.entry.name) : "", h("div.grow"), h("span.muted.small", s?.info ?? ""),
      h("button.small.av", { "data-g": "Taille de l'image", title: "Ajuster à la fenêtre (F)", disabled: !s, onclick: () => l.ask("view.mode='100';toggleZoom()") }, "Ajuster"), h("button.small.av", { "data-nom": "100 % : taille réelle", title: "Taille réelle (Z)", disabled: !s, onclick: () => l.ask("view.mode='fit';toggleZoom()") }, "100 %"),
      h("button.small" + (s?.before ? ".primary" : ""), { title: "Voir sans le look (Y)", disabled: !s, onclick: () => l.ask("setBefore(!view.before)") }, "Avant"),
      h("button.small.co", { title: "Annuler (Cmd/Ctrl + Z)", disabled: !s?.undo, onclick: () => l.ask("histGo(-1)") }, "↶ Annuler"), h("button.small.av", { "data-g": "Revenir en arrière", title: "Rétablir (Cmd/Ctrl + Maj + Z)", disabled: !s?.redo, onclick: () => l.ask("histGo(1)") }, "↷ Rétablir"), boutonPlus(undefined, ".small.si"));
  }
  private leave() { if (this.entry) this.host?.back(this.entry.path); }
  private drawPanel() {
    const l = this.looks, s = this.state(), n = this.picked.size, video = this.entry?.kind === "video", photos = this.targets().filter((e) => e.kind !== "video").length;
    this.panel.replaceChildren(this.hist, h("div.dv-actions", h("button.small", { title: "Copier le look (Cmd/Ctrl + C)", disabled: !s, onclick: () => l.ask("copySet()") }, "Copier"),
      h("button.small", { title: "Coller le look sur les photos choisies en bas (Cmd/Ctrl + V)", disabled: !s?.paste, onclick: () => void this.paste() }, n > 1 ? `Coller sur ${n}` : "Coller"),
      h("button.small", { title: "Enlever le look", disabled: !s, onclick: () => l.ask("$('#bReset').click()") }, "↺"), h("div.grow"),
      h("button.small", { title: "JPEG prêts à partir : taille, filigrane, dossier du mois (Cmd/Ctrl + E)", disabled: !s, onclick: () => void this.exportBox() }, "Exporter…")),
      h("div.dv-actions.dv-save", video ? h("button.primary", { title: "Enregistre la vidéo avec son look", disabled: !s, onclick: () => void this.exportBox() }, "Enregistrer la vidéo…")
        : h("button.primary", { title: "Enregistre avec le look, à côté de vos photos retouchées (Cmd/Ctrl + S)", disabled: !s, onclick: () => void this.save() }, photos > 1 ? `Enregistrer les ${photos} photos` : "Enregistrer la photo")));
    this.place();
  }
  /** Touches de Looks ; les autres vont à la page de Studio 8. */
  private key(e: KeyboardEvent): boolean {
    const l = this.looks, mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), here = !!this.state(), slide = (e.target as HTMLInputElement).type === "range", mine = e.target instanceof Node && e.target.ownerDocument === document;
    if (isSelectAll(e)) { this.picked = new Set(this.list.map((x) => x.path)); this.paint(); this.drawPanel(); return true; }
    if (mod) {
      if (!here) return false; if (k === "e") void this.exportBox(); else if (k === "v") void this.paste(); else if (k === "s") void this.save();
      else if (mine && k === "z") l.ask(`histGo(${e.shiftKey ? 1 : -1})`); else if (mine && k === "c") l.ask("copySet()"); else return false;
      return true;
    }
    if (e.altKey) return false;
    if (k === "delete" || k === "backspace") return true; // la page viserait ses propres photos cochées
    if ((k === "arrowright" || k === "arrowleft") && !slide && e.shiftKey && this.list.length) { this.upTo(Math.max(0, Math.min(this.list.length - 1, (this.picked.size > 1 ? this.edge : this.index) + (k === "arrowright" ? 1 : -1)))); return true; }
    if ((k === "arrowright" || k === "arrowleft") && !slide && !e.shiftKey) { const n = this.list[this.index + (k === "arrowright" ? 1 : -1)]; if (n) { this.picked = new Set([n.path]); this.open(n); } return true; }
    // e.code : les chiffres marchent sans Maj sur un clavier AZERTY.
    const d = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
    if (d && +d <= 5) { this.rate(+d); return true; } const c = KEYS[d ?? k]; if (c) { this.label(c); return true; }
    if (k === "x") { this.reject(); return true; } if (k === "s") { this.toSelection(); return true; }
    if (k === "escape" && (mine || l.ask("!document.body.classList.contains('big')&&!brush.mod&&!pickZone&&!pickWB&&!(window.modPage&&modPage())"))) { this.leave(); return true; }
    if (!here) return false; if (k === "y") l.ask("setBefore(!view.before)"); else if (k === "f") l.ask("view.mode='100';toggleZoom()"); else if (mine && k === "z") l.ask("toggleZoom()"); else if (mine && k === " ") l.ask("cur&&cur.video&&playPause()"); else return false;
    return true;
  }

  // ---------- histogramme ----------

  private lookHist(c: HTMLCanvasElement, r: { x: number; y: number; dw: number; dh: number }) {
    clearTimeout(this.histTimer); this.histTimer = window.setTimeout(() => {
      if (!this.visible || this.root.classList.contains("lk-wait")) return; const X = Math.max(0, r.x), Y = Math.max(0, r.y), w = Math.min(c.width, r.x + r.dw) - X, hh = Math.min(c.height, r.y + r.dh) - Y; if (w < 2 || hh < 2) return;
      const k = document.createElement("canvas"); k.width = 320; k.height = Math.max(1, Math.round((320 * hh) / w)); const g = k.getContext("2d", { willReadFrequently: true })!; g.drawImage(c, X, Y, w, hh, 0, 0, k.width, k.height); this.plot(g.getImageData(0, 0, k.width, k.height).data);
    }, 150);
  }
  private plot(px: Uint8ClampedArray) {
    const b = [new Float32Array(256), new Float32Array(256), new Float32Array(256)]; for (let i = 0; i < px.length; i += 4) if (px[i + 3]) for (let c = 0; c < 3; c++) b[c][px[i + c]]++;
    const x = this.hist.getContext("2d")!, W = 256, H = 72, top = Math.max(1, ...b.map((q) => [...q.subarray(3, 252)].sort((a, c) => c - a)[4])); x.clearRect(0, 0, W, H); x.globalCompositeOperation = "lighter";
    ["#c23b3b", "#3c9a45", "#3f6fd0"].forEach((col, c) => { x.fillStyle = col; x.beginPath(); x.moveTo(0, H); for (let i = 0; i < 256; i++) x.lineTo(i, H - Math.min(1, b[c][i] / top) ** 0.6 * (H - 4)); x.lineTo(W, H); x.fill(); }); x.globalCompositeOperation = "source-over";
  }

  // ---------- coller, exporter, enregistrer ----------

  private paste() { return this.withAll(() => this.looks.paste()); }
  private exportBox() {
    if (this.entry?.kind === "video") { if (this.rec && !this.working) this.looks.exportBox(false, true); return; }
    if (!this.rec || this.working) return; const { rec, looks } = this, list = this.photosOf(), jpg = { q: 0, b: Promise.resolve(new Uint8Array()) };
    // Un seul calcul à la fois, et le même pour l'aperçu et pour le fichier.
    const render = (q: number) => { if (jpg.q !== q) Object.assign(jpg, { q, b: jpg.b.catch(() => {}).then(() => looks.jpeg(q)) }); return jpg.b.catch((e) => { jpg.q = 0; throw e; }); };
    openLookExport({ n: list.length, photo: rec.path, home: rec.home, project: !!rec.project, render, other: () => void this.withAll((n) => looks.exportBox(n > 1)), go: async ({ dir: to, sub, ...o }) => {
      let last = "", dir = ""; const n = await this.each(list, "Export", async (r) => { dir = to || (sub ? join(dirname(r.path), sub) : dirname(r.path)); const b = await (r === rec ? render : (q: number) => looks.jpeg(q))(lookQuality(o)); last = await looksPut(b, { ...o, dir, name: r.path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "") + ".jpg" }); return true; });
      if (n) { noteExport(dir, dir.split(/[\\/]/).pop()!, n); window.dispatchEvent(new Event("planche:fs-changed")); toast(exportedWords(n, dir), "ok", 7000, { label: "Afficher", run: () => void reveal(last) }); }
    } });
  }
  /** Plusieurs photos choisies en bas : les autres sont préparées aussi, puis « Coller » ou « Exporter » porte sur toutes. */
  private async withAll(then: (n: number) => void) {
    const others = this.targets().filter((e) => e !== this.entry), rec = this.rec; if (!rec || this.working) return;
    if (!others.length) { this.looks.check([]); then(1); return; }
    const files = [rec.file], fails: string[] = [], turn = this.turn; this.working = true;
    try { for (const [i, e] of others.entries()) { if (turn !== this.turn) break; this.tell(`Photo ${i + 1} sur ${others.length}…`); try { const o = await this.forLook(e); await this.looks.photo({ ...o, quiet: true }); files.push(o.path); } catch (err) { fails.push(`« ${e.name} » : ${why(err)}`); } } }
    finally { this.working = false; this.tell(""); }
    if (turn !== this.turn) { void this.toLook(); return; }
    if (fails.length) toast("Laissées de côté : " + fails.slice(0, 3).join(" · "), "err", 9000);
    this.looks.check(files); then(files.length);
  }
  private tell(t: string) { if (t && !this.wait.isConnected) this.stage.append(this.wait); this.setWait(t); this.root.classList.toggle("lk-tell", !!t); }
  /** La photo ouverte, puis les autres photos choisies en bas. */
  private photosOf() { const cur = this.entry!; return [cur, ...this.targets().filter((e) => e.kind !== "video" && e !== cur)]; }
  /** Ouvre tour à tour ces photos dans Looks pour `job` ; rend le nombre de réussies. */
  private async each(list: LookItem[], word: string, job: (r: NonNullable<LooksPage["rec"]>) => Promise<unknown>): Promise<number> {
    const turn = this.turn, first = this.rec!, fails: string[] = []; let n = 0; this.working = true;
    try {
      for (const [i, e] of list.entries()) {
        if (turn !== this.turn) break; if (list.length > 1) this.tell(`${word} ${i + 1} sur ${list.length}…`);
        try { let r = first; if (e.path !== first.path) { const o = await this.forLook(e); if (!(await this.looks.photo(o))) throw new Error("fichier illisible"); r = { path: e.path, file: o.path, home: o.home }; } if (await job(r)) n++; } catch (err) { fails.push(`« ${e.name} » : ${why(err)}`); }
      }
    } finally { this.working = false; this.tell(""); }
    if (fails.length) toast("Laissées de côté : " + fails.slice(0, 3).join(" · "), "err", 9000);
    if (list.length > 1 || turn !== this.turn) void this.toLook();
    return n;
  }
  /** « Enregistrer » : chaque photo choisie et son look, avec les photos retouchées. */
  private async save() {
    if (!this.rec || this.working) return; if (this.entry?.kind === "video") { void this.exportBox(); return; }
    let last = "", home = ""; const n = await this.each(this.photosOf(), "Enregistrement", async (r) => { const out = await this.saveOne(r); if (out) { last = out; home = r.home; } return out; });
    if (n) { noteExport(home, home.split("/").pop()!, n); this.paint(); window.dispatchEvent(new Event("planche:fs-changed")); toast(n > 1 ? `${n} photos enregistrées avec leur look, dans « ${home.split("/").pop()} ».` : `Enregistrée avec son look : ${last.split("/").pop()}, dans « ${home.split("/").pop()} ».`, "ok", 7000, { label: "Afficher", run: () => void reveal(last) }); }
  }
  /** On ne réécrit que notre propre fichier, resté tel quel. */
  private async saveOne(r: { path: string; file: string; home: string }): Promise<string> {
    const had = lookMap()[r.path], ext = /\.jpe?g$/i.test(r.file) ? "jpg" : "tif", stem = r.path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, ""); let out = "";
    if (had?.out && had.out.startsWith(r.home + "/") && had.out.endsWith(ext) && (await looksStamp(had.out)) === had.ot) out = had.out;
    else { await looksMkdir(r.home); for (let i = 1; !out; i++) { const p = `${r.home}/${stem}${i > 1 ? ` (${i})` : ""}.${ext}`; if (!(await looksExists(p))) out = p; } }
    if (!(await this.looks.save(out))) return ""; keepLook(r.path, { file: had?.file ?? "", key: had?.key ?? "", out, ot: (await looksStamp(out)) ?? 0 }); return out;
  }
}
