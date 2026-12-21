// Écran « En connecté » : l'appareil (ou le logiciel de la marque) envoie chaque
// photo, Studio 8 Sélection la range aussitôt dans le dossier du projet. Ce dossier peut être
// ouvert en même temps dans Capture One : les photos y apparaissent au fil du shooting.
import { api, basename, CameraInfo, Category, fileUrl, isTauri, listen, pickFolder, reveal, TetherShot } from "./api";
import { rolePicker, roleLabel } from "./settings-view";
import { app, CATEGORY_ICON, CATEGORY_LABEL, defaultDeadline, defaultProjectName, fmtSize, personLabel, personPlaceholder, h, plural, saveSettings, settings, toast, weekPath, ymd } from "./ui";

type Mode = "camera" | "folder";
type Target = "new" | "existing";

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
  dest = "";
  projectDir = "";
  shots: TetherShot[] = [];
  current: TetherShot | null = null;
  info: CameraInfo | null = null;
  checking = false;
  startedAt = 0;
  live = h("section.st-live");
  setup = h("aside.st-setup");

  constructor(root: HTMLElement) {
    this.root = root;
    this.mode = settings.tether.mode;
    root.append(h("div.studio", this.setup, this.live));
    listen<TetherShot>("tether-shot", (s) => this.onShot(s));
    listen<string>("tether-error", (e) => toast(e, "err", 8000));
    listen<string>("tether-stopped", (msg) => {
      if (!this.running) return;
      this.running = false;
      toast("Shooting arrêté : " + msg, "err", 10000);
      this.render();
    });
    app.onChange(() => { if (!this.running) this.renderSetup(); });
    this.render();
  }

  show() {
    if (this.mode === "camera" && !this.info && !this.checking) this.detect();
  }

  async detect() {
    this.checking = true; this.renderSetup();
    try { this.info = await api.tetherInfo(); } catch (e) { this.info = { gphoto: null, cameras: [], error: String(e) }; }
    this.checking = false; this.renderSetup();
  }

  render() { this.renderSetup(); this.renderLive(); }

  renderSetup() {
    const t = settings.tether;
    const dis = this.running;
    const field = (label: string, ...c: (Node | string | null)[]) => h("label.field", h("span", label), ...c);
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
              : "Il est normalement livré avec Studio 8 Sélection : réinstallez Studio 8 Sélection avec l'installeur correspondant à votre Mac (Apple ou Intel)."))
        : i.cameras.length ? h("div", h("span.dot.green"), " ", h("strong", i.cameras.join(", ")), " prêt")
        : h("div", "Aucun appareil détecté. Vérifiez le câble, allumez l'appareil, fermez les logiciels qui l'utilisent (EOS Utility, Capture One en mode capture…).", i.error ? h("div.muted", i.error) : null),
        h("div.row", h("button.small", { disabled: dis || this.checking, onclick: () => this.detect() }, "Détecter l'appareil")),
        h("label.check", h("input", { type: "checkbox", checked: t.keepOnCard, disabled: dis, onchange: (e: Event) => { t.keepOnCard = (e.target as HTMLInputElement).checked; saveSettings(); } }), "Garder aussi les photos sur la carte de l'appareil"));
    } else {
      sourceBox = h("div",
        h("div.row", h("div.path.grow", t.watch || "Aucun dossier choisi"),
          h("button.small", { disabled: dis, onclick: async () => { const p = await pickFolder("Dossier où le logiciel de la marque enregistre les photos"); if (p) { t.watch = p; saveSettings(); this.renderSetup(); } } }, "Choisir…")),
        h("p.small.muted", "Réglez le logiciel de votre appareil (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge Remote…) pour enregistrer dans ce dossier. Studio 8 Sélection récupère chaque photo dès qu'elle est complète."));
    }

    // 2. La destination
    const balad = app.disks();
    if (!this.drive || !balad.some((v) => v.path === this.drive)) this.drive = (balad.find((v) => v.config?.name === settings.defaultDrive) ?? balad[0])?.path ?? "";
    const driveV = balad.find((v) => v.path === this.drive);
    let destBox: HTMLElement;
    if (this.target === "new") {
      destBox = h("div",
        h("div.types.small-types", ...(["client", "evenement", "mariage", "perso"] as Category[]).map((c) => h("button.type." + c + (this.category === c ? ".on" : ""), { disabled: dis, onclick: () => { this.category = c; this.renderSetup(); } }, h("span.type-ico", CATEGORY_ICON[c]), h("span", CATEGORY_LABEL[c])))),
        field("Nom du projet", h("input", { type: "text", value: this.name, disabled: dis, placeholder: this.category === "perso" ? defaultProjectName("perso", this.client || "Awa") : "Shooting studio Awa", oninput: (e: Event) => { this.name = (e.target as HTMLInputElement).value; this.refreshGo(); } })),
        field("Photos à livrer (facultatif)", h("input.num", { type: "number", min: 1, disabled: dis, placeholder: "ex. 8", value: this.deliverCount ?? "", onchange: (e: Event) => { const v = Math.round(+(e.target as HTMLInputElement).value); this.deliverCount = v > 0 ? v : null; } })),
        field(personLabel(this.category), h("input", { type: "text", value: this.client, disabled: dis, placeholder: personPlaceholder(this.category), oninput: (e: Event) => { this.client = (e.target as HTMLInputElement).value; this.refreshGo(); } })),
        balad.length
          ? field("Disque", h("select", { disabled: dis, onchange: (e: Event) => { this.drive = (e.target as HTMLSelectElement).value; this.renderSetup(); } }, ...balad.map((v) => h("option", { value: v.path, selected: v.path === this.drive }, `${v.config?.name ?? v.name} · ${roleLabel(v)}`))))
          : h("div.card.err.small", "Branchez un disque, ou choisissez « Dossier existant »."),
        driveV ? rolePicker(driveV, () => this.renderSetup()) : null,
        driveV?.config ? h("div.small.muted", "→ ", [driveV.config!.name, driveV.config!.layout.photos, driveV.config!.layout.categories.find((c) => c.key === this.category)?.folder ?? "", ...weekPath(ymd(new Date())), this.projName() || "…", driveV.config!.layout.photoSubdirs[0] ?? ""].filter(Boolean).join(" › ")) : null);
    } else {
      destBox = h("div",
        h("div.row", h("div.path.grow", this.existing || "Aucun dossier choisi"),
          h("button.small", { disabled: dis, onclick: async () => { const p = await pickFolder("Dossier où ranger les photos (ex. dossier Capture d'une session Capture One)"); if (p) { this.existing = p; this.refreshGo(); this.renderSetup(); } } }, "Choisir…")),
        h("p.small.muted", "Par exemple le dossier « Capture » d'une session Capture One."));
    }

    const go = h("button.primary.big#st-go", { id: "st-go", onclick: () => (this.running ? this.stop() : this.start()) }, this.running ? "■ Arrêter le shooting" : "● Démarrer le shooting");

    this.setup.replaceChildren(
      h("h2", "En connecté"),
      h("h3", "1. Source"),
      seg(this.mode, [["camera", "Appareil (câble USB)"], ["folder", "Dossier surveillé"]], (v) => { this.mode = v; t.mode = v; saveSettings(); if (v === "camera" && !this.info) this.detect(); this.renderSetup(); }),
      sourceBox,
      h("h3", "2. Où ranger les photos"),
      seg(this.target, [["new", "Nouveau projet"], ["existing", "Dossier existant"]], (v) => { this.target = v; this.renderSetup(); }),
      destBox,
      h("h3", "3. Options"),
      field("Renommer (facultatif)", h("input", { type: "text", value: t.pattern, disabled: dis, placeholder: "Garder les noms de l'appareil", oninput: (e: Event) => { t.pattern = (e.target as HTMLInputElement).value; saveSettings(); } })),
      h("div.small.muted", "{projet}_{n} → Shooting studio Awa_001.NEF"),
      field("Seconde copie de sécurité (autre disque, facultatif)",
        h("div.row", h("div.path.grow", t.backup || "Aucune"),
          t.backup ? h("button.small", { disabled: dis, onclick: () => { t.backup = ""; saveSettings(); this.renderSetup(); } }, "Retirer") : null,
          h("button.small", { disabled: dis, onclick: async () => { const p = await pickFolder("Dossier de la seconde copie"); if (p) { t.backup = p; saveSettings(); this.renderSetup(); } } }, "Choisir…"))),
      go,
    );
    this.refreshGo();
  }

  /** Nom tapé, sinon (shooting perso) « Shooting perso - <modèle> ». */
  projName(): string {
    return this.name.trim() || (this.category === "perso" && this.client.trim() ? defaultProjectName("perso", this.client) : "");
  }

  canStart(): boolean {
    if (this.running) return true;
    const t = settings.tether;
    if (this.mode === "folder" && !t.watch) return false;
    if (this.mode === "camera" && !this.info?.gphoto && isTauri) return false;
    return this.target === "new" ? !!(this.projName() && this.drive) : !!this.existing;
  }

  refreshGo() {
    const b = this.setup.querySelector("#st-go") as HTMLButtonElement | null;
    if (b) b.disabled = !this.canStart();
  }

  async start() {
    const t = settings.tether;
    try {
      if (this.target === "new") {
        const [pdir, dest] = await api.prepareProject({
          files: [], drive: this.drive, category: this.category, name: this.projName(), client: this.client,
          date: ymd(new Date()), deadlineDays: defaultDeadline(this.category), rename: null, notes: "Shooting en connecté",
          deliverCount: this.deliverCount, assignee: "",
        });
        this.projectDir = pdir; this.dest = dest;
      } else {
        this.projectDir = this.existing; this.dest = this.existing;
      }
      await api.tetherStart({
        mode: this.mode, watch: this.mode === "folder" ? t.watch : null, dest: this.dest, backup: t.backup || null,
        pattern: t.pattern.trim() || null, project: this.target === "new" ? this.projName() : basename(this.existing), keepOnCard: t.keepOnCard,
      });
      this.running = true; this.shots = []; this.current = null; this.startedAt = Date.now();
      toast(this.mode === "camera" ? "C'est parti : déclenchez, les photos arrivent." : "Dossier surveillé : les photos arrivent dès qu'elles sont enregistrées.", "ok");
    } catch (e) {
      toast("Impossible de démarrer : " + e, "err", 10000);
    }
    this.render();
  }

  async stop() {
    await api.tetherStop().catch(() => {});
    this.running = false;
    toast(`Shooting terminé : ${plural(this.shots.length, "photo reçue", "photos reçues")}`, "ok");
    this.render();
  }

  onShot(s: TetherShot) {
    if (!this.running) return;
    this.shots.unshift(s);
    if (this.shots.length > 400) this.shots.length = 400;
    // Le JPEG d'un couple RAW+JPEG ne remplace pas l'affichage du RAW.
    if (!this.current || s.kind !== "image" || !this.current.name.startsWith(s.name.replace(/\.[^.]+$/, ""))) this.current = s;
    if (s.error) toast(s.error, "err", 8000);
    api.warmCache([s.path], true, true);
    this.renderLive();
  }

  renderLive() {
    if (!this.running && !this.shots.length) {
      this.live.replaceChildren(h("div.st-empty",
        h("div.st-big", "◉"),
        h("h2", "Shooting en connecté"),
        h("p.muted", "Chaque photo est rangée dès qu'elle est prise, sans ralentir l'ordinateur : Studio 8 Sélection ne fait que la ranger, sans traitement."),
        h("p.muted", "Astuce Capture One : ouvrez le dossier du projet dans Capture One (ou ajoutez-le aux Favoris de la session) : les photos s'y affichent en direct.")));
      return;
    }
    const c = this.current;
    const rate = this.shots.length > 1 && this.startedAt ? (this.shots.length / Math.max(1, (Date.now() - this.startedAt) / 60000)).toFixed(1) : null;
    const bytes = this.shots.reduce((a, s) => a + s.size, 0);
    this.live.replaceChildren(
      h("div.st-bar",
        this.running ? h("span.rec", "● En direct") : h("span.pill", "Arrêté"),
        h("strong", plural(this.shots.length, "photo")),
        h("span.muted", fmtSize(bytes)),
        rate ? h("span.muted", `${rate} / min`) : null,
        h("div.grow"),
        this.dest ? h("span.path.small", this.dest) : null,
        this.dest ? h("button.small", { onclick: () => reveal(this.dest) }, "Afficher le dossier") : null,
        this.dest ? h("button.small", { onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: this.dest })) }, "Trier") : null),
      h("div.st-stage", c
        ? h("img", { src: fileUrl("preview", c.path, c.mtime), alt: c.name, onerror: (e: Event) => { (e.target as HTMLImageElement).src = fileUrl("thumb", c.path, c.mtime); } })
        : h("div.muted", this.running ? "En attente de la première photo…" : "")),
      c ? h("div.st-meta", h("strong", c.name), h("span.muted", fmtSize(c.size)), c.backup === true ? h("span.ok-text", "✓ seconde copie") : c.backup === false ? h("span.err-text", "✕ seconde copie") : null) : null,
      h("div.st-strip", ...this.shots.slice(0, 40).map((s) => h("img" + (s === c ? ".on" : ""), { src: fileUrl("thumb", s.path, s.mtime), title: s.name, loading: "lazy", onclick: () => { this.current = s; this.renderLive(); } }))),
    );
  }
}
