// Écran « Shooting » : on déclenche depuis Sixtine Studio 8 (appareil branché par câble USB)
// ou depuis le logiciel de la marque (dossier surveillé). Chaque photo est rangée aussitôt dans
// le dossier du projet et affichée en grand. Ici on ne fait que capturer, regarder et noter :
// pas de retouche.
import { api, basename, CameraInfo, CamSetting, Category, Color, fileUrl, isTauri, isFullscreen, listen, pickFolder, reveal, setFullscreen, TetherDownload, TetherPreview, TetherShot, TetherStatus } from "./api";
import { whoKnown } from "./people";
import { rolePicker, roleLabel } from "./settings-view";
import { app, CATEGORY_ICON, CATEGORY_LABEL, defaultDeadline, fmtSize, personLabel, personPlaceholder, h, isSelectAll, lasso, macRightClick, plural, progressBar, saveSettings, settings, shootFolderPath, shotNames, shotPattern, rawSubdir, stars, toast, ymd } from "./ui";

const field = (label: string, ...c: (Node | string | null)[]) => h("label.field", h("span", label), ...c);
type Mode = "camera" | "folder";
type Target = "new" | "existing";
interface Meta { rating: number; label: Color | null }

const STRIP_MAX = 400;
const KEY_COLOR: Record<string, Color> = { "6": "red", "7": "yellow", "8": "green", "9": "blue" };
const COLOR_NAME: Record<Color, string> = { red: "rouge", yellow: "jaune", green: "vert", blue: "bleu", purple: "violet" };
/** Sur Windows, gphoto2 ne pilote pas l'appareil : on déclenche sur l'appareil, l'app range. */
const WIN = navigator.userAgent.includes("Windows");

export class Studio {
  root: HTMLElement;
  mode: Mode;
  target: Target = "new";
  category: Category = "client";
  name = "";
  client = "";
  deliverCount: number | null = null;
  drive = "";
  existing = "";
  running = false;
  /** Mode de la séance en cours (le choix de la source peut changer ensuite). */
  runMode: Mode = "camera";
  dest = "";
  projectDir = "";
  /** Photos reçues, la plus récente en premier. */
  shots: TetherShot[] = [];
  current: TetherShot | null = null;
  meta = new Map<string, Meta>();
  info: CameraInfo | null = null;
  checking = false;
  startedAt = 0;
  status: TetherStatus | null = null;
  camSettings: CamSetting[] = [];
  liveOn = false;
  downloading = false;
  /** Récupération annulée par l'utilisateur (pas d'erreur affichée). */
  dlCancelled = false;
  /** Dernier projet préparé (nouveau projet) : une séance à cheval sur minuit, puis la récupération
   *  de la carte, restent dans le même dossier tant que le projet (disque, type, nom, personne) ne
   *  change pas (12 h au plus). */
  prepared: { key: string; date: string; at: number } | null = null;
  dlBar: ReturnType<typeof progressBar> | null = null;
  settingsTimer = 0;
  frameAt = 0;
  /** Éclaircissement de la visée quand l'appareil envoie une image trop sombre (flash). */
  boost = 1;
  liveMsg = "";
  liveTimer = 0;
  /** Démarrage ou arrêt en cours : pas de double clic, pas de message en double. */
  starting = false;
  stopping = false;
  settingsBusy = false;
  /** Chargement de l'aperçu net de la photo affichée (un seul à la fois). */
  bigLoader: HTMLImageElement | null = null;
  bigTimer = 0;
  warmTimer = 0;

  live = h("section.st-live");
  setup = h("aside.st-setup");
  // Écran de séance : éléments gardés d'un affichage à l'autre (rafale à 10 photos/s sans tout refaire).
  bar = h("div.st-bar");
  photo = h("img.st-photo", { alt: "" }) as HTMLImageElement;
  feed = h("img.st-feed", { alt: "Visée en direct" }) as HTMLImageElement;
  badge = h("div.st-badge");
  waiting = h("div.st-wait.muted");
  /** Vue « Comparer » : la photo gardée comme référence, à côté de la plus récente ou de la visée. */
  refPhoto = h("img.st-refimg", { alt: "" }) as HTMLImageElement;
  refBox = h("div.st-cell.st-ref", this.refPhoto, h("div.st-tag", "Référence"));
  stage = h("div.st-stage", this.refBox, h("div.st-cell", this.photo, this.feed, this.badge, this.waiting));
  info2 = h("div.st-meta");
  ctrl = h("div.st-ctrl");
  strip = h("div.st-strip");
  body = h("div.st-body", this.stage, this.strip);
  tools = h("div.st-tools");
  /** Réglages du shooting (colonne de gauche) : repliés pendant la séance pour laisser la place aux photos. */
  panel = true;
  full = false;
  fullAt = 0;
  awakeTimer = 0;
  ref: TetherShot | null = null;
  shootBtn = h("button.primary.st-shoot", { title: "Déclencher (barre d'espace)", onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); this.trigger(); } }, "◉ Déclencher") as HTMLButtonElement;
  liveBtn = h("button.st-livebtn", { onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); this.toggleLive(); } }) as HTMLButtonElement;
  sets = h("div.st-sets");
  ctrlBuilt = false;
  thumbs = new Map<string, HTMLElement>();
  built = false;
  photoFor = "";
  frameQueued = false;
  pendingThumbs: TetherShot[] = [];

  constructor(root: HTMLElement) {
    lasso(this.strip, ".st-th", (add) => { const base = add ? [...this.picked] : []; return (hit) => this.setPicked([...base, ...this.shots.filter((x) => { const el = this.thumbs.get(x.path); return !!el && hit(el); }).map((x) => x.path)]); });
    this.root = root;
    this.mode = settings.tether.mode;
    const box = h("div.studio", this.setup, this.live);
    root.append(box);
    // Écran horizontal ou vertical : la page se range toute seule, même quand on tourne l'écran ou réduit la fenêtre.
    new ResizeObserver(() => { if (root.clientHeight) { box.classList.toggle("tall", root.clientWidth < root.clientHeight * 1.05); this.layout(); } }).observe(root);
    // Sortie du plein écran par le système (bouton vert, menu) : on remet la page normale.
    const sync = () => { if (this.full && Date.now() - this.fullAt > 2000) void isFullscreen().then((on) => { if (!on) this.setFull(false); }).catch(() => {}); };
    window.addEventListener("resize", sync); document.addEventListener("fullscreenchange", sync);
    this.live.addEventListener("mousemove", () => this.wake());
    this.strip.addEventListener("dblclick", () => this.setView("photo"));
    listen<TetherShot>("tether-shot", (s) => this.onShot(s));
    listen<string>("tether-error", (e) => { if (e.startsWith("Visée en direct arrêtée")) { this.liveOn = false; this.feed.removeAttribute("src"); this.renderLive(); } toast(e, "err", 8000); });
    listen<TetherStatus>("tether-status", (s) => this.onStatus(s));
    listen<TetherPreview>("tether-preview", (p) => this.onFrame(p));
    listen<TetherDownload>("tether-download", (p) => this.dlBar?.set(p.done, p.total, p.name));
    document.addEventListener("keydown", (e) => this.onKey(e));
    // Fenêtre cachée ou réduite : personne ne regarde la visée.
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.hide(); });
    app.onChange(() => { if (!this.running) this.renderSetup(); });
    this.render();
  }

  show() {
    if (this.mode === "camera" && !this.info && !this.checking) this.detect();
  }

  /** On quitte l'écran (autre onglet, « Trier », fenêtre cachée) : la visée s'arrête
   *  (l'appareil ne capture plus d'aperçus pour rien, le capteur et la batterie se reposent). */
  hide() {
    if (this.liveOn) this.toggleLive(false);
    if (this.full && !document.hidden) this.setFull(false);
  }

  // ---------- plan de travail ----------

  setView(v: typeof settings.shootView.view) {
    if (v === "comparer" && !this.ref) this.ref = this.current;
    settings.shootView.view = v; saveSettings(); this.renderLive();
  }

  /** Vue, place de la bande et taille des vignettes. */
  layout() {
    const v = settings.shootView, tall = !!this.root.querySelector(".studio.tall");
    this.live.dataset.view = v.view;
    this.live.dataset.strip = v.strip === "auto" ? (tall ? "bas" : "droite") : v.strip;
    this.live.style.setProperty("--th", (v.view === "grille" ? v.grid : v.th) + "px");
    this.root.firstElementChild!.classList.toggle("no-panel", !this.panel && (this.running || this.shots.length > 0));
  }

  setFull(on: boolean) {
    if (on && !this.built) return;
    this.full = on; this.fullAt = Date.now();
    document.body.classList.toggle("st-full", on);
    this.paintTools(); this.wake();
    setFullscreen(on).catch(() => {});
  }

  /** En plein écran, les boutons apparaissent quand la souris bouge, puis s'effacent. */
  wake() {
    this.live.classList.add("awake");
    clearTimeout(this.awakeTimer);
    this.awakeTimer = window.setTimeout(() => this.live.classList.remove("awake"), 2500);
  }

  paintTools() {
    // Refait seulement s'il change : en rafale, le curseur de taille ne doit pas s'échapper de la souris.
    const key = [settings.shootView.view, settings.shootView.strip, this.full, this.panel].join();
    if (this.tools.dataset.key === key) return;
    this.tools.dataset.key = key;
    const v = settings.shootView, th = v.view === "grille" ? "grid" : "th";
    const btn = (id: typeof v.view, label: string, tip: string) => h("button" + (v.view === id ? ".on" : ""), { title: tip, onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); this.setView(id); } }, label);
    this.tools.replaceChildren(
      h("div.seg", btn("photo", "Photo", "Une photo en grand (touche E)"), btn("grille", "Grille", "Toutes les photos de la séance (touche G)"), btn("comparer", "Comparer", "Une photo de référence à côté de la dernière photo ou de la visée (touche C)")),
      v.view === "comparer" ? h("button.small", { title: "La photo affichée devient la référence (touche R)", onclick: () => this.keepRef() }, "Garder comme référence") : null,
      v.view === "grille" || this.full ? null : h("select.st-pos", { title: "Place de la bande de photos", onchange: (e: Event) => { const el = e.target as HTMLSelectElement; v.strip = el.value as typeof v.strip; el.blur(); saveSettings(); this.layout(); this.paintTools(); this.markOn(); } },
        ...([["auto", "Bande : automatique"], ["bas", "Bande en bas"], ["droite", "Bande à droite"], ["gauche", "Bande à gauche"], ["cachee", "Bande cachée"]] as const).map(([k, l]) => h("option", { value: k, selected: v.strip === k }, l))),
      this.full && v.view !== "grille" ? null : h("input.st-size", { type: "range", min: 50, max: v.view === "grille" ? 320 : 220, value: v[th], title: "Taille des vignettes", oninput: (e: Event) => { v[th] = +(e.target as HTMLInputElement).value; this.layout(); }, onchange: (e: Event) => { (e.target as HTMLElement).blur(); saveSettings(); } }),
      this.full ? null : h("button.small" + (this.panel ? ".on" : ""), { title: "Afficher ou cacher la colonne des réglages du shooting", onclick: () => { this.panel = !this.panel; this.paintTools(); this.layout(); } }, this.panel ? "Cacher les réglages" : "Réglages du shooting"),
      h("button.small.st-fullbtn", { title: "Plein écran (touche F)", onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); this.setFull(!this.full); } }, this.full ? "✕ Quitter le plein écran" : "⛶ Plein écran"));
  }

  keepRef() { if (this.current) { this.ref = this.current; this.paintStage(); } }

  get visible(): boolean { return this.root.classList.contains("active"); }
  /** Appareil prêt à recevoir une commande (pas pendant une récupération de carte ni un arrêt). */
  get connected(): boolean {
    return this.running && !this.stopping && !this.downloading && this.runMode === "camera" && this.status?.state === "connecte";
  }

  async detect() {
    this.checking = true; this.renderSetup();
    try { this.info = await api.tetherInfo(); } catch (e) { this.info = { gphoto: null, cameras: [], error: String(e) }; }
    this.checking = false; this.renderSetup();
  }

  render() { this.renderSetup(); this.renderLive(); }

  // ---------- avant la séance ----------

  renderSetup() {
    const t = settings.tether;
    const dis = this.running || this.downloading;
    const seg = <T extends string>(cur: T, opts: [T, string][], set: (v: T) => void) =>
      h("div.seg", ...opts.map(([v, l]) => h("button" + (cur === v ? ".on" : ""), { disabled: dis, onclick: () => set(v) }, l)));

    // 1. La source
    let sourceBox: HTMLElement;
    if (this.mode === "camera") {
      const i = this.info;
      sourceBox = h("div.card.soft.small",
        this.checking ? h("div", "Recherche de l'appareil…")
        : !i ? h("div.muted", "Branchez l'appareil par câble USB et allumez-le.")
        : !i.gphoto ? h("div",
            h("strong", "Il manque le pilote des appareils (gphoto2)."),
            h("p", navigator.userAgent.includes("Windows")
              ? "Sur Windows, utilisez plutôt « Dossier surveillé » avec le logiciel de votre marque (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge)."
              : "Il est normalement livré avec Sixtine Studio 8 : réinstallez Sixtine Studio 8 avec l'installeur correspondant à votre Mac (Apple ou Intel)."))
        : i.cameras.length ? h("div", h("span.dot.green"), " ", h("strong", i.cameras.join(", ")), " prêt")
        : this.noCameraHelp(i),
        h("div.row", h("button.small", { disabled: dis || this.checking, onclick: () => this.detect() }, "Détecter l'appareil")),
        h("label.check", h("input", { type: "checkbox", checked: t.keepOnCard, disabled: dis, onchange: (e: Event) => { t.keepOnCard = (e.target as HTMLInputElement).checked; saveSettings(); } }), "Garder aussi les photos sur la carte de l'appareil"));
    } else {
      sourceBox = h("div",
        h("div.row", h("div.path.grow", t.watch || "Aucun dossier choisi"),
          h("button.small", { disabled: dis, onclick: async () => { const p = await pickFolder("Dossier où le logiciel de la marque enregistre les photos"); if (p) { t.watch = p; saveSettings(); this.renderSetup(); } } }, "Choisir…")),
        h("p.small.muted", "Déclenchez avec Capture One ou le logiciel de votre appareil (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge Remote…) réglé pour enregistrer dans ce dossier. Sixtine Studio 8 range chaque photo dès qu'elle est complète."));
    }

    // 2. La destination
    const balad = app.disks();
    if (!this.drive || !balad.some((v) => v.path === this.drive)) this.drive = (balad.find((v) => v.config?.name === settings.defaultDrive) ?? balad[0])?.path ?? "";
    const driveV = balad.find((v) => v.path === this.drive);
    let destBox: HTMLElement;
    if (this.target === "new") {
      const lay = driveV?.config?.layout;
      destBox = h("div",
        h("div.types.small-types", ...(["client", "evenement", "mariage", "perso"] as Category[]).map((c) => h("button.type." + c + (this.category === c ? ".on" : ""), { disabled: dis, onclick: () => { this.category = c; this.renderSetup(); } }, h("span.type-ico", CATEGORY_ICON[c]), h("span", CATEGORY_LABEL[c])))),
        this.whoField(dis),
        field("Nom du projet (libre)", h("input#st-name", { type: "text", value: this.name, disabled: dis, placeholder: this.client.trim() || "Comme le nom ci-dessus", oninput: (e: Event) => { this.name = (e.target as HTMLInputElement).value; this.refreshGo(); } })),
        field("Photos à livrer (facultatif)", h("input.num", { type: "number", min: 1, disabled: dis, placeholder: "ex. 8", value: this.deliverCount ?? "", onchange: (e: Event) => { const v = Math.round(+(e.target as HTMLInputElement).value); this.deliverCount = v > 0 ? v : null; } })),
        balad.length
          ? field("Disque", h("select", { disabled: dis, onchange: (e: Event) => { this.drive = (e.target as HTMLSelectElement).value; this.renderSetup(); } }, ...balad.map((v) => h("option", { value: v.path, selected: v.path === this.drive }, `${v.config?.name ?? v.name} · ${roleLabel(v)}`))))
          : h("div.card.err.small", "Branchez un disque, ou choisissez « Dossier existant »."),
        driveV ? rolePicker(driveV, () => this.renderSetup()) : null,
        lay ? this.placeLine(driveV!.path, driveV!.config!.name, [driveV!.config!.name, lay.photos, lay.categories.find((c) => c.key === this.category)?.folder ?? "", ...shootFolderPath(this.projDate(), this.projName(), lay, this.category), rawSubdir(lay)].filter(Boolean).join(" › ")) : null);
    } else {
      destBox = h("div",
        h("div.row", h("div.path.grow", this.existing || "Aucun dossier choisi"),
          h("button.small", { disabled: dis, onclick: async () => { const p = await pickFolder("Dossier où ranger les photos (ex. dossier Capture d'une session Capture One)"); if (p) {
            this.existing = p;
            // Dossier d'un projet déjà connu : son modèle ou son client est repris.
            const known = (await api.projectOf(p).catch(() => null))?.[1];
            if (known) { this.client = known.client || known.name; this.category = known.category; }
            this.renderSetup();
          } } }, "Choisir…")),
        h("p.small.muted", "Par exemple le dossier « Capture » d'une session Capture One."),
        this.whoField(dis));
    }

    const go = h("button#st-go.primary.big", { onclick: () => (this.running ? this.stop() : this.start()) },
      this.stopping ? "Arrêt…" : this.starting ? "Démarrage…" : this.running ? "■ Arrêter le shooting" : "● Démarrer le shooting");
    // Récupérer ce qui est déjà sur la carte de l'appareil (avec ou sans séance en cours).
    const dl = this.mode === "camera" || (this.running && this.runMode === "camera")
      ? this.downloading
        ? h("button#st-dl.big.st-dl", { title: this.running ? "Arrête la copie et le shooting (les photos déjà copiées restent dans le projet)" : "Arrête la copie (les photos déjà copiées restent dans le projet)", onclick: () => this.cancelDownload() }, this.running ? "✕ Annuler (arrête le shooting)" : "✕ Annuler la récupération")
        : h("button#st-dl.big.st-dl", { title: "Copier dans le projet les photos et vidéos restées sur la carte de l'appareil branché (celles déjà copiées sont ignorées)", onclick: () => this.download() }, "⬇ Récupérer les photos de l'appareil")
      : null;

    this.setup.replaceChildren(
      h("h2", "Shooting"),
      h("h3", "1. Source"),
      seg(this.mode, [["camera", "Appareil (câble USB)"], ["folder", "Dossier surveillé (Capture One ou logiciel de la marque)"]], (v) => { this.mode = v; t.mode = v; saveSettings(); if (v === "camera" && !this.info) this.detect(); this.renderSetup(); }),
      sourceBox,
      h("h3", "2. Où ranger les photos"),
      seg(this.target, [["new", "Nouveau projet"], ["existing", "Dossier existant"]], (v) => { this.target = v; this.renderSetup(); }),
      destBox,
      h("h3", "3. Options"),
      field("Seconde copie de sécurité (autre disque, facultatif)",
        h("div.row", h("div.path.grow", t.backup || "Aucune"),
          t.backup ? h("button.small", { disabled: dis, onclick: () => { t.backup = ""; saveSettings(); this.renderSetup(); } }, "Retirer") : null,
          h("button.small", { disabled: dis, onclick: async () => { const p = await pickFolder("Dossier de la seconde copie"); if (p) { t.backup = p; saveSettings(); this.renderSetup(); } } }, "Choisir…"))),
      h("div.st-go", go, dl),
      this.dlBar?.el ?? null,
    );
    this.refreshGo();
  }

  /** Rien de détecté : ce qu'il faut régler selon la marque. */
  noCameraHelp(i: CameraInfo): HTMLElement {
    return h("div.st-help",
      h("strong", "Aucun appareil détecté."),
      h("p", "Allumez l'appareil et branchez le câble directement sur l'ordinateur, pas sur un écran, un hub ou une rallonge. Fermez les logiciels qui utilisent l'appareil (Capture One en capture, EOS Utility, Imaging Edge…)."),
      h("details", { open: true }, h("summary", "Sony (A1 II, A7…)"),
        h("ol",
          h("li", "Menu › Réseau (ou Connexion) › « Mode connexion USB » : ", h("b", "Prise de vue à distance (PC Remote)"), "."),
          h("li", "« Destination d'enregistrement » : ", h("b", "PC + Appareil"), " (ou PC seulement)."),
          h("li", "Débranchez puis rebranchez le câble, puis « Détecter l'appareil »."))),
      h("details", h("summary", "Nikon (Z6, Z8, Z9…)"),
        h("p", "Menu Configuration › « USB » (ou Connexion USB) : ", h("b", "MTP/PTP"), ". Coupez le Wi-Fi et le Bluetooth de l'appareil.")),
      h("details", h("summary", "Canon (R5, R6…)"),
        h("p", "Coupez le ", h("b", "Wi-Fi"), " de l'appareil (Menu › Réseau › Désactiver) : l'USB ne marche pas tant qu'il est allumé.")),
      h("details", h("summary", "Fujifilm"),
        h("p", "Réglage connexion › Mode de connexion PC : ", h("b", "Prise de vue USB auto"), ".")),
      i.error ? h("div.muted.small", i.error) : null);
  }

  /** Modèle ou client : obligatoire, il donne leur nom aux photos. */
  whoField(dis: boolean): HTMLElement {
    const hint = h("span#st-hint.hint");
    const paint = () => { hint.textContent = this.client.trim() ? `Les photos s'appelleront ${shotNames(this.client)}` : "Obligatoire : c'est le nom que porteront les photos."; };
    const f = field(`Nom du ${personLabel(this.category).toLowerCase()} (obligatoire)`, h("input#st-client", { type: "text", value: this.client, disabled: dis, placeholder: personPlaceholder(this.category), list: "who-known", oninput: (e: Event) => {
      this.client = (e.target as HTMLInputElement).value; paint();
      const n = this.setup.querySelector<HTMLInputElement>("#st-name"); if (n) n.placeholder = this.client.trim() || "Comme le nom ci-dessus";
      this.refreshGo();
    } }));
    f.append(hint, whoKnown());
    paint();
    return f;
  }

  /** Nom tapé, sinon celui du modèle ou du client. */
  projName(): string { return this.name.trim() || this.client.trim(); }

  canStart(): boolean {
    if (this.running) return true;
    const t = settings.tether;
    if (!this.client.trim()) return false;
    if (this.mode === "folder" && !t.watch) return false;
    if (this.mode === "camera" && !this.info?.gphoto && isTauri) return false;
    return this.target === "new" ? !!(this.projName() && this.drive) : !!this.existing;
  }

  refreshGo() {
    const b = this.setup.querySelector("#st-go") as HTMLButtonElement | null;
    // Pendant une récupération faite en séance, « Arrêter le shooting » reste possible (il arrête aussi la copie).
    if (b) b.disabled = !this.canStart() || (this.downloading && !this.running) || this.starting || this.stopping;
    const d = this.setup.querySelector("#st-dl") as HTMLButtonElement | null;
    if (d) d.disabled = this.downloading ? this.dlCancelled || this.stopping : !this.running && (!this.canStart() || (isTauri && !this.info?.gphoto));
  }

  projKey(): string { return [this.drive, this.category, this.projName(), this.client.trim()].join("\u0000"); }

  /** Date du projet : celle du dernier projet préparé s'il n'a pas changé (séance commencée avant
   *  minuit, récupération de la carte après), sinon aujourd'hui. */
  projDate(): string {
    const p = this.prepared;
    return p && p.key === this.projKey() && Date.now() - p.at < 12 * 3600_000 ? p.date : ymd(new Date());
  }

  /** Où ira la séance : comme le photographe range ce disque, sinon le rangement de Studio 8. */
  placeLine(root: string, disk: string, usual: string): HTMLElement {
    const el = h("div.small.muted", "→ ", usual);
    void api.importPlaces({ files: ["a.nef"], drive: root, category: this.category, name: this.projName(), client: this.client, date: this.projDate(), deadlineDays: null, rename: null }).then((p) => {
      if (p?.photo && p.photo.how !== "studio") el.replaceChildren("→ ", [disk, ...p.photo.dir.slice(root.length).split(/[\\/]/)].filter(Boolean).join(" › "), " (comme vos autres dossiers)");
    }).catch(() => {});
    return el;
  }

  /** Crée le projet (ou prend le dossier choisi) et renvoie le dossier des photos. */
  async prepareDest(): Promise<void> {
    if (this.target === "new") {
      const date = this.projDate();
      const [pdir, dest] = await api.prepareProject({
        files: [], drive: this.drive, category: this.category, name: this.projName(), client: this.client,
        date, deadlineDays: defaultDeadline(this.category), rename: null, notes: "Shooting en connecté",
        deliverCount: this.deliverCount, assignee: "",
      });
      this.projectDir = pdir; this.dest = dest;
      this.prepared = { key: this.projKey(), date, at: Date.now() };
    } else {
      this.projectDir = this.existing; this.dest = this.existing;
    }
  }

  async start() {
    if (this.starting || this.stopping || this.running) return;
    const t = settings.tether;
    this.starting = true; this.renderSetup();
    try {
      await this.prepareDest();
      this.status = null; this.camSettings = []; this.liveOn = false;
      await api.tetherStart({
        mode: this.mode, watch: this.mode === "folder" ? t.watch : null, dest: this.dest, backup: t.backup || null,
        pattern: shotPattern(this.client), project: this.target === "new" ? this.projName() : basename(this.existing), keepOnCard: t.keepOnCard,
      });
      this.running = true; this.runMode = this.mode; this.startedAt = Date.now(); this.panel = false;
      this.resetShots();
      if (this.runMode === "camera" && !WIN) {
        clearInterval(this.settingsTimer);
        this.settingsTimer = window.setInterval(() => { if (this.connected && !this.liveOn) this.loadSettings(); }, 10_000);
      }
      toast(this.mode === "folder" ? "Dossier surveillé : les photos arrivent dès qu'elles sont enregistrées."
        : WIN ? "C'est parti : déclenchez avec l'appareil, chaque photo arrive ici."
        : "C'est parti : déclenchez avec le bouton ou la barre d'espace.", "ok");
    } catch (e) {
      toast("Impossible de démarrer : " + e, "err", 10000);
    } finally {
      this.starting = false;
    }
    this.render();
  }

  async stop() {
    if (this.stopping || !this.running) return;
    // Le moteur annonce lui-même « arrêté » pendant l'arrêt : ce message-là est ignoré (un seul message).
    this.stopping = true;
    if (this.liveOn) { this.liveOn = false; this.feed.removeAttribute("src"); }
    this.render();
    try { await api.tetherStop(); } catch { /* déjà arrêté */ }
    const n = this.shots.length;
    this.stopping = false;
    this.ended();
    toast(`Shooting terminé : ${plural(n, "photo reçue", "photos reçues")}`, "ok");
  }

  /** Fin de séance, quelle qu'en soit la raison. */
  ended() {
    // Le délai de 12 h pour reprendre le même projet compte depuis la fin de la séance.
    if (this.prepared) this.prepared.at = Date.now();
    this.running = false; this.liveOn = false; this.status = null; this.camSettings = []; this.panel = true;
    if (this.full) this.setFull(false);
    clearInterval(this.settingsTimer);
    this.render();
  }

  resetShots() {
    this.shots = []; this.current = null; this.ref = null; this.picked.clear(); this.meta.clear(); this.thumbs.clear();
    this.strip.replaceChildren(); this.pendingThumbs = []; this.photoFor = "";
  }

  // ---------- récupérer les photos de la carte ----------

  async download() {
    if (this.downloading || this.starting || this.stopping) return;
    // La visée s'arrête : l'appareil est entièrement occupé par la récupération.
    if (this.liveOn) await this.toggleLive(false);
    try {
      if (!this.running) await this.prepareDest();
    } catch (e) { toast("Impossible de préparer le projet : " + e, "err", 10000); return; }
    const dest = this.dest;
    this.downloading = true; this.dlCancelled = false; this.dlBar = progressBar(); this.renderSetup();
    this.dlBar.el.scrollIntoView({ block: "nearest" });
    this.renderLive();
    const seen = new Set<string>();
    const stopSeen = await listen<TetherDownload>("tether-download", (p) => { if (p.name) seen.add(p.name); });
    try {
      const n = await api.tetherDownload(dest, true, shotPattern(this.client));
      toast(n ? `${plural(n, "fichier récupéré", "fichiers récupérés")} de l'appareil` : "Rien de nouveau sur la carte de l'appareil", "ok");
      if (n || !this.running) await this.showFolder(dest, seen);
    } catch (e) {
      if (this.dlCancelled) {
        toast("Récupération annulée : les photos déjà copiées sont dans le projet.", "info", 6000);
        if (!this.running) await this.showFolder(dest, seen).catch(() => {});
      } else toast("Récupération impossible : " + e, "err", 10000);
    } finally {
      stopSeen();
      this.downloading = false; this.dlCancelled = false; this.dlBar = null;
      this.render();
    }
  }

  /** Annule une récupération en cours. En séance, la copie passe par le moteur du shooting : on
   *  arrête alors le shooting (c'est le seul moyen de l'interrompre). */
  async cancelDownload() {
    if (!this.downloading || this.dlCancelled) return;
    this.dlCancelled = true; this.refreshGo();
    if (this.running) { await this.stop(); return; }
    try { await api.tetherStop(); } catch { /* déjà fini */ }
  }

  /** Affiche dans la bande les photos du dossier (seulement celles reçues, si on les connaît). */
  async showFolder(dest: string, names: Set<string>) {
    const list = await api.listFolder(dest, false).catch(() => []);
    const got = list.filter((e) => e.kind !== "psd" && (!names.size || names.has(e.name)) && !this.shots.some((s) => s.path === e.path))
      .sort((a, b) => b.mtime - a.mtime);
    if (!this.running && !this.shots.some((s) => s.path.startsWith(dest))) this.resetShots();
    for (const e of got.slice(0, STRIP_MAX).reverse()) {
      this.meta.set(e.path, { rating: e.rating, label: e.label });
      this.addShot({ path: e.path, name: e.name, kind: e.kind, size: e.size, mtime: e.mtime, count: 0, backup: null, error: null });
    }
    api.warmCache(got.slice(0, 60).map((e) => e.path), true, true);
  }

  // ---------- pendant la séance ----------

  onStatus(s: TetherStatus) {
    if (!this.running || this.stopping) return;
    const was = this.status?.state;
    this.status = s;
    if (s.state === "arrete") {
      this.ended();
      toast("Shooting arrêté" + (s.message ? " : " + s.message : ""), s.message ? "err" : "info", 8000);
      return;
    }
    if (s.state === "connecte" && was !== "connecte" && !WIN) this.loadSettings();
    if (s.state === "reconnexion") { this.liveOn = false; }
    this.renderLive();
  }

  async loadSettings() {
    // Une lecture à la fois, jamais pendant une récupération (les demandes s'empileraient).
    if (this.settingsBusy || !this.connected || WIN) return;
    this.settingsBusy = true;
    try { this.camSettings = await api.tetherSettings(); } catch { /* appareil occupé : on réessaiera */ }
    finally { this.settingsBusy = false; }
    this.paintCtrl();
  }

  onFrame(p: TetherPreview) {
    if (!this.liveOn) return;
    // Au plus ~15 images/s, et jamais plus vite que l'écran ne les dessine.
    const now = performance.now();
    if (now - this.frameAt < 60) return;
    // L'image d'avant n'est pas encore affichée : la remplacer maintenant laisserait un écran noir.
    if (this.feed.getAttribute("src") && !this.feed.complete && now - this.frameAt < 1000) return;
    this.frameAt = now;
    this.feed.src = p.data;
    const was = this.boost, msg = this.liveMsg;
    this.boost = p.light > 4 && p.light < (was > 1 ? 70 : 48) ? Math.min(8, 170 / p.light) : 1;
    this.feed.style.filter = this.boost > 1 ? `brightness(${this.boost.toFixed(2)})` : "";
    this.liveMsg = p.light > 4 ? "" : "L'appareil envoie une image noire. Vérifiez le capuchon de l'objectif. Au flash, coupez dans le menu de l'appareil : « Effet de réglage » (Sony), « Simulation d'exposition » (Canon), ou choisissez une visée « facile à voir » (Nikon).";
    if (this.liveMsg !== msg || (was > 1) !== (this.boost > 1)) this.schedule();
  }

  onShot(s: TetherShot) {
    if (!this.running) return;
    if (s.error) toast(s.error, "err", 8000);
    // Le JPEG d'un couple RAW+JPEG ne remplace pas l'affichage du RAW.
    const pair = this.current && s.kind === "image" && this.current.kind === "raw" && stem(this.current.name) === stem(s.name);
    this.addShot(s, !pair);
    // Vignette tout de suite ; les aperçus nets seulement une fois la rafale finie.
    api.warmCache([s.path], false, true);
    clearTimeout(this.warmTimer);
    this.warmTimer = window.setTimeout(() => api.warmCache(this.shots.slice(0, 12).map((x) => x.path), true, true), 1500);
  }

  /** Ajoute une photo (en tête) ; l'affichage est regroupé à la prochaine image de l'écran. */
  addShot(s: TetherShot, select = true) {
    this.shots.unshift(s);
    if (this.shots.length > STRIP_MAX) {
      for (const old of this.shots.splice(STRIP_MAX)) { this.thumbs.get(old.path)?.remove(); this.thumbs.delete(old.path); this.meta.delete(old.path); }
    }
    this.pendingThumbs.push(s);
    if (select) { this.current = s; this.picked.clear(); }
    this.schedule();
  }

  schedule() {
    if (this.frameQueued) return;
    this.frameQueued = true;
    requestAnimationFrame(() => { this.frameQueued = false; this.renderLive(); });
  }

  async trigger() {
    if (WIN) { toast("Sur Windows, déclenchez avec l'appareil : la photo arrivera ici.", "info", 5000); return; }
    if (this.downloading) { toast("Récupération des photos de l'appareil en cours : attendez la fin pour déclencher.", "info", 5000); return; }
    if (!this.connected) return;
    const b = this.ctrl.querySelector(".st-shoot");
    b?.classList.add("firing");
    setTimeout(() => b?.classList.remove("firing"), 180);
    try { await api.tetherTrigger(); } catch (e) { toast("Déclenchement impossible : " + e, "err", 6000); }
  }

  async toggleLive(on = !this.liveOn) {
    if (on && (!this.connected || WIN)) return;
    this.liveOn = on;
    this.boost = 1; this.feed.removeAttribute("src"); this.feed.style.filter = "";
    clearTimeout(this.liveTimer);
    this.liveMsg = "L'appareil prépare la visée…";
    if (on) this.liveTimer = window.setTimeout(() => { if (this.liveOn && !this.feed.getAttribute("src")) { this.liveMsg = "Toujours pas d'image : sortez l'appareil de ses menus, retirez le capuchon, puis relancez la visée."; this.renderLive(); } }, 6000);
    this.renderLive();
    try { await api.tetherLive(on); } catch (e) {
      this.liveOn = false; this.renderLive();
      if (on) toast("Visée en direct impossible : " + e, "err", 6000);
    }
  }

  async setCam(c: CamSetting, value: string) {
    if (value === c.value || !this.connected) return;
    const old = c.value;
    c.value = value;
    try { await api.tetherSet(c.key, value); } catch (e) { c.value = old; toast(`${c.label} : ${e}`, "err", 6000); }
    await this.loadSettings();
  }

  // ---------- notation ----------

  metaOf(path: string): Meta { return this.meta.get(path) ?? { rating: 0, label: null }; }

  async rate(rating: number | null, label: Color | null | "") {
    const list = this.chosen().map((s) => s.path);
    if (!list.length) return;
    for (const p of list) {
      const m = { ...this.metaOf(p) };
      if (rating !== null) m.rating = rating;
      if (label !== null) m.label = label || null;
      this.meta.set(p, m); this.paintThumbMeta(p);
    }
    this.paintBadge();
    try { await api.setMeta(list, rating, label); } catch (e) { toast("Note non enregistrée : " + e, "err", 6000); }
  }

  /** Photos choisies ensemble dans la bande (Maj, Cmd/Ctrl, carré, Cmd/Ctrl + A), sinon la photo affichée. */
  picked = new Set<string>(); private edge = 0;
  chosen(): TetherShot[] { return this.picked.size > 1 ? this.shots.filter((s) => this.picked.has(s.path)) : this.current ? [this.current] : []; }
  private setPicked(l: Iterable<string>) { this.picked = new Set(l); if (this.current) this.picked.add(this.current.path); this.markOn(false); this.paintInfo(); }
  private upTo(j: number) { const i = Math.max(0, this.shots.indexOf(this.current!)); this.edge = j; this.setPicked(this.shots.slice(Math.min(i, j), Math.max(i, j) + 1).map((s) => s.path)); this.thumbs.get(this.shots[j].path)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  private click(s: TetherShot, ev: MouseEvent) {
    if (macRightClick(ev)) return;
    if (ev.shiftKey) return this.upTo(this.shots.indexOf(s));
    if (ev.metaKey || ev.ctrlKey) { const l = new Set(this.picked); if (l.has(s.path)) l.delete(s.path); else l.add(s.path); return this.setPicked(l); }
    this.picked.clear(); this.select(s);
  }

  move(d: number, extend = false) {
    if (!this.shots.length) return;
    if (extend) return this.upTo(Math.max(0, Math.min(this.shots.length - 1, (this.picked.size > 1 ? this.edge : this.shots.indexOf(this.current!)) + d)));
    this.picked.clear();
    const i = this.current ? this.shots.indexOf(this.current) : -1;
    const n = Math.max(0, Math.min(this.shots.length - 1, i + d));
    this.select(this.shots[n]);
  }

  select(s: TetherShot) {
    this.current = s;
    if (this.liveOn) this.toggleLive(false); else this.renderLive();
  }

  onKey(e: KeyboardEvent) {
    if (!this.visible || document.querySelector(".backdrop")) return;
    if (isSelectAll(e) && this.shots.length) { e.preventDefault(); this.setPicked(this.shots.map((s) => s.path)); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    // Liste de réglages refermée sans changement : elle garde le focus, mais Espace déclenche quand même.
    if (t?.tagName === "SELECT" && this.ctrl.contains(t) && (e.key === " " || e.code === "Space" || e.key === "Escape")) {
      e.preventDefault();
      t.blur();
      if (e.key !== "Escape" && !e.repeat) this.trigger();
      return;
    }
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
    if (e.key === " " || e.code === "Space") {
      if (!this.running || this.runMode !== "camera") return;
      e.preventDefault();
      if (!e.repeat) this.trigger();
      return;
    }
    if (this.built) {
      const k = e.key.toLowerCase();
      if (k === "f") { e.preventDefault(); if (!e.repeat) this.setFull(!this.full); return; }
      if (e.key === "Escape" && this.full) { e.preventDefault(); this.setFull(false); return; }
      const v = ({ e: "photo", g: "grille", c: "comparer" } as const)[k as "e" | "g" | "c"];
      if (v) { e.preventDefault(); this.setView(v); return; }
      if (k === "r" && settings.shootView.view === "comparer") { e.preventDefault(); this.keepRef(); return; }
      if (e.key === "Enter" && t?.tagName !== "BUTTON" && settings.shootView.view === "grille") { e.preventDefault(); this.setView("photo"); return; }
    }
    if (!this.shots.length) return;
    // e.code : les chiffres marchent sans Maj sur un clavier AZERTY.
    const digit = /^(Digit|Numpad)([0-9])$/.exec(e.code)?.[2] ?? (/^[0-9]$/.test(e.key) ? e.key : null);
    if (digit !== null && +digit <= 5) { e.preventDefault(); this.rate(+digit, null); return; }
    if (digit !== null && KEY_COLOR[digit]) { e.preventDefault(); this.toggleLabel(KEY_COLOR[digit]); return; }
    if (e.key === "v" || e.key === "V") { e.preventDefault(); this.toggleLabel("purple"); return; }
    if (e.key === "ArrowLeft") { e.preventDefault(); this.move(-1, e.shiftKey); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); this.move(1, e.shiftKey); return; }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      // Dans la grille, on change de ligne ; ailleurs, photo précédente ou suivante.
      const one = this.strip.querySelector<HTMLElement>(".st-th"), row = settings.shootView.view === "grille" && one ? Math.max(1, Math.floor((this.strip.clientWidth - 22) / (one.offsetWidth + 6))) : 1;
      this.move(e.key === "ArrowUp" ? -row : row, e.shiftKey);
    }
  }

  toggleLabel(c: Color) {
    const l = this.chosen();
    if (l.length) this.rate(null, l.every((s) => this.metaOf(s.path).label === c) ? "" : c);
  }

  // ---------- affichage de la séance ----------

  renderLive() {
    if (!this.running && !this.shots.length) {
      this.built = false; this.layout();
      this.live.replaceChildren(h("div.st-empty",
        h("div.st-big", "◉"),
        h("h2", "Shooting"),
        h("p.muted", "Branchez l'appareil, démarrez, puis déclenchez avec le gros bouton, la barre d'espace ou l'appareil lui-même : chaque photo est rangée dans le projet et s'affiche aussitôt en grand."),
        h("p.muted", "Visée en direct et réglages (ISO, vitesse, ouverture…) depuis l'ordinateur. Notez au fil de l'eau avec les touches 1 à 5."),
        h("p.muted.small", "Vous préférez Capture One ? Choisissez « Dossier surveillé » : il déclenche, Sixtine Studio 8 range.")));
      return;
    }
    if (!this.built) {
      this.built = true;
      this.live.replaceChildren(this.bar, this.body, h("div.st-row", this.info2, this.tools), this.ctrl);
    }
    this.layout(); this.paintTools();
    this.flushThumbs();
    this.paintBar(); this.paintStage(); this.paintInfo(); this.paintCtrl();
  }

  paintBar() {
    const n = this.shots.length;
    const rate = this.running && n > 1 && this.startedAt ? (n / Math.max(1, (Date.now() - this.startedAt) / 60000)).toFixed(1) : null;
    const bytes = this.shots.reduce((a, s) => a + s.size, 0);
    const s = this.status;
    const state = !this.running ? h("span.pill", this.downloading ? "Récupération…" : "Pas de séance")
      : this.runMode === "folder" ? h("span.rec", "● En direct · dossier surveillé")
      : s?.state === "connecte" ? h("span.st-state.ok", "● Connecté" + (s.camera ? " · " + s.camera : ""))
      : s?.state === "reconnexion" ? h("span.st-state.warn", "◌ Recherche de l'appareil…")
      : h("span.st-state", "◌ Connexion à l'appareil…");
    this.bar.replaceChildren(
      state,
      this.running && this.runMode === "camera" && s?.battery ? h("span.st-batt", { title: "Batterie de l'appareil" }, "▮ " + s.battery) : null,
      h("strong.st-count", plural(n, "photo")),
      bytes ? h("span.muted", fmtSize(bytes)) : null,
      rate ? h("span.muted", `${rate} / min`) : null,
      h("div.grow"),
      this.dest ? h("span.path.small", { title: this.dest }, this.dest) : null,
      this.dest ? h("button.small", { onclick: () => reveal(this.dest) }, "Afficher le dossier") : null,
      this.dest ? h("button.small", { onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: this.dest })) }, "Trier") : null,
      this.running && !this.panel ? h("button.small.st-stop", { disabled: this.stopping, onclick: () => this.stop() }, this.stopping ? "Arrêt…" : "■ Arrêter le shooting") : null);
    if (s?.message) this.bar.append(h("span.small.muted", s.message));
  }

  paintStage() {
    const c = this.current;
    this.stage.classList.toggle("is-live", this.liveOn);
    const cmp = settings.shootView.view === "comparer";
    if (cmp && !this.ref) this.ref = c;
    this.refBox.hidden = !cmp || !this.ref;
    if (cmp && this.ref) {
      const src = fileUrl("preview", this.ref.path, this.ref.mtime);
      if (this.refPhoto.getAttribute("src") !== src) { this.refPhoto.alt = this.ref.name; this.refPhoto.src = src; }
    }
    this.feed.hidden = !this.liveOn || !this.feed.getAttribute("src");
    this.photo.hidden = this.liveOn || !c;
    this.waiting.hidden = this.liveOn ? !this.liveMsg : !!c;
    // Tant que l'appareil n'est pas trouvé, on dit pourquoi, au lieu d'inviter à déclencher.
    this.waiting.textContent = this.liveOn ? this.liveMsg : !this.running ? "" : this.runMode !== "camera" ? "En attente de la première photo…" : this.connected ? "Déclenchez : la photo s'affichera ici." : this.status?.message || "Recherche de l'appareil…";
    if (c && this.photoFor !== c.path + c.mtime) {
      // D'abord la vignette (instantanée), puis l'aperçu net dès qu'il est prêt.
      const key = this.photoFor = c.path + c.mtime;
      this.photo.alt = c.name;
      this.photo.src = fileUrl("thumb", c.path, c.mtime);
      this.photo.onerror = () => { if (this.photoFor === key) setTimeout(() => { if (this.photoFor === key) this.photo.src = fileUrl("thumb", c.path, c.mtime + "-1"); }, 500); this.photo.onerror = null; };
      // Un seul aperçu net demandé à la fois, et seulement pour la photo qui reste affichée
      // (en rafale, les photos aussitôt remplacées n'en demandent pas).
      clearTimeout(this.bigTimer);
      if (this.bigLoader) { this.bigLoader.onload = null; this.bigLoader.removeAttribute("src"); this.bigLoader = null; }
      if (c.kind !== "video") {
        this.bigTimer = window.setTimeout(() => {
          if (this.photoFor !== key) return;
          const big = this.bigLoader = new Image();
          big.decoding = "async";
          big.onload = () => { if (this.photoFor === key) this.photo.src = big.src; if (this.bigLoader === big) this.bigLoader = null; };
          big.src = fileUrl("preview", c.path, c.mtime);
        }, 150);
      }
    }
    this.paintBadge();
  }

  paintBadge() {
    const c = this.current;
    if (!c || this.liveOn) { this.badge.hidden = true; return; }
    const m = this.metaOf(c.path);
    this.badge.hidden = !m.rating && !m.label;
    this.badge.replaceChildren(
      m.rating ? h("span.st-stars", m.rating < 0 ? "✕ Rejetée" : stars(m.rating)) : null,
      m.label ? h("span.dot." + m.label, { title: COLOR_NAME[m.label] }) : null);
  }

  paintInfo() {
    const c = this.current;
    if (this.liveOn) {
      this.info2.replaceChildren(h("span.rec", "● Visée en direct"), h("span.muted", (this.boost > 1 ? "Image éclaircie · " : "") + "Espace pour déclencher"));
      return;
    }
    const i = c ? this.shots.indexOf(c) : -1;
    this.info2.replaceChildren(...(c ? [
      this.picked.size > 1 ? h("span.st-many", `${this.picked.size} photos choisies : étoiles et couleurs vont à toutes`) : null,
      h("strong", c.name), h("span.muted", fmtSize(c.size)),
      c.backup === true ? h("span.ok-text", "✓ seconde copie") : c.backup === false ? h("span.err-text", "✕ seconde copie") : null,
      i > 0 ? h("span.muted", `${i + 1}ᵉ plus récente`) : null,
      h("span.muted.small.st-keys", "1-5 étoiles · 0 effacer · 6-9 et V couleurs · ← → parcourir"),
    ] : []));
  }

  paintCtrl() {
    const cam = this.running && this.runMode === "camera";
    this.ctrl.hidden = !cam;
    if (!cam) return;
    if (WIN) {
      this.ctrlBuilt = false;
      this.ctrl.replaceChildren(h("span.muted.small", "Sur Windows, déclenchez avec l'appareil : chaque photo arrive ici aussitôt. La visée en direct et les réglages depuis l'ordinateur ne sont disponibles que sur Mac."));
      return;
    }
    if (!this.ctrlBuilt) { this.ctrlBuilt = true; this.ctrl.replaceChildren(this.shootBtn, this.liveBtn, this.sets); }
    const ok = this.connected;
    // Boutons toujours à jour (même quand une liste de réglages garde le focus).
    this.shootBtn.disabled = !ok;
    this.liveBtn.disabled = !ok && !this.liveOn;
    this.liveBtn.classList.toggle("on", this.liveOn);
    this.liveBtn.textContent = this.liveOn ? "▣ Revoir la dernière photo" : "◎ Visée en direct";
    // Ne pas refaire les listes pendant qu'une est ouverte (sauf si l'appareil n'est plus là).
    const focused = document.activeElement as HTMLElement | null;
    if (focused?.tagName === "SELECT" && this.sets.contains(focused)) {
      if (ok) return;
      focused.blur();
    }
    this.sets.replaceChildren(...this.camSettings.map((c) => {
        const opts = c.choices.includes(c.value) ? c.choices : [c.value, ...c.choices];
        return h("label.st-set", { title: c.label },
          h("span", c.label),
          c.readonly || opts.length < 2
            ? h("b", c.value || "—")
            : h("select", { disabled: !ok, onchange: (e: Event) => { const el = e.target as HTMLSelectElement; el.blur(); this.setCam(c, el.value); } },
                ...opts.map((v) => h("option", { value: v, selected: v === c.value }, v))));
      }), !this.camSettings.length && ok ? h("span.muted.small", "Lecture des réglages de l'appareil…") : null);
  }

  /** Ajoute en tête de bande les vignettes en attente (une seule fois par image de l'écran). */
  flushThumbs() {
    if (!this.pendingThumbs.length) { this.markOn(); return; }
    const frag = document.createDocumentFragment();
    const fresh: string[] = [];
    for (const s of this.pendingThumbs.splice(0).reverse()) {
      if (!this.shots.includes(s) || this.thumbs.has(s.path)) continue;
      const img = h("img", { src: fileUrl("thumb", s.path, s.mtime), alt: "", loading: "lazy", decoding: "async", draggable: false }) as HTMLImageElement;
      img.onerror = () => { img.onerror = null; setTimeout(() => (img.src = fileUrl("thumb", s.path, s.mtime + "-1")), 700); };
      const el = h("div.st-th", { title: s.name, onclick: (ev: MouseEvent) => this.click(s, ev) }, img, h("span.st-th-m"));
      this.thumbs.set(s.path, el);
      frag.append(el);
      fresh.push(s.path);
    }
    this.strip.prepend(frag);
    fresh.forEach((p) => this.paintThumbMeta(p));
    this.markOn();
  }

  markOn(show = true) {
    for (const [p, el] of this.thumbs) el.classList.toggle("sel", this.picked.size > 1 && this.picked.has(p));
    this.strip.querySelector(".st-th.on")?.classList.remove("on");
    const el = this.current ? this.thumbs.get(this.current.path) : null;
    if (el) { el.classList.add("on"); if (show) el.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  }

  paintThumbMeta(path: string) {
    const el = this.thumbs.get(path)?.querySelector(".st-th-m");
    if (!el) return;
    const m = this.metaOf(path);
    el.replaceChildren(m.rating > 0 ? "★".repeat(m.rating) : m.rating < 0 ? "✕" : "", m.label ? h("span.dot." + m.label) : "");
  }
}

function stem(n: string): string { return n.replace(/\.[^.]+$/, ""); }
