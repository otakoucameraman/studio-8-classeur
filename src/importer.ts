// Écran « Importer » : carte ou dossier de capture → choix des jours/heures → type de projet → copie rangée.
import { dueDate } from "./deadline";
import { people } from "./suivi";
import { api, basename, Category, fileUrl, ImportPlaces, isTauri, join, notify, pickFolder, reveal, People, PersonCard, ProjectEntry, ReunirHome, SourceDouble, SourceFile, Volume } from "./api";
import { Crew } from "./crew";
import { faceImg, sameName, whoKnown } from "./people";
import { proposerArchive } from "./archive";
import { runJob } from "./jobs";
import { arrive } from "./mois";
import { failedList } from "./retouches";
import { learnAct } from "./learn";
import { openExport, PhotoHome } from "./export-dialog";
import { rolePicker, roleLabel } from "./settings-view";
import { ago, app, shootTitle, CATEGORY_ICON, CATEGORY_LABEL, defaultDeadline, fmtDate, personLabel, personPlaceholder, fmtSize, h, modal, plural, recentExports, saveSettings, settings, toast, layoutTree, projectPath, shotNames, shotPattern, rawSubdir, ymd, accessHelp } from "./ui";

/** Un shooting récent : son dossier photo et son dossier vidéo. */
interface Shoot { key: string; p: ProjectEntry; photo: string; video: string; at: number }

/** Les photos de chaque personne d'une copie : où elles sont, et le shooting qui recevra les JPEG. */
function homesOf(raws: string[], dirs: string[], name: string): PhotoHome[] {
  return [...new Set(raws)].map((dir) => {
    const base = dirs.find((d) => dir === d || dir.startsWith(d + (d.includes("\\") ? "\\" : "/"))) ?? dir, n = shootTitle(base);
    return { dir, base, name: raws.length > 1 || n !== basename(base) ? n : name };
  });
}
const openMany = (homes: PhotoHome[]) => window.dispatchEvent(new CustomEvent("planche:open-many", { detail: homes }));
async function exportMany(homes: PhotoHome[], deep = false) {
  const all = await Promise.all(homes.map((x) => api.listFolder(x.dir, deep))).catch((e) => { toast("Impossible de lire le dossier : " + e, "err", 8000); return null; });
  const list = all?.flat().filter((e) => e.kind !== "video");
  if (list) openExport(list, list.map((e) => e.path), homes[0].base, homes[0].name, homes);
}

/** Heure de la dernière copie dans chaque dossier (une deuxième carte le remet en haut de la liste). */
const importTimes = () => JSON.parse(localStorage.getItem("s8.imports") ?? "{}") as Record<string, number>;
function noteImport(...dirs: (string | null)[]) {
  const all = importTimes();
  for (const d of dirs) if (d) { delete all[d]; all[d] = Date.now(); }
  localStorage.setItem("s8.imports", JSON.stringify(Object.fromEntries(Object.entries(all).slice(-60))));
}

interface Item extends SourceFile { day: string; minutes: number; time: string }

/** Famille d'un fichier pour le choix des types à importer : « RAW Sony (ARW) », « JPEG », « Vidéo (MP4) »… */
const RAW_BRAND: Record<string, string> = {
  arw: "Sony", srf: "Sony", sr2: "Sony", nef: "Nikon", nrw: "Nikon", cr2: "Canon", cr3: "Canon", crw: "Canon",
  raf: "Fujifilm", orf: "Olympus", rw2: "Panasonic", pef: "Pentax", dng: "DNG", "3fr": "Hasselblad", iiq: "Phase One",
  rwl: "Leica", srw: "Samsung", x3f: "Sigma",
};
export function fileType(path: string, kind: string): string {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  if (kind === "video") return `Vidéo (${ext.toUpperCase()})`;
  if (kind === "raw") return `RAW ${RAW_BRAND[ext] ?? ""} (${ext.toUpperCase()})`.replace("  ", " ");
  if (ext === "jpg" || ext === "jpeg") return "JPEG";
  if (ext === "heic" || ext === "heif" || ext === "hif") return "HEIF";
  return ext.toUpperCase();
}

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];

function localKey(f: SourceFile): { day: string; minutes: number; time: string } {
  if (f.taken && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(f.taken)) {
    const hh = +f.taken.slice(11, 13), mm = +f.taken.slice(14, 16);
    return { day: f.taken.slice(0, 10), minutes: hh * 60 + mm, time: f.taken.slice(11, 16) };
  }
  const d = new Date(f.mtime);
  return { day: ymd(d), minutes: d.getHours() * 60 + d.getMinutes(), time: d.toTimeString().slice(0, 5) };
}

function dayTitle(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const today = ymd(new Date());
  const yest = ymd(new Date(Date.now() - 86_400_000));
  const label = date.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
  return (day === today ? "Aujourd'hui · " : day === yest ? "Hier · " : "") + DAYS[date.getDay()] + " " + label;
}

export class Importer {
  root: HTMLElement;
  source: string | null = null;
  items: Item[] = [];
  loading = false;
  unsupported: [string, number][] = [];
  days = new Set<string>();
  from = "00:00";
  to = "23:59";
  /** Types de fichiers décochés (ex. « JPEG » pour ne prendre que les RAW). */
  skipTypes = new Set<string>();
  category: Category | null = null;
  name = "";
  /** Le nom suit le modèle tant qu'il n'a pas été tapé à la main (shooting perso). */
  nameAuto = true;
  client = "";
  /** Le nom a été écrit à la main : la reconnaissance ne le change plus. */
  clientTyped = false;
  /** Personnes reconnues sur quelques photos de la carte. */
  met: People | null = null;
  metState: "" | "cherche" | "fait" | "erreur" = "";
  private metFor = "";
  private metError = "";
  private projects: ProjectEntry[] = [];
  /** Shooting déjà copié auquel cette carte s'ajoute. */
  cont: Shoot | null = null;
  /** Retenir le visage inconnu sous le nom écrit. */
  keepFace: boolean | null = null;
  date = ymd(new Date());
  deadline: number | null = null;
  deliverCount: number | null = null;
  assignee = "";
  drive = "";
  /** Photos et vidéos du même shooting : même nom, un dossier PHOTOS et un dossier VIDEOS. */
  sameShoot = true;
  /** Dossiers choisis à la main ("" = rangement automatique par date). */
  photoDest = "";
  videoDest = "";
  videoName = "";
  /** L'arborescence de Studio 8 demandée, alors que ce disque est rangé autrement. */
  studioLayout = false;
  places: ImportPlaces | null = null;
  private placesFor = "";
  /** Déjà sur un disque (ou deux fois sur la carte) : chemin sur la carte → exemplaire connu. */
  doubles = new Map<string, SourceDouble>();
  doublesState: "" | "cherche" | "fait" | "erreur" = "";
  skipDoubles = true;
  /** Affichage simple : « Plus d'options » ouvert, détail des fichiers déjà copiés montré. */
  private plus = false;
  private dups = false;
  aiReason = "";
  /** Plusieurs personnes sur la carte (perso et client seulement). */
  crew = new Crew({
    files: () => this.fresh(), adding: () => !!this.cont,
    wanted: () => settings.recognize && !!this.source && (this.category === "perso" || this.category === "client"),
    render: () => { if (this.root.querySelector(".imp-cols")) this.render(); },
    typed: () => this.crewTyped(), named: () => this.named(), place: () => ({ drive: this.drive, category: this.category }),
  });
  /** Imports en cours (plusieurs possibles en même temps). */
  copies = 0;
  get busy() { return this.copies > 0; }

  constructor(root: HTMLElement) {
    this.root = root;
    app.onChange(() => { if (!this.source) this.render(); });
    window.addEventListener("planche:affichage", () => { if (!this.source || root.querySelector(".imp-cols")) this.render(); });
    this.render();
  }

  /** Rien en cours : on peut ouvrir une nouvelle source sans rien écraser. */
  idle(): boolean { return !this.source || this.done || (!this.loading && !this.clientTyped && this.nameAuto); }
  /** La copie est finie, seul le compte rendu est à l'écran. */
  private done = false; private turn = 0;

  /** Ouvre l'import sur une carte ou un dossier. */
  async start(path: string) {
    const turn = ++this.turn, old = () => turn !== this.turn || this.source !== path;
    this.source = path; this.done = false; this.plus = this.dups = false;
    this.crew.reset();
    this.items = [];
    this.unsupported = [];
    this.loading = true;
    this.category = null; this.name = ""; this.nameAuto = true; this.client = ""; this.clientTyped = false; this.met = null; this.metState = ""; this.metFor = ""; this.keepFace = null; this.aiReason = ""; this.deliverCount = null; this.assignee = "";
    this.cont = null; this.sameShoot = true; this.videoName = ""; this.photoDest = ""; this.videoDest = "";
    this.studioLayout = false; this.places = null; this.placesFor = ""; this.doubles = new Map(); this.doublesState = ""; this.skipDoubles = true;
    this.render();
    try {
      const list = await api.scanSource(path);
      if (old()) return; // une autre carte a été ouverte entre-temps
      this.items = list.map((f) => ({ ...f, ...localKey(f) })).sort((a, b) => a.day.localeCompare(b.day) || a.minutes - b.minutes);
      const days = [...new Set(this.items.map((i) => i.day))].sort();
      this.days = new Set(days.slice(-1));
      this.date = days[days.length - 1] ?? ymd(new Date());
      this.from = "00:00"; this.to = "23:59";
      this.skipTypes = new Set();
      const unsupported = (await api.sourceUnsupported(path).catch(() => null)) ?? [];
      if (old()) return;
      this.unsupported = unsupported;
    } catch (e) {
      if (old()) return;
      if (!accessHelp(e)) toast("Lecture impossible : " + e, "err", 8000);
      this.source = null;
    }
    this.loading = false;
    this.render();
    void this.findDoubles();
    void this.loadProjects().then(() => this.greet());
  }

  private async loadProjects() {
    this.projects = await api.listProjects().catch(() => this.projects);
    this.paintRecent?.();
  }

  // ---------- derniers dossiers ----------

  /** Les six derniers shootings des disques branchés, photos et vidéos réunies. */
  recent(): Shoot[] {
    const times = importTimes(), out = new Map<string, Shoot>();
    const at = (p: ProjectEntry) => Math.max(p.created, p.lastActivity, times[p.path] ?? 0);
    for (const p of this.projects.filter((x) => !x.misplaced).sort((a, b) => at(b) - at(a))) {
      const key = [p.drivePath, p.category, p.name, p.shootDate].join("\n");
      const s = out.get(key) ?? { key, p, photo: "", video: "", at: at(p) };
      if (p.media === "video") s.video ||= p.path; else s.photo ||= p.path;
      out.set(key, s);
    }
    return [...out.values()].slice(0, 6);
  }

  /** Une autre carte du même shooting : tout se remplit, la copie va dans le même dossier. */
  follow(s: Shoot) {
    const p = s.p;
    this.cont = s; this.category = p.category; this.client = p.client.trim() || p.name; this.clientTyped = true; this.name = p.name; this.nameAuto = false;
    this.date = p.shootDate || this.date; this.deadline = p.deadlineDays; this.deliverCount = p.deliverCount; this.assignee = p.assignee;
    this.sameShoot = true; this.photoDest = s.photo; this.videoDest = s.video; this.drive = p.drivePath || this.drive;
    this.render();
  }

  /** Le nom, le type ou le disque change : ce n'est plus la suite de ce shooting. */
  leave() {
    if (!this.cont) return;
    this.cont = null; this.photoDest = ""; this.videoDest = ""; this.nameAuto = true; this.deliverCount = null; this.assignee = "";
    this.date = [...this.days].sort().pop() ?? this.date;
    this.paintRecent?.();
  }

  private paintRecent: (() => void) | null = null;
  recentBox(): HTMLElement {
    const box = h("div.recents");
    const open = (dir: string) => h("button.small", { title: "Voir ce dossier dans Trier", onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: dir })) }, "Ouvrir");
    const paint = () => {
      const list = this.recent(), done = recentExports().slice(0, 5);
      box.replaceChildren(...[
        list.length ? h("div.card.soft.recent", h("strong.small", "Derniers dossiers"),
          h("div.small.muted", "Une autre carte du même shooting ? Choisissez son dossier : les photos s'y ajoutent, à la suite."),
          ...list.map((s) => {
            const on = this.cont?.key === s.key;
            return h("div.recent-row" + (on ? ".on" : ""), h("div.grow", h("div.strong", s.p.name),
              h("div.small.muted", [CATEGORY_LABEL[s.p.category], s.photo && s.video ? "photos et vidéos" : s.video ? "vidéos" : "photos", s.p.driveName, ago(s.at)].join(" · "))),
              open(s.photo || s.video),
              h("button.small" + (on ? ".on.primary" : ""), { onclick: () => { if (on) { this.leave(); this.client = ""; this.name = ""; this.clientTyped = false; this.render(); } else this.follow(s); } }, on ? "✓ Copie ici" : "Copier ici"));
          })) : null,
        done.length ? h("div.card.soft.recent", h("strong.small", "Dernières exportations"),
          ...done.map((x) => h("div.recent-row", h("div.grow", h("div.strong", x.name || basename(x.dir)), h("div.small.muted", [plural(x.count, "photo"), basename(x.dir), ago(x.at)].join(" · "))), open(x.dir)))) : null,
      ].filter((x): x is HTMLElement => !!x));
    };
    this.paintRecent = paint; paint();
    return box;
  }

  // ---------- qui est sur la carte ? ----------

  /** Regarde quelques photos et vidéos des jours cochés. Rien n'est envoyé : tout se passe sur l'ordinateur. */
  async meet() {
    if (!settings.recognize || !this.source) return;
    const some = (l: Item[], n: number) => l.filter((_, i) => i % Math.max(1, Math.ceil(l.length / n)) === 0);
    const all = this.chosen();
    const paths = [...some(all.filter((i) => i.kind !== "video"), 14), ...some(all.filter((i) => i.kind === "video"), 4)].map((i) => i.path);
    const key = paths.join("\n");
    if (!paths.length || key === this.metFor) return;
    this.metFor = key; this.metState = "cherche"; this.met = null; this.keepFace = null; this.homes = [];
    this.paintMet?.();
    try {
      const r = await api.peopleMeet(paths);
      if (key !== this.metFor) return;
      this.met = r;
      const p = this.mainPerson();
      const homes = p?.name ? await api.reunirHomes(p.id).catch(() => []) : [];
      if (key !== this.metFor) return;
      this.homes = homes ?? []; this.metState = "fait";
    } catch (e) { if (key !== this.metFor) return; this.metState = "erreur"; this.metError = String(e); }
    this.greet();
    if (this.root.querySelector(".imp-cols")) this.render();
  }

  /** La personne la plus présente (vue au moins deux fois, ou sur la moitié des photos regardées). */
  mainPerson(): PersonCard | null {
    const p = [...(this.met?.persons ?? [])].sort((a, b) => b.count - a.count)[0];
    return p && (p.count > 1 || p.count * 2 >= Object.keys(this.met!.photos).length) ? p : null;
  }

  /** Les dossiers que la personne reconnue a déjà (le disque choisi d'abord). */
  private homes: ReunirHome[] = [];
  private home(): ReunirHome | null { return this.homes.find((x) => x.root === this.drive) ?? this.homes.find((x) => x.role !== "archive") ?? null; }
  /** « Elle a déjà un dossier » : proposé, jamais imposé. */
  private homeLine(name: string): HTMLElement[] {
    const x = this.home();
    if (!x || this.photoDest || this.videoDest) return [];
    const where = h("strong", x.folder.split("/").join(" › ")), n = x.shoots ? ` (${plural(x.shoots, "shooting")}, sur ${x.drive})` : ` (sur ${x.drive})`;
    const there = sameName(this.client, x.name) && this.category === x.category && this.drive === x.root;
    if (there) return [h("div.small.met-home", "✓ Ces photos iront dans son dossier, à la suite : ", where, n, ".")];
    return [h("div.small.met-home", `${name} a déjà un dossier : `, where, n, ". ", h("button.mini", { onclick: () => {
      this.leave(); this.client = x.name; this.clientTyped = true; this.category = x.category; this.deadline = defaultDeadline(x.category); this.drive = x.root; this.autoName(); this.render();
    } }, "Ranger dedans"))];
  }

  /** Personne connue : son nom, et le type de son dernier shooting, se remplissent tout seuls. */
  greet() {
    if (this.crew.how === "dossiers") return this.crewTyped();
    const who = this.mainPerson()?.name;
    if (!who || this.clientTyped) return;
    this.client = who;
    const last = this.projects.filter((p) => sameName(p.client, who)).sort((a, b) => b.created - a.created)[0];
    const home = this.home();
    if (home && !this.category && sameName(home.name, who)) { this.category = home.category; this.deadline = defaultDeadline(home.category); }
    if (last && !this.category) { this.category = last.category; this.deadline = defaultDeadline(last.category); }
    this.autoName();
  }

  /** Le nom du projet suit les noms des personnes, tant qu'il n'a pas été écrit à la main. */
  private crewTyped() {
    if (!this.clientTyped && !this.cont) {
      this.client = this.crew.how === "dossiers" ? this.crew.together() : this.mainPerson()?.name ?? "";
      this.autoName();
      for (const [id, v] of [["#imp-client", this.client], ["#imp-name", this.name]]) { const i = this.root.querySelector(id) as HTMLInputElement | null; if (i) i.value = v; }
    }
    this.paintDest?.();
    if (this.root.querySelector("#imp-go")) this.refreshGo();
  }

  private paintMet: (() => void) | null = null;
  metBox(): HTMLElement {
    const box = h("div.met");
    const paint = () => box.replaceChildren(...this.metParts());
    this.paintMet = paint; paint();
    void this.meet();
    return box;
  }
  private metParts(): HTMLElement[] {
    if (!settings.recognize) return [h("div.row.small", h("span.muted.grow", "Je peux reconnaître la personne et remplir son nom. Tout se passe sur cet ordinateur."),
      h("button.small", { title: "53 Mo à télécharger la première fois", onclick: () => { settings.recognize = true; saveSettings(); void this.meet(); } }, "Reconnaître"))];
    if (this.metState === "cherche") return [h("div.small.muted", "Je regarde qui est sur les photos…")];
    if (this.metState === "erreur") return [h("div.small.muted", "Je n'ai pas pu regarder les visages : ", this.metError)];
    const p = this.mainPerson();
    if (!p) return this.metState === "fait" ? [h("div.small.muted", this.met?.persons.length ? "Plusieurs personnes différentes : écrivez le nom vous-même." : "Aucun visage reconnu sur ces photos.")] : [];
    const use = (n: string) => { this.leave(); this.client = n; this.clientTyped = true; this.autoName(); this.render(); };
    const others = this.met!.persons.filter((x) => x.name && x.id !== p.id).slice(0, 4);
    const also = others.length ? [h("div.small.muted", "Aussi sur ces photos : ", ...others.map((o) => h("button.mini", { onclick: () => use(o.name!) }, o.name!)))] : [];
    if (p.name) return [h("div.met-line", faceImg(p), h("div.grow", h("div", "J'ai reconnu ", h("strong", p.name), "."), sameName(this.client, p.name) ? null : h("button.mini", { onclick: () => use(p.name!) }, `Mettre « ${p.name} »`)),
      h("button.small", { onclick: async () => {
        const paths = Object.entries(this.met!.photos).filter(([, v]) => v[0].includes(p.id)).map(([k]) => k);
        try { await api.peopleCorrect("p", paths, p.id, false); } catch (e) { return toast(String(e), "err", 8000); }
        if (sameName(this.client, p.name)) { this.client = ""; this.autoName(); }
        this.metFor = ""; this.render();
      } }, `Ce n'est pas ${p.name}`)), ...this.homeLine(p.name), ...also];
    const keep = this.keepFace ?? (this.category === "perso" || this.category === "client");
    return [h("div.met-line", faceImg(p), h("div.grow", h("div", "Je ne connais pas encore ce visage."),
      h("label.check.small", h("input#imp-keep", { type: "checkbox", checked: keep, onchange: (e: Event) => { this.keepFace = (e.target as HTMLInputElement).checked; } }), "Le retenir sous le nom écrit au-dessus"))), ...also];
  }

  /** Cherche en arrière-plan les photos de la carte déjà présentes sur les disques branchés. */
  async findDoubles() {
    const src = this.source;
    const roots = app.volumes.filter((v) => v.config).map((v) => v.path);
    if (!src || !this.items.length || !roots.length) return;
    this.doublesState = "cherche"; this.render();
    try {
      const r = await api.sourceDoubles(src, this.items.map((i) => [i.path, i.size]), roots);
      if (this.source !== src || !r) return;
      this.doubles = new Map(r.map((d) => [d.path, d])); this.doublesState = "fait";
    } catch { if (this.source !== src) return; this.doublesState = "erreur"; }
    if (this.root.querySelector(".imp-cols")) this.render();
  }

  /** Demande au moteur où ira la copie ; l'écran se remet à jour quand la réponse change. */
  async findPlaces(sel: Item[]) {
    const some = [sel.find((i) => i.kind !== "video"), sel.find((i) => i.kind === "video")].filter((i): i is Item => !!i).map((i) => i.path);
    const req = this.request(some, this.crew.how === "projets" || this.alone() ? this.crew.plan()[0]?.folder : undefined);
    const key = JSON.stringify(req);
    if (key === this.placesFor) return;
    this.placesFor = key;
    const p = this.category && some.length && this.drive ? await api.importPlaces(req).catch(() => null) : null;
    if (key !== this.placesFor) return;
    this.places = p;
    this.paintDest?.();
  }
  private paintDest: (() => void) | null = null;

  /** Disque rangé par nom : chaque personne de la carte a son propre dossier (projects.rs, per_person), même
   *  dans une seule copie. Un mariage reste un seul dossier. */
  private named(): boolean {
    const l = app.volumes.find((v) => v.path === this.drive)?.config?.layout;
    return !!l && layoutTree(l) === "nom" && (this.category === "client" || this.category === "perso") && !this.photoDest && !this.videoDest;
  }
  private alone(): boolean { return this.crew.how === "dossiers" && this.named() && this.crew.plan().length > 0; }
  /** `who` : le projet de cette personne seule (« des shootings différents »). */
  request(files: string[], who?: string) {
    const client = who ?? this.client.trim();
    return {
      files, drive: this.drive, category: this.category ?? "", name: who ?? (this.name.trim() || client), client, date: this.date, deadlineDays: this.deadline, rename: shotPattern(client), notes: "",
      deliverCount: this.deliverCount, assignee: this.assignee, videoName: !this.sameShoot && this.crew.how === "ensemble" ? this.videoName.trim() || null : null,
      photoDest: this.photoDest || null, videoDest: this.videoDest || null, studioLayout: this.studioLayout,
    };
  }

  /** Photos des jours et types cochés, doublons compris. */
  chosen(): Item[] {
    const [fh, fm] = this.from.split(":").map(Number), [th, tm] = this.to.split(":").map(Number);
    const a = fh * 60 + fm, b = th * 60 + tm;
    return this.items.filter((i) => this.days.has(i.day) && i.minutes >= a && i.minutes <= b && !this.skipTypes.has(fileType(i.path, i.kind)));
  }

  /** Sans ceux déjà copiés. */
  fresh(): Item[] {
    return this.chosen().filter((i) => !this.skipDoubles || !this.doubles.has(i.path));
  }

  /** Sans les personnes décochées. */
  selected(): Item[] {
    const out = this.crew.leftOut();
    return this.fresh().filter((i) => !out.has(i.path));
  }

  private ready(sel: Item[]): boolean {
    if (!sel.length || !this.category || !this.destOk() || this.crew.waiting() || this.crew.asking()) return false;
    if (this.crew.how === "projets") return this.crew.named();
    if (this.alone() && !this.crew.named()) return false;
    const both = sel.some((i) => i.kind === "video") && sel.some((i) => i.kind !== "video");
    return !!this.client.trim() && !!this.name.trim() && (!both || this.crew.how !== "ensemble" || this.sameShoot || !!this.videoName.trim());
  }

  /** Affichage simple : ce qu'il reste à répondre avant de copier, en clair à côté du bouton. */
  private reste(sel: Item[]): string {
    if (this.ready(sel)) return "";
    if (!sel.length) return this.chosen().length ? "Tous ces fichiers sont déjà sur vos disques." : "Cochez au moins un jour.";
    const l: string[] = [];
    if (!this.category) l.push("choisir ce que c'est");
    if (this.crew.how === "projets") { if (!this.crew.named()) l.push("écrire le nom de chaque personne"); }
    else if (this.alone() && !this.crew.named()) l.push("écrire le nom de chaque personne");
    else if (!this.client.trim()) l.push("écrire le nom");
    else if (!this.name.trim()) l.push("écrire le nom du projet, dans « Plus d'options »");
    if (this.crew.asking()) l.push("répondre à « C'est le même shooting ? »");
    if (!this.destOk()) l.push(app.disks().length ? "dire ce qu'est le disque" : "brancher le disque où ranger les photos");
    if (this.crew.waiting()) l.push("attendre la fin de la recherche des personnes");
    return "Il reste à " + (l.join(", puis ") || "écrire le nom des vidéos, dans « Plus d'options »") + ".";
  }

  /** Redessine ; le champ où l'on écrit garde la main. */
  render() {
    const a = document.activeElement as HTMLInputElement | null, id = a && this.root.contains(a) ? a.id : "", at = id ? a!.selectionStart : null;
    this.draw();
    const n = id ? this.root.querySelector<HTMLInputElement>("#" + CSS.escape(id)) : null;
    if (n && n !== document.activeElement) { n.focus(); if (at !== null) n.setSelectionRange(at, at); }
  }

  private draw() {
    if (!this.source) return this.renderStart();
    if (this.loading) {
      this.root.replaceChildren(h("div.imp", h("div.loading", h("div.spinner"), "Lecture de ", basename(this.source), " et des heures de prise de vue…")));
      return;
    }
    if (!this.items.length) {
      this.root.replaceChildren(h("div.imp", h("div.card.soft",
        h("h3", "Aucune photo ni vidéo dans ", basename(this.source)),
        this.unsupported.length ? h("p.small", "Fichiers présents mais non pris en charge : ", this.unsupported.map(([e, n]) => `${n} ${e}`).join(", ")) : null,
        h("button", { onclick: () => { this.source = null; this.render(); } }, "← Changer de source"))));
      return;
    }
    const byDay = new Map<string, Item[]>();
    for (const i of this.items) (byDay.get(i.day) ?? byDay.set(i.day, []).get(i.day)!).push(i);
    void this.crew.find();
    const sel = this.selected(), how = this.crew.how, apart = how === "projets" || this.alone();
    // Relu à chaque affichage : un nom de personne tapé change le dossier annoncé.
    const crowd = () => (how === "ensemble" ? [] : this.crew.plan().map((p) => (apart ? p.folder : p.name))), called = () => (apart ? crowd()[0] ?? "" : this.name);
    const selPhotos = sel.filter((i) => i.kind !== "video").length;
    const bytes = sel.reduce((s, i) => s + i.size, 0);

    const dayRows = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => {
      const photos = list.filter((i) => i.kind !== "video");
      const hist = new Array(24).fill(0);
      list.forEach((i) => hist[Math.floor(i.minutes / 60)]++);
      const max = Math.max(...hist);
      const on = this.days.has(day);
      return h("div.day" + (on ? ".on" : ""), { onclick: () => { if (on) this.days.delete(day); else this.days.add(day); if (this.days.size === 1 && !this.cont) this.date = [...this.days][0]; this.render(); } },
        h("input", { type: "checkbox", checked: on }),
        h("div.day-main",
          h("div.strong", dayTitle(day)),
          h("div.muted.small", plural(photos.length, "photo"), " · ", plural(list.length - photos.length, "vidéo"), ` · ${list[0].time} → ${list[list.length - 1].time}`),
          h("div.hist", ...hist.map((n, hr) => h("i", { title: `${hr} h : ${n}`, style: `height:${max ? Math.max(n ? 12 : 0, (n / max) * 100) : 0}%` })))),
        h("div.day-thumbs", ...photos.filter((_, k) => k % Math.max(1, Math.floor(photos.length / 5)) === 0).slice(0, 5).map((p) => h("img", { src: fileUrl("thumb", p.path, p.mtime), loading: "lazy" }))));
    });

    const disks = app.disks();
    if (!this.drive || !disks.some((v) => v.path === this.drive)) this.drive = disks.find((v) => v.config?.name === settings.defaultDrive)?.path ?? disks[0]?.path ?? "";
    const drive = disks.find((v) => v.path === this.drive);
    const both = selPhotos > 0 && sel.length - selPhotos > 0;
    const vName = both && !this.sameShoot && how === "ensemble" ? this.videoName.trim() : null;
    const nVideos = sel.length - selPhotos;
    const auto = (video: boolean) => drive?.config && this.category
      ? [drive.config.name, ...projectPath(this.date, video ? vName ?? called() : called(), drive.config.layout, this.category, video)].join(" › ")
      : "";
    const destBox = h("div.dest");
    const HOW = { choisi: "", appris: "Comme la dernière fois sur ce disque", vu: "Comme vos autres dossiers sur ce disque", studio: "" };
    const destLine = (video: boolean) => {
      const custom = video ? this.videoDest : this.photoDest;
      const place = video ? this.places?.video : this.places?.photo;
      // Chemin complet : c'est exactement là que la copie ira.
      const real = place && (called().trim() || custom) ? [drive?.config?.name ?? "", ...place.dir.slice(this.drive.length).split(/[\\/]/)].filter(Boolean).join(" › ") : "";
      const shown = real || custom || auto(video);
      return h("div",
        h("div.dest-line",
          h("span.small.muted", video ? "Vidéos" : "Photos"),
          h("div.path.grow", shown || "Choisissez le type, le nom et le disque, ou un dossier à la main"),
          h("button.small", { onclick: async () => {
            const p = await pickFolder(video ? "Dossier où copier les vidéos" : "Dossier où copier les photos");
            if (p) { this.leave(); if (video) this.videoDest = p; else this.photoDest = p; this.render(); }
          } }, "Modifier…"),
          custom ? h("button.small", { title: "Revenir au rangement automatique", onclick: () => { this.leave(); if (video) this.videoDest = ""; else this.photoDest = ""; this.render(); } }, "↺ Auto") : null),
        place && HOW[place.how] ? h("div.small.dest-how", "✓ ", HOW[place.how]) : null);
    };
    const paintDest = () => {
      const studio = [this.places?.photo, this.places?.video].some((p) => p?.how === "studio");
      destBox.replaceChildren(h("span.muted.small", "Rangé dans (vous pouvez modifier)"),
        ...[selPhotos ? destLine(false) : null, nVideos ? destLine(true) : null].filter((x): x is HTMLElement => !!x),
        ...(crowd().length ? [h("div.small.muted.crew-dest", apart ? `Un dossier comme celui-ci pour chaque personne : ${crowd().join(", ")}.` : `Dedans, un dossier par personne : ${crowd().join(", ")}.`)] : []),
        ...(this.places?.habit && !this.photoDest && !this.videoDest
          ? [h("button.small.dest-swap", { onclick: () => { this.studioLayout = !studio; this.render(); } }, studio ? "Ranger comme mes autres dossiers" : "Utiliser plutôt le rangement de Studio 8")] : []));
    };
    this.paintDest = paintDest;
    paintDest();
    void this.findPlaces(sel);

    const simple = settings.affichage === "simple", faces = this.category === "perso" || this.category === "client";
    const typeBtns = (["mariage", "evenement", "client", "perso"] as Category[]).map((c) => h("button.type." + c + (this.category === c ? ".on" : ""), { onclick: () => {
      this.leave(); this.category = c; this.deadline = defaultDeadline(c); this.autoName(); this.render();
      setTimeout(() => (this.root.querySelector(simple ? "#imp-client" : "#imp-name") as HTMLInputElement)?.focus({ preventScroll: simple }), 0);
    } }, h("span.type-ico", CATEGORY_ICON[c]), h("span", CATEGORY_LABEL[c]), h("span.small.muted", !defaultDeadline(c) ? "sans délai" : c === "perso" ? `modèles · ${defaultDeadline(c)} j` : `livraison ${defaultDeadline(c)} j`)));
    const nameHint = h("span#imp-hint.hint");
    const paintHint = () => { nameHint.textContent = how === "dossiers" ? "Le nom du projet. Les fichiers, eux, porteront le nom de chaque personne." : this.client.trim() ? `Les fichiers s'appelleront ${shotNames(this.client, (sel[0]?.path.split(".").pop() ?? "NEF").toUpperCase())}` : "Obligatoire : c'est le nom que porteront les photos et les vidéos."; };
    paintHint();
    const personField = h("div.who-field", h("label.field", h("span", `Nom du ${this.category ? personLabel(this.category).toLowerCase() : "modèle ou du client"} (obligatoire)`), h("input#imp-client", { id: "imp-client", type: "text", value: this.client, list: "who-known", placeholder: this.category ? personPlaceholder(this.category) : "Awa", oninput: (e: Event) => {
      const was = this.cont; this.leave();
      this.client = (e.target as HTMLInputElement).value;
      this.clientTyped = !!this.client.trim();
      if (was) { this.autoName(); return this.render(); }
      if (this.autoName()) { const n = this.root.querySelector("#imp-name") as HTMLInputElement | null; if (n) n.value = this.name; }
      paintHint(); this.refreshGo();
    } }), nameHint, whoKnown()), this.crew.active() || simple ? null : this.metBox());

    const hours = h("div.row.wrap",
        h("label.field.inline", h("span", "De"), h("input", { type: "time", value: this.from, onchange: (e: Event) => { this.from = (e.target as HTMLInputElement).value || "00:00"; this.render(); } })),
        h("label.field.inline", h("span", "à"), h("input", { type: "time", value: this.to, onchange: (e: Event) => { this.to = (e.target as HTMLInputElement).value || "23:59"; this.render(); } })),
        h("button.small", { onclick: () => { this.from = "00:00"; this.to = "23:59"; this.render(); } }, "Toute la journée"));
    const unsupported = this.unsupported.length ? h("div.card.err.small",
        "Non importés (format non pris en charge) : ", this.unsupported.map(([e, n]) => `${n} ${e}`).join(", "),
        ". Copiez-les à la main avant de formater la carte.") : null;
    const nameField = apart ? null : h("label.field", h("span", "Nom du projet (libre)"), h("div.row",
        h("input#imp-name", { id: "imp-name", type: "text", value: this.name, placeholder: this.category === "mariage" ? "Mariage Kouamé & Ama" : this.category === "evenement" ? "Anniversaire Awa 30 ans" : this.category === "perso" ? "Shooting perso - Awa" : "Shooting studio Awa", oninput: (e: Event) => { const was = this.cont; this.leave(); this.name = (e.target as HTMLInputElement).value; this.nameAuto = !this.name.trim(); if (was) this.render(); else this.refreshGo(); } }),
        h("button.claude", { title: "Claude regarde quelques photos et propose le type et le nom", onclick: () => this.askClaude() }, "✦ Suggérer")));
    const reason = this.aiReason ? h("div.small.ai-reason", "✦ ", this.aiReason) : null;
    const sameBox = both && how === "ensemble" ? h("div.card.soft.same-shoot",
        h("div.strong.small", "Les photos et les vidéos, c'est le même shooting ?"),
        h("div.row",
          h("button.small" + (this.sameShoot ? ".on.primary" : ""), { onclick: () => { this.sameShoot = true; this.render(); } }, "Oui, même shooting"),
          h("button.small" + (!this.sameShoot ? ".on.primary" : ""), { onclick: () => { this.sameShoot = false; this.render(); setTimeout(() => (this.root.querySelector("#imp-vname") as HTMLInputElement)?.focus(), 0); } }, "Non, deux projets")),
        this.sameShoot
          ? h("div.small.muted", "Même nom pour les deux, chacun dans son dossier (voir « Rangé dans » plus bas).")
          : h("label.field", h("span", "Nom du projet vidéo"), h("input#imp-vname", { id: "imp-vname", type: "text", value: this.videoName, placeholder: "Clip, making-of…", oninput: (e: Event) => { this.videoName = (e.target as HTMLInputElement).value; this.refreshGo(); } }))) : null;
    const dateRow = this.cont ? h("div.card.soft.small", "Ces fichiers s'ajoutent à ", h("strong", this.cont.p.name), ". Son délai et ses réglages ne changent pas.") : h("div.row.wrap",
        h("label.field.inline", h("span", "Date du shooting"), h("input", { type: "date", value: this.date, onchange: (e: Event) => { this.date = (e.target as HTMLInputElement).value || this.date; this.render(); } })),
        this.category ? h("label.field.inline", h("span", this.category === "perso" ? "Délai" : "Délai de livraison"), h("input.num", { type: "number", min: 1, max: 365, value: this.deadline ?? "", onchange: (e: Event) => { const v = +(e.target as HTMLInputElement).value; this.deadline = v > 0 ? v : null; } }), h("span.muted", "jours après le shooting"),
          h("button.small", { title: "Livraison express : 2 semaines après le shooting", onclick: () => { this.deadline = 14; this.render(); } }, "Express 2 sem.")) : null);
    const deliverRow = this.category && !this.cont ? h("div.row.wrap",
        h("label.field.inline", h("span", "Photos à livrer"), h("input.num", { type: "number", min: 1, max: 2000, placeholder: "ex. 8", value: this.deliverCount ?? "", onchange: (e: Event) => { const v = Math.round(+(e.target as HTMLInputElement).value); this.deliverCount = v > 0 ? v : null; } }), h("span.muted.small", "facultatif, à remplir plus tard si besoin")),
        h("label.field.inline", h("span", "Qui retouche"), h("input", { type: "text", list: "imp-people", placeholder: "Nom", value: this.assignee, onchange: (e: Event) => { this.assignee = (e.target as HTMLInputElement).value.trim(); } }),
          h("datalist#imp-people", ...people().map((n) => h("option", { value: n }))))) : null;
    const diskField = h("label.field", h("span", "Disque de destination"),
        disks.length ? h("select", { onchange: (e: Event) => { this.leave(); this.drive = (e.target as HTMLSelectElement).value; this.render(); } }, ...disks.map((v) => h("option", { value: v.path, selected: v.path === this.drive }, `${v.config?.name ?? v.name} · ${roleLabel(v)}`)))
          : h("div.card.err.small", "Aucun disque externe branché. Branchez le disque où ranger le shooting."),
        drive ? rolePicker(drive, () => this.render()) : null,
        drive && !drive.config ? h("span.hint", "Dites d'abord si ce disque est un baladeur (disque de travail) ou une archive.") : null);
    const what = simple && sel.length ? [selPhotos ? plural(selPhotos, "photo") : "", nVideos ? plural(nVideos, "vidéo") : ""].filter(Boolean).join(" et ") : plural(sel.length, "fichier");
    const goBtn = h("button.primary.big#imp-go", { id: "imp-go", disabled: !this.ready(sel), onclick: () => this.run() }, sel.length ? `${this.cont ? "Ajouter" : "Copier"} ${what}` : "Copier");
    const head = h("div.imp-head", h("button", { onclick: () => { this.source = null; this.render(); } }, "← Changer de source"), h("h2", "Importer depuis ", h("span.accent", basename(this.source))), h("div.grow"),
      h("span.muted", plural(this.items.length, "fichier"), simple ? "" : " sur la source"));

    if (simple) {
      // Trois questions de haut en bas, le reste replié, et un seul bouton doré toujours visible.
      const needDisk = !drive?.config, opt = (titre: string, ...x: (HTMLElement | null)[]) => x.some(Boolean) ? h("div.imp-opt", h("h3", titre), ...x) : null;
      if (!faces) void this.meet();
      this.root.replaceChildren(h("div.imp", head, h("div.imp-cols.imp-pas",
        h("section.imp-col", h("h2.pas", h("i", "1"), "Quelles photos ?"), h("div.days", ...dayRows), this.doublesBox(), unsupported),
        h("section.imp-col", h("h2.pas", h("i", "2"), "C'est quoi ?"), h("div.types", ...typeBtns),
          apart ? h("p.muted", "Écrivez le nom de chaque personne sur sa fiche, juste en dessous.") : personField,
          this.cont ? dateRow : null, needDisk ? diskField : null),
        this.category && !faces ? null : h("section.imp-col", h("h2.pas", h("i", "3"), "Qui est sur les photos ?"),
          faces ? [this.crew.active() ? null : this.metBox(), this.crew.box(this.metState === "erreur")] : h("p.muted", "Dites d'abord ce que c'est. Pour un client ou un shooting perso, je cherche les personnes.")),
        h("details.imp-plus", { open: this.plus, ontoggle: (e: Event) => { this.plus = (e.target as HTMLDetailsElement).open; } }, h("summary", "Plus d'options"),
          opt("Les fichiers", this.typeChooser(), hours),
          opt("Le projet", nameField, reason, sameBox, this.cont ? null : dateRow, deliverRow, this.category && !faces ? this.metBox() : null),
          opt("Le rangement", needDisk ? null : diskField, sel.length ? destBox : null),
          opt("Une autre carte du même shooting", this.recentBox())),
        h("div.imp-go", h("div.grow", h("div#imp-reste.strong", { title: "Aller à la question", onclick: () => {
          const q = !this.category ? ".types" : !apart && !this.client.trim() ? "#imp-client" : this.crew.asking() ? ".crew-q" : apart ? ".crew-list" : ".days";
          this.root.querySelector(q)?.scrollIntoView({ behavior: "smooth", block: "center" });
        } }, this.reste(sel)), h("div.small.muted", sel.length ? `${fmtSize(bytes)}${drive ? ` · sur « ${drive.config?.name ?? drive.name} »` : ""}` : "")), goBtn))));
      return;
    }

    this.root.replaceChildren(h("div.imp", head,
      h("div.imp-cols",
        h("section.imp-col",
          h("h3", "1. Quelles photos ?"),
          h("div.days", ...dayRows),
          hours,
          this.typeChooser(),
          h("div.card.soft.sum", h("strong", plural(selPhotos, "photo")), " et ", h("strong", plural(sel.length - selPhotos, "vidéo")), " · ", fmtSize(bytes),
            !sel.length ? h("div.small.muted", this.chosen().length ? "Tous ces fichiers sont déjà sur vos disques." : "Cochez au moins un jour.") : null),
          this.doublesBox(),
          unsupported,
          this.recentBox()),
        h("section.imp-col",
          h("h3", "2. C'est quoi ?"),
          apart ? null : personField,
          h("div.types", ...typeBtns),
          this.crew.box(this.metState === "erreur"),
          nameField, reason, sameBox, dateRow, deliverRow, diskField,
          sel.length ? destBox : null,
          goBtn),
      )));
  }

  /** Nom du dossier d'après le client ou le modèle (et le type), tant qu'il n'a pas été tapé. Vrai si le nom a changé. */
  autoName(): boolean {
    if (!this.nameAuto) return false;
    const n = this.client.trim();
    if (n === this.name) return false;
    this.name = n;
    return true;
  }

  /** Photos de la carte déjà copiées : combien, où, et les recopier ou non. */
  doublesBox(): HTMLElement | null {
    if (this.doublesState === "cherche") return h("div.card.soft.small.doubles", h("span.muted", "Recherche des photos déjà copiées sur vos disques… Vous pouvez continuer."));
    if (this.doublesState === "erreur") return h("div.card.soft.small.doubles", h("span.muted", "Impossible de chercher les photos déjà copiées."), h("button.small", { onclick: () => void this.findDoubles() }, "Réessayer"));
    if (this.doublesState !== "fait") return null;
    const list = this.chosen().map((i) => this.doubles.get(i.path)).filter((d): d is SourceDouble => !!d);
    if (!list.length) return this.chosen().length ? h("div.card.soft.small.doubles", h("span.muted", "✓ Aucun de ces fichiers n'est déjà sur vos disques branchés.")) : null;
    const places = new Map<string, SourceDouble[]>();
    for (const d of list) { const k = d.onSource ? "" : d.at.replace(/[\\/][^\\/]*$/, ""); (places.get(k) ?? places.set(k, []).get(k)!).push(d); }
    const rows = [...places].sort((a, b) => b[1].length - a[1].length);
    const nice = (dir: string) => { const v = app.volumes.find((x) => dir.startsWith(x.path)); return v ? [v.config?.name ?? v.name, ...dir.slice(v.path.length).split(/[\\/]/)].filter(Boolean).join(" › ") : dir; };
    const une = settings.affichage !== "simple" ? null : h("div.dup-une", h("span.grow", `${list.length} déjà ${list.length > 1 ? "copiés" : "copié"} : ${this.skipDoubles ? list.length > 1 ? "ils ne seront pas recopiés" : "il ne sera pas recopié" : list.length > 1 ? "ils seront copiés une deuxième fois" : "il sera copié une deuxième fois"}.`),
      h("button.small", { onclick: () => { this.dups = !this.dups; this.render(); } }, this.dups ? "Cacher" : "Voir"));
    if (une && !this.dups) return une;
    return h("div.card.soft.doubles", une,
      une ? null : h("div.strong", `${plural(list.length, "fichier")} déjà ${list.length > 1 ? "copiés" : "copié"}`),
      ...rows.slice(0, 5).map(([dir, l]) => h("div.dup-row", h("span.dup-n", String(l.length)),
        h("span.grow", dir ? nice(dir) : "En double sur la carte elle-même"),
        h("button.mini", { onclick: () => void reveal(l[0].at) }, "Voir"))),
      rows.length > 5 ? h("div.small.muted", `et ${plural(rows.length - 5, "autre dossier", "autres dossiers")}`) : null,
      h("label.check", h("input#imp-doubles", { type: "checkbox", checked: this.skipDoubles, onchange: (e: Event) => { this.skipDoubles = (e.target as HTMLInputElement).checked; this.render(); } }), "Ne pas les recopier"));
  }

  private soon = 0;
  refreshGo() {
    // Le nom change à chaque lettre : on attend une courte pause avant de redemander la place.
    clearTimeout(this.soon);
    this.soon = window.setTimeout(() => void this.findPlaces(this.selected()), 250);
    const b = this.root.querySelector("#imp-go") as HTMLButtonElement | null;
    if (b) b.disabled = !this.ready(this.selected());
    const reste = this.root.querySelector("#imp-reste"); if (reste) reste.textContent = this.reste(this.selected());
  }

  destOk(): boolean {
    const sel = this.selected(), cfg = app.volumes.find((v) => v.path === this.drive)?.config;
    return (!sel.some((i) => i.kind !== "video") || !!this.photoDest || !!cfg) && (!sel.some((i) => i.kind === "video") || !!this.videoDest || !!cfg);
  }

  /** Cases à cocher par type de fichier, avec raccourcis « Tout / Photos seulement / Vidéos seulement ». */
  typeChooser(): HTMLElement {
    const counts = new Map<string, { n: number; video: boolean }>();
    for (const i of this.items) {
      if (!this.days.has(i.day)) continue;
      const t = fileType(i.path, i.kind);
      const c = counts.get(t) ?? { n: 0, video: i.kind === "video" };
      c.n++; counts.set(t, c);
    }
    const types = [...counts.entries()].sort((a, b) => Number(a[1].video) - Number(b[1].video) || b[1].n - a[1].n);
    if (!types.length) return h("div");
    const only = (video: boolean | null) => {
      this.skipTypes = new Set(video === null ? [] : types.filter(([, c]) => c.video !== video).map(([t]) => t));
      this.render();
    };
    return h("div.card.soft.types-pick",
      h("div.row.wrap", h("strong.small", "Types de fichiers"), h("div.grow"),
        h("button.small", { onclick: () => only(null) }, "Tout"),
        h("button.small", { onclick: () => only(false) }, "Photos seulement"),
        h("button.small", { onclick: () => only(true) }, "Vidéos seulement")),
      h("div.row.wrap", ...types.map(([t, c]) => h("label.check.type-chip", h("input", { type: "checkbox", checked: !this.skipTypes.has(t), onchange: (e: Event) => {
        if ((e.target as HTMLInputElement).checked) this.skipTypes.delete(t); else this.skipTypes.add(t);
        this.render();
      } }), `${t} · ${c.n}`))));
  }

  renderStart() {
    const cards = app.volumes.filter((v) => v.isCard);
    this.root.replaceChildren(h("div.imp.start",
      h("h2", "Importer un shooting"),
      h("p.muted", "Branchez une carte : Sixtine Studio 8 l'ouvre ici automatiquement. Pour une séance en connecté, choisissez le dossier de capture."),
      h("div.sources",
        ...cards.map((c: Volume) => h("button.source", { onclick: () => this.start(c.path) }, h("span.big", "▣"), h("strong", c.name), h("span.muted.small", "Carte mémoire"))),
        h("button.source", { onclick: async () => { const p = await pickFolder("Dossier à importer (capture en connecté, carte, dossier)"); if (p) this.start(p); } }, h("span.big", "📁"), h("strong", "Choisir un dossier…"), h("span.muted.small", "Capture en connecté, autre source"))),
      !isTauri ? h("button.small", { onclick: () => this.start("/Volumes/NIKON Z 6_2") }, "Démo") : null));
  }

  async askClaude() {
    const sel = this.selected();
    if (!sel.length) return toast("Cochez d'abord les jours à importer");
    if (!settings.claudeKey && isTauri) return toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000);
    const btn = this.root.querySelector("button.claude") as HTMLButtonElement;
    btn.disabled = true; btn.textContent = "✦ Claude regarde…";
    try {
      const s = await api.aiSuggestImport(settings.claudeKey, sel.map((i) => i.path), this.name);
      this.leave(); this.category = s.category; this.name = s.projectName; this.nameAuto = false; this.aiReason = s.reason; this.deadline = defaultDeadline(s.category);
    } catch (e) { toast(String(e), "err", 8000); }
    this.render();
  }

  async run() {
    const sel = this.selected();
    if (!this.ready(sel)) return;
    const how = this.crew.how, left = this.crew.left(), fresh = this.fresh().length;
    // Tout ce dont la copie a besoin est figé ici : on peut préparer un autre import pendant ce temps.
    const c = {
      category: this.category, name: this.name.trim(), date: this.date, deadline: this.cont ? null : this.deadline, drive: this.drive,
      photoDest: this.photoDest, assignee: this.assignee, source: this.source,
      skipped: this.chosen().length - fresh,
    };
    // JPEG dont le RAW est déjà sur le disque (pas recopié) : il prendra le numéro de ce RAW.
    const stem = (p: string) => p.replace(/\.[^.\\/]+$/, "").toLowerCase();
    const paths = new Set(sel.map((i) => i.path)), stems = new Set(sel.map((i) => stem(i.path)));
    const known = [...this.doubles.values()].filter((d) => !d.onSource && !paths.has(d.path) && stems.has(stem(d.path))).map((d) => [d.path, d.at]);
    if (this.crew.active()) void this.crew.remember();
    if (how === "projets") return this.runEach(known, left, c.skipped);
    const req = { ...this.request([...paths]), known, groups: how === "dossiers" ? this.crew.groups() : [] };
    if (how === "dossiers" || !(sel.some((i) => i.kind === "video") && sel.some((i) => i.kind !== "video"))) req.videoName = null;
    // Le visage inconnu prend le nom écrit : il sera reconnu à la prochaine carte.
    const face = this.mainPerson();
    if (!this.crew.active() && face && !face.name && (this.keepFace ?? (c.category === "perso" || c.category === "client"))) void api.peopleName("p", [face.id], this.client.trim()).catch(() => {});
    this.copies++;
    const box = h("div.imp-run", h("h3", "Copie vérifiée en cours…"),
      h("p.muted", "La progression s'affiche en bas à droite. Ne débranchez pas la carte ni le disque."),
      h("button", { onclick: () => { this.source = null; this.render(); } }, "Préparer un autre import pendant la copie"));
    this.root.querySelector(".imp-cols")!.replaceWith(box);
    try {
      const r = await runJob(`Import « ${c.name} » · ${plural(sel.length, "fichier")}`, (job) => api.importShoot(req, job),
        (x) => `${plural(x.report.copied, "fichier copié", "fichiers copiés")}${x.report.failed.length ? ` · ${x.report.failed.length} en échec` : ""}`);
      if (c.assignee && !settings.team.people.includes(c.assignee)) { settings.team.people.push(c.assignee); saveSettings(); }
      const usedCfg = app.volumes.find((v) => v.path === c.drive)?.config;
      if (usedCfg) { settings.defaultDrive = usedCfg.name; saveSettings(); }
      const rep = r.report;
      const photoDir = r.photoDir;
      noteImport(photoDir, r.videoDir);
      void arrive([photoDir, r.videoDir, ...(r.dirs ?? [])]);
      learnAct("import", c.source ?? "", photoDir ?? r.videoDir ?? "", rep.copied, c.category ?? undefined);
      const photos = sel.filter((i) => i.kind !== "video");
      // Photos directement dans le dossier du client (rawInRoot), sinon dans le 1er sous-dossier (ancien réglage).
      const sub = rawSubdir(usedCfg?.layout);
      const rawDir = r.rawDir || (photoDir ? (sub && !c.photoDest ? join(photoDir, sub) : photoDir) : "");
      // Les aperçus se préparent pendant qu'on lit le résultat : le tri sera fluide.
      const homes = homesOf(r.rawDirs?.length ? r.rawDirs : rawDir ? [rawDir] : [], [...(r.dirs ?? []), ...(photoDir ? [photoDir] : [])], c.name), deep = how === "dossiers" && homes.length < 2;
      for (const x of homes) api.listFolder(x.dir, deep).then((l) => api.warmCache(l.filter((e) => e.kind !== "video").map((e) => e.path))).catch(() => {});
      if (rep.failed.length) toast(`Import « ${c.name} » : ${plural(rep.failed.length, "fichier")} en échec`, "err", 9000);
      else toast(`Import « ${c.name} » terminé et vérifié`, "ok", 5000);
      const bad = rep.failed.length;
      const warning = `${plural(bad, "fichier n'a pas été copié", "fichiers n'ont pas été copiés")} : ne formatez pas la carte`;
      notify("Sixtine Studio 8", `Import « ${c.name} » terminé : ${plural(rep.copied, "fichier copié", "fichiers copiés")}${bad ? `. ${warning}` : ""}`);
      if (!bad && c.category !== "perso") void proposerArchive(r.dirs?.length ? r.dirs : [photoDir, r.videoDir].filter((x): x is string => !!x), c.name);
      if (!box.isConnected) { // l'utilisateur prépare déjà un autre import
        if (bad) {
          const m = modal(`Import « ${c.name} »`);
          m.body.append(h("p", h("strong", warning + ".")), h("p", "Les photos et vidéos ci-dessous sont encore seulement sur la carte. Relancez l'import de cette carte pour les copier."), failedList(rep.failed));
          m.foot.append(h("button.primary", { onclick: () => m.close() }, "Compris"));
        }
        return;
      }
      this.done = !bad;
      box.replaceChildren(
        h("div.done-ico", bad ? { style: "background:color-mix(in srgb, var(--red) 25%, transparent);color:var(--red)" } : {}, bad ? "!" : "✓"),
        bad ? h("p.err-text", h("strong", warning + ".")) : h("h3", "Copie terminée et vérifiée"),
        c.skipped ? h("p.muted", `${plural(c.skipped, "fichier")} déjà sur vos disques ou en double sur la carte : pas ${c.skipped > 1 ? "recopiés" : "recopié"}.`) : null,
        left ? h("p.crew-left", left) : null,
        how === "dossiers" ? h("p.muted", `Un dossier par personne : ${req.groups.map((g) => `${g.folder} (${g.files.length})`).join(", ")}.`) : null,
        h("p", plural(rep.copied, "fichier copié", "fichiers copiés"), rep.skipped ? ` · ${rep.skipped} déjà présents` : "", " · ", fmtSize(rep.bytes)),
        bad ? failedList(rep.failed) : null,
        c.deadline ? h("p.muted", `Compte à rebours lancé : ${c.category === "perso" ? "photos au modèle" : "livraison"} le ${fmtDate(dueDate({ shootDate: c.date, created: Date.now(), deadlineDays: c.deadline })!)} (${plural(c.deadline, "jour")} après le shooting). Vous serez prévenu si le projet n'avance pas.`) : null,
        h("div.row.center",
          photoDir ? h("button.primary", { onclick: () => openMany(homes) }, "Trier maintenant") : null,
          photoDir && photos.length ? h("button", { onclick: () => void exportMany(homes, deep) }, homes.length > 1 ? "Exporter des JPEG pour chacun…" : `Exporter des JPEG pour le ${personLabel(c.category).toLowerCase()}…`) : null,
          h("button", { onclick: () => { this.source = null; this.render(); } }, "Terminer")),
      );
      if (photoDir && photos.length && c.category !== "perso") {
        box.append(h("p.small.muted", "Astuce : « Exporter des JPEG » prépare la sélection client avec filigrane en un clic."));
      }
    } catch (e) {
      toast(`Import « ${c.name} » impossible : ` + e, "err", 9000);
      if (box.isConnected) this.render();
    } finally {
      this.copies--;
      void this.loadProjects();
    }
  }

  /** Des shootings différents : un projet par personne cochée, copiés l'un après l'autre. */
  private async runEach(known: string[][], left: string, skipped: number) {
    // Tout est figé avant la première copie : on peut préparer un autre import pendant ce temps.
    (this.root.querySelector("#imp-go") as HTMLButtonElement).disabled = true;
    const source = this.source, category = this.category!, assignee = this.assignee, cfg = app.volumes.find((v) => v.path === this.drive)?.config;
    const todo = await Promise.all(this.crew.plan().map(async (p) => {
      const req = { ...this.request(p.files, p.folder), rename: shotPattern(p.name), known };
      // « À vérifier » : ni client, ni délai, et les noms de la carte pour s'y retrouver.
      if (!p.id) Object.assign(req, { client: "", rename: null, deadlineDays: null, deliverCount: null });
      // Un dossier choisi à la main qui ne range pas de séances : chacun a le sien dedans.
      const at = req.photoDest || req.videoDest ? await api.importPlaces(req).catch(() => null) : null;
      if (req.photoDest && at?.photo?.dir === req.photoDest) req.photoDest = join(req.photoDest, p.name);
      if (req.videoDest && at?.video?.dir === req.videoDest) req.videoDest = join(req.videoDest, p.name);
      return { ...p, req };
    }));
    this.copies++;
    const lines = todo.map((p) => h("div.row", h("strong.grow", p.name), h("span.small.muted", plural(p.files.length, "fichier")))), rows = h("div.crew-done", ...lines);
    const box = h("div.imp-run", h("h3", "Copie vérifiée en cours…"), h("p.muted", "Un projet par personne, l'un après l'autre. Ne débranchez pas la carte ni le disque."), rows,
      h("button", { onclick: () => { this.source = null; this.render(); } }, "Préparer un autre import pendant la copie"));
    this.root.querySelector(".imp-cols")?.replaceWith(box);
    const failed: [string, string][] = [], faits: string[] = [], homes: PhotoHome[] = [];
    let copied = 0, bytes = 0, refused = 0;
    for (const [i, p] of todo.entries()) {
      const row = lines[i];
      try {
        const r = await runJob(`Import « ${p.name} » · ${plural(p.files.length, "fichier")}`, (job) => api.importShoot(p.req, job), (x) => plural(x.report.copied, "fichier copié", "fichiers copiés"));
        copied += r.report.copied; bytes += r.report.bytes; failed.push(...r.report.failed);
        noteImport(r.photoDir, r.videoDir); void arrive([r.photoDir, r.videoDir]); if (!r.report.failed.length) faits.push(...[r.photoDir, r.videoDir].filter((x): x is string => !!x));
        learnAct("import", source ?? "", r.photoDir ?? r.videoDir ?? "", r.report.copied, category);
        const dir = r.rawDir ?? r.photoDir ?? r.videoDir;
        if (r.rawDir) homes.push({ dir: r.rawDir, base: r.photoDir ?? r.rawDir, name: p.name });
        if (r.rawDir) api.listFolder(r.rawDir, false).then((l) => api.warmCache(l.filter((e) => e.kind !== "video").map((e) => e.path))).catch(() => {});
        row.lastElementChild!.textContent = `${r.report.failed.length ? "!" : "✓"} ${plural(r.report.copied, "fichier copié", "fichiers copiés")}`;
        if (dir) row.append(h("button.small", { onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: dir })) }, "Trier"));
      } catch (e) {
        // Une personne refusée (même nom qu'un autre client…) n'empêche pas les autres.
        refused++;
        row.lastElementChild!.textContent = "✗ pas copié"; row.classList.add("err-text");
        row.after(h("div.small.err-text", `${p.name} : ${e}`));
      }
    }
    if (assignee && !settings.team.people.includes(assignee)) settings.team.people.push(assignee);
    if (cfg) settings.defaultDrive = cfg.name;
    saveSettings();
    const bad = failed.length || refused, warning = "Tout n'a pas été copié : ne formatez pas la carte";
    toast(bad ? warning : `${plural(todo.length, "shooting copié", "shootings copiés")} et ${todo.length > 1 ? "vérifiés" : "vérifié"}`, bad ? "err" : "ok", bad ? 9000 : 5000);
    notify("Sixtine Studio 8", bad ? warning : `Import terminé : ${plural(copied, "fichier copié", "fichiers copiés")}`);
    const report = [
      bad ? h("p.err-text", h("strong", warning + ".")) : h("h3", "Copie terminée et vérifiée"),
      left ? h("p.crew-left", left) : null,
      skipped ? h("p.muted", `${plural(skipped, "fichier")} déjà sur vos disques ou en double sur la carte : pas ${skipped > 1 ? "recopiés" : "recopié"}.`) : null,
      h("p", plural(copied, "fichier copié", "fichiers copiés"), " · ", fmtSize(bytes)), rows,
      failed.length ? failedList(failed) : null,
    ].filter((x): x is HTMLElement => !!x);
    if (box.isConnected) box.replaceChildren(h("div.done-ico", bad ? { style: "background:color-mix(in srgb, var(--red) 25%, transparent);color:var(--red)" } : {}, bad ? "!" : "✓"), ...report,
      h("div.row.center",
        homes.length ? h("button.primary", { onclick: () => openMany(homes) }, "Trier maintenant") : null,
        homes.length ? h("button", { onclick: () => void exportMany(homes) }, homes.length > 1 ? "Exporter des JPEG pour chacun…" : "Exporter des JPEG…") : null,
        h("button", { onclick: () => { this.source = null; this.render(); } }, "Terminer")));
    else if (bad) { const m = modal("Import de la carte"); m.body.append(...report); m.foot.append(h("button.primary", { onclick: () => m.close() }, "Compris")); }
    this.copies--;
    if (!bad && category !== "perso") void proposerArchive(faits, todo.length > 1 ? plural(todo.length, "shooting") : todo[0].name);
    void this.loadProjects();
  }
}
