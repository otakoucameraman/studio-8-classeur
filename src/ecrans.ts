// Fenêtres : panneaux qu'on élargit ou qu'on cache, dispositions enregistrées, deuxième écran (la page de celui-ci : ecran2.ts).
import { dire2, entendre1, type Etat, fermer, ouvrir, poserImage, type Vue } from "./ecran-fil";
import { icon } from "./icons";
import { askName, closeMenu, contextMenu, type MenuItem } from "./menu";
import { h, saveSettings, settings, toast } from "./ui";

/** Une disposition : largeurs changées, panneaux cachés, deuxième écran ouvert ou non. */
export interface Disposition { tailles: Record<string, number>; caches: string[]; ecran: boolean }

// ---------- panneaux ----------

/** Un panneau : `id` = « onglet.côté ». Sa taille est la variable CSS --g, --d, --m ou --h de `boite`, sa classe `hors` dit qu'il est caché. */
interface Panneau { id: string; nom: string; boite: HTMLElement; base: number; min: number; max?: number; hors: string; fixe?: boolean; cacher?: (oui: boolean) => void; barre: HTMLElement }
const tous = new Map<string, Panneau>();
const cote = (id: string) => id.split(".")[1];
const cache = (p: Panneau) => p.boite.classList.contains(p.hors);
/** La page de Looks suit ; les grilles de vignettes se rangent toutes seules. */
const suivre = (p: Panneau) => p.boite.dispatchEvent(new Event("looks-page"));

function taille(p: Panneau, v: number | null) {
  const t = settings.fenetres.tailles;
  if (v === null) delete t[p.id]; else t[p.id] = Math.round(Math.min(Math.max(v, p.min), Math.max(p.min, p.max ?? innerWidth * 0.45)));
  p.boite.style.setProperty("--" + cote(p.id), (t[p.id] ?? p.base) + "px"); suivre(p);
}
function cacher(p: Panneau, oui: boolean) {
  if (cache(p) !== oui) { if (p.cacher) p.cacher(oui); else p.boite.classList.toggle(p.hors, oui); }
  const l = settings.fenetres.caches.filter((x) => x !== p.id); settings.fenetres.caches = cache(p) ? [...l, p.id] : l;
  suivre(p);
}
/** Pose un panneau réglable : une barre à tirer sur son bord, avec une flèche pour le cacher ou le remontrer. */
export function panneau(o: Omit<Panneau, "barre" | "hors"> & { hors?: string }) {
  const c = cote(o.id), haut = c === "h", dir = c === "g" || c === "m" ? 1 : -1;
  const bouton = h("button", { tabindex: -1, onpointerdown: (e: Event) => e.stopPropagation(), ondblclick: (e: Event) => e.stopPropagation(), onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); cacher(p, !cache(p)); saveSettings(); } });
  const barre = h(`div.tirette.${c}`, o.fixe ? {} : { ondblclick: () => { taille(p, null); saveSettings(); }, onpointerdown: (e: PointerEvent) => {
    if (e.button || cache(p)) return; e.preventDefault();
    const x = haut ? e.clientY : e.clientX, avant = settings.fenetres.tailles[p.id] ?? p.base, el = e.currentTarget as HTMLElement; el.setPointerCapture(e.pointerId); el.classList.add("on");
    // Une seule mise en page par image affichée, même avec une souris très rapide.
    let raf = 0, va = avant; el.onpointermove = (m) => { va = avant + dir * ((haut ? m.clientY : m.clientX) - x); raf ||= requestAnimationFrame(() => { raf = 0; taille(p, va); }); };
    el.onlostpointercapture = () => { el.onpointermove = el.onlostpointercapture = null; el.classList.remove("on"); cancelAnimationFrame(raf); if (va !== avant) { taille(p, va); saveSettings(); } };
  } }, bouton);
  const p: Panneau = { ...o, hors: o.hors ?? c + "-off", barre };
  barre.onpointerenter = () => { barre.title = o.fixe || cache(p) ? "" : `Tirez pour changer la taille (${o.nom}). Double-clic : taille d'origine.`; bouton.title = (cache(p) ? "Afficher : " : "Cacher : ") + o.nom; };
  tous.set(o.id, p); o.boite.classList.add("ecr"); o.boite.append(barre);
  taille(p, settings.fenetres.tailles[p.id] ?? null); if (settings.fenetres.caches.includes(p.id)) cacher(p, true);
}
/** Remontre ce panneau s'il était caché (un outil va s'y ouvrir). */
export function montrer(id: string) { const p = tous.get(id); if (p && cache(p)) { cacher(p, false); saveSettings(); } }
/** Cache les deux côtés d'un onglet, ou les remontre. */
export function basculer(onglet: string) {
  const l = [...tous.values()].filter((p) => p.id.startsWith(onglet + ".") && cote(p.id) !== "h"), oui = l.some((p) => !cache(p));
  l.forEach((p) => cacher(p, oui)); saveSettings();
}

/** Les rubriques d'un panneau se replient d'un clic sur leur titre ; l'état est gardé. À rappeler quand le panneau est refait. */
export function plier(boite: HTMLElement, onglet: string) {
  const simple = () => settings.affichage === "simple", plies = () => simple() ? settings.plisSimple : settings.fenetres.plies;
  boite.querySelectorAll<HTMLElement>(":scope > .side-sec").forEach((s) => {
    const t = s.querySelector<HTMLElement>(":scope > h3"); if (!t) return;
    const id = onglet + "." + t.firstChild?.textContent, oui = () => s.classList.toggle("ferme", plies().includes(id));
    s.addEventListener("affichage", oui);
    t.classList.add("pli"); t.title ||= "Cliquer pour replier ou déplier"; oui();
    t.onclick = (e) => { if ((e.target as Element).closest("button")) return; const l = plies(), n = l.includes(id) ? l.filter((x) => x !== id) : [...l, id]; if (simple()) settings.plisSimple = n; else settings.fenetres.plies = n; saveSettings(); oui(); };
  });
}

// ---------- affichage simple ou complet ----------

/** « simple » : l'essentiel, le reste dans « Plus d'options » (menu.ts). « complet » : tous les boutons à l'écran. */
export function affichage(v = settings.affichage) {
  if (v !== settings.affichage) { settings.affichage = v; saveSettings(); }
  document.body.classList.toggle("simple", v === "simple");
  document.querySelectorAll(".side-sec").forEach((s) => s.dispatchEvent(new Event("affichage")));
  window.dispatchEvent(new Event("planche:affichage")); window.dispatchEvent(new Event("resize"));
}
export const autreAffichage = (): MenuItem => settings.affichage === "simple"
  ? { label: "Affichage complet (tous les boutons)", action: () => affichage("complet") }
  : { label: "Affichage simple (l'essentiel)", action: () => affichage("simple") };

// ---------- dispositions ----------

const maintenant = (): Disposition => ({ tailles: { ...settings.fenetres.tailles }, caches: [...tous.values()].filter(cache).map((p) => p.id), ecran: ecran.ouvert });
function appliquer(d: Partial<Disposition> & { caches: string[] }) {
  for (const p of tous.values()) { if (d.tailles) taille(p, d.tailles[p.id] ?? null); cacher(p, d.caches.includes(p.id)); }
  if (d.ecran !== undefined && d.ecran !== ecran.ouvert) void (d.ecran ? ecran.ouvrir() : ecran.fermer());
  saveSettings();
}
const vueTrier = (v: string) => window.dispatchEvent(new CustomEvent("planche:vue", { detail: v }));
const ids = (...cotes: string[]) => [...tous.keys()].filter((i) => cotes.includes(cote(i)));

function menu(ev: MouseEvent) {
  const f = settings.fenetres, r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
  const items: MenuItem[] = [
    autreAffichage(), "-",
    { label: ecran.ouvert ? "Fermer le deuxième écran" : "Ouvrir le deuxième écran", key: "Ctrl/Cmd+Maj+2", action: () => void (ecran.ouvert ? ecran.fermer() : ecran.ouvrir()) }, "-",
    { label: "Tout afficher", action: () => appliquer({ caches: [] }) },
    { label: "Grande image", action: () => { appliquer({ caches: ids("g", "d", "m") }); vueTrier("image"); } },
    { label: "Sans panneau gauche", action: () => appliquer({ caches: ids("g", "m") }) },
    { label: "Sans panneau droit", action: () => appliquer({ caches: ids("d") }) },
    { label: "Deux écrans", action: () => appliquer({ caches: [], ecran: true }) }, "-",
    ...f.miennes.map((d) => ({ row: h("div.disp", h("button.ctx-item", { role: "menuitem", onclick: () => { closeMenu(); appliquer(d); } }, "★ " + d.nom), h("button.icon", { title: `Supprimer « ${d.nom} »`, onclick: () => { closeMenu(); f.miennes = f.miennes.filter((x) => x !== d); saveSettings(); toast(`Disposition « ${d.nom} » supprimée.`, "info", 6000, { label: "Annuler", run: () => { f.miennes.push(d); saveSettings(); } }); } }, "✕")) })),
    { label: "Enregistrer ma disposition…", action: () => void askName("Nom de cette disposition", "", "Enregistrer").then((nom) => {
      if (!(nom = nom?.trim() ?? "")) return;
      f.miennes = [...f.miennes.filter((x) => x.nom !== nom), { nom, ...maintenant() }]; saveSettings(); toast(`Disposition « ${nom} » enregistrée dans « Fenêtres ».`, "ok");
    }) },
    { label: "Remettre d'origine", action: () => { appliquer({ caches: [], tailles: {}, ecran: false }); vueTrier("grille"); } },
  ];
  contextMenu(new MouseEvent("click", { clientX: r.left, clientY: r.bottom + 4 }), items);
}
export const boutonFenetres = () => h("button.icon.fen-btn.av", { "data-nom": "Fenêtres et deuxième écran…", title: "Fenêtres : panneaux, dispositions, deuxième écran", onclick: menu }, icon("fenetres"), h("span", "Fenêtres"));

/** Cmd/Ctrl + Maj + 2, même quand la page de Looks a le clavier. */
export function raccourci(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== "Digit2") return false;
  e.preventDefault(); e.stopImmediatePropagation(); void (ecran.ouvert ? ecran.fermer() : ecran.ouvrir()); return true;
}

// ---------- deuxième écran ----------

/** Ce que montre l'onglet ouvert, et comment y agir. */
export interface Regard extends Etat { liste: Vue[]; image?: HTMLImageElement; aller(path: string): void; noter(n: number): void; colorer(c: Vue["label"]): void }
type Cadre = { x: number; y: number; dw: number; dh: number; f?: [number, number, number, number] };

/** Plus grand côté de l'image envoyée en direct. */
const COTE = 1920;
const leger = ({ path, name, kind, mtime, rating, label }: Vue): Vue => ({ path, name, kind, mtime, rating, label });
const marque = (v: Vue) => v.rating + (v.label ?? "");

class Ecran {
  private _ouvert = false;
  get ouvert() { return this._ouvert; }
  /** Trier remet sa grille quand la grande image passe sur l'autre écran. */
  set ouvert(oui: boolean) { if (oui === this._ouvert) return; this._ouvert = oui; window.dispatchEvent(new CustomEvent("planche:ecran", { detail: oui })); }
  /** Images envoyées, pour les essais. */
  images = 0;
  private regard: () => Regard | null = () => null;
  private etat = ""; private liste = ""; private marques = new Map<string, string>(); private tour = 0; private minuterie = 0;
  private derniere: [CanvasImageSource, number, number, number, number] | null = null; private direct = false; private feed = "";
  private enRoute = false; private encore = false; private vu: () => void = () => {};
  private toile = document.createElement("canvas");

  /** Au démarrage : d'où vient ce qu'on montre. L'écran se rouvre s'il l'était, et si l'autre écran est branché. */
  brancher(regard: () => Regard | null) {
    this.regard = regard;
    document.addEventListener("keydown", raccourci, true);
    void entendre1((m) => {
      if (m.ferme) return this.arret(true);
      if (m.vu) return this.vu();
      if (m.bonjour) { this.etat = this.liste = ""; this.direct = false; this.marche(); this.lire(); return; }
      // Deux lecteurs à la fois : celui de la fenêtre principale se tait.
      if (m.son) { document.querySelectorAll<HTMLVideoElement>(".viewer video, .quick video").forEach((v) => v.pause()); return; }
      const r = this.regard(); if (!r) return;
      if (m.aller) r.aller(m.aller); if (m.note !== undefined) r.noter(m.note); if (m.couleur !== undefined) r.colorer(m.couleur);
      this.lire();
    });
    if (settings.fenetres.ecran) void ouvrir(true).then((ok) => { if (ok) this.marche(); }).catch(() => {});
  }
  async ouvrir() {
    try { if (await ouvrir(false)) { settings.fenetres.ecran = true; saveSettings(); this.marche(); } else toast("La deuxième fenêtre n'a pas pu s'ouvrir.", "err"); }
    catch (e) { toast("Deuxième écran : " + e, "err"); }
  }
  async fermer() { this.arret(true); await fermer().catch(() => {}); }
  private marche() { this.ouvert = true; clearInterval(this.minuterie); this.minuterie = window.setInterval(() => this.lire(), 80); }
  private arret(garder: boolean) { this.ouvert = this.direct = false; clearInterval(this.minuterie); this.vu(); if (garder) { settings.fenetres.ecran = false; saveSettings(); } }

  /** Regarde l'onglet ouvert et n'envoie que ce qui a changé. La liste, plus longue, est relue moins souvent. */
  private lire() {
    const r = this.regard(); if (!r) return;
    const e: Etat = { cur: r.cur && leger(r.cur), sel: r.sel.slice(0, 200).map(leger), direct: r.direct, montage: r.montage }, cle = JSON.stringify(e), neuf = cle !== this.etat;
    // L'image part après l'état : l'autre fenêtre sait alors à quelle photo elle appartient.
    let dit = Promise.resolve(); if (neuf) { this.etat = cle; dit = dire2({ etat: e }); }
    if (neuf || this.tour++ % 6 === 0) this.lireListe(r.liste);
    if (!r.direct) this.direct = false; else if (!this.direct) void dit.then(() => { this.direct = true; void this.envoyer(); });
    if (r.image && r.image.complete && r.image.src !== this.feed) { this.feed = r.image.src; this.derniere = [r.image, 0, 0, r.image.naturalWidth, r.image.naturalHeight]; void dit.then(() => this.envoyer()); }
  }
  private lireListe(l: Vue[]) {
    const cle = l.map((v) => v.path + v.mtime).join("\n");
    if (cle !== this.liste) { this.liste = cle; this.marques = new Map(l.map((v) => [v.path, marque(v)])); void dire2({ liste: l.map(leger) }); return; }
    const notes = l.filter((v) => this.marques.get(v.path) !== marque(v)); if (!notes.length) return;
    notes.forEach((v) => this.marques.set(v.path, marque(v))); void dire2({ notes: notes.map(leger) });
  }

  /** Looks ou le montage vient de dessiner : la partie de `c` où est l'image part vers l'autre écran. */
  dessine(c: HTMLCanvasElement, r: Cadre) {
    const [x, y, w, k] = r.f ?? [r.x, r.y, r.dw, r.dh], X = Math.max(0, x), Y = Math.max(0, y);
    this.derniere = [c, X, Y, Math.min(c.width, x + w) - X, Math.min(c.height, y + k) - Y];
    if (this.ouvert && this.direct) void this.envoyer();
  }
  /** Une seule image en route : la suivante attend que l'autre fenêtre ait montré celle-ci, et c'est toujours la plus récente qui part. */
  private async envoyer() {
    if (this.enRoute) { this.encore = true; return; }
    if (!this.derniere || !this.ouvert) return;
    this.enRoute = true; this.encore = false;
    try {
      const [s, x, y, w, k] = this.derniere, t = this.toile, z = Math.min(1, COTE / Math.max(w, k)); if (w < 2 || k < 2) return;
      const l = Math.round(w * z), hh = Math.round(k * z); if (t.width !== l || t.height !== hh) { t.width = l; t.height = hh; }
      t.getContext("2d")!.drawImage(s, x, y, w, k, 0, 0, l, hh);
      const b = await new Promise<Blob | null>((ok) => t.toBlob(ok, "image/jpeg", 0.88)); if (!b || !this.ouvert) return;
      // Fenêtre fermée ou cachée : on n'attend pas sa réponse plus d'une seconde.
      await new Promise<void>((ok) => { const fin = () => { clearTimeout(m); ok(); }, m = window.setTimeout(ok, 1000); this.vu = fin; void poserImage(b).catch(fin); });
      this.images++;
    } finally { this.enRoute = false; if (this.encore) void this.envoyer(); }
  }
}
export const ecran = new Ecran();
