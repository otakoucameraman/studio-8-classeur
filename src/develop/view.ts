// Onglet « Développer » : lumière, couleurs, calques et masques, retouche, recadrage, export.
import { api, dirname, fileUrl, isTauri, pickFolder, reveal, type Entry } from "../api";
import { closeMenu, contextMenu, type MenuItem } from "../menu";
import { confirmBox, h, modal, noteExport, progressBar, settings, toast } from "../ui";
import { apply3, BLUSH, curveTable, Engine, levelAt, geometry, HAIR, inv3, LIPS, mul3, type Geo } from "./engine";
import { makeHeal } from "./heal";
import { PARTS, objectMask, partsMask, scanPeople, subjectMask, type Part, type Scan } from "./ia";
import { halfTable, io, type IaEntry } from "./io";
import { IA_FREE, IA_TOOLS, IA_ZONES, iaPrompt, type IaTool, type IaZone } from "./ia-catalogue";
import { iaModel, iaMoney, iaPrice } from "../ia-models";
import { forLooks, looksExists, looksMkdir, looksStamp, looksWork, type LookKind, type LookPhoto, type Looks } from "../looks";
import { toneAt, guideOf, NOBODY, prepare, spotHeals } from "./portrait";
import { combine, feather, magic, rasterShape, refine, Stroke, type Guide } from "./masks";
import { BANDS, CHANS, cloneDev, flatCurve, flatLev, fromFile, iaOn, iaRefs, LCHANS, newCurves, newLev, newLevels, MAX_LAYERS, maskSize, newDev, newPortrait, noAdj, portraitActive, toFile, untouched, type Adj, type Crop, type Dev, type Grade, type Chan, type Key, type Layer, type LChan, type PKey, type Pt, type Shape } from "./types";
import { cssOf, FAMILIES, INKS, lchOf, LOOKS } from "./couleurs";
import { faceActive, newRemodel, remodelActive, type FKey, type Warp, type WarpKind } from "./remodeler";
import { MAX_PLAGES, newSel, RENDUS, type Rendu } from "./types";

/** Pipettes lancées depuis le panneau : leur bouton y reste allumé tant qu'elles sont armées. */
const PICK = new Set<string>(["tone", "lvb", "lvw", "curve", "plage"]);
type Tool = "warp" | "plage" | "tone" | "lvb" | "lvw" | "curve" | "main" | "crop" | "brush" | "magic" | "ia" | "linear" | "radial" | "heal" | "clone" | "erase" | "emagic" | "eia" | "wb";
const PREVIEW = 2560;
/** Copie de travail d'une photo pour Looks (`file`, faite pour les réglages `key`) et photo enregistrée avec son look (`out`, date `ot`). */
interface LookCopy { file: string; key: string; out?: string; ot?: number }
const slash = (p: string) => p.replace(/\\/g, "/");

const svg = (d: string) => { const s = h("span.dv-ic"); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`; return s; };
const BRUSH = `<path d="M20 4 10.5 13.5M8 13c-2.500 0-3 2-3 3.500S4 19 3 19c1 1.500 7 2 7.500-2.500C10.700 14.500 9.500 13 8 13z"/>`, ERASER = `<path d="m8 19-4-4a1.500 1.500 0 0 1 0-2l8.500-8.500a1.500 1.500 0 0 1 2 0l5 5a1.500 1.500 0 0 1 0 2L12 19zM8.500 8.500l7 7M12 19h8"/>`;
const WAND = `<path d="M18 2v4M16 4h4" stroke-width="1.500"/>`, STAR = `<path d="m18.500 14 .9 2.100 2.100.9-2.100.9-.9 2.100-.9-2.100-2.100-.9 2.100-.9z" fill="currentColor" stroke="none"/>`;
const PIPETTE = `<path d="m13 7 4 4M4 20l1-4 8.500-8.500 3 3L8 19zM14.500 5.500 17 3a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3l-2.500 2.500z"/>`;
/** Nom écrit sous chaque icône. */
const NAMES: Partial<Record<Tool, string>> = { main: "Déplacer", crop: "Recadrer", wb: "Pipette", brush: "Pinceau", magic: "Magique", ia: "Pinceau IA", linear: "Dégradé", radial: "Radial", heal: "Réparer", clone: "Cloner", erase: "Gomme", emagic: "Gom. mag.", eia: "Gomme IA", warp: "Remodeler", tone: "Teint" };
const WARPS: [WarpKind, string, string][] = [["push", "Pousser", "Tirez la matière avec la souris, comme « Fluidité » dans Photoshop"], ["in", "Affiner", "Resserre ce qui est sous le pinceau. Alt : gonfler"], ["out", "Gonfler", "Élargit ce qui est sous le pinceau. Alt : affiner"], ["back", "Restaurer", "Remet la forme d'origine là où vous passez"]];
const FACE: [FKey, string, string][] = [["slim", "Visage fin", "Joues et mâchoire vers l'intérieur"], ["jaw", "Mâchoire fine", "Le bas du visage seulement"], ["chin", "Menton", "Plus court ou plus long"], ["forehead", "Front", "Plus bas ou plus haut"], ["eyes", "Yeux", "Plus petits ou plus grands"], ["nose", "Nez fin", "Largeur des narines"], ["mouth", "Bouche", "Moins large ou plus large"], ["lips", "Lèvres", "Volume"], ["smile", "Sourire", "Relève les coins de la bouche"], ["head", "Tête", "Plus petite ou plus grande"]];
const TOOLS: ([Tool, string, string, string] | null)[] = [
  ["main", "Déplacer l'image", "V", `<path d="M9 11V5.500a1.500 1.500 0 0 1 3 0V10m0-1V4.500a1.500 1.500 0 0 1 3 0V10m0-3.500a1.500 1.500 0 0 1 3 0V14c0 4-2 7-6 7-3 0-4.500-1.500-6-4l-2-3.500c-.6-1.200 1-2.300 2-1.300L9 14z"/>`],
  ["crop", "Recadrer et redresser", "C", `<path d="M7 2v15h15M2 7h15v15"/>`],
  ["wb", "Pipette : cliquer sur un gris ou un blanc", "W", PIPETTE],
  null,
  ["brush", "Pinceau", "B", BRUSH],
  ["magic", "Pinceau magique : peint tout ce qui a la même couleur et se touche", "M", BRUSH + WAND],
  ["ia", "Pinceau IA : un trait sur l'objet, il est détouré", "I", BRUSH + STAR],
  ["linear", "Dégradé linéaire", "L", `<rect x="3.500" y="3.500" width="17" height="17" rx="1.500"/><path d="M3.500 9h17M3.500 13h17M3.500 16h17"/>`],
  ["radial", "Dégradé radial", "T", `<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="4.500" stroke-dasharray="2 2"/>`],
  null,
  ["warp", "Remodeler : affiner, gonfler ou pousser les formes au pinceau", "R", `<path d="M8 3c-3 4 1 6-1 9s-3 5-1 9M16 3c3 4-1 6 1 9s3 5 1 9M9.500 12h5M9.500 12l1.500-1.500M9.500 12l1.500 1.500M14.500 12 13 10.500M14.500 12 13 13.500"/>`],
  ["heal", "Réparer : efface boutons, taches, poussières", "H", `<rect x="2.500" y="8.500" width="19" height="7" rx="3.500" transform="rotate(-45 12 12)"/><path d="M12 10.500v3M10.500 12h3"/>`],
  ["clone", "Cloner : Alt + clic pour choisir la source", "S", `<path d="M9.500 11.500C8 9 8.500 4 12 4s4 5 2.500 7.500c-.5 1 .5 2 2 2H18a1.500 1.500 0 0 1 1.500 1.500v2h-15v-2A1.500 1.500 0 0 1 6 13.500h1.500c1.500 0 2.500-1 2-2zM5 20.500h14"/>`],
  ["tone", "Pipette : choisir le teint de la peau", "", PIPETTE],
  null,
  ["erase", "Gomme", "E", ERASER],
  ["emagic", "Gomme magique : retire tout ce qui a la même couleur", "", ERASER + WAND],
  ["eia", "Gomme IA : un trait sur l'objet, il est retiré du masque", "", ERASER + STAR],
];

const adj = (o: Partial<Adj>): Adj => ({ ...noAdj(), ...o });
/** Pinceaux de styles : un calque déjà réglé, il ne reste qu'à peindre. */
const STYLES: [string, Adj, Tool][] = [
  ["Éclaircir", adj({ ev: 0.7 }), "brush"], ["Assombrir", adj({ ev: -0.7 }), "brush"],
  ["Adoucir la peau", adj({ soft: 55, clar: -12, tex: -10 }), "brush"], ["Unifier la peau", adj({ soft: 35, sat: -8, sh: 15, hi: -15 }), "brush"],
  ["Éclat des yeux", adj({ ev: 0.45, clar: 25, sat: 12, sharp: 35 }), "brush"], ["Blanchir dents et yeux", adj({ ev: 0.25, sat: -55, temp: -8 }), "brush"],
  ["Lèvres plus vives", adj({ sat: 28, con: 10 }), "brush"], ["Cheveux brillants", adj({ clar: 25, hi: 20, wh: 15, con: 8 }), "brush"],
  ["Récupérer les blancs", adj({ hi: -60, wh: -20 }), "brush"], ["Déboucher les ombres", adj({ sh: 45, bl: 10 }), "brush"],
  ["Ciel plus dense", adj({ ev: -0.5, sat: 18, haze: 22, temp: -8 }), "linear"], ["Chaleur du soir", adj({ temp: 28, tint: 5, ev: 0.15 }), "brush"],
];

const LIGHT: [Key, string][] = [["ev", "Exposition"], ["con", "Contraste"], ["hi", "Hautes lumières"], ["sh", "Ombres"], ["wh", "Blancs"], ["bl", "Noirs"]];
const COLOR: [Key, string][] = [["temp", "Température"], ["tint", "Teinte"], ["vib", "Vibrance"], ["sat", "Saturation"], ["hue", "Nuance"]];
const DETAIL: [Key, string][] = [["clar", "Clarté"], ["tex", "Texture"], ["haze", "Voile"], ["soft", "Peau douce"], ["sharp", "Netteté"], ["nr", "Bruit"]];
/** Retouche portrait : ce qu'on voit dans chaque rubrique. */
/** Masque en niveaux de gris -> PNG (base64), pour l'envoi d'une zone à l'IA. */
function maskPng(m: Uint8Array, w: number, h: number): string {
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d")!, d = x.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { const v = m[i]; d.data[i * 4] = v; d.data[i * 4 + 1] = v; d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
  x.putImageData(d, 0, 0); return c.toDataURL("image/png").split(",")[1];
}
type PTab = "visage" | "corps" | "teint" | "yeux" | "bouche" | "maquillage" | "cheveux";
const PTABS: [PTab, string, [PKey, string, string][]][] = [
  ["visage", "Visage", [["f_spot", "Boutons, taches", "Efface les boutons, les plus visibles d'abord"], ["f_even", "Dodge & burn", "Aplanit les creux et les bosses, garde le grain de peau"], ["f_soft", "Lisser", "Séparation des fréquences : adoucit sans effacer les pores"], ["f_tex", "Texture", "Grain de peau : moins ou plus"], ["f_shine", "Brillance", "Atténue la peau qui brille"], ["circles", "Cernes, poches", "Éclaircit sous les yeux et aplanit les poches"], ["w_front", "Rides du front", ""], ["w_lion", "Ride du lion", "Entre les sourcils"], ["w_eyes", "Pattes d'oie", "Rides au coin des yeux"], ["w_smile", "Plis du sourire", "Du nez au coin de la bouche"], ["w_mario", "Marionnette", "Du coin de la bouche vers le menton"], ["f_light", "Lumière", ""], ["f_warm", "Chaleur", ""]]],
  ["corps", "Cou et corps", [["b_spot", "Boutons, taches", "Cou, épaules, bras, mains, jambes"], ["b_even", "Dodge & burn", "Aplanit les creux et les bosses"], ["b_soft", "Lisser", ""], ["w_neck", "Rides du cou", ""], ["b_tex", "Texture", ""], ["b_shine", "Brillance", ""], ["b_light", "Lumière", ""], ["b_warm", "Chaleur", ""], ["tattoo", "Tatouages", "À 0, les tatouages sont gardés nets. Plus haut, la peau nue les recouvre"]]],
  ["teint", "Teint", [["match", "Corps = visage", "Rapproche la couleur du cou, des bras et des mains de celle du visage"], ["t_hue", "Même nuance", "Toute la peau prend la même nuance : visage, cou, bras, mains"], ["t_sat", "Même saturation", "Même intensité de couleur partout sur la peau"], ["t_lum", "Même lumière", "Égalise les zones de peau plus claires ou plus sombres"], ["f_tone", "Rougeurs : visage", ""], ["b_tone", "Rougeurs : corps", ""]]],
  ["yeux", "Yeux", [["iris_l", "Iris : lumière", ""], ["iris_c", "Iris : netteté", ""], ["iris_s", "Iris : couleur", ""], ["scl_l", "Blanc : lumière", ""], ["scl_w", "Blanc : rougeurs", "Veines rouges et blanc jauni"]]],
  ["bouche", "Dents", [["teeth_w", "Blancheur", "Retire le jaune"], ["teeth_l", "Lumière", ""]]],
  ["maquillage", "Maquillage", [["lip_c", "Rouge à lèvres", ""], ["lip_l", "Lèvres : lumière", ""], ["blush", "Blush", ""], ["contour", "Contour", "Ombres sous les pommettes, mâchoire, tempes"], ["glow", "Points de lumière", "Front, nez, pommettes, menton"], ["brow", "Sourcils", ""]]],
  ["cheveux", "Cheveux et barbe", [["hair_soft", "Lisser", "Aligne les mèches et calme les frisottis ; les boucles serrées sont laissées"], ["hair_fly", "Mèches rebelles", "Efface les cheveux isolés sur le visage, le cou et autour de la coiffure"], ["hair_shine", "Éclat", ""], ["hair_l", "Lumière", ""], ["hair_c", "Couleur", ""], ["beard_l", "Barbe : lumière", "À gauche, une barbe plus dense et plus noire"], ["beard_s", "Barbe : netteté", ""]]],
];
const PTWO = new Set<PKey>(["f_tex", "b_tex", "f_light", "b_light", "f_warm", "b_warm", "lip_l", "hair_l", "iris_s", "beard_l"]);
const PSETS: [string, string, Partial<Record<PKey, number>>][] = [
  ["Naturel", "Léger : ça ne se voit pas", { f_spot: 80, f_even: 35, f_soft: 22, f_tone: 25, f_shine: 25, circles: 40, w_front: 15, w_lion: 15, w_eyes: 15, w_smile: 15, w_mario: 15, w_neck: 10, b_spot: 45, b_even: 25, b_soft: 12, b_tone: 20, iris_l: 12, scl_l: 8, scl_w: 25, teeth_w: 30 }],
  ["Studio", "Propre : portraits, mariages", { f_spot: 92, f_even: 60, f_soft: 42, f_tone: 45, f_shine: 45, circles: 65, w_front: 35, w_lion: 35, w_eyes: 30, w_smile: 30, w_mario: 30, w_neck: 25, b_spot: 65, b_even: 45, b_soft: 28, b_tone: 40, match: 25, iris_l: 22, iris_c: 25, scl_l: 14, scl_w: 45, teeth_w: 50, teeth_l: 12, hair_shine: 15 }],
  ["Beauté", "Poussé : mode, maquillage", { f_spot: 100, f_even: 88, f_soft: 62, f_tone: 65, f_shine: 60, circles: 85, w_front: 60, w_lion: 60, w_eyes: 50, w_smile: 50, w_mario: 50, w_neck: 45, b_spot: 85, b_even: 70, b_soft: 48, b_tone: 60, match: 40, iris_l: 32, iris_c: 40, iris_s: 15, scl_l: 20, scl_w: 60, teeth_w: 65, teeth_l: 20, contour: 22, glow: 25, hair_shine: 30 }],
];
const RTOOLS = new Set<Tool>(["main", "warp", "heal", "clone", "tone"]);
const TWO_WAY = new Set<Key>(["ev", "con", "hi", "sh", "wh", "bl", "temp", "tint", "sat", "vib", "hue", "clar", "tex", "haze"]);
const RATIOS: [string, number | null][] = [["Libre", null], ["Original", 0], ["1:1", 1], ["4:5", 5 / 4], ["2:3", 3 / 2], ["3:4", 4 / 3], ["5:7", 7 / 5], ["16:9", 16 / 9], ["9:16 (story)", -16 / 9]];

export class Develop {
  private list: Entry[] = []; private entry: Entry | null = null; private picked = new Set<string>();
  private engine: Engine | null = null; private canvas!: HTMLCanvasElement;
  private dev: Dev = newDev(); private undo: Dev[] = []; private redo: Dev[] = [];
  private act = -1; private tool: Tool = "main";
  private zoom = 0; private ox = 0; private oy = 0; private dpr = 1;
  private wsize = 0.07; private wforce = 0.5; private wkind: WarpKind = "push"; private facing = false;
  private size = 0.03; private hard = 0.3; private flow = 1; private tol = 25; private everywhere = false;
  private showMask: "off" | "red" | "gray" = "off"; private flash = 0; private before = false;
  private resultMode: "new" | "add" | "sub" | "and" = "new";
  private ratio: number | null = null;
  private source: Pt | null = null; private offset: Pt | null = null; private healSel = -1;
  private guideKeep: Guide | null = null; private scanKeep: Promise<Scan> | null = null;
  private clip: unknown = null; private raf = 0; private histTimer = 0; private detailTimer = 0; private saveTimer = 0; private loadId = 0; private detailId = 0;
  private dirty = false; private saving: Promise<void> = Promise.resolve();
  private stage: HTMLElement; private over: HTMLElement; private panel: HTMLElement; private bar: HTMLElement; private opts: HTMLElement; private strip: HTMLElement; private hist: HTMLCanvasElement; private wait: HTMLElement; private info: HTMLElement;
  private visible = false; private openSecs = new Set(["masques", "p_forme", "p_visage", "lumiere", "couleur", "details", "selective"]); private wantPath: string | null = null; private people = new Set<Part>(["visage"]); private separate = false;
  busy = false;
  /** Retouche IA : ce que porte l'aperçu, ce qui est rangé à côté de la photo, et les choix du panneau. */
  private iaKey = "[]"; private iaInfo: IaEntry[] = []; private iaPx = new Map<string, Uint16Array>(); private iaLoading = false; private iaAgain = false;
  private iaTool = "look_naturel_plus"; private iaLevel = 0; private iaColor = 0; private iaZone: IaZone | "auto" = "auto"; private iaText = "";
  /** « Développer », « Retouche » et « Looks » : la même page et la même photo, avec un autre panneau. */
  private mode: "dev" | "retouch" | "looks" = "dev"; looks: Looks | null = null;
  private retouch = false; private showSpots = false; private preparing: Promise<boolean> | null = null;
  private exporting = false;

  constructor(private root: HTMLElement) {
    this.bar = h("div.dv-tools"); this.opts = h("div.dv-opts"); this.over = h("div.dv-over"); this.wait = h("div.dv-wait"); this.strip = h("div.dv-strip"); this.panel = h("div.dv-panel"); this.info = h("span.muted.small");
    this.hist = h("canvas.dv-hist") as unknown as HTMLCanvasElement; this.hist.width = 256; this.hist.height = 72;
    this.stage = h("div.dv-stage");
    root.append(this.bar, h("div.dv-mid", this.opts, this.stage, this.strip), this.panel);
    new ResizeObserver(() => this.visible && this.layout()).observe(this.stage);
    const bars = new ResizeObserver(() => this.placeLook()); for (const x of [this.opts, this.strip, this.panel]) bars.observe(x);
    root.addEventListener("looks-page", () => this.placeLook());
    this.stage.addEventListener("pointerdown", (e) => this.down(e));
    this.stage.addEventListener("pointermove", (e) => this.hover(e));
    this.stage.addEventListener("pointerleave", () => this.cursorAt(null));
    this.stage.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    this.stage.addEventListener("dblclick", (e) => { if (this.tool === "main") { const p = this.toDev(e); if (this.zoom) { this.zoom = 0; this.layout(); } else this.zoomTo(1, p[0], p[1]); } });
    this.stage.addEventListener("contextmenu", (e) => e.preventDefault());
    document.addEventListener("keydown", (e) => this.key(e));
    addEventListener("beforeunload", () => void this.flush());
    if (!isTauri) (window as unknown as { __dev: Develop }).__dev = this;
  }

  // ---------- ouverture ----------

  choose(list: Entry[], path: string) { this.list = list.filter((e) => e.kind === "raw" || e.kind === "image"); this.wantPath = path; this.picked = new Set([path]); }
  /** « Retouche » : même photo, mais le panneau ne montre que la retouche du portrait. */
  setMode(mode: "dev" | "retouch" | "looks") {
    if (this.mode === mode) return; const retouch = mode === "retouch", was = this.mode; this.mode = mode; this.root.classList.toggle("lk", mode === "looks");
    if (mode === "looks") { this.fix(); this.before = false; this.root.classList.add("lk-wait"); return; }
    if (was === "looks") { this.lookId++; if (!this.looking) this.setWait(""); this.looks?.hide(); this.root.classList.remove("lk-wait"); if (this.retouch === retouch) return; }
    if (this.retouch === retouch) return; this.retouch = retouch; this.showSpots = false; if (PICK.has(this.tool) || (retouch && !RTOOLS.has(this.tool))) this.tool = "main"; if (retouch) this.act = -1; if (this.ready) { this.fix(); this.paint(true); } }
  hide() { if (!this.visible) return; this.visible = false; if (this.mode === "looks") this.looks?.hide(); void this.flush(); }
  async show(list: Entry[], cur: string | null) {
    this.visible = true;
    if (!this.wantPath && !this.entry) { const ok = list.filter((e) => e.kind === "raw" || e.kind === "image"); if (ok.length) { this.list = ok; this.wantPath = ok.some((e) => e.path === cur) ? cur : ok[0].path; this.picked = new Set([this.wantPath!]); } }
    if (this.mode === "looks") this.looks?.show(); else setTimeout(() => this.looks?.warm(), 1500);
    this.drawStrip(); this.drawTools();
    const want = this.wantPath; this.wantPath = null;
    if (want && want !== this.entry?.path) await this.open(want); else { this.drawPanel(); this.layout(); if (this.mode === "looks" && this.looks?.kind === "photo") void this.toLook(); }
    if (!this.entry) this.stage.replaceChildren(h("div.dv-empty", h("p.strong", "Aucune photo ouverte"), h("p.muted", "Dans Trier, choisissez une photo puis appuyez sur D (ou clic droit › Développer).")));
  }

  private ensureEngine(): Engine {
    if (this.engine) return this.engine;
    this.canvas = h("canvas.dv-canvas") as unknown as HTMLCanvasElement; this.engine = new Engine(this.canvas);
    this.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.engine = null; const p = this.entry?.path; setTimeout(() => { if (p) void this.open(p, true); }, 300); });
    return this.engine;
  }

  private async open(path: string, again = false) {
    const e = this.list.find((x) => x.path === path); if (!e || (this.exporting && !again)) return;
    const id = ++this.loadId; await this.flush(); if (id !== this.loadId) return;
    this.entry = e; this.guideKeep = null; this.scanKeep = null; this.source = this.offset = null; this.healSel = -1; this.act = -1; this.undo = []; this.redo = []; this.showMask = "off"; this.zoneOn = false; this.psel = 0;
    if (!this.picked.has(path)) this.picked = new Set([path]);
    if (this.mode === "looks") { this.lookId++; this.lookRec = null; this.root.classList.add("lk-wait"); }
    this.drawStrip(); this.setWait("Ouverture de la photo…");
    try {
      const eng = this.ensureEngine(), saved = await io.load(path), refs = iaOn(iaRefs((saved as Partial<Dev> | null)?.ia)), p = await io.open(path, PREVIEW, refs); if (id !== this.loadId) return;
      this.iaKey = JSON.stringify(refs); this.iaPx = new Map([[this.iaKey, p.px]]); this.iaInfo = []; this.iaAgain = false; if (p.head.iaNote) toast(p.head.iaNote, "info", 7000);
      const [mw, mh] = maskSize(p.head.fullW, p.head.fullH); eng.setPhoto(p.head, p.px, mw, mh);
      let s = saved as (Dev & { size?: [number, number] }) | null;
      // Photo pivotée depuis : les masques et le recadrage ne tombent plus au bon endroit.
      if (s?.size && s.size[0] > s.size[1] !== p.head.fullW > p.head.fullH) { s = { ...s, layers: [], heals: [], crop: null, remodel: newRemodel() }; toast("Cette photo a été pivotée depuis son développement : les réglages sont gardés, pas les masques ni le recadrage.", "info", 7000); }
      const dev = await fromFile(s, mw, mh, (q) => rasterShape(q, mw, mh)); if (id !== this.loadId) return;
      this.dev = dev; this.dirty = false; this.preparing = null; this.guideKeep = null; this.scanKeep = null; this.showSpots = false; eng.setHeals(dev.heals); this.zoom = 0; void this.iaRefresh();
      this.stage.replaceChildren(this.canvas, this.over, this.wait); this.setWait("");
      if (p.head.note) toast(p.head.note, "info", 7000);
      this.drawTools(); this.drawPanel(); this.layout();
      if (portraitActive(dev.portrait)) void this.portraitReady(); if (faceActive(dev.remodel)) void this.faceReady();
      if (this.mode === "looks") void this.toLook();
      // Voisines préparées : le passage à la suivante est immédiat.
      void api.warmCache(this.list.slice(this.index + 1, this.index + 3).map((x) => x.path));
    } catch (err) {
      if (id !== this.loadId) return; this.entry = null; this.setWait("");
      this.stage.replaceChildren(h("div.dv-empty", h("p.strong", "Photo impossible à ouvrir"), h("p.muted", String(err).replace(/^Error: /, "")))); this.panel.replaceChildren();
    }
  }
  private get index() { return this.list.findIndex((e) => e.path === this.entry?.path); }
  private get head() { return this.engine!.head!; }
  private get ready() { return !!this.entry && !!this.engine?.head; }
  private setWait(t: string) { this.wait.replaceChildren(...(t ? [h("span.dv-spin"), t] : [])); this.wait.classList.toggle("on", !!t); this.busy = !!t; if (t && !this.wait.isConnected) this.stage.append(this.wait); }

  // ---------- enregistrement, annulation ----------

  /** À appeler avant chaque changement (un seul par geste). */
  private mark() { this.undo.push(cloneDev(this.dev)); if (this.undo.length > 60) this.undo.shift(); this.redo = []; }
  private changed(panel = false) {
    this.dirty = true; clearTimeout(this.saveTimer); this.saveTimer = window.setTimeout(() => void this.flush(), 900);
    if (panel) this.drawPanel(); this.paint(); void this.iaSync();
  }
  /** Enregistre à côté de la photo. Les enregistrements se suivent, jamais deux à la fois. */
  flush(): Promise<void> {
    clearTimeout(this.saveTimer); if (!this.dirty || !this.ready) return this.saving;
    this.dirty = false; const path = this.entry!.path, d = cloneDev(this.dev), { mw, mh } = this.engine!, size = [this.head.fullW, this.head.fullH];
    this.saving = this.saving.then(async () => { try { await io.save(path, untouched(d) ? null : { ...(await toFile(d, mw, mh) as object), size }); this.mark2(path, !untouched(d)); } catch (e) { toast("Réglages non enregistrés : " + e, "err", 8000); } });
    return this.saving;
  }
  private mark2(path: string, on: boolean) { this.strip.querySelectorAll<HTMLElement>(".dv-th").forEach((t) => { if (t.dataset.path === path) t.classList.toggle("done", on); }); }
  private step(back: boolean) {
    const a = back ? this.undo : this.redo, b = back ? this.redo : this.undo; if (!a.length) return;
    b.push(cloneDev(this.dev)); this.dev = a.pop()!; this.act = Math.min(this.act, this.dev.layers.length - 1); this.healSel = -1; this.fix(); this.changed(true); this.layout(); if (portraitActive(this.dev.portrait)) void this.portraitReady(); if (faceActive(this.dev.remodel)) void this.faceReady();
  }

  // ---------- affichage ----------

  private get geo(): Geo { return geometry(this.head.fullW, this.head.fullH, this.dev.crop, this.tool === "crop"); }
  private fit(): number { const g = this.geo, m = this.tool === "crop" ? 60 * this.dpr : 16 * this.dpr; return Math.min((this.canvas.width - m) / g.w, (this.canvas.height - m) / g.h, 4); }
  private get z() { return this.zoom || this.fit(); }
  /** Pixel du canvas -> pixel de la photo recadrée. */
  private view(): number[] {
    const g = this.geo, z = this.z, W = this.canvas.width / z, H = this.canvas.height / z;
    if (!this.zoom) { this.ox = g.w / 2; this.oy = g.h / 2; }
    this.ox = W >= g.w ? g.w / 2 : Math.min(g.w - W / 2, Math.max(W / 2, this.ox)); this.oy = H >= g.h ? g.h / 2 : Math.min(g.h - H / 2, Math.max(H / 2, this.oy));
    return [1 / z, 0, 0, 0, 1 / z, 0, this.ox - W / 2, this.oy - H / 2, 1];
  }
  private layout() {
    if (!this.ready || !this.canvas.isConnected) return; this.dpr = window.devicePixelRatio || 1;
    const r = this.stage.getBoundingClientRect(), w = Math.max(1, Math.round(r.width * this.dpr)), hh = Math.max(1, Math.round(r.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== hh) { this.canvas.width = w; this.canvas.height = hh; }
    this.paint(true);
  }
  private paint(moved = false) {
    if (moved) { clearTimeout(this.detailTimer); this.detailTimer = window.setTimeout(() => void this.sharpen(), 140); }
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0; if (!this.ready || !this.visible) return;
      const geo = this.geo, v = this.view(), show = this.act >= 0 && (this.showMask !== "off" || this.flash > 0) ? this.act : -1;
      this.engine!.draw(this.dev, { w: this.canvas.width, h: this.canvas.height, geo, view: v, m: mul3(geo.m, v), show: this.before ? -1 : show, zone: this.zoneOn && !this.before && !this.retouch && this.act < 0 && this.openSecs.has("avance") ? this.psel : -1, gray: this.showMask === "gray", bypass: this.before, whole: this.tool === "crop" });
      this.drawOver(); clearTimeout(this.histTimer); this.histTimer = window.setTimeout(() => this.drawHist(), 120);
      this.info.textContent = `${Math.round((this.z) * 100)} %  ·  ${geo.w} × ${geo.h}`;
    });
  }
  /** Zoom : la partie visible est relue en pleine définition. */
  private async sharpen() {
    if (!this.ready || this.tool === "crop") return; const eng = this.engine!, { fullW, fullH, w } = this.head;
    if (this.z < (w / fullW) * 1.02) { if (eng.detail) { eng.dropDetail(); this.paint(); } return; }
    const m = mul3(this.geo.m, this.view()), W = this.canvas.width, H = this.canvas.height, cs = [[0, 0], [W, 0], [0, H], [W, H]].map(([a, b]) => apply3(m, a, b)), M = 40;
    const X = cs.map((c) => Math.min(1, Math.max(0, c[0]))), Y = cs.map((c) => Math.min(1, Math.max(0, c[1]))), b = this.before ? [Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y)] : eng.reach(this.dev, Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y));
    const x0 = Math.max(0, Math.floor(b[0] * fullW) - M), x1 = Math.min(fullW, Math.ceil(b[2] * fullW) + M), y0 = Math.max(0, Math.floor(b[1] * fullH) - M), y1 = Math.min(fullH, Math.ceil(b[3] * fullH) + M);
    if (x1 <= x0 || y1 <= y0 || (x1 - x0) * (y1 - y0) > 16e6) return;
    const d = eng.detail; if (d && d.x * fullW <= x0 + M && d.y * fullH <= y0 + M && (d.x + d.w) * fullW >= x1 - M && (d.y + d.h) * fullH >= y1 - M) return;
    const id = ++this.detailId, path = this.entry!.path, list = () => (this.before ? [] : eng.heals(this.dev)), ia = () => (this.before ? [] : iaOn(this.dev.ia)), asked = list(), askedIa = ia(), key = JSON.stringify([asked, askedIa]);
    try {
      const r = await io.region(path, x0, y0, x1 - x0, y1 - y0, asked, askedIa); if (id !== this.detailId || path !== this.entry?.path || this.engine !== eng) return;
      // Les réparations ont changé pendant la lecture : cette tuile est déjà périmée, on en redemande une.
      if (key !== JSON.stringify([list(), ia()])) { this.paint(true); return; } eng.setDetail(r); this.paint();
    } catch (e) { console.warn(e); }
  }
  private zoomTo(z: number, x = this.canvas.width / 2, y = this.canvas.height / 2) {
    const v = this.view(), p = apply3(v, x, y), f = this.fit(); z = Math.min(8, z);
    if (z <= f * 1.01) { this.zoom = 0; this.paint(true); return; }
    this.zoom = z; this.ox = p[0] + (this.canvas.width / 2 - x) / z; this.oy = p[1] + (this.canvas.height / 2 - y) / z; this.paint(true);
  }
  private wheel(e: WheelEvent) {
    if (!this.ready) return; e.preventDefault(); const [x, y] = this.toDev(e);
    // Pavé tactile : deux doigts déplacent, pincer zoome. Molette : zoome.
    if (!e.ctrlKey && this.zoom && (Math.abs(e.deltaX) > 0 || Math.abs(e.deltaY) < 40) && e.deltaMode === 0) { this.ox += (e.deltaX * this.dpr) / this.z; this.oy += (e.deltaY * this.dpr) / this.z; this.paint(true); return; }
    this.zoomTo(this.z * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.012 : 0.004)), x, y);
  }
  private toDev(e: MouseEvent): [number, number] { const r = this.stage.getBoundingClientRect(); return [(e.clientX - r.left) * this.dpr, (e.clientY - r.top) * this.dpr]; }
  /** Position de la souris en fraction de l'image d'origine. */
  private toImg(e: MouseEvent): Pt { const p = this.toFlat(e); return this.before ? p : this.engine!.warped(this.dev, p); }
  /** La même, sans tenir compte du remodelage : l'endroit affiché. */
  private toFlat(e: MouseEvent): Pt { return apply3(mul3(this.geo.m, this.view()), ...this.toDev(e)); }
  /** Fraction de l'image -> position dans la fenêtre (points écran). */
  private toScr(p: Pt): [number, number] { if (!this.before) p = this.engine!.shown(this.dev, p); const q = apply3(inv3(mul3(this.geo.m, this.view())), p[0], p[1]); return [q[0] / this.dpr, q[1] / this.dpr]; }
  private get long() { return Math.max(this.head.fullW, this.head.fullH); }

  // ---------- souris ----------

  private down(e: PointerEvent) {
    if (!this.ready || this.busy || (e.target as HTMLElement).closest(".dv-h, .dv-menu")) return;
    e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); this.stage.setPointerCapture(e.pointerId);
    const t = this.tool;
    if (t === "main" || e.button === 1 || this.space) return this.pan(e);
    if (e.button !== 0) return;
    if (t === "warp") return this.warpStroke(e);
    const p = this.toImg(e);
    if (t === "wb") return this.pickWhite(p);
    if (t === "lvb" || t === "lvw" || t === "curve") return this.pickTone(p, t);
    if (t === "plage") return this.pickPlage(p);
    if (t === "tone") { if (p[0] >= 0 && p[1] >= 0 && p[0] < 1 && p[1] < 1) { this.mark(); this.dev.portrait.tone = toneAt(this.head, this.engine!.healed!, this.engine!.mw, this.engine!.mh, p); this.changed(true); } return this.setTool("main"); }
    if (t === "linear" || t === "radial") return this.dragShape(e, t);
    if (t === "crop") return;
    if ((t === "clone" || t === "heal") && e.altKey) { this.source = p; this.offset = null; this.drawOver(); return; }
    if (t === "clone" && !this.source && !this.offset) { toast("Alt + clic d'abord sur l'endroit à copier."); return; }
    if (t === "heal" || t === "clone") return this.healStroke(e, t === "clone");
    this.maskStroke(e, t);
  }
  private space = false;
  /** Suit la souris jusqu'au relâchement. */
  private track(move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) {
    const m = (e: PointerEvent) => { for (const q of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) move(q); }, u = (e: PointerEvent) => { off(); up(e); };
    const off = () => { this.stage.removeEventListener("pointermove", m); this.stage.removeEventListener("pointerup", u); this.stage.removeEventListener("pointercancel", u); };
    this.stage.addEventListener("pointermove", m); this.stage.addEventListener("pointerup", u); this.stage.addEventListener("pointercancel", u);
  }
  private pan(e: PointerEvent) {
    let x = e.clientX, y = e.clientY; this.stage.classList.add("grab");
    this.track((q) => { if (!this.zoom) return; this.ox -= ((q.clientX - x) * this.dpr) / this.z; this.oy -= ((q.clientY - y) * this.dpr) / this.z; x = q.clientX; y = q.clientY; this.paint(true); }, () => this.stage.classList.remove("grab"));
  }

  /** Calque sur lequel on peint ; créé s'il n'y en a pas. */
  private target(name = "Calque"): Layer | null {
    if (this.act >= 0) return this.dev.layers[this.act];
    if (this.dev.layers.length >= MAX_LAYERS) { toast(`${MAX_LAYERS} calques au maximum.`); return null; }
    return this.addLayer(name, new Uint8Array(this.engine!.mw * this.engine!.mh));
  }
  private addLayer(name: string, mask: Uint8Array, a = noAdj()): Layer {
    const same = this.dev.layers.filter((l) => l.name.replace(/ \d+$/, "") === name).length, id = 1 + Math.max(0, ...this.dev.layers.map((l) => l.id));
    const l: Layer = { id, name: name === "Calque" ? `Calque ${this.dev.layers.length + 1}` : same ? `${name} ${same + 1}` : name, on: true, op: 100, adj: a, mask };
    this.dev.layers.push(l); this.act = this.dev.layers.length - 1; return l;
  }

  private maskStroke(e: PointerEvent, t: Tool) {
    this.mark(); const l = this.target(); if (!l) { this.undo.pop(); return; }
    const { mw, mh } = this.engine!, i = this.act, from = l.mask, erase = t === "erase" || (t === "brush" && e.altKey), auto = t === "magic" || t === "emagic" || t === "ia" || t === "eia";
    const s = new Stroke(auto ? new Uint8Array(from.length) : from, mw, mh, this.size * Math.max(mw, mh) * (auto ? 0.6 : 1), auto ? 0.95 : this.hard, auto ? 1 : this.flow, erase && !auto);
    // Pendant le trait des pinceaux automatiques, on montre seulement le trait.
    const pts: Pt[] = []; if (!auto) { l.shape = undefined; l.mask = s.mask; }
    const trail = auto ? h("div.dv-trail") : null; if (trail) this.over.append(trail);
    this.flash++;
    const at = (q: PointerEvent) => {
      const p = this.toImg(q); pts.push(p); const r = s.to(p[0] * mw, p[1] * mh, q.pointerType === "pen" ? q.pressure : 1); if (!r) return;
      if (auto) { const [x, y] = this.toScr(p), d = (this.size * 1.2 * this.long * this.z) / this.dpr; trail!.append(h("i", { style: `left:${x}px;top:${y}px;width:${d}px;height:${d}px` })); }
      else { this.engine!.touchMask(i, s.mask, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0); this.paint(); }
      this.cursorAt(q);
    };
    at(e);
    this.track(at, async () => {
      if (!auto) { this.flash--; this.changed(true); return; }
      trail!.remove();
      try {
        this.setWait(t === "ia" || t === "eia" ? "Recherche de l'objet…" : "Recherche des couleurs…"); await new Promise((r) => setTimeout(r, 30));
        const g = this.guide(), m = t === "ia" || t === "eia" ? await objectMask(g, pts, mw, mh) : magic(s.painted, mw, mh, g, this.tol, this.everywhere);
        l.mask = t === "emagic" || t === "eia" ? combine.sub(from, m) : combine.add(from, m); l.shape = undefined; this.changed(true); this.blink();
      } catch (err) { this.undoQuiet(); toast("Masque impossible : " + String(err).replace(/^Error: /, ""), "err", 7000); }
      finally { this.flash--; this.setWait(""); this.paint(); }
    });
  }
  private undoQuiet() { const d = this.undo.pop(); if (d) { this.dev = d; this.act = Math.min(this.act, d.layers.length - 1); this.drawPanel(); } }
  /** Montre le masque un instant. */
  private blink() { this.flash++; this.paint(); setTimeout(() => { this.flash--; this.paint(); }, 1100); }

  private dragShape(e: PointerEvent, t: "linear" | "radial") {
    const { mw, mh } = this.engine!, a = this.toImg(e), k = this.long; this.mark();
    let l: Layer | null = this.act >= 0 ? this.dev.layers[this.act] : null;
    if (!l || (l.mask.some((v) => v > 0) && l.shape?.t !== t)) { if (this.dev.layers.length >= MAX_LAYERS) { this.undo.pop(); toast(`${MAX_LAYERS} calques au maximum.`); return; } l = this.addLayer(t === "linear" ? "Dégradé" : "Dégradé radial", new Uint8Array(mw * mh)); }
    const layer = l; let moved = false; this.flash++;
    this.track((q) => {
      const b = this.toImg(q), dx = (b[0] - a[0]) * this.head.fullW, dy = (b[1] - a[1]) * this.head.fullH, d = Math.hypot(dx, dy); if (d * this.z < 6 && !moved) return; moved = true;
      // Maj : dégradé bien droit.
      const c: Pt = t === "linear" && q.shiftKey ? (Math.abs(dx) > Math.abs(dy) ? [b[0], a[1]] : [a[0], b[1]]) : b;
      layer.shape = t === "linear" ? { t, a, b: c } : { t, c: a, rx: Math.max(0.01, q.shiftKey ? d / k : Math.abs(dx) / k), ry: Math.max(0.01, q.shiftKey ? d / k : Math.abs(dy) / k), ang: 0, feather: 0.6, out: false };
      this.reshape(layer);
    }, () => { this.flash--; if (!moved) this.undoQuiet(); this.changed(true); });
  }
  private shapeRaf = 0;
  private reshape(l: Layer) { if (this.shapeRaf) return; this.shapeRaf = requestAnimationFrame(() => { this.shapeRaf = 0; if (l.shape && this.engine) { l.mask = rasterShape(l.shape, this.engine.mw, this.engine.mh); this.changed(); } }); }

  private warpStroke(e: PointerEvent) {
    if (this.before) this.setBefore(false);
    const k: WarpKind = e.altKey && this.wkind === "in" ? "out" : e.altKey && this.wkind === "out" ? "in" : this.wkind, at = (q: PointerEvent): Pt => { const p = this.toFlat(q); return [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]; };
    const s: Warp = { k, pts: [at(e)], r: this.wsize, f: this.wforce }; this.mark(); this.dev.remodel.strokes.push(s); this.paint();
    // Affiner, gonfler, restaurer : l'effet continue tant qu'on reste appuyé.
    const hold = k === "push" ? 0 : window.setInterval(() => { if (s.pts.length < 3000) { s.pts.push(s.pts[s.pts.length - 1]); this.paint(); } }, 45);
    this.track((q) => {
      this.cursorAt(q); const p = at(q), z = s.pts[s.pts.length - 1], d = Math.hypot((p[0] - z[0]) * this.head.fullW, (p[1] - z[1]) * this.head.fullH) / this.long;
      if (s.pts.length < 3000 && d >= s.r * (k === "push" ? 0.04 : 0.12)) { s.pts.push(p); this.paint(); }
    }, () => { clearInterval(hold); if (k === "push" && s.pts.length < 2) this.undoQuiet(); this.changed(true); this.paint(true); });
  }
  /** Curseurs du visage : les points du visage sont cherchés une fois par photo. */
  private async faceReady() {
    const eng = this.engine!, head = eng.head; if (eng.faces || this.facing) return; this.facing = true;
    try {
      this.setWait("Recherche des visages… (la première fois, l'outil se télécharge)"); await new Promise((r) => setTimeout(r, 30)); const s = await this.scan(); if (this.engine !== eng || eng.head !== head) return;
      eng.faces = s.faces; if (!s.faces.length) toast("Aucun visage trouvé sur cette photo : utilisez le pinceau Remodeler.", "info", 6000); this.drawPanel(); this.paint(true);
    } catch (e) { if (eng.head === head) toast("Remodelage du visage impossible : " + String(e).replace(/^Error: /, ""), "err", 7000); }
    finally { this.facing = false; if (this.engine === eng && eng.head === head) this.setWait(""); else if (this.ready && faceActive(this.dev.remodel)) void this.faceReady(); }
  }

  private healStroke(e: PointerEvent, clone: boolean) {
    if (this.before) this.setBefore(false);
    const { w, h: hh } = this.head, pts: Pt[] = [], trail = h("div.dv-trail"), d = (this.size * 2 * this.long * this.z) / this.dpr; this.over.append(trail);
    const at = (q: PointerEvent) => { const p = this.toImg(q), z = pts[pts.length - 1]; if (z && Math.hypot((p[0] - z[0]) * this.head.fullW, (p[1] - z[1]) * this.head.fullH) < this.size * this.long * 0.4) return; pts.push(p); const [x, y] = this.toScr(p); trail.append(h("i", { style: `left:${x}px;top:${y}px;width:${d}px;height:${d}px` })); this.cursorAt(q); };
    at(e);
    this.track(at, () => {
      trail.remove(); if (this.source) { this.offset = [this.source[0] - pts[0][0], this.source[1] - pts[0][1]]; this.source = null; }
      this.mark(); this.fix();
      this.dev.heals.push(makeHeal(this.engine!.healed!, w, hh, pts, this.size, clone, this.offset, clone ? Math.max(0.05, 1 - this.hard) : 0.45, clone ? this.flow : 1));
      if (!clone) this.offset = null; this.healSel = this.dev.heals.length - 1; this.guideKeep = null; this.fix(); this.changed(true); this.paint(true);
    });
  }

  private pickWhite(p: Pt) {
    const { w, h: hh } = this.head, px = this.engine!.healed!, T = halfTable(), c = [0, 0, 0]; if (p[0] < 0 || p[1] < 0 || p[0] >= 1 || p[1] >= 1) return;
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) { const q = (Math.min(hh - 1, Math.max(0, Math.floor(p[1] * hh) + j)) * w + Math.min(w - 1, Math.max(0, Math.floor(p[0] * w) + i))) * 3; for (let k = 0; k < 3; k++) c[k] += T[px[q + k]]; }
    if (Math.min(...c) <= 0) { toast("Trop sombre : cliquez sur un gris ou un blanc plus clair."); return; }
    const t = Math.log2(c[2] / c[0]) / 1.5, n = -(Math.log2(c[0] / c[1]) + 0.75 * t) / 0.4, lim = (v: number) => Math.round(Math.min(100, Math.max(-100, v * 100)));
    this.mark(); this.dev.adj.temp = lim(t); this.dev.adj.tint = lim(n); this.act = -1; this.setTool("main"); this.changed(true);
  }

  private hover(e: PointerEvent) { this.cursorAt(e); }
  private ring: HTMLElement | null = null;
  private cursorAt(e: PointerEvent | null) {
    const paint = ["brush", "erase", "magic", "emagic", "ia", "eia", "heal", "clone", "warp"].includes(this.tool), pick = this.tool === "wb" || PICK.has(this.tool);
    this.stage.classList.toggle("paint", (paint || pick) && this.ready); this.pipette(pick && this.ready ? e : null); if (!e || !paint || !this.ready) { this.ring?.remove(); this.ring = null; return; }
    this.ring ??= h("div.dv-ring"); if (!this.ring.isConnected) this.stage.append(this.ring);
    const r = this.stage.getBoundingClientRect(), k = this.tool === "magic" || this.tool === "emagic" || this.tool === "ia" || this.tool === "eia" ? 1.2 : 2, d = Math.max(3, ((this.tool === "warp" ? this.wsize : this.size) * k * this.long * this.z) / this.dpr);
    this.ring.style.cssText = `left:${e.clientX - r.left}px;top:${e.clientY - r.top}px;width:${d}px;height:${d}px;--in:${Math.round(this.hard * 100)}%`;
  }
  private pip: HTMLElement | null = null; private pipAt: [number, number] = [0, 0]; private pipRaf = 0;
  /** Pipette : elle remplace la flèche, sa pointe est l'endroit prélevé ; la pastille montre la couleur dessous. */
  private pipette(e: PointerEvent | null) {
    if (!e) { this.pip?.remove(); return; }
    this.pip ??= h("div.dv-pip", svg(PIPETTE), h("i")); if (!this.pip.isConnected) this.stage.append(this.pip);
    const r = this.stage.getBoundingClientRect(); this.pip.style.left = `${e.clientX - r.left}px`; this.pip.style.top = `${e.clientY - r.top}px`; this.pipAt = this.toDev(e);
    this.pipRaf ||= requestAnimationFrame(() => { this.pipRaf = 0; const c = this.ready ? this.engine!.pixel(...this.pipAt) : null; if (c && this.pip) (this.pip.lastElementChild as HTMLElement).style.background = `rgb(${c.join(",")})`; });
  }

  // ---------- poignées posées sur l'image ----------

  private drawOver() {
    const keep = [...this.over.querySelectorAll(".dv-trail")], out: HTMLElement[] = [];
    if (this.tool === "crop") out.push(...this.cropBox());
    else if (!this.before) {
      const l = this.act >= 0 ? this.dev.layers[this.act] : null;
      if (l?.shape && (this.tool === "linear" || this.tool === "radial" || this.tool === "main")) out.push(...this.shapeHandles(l, l.shape));
      const mp = this.engine!.maps; if (this.showSpots && mp && this.tool === "main") for (const q of spotHeals(mp, this.dev.portrait)) {
        const [x, y] = this.toScr([q.x, q.y]); out.push(h("div.dv-h.dv-dot", { style: `left:${x}px;top:${y}px`, title: "Garder cette tache", onpointerdown: (e: PointerEvent) => { e.stopPropagation(); this.mark(); this.dev.portrait.keep = [...this.dev.portrait.keep, [q.x, q.y]]; this.fix(); this.changed(true); this.paint(true); } }));
      }
      if (this.tool === "heal" || this.tool === "clone") this.dev.heals.forEach((q, i) => {
        const p = q.pts[Math.floor(q.pts.length / 2)], [x, y] = this.toScr(p), sel = i === this.healSel;
        out.push(h("div.dv-h.dv-dot" + (sel ? ".on" : ""), { style: `left:${x}px;top:${y}px`, title: "Retouche : Suppr pour l'enlever", onpointerdown: (e: PointerEvent) => { e.stopPropagation(); this.healSel = i; this.drawOver(); this.drawPanel(); } }));
        if (sel) { const s: Pt = [p[0] + q.dx, p[1] + q.dy], [a, b] = this.toScr(s), d = Math.max(12, (q.r * 2 * this.long * this.z) / this.dpr);
          out.push(this.line(x, y, a, b), this.handle(a, b, "dv-src", (m) => { const n = makeHeal(this.engine!.orig!, this.head.w, this.head.h, q.pts, q.r, q.clone, [m[0] - p[0], m[1] - p[1]], q.soft, q.op); this.dev.heals[i] = n; this.fix(); }, `width:${d}px;height:${d}px`)); }
      });
      if (this.source) { const [x, y] = this.toScr(this.source); out.push(h("div.dv-h.dv-src", { style: `left:${x}px;top:${y}px;width:18px;height:18px` })); }
    }
    this.over.replaceChildren(...keep, ...out);
  }
  private line(x: number, y: number, a: number, b: number) { const d = Math.hypot(a - x, b - y); return h("div.dv-line", { style: `left:${x}px;top:${y}px;width:${d}px;transform:rotate(${Math.atan2(b - y, a - x)}rad)` }); }
  /** Poignée qu'on tire : `move` reçoit la position en fraction de l'image. */
  private handle(x: number, y: number, cls: string, move: (p: Pt, e: PointerEvent) => void, style = "") {
    return h("div.dv-h." + cls, { style: `left:${x}px;top:${y}px;${style}`, onpointerdown: (e: PointerEvent) => {
      e.stopPropagation(); e.preventDefault(); this.stage.setPointerCapture(e.pointerId); this.mark(); let last: PointerEvent | null = null, raf = 0;
      this.track((q) => { last = q; if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (last) { move(this.toImg(last), last); this.changed(); } }); }, () => { this.changed(true); this.paint(true); });
    } });
  }
  private shapeHandles(l: Layer, s: Shape): HTMLElement[] {
    const F = this.head.fullW, G = this.head.fullH, k = this.long;
    if (s.t === "linear") {
      const [ax, ay] = this.toScr(s.a), [bx, by] = this.toScr(s.b), mid: Pt = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2], [mx, my] = this.toScr(mid), n = Math.atan2(by - ay, bx - ax) + Math.PI / 2;
      const bar = (x: number, y: number, c: string) => h("div.dv-bar" + c, { style: `left:${x}px;top:${y}px;transform:translate(-50%,-50%) rotate(${n}rad)` });
      const set = (f: () => void) => { f(); this.reshape(l); };
      return [bar(ax, ay, ""), bar(mx, my, ".dash"), bar(bx, by, ""), this.handle(ax, ay, "dv-grip", (p) => set(() => (s.a = p))), this.handle(bx, by, "dv-grip.end", (p) => set(() => (s.b = p))),
        this.handle(mx, my, "dv-grip.mid", (p) => set(() => { const dx = p[0] - (s.a[0] + s.b[0]) / 2, dy = p[1] - (s.a[1] + s.b[1]) / 2; s.a = [s.a[0] + dx, s.a[1] + dy]; s.b = [s.b[0] + dx, s.b[1] + dy]; }))];
    }
    const c = Math.cos(s.ang), n = Math.sin(s.ang), at = (u: number, v: number): Pt => [s.c[0] + ((u * c - v * n) * k) / F, s.c[1] + ((u * n + v * c) * k) / G];
    const loc = (p: Pt): Pt => { const X = ((p[0] - s.c[0]) * F) / k, Y = ((p[1] - s.c[1]) * G) / k; return [X * c + Y * n, -X * n + Y * c]; };
    const [cx, cy] = this.toScr(s.c), px = (this.long * this.z) / this.dpr, rot = s.ang - ((this.dev.crop?.angle ?? 0) * Math.PI) / 180, H = (p: Pt) => this.toScr(p);
    const ell = (q: number, cl: string) => h("div.dv-ell" + cl, { style: `left:${cx}px;top:${cy}px;width:${2 * s.rx * px * q}px;height:${2 * s.ry * px * q}px;transform:translate(-50%,-50%) rotate(${rot}rad)` }), set = (f: () => void) => { f(); this.reshape(l); };
    const e1 = H(at(s.rx, 0)), e2 = H(at(0, s.ry)), e3 = H(at(s.rx * (1 - s.feather), 0)), e4 = H(at(0, -s.ry - 26 / px));
    return [ell(1, ""), ell(1 - s.feather, ".dash"), this.handle(cx, cy, "dv-grip.mid", (p) => set(() => (s.c = p))), this.handle(...e1, "dv-grip", (p) => set(() => (s.rx = Math.max(0.005, Math.abs(loc(p)[0]))))),
      this.handle(...e2, "dv-grip", (p) => set(() => (s.ry = Math.max(0.005, Math.abs(loc(p)[1]))))), this.handle(...e3, "dv-grip.soft", (p) => set(() => (s.feather = Math.min(0.99, Math.max(0.02, 1 - Math.abs(loc(p)[0]) / s.rx))))),
      this.handle(...e4, "dv-grip.rot", (p) => set(() => (s.ang = Math.atan2((p[1] - s.c[1]) * G, (p[0] - s.c[0]) * F) + Math.PI / 2)))];
  }

  // ---------- recadrage ----------

  private inside(c: Crop): boolean { const g = geometry(this.head.fullW, this.head.fullH, c); return [[0, 0], [g.w, 0], [0, g.h], [g.w, g.h]].every(([x, y]) => { const p = apply3(g.m, x, y); return p.every((v) => v > -0.0015 && v < 1.0015); }); }
  /** Va le plus loin possible de `a` (valable) vers `b`. */
  private toward(a: Crop, b: Crop): Crop {
    if (this.inside(b)) return b; let lo = 0, hi = 1; const mix = (t: number): Crop => ({ cx: a.cx + (b.cx - a.cx) * t, cy: a.cy + (b.cy - a.cy) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t, angle: b.angle });
    for (let i = 0; i < 14; i++) { const t = (lo + hi) / 2; if (this.inside(mix(t))) lo = t; else hi = t; } return mix(lo);
  }
  private get crop(): Crop { return this.dev.crop ?? { cx: 0.5, cy: 0.5, w: 1, h: 1, angle: 0 }; }
  private setCrop(c: Crop) { this.dev.crop = c.w > 0.9995 && c.h > 0.9995 && !c.angle ? null : c; }
  private setAngle(a: number) {
    const c = { ...this.crop, angle: a }; let lo = 0, hi = 1; if (!this.inside(c)) { for (let i = 0; i < 16; i++) { const t = (lo + hi) / 2; if (this.inside({ ...c, w: c.w * t, h: c.h * t })) lo = t; else hi = t; } c.w *= lo; c.h *= lo; } this.setCrop(c);
  }
  private setRatio(r: number | null) {
    const { fullW: F, fullH: G } = this.head; this.ratio = r === null ? null : r === 0 ? F / G : r < 0 ? 1 / -r : F < G && r > 1 ? 1 / r : r;
    if (!this.ratio) return; const c = { ...this.crop }, w = c.w * F, hh = c.h * G, a = Math.sqrt(w * hh); let W = a * Math.sqrt(this.ratio), H = a / Math.sqrt(this.ratio); const k = Math.min(1, F / W, G / H); W *= k; H *= k; let q = { ...c, w: W / F, h: H / G };
    for (let i = 0; i < 60 && !this.inside(q); i++) q = { ...q, w: q.w * 0.97, h: q.h * 0.97, cx: q.cx + (0.5 - q.cx) * 0.08, cy: q.cy + (0.5 - q.cy) * 0.08 }; this.setCrop(q);
  }
  private cropBox(): HTMLElement[] {
    const { fullW: F, fullH: G } = this.head, c = this.crop, z = this.z / this.dpr, V = this.view(), sx = (x: number) => (x * F - V[6]) * z, sy = (y: number) => (y * G - V[7]) * z;
    const l = sx(c.cx - c.w / 2), t = sy(c.cy - c.h / 2), w = c.w * F * z, hh = c.h * G * z, box = h("div.dv-h.dv-crop", { style: `left:${l}px;top:${t}px;width:${w}px;height:${hh}px` }, h("i"), h("i"), h("i"), h("i"));
    const drag = (e: PointerEvent, ex: number, ey: number) => {
      e.stopPropagation(); e.preventDefault(); this.stage.setPointerCapture(e.pointerId); this.mark(); const x0 = e.clientX, y0 = e.clientY, a = { ...c };
      this.track((q) => {
        const dx = (q.clientX - x0) / z / F, dy = (q.clientY - y0) / z / G; let n: Crop;
        if (!ex && !ey) n = { ...a, cx: a.cx + dx, cy: a.cy + dy };
        else {
          let W = Math.max(0.02, a.w + dx * ex), H = Math.max(0.02, a.h + dy * ey);
          if (this.ratio) { if (!ex || (ey && Math.abs(dy * G) > Math.abs(dx * F))) W = (H * G * this.ratio) / F; else H = (W * F) / this.ratio / G; }
          n = { ...a, w: W, h: H, cx: a.cx + ((W - a.w) / 2) * ex, cy: a.cy + ((H - a.h) / 2) * ey };
        }
        this.setCrop(this.toward(a, n)); this.changed();
      }, () => this.changed(true));
    };
    box.addEventListener("pointerdown", (e) => drag(e as PointerEvent, 0, 0));
    for (const [ex, ey] of [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]]) box.append(h("b", { style: `left:${(ex + 1) * 50}%;top:${(ey + 1) * 50}%;cursor:${ex && ey ? (ex === ey ? "nwse" : "nesw") : ex ? "ew" : "ns"}-resize`, onpointerdown: (e: PointerEvent) => drag(e, ex, ey) }));
    return [box];
  }

  // ---------- reconnaissance ----------

  /** Image de travail des pinceaux automatiques : la photo entière, développée sans réglage. */
  private guide(): Guide {
    if (this.guideKeep) return this.guideKeep; return (this.guideKeep = guideOf(this.engine!, this.dev));
  }
  private scan(): Promise<Scan> { return (this.scanKeep ??= scanPeople(this.guide()).catch((e) => { this.scanKeep = null; throw e; })); }
  private async smart(what: "sujet" | "fond" | "personnes") {
    if (!this.ready || this.busy) return; const { mw, mh } = this.engine!, path = this.entry!.path;
    this.setWait("Recherche… (la première fois, l'outil se télécharge)");
    try {
      await new Promise((r) => setTimeout(r, 30)); const s = await this.scan(), made: [string, Uint8Array][] = [];
      if (what === "personnes") {
        const parts = PARTS.filter(([k]) => this.people.has(k)); if (!parts.length) throw new Error("cochez au moins une partie");
        if (s.person < 0.0015) throw new Error("aucune personne trouvée sur cette photo");
        if (!s.faces.length && parts.some(([k]) => ["iris", "sclere", "sourcils", "levres"].includes(k))) throw new Error("aucun visage assez net pour les yeux, les sourcils ou les lèvres");
        if (this.separate) for (const [k, n] of parts) made.push([n, partsMask(s, [k], mw, mh)]); else made.push([parts.length > 2 ? "Personnes" : parts.map(([, n]) => n).join(" + "), partsMask(s, parts.map(([k]) => k), mw, mh)]);
      } else { const m = await subjectMask(this.guide(), s, mw, mh); made.push(what === "sujet" ? ["Sujet", m] : ["Fond", combine.invert(m)]); }
      if (path !== this.entry?.path) return; const full = made.filter(([, m]) => m.some((v) => v > 60)); if (!full.length) throw new Error("rien trouvé sur cette photo");
      this.mark(); const cur = this.act >= 0 ? this.dev.layers[this.act] : null, empty = cur && !cur.mask.some((v) => v > 0);
      if (cur && (empty || this.resultMode !== "new") && !this.separate) { const m = full[0][1]; cur.mask = empty || !cur ? m : this.resultMode === "add" ? combine.add(cur.mask, m) : this.resultMode === "sub" ? combine.sub(cur.mask, m) : combine.and(cur.mask, m); cur.shape = undefined; if (empty && /^Calque \d+$/.test(cur.name)) cur.name = full[0][0]; }
      else for (const [n, m] of full) { if (this.dev.layers.length >= MAX_LAYERS) { toast(`${MAX_LAYERS} calques au maximum.`); break; } this.addLayer(n, m); }
      this.changed(true); this.blink();
    } catch (e) { toast("Masque impossible : " + String(e).replace(/^Error: /, ""), "err", 7000); }
    finally { this.setWait(""); }
  }

  // ---------- portrait ----------

  /** Réparations à jour dans l'image affichée (« Avant » montre la photo telle quelle). */
  private fix() { this.engine!.setHeals(this.before ? [] : this.engine!.heals(this.dev)); }
  /** Analyse des visages et de la peau, une seule fois par photo. */
  private portraitReady(): Promise<boolean> {
    const eng = this.engine!; if (eng.maps && eng.maps.moles !== this.dev.portrait.moles) { eng.setMaps(null); this.preparing = null; }
    if (eng.maps) return Promise.resolve(true); const head = eng.head, same = () => this.engine === eng && eng.head === head;
    return (this.preparing ??= (async () => {
      this.setWait("Analyse des visages et de la peau… (la première fois, l'outil se télécharge)");
      try { await new Promise((r) => setTimeout(r, 30)); if (!same()) return false; await prepare(eng, this.dev, this.scan()); if (!same()) return false; this.fix(); this.drawPanel(); this.paint(true); return true; }
      catch (e) { if (same()) { this.preparing = null; toast("Retouche impossible : " + String(e).replace(/^Error: /, ""), "err", 7000); } return false; }
      finally { if (same()) this.setWait(""); }
    })());
  }
  // ---------- Retouche IA ----------
  private iaToolNow(): IaTool { return this.iaTool === "libre" ? IA_FREE : IA_TOOLS.find((t) => t.id === this.iaTool) ?? IA_TOOLS[0]; }
  private async iaRefresh() {
    const path = this.entry?.path; if (!path) return;
    try { const l = await io.iaList(path); if (path !== this.entry?.path) return; this.iaInfo = l; if (this.retouch) this.drawPanel(); } catch (e) { if (path === this.entry?.path) { this.iaInfo = []; toast("Retouches IA illisibles : " + (e instanceof Error ? e.message : e), "err", 8000); } }
  }
  /** L'aperçu porte-t-il les bonnes retouches IA ? Sinon on le relit (annuler, avant/après, intensité, œil). Une seule lecture à la fois. */
  private async iaSync() {
    if (!this.ready) return; const want = this.before ? [] : iaOn(this.dev.ia), key = JSON.stringify(want); if (key === this.iaKey) return;
    if (this.iaLoading) { this.iaAgain = true; return; }
    this.iaKey = key; const path = this.entry!.path, eng = this.engine!;
    try {
      let px = this.iaPx.get(key);
      if (!px) {
        this.iaLoading = true; let p; try { p = await io.open(path, PREVIEW, want); } finally { this.iaLoading = false; }
        if (path !== this.entry?.path || this.engine !== eng) { this.iaAgain = false; return; } px = p.px; if (p.head.iaNote) toast(p.head.iaNote, "info", 7000);
        this.iaPx.set(key, px); if (this.iaPx.size > 3) this.iaPx.delete(this.iaPx.keys().next().value!);
      }
      eng.setPixels(px); this.guideKeep = null; this.scanKeep = null; this.fix(); this.paint(true);
    } catch (e) { console.warn(e); }
    if (this.iaAgain) { this.iaAgain = false; void this.iaSync(); }
  }
  private iaPanel(): (HTMLElement | null)[] {
    const s = settings.ia, key = s.googleKey.trim(), model = iaModel(s.model), demo = key === "demo", d = this.dev, tool = this.iaToolNow();
    const toSettings = () => window.dispatchEvent(new CustomEvent("planche:settings", { detail: "ia" }));
    const list = this.iaInfo.map((e) => {
      const ref = d.ia.find((r) => r.id === e.id), on = !!ref?.on, pct = Math.round((2 ** e.shift[0] - 1) * 100), warn = Math.abs(pct) >= 8 ? `Zone ${pct > 0 ? "éclaircie" : "assombrie"} d'environ ${Math.abs(pct)} % par l'IA` : e.reg === "aucun" ? "Recalage incertain : contrôlez les bords à 100 %" : "";
      return h("div.dv-ia-item",
        h("div.row", h("label.check.grow", { title: e.model + " · " + e.size }, h("input", { type: "checkbox", checked: on, onchange: (ev: Event) => { this.mark(); const c = (ev.target as HTMLInputElement).checked; if (ref) ref.on = c; else if (c) d.ia.push({ id: e.id, on: true, k: 1 }); this.changed(true); } }), e.label || "Retouche IA"),
          h("button.mini", { title: "Retirer cette retouche pour de bon", onclick: () => void this.iaDrop(e) }, "✕")),
        on && ref ? this.slider("Intensité", Math.round(ref.k * 100), 0, 100, (v) => { ref.k = v / 100; }, { def: 100 }) : null,
        warn ? h("span.hint.dv-ia-warn", "⚠ " + warn) : null);
    });
    if (!key) return [h("span.hint", "L'IA de Google (Nano Banana) refait une zone de la photo : looks, peau, cheveux, coiffures, accessoires, vêtements, fond. Chaque envoi est payé à Google avec votre propre clé (quelques dizaines de francs CFA)."),
      h("div.row", h("button.small.primary", { onclick: toSettings }, "Ajouter ma clé Google…")), ...list];
    const fams = [...new Set(IA_TOOLS.map((t) => t.fam))], zoneName = (z: IaZone) => IA_ZONES.find(([k]) => k === z)?.[1] ?? z, level = this.iaLevel || tool.def || 3;
    const pick = (v: string) => { this.iaTool = v; this.iaLevel = 0; this.iaColor = 0; this.iaZone = "auto"; this.drawPanel(); };
    const LV = tool.variant ? ["Modèle 1 · le plus fin", "Modèle 2", "Modèle 3", "Modèle 4", "Modèle 5 · le plus gros"] : ["1 · à peine visible", "2 · léger", "3 · moyen", "4 · marqué", "5 · fort"];
    return [
      h("select.dv-ia-sel", { "aria-label": "Outil", onchange: (e: Event) => pick((e.target as HTMLSelectElement).value) },
        ...fams.map((f) => h("optgroup", { label: f }, ...IA_TOOLS.filter((t) => t.fam === f).map((t) => h("option", { value: t.id, selected: t.id === tool.id }, t.name)))),
        h("optgroup", { label: "Autre" }, h("option", { value: "libre", selected: tool.id === "libre" }, "Consigne libre…"))),
      h("span.hint", tool.hint),
      tool.id === "libre" ? h("textarea.dv-ia-text", { rows: "3", placeholder: "Exemple : enlève la mèche qui passe devant l'œil gauche.", value: this.iaText, oninput: (e: Event) => { this.iaText = (e.target as HTMLTextAreaElement).value; } }) : null,
      tool.levels ? h("label.dv-ia-row", h("span", tool.variant ? "Modèle" : "Force"), h("select", { onchange: (e: Event) => { this.iaLevel = +(e.target as HTMLSelectElement).value; } }, ...LV.map((n, i) => h("option", { value: String(i + 1), selected: i + 1 === level }, n)))) : null,
      tool.colors ? h("label.dv-ia-row", h("span", "Couleur"), h("select", { onchange: (e: Event) => { this.iaColor = +(e.target as HTMLSelectElement).value; } }, ...tool.colors.map(([n], i) => h("option", { value: String(i), selected: i === this.iaColor }, n)))) : null,
      h("label.dv-ia-row", h("span", "Zone"), h("select", { onchange: (e: Event) => { this.iaZone = (e.target as HTMLSelectElement).value as IaZone | "auto"; } },
        h("option", { value: "auto", selected: this.iaZone === "auto" }, "Automatique : " + zoneName(tool.zone).toLowerCase()), ...IA_ZONES.map(([k, n]) => h("option", { value: k, selected: this.iaZone === k }, n)))),
      h("div.row", h("button.small.primary", { disabled: this.busy, onclick: () => void this.iaSend() }, "Envoyer à l'IA"), h("div.grow"), h("button.mini", { title: "Clé, modèle et taille", onclick: toSettings }, "Réglages…")),
      h("span.hint", demo ? "Mode démonstration : rien n'est envoyé ni payé, la zone est seulement adoucie pour montrer le parcours." : `Un envoi : ${iaMoney(iaPrice(s), s.fcfa)} au plus · ${model.name}. Seule la zone choisie part chez Google.`),
      h("span.hint", "Outils à l'essai : contrôlez chaque résultat à 100 %, surtout le teint et les traits. Rien n'est renvoyé tout seul."),
      ...list,
    ];
  }
  private async iaDrop(e: IaEntry) {
    if (!(await confirmBox("Retirer cette retouche IA", `« ${e.label || "Retouche IA"} » sera effacée pour de bon. Pour la retrouver, il faudra la renvoyer (et la repayer).`, "Retirer"))) return;
    const path = this.entry!.path; try { await io.iaRemove(path, [e.id]); } catch (err) { toast("Impossible de retirer la retouche : " + (err instanceof Error ? err.message : err), "err", 8000); return; }
    if (path !== this.entry?.path) return; const cut = (d: Dev) => { d.ia = d.ia.filter((r) => r.id !== e.id); }; cut(this.dev); this.undo.forEach(cut); this.redo.forEach(cut);
    await this.iaRefresh(); this.changed(true);
  }
  private async iaSend() {
    if (!this.ready || this.busy) return; const s = settings.ia, model = iaModel(s.model), tool = this.iaToolNow(), path = this.entry!.path, zone = this.iaZone === "auto" ? tool.zone : this.iaZone, { mw, mh } = this.engine!;
    if (tool.id === "libre" && this.iaText.trim().length < 4) { toast("Écrivez d'abord ce que l'IA doit changer."); return; }
    if (this.iaInfo.length >= 8) { toast("Cette photo a déjà 8 retouches IA : retirez-en une avant d'en ajouter."); return; }
    this.setWait("Recherche de la zone… (la première fois, l'outil se télécharge)");
    try {
      let mask: Uint8Array | null = null;
      if (zone !== "tout") {
        await new Promise((r) => setTimeout(r, 30)); const sc = await this.scan();
        if (sc.person < 0.0015) throw new Error("aucune personne trouvée sur cette photo. Choisissez la zone « Toute la photo ».");
        const face: Part[] = sc.faces.length ? ["visage", "sourcils", "iris", "sclere", "levres", "barbe"] : ["visage", "barbe"];
        const parts: Partial<Record<IaZone, Part[]>> = { visage: face, peau: sc.faces.length ? ["visage", "corps", "levres"] : ["visage", "corps"], cheveux: ["cheveux"], coiffure: ["cheveux"], vetements: ["vetements"], buste: ["corps", "vetements"] };
        mask = zone === "personne" ? await subjectMask(this.guide(), sc, mw, mh) : zone === "fond" ? combine.invert(await subjectMask(this.guide(), sc, mw, mh)) : partsMask(sc, parts[zone]!, mw, mh);
        if (!mask.some((v) => v > 60)) throw new Error("zone introuvable sur cette photo. Essayez une autre zone.");
      }
      if (path !== this.entry?.path) return;
      const grow = ({ visage: 0.012, peau: 0.006, cheveux: 0.012, coiffure: 0.07, vetements: 0.012, buste: 0.012, personne: 0.02, fond: 0.006, tout: 0 } as Record<IaZone, number>)[zone];
      const strict = !!mask && model.mask, level = this.iaLevel || tool.def || 3, prompt = iaPrompt(tool, level, this.iaColor, this.iaText, strict);
      const label = tool.id === "libre" ? this.iaText.trim().slice(0, 40) : tool.name + (tool.colors ? " · " + tool.colors[this.iaColor]?.[0] : "") + (tool.levels ? " · " + level : "");
      this.setWait(s.googleKey.trim() === "demo" ? "Démonstration…" : "L'IA travaille… (souvent moins d'une minute)");
      const out = await io.iaRun({ path, key: s.googleKey.trim(), model: s.model, size: s.size, prompt, mask: mask ? maskPng(mask, mw, mh) : null, strict, grow, ev: this.dev.adj.ev, prior: iaOn(this.dev.ia), tool: tool.id, label });
      if (path !== this.entry?.path) { toast("Retouche IA terminée : elle est rangée avec la photo précédente.", "info", 7000); return; }
      this.mark(); this.dev.ia.push({ id: out.id, on: true, k: 1 }); await this.iaRefresh(); this.setWait(""); this.changed(true);
      const pct = Math.round((2 ** out.shift[0] - 1) * 100), skin = zone !== "fond" && zone !== "vetements" && tool.id !== "cheveux_couleur";
      if (out.reg === "aucun") toast("Retouche posée, mais l'IA a un peu déplacé l'image : contrôlez les bords de la zone à 100 %.", "info", 9000);
      else if (skin && Math.abs(pct) >= 8) toast(`Attention : l'IA a ${pct > 0 ? "éclairci" : "assombri"} la zone d'environ ${Math.abs(pct)} %. Baissez l'intensité ou retirez la retouche si le teint a changé.`, "info", 10000);
      else toast("Retouche IA posée. Réglez son intensité ou coupez-la dans la liste.", "ok");
    } catch (e) { toast("Retouche IA : " + (e instanceof Error ? e.message : String(e)), "err", 10000); } finally { this.setWait(""); }
  }
  /** Onglet Retouche : préréglages et force en tête, puis une rubrique par partie du portrait. */
  private portraitPanel(): HTMLElement[] {
    const p = this.dev.portrait, m = this.engine!.maps, on = portraitActive(p), lbls: HTMLElement[] = []; let act: HTMLInputElement | null = null;
    const count = () => `Montrer les ${spotHeals(this.engine!.maps!, p).length} taches effacées`;
    const live = () => { p.on = true; if (act) act.checked = true; const mm = this.engine!.maps; if (mm && mm.moles === p.moles) { this.fix(); this.paint(true); for (const l of lbls) l.textContent = count(); } else void this.portraitReady(); };
    const chips = (list: [string, string, unknown][], cur: number, set: (i: number) => void) => h("div.dv-chips", ...list.map(([n, c], i) => h("button" + (i === cur ? ".on" : ""), { title: n, "aria-label": n, style: `--c:${c}`, onclick: () => { this.mark(); set(i); live(); this.changed(true); } })), h("span.muted.small", list[cur]?.[0] ?? ""));
    const skin = (k: PTab) => k === "visage" || k === "corps";
    const swatch = (t: number[] | null) => { if (!t) return null; const c = [2 ** t[0], 1, 2 ** t[1]], k = 0.82 / Math.max(...c); return h("span.dv-swatch", { style: `background:rgb(${c.map((v) => Math.round(255 * (v * k) ** (1 / 2.2))).join(",")})` }); };
    const head = h("section.dv-sec.open.dv-retouch", h("header", h("span.grow", "Retouche du portrait"), h("button.mini", { title: "Tout remettre à zéro", onclick: () => { this.mark(); this.dev.portrait = newPortrait(); this.showSpots = false; this.fix(); this.changed(true); this.paint(true); } }, "↺")), h("div.dv-body",
      h("div.row.dv-smart", ...PSETS.map(([n, t, v]) => h("button.small", { title: t, onclick: () => { this.mark(); this.dev.portrait = { ...newPortrait(v), on: true, moles: p.moles, keep: p.keep, lip: p.lip, blush: p.blush, hair: p.hair, tone: p.tone }; if (this.engine!.maps) { this.fix(); this.paint(true); } else void this.portraitReady(); this.changed(true); } }, n)), h("div.grow"),
        h("label.check", { title: "Couper ou remettre toute la retouche" }, (act = h("input", { type: "checkbox", checked: p.on, onchange: (e: Event) => { this.mark(); p.on = (e.target as HTMLInputElement).checked; if (p.on) live(); else { this.fix(); this.paint(true); } this.changed(true); } }) as HTMLInputElement), "Active")),
      this.slider("Force", p.impact, 0, 100, (v) => { p.impact = v; live(); }, { def: 100 }),
      h("span.hint", "La photo est analysée une fois ; ensuite tout bouge en direct. Copier puis Coller applique la même retouche à une série : chaque photo est analysée pour elle-même.")));
    const rm = this.dev.remodel, forme = this.sec("p_forme", "Remodeler" + (remodelActive(rm) ? "  •" : ""), () => [
      h("button" + (this.tool === "warp" ? ".primary" : "") + ".dv-big", { title: "Pousser, affiner, gonfler ou restaurer au pinceau (R)", onclick: () => this.setTool(this.tool === "warp" ? "main" : "warp") }, svg(TOOLS.find((t) => t?.[0] === "warp")![3]), this.tool === "warp" ? "Pinceau Remodeler : activé" : "Remodeler au pinceau"),
      h("div.seg.dv-modes", ...WARPS.map(([k, n, tip]) => h("button.small" + (this.tool === "warp" && this.wkind === k ? ".on" : ""), { title: tip, onclick: () => { this.wkind = k; this.setTool("warp"); } }, n))),
      h("span.hint", "Taille, bras, hanches, cheveux, vêtements : passez le pinceau là où il faut. Les curseurs ci-dessous règlent le visage tout seuls."),
      ...FACE.map(([k, n, tip]) => { const s = this.slider(n, rm.v[k], -100, 100, (v) => { this.dev.remodel.v[k] = v; if (!this.engine!.faces) void this.faceReady(); }); s.title = tip; return s; }),
      rm.strokes.length ? h("button.small", { onclick: () => { this.mark(); this.dev.remodel.strokes = []; this.changed(true); this.paint(true); } }, "Effacer le remodelage au pinceau") : null,
    ], () => { this.dev.remodel = newRemodel(); this.paint(true); });
    return [head, forme, this.sec("p_ia", "Retouche IA" + (this.dev.ia.some((r) => r.on) ? "  •" : ""), () => this.iaPanel()), ...PTABS.map(([tab, name, keys]) => this.sec("p_" + tab, name + (keys.some(([q]) => p.v[q]) ? "  •" : ""), () => [
      ...keys.flatMap(([k, n, tip]) => { const s = this.slider(n, p.v[k], PTWO.has(k) ? -100 : 0, 100, (v) => { p.v[k] = v; live(); }); if (tip) s.title = tip;
        return k === "lip_c" ? [s, chips(LIPS, p.lip, (i) => { p.lip = i; if (!p.v.lip_c) p.v.lip_c = 40; })] : k === "blush" ? [s, chips(BLUSH, p.blush, (i) => { p.blush = i; if (!p.v.blush) p.v.blush = 40; })] : k === "hair_c" ? [s, chips(HAIR, p.hair, (i) => { p.hair = i; if (!p.v.hair_c) p.v.hair_c = 60; })] : [s]; }),
      tab === "teint" ? h("div.row.dv-tone", h("button.small" + (this.tool === "tone" ? ".primary" : ""), { title: "Cliquez ensuite sur la peau qui a le teint voulu", onclick: () => this.setTool(this.tool === "tone" ? "main" : "tone") }, "Pipette : choisir le teint"), swatch(p.tone ?? m?.tone ?? null), h("div.grow"), p.tone ? h("button.small", { title: "Reprendre le teint du visage", onclick: () => { this.mark(); p.tone = null; this.changed(true); } }, "Automatique") : h("span.muted.small", "Teint du visage")) : null,
      skin(tab) ? h("label.check", h("input", { type: "checkbox", checked: p.moles, onchange: (e: Event) => { this.mark(); p.moles = (e.target as HTMLInputElement).checked; live(); this.changed(true); } }), "Garder les grains de beauté") : null,
      m && on && skin(tab) ? h("label.check", h("input", { type: "checkbox", checked: this.showSpots, onchange: (e: Event) => { this.showSpots = (e.target as HTMLInputElement).checked; this.drawPanel(); this.paint(); } }), (() => { const l = h("span", count()); lbls.push(l); return l; })()) : null,
      this.showSpots && m && on && skin(tab) ? h("span.hint", "Cliquez sur un point pour garder cette tache sur la photo.") : null,
    ], () => { keys.forEach(([q]) => (p.v[q] = 0)); this.fix(); this.paint(true); }))];
  }

  // ---------- barre d'outils ----------

  private setTool(t: Tool) {
    if (this.retouch && !RTOOLS.has(t)) return; const crop = this.tool === "crop" || t === "crop", tone = PICK.has(this.tool) || PICK.has(t); this.tool = t; if (crop) this.zoom = 0; if (t === "crop") this.engine?.dropDetail();
    this.drawTools(); this.cursorAt(null); if (crop || tone || this.retouch) this.drawPanel(); this.layout(); this.paint(crop);
  }
  private drawTools() {
    if (this.mode === "looks" && this.looks) { this.lookTools(); return; }
    this.bar.replaceChildren(...TOOLS.filter((t) => (this.retouch ? t && RTOOLS.has(t[0]) : t?.[0] !== "tone")).map((t) => t ? h("button.dv-tool" + (this.tool === t[0] ? ".on" : ""), { title: t[1] + (t[2] ? ` (${t[2]})` : ""), "aria-label": t[1], disabled: !this.ready, onclick: () => this.setTool(t[0]) }, svg(t[3]), h("span", NAMES[t[0]] ?? t[1])) : h("div.dv-sep")));
    const t = this.tool, o: (HTMLElement | null)[] = [], rng = (label: string, v: number, min: number, max: number, set: (v: number) => void, fmt = (n: number) => String(Math.round(n))) => { const out = h("output", fmt(v)), i = h("input", { type: "range", min: String(min), max: String(max), step: "any", value: String(v), oninput: () => { const n = +(i as HTMLInputElement).value; set(n); out.textContent = fmt(n); } }); return h("label.dv-opt", label, i, out); };
    const size = () => rng("Taille", Math.sqrt(this.size) * 100, 3, 55, (v) => (this.size = (v / 100) ** 2), (v) => String(Math.round(((v / 100) ** 2) * 1000))), hard = () => rng("Dureté", this.hard * 100, 0, 98, (v) => (this.hard = v / 100)), flow = () => rng("Opacité", this.flow * 100, 2, 100, (v) => (this.flow = v / 100));
    if (t !== "main") o.push(h("span.strong", t === "wb" ? "Pipette des blancs" : PICK.has(t) ? "Pipette" : NAMES[t] ?? ""));
    if (t === "warp") o.push(this.retouch ? null : h("div.seg", ...WARPS.map(([k, n, tip]) => h("button.small" + (this.wkind === k ? ".on" : ""), { title: tip, onclick: () => { this.wkind = k; this.setTool("warp"); } }, n))), rng("Taille", Math.sqrt(this.wsize) * 100, 8, 60, (v) => (this.wsize = (v / 100) ** 2), (v) => String(Math.round(((v / 100) ** 2) * 1000))), rng("Force", this.wforce * 100, 5, 100, (v) => (this.wforce = v / 100)));
    if (t === "brush" || t === "erase" || t === "clone") o.push(size(), hard(), flow());
    if (t === "heal") o.push(size(), h("span.muted.small", "Cliquez sur le défaut. Alt + clic : choisir la source."));
    if (t === "clone") o.push(h("span.muted.small", "Alt + clic : source."));
    if (t === "magic" || t === "emagic") o.push(size(), rng("Tolérance", this.tol, 1, 100, (v) => (this.tol = v)), h("label.check", h("input", { type: "checkbox", checked: this.everywhere, onchange: (e: Event) => (this.everywhere = (e.target as HTMLInputElement).checked) }), "Partout dans l'image"));
    if (t === "ia" || t === "eia") o.push(size(), h("span.muted.small", "Un trait sur l'objet suffit."));
    if (t === "linear" || t === "radial") o.push(h("span.muted.small", t === "linear" ? "Tirez depuis le côté à régler. Maj : bien droit." : "Tirez depuis le centre. Maj : cercle parfait."));
    if (t === "wb") o.push(h("span.muted.small", "Cliquez sur quelque chose de gris ou de blanc."));
    if (t === "tone") o.push(h("span.muted.small", "Cliquez sur la peau qui a le teint voulu."));
    if (t === "lvb" || t === "lvw") o.push(h("span.muted.small", t === "lvb" ? "Cliquez sur ce qui doit être noir." : "Cliquez sur ce qui doit être blanc."));
    if (t === "plage") o.push(h("span.muted.small", "Cliquez dans la photo sur la couleur à régler."));
    if (t === "curve") o.push(h("span.muted.small", "Cliquez dans la photo : un point se pose sur la courbe à cet endroit."));
    if (t === "main") o.push(this.entry ? h("span.strong.dv-name", this.entry.name) : null);
    this.opts.replaceChildren(...o.filter((x): x is HTMLElement => !!x), h("div.grow"), this.info,
      h("button.small", { title: "Ajuster à la fenêtre (F)", onclick: () => { this.zoom = 0; this.paint(true); } }, "Ajuster"), h("button.small", { title: "Taille réelle (1)", onclick: () => this.zoomTo(1) }, "100 %"),
      h("button.small" + (this.before ? ".primary" : ""), { title: "Voir la photo sans réglages (Y)", onclick: () => this.setBefore(!this.before) }, "Avant"),
      h("button.small", { title: "Annuler (Cmd/Ctrl + Z)", disabled: !this.undo.length, onclick: () => this.step(true) }, "↶ Annuler"), h("button.small", { title: "Rétablir (Cmd/Ctrl + Maj + Z)", disabled: !this.redo.length, onclick: () => this.step(false) }, "↷ Rétablir"));
  }
  private setBefore(b: boolean) { this.before = b; this.drawTools(); this.fix(); this.paint(true); void this.iaSync(); }

  // ---------- panneau ----------

  private sec(key: string, title: string, body: () => (HTMLElement | null)[], reset?: () => void): HTMLElement {
    const on = this.openSecs.has(key);
    return h("section.dv-sec" + (on ? ".open" : ""), h("header", { onclick: () => { if (on) this.openSecs.delete(key); else this.openSecs.add(key); this.drawPanel(); } }, h("span.chev", "›"), h("span.grow", title), reset && on ? h("button.mini", { title: "Remettre à zéro", onclick: (e: Event) => { e.stopPropagation(); this.mark(); reset(); this.changed(true); } }, "↺") : null), on ? h("div.dv-body", ...body().filter((x): x is HTMLElement => !!x)) : null);
  }
  private slider(label: string, v: number, min: number, max: number, set: (v: number) => void, o: { step?: number; def?: number; cls?: string } = {}): HTMLElement {
    const step = o.step ?? 1, def = o.def ?? 0, fmt = (n: number) => (step < 1 ? n.toFixed(2).replace(".", ",") : String(Math.round(n))); let live = false;
    const r = h("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(v) }) as HTMLInputElement, n = h("input.dv-num", { type: "text", value: fmt(v) }) as HTMLInputElement;
    const bar = () => { const a = (+r.value - min) / (max - min), b = (def - min) / (max - min); r.style.setProperty("--a", Math.min(a, b) * 100 + "%"); r.style.setProperty("--b", Math.max(a, b) * 100 + "%"); };
    const put = (x: number) => { if (!live) { this.mark(); live = true; } x = Math.min(max, Math.max(min, x)); r.value = String(x); n.value = fmt(+r.value); bar(); set(+r.value); this.changed(); };
    r.addEventListener("input", () => put(+r.value)); r.addEventListener("change", () => { live = false; this.drawTools(); });
    n.addEventListener("change", () => { const x = parseFloat(n.value.replace(",", ".")); put(Number.isFinite(x) ? x : def); live = false; }); n.addEventListener("focus", () => n.select());
    n.addEventListener("keydown", (e) => { if (e.key === "Enter") n.blur(); if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); put(+r.value + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1)); } });
    const zero = () => { put(def); live = false; }; bar();
    return h("div.dv-sl" + (o.cls ? "." + o.cls : ""), h("span", { title: "Double-clic : remettre à zéro", ondblclick: zero }, label), r, n);
  }
  private keysOf(a: Adj, list: [Key, string][]) { return list.map(([k, n]) => this.slider(n, a[k], TWO_WAY.has(k) ? (k === "ev" ? -5 : -100) : 0, k === "ev" ? 5 : 100, (v) => (a[k] = v), { step: k === "ev" ? 0.05 : 1, cls: k === "temp" || k === "tint" ? k : undefined })); }

  private drawPanel() {
    if (!this.ready) { this.panel.replaceChildren(); this.placeLook(); return; }
    if (this.mode === "looks") { this.lookPanel(); return; }
    const top = this.panel.scrollTop, d = this.dev, l = this.act >= 0 ? d.layers[this.act] : null, a = l ? l.adj : d.adj, zero = (list: [Key, string][]) => () => list.forEach(([k]) => (a[k] = 0));
    this.drawTools();
    if (this.tool === "crop") { this.panel.replaceChildren(this.cropPanel()); return; }
    this.redraw = [];
    if (this.retouch) { this.panel.replaceChildren(this.hist, this.actions(), ...this.portraitPanel()); this.panel.scrollTop = top; this.drawHist(); return; }
    const where = l ? h("p.dv-where", "Réglages du calque ", h("b", l.name)) : null;
    this.panel.replaceChildren(this.hist, this.actions(), this.sec("masques", "Calques et masques", () => this.masks()), ...(where ? [where] : []),
      this.sec("lumiere", "Lumière", () => [l ? null : h("div.row", h("button.small", { title: "Exposition, hautes lumières et ombres calculées pour cette photo", onclick: () => this.auto() }, "Auto")), ...this.keysOf(a, LIGHT)], zero(LIGHT)),
      this.sec("couleur", "Couleur", () => [l ? null : this.lookRow(), l ? null : h("div.row", h("button.small" + (this.tool === "wb" ? ".primary" : ""), { onclick: () => this.setTool("wb") }, "Pipette"), h("label.check", h("input", { type: "checkbox", checked: d.bw, onchange: (e: Event) => { this.mark(); d.bw = (e.target as HTMLInputElement).checked; this.changed(); } }), "Noir et blanc")), ...this.keysOf(a, COLOR)], () => { zero(COLOR)(); if (!l) d.rendu = "standard"; }),
      this.sec("details", "Détails et peau", () => this.keysOf(a, DETAIL), zero(DETAIL)),
      ...(l ? [] : [
        this.sec("niveaux", "Niveaux", () => this.levelsBox(), () => (d.levels = newLevels())),
        this.sec("courbe", "Courbe", () => this.curveBox(), () => { d.curves = newCurves(); this.csel = -1; }),
        this.sec("tsl", "Couleurs une par une", () => this.hslBox(), () => (d.hsl = BANDS.map(() => [0, 0, 0]))),
        this.sec("selective", "Correction sélective" + (d.sel.some((q) => q.some((v) => v)) ? "  •" : ""), () => this.selBox(), () => (d.sel = newSel())),
        this.sec("avance", "Éditeur de couleurs avancé" + (d.plages.length ? "  •" : ""), () => this.plageBox(), () => { d.plages = []; this.zoneOn = false; }),
        this.sec("teintes", "Teinter ombres et lumières", () => [this.wheel2("Général", d.master), ...["Ombres", "Tons moyens", "Hautes lumières"].map((n, i) => this.wheel2(n, d.grade[i]))], () => [d.master, ...d.grade].forEach((g) => { g.s = 0; g.l = 0; })),
        this.sec("effets", "Effets", () => [this.slider("Vignettage", d.vig, -100, 100, (v) => (d.vig = v)), this.slider("Grain", d.grain, 0, 100, (v) => (d.grain = v))], () => { d.vig = 0; d.grain = 0; }),
      ]));
    this.panel.scrollTop = top; this.drawHist();
  }

  private actions() {
    return h("div.dv-actions", h("button.small", { title: "Copier les réglages (Cmd/Ctrl + C)", onclick: () => this.copy() }, "Copier"),
      h("button.small", { title: "Coller sur les photos choisies en bas (Cmd/Ctrl + V)", disabled: !this.clip, onclick: () => void this.paste() }, this.picked.size > 1 ? `Coller sur ${this.picked.size}` : "Coller"),
      h("button.small", { title: "Revenir à la photo d'origine", onclick: () => { this.mark(); this.dev = newDev(); this.act = -1; this.fix(); this.changed(true); this.layout(); } }, "↺"),
      h("div.grow"), h("button.small.primary", { title: "Exporter les photos choisies (Cmd/Ctrl + E)", onclick: () => this.exportBox() }, this.picked.size > 1 ? `Exporter ${this.picked.size}` : "Exporter"));
  }

  private masks(): (HTMLElement | null)[] {
    const d = this.dev, l = this.act >= 0 ? d.layers[this.act] : null, filled = !!l && l.mask.some((v) => v > 0);
    const item = (i: number, q: Layer) => h("div.dv-layer" + (i === this.act ? ".on" : ""), { onclick: () => { this.act = i; this.changedView(); }, ondblclick: () => this.rename(q), oncontextmenu: (e: MouseEvent) => { this.act = i; this.changedView(); contextMenu(e, this.layerMenu(q, i)); } },
      h("input", { type: "checkbox", checked: q.on, title: "Activer ou couper ce calque", onclick: (e: Event) => { e.stopPropagation(); this.mark(); q.on = (e.target as HTMLInputElement).checked; this.changed(); } }), this.thumb(q), h("span.grow", q.name), h("span.muted.small", q.op < 100 ? q.op + " %" : ""), h("button.icon", { title: "Supprimer le calque", onclick: (e: Event) => { e.stopPropagation(); this.removeLayer(i); } }, "✕"));
    return [
      h("div.row.dv-smart", h("button.small", { onclick: () => void this.smart("sujet") }, "Sujet"), h("button.small", { onclick: () => void this.smart("fond") }, "Fond"), h("button.small", { onclick: (e: MouseEvent) => this.peopleMenu(e) }, "Personnes ▾"),
        h("div.grow"), h("button.small", { title: "Un calque déjà réglé : il ne reste qu'à peindre", onclick: (e: MouseEvent) => contextMenu(e, STYLES.map(([n, s, t]) => ({ label: n, action: () => { if (d.layers.length >= MAX_LAYERS) return; this.mark(); this.addLayer(n, new Uint8Array(this.engine!.mw * this.engine!.mh), { ...s }); this.setTool(t); this.changed(true); } }))) }, "Pinceaux de styles ▾")),
      filled ? h("div.row", h("span.muted.small", "Résultat"), h("select.small", { onchange: (e: Event) => (this.resultMode = (e.target as HTMLSelectElement).value as "new") }, ...([["new", "dans un nouveau calque"], ["add", "ajouté à ce calque"], ["sub", "retiré de ce calque"], ["and", "gardé seulement en commun"]] as const).map(([v, t]) => h("option", { value: v, selected: this.resultMode === v }, t)))) : null,
      h("div.row", h("span.strong.grow", "Calques"), h("button.small", { title: "Nouveau calque vide", onclick: (e: MouseEvent) => contextMenu(e, [{ label: "Nouveau calque vide", action: () => this.newLayer(0) }, { label: "Nouveau calque plein", action: () => this.newLayer(255) }, { label: "Dupliquer ce calque", disabled: !l, action: () => this.dup() }]) }, "+ ▾"), h("button.small", { title: "Supprimer ce calque", disabled: !l, onclick: () => this.removeLayer(this.act) }, "−")),
      h("div.dv-layers", ...d.layers.map((q, i) => item(i, q)).reverse(), h("div.dv-layer.base" + (this.act < 0 ? ".on" : ""), { onclick: () => { this.act = -1; this.changedView(); } }, h("span.dv-mini.full"), h("span.grow", "Image entière"))),
      l ? this.slider("Opacité", l.op, 0, 100, (v) => (l.op = v), { def: 100 }) : null,
      l ? h("div.row.wrap", h("button.small", { disabled: !filled || d.layers.length < 2, onclick: (e: MouseEvent) => this.combineMenu(e, l) }, "Combiner les masques ▾"), h("button.small", { disabled: !filled, onclick: () => this.refineBox(l) }, "Améliorer…"), h("button.small", { title: "Le calque agit là où il n'agissait pas", onclick: () => this.edit(l, (m) => combine.invert(m), true) }, "Inverser"), h("button.small", { onclick: (e: MouseEvent) => contextMenu(e, this.layerMenu(l, this.act)) }, "Plus ▾")) : null,
      l ? h("div.row", h("span.muted.small", "Voir le masque"), h("select.small", { onchange: (e: Event) => { this.showMask = (e.target as HTMLSelectElement).value as "off"; this.paint(); } }, ...([["off", "non"], ["red", "en rouge"], ["gray", "en noir et blanc"]] as const).map(([v, t]) => h("option", { value: v, selected: this.showMask === v }, t)))) : null,
      l ? h("label.check", h("input", { type: "checkbox", checked: !!l.lum, onchange: (e: Event) => { this.mark(); l.lum = (e.target as HTMLInputElement).checked ? [0, 0.35] : undefined; this.changed(true); this.blink(); } }), "Seulement une plage de luminosité") : null,
      ...(l?.lum ? [this.slider("De", l.lum[0] * 100, 0, 100, (v) => { l.lum![0] = Math.min(v / 100, l.lum![1]); }), this.slider("À", l.lum[1] * 100, 0, 100, (v) => { l.lum![1] = Math.max(v / 100, l.lum![0]); }, { def: 100 })] : []),
      this.healSel >= 0 && d.heals[this.healSel] ? h("div.row", h("span.muted.small.grow", `Retouche ${this.healSel + 1} sur ${d.heals.length}`), h("button.small", { onclick: () => this.dropHeal() }, "Enlever")) : null,
    ];
  }
  private changedView() { this.drawPanel(); this.paint(); }
  private dropHeal() { if (!this.dev.heals[this.healSel]) return; this.mark(); this.dev.heals.splice(this.healSel, 1); this.healSel = -1; this.fix(); this.changed(true); this.paint(true); }
  private thumbs = new WeakMap<Uint8Array, HTMLCanvasElement>();
  private thumb(l: Layer): HTMLElement {
    let c = this.thumbs.get(l.mask); if (!c) { const { mw, mh } = this.engine!, W = 34, H = 24, k = Math.max(mw / W, mh / H), ox = (mw - W * k) / 2, oy = (mh - H * k) / 2; c = document.createElement("canvas"); c.width = W; c.height = H; c.className = "dv-mini"; const x = c.getContext("2d")!, m = x.createImageData(W, H); for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const X = Math.floor(ox + (i + 0.5) * k), Y = Math.floor(oy + (j + 0.5) * k), v = X < 0 || Y < 0 || X >= mw || Y >= mh ? 0 : l.mask[Y * mw + X], q = (j * W + i) * 4; m.data[q] = m.data[q + 1] = m.data[q + 2] = v; m.data[q + 3] = 255; } x.putImageData(m, 0, 0); this.thumbs.set(l.mask, c); }
    return c;
  }
  private edit(l: Layer, f: (m: Uint8Array) => Uint8Array, flip = false) { this.mark(); if (flip && l.shape?.t === "radial") { l.shape = { ...l.shape, out: !l.shape.out }; l.mask = rasterShape(l.shape, this.engine!.mw, this.engine!.mh); } else { l.mask = f(l.mask); l.shape = undefined; } this.changed(true); this.blink(); }
  private newLayer(v: number) { if (this.dev.layers.length >= MAX_LAYERS) { toast(`${MAX_LAYERS} calques au maximum.`); return; } this.mark(); this.addLayer("Calque", new Uint8Array(this.engine!.mw * this.engine!.mh).fill(v)); this.changed(true); }
  private dup() { const l = this.dev.layers[this.act]; if (!l || this.dev.layers.length >= MAX_LAYERS) return; this.mark(); const n = this.addLayer(l.name + " copie", l.mask, { ...l.adj }); n.op = l.op; n.shape = l.shape && structuredClone(l.shape); n.lum = l.lum && [...l.lum]; this.changed(true); }
  private removeLayer(i: number) { if (!this.dev.layers[i]) return; this.mark(); this.dev.layers.splice(i, 1); this.act = Math.min(this.act >= i ? this.act - 1 : this.act, this.dev.layers.length - 1); this.changed(true); }
  private rename(l: Layer) { const i = h("input", { type: "text", value: l.name }) as HTMLInputElement, m = modal("Nom du calque"); const ok = () => { if (i.value.trim()) { this.mark(); l.name = i.value.trim(); this.changed(true); } m.close(); }; i.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); }); m.body.append(i); m.foot.append(h("button.primary", { onclick: ok }, "OK")); i.focus(); i.select(); }
  private layerMenu(l: Layer, i: number): MenuItem[] {
    const { mw, mh } = this.engine!, mv = (to: number) => { this.mark(); this.dev.layers.splice(i, 1); this.dev.layers.splice(to, 0, l); this.act = to; this.changed(true); };
    return [{ label: "Renommer…", action: () => this.rename(l) }, { label: "Dupliquer", action: () => this.dup() }, { label: "Monter", disabled: i >= this.dev.layers.length - 1, action: () => mv(i + 1) }, { label: "Descendre", disabled: i <= 0, action: () => mv(i - 1) }, "-",
      { label: "Remplir le masque", action: () => this.edit(l, () => new Uint8Array(mw * mh).fill(255)) }, { label: "Vider le masque", action: () => this.edit(l, () => new Uint8Array(mw * mh)) }, { label: "Remettre les réglages à zéro", action: () => { this.mark(); l.adj = noAdj(); this.changed(true); } }, "-", { label: "Supprimer le calque", danger: true, action: () => this.removeLayer(i) }];
  }
  private combineMenu(e: MouseEvent, l: Layer) {
    const items: MenuItem[] = []; this.dev.layers.forEach((o) => { if (o === l) return; if (items.length) items.push("-"); items.push({ label: `Ajouter « ${o.name} »`, action: () => this.edit(l, (m) => combine.add(m, o.mask)) }, { label: `Retirer « ${o.name} »`, action: () => this.edit(l, (m) => combine.sub(m, o.mask)) }, { label: `Garder le commun avec « ${o.name} »`, action: () => this.edit(l, (m) => combine.and(m, o.mask)) }); }); contextMenu(e, items);
  }
  private peopleMenu(e: MouseEvent) {
    const box = h("div.dv-people", ...PARTS.map(([k, n]) => h("label.check", h("input", { type: "checkbox", checked: this.people.has(k), onchange: (ev: Event) => { if ((ev.target as HTMLInputElement).checked) this.people.add(k); else this.people.delete(k); } }), n)), h("hr"),
      h("label.check", h("input", { type: "checkbox", checked: this.separate, onchange: (ev: Event) => (this.separate = (ev.target as HTMLInputElement).checked) }), "Masques séparés"), h("button.primary", { onclick: () => { closeMenu(); void this.smart("personnes"); } }, "Créer un masque"));
    contextMenu(e, [{ row: box }]);
  }
  private refineBox(l: Layer) {
    const { mw, mh } = this.engine!, from = l.mask, shape = l.shape; let rad = 12, crisp = 1.35, soft = 0, t = 0, ok = false; this.mark(); const g = this.guide(), was = this.showMask; if (was === "off") this.showMask = "red";
    const run = () => { clearTimeout(t); t = window.setTimeout(() => { let m = rad > 0 ? refine(from, mw, mh, g, rad, 2e-4, crisp) : from; if (soft > 0) m = feather(m, mw, mh, soft); l.mask = m; l.shape = undefined; this.paint(); }, 60); };
    const row = (n: string, v: number, a: number, b: number, s: number, f: (x: number) => void) => h("label.field.inline", h("span", n), h("input", { type: "range", min: String(a), max: String(b), step: String(s), value: String(v), oninput: (e: Event) => { f(+(e.target as HTMLInputElement).value); run(); } }));
    const m = modal("Améliorer le masque", { onClose: () => { clearTimeout(t); this.showMask = was; if (!ok) { l.mask = from; l.shape = shape; this.undo.pop(); } this.changed(true); } }); m.el.closest(".backdrop")?.classList.add("dv-clear");
    m.body.append(h("p.muted", "Le bord du masque se recale sur les vrais contours : cheveux, tissu, feuilles."), row("Recherche du bord", rad, 0, 40, 1, (x) => (rad = x)), row("Bord plus net", crisp, 1, 4, 0.05, (x) => (crisp = x)), row("Contour progressif", soft, 0, 60, 1, (x) => (soft = x)));
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => { ok = true; m.close(); } }, "Garder")); run();
  }

  private cropPanel(): HTMLElement {
    const c = this.crop;
    return h("div.dv-body.dv-cropp", h("h3", "Recadrer"), h("div.row.wrap", ...RATIOS.map(([n, r]) => h("button.small", { onclick: () => { this.mark(); this.setRatio(r); this.changed(true); } }, n))), this.slider("Redresser", c.angle, -45, 45, (v) => this.setAngle(v), { step: 0.1 }),
      h("div.row", h("button", { onclick: () => { this.mark(); this.ratio = null; this.dev.crop = null; this.changed(true); } }, "Photo entière"), h("button.primary", { onclick: () => this.setTool("main") }, "Terminé")));
  }

  private auto() {
    const d = newDev(), s = this.engine!.snapshot(d, 256, true), v: number[] = []; for (let i = 0; i < s.data.length; i += 4) v.push(0.2126 * (s.data[i] / 255) ** 2.2 + 0.7152 * (s.data[i + 1] / 255) ** 2.2 + 0.0722 * (s.data[i + 2] / 255) ** 2.2); v.sort((a, b) => a - b);
    const q = (p: number) => v[Math.floor(p * (v.length - 1))], mean = Math.exp(v.reduce((a, x) => a + Math.log(x + 0.004), 0) / v.length), ev = Math.max(-1.5, Math.min(1.3, Math.log2(0.16 / mean) * 0.5)), hi = v.filter((x) => x * 2 ** ev > 0.8).length / v.length, lo = v.filter((x) => x * 2 ** ev < 0.012).length / v.length;
    this.mark(); const a = this.dev.adj; a.ev = Math.round(ev * 20) / 20; a.hi = -Math.round(Math.min(70, hi * 260)); a.sh = Math.round(Math.min(45, lo * 130)); a.con = Math.round(Math.max(0, 18 - (q(0.97) - q(0.03)) * 20)); a.vib = 8; this.changed(true);
  }

  private cchan: Chan = "rgb"; private lchan: LChan = "rgb"; private csel = -1;
  /** Histogramme de la photo avant les niveaux et les courbes (une table par couleur), et de quoi redessiner les deux outils. */
  private pre: Float32Array[] | null = null; private redraw: (() => void)[] = [];
  /** Le même histogramme, vu après les niveaux (et après la courbe d'ensemble pour une courbe de couleur). */
  private histFor(c: 0 | 1 | 2, withAll: boolean): Float32Array {
    const o = new Float32Array(256), d = this.dev, k = (["r", "g", "b"] as const)[c], all = withAll ? curveTable(d.curves.rgb) : null; if (!this.pre) return o;
    for (let i = 0; i < 256; i++) { let v = levelAt(d.levels[k], levelAt(d.levels.rgb, i / 255)); if (all) v = all[Math.round(v * 255)]; o[Math.min(255, Math.max(0, Math.round(v * 255)))] += this.pre[c][i]; }
    return o;
  }
  private tabs<T extends string>(list: [T, string][], cur: T, set: (c: T) => void, used: (c: T) => boolean): HTMLElement {
    return h("div.dv-tabs", ...list.map(([c, n]) => h("button" + (c === cur ? ".on" : "") + (used(c) ? ".set" : ""), { onclick: () => { set(c); this.drawPanel(); } }, n)));
  }
  private pickBtn(t: Tool, label: string, title: string) { return h("button.small" + (this.tool === t ? ".primary" : ""), { title, onclick: () => this.setTool(this.tool === t ? "main" : t) }, label); }

  private levelsBox(): HTMLElement[] {
    const W = 232, H = 112, PAD = 9, TOP = 14, BOT = 16, ch = this.lchan, c = h("canvas.dv-levels") as unknown as HTMLCanvasElement; c.width = W * 2; c.height = H * 2;
    const COL: Record<LChan, string> = { rgb: "#e8e8ea", r: "#e0453f", g: "#55b352", b: "#3f78dc" }, lev = () => this.dev.levels[ch];
    const X = (v: number) => PAD + (v / 255) * (W - PAD * 2), midX = () => { const l = lev(); return l[0] + (0.5 - l[1] * 0.0045) * (l[2] - l[0]); };
    const nums: HTMLInputElement[] = [];
    const draw = () => {
      const x = c.getContext("2d")!, l = lev(); x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, W, H);
      if (this.pre) {
        const list = ch === "rgb" ? [0, 1, 2] : [LCHANS.indexOf(ch) - 1], top = Math.max(1, ...list.map((k) => [...this.pre![k].subarray(3, 252)].sort((p, q) => q - p)[4]));
        x.globalCompositeOperation = "lighter";
        for (const k of list) { x.fillStyle = ch === "rgb" ? ["#7a3030", "#2f6a36", "#30508f"][k] : COL[ch] + "aa"; x.beginPath(); x.moveTo(X(0), H - BOT); for (let i = 0; i < 256; i++) x.lineTo(X(i), H - BOT - Math.min(1, this.pre![k][i] / top) ** 0.6 * (H - BOT - TOP - 4)); x.lineTo(X(255), H - BOT); x.fill(); }
        x.globalCompositeOperation = "source-over";
      }
      x.strokeStyle = "#3a3a40"; x.lineWidth = 1; x.strokeRect(X(0) + 0.5, TOP + 0.5, X(255) - X(0) - 1, H - BOT - TOP - 1);
      // Chaque repère d'entrée (en bas) est relié à sa cible de sortie (en haut).
      const link = (a: number, b: number, col: string) => { x.strokeStyle = col; x.beginPath(); x.moveTo(X(a), H - BOT); x.lineTo(X(b), TOP); x.stroke(); };
      link(l[0], l[3], "#9a9aa0"); link(midX(), (l[3] + l[4]) / 2, "#6c6c72"); link(l[2], l[4], "#9a9aa0");
      const tri = (v: number, up: boolean, fill: string) => { const px = X(v), y = up ? H - BOT : TOP; x.fillStyle = fill; x.strokeStyle = fill === "#1c1c1f" ? "#a4a4aa" : "#0b0b0c"; x.beginPath(); x.moveTo(px, y); x.lineTo(px - 6, y + (up ? 11 : -11)); x.lineTo(px + 6, y + (up ? 11 : -11)); x.closePath(); x.fill(); x.stroke(); };
      tri(l[0], true, "#1c1c1f"); tri(midX(), true, "#8c8c92"); tri(l[2], true, "#f4f4f6"); tri(l[3], false, "#1c1c1f"); tri(l[4], false, "#f4f4f6");
      nums.forEach((n, i) => { if (document.activeElement !== n) n.value = String(Math.round(l[i])); });
    };
    this.redraw.push(draw);
    const put = (i: number, v: number) => {
      const l = lev();
      if (i === 0) l[0] = Math.round(Math.min(l[2] - 2, Math.max(0, v))); else if (i === 2) l[2] = Math.round(Math.max(l[0] + 2, Math.min(255, v)));
      else if (i === 1) l[1] = Math.round(Math.min(100, Math.max(-100, v))); else if (i === 3) l[3] = Math.round(Math.min(l[4], Math.max(0, v))); else l[4] = Math.round(Math.max(l[3], Math.min(255, v)));
    };
    let grab = -1;
    const val = (e: MouseEvent) => { const r = c.getBoundingClientRect(); return (((e.clientX - r.left) / r.width) * W - PAD) / (W - PAD * 2) * 255; };
    const move = (e: PointerEvent) => { const l = lev(), v = val(e); if (grab === 1) put(1, (0.5 - Math.min(0.95, Math.max(0.05, (v - l[0]) / Math.max(1, l[2] - l[0])))) / 0.0045); else put(grab, v); draw(); this.changed(); };
    c.addEventListener("pointerdown", (e) => {
      const r = c.getBoundingClientRect(), y = ((e.clientY - r.top) / r.height) * H, v = val(e), l = lev(), list: [number, number][] = y < H * 0.36 ? [[3, l[3]], [4, l[4]]] : [[0, l[0]], [1, midX()], [2, l[2]]];
      // Le plus proche ; à égalité (repères superposés), celui qui peut partir du côté où l'on tire.
      const best = list.map(([i, p]) => [i, Math.abs(p - v)] as [number, number]).sort((p, q) => p[1] - q[1] || (v > list[0][1] ? q[0] - p[0] : p[0] - q[0]))[0];
      if (best[1] > 22) return; grab = best[0]; c.setPointerCapture(e.pointerId); this.mark(); move(e);
    });
    c.addEventListener("pointermove", (e) => { if (grab >= 0 && e.buttons) move(e); });
    const end = () => { if (grab >= 0) { grab = -1; this.drawTools(); } }; c.addEventListener("pointerup", end); c.addEventListener("pointercancel", end);
    c.addEventListener("dblclick", (e) => { const r = c.getBoundingClientRect(), y = ((e.clientY - r.top) / r.height) * H, v = val(e), l = lev(), d = newLev(), list: [number, number][] = y < H * 0.36 ? [[3, l[3]], [4, l[4]]] : [[0, l[0]], [1, midX()], [2, l[2]]], best = list.map(([i, p]) => [i, Math.abs(p - v)] as [number, number]).sort((p, q) => p[1] - q[1])[0]; if (best[1] > 22) return; this.mark(); l[best[0]] = d[best[0]]; draw(); this.changed(); });
    const num = (i: number, title: string) => { const n = h("input", { type: "text", title, "aria-label": title, value: String(lev()[i]) }) as HTMLInputElement; nums[i] = n; n.addEventListener("focus", () => n.select()); n.addEventListener("keydown", (e) => { if (e.key === "Enter") n.blur(); if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); this.mark(); put(i, lev()[i] + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1)); n.value = String(lev()[i]); draw(); this.changed(); } }); n.addEventListener("change", () => { const v = parseFloat(n.value.replace(",", ".")); this.mark(); put(i, Number.isFinite(v) ? v : newLev()[i]); n.value = String(lev()[i]); draw(); this.changed(); }); return n; };
    const auto = () => {
      if (!this.pre) return; const list = ch === "rgb" ? [0, 1, 2] : [LCHANS.indexOf(ch) - 1], ends = list.map((k) => { const b = this.pre![k], n = b.reduce((p, q) => p + q, 0); let lo = 0, hi = 255, s = 0; for (; lo < 254 && (s += b[lo]) < n * 0.001; lo++); s = 0; for (; hi > 1 && (s += b[hi]) < n * 0.001; hi--); return [lo, hi]; });
      const lo = Math.min(...ends.map((q) => q[0])), hi = Math.max(...ends.map((q) => q[1])); this.mark(); const l = lev(); l[0] = Math.min(lo, 253); l[2] = Math.max(hi, l[0] + 2); this.changed(true);
    };
    draw();
    return [this.tabs<LChan>([["rgb", "RVB"], ["r", "Rouge"], ["g", "Vert"], ["b", "Bleu"]], ch, (v) => (this.lchan = v), (v) => !flatLev(this.dev.levels[v])),
      h("div.dv-io", h("span.muted.small", "Sortie"), num(3, "Noir de sortie"), h("div.grow"), num(4, "Blanc de sortie")), c,
      h("div.dv-io", num(0, "Point noir"), h("div.grow"), num(1, "Milieu (−100 à 100)"), h("div.grow"), num(2, "Point blanc")),
      h("div.row", h("button.small", { title: "Placer le point noir et le point blanc au bord de l'histogramme", onclick: auto }, "Auto"), this.pickBtn("lvb", "Pipette noir", "Cliquer dans la photo sur ce qui doit être noir"), this.pickBtn("lvw", "Pipette blanc", "Cliquer dans la photo sur ce qui doit être blanc")),
      h("span.hint", "Tirez les repères. Double-clic sur un repère : le remettre à sa place.")];
  }

  private curveBox(): HTMLElement[] {
    const S = 232, ch = this.cchan, c = h("canvas.dv-curve") as unknown as HTMLCanvasElement; c.width = S * 2; c.height = S * 2; const p = this.dev.curves[ch];
    const COL: Record<Chan, string> = { rgb: "#e8e8ea", luma: "#f0d68a", r: "#e0453f", g: "#55b352", b: "#3f78dc" };
    if (this.csel >= p.length) this.csel = -1;
    const inN = h("input", { type: "text", title: "Entrée (0 à 255)", "aria-label": "Entrée" }) as HTMLInputElement, outN = h("input", { type: "text", title: "Sortie (0 à 255)", "aria-label": "Sortie" }) as HTMLInputElement;
    const fields = () => { const q = this.csel >= 0 ? p[this.csel] : null; for (const [n, i] of [[inN, 0], [outN, 1]] as [HTMLInputElement, number][]) { n.disabled = !q; if (document.activeElement !== n) n.value = q ? String(Math.round(q[i] * 255)) : ""; } };
    const draw = () => {
      const x = c.getContext("2d")!; x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, S, S);
      if (this.pre) {
        const hs = ch === "rgb" || ch === "luma" ? [0, 1, 2].map((k) => this.histFor(k as 0 | 1 | 2, ch === "luma")) : [this.histFor((CHANS.indexOf(ch) - 2) as 0 | 1 | 2, true)], sum = new Float32Array(256); hs.forEach((b) => b.forEach((v, i) => (sum[i] += v)));
        const top = Math.max(1, [...sum.subarray(3, 252)].sort((a, b) => b - a)[4]); x.fillStyle = ch === "rgb" || ch === "luma" ? "#34343a" : COL[ch] + "44"; x.beginPath(); x.moveTo(0, S); for (let i = 0; i < 256; i++) x.lineTo((i / 255) * S, S - Math.min(1, sum[i] / top) ** 0.6 * (S - 8)); x.lineTo(S, S); x.fill();
      }
      x.strokeStyle = "#3a3a40"; x.lineWidth = 1; for (let i = 1; i < 4; i++) { x.beginPath(); x.moveTo((i * S) / 4, 0); x.lineTo((i * S) / 4, S); x.moveTo(0, (i * S) / 4); x.lineTo(S, (i * S) / 4); x.stroke(); }
      x.beginPath(); x.moveTo(0, S); x.lineTo(S, 0); x.stroke();
      // Les autres courbes déjà réglées restent visibles, en retrait.
      for (const o of CHANS) if (o !== ch && !flatCurve(this.dev.curves[o])) { x.strokeStyle = COL[o] + "66"; x.lineWidth = 1; x.beginPath(); curveTable(this.dev.curves[o]).forEach((v, i) => x.lineTo((i / 255) * S, (1 - v) * S)); x.stroke(); }
      x.strokeStyle = COL[ch]; x.lineWidth = 1.6; x.beginPath(); curveTable(p).forEach((v, i) => x.lineTo((i / 255) * S, (1 - v) * S)); x.stroke();
      p.forEach((q, i) => { x.fillStyle = i === this.csel ? "#f2b33d" : COL[ch]; x.beginPath(); x.arc(q[0] * S, (1 - q[1]) * S, 4, 0, 7); x.fill(); }); fields();
    };
    this.redraw.push(draw);
    const at = (e: PointerEvent): Pt => { const r = c.getBoundingClientRect(), k = (v: number) => Math.min(1, Math.max(0, v)); return [k((e.clientX - r.left) / r.width), k(1 - (e.clientY - r.top) / r.height)]; };
    c.addEventListener("pointerdown", (e) => { const m = at(e); c.setPointerCapture(e.pointerId); this.mark(); this.csel = p.findIndex((q) => Math.hypot(q[0] - m[0], q[1] - m[1]) < 0.06); if (this.csel < 0) { p.push(m); p.sort((a, b) => a[0] - b[0]); this.csel = p.indexOf(m); } draw(); this.changed(); });
    c.addEventListener("pointermove", (e) => { const sel = this.csel; if (sel < 0 || !e.buttons) return; const m = at(e), lo = sel ? p[sel - 1][0] + 0.01 : 0, hi = sel < p.length - 1 ? p[sel + 1][0] - 0.01 : 1; p[sel] = [Math.min(hi, Math.max(lo, m[0])), m[1]]; draw(); this.changed(); });
    c.addEventListener("pointerup", () => this.drawTools());
    c.addEventListener("dblclick", () => { const sel = this.csel; if (sel > 0 && sel < p.length - 1) { p.splice(sel, 1); this.csel = -1; draw(); this.changed(); } });
    const typed = (n: HTMLInputElement, i: 0 | 1) => { n.addEventListener("focus", () => n.select()); n.addEventListener("keydown", (e) => { if (e.key === "Enter") n.blur(); }); n.addEventListener("change", () => { const sel = this.csel, v = parseFloat(n.value.replace(",", ".")); if (sel < 0 || !Number.isFinite(v)) return fields(); this.mark(); const lo = i ? 0 : sel ? p[sel - 1][0] + 0.01 : 0, hi = i ? 1 : sel < p.length - 1 ? p[sel + 1][0] - 0.01 : 1, q: Pt = [p[sel][0], p[sel][1]]; q[i] = Math.min(hi, Math.max(lo, v / 255)); p[sel] = q; n.value = String(Math.round(q[i] * 255)); draw(); this.changed(); }); };
    typed(inN, 0); typed(outN, 1);
    const READY: [string, Pt[]][] = [["Droite (aucun effet)", [[0, 0], [1, 1]]], ["Contraste doux", [[0, 0], [0.25, 0.22], [0.75, 0.78], [1, 1]]], ["Contraste fort", [[0, 0], [0.25, 0.17], [0.75, 0.83], [1, 1]]], ["Ombres plus claires", [[0, 0], [0.25, 0.31], [0.6, 0.62], [1, 1]]], ["Ombres plus denses", [[0, 0], [0.25, 0.19], [0.6, 0.6], [1, 1]]], ["Hautes lumières retenues", [[0, 0], [0.5, 0.5], [0.78, 0.75], [1, 0.96]]], ["Noirs relevés (film)", [[0, 0.06], [0.25, 0.24], [0.75, 0.77], [1, 0.97]]], ["Cinq points à régler", [[0, 0], [0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [1, 1]]]];
    const sel = h("select.small", { title: "Courbes toutes prêtes", "aria-label": "Courbes toutes prêtes", onchange: () => { const i = +(sel as HTMLSelectElement).value; if (i < 0) return; this.mark(); this.dev.curves[ch] = READY[i][1].map((q) => [q[0], q[1]] as Pt); this.csel = -1; this.changed(true); } }, h("option", { value: "-1" }, "Courbes prêtes…"), ...READY.map(([n], i) => h("option", { value: String(i) }, n)));
    draw();
    return [this.tabs<Chan>([["rgb", "RVB"], ["luma", "Luma"], ["r", "Rouge"], ["g", "Vert"], ["b", "Bleu"]], ch, (v) => { this.cchan = v; this.csel = -1; }, (v) => !flatCurve(this.dev.curves[v])), c,
      h("div.dv-io", h("span.muted.small", "Entrée"), inN, h("span.muted.small", "Sortie"), outN, h("div.grow"), this.pickBtn("curve", "Pipette", "Cliquer dans la photo pour poser un point sur la courbe")), h("div.row", sel),
      h("span.hint", ch === "luma" ? "Luma : change la lumière sans toucher aux couleurs. Double-clic sur un point : l'enlever." : "Cliquez pour ajouter un point, double-clic pour l'enlever.")];
  }

  /** Pipettes des niveaux et de la courbe : on lit la photo telle qu'elle arrive devant l'outil concerné. */
  private pickTone(p: Pt, t: "lvb" | "lvw" | "curve") {
    if (p[0] < 0 || p[1] < 0 || p[0] >= 1 || p[1] >= 1) return; const d = this.dev, ch = this.cchan, flat = newCurves();
    const curves = t !== "curve" || ch === "rgb" ? flat : ch === "luma" ? { ...d.curves, luma: flat.luma } : { ...flat, rgb: d.curves.rgb };
    const c = this.colorAt({ ...d, curves, levels: t === "curve" ? d.levels : newLevels() }, p), lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; this.mark();
    if (t === "curve") {
      const v = ch === "rgb" || ch === "luma" ? lum : c[CHANS.indexOf(ch) - 2], x = Math.min(0.99, Math.max(0.01, v / 255)), pts = d.curves[ch]; let i = pts.findIndex((q) => Math.abs(q[0] - x) < 0.02);
      if (i < 0) { const m: Pt = [x, curveTable(pts)[Math.round(x * 255)]]; pts.push(m); pts.sort((a, b) => a[0] - b[0]); i = pts.indexOf(m); } this.csel = i; this.openSecs.add("courbe");
    } else { const l = d.levels[this.lchan], v = Math.round(this.lchan === "rgb" ? lum : c[LCHANS.indexOf(this.lchan) - 1]); if (t === "lvb") l[0] = Math.min(v, l[2] - 2, 253); else l[2] = Math.max(v, l[0] + 2); }
    this.setTool("main"); this.changed(true);
  }
  /** Couleur moyenne (0 à 255) autour d'un point de la photo, développée avec ces réglages. */
  private colorAt(d: Dev, p: Pt): [number, number, number] {
    const s = this.engine!.snapshot(d, 640, true), c: [number, number, number] = [0, 0, 0];
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const q = (Math.min(s.h - 1, Math.max(0, Math.floor(p[1] * s.h) + j)) * s.w + Math.min(s.w - 1, Math.max(0, Math.floor(p[0] * s.w) + i))) * 4; for (let k = 0; k < 3; k++) c[k] += s.data[q + k] / 25; }
    return c;
  }
  private lookRow(): HTMLElement {
    const d = this.dev; return h("div.dv-look", h("span", "Rendu de départ"), h("select.small", { title: "La base de la photo, avant vos réglages : " + LOOKS[d.rendu].tip, "aria-label": "Rendu de départ", onchange: (e: Event) => { this.mark(); d.rendu = (e.target as HTMLSelectElement).value as Rendu; this.changed(true); } }, ...RENDUS.map((k) => h("option", { value: k, selected: k === d.rendu, title: LOOKS[k].tip }, LOOKS[k].name))),
      h("span.hint", LOOKS[d.rendu].tip + "."));
  }
  private fam = 0;
  private selBox(): HTMLElement[] {
    const q = this.dev.sel[this.fam];
    return [h("div.dv-bands", ...FAMILIES.map(([n, c], i) => h("button" + (i === this.fam ? ".on" : "") + (this.dev.sel[i].some((v) => v) ? ".set" : ""), { title: n, "aria-label": n, style: `--c:${c}`, onclick: () => { this.fam = i; this.drawPanel(); } }))), h("div.muted.small", FAMILIES[this.fam][0]),
      ...INKS.map(([n, cls, tip], k) => { const s = this.slider(n, q[k], -100, 100, (v) => (q[k] = v), { cls }); s.title = tip; return s; }),
      h("span.hint", "Choisissez une couleur de la photo, puis dosez. Cyan à droite : moins de rouge ; à gauche : plus de rouge.")];
  }
  private psel = 0; private zoneOn = false;
  private plageBox(): (HTMLElement | null)[] {
    const l = this.dev.plages, full = l.length >= MAX_PLAGES; this.psel = Math.max(0, Math.min(this.psel, l.length - 1)); const p = l[this.psel], pick = this.pickBtn("plage", "Pipette", full ? `${MAX_PLAGES} couleurs au maximum : supprimez-en une` : "Cliquer dans la photo sur la couleur à régler") as HTMLButtonElement; pick.disabled = full;
    return [h("div.row.dv-plages", pick, ...l.map((q, i) => h("button.dv-pl" + (i === this.psel ? ".on" : "") + (q.dh || q.ds || q.dl ? ".set" : ""), { title: `Couleur ${i + 1}`, "aria-label": `Couleur ${i + 1}`, style: `--c:${cssOf(q)}`, onclick: () => { this.psel = i; this.changedView(); } }))),
      ...(p ? [this.slider("Teinte", p.dh, -100, 100, (v) => (p.dh = v)), this.slider("Saturation", p.ds, -100, 100, (v) => (p.ds = v)), this.slider("Luminosité", p.dl, -100, 100, (v) => (p.dl = v)), this.slider("Étendue", p.w, 0, 100, (v) => (p.w = v), { def: 10 }), this.slider("Douceur", p.f, 0, 100, (v) => (p.f = v), { def: 20 }),
        h("div.row", h("label.check.grow", { title: "La couleur choisie reste visible, le reste passe en gris" }, h("input", { type: "checkbox", checked: this.zoneOn, onchange: (e: Event) => { this.zoneOn = (e.target as HTMLInputElement).checked; this.paint(); } }), "Voir la zone"), h("button.small", { title: "Supprimer cette couleur", onclick: () => { this.mark(); l.splice(this.psel, 1); this.changed(true); } }, "Supprimer"))]
        : [h("span.hint", `Prenez la pipette et cliquez sur une couleur de la photo : une robe, un ciel, la peau… Jusqu'à ${MAX_PLAGES} couleurs.`)])];
  }
  /** La couleur est lue juste avant l'éditeur : après le rendu, les courbes et la correction sélective, sans les réglages de couleur qui suivent. */
  private pickPlage(p: Pt) {
    if (p[0] < 0 || p[1] < 0 || p[0] >= 1 || p[1] >= 1) return; const d = this.dev, off = (a: Adj): Adj => ({ ...a, sat: 0, vib: 0, hue: 0 }), n = newDev();
    if (d.plages.length >= MAX_PLAGES) return this.setTool("main");
    const { h: hue, c, l } = lchOf(...this.colorAt({ ...d, adj: off(d.adj), layers: d.layers.map((q) => ({ ...q, adj: off(q.adj) })), hsl: n.hsl, grade: n.grade, master: n.master, plages: [], bw: false, grain: 0 }, p));
    if (c < 0.02) { toast("Ce point est presque gris : cliquez sur une vraie couleur."); return; }
    this.mark(); d.plages.push({ h: hue, c, l, w: 10, f: 20, dh: 0, ds: 0, dl: 0 }); this.psel = d.plages.length - 1; this.setTool("main"); this.changed(true);
  }
  private band = 0;
  private hslBox(): HTMLElement[] {
    const HUES = ["#e0453f", "#e8833a", "#e2c53c", "#55b352", "#3fb8b0", "#3f78dc", "#8a5bd6", "#d34fa5"], b = this.dev.hsl[this.band];
    return [h("div.dv-bands", ...BANDS.map((n, i) => h("button" + (i === this.band ? ".on" : "") + (this.dev.hsl[i].some((v) => v) ? ".set" : ""), { title: n, "aria-label": n, style: `--c:${HUES[i]}`, onclick: () => { this.band = i; this.drawPanel(); } }))), h("div.muted.small", BANDS[this.band]),
      this.slider("Teinte", b[0], -100, 100, (v) => (b[0] = v)), this.slider("Saturation", b[1], -100, 100, (v) => (b[1] = v)), this.slider("Luminosité", b[2], -100, 100, (v) => (b[2] = v))];
  }
  private wheel2(name: string, g: Grade): HTMLElement {
    const dot = h("i"), w = h("div.dv-wheel", dot), put = () => { const a = (g.h * Math.PI) / 180, r = g.s / 100; dot.style.left = 50 + Math.cos(a) * r * 50 + "%"; dot.style.top = 50 - Math.sin(a) * r * 50 + "%"; };
    const at = (e: PointerEvent) => { const r = w.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 2 - 1, y = 1 - ((e.clientY - r.top) / r.height) * 2; g.h = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360); g.s = Math.round(Math.min(1, Math.hypot(x, y)) * 100); put(); this.changed(); };
    w.addEventListener("pointerdown", (e) => { w.setPointerCapture(e.pointerId); this.mark(); at(e); }); w.addEventListener("pointermove", (e) => { if (e.buttons) at(e); }); w.addEventListener("dblclick", () => { this.mark(); g.s = 0; put(); this.changed(); }); put();
    return h("div.dv-grade", w, h("div.grow", h("span.small", name), this.slider("Lumière", g.l, -100, 100, (v) => (g.l = v))));
  }

  private plot(px: Uint8ClampedArray | Uint8Array) {
    const b = [new Float32Array(256), new Float32Array(256), new Float32Array(256)]; for (let i = 0; i < px.length; i += 4) if (px[i + 3]) for (let c = 0; c < 3; c++) b[c][px[i + c]]++;
    const x = this.hist.getContext("2d")!, W = 256, H = 72, top = Math.max(1, ...b.map((q) => [...q.subarray(3, 252)].sort((a, c) => c - a)[4])); x.clearRect(0, 0, W, H); x.globalCompositeOperation = "lighter";
    ["#c23b3b", "#3c9a45", "#3f6fd0"].forEach((col, c) => { x.fillStyle = col; x.beginPath(); x.moveTo(0, H); for (let i = 0; i < 256; i++) x.lineTo(i, H - Math.min(1, b[c][i] / top) ** 0.6 * (H - 4)); x.lineTo(W, H); x.fill(); }); x.globalCompositeOperation = "source-over";
  }
  /** Histogramme de ce que Looks affiche. */
  private lookHist(c: HTMLCanvasElement, r: { x: number; y: number; dw: number; dh: number }) {
    clearTimeout(this.histTimer); this.histTimer = window.setTimeout(() => {
      if (this.mode !== "looks" || !this.visible || this.root.classList.contains("lk-wait")) return; const X = Math.max(0, r.x), Y = Math.max(0, r.y), w = Math.min(c.width, r.x + r.dw) - X, hh = Math.min(c.height, r.y + r.dh) - Y; if (w < 2 || hh < 2) return;
      const k = document.createElement("canvas"); k.width = 320; k.height = Math.max(1, Math.round((320 * hh) / w)); const g = k.getContext("2d", { willReadFrequently: true })!; g.drawImage(c, X, Y, w, hh, 0, 0, k.width, k.height); this.plot(g.getImageData(0, 0, k.width, k.height).data);
    }, 150);
  }
  /** Branche l'onglet Looks sur cette page. */
  join(l: Looks) { this.looks = l; l.onState = () => { if (this.mode === "looks" && this.visible) { this.drawTools(); if (this.ready) this.lookPanel(); } }; l.onImage = (c, r) => this.lookHist(c, r); l.onKey = (e) => this.lookKey(e); }
  private drawHist() {
    if (!this.ready || !this.hist.isConnected || (this.mode === "looks" && !this.root.classList.contains("lk-wait"))) return; const s = this.engine!.snapshot(this.before ? newDev() : this.dev, 320, false, this.before); this.plot(s.data);
    if (!this.retouch && !this.before && (this.openSecs.has("niveaux") || this.openSecs.has("courbe"))) {
      const q = this.engine!.snapshot({ ...this.dev, curves: newCurves(), levels: newLevels() }, 256), pre = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
      for (let i = 0; i < q.data.length; i += 4) if (q.data[i + 3]) for (let c = 0; c < 3; c++) pre[c][q.data[i + c]]++;
      this.pre = pre; this.redraw = this.redraw.filter((f) => { try { f(); return true; } catch { return false; } });
    }
  }

  // ---------- bande de photos, copier-coller, export ----------

  private drawStrip() {
    this.strip.replaceChildren(...this.list.map((e) => h("button.dv-th" + (e.path === this.entry?.path ? ".cur" : "") + (this.picked.has(e.path) ? ".sel" : ""), { title: e.name, "data-path": e.path, onclick: (ev: MouseEvent) => this.pick(e, ev) }, h("img", { loading: "lazy", src: fileUrl("thumb", e.path, e.mtime), alt: e.name }), h("span", e.name))));
    this.strip.querySelector(".cur")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  private pick(e: Entry, ev: MouseEvent) {
    if (ev.metaKey || ev.ctrlKey) { if (this.picked.has(e.path) && e.path !== this.entry?.path) this.picked.delete(e.path); else this.picked.add(e.path); }
    else if (ev.shiftKey) { const i = this.list.indexOf(e), j = Math.max(0, this.index); this.list.slice(Math.min(i, j), Math.max(i, j) + 1).forEach((x) => this.picked.add(x.path)); }
    else { this.picked = new Set([e.path]); if (e.path !== this.entry?.path) { void this.open(e.path); return; } }
    this.drawStrip(); this.drawPanel();
  }
  private copy() {
    const { layers, heals, crop, ia, portrait, remodel, ...rest } = cloneDev(this.dev); void layers; void heals; void crop; void ia; portrait.keep = [];
    // Chaque onglet copie ce qu'il montre : la retouche du portrait d'un côté, le développement de l'autre.
    remodel.strokes = []; this.clip = this.retouch ? { portrait, remodel } : rest; toast(this.retouch ? "Retouche copiée (sans les taches gardées ni le remodelage au pinceau, propres à cette photo)." : "Réglages copiés (sans les masques, le recadrage ni les retouches).", "ok"); this.drawPanel();
  }
  /** Colle les réglages généraux ; chaque photo garde ses masques, son recadrage et ses retouches. */
  private async paste() {
    if (!this.clip || !this.ready) return; const look = this.clip as Partial<Dev>, rt = !!look.portrait, cur = this.entry!.path, others = [...this.picked].filter((p) => p !== cur);
    if (others.length && !(await confirmBox(rt ? "Coller la retouche" : "Coller les réglages", rt ? `Appliquer cette retouche à ${others.length + 1} photos ? Leur retouche actuelle sera remplacée.` : `Appliquer ces réglages à ${others.length + 1} photos ? Leurs réglages généraux actuels seront remplacés.`, "Appliquer"))) return;
    const mix = (o?: Partial<Dev> | null) => { const c = structuredClone(look); if (c.portrait) c.portrait.keep = o?.portrait?.keep ?? []; if (c.remodel) c.remodel.strokes = o?.remodel?.strokes ?? []; return c; };
    this.mark(); Object.assign(this.dev, mix(this.dev)); if (faceActive(this.dev.remodel)) void this.faceReady(); this.fix(); this.changed(true); if (portraitActive(this.dev.portrait)) void this.portraitReady(); await this.flush(); let bad = 0;
    for (const p of others) try { const o = (await io.load(p)) as Partial<Dev> | null; await io.save(p, { v: 1, app: "Studio 8", crop: null, heals: [], layers: [], ...o, ...mix(o) }); this.mark2(p, true); } catch { bad++; }
    if (bad) toast(`${bad} photo(s) sans les réglages (disque plein ou protégé ?)`, "err", 7000); else if (others.length) toast(rt ? `Retouche appliquée à ${others.length + 1} photos.` : `Réglages appliqués à ${others.length + 1} photos.`, "ok");
  }

  /** Rend une photo avec ses réglages enregistrés et l'écrit ; renvoie son chemin. */
  private async bake(eng: Engine, e: Entry, deep: boolean, progress: (k: number) => void, finish: Record<string, unknown>): Promise<string> {
    const saved = await io.load(e.path), p = await io.open(e.path, PREVIEW, iaOn(iaRefs((saved as Partial<Dev> | null)?.ia))), [mw, mh] = maskSize(p.head.fullW, p.head.fullH); eng.setPhoto(p.head, p.px, mw, mh);
    const d = await fromFile(saved, mw, mh, (s) => rasterShape(s, mw, mh));
    // Portrait : chaque photo a ses propres visages, l'analyse est refaite pour elle. Personne dessus : rien à retoucher.
    eng.setHeals(d.heals);
    const scan = portraitActive(d.portrait) || faceActive(d.remodel) ? scanPeople(guideOf(eng, d)) : undefined; if (scan && faceActive(d.remodel)) eng.faces = (await scan).faces;
    if (portraitActive(d.portrait)) await prepare(eng, d, scan).catch((err) => { if (!String(err).includes(NOBODY)) throw err; });
    return eng.export(e.path, d, { deep, progress, finish });
  }

  // ---------- Looks : même page, même photo ----------

  private looking = false; private lookId = 0; private lookRec: { path: string; file: string; home: string } | null = null;
  private lookMap() { return JSON.parse(localStorage.getItem("s8.looks") ?? "{}") as Record<string, LookCopy>; }
  private keepLook(path: string, r: LookCopy) { const all = this.lookMap(); delete all[path]; all[path] = r; localStorage.setItem("s8.looks", JSON.stringify(Object.fromEntries(Object.entries(all).slice(-600)))); }

  /**
   * La photo telle que Looks l'ouvre. Rien n'a été fait dessus : le fichier lui-même. Sinon une copie développée
   * (TIFF 16 bits) dans le dossier de travail, refaite seulement si le développement ou la retouche a changé.
   */
  private async forLook(e: Entry, say: (t: string) => void): Promise<LookPhoto> {
    const saved = await io.load(e.path), pr = await api.projectOf(e.path).catch(() => null), home = slash(pr ? await api.deliveryFolder(pr[0]) : dirname(e.path));
    const work = await looksWork(e.path), had = this.lookMap()[e.path];
    // Look posé avec une version d'avant (0.1.48 et moins) : il est repris.
    const old = had ? "" : slash((JSON.parse(localStorage.getItem("s8.versLooks") ?? "{}") as Record<string, { file: string }>)[e.path]?.file ?? ""), alt = had?.file || old;
    if (!saved && forLooks(e.path)) return { path: slash(e.path), alt, home, fresh: false };
    const text = JSON.stringify(saved ?? null); let n = 5381; for (let i = 0; i < text.length; i++) n = (Math.imul(n, 33) ^ text.charCodeAt(i)) >>> 0;
    const key = `${text.length}.${n}.${e.mtime}`, now = had?.file ? await looksStamp(had.file) : null;
    if (had && now !== null && had.key === key) return { path: had.file, alt: slash(e.path), home, fresh: false };
    const eng = new Engine(document.createElement("canvas"));
    try {
      const file = slash(await this.bake(eng, e, true, (k) => say(`Préparation de la photo… ${Math.round(k * 100)} %`), { source: e.path, dest: work, name: e.name.replace(/\.[^.]+$/, ""), format: "tiff", quality: 100, maxEdge: null, watermark: null, replace: had && now !== null ? [had.file, now] : null }));
      this.keepLook(e.path, { ...had, file, key }); return { path: file, alt: old || slash(e.path), home, fresh: true };
    } finally { eng.gl.getExtension("WEBGL_lose_context")?.loseContext(); }
  }
  /** Amène la photo ouverte dans Looks. En attendant, elle reste affichée telle quelle : rien ne saute à l'écran. */
  private async toLook() {
    const id = ++this.lookId, e = this.entry; this.root.classList.add("lk-wait"); if (!this.looks || !this.ready || !e || this.looking) return;
    this.looking = true; let again = false;
    try {
      this.setWait("Préparation de la photo…"); await this.flush(); const o = await this.forLook(e, (t) => id === this.lookId && this.setWait(t));
      if (id === this.lookId && this.mode === "looks") { const ok = await this.looks.photo(o); again = id !== this.lookId; if (!ok && !again) throw new Error("fichier illisible ou disque débranché."); if (ok && !again) { this.lookRec = { path: e.path, file: o.path, home: o.home }; this.root.classList.remove("lk-wait"); if (this.looks.kind === "photo" && this.visible) this.looks.focus(); } } else again = true;
    } catch (err) { again = id !== this.lookId; if (!again) toast("Looks n'a pas pu ouvrir cette photo : " + String(err).replace(/^Error: /, ""), "err", 9000); }
    finally { this.looking = false; this.setWait(""); this.drawTools(); this.drawPanel(); }
    if (again && this.mode === "looks" && this.visible) void this.toLook();
  }
  /** Plusieurs photos choisies en bas : les autres sont préparées aussi, puis « Coller » ou « Exporter » porte sur toutes. */
  private async withLooks(then: (n: number) => void) {
    const others = [...this.picked].filter((x) => x !== this.entry?.path); if (!this.looks || !this.lookRec || this.looking) return;
    if (!others.length) { this.looks.check([]); then(1); return; }
    this.looking = true; const files = [this.lookRec.file], fails: string[] = [];
    try {
      for (const [i, x] of others.entries()) { const e = this.list.find((y) => y.path === x); if (!e) continue; const at = `Photo ${i + 1} sur ${others.length}`; this.setWait(at + "…");
        try { const o = await this.forLook(e, (t) => this.setWait(`${at} : ${t.toLowerCase()}`)); await this.looks.photo({ ...o, quiet: true }); files.push(o.path); } catch (err) { fails.push(`${e.name} : ${String(err).replace(/^Error: /, "")}`); } }
    } finally { this.looking = false; this.setWait(""); }
    if (fails.length) toast("Laissées de côté : " + fails.slice(0, 3).join(" · "), "err", 9000);
    this.looks.check(files); then(files.length);
  }
  /** « Enregistrer » : la photo et son look, avec les photos retouchées. On ne réécrit que notre propre fichier, resté tel quel. */
  private async saveLook() {
    const r = this.lookRec; if (!this.looks || !r || this.looking) return; this.looking = true;
    try {
      const had = this.lookMap()[r.path], ext = /\.jpe?g$/i.test(r.file) ? "jpg" : "tif", stem = r.path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, ""); let out = "";
      if (had?.out && had.out.startsWith(r.home + "/") && had.out.endsWith(ext) && (await looksStamp(had.out)) === had.ot) out = had.out;
      else { await looksMkdir(r.home); for (let i = 1; !out; i++) { const p = `${r.home}/${stem}${i > 1 ? ` (${i})` : ""}.${ext}`; if (!(await looksExists(p))) out = p; } }
      if (await this.looks.save(out)) { this.keepLook(r.path, { file: had?.file ?? "", key: had?.key ?? "", out, ot: (await looksStamp(out)) ?? 0 }); toast(`Enregistrée avec son look : ${out.split("/").pop()}, dans « ${r.home.split("/").pop()} ».`, "ok", 6000); }
    } catch (err) { toast("Enregistrement impossible : " + String(err).replace(/^Error: /, ""), "err", 9000); } finally { this.looking = false; }
  }
  private placeLook() { if (this.mode === "looks") this.looks?.place(this.opts.offsetHeight, this.strip.offsetHeight, this.panel.offsetHeight); }
  /** Rien tant que la photo arrive : les boutons agiraient encore sur la précédente. */
  private lookState() { return this.root.classList.contains("lk-wait") ? null : this.looks!.state(); }
  private lookTools() {
    const l = this.looks!, s = this.lookState(), k = l.kind, tool = (name: string, tip: string, on: boolean, icon: string, go: () => void, off = false) => h("button.dv-tool" + (on ? ".on" : ""), { title: tip, "aria-label": name, disabled: off, onclick: go }, svg(icon), h("span", name));
    const pic = (go: () => void) => () => { if (l.kind !== "photo") this.lookKind("photo"); else go(); }, mod = (id: string) => pic(() => l.ask(`modOpen('${id}')`)), no = k === "photo" && !s;
    this.bar.replaceChildren(
      tool("Photo", "La photo ouverte", k === "photo" && !s?.split, TOOLS[0]![3], pic(() => { if (s?.split) l.ask("$('#bSplit').click()"); }), !this.entry),
      tool("Comparer", "Rideau avant / après", k === "photo" && !!s?.split, `<rect x="3.500" y="4.500" width="17" height="15" rx="1.500"/><path d="M12 2.500v19M6 12h3m6 0h3"/>`, pic(() => l.ask("$('#bSplit').click()")), no),
      tool("Référence", "Copier le rendu d'une autre photo", false, `<rect x="3" y="6" width="13" height="13" rx="1.500"/><path d="M8 6V4.500A1.500 1.500 0 0 1 9.500 3h10A1.500 1.500 0 0 1 21 4.500v10a1.500 1.500 0 0 1-1.500 1.500H16"/>`, mod("ref"), no),
      tool("Protéger", "Garder une zone nette et sans effet", false, `<circle cx="12" cy="12" r="8.500" stroke-dasharray="2.500 2.500"/><circle cx="12" cy="10" r="2.500"/><path d="M7.500 16.500c1-2.500 8-2.500 9 0"/>`, mod("zone"), no),
      h("div.dv-sep"),
      tool("Vidéos", "Donner un look à une vidéo", k === "videos", `<rect x="3" y="6" width="12" height="12" rx="1.500"/><path d="m15 10.500 6-3v9l-6-3z"/>`, () => this.lookKind("videos")),
      tool("Montage", "Assembler plusieurs vidéos", k === "montage", `<path d="M3 8h18M3 16h18M3 4.500h18v15H3zM9 8v8M15 8v8"/>`, () => this.lookKind("montage")));
    this.opts.replaceChildren(this.entry ? h("span.strong.dv-name", this.entry.name) : "", h("div.grow"), h("span.muted.small", s?.info ?? ""),
      h("button.small", { title: "Ajuster à la fenêtre (F)", disabled: !s, onclick: () => l.ask("view.mode='100';toggleZoom()") }, "Ajuster"), h("button.small", { title: "Taille réelle (1)", disabled: !s, onclick: () => l.ask("view.mode='fit';toggleZoom()") }, "100 %"),
      h("button.small" + (s?.before ? ".primary" : ""), { title: "Voir la photo sans le look (Y)", disabled: !s, onclick: () => l.ask("setBefore(!view.before)") }, "Avant"),
      h("button.small", { title: "Annuler (Cmd/Ctrl + Z)", disabled: !s?.undo, onclick: () => l.ask("histGo(-1)") }, "↶ Annuler"), h("button.small", { title: "Rétablir (Cmd/Ctrl + Maj + Z)", disabled: !s?.redo, onclick: () => l.ask("histGo(1)") }, "↷ Rétablir"));
  }
  private lookKind(k: LookKind) { void this.looks!.setKind(k); this.drawTools(); if (k === "photo") void this.toLook(); }
  private lookPanel() {
    const l = this.looks!, s = this.lookState(), n = this.picked.size;
    this.panel.replaceChildren(this.hist, h("div.dv-actions", h("button.small", { title: "Copier le look (Cmd/Ctrl + C)", disabled: !s, onclick: () => l.ask("copySet()") }, "Copier"),
      h("button.small", { title: "Coller le look sur les photos choisies en bas (Cmd/Ctrl + V)", disabled: !s?.paste, onclick: () => void this.withLooks(() => l.paste()) }, n > 1 ? `Coller sur ${n}` : "Coller"),
      h("button.small", { title: "Enlever le look", disabled: !s, onclick: () => l.ask("$('#bReset').click()") }, "↺"), h("div.grow"),
      h("button.small", { title: "Exporter ailleurs, en JPEG ou TIFF, en choisissant la taille (Cmd/Ctrl + E)", disabled: !s, onclick: () => void this.withLooks((k) => l.exportBox(k > 1)) }, "Exporter…")),
      h("div.dv-actions.dv-save", h("button.primary", { title: "Enregistre la photo avec son look, avec vos photos retouchées", disabled: !s, onclick: () => void this.saveLook() }, "Enregistrer la photo")));
    this.placeLook();
  }
  private lookKey(e: KeyboardEvent): boolean {
    const l = this.looks!, mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), here = !!this.lookState();
    if (mod) { if (!here) return false; if (k === "e") { void this.withLooks((n) => l.exportBox(n > 1)); return true; } if (k === "v") { void this.withLooks(() => l.paste()); return true; } if (k === "s") { void this.saveLook(); return true; } if (e.target instanceof Element && e.target.ownerDocument === document) { if (k === "z") l.ask(`histGo(${e.shiftKey ? 1 : -1})`); else if (k === "c") l.ask("copySet()"); else return false; return true; } return false; }
    if ((k === "arrowright" || k === "arrowleft") && (e.target as HTMLInputElement).type !== "range") { const n = this.list[this.index + (k === "arrowright" ? 1 : -1)]; if (n) { this.picked = new Set([n.path]); void this.open(n.path); } return true; }
    if (!here) return false; if (k === "y") { l.ask("setBefore(!view.before)"); return true; } if (k === "f") { l.ask("view.mode='100';toggleZoom()"); return true; } if (e.code === "Digit1") { l.ask("view.mode='fit';toggleZoom()"); return true; }
    return false;
  }

  private async exportBox() {
    if (!this.ready || this.exporting) return; await this.flush(); const list = this.list.filter((e) => this.picked.has(e.path)), wm = settings.watermark, dir = dirname(list[0].path);
    const pr = await api.projectOf(list[0].path).catch(() => null); let dest = "";
    const m = modal(list.length > 1 ? `Exporter ${list.length} photos` : "Exporter la photo"), out = h("span.muted.small", pr ? "Photos retouchées du projet" : dir), sel = (v: [string, string][], c: string) => h("select", ...v.map(([a, b]) => h("option", { value: a, selected: a === c }, b))) as HTMLSelectElement;
    const fmt = sel([["jpeg", "JPEG (client, impression, réseaux)"], ["tiff", "TIFF 16 bits (Photoshop)"]], "jpeg"), q = h("input", { type: "range", min: "60", max: "100", value: "95" }) as HTMLInputElement, qn = h("output", "95"), edge = sel([["", "Taille d'origine"], ["4000", "4000 px"], ["2560", "2560 px"], ["2048", "2048 px"], ["1080", "1080 px (Instagram)"]], ""), mark = h("input", { type: "checkbox" }) as HTMLInputElement;
    q.addEventListener("input", () => (qn.textContent = q.value)); const bar = progressBar(), go = h("button.primary", { onclick: () => void run() }, "Exporter") as HTMLButtonElement; let stop = false;
    m.body.append(h("label.field", h("span", "Format"), fmt), h("label.field", h("span", "Qualité JPEG"), h("div.row", q, qn)), h("label.field", h("span", "Grand côté"), edge), h("label.check", mark, "Filigrane du studio"), h("div.field", h("span", "Dossier"), h("div.row", out, h("button.small", { onclick: async () => { const p = await pickFolder("Où exporter ?", dest || dir); if (p) { dest = p; out.textContent = p; } } }, "Changer…"))));
    m.foot.append(h("button", { onclick: () => { stop = true; m.close(); } }, "Annuler"), go); m.beforeClose = () => { if (this.exporting) { stop = true; return false; } return true; };
    const run = async () => {
      go.disabled = true; this.exporting = true; m.body.append(bar.el); const fails: string[] = []; let last = "", done = 0; const path = this.entry!.path; let eng: Engine | null = null;
      try {
        if (!dest) dest = pr ? await api.deliveryFolder(pr[0]) : dir; eng = new Engine(document.createElement("canvas"));
        for (const e of list) {
          if (stop) break; bar.set(done, list.length, e.name);
          try {
            last = await this.bake(eng, e, fmt.value === "tiff", (k) => bar.set(Math.round((done + k) * 100) / 100, list.length, e.name), { source: e.path, dest, name: e.name.replace(/\.[^.]+$/, ""), format: fmt.value, quality: +q.value, maxEdge: edge.value ? +edge.value : null, watermark: mark.checked ? { text: wm.text, logo: wm.logo, position: wm.position, opacity: wm.opacity, scale: wm.scale } : null });
          } catch (err) { fails.push(`${e.name} : ${String(err).replace(/^Error: /, "")}`); }
          done++;
        }
      } catch (err) { fails.push(String(err)); }
      eng?.gl.getExtension("WEBGL_lose_context")?.loseContext(); this.exporting = false; m.beforeClose = undefined; m.close(); void path;
      const n = done - fails.length; if (n > 0) noteExport(dirname(last), pr?.[1].name ?? "", n); if (n > 0) toast(`${n} photo${n > 1 ? "s" : ""} exportée${n > 1 ? "s" : ""}`, "ok", 7000, { label: "Afficher", run: () => void reveal(last) }); if (fails.length) toast("Non exporté : " + fails.slice(0, 3).join(" · "), "err", 10000);
    };
  }

  // ---------- clavier ----------

  private key(e: KeyboardEvent) {
    if (!this.visible || !this.root.classList.contains("active") || document.querySelector(".backdrop") || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) && (e.target as HTMLInputElement).type !== "range" && (e.target as HTMLInputElement).type !== "checkbox") return;
    if (this.mode === "looks") { if (this.looks?.kind === "photo" && !(e.target instanceof HTMLIFrameElement) && this.lookKey(e)) { e.preventDefault(); e.stopPropagation(); } return; }
    if (!this.ready) return; const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), eat = () => { e.preventDefault(); e.stopPropagation(); };
    if (mod && k === "z") { eat(); this.step(!e.shiftKey); return; } if (mod && k === "y") { eat(); this.step(false); return; }
    if (mod && k === "c") { eat(); this.copy(); return; } if (mod && k === "v") { eat(); void this.paste(); return; } if (mod && k === "e") { eat(); void this.exportBox(); return; }
    if (mod || this.busy) return;
    if (k === " ") { eat(); this.space = true; const up = (u: KeyboardEvent) => { if (u.key === " ") { this.space = false; removeEventListener("keyup", up); } }; addEventListener("keyup", up); return; }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") { if ((e.target as HTMLInputElement).type === "range") return; eat(); const n = this.list[this.index + (e.key === "ArrowRight" ? 1 : -1)]; if (n) { this.picked = new Set([n.path]); void this.open(n.path); } return; }
    if (e.key === "Delete" || e.key === "Backspace") { if (this.healSel >= 0) { eat(); this.dropHeal(); } return; }
    if (e.key === "Enter" && this.tool === "crop") { eat(); this.setTool("main"); return; } if (e.key === "Escape") { eat(); this.setTool("main"); return; }
    if (k === "y") { eat(); this.setBefore(!this.before); return; } if (k === "f") { eat(); this.zoom = 0; this.paint(true); return; } if (e.code === "Digit1") { eat(); this.zoomTo(1); return; }
    if (k === "o") { eat(); this.showMask = this.showMask === "off" ? "red" : "off"; this.changedView(); return; }
    if (k === "[" || k === "]" || k === "-" || k === "+" || k === "=") { eat(); const z = k === "[" || k === "-" ? 0.85 : 1.18; if (this.tool === "warp") this.wsize = Math.min(0.36, Math.max(0.0064, this.wsize * z)); else this.size = Math.min(0.3, Math.max(0.001, this.size * z)); this.drawTools(); return; }
    const t = TOOLS.find((x) => x && x[2].toLowerCase() === k && k); if (t) { eat(); this.setTool(t[0]); }
  }
}
