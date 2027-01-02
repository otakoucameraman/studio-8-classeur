// Le cadre de Studio 8 (pellicules, tirages, objectifs, montage vidéo), montré par looks-page.ts. Il ne parle aux fichiers que par `claude.use("desktop")` : on lui fournit ici cette porte.
// La page vient de scripts/sync-studio8.mjs (public/studio8/index.html).
import { fileUrl, isTauri, pickFolder, reveal } from "./api";
import { raccourci } from "./ecrans";
import type { Ask } from "./masques";
import type { Follow, Zones } from "./masques/suivi";
import { ecouter } from "./rapports";
import { followPath, h, isSelectAll, settings, touchesPage } from "./ui";

type Raw = (cmd: string, args?: unknown, opts?: { headers: Record<string, string> }) => Promise<unknown>;
type Page = Window & typeof globalThis & { claude?: unknown; s8Media?: (p: string) => string; s8Open?: (l: { path: string; from: string }[]) => void; s8Ask?: (on: boolean) => void; s8Ready?: (p: string) => Promise<void>; s8Masque?: (a: Ask) => Promise<Uint8Array>; s8Suivi?: (a: Follow) => Promise<Zones>; s8Teintes?: (a: Parameters<typeof import("./masques").teintes>[0]) => Promise<number[][]>; s8Visage?: typeof import("./masques/app").visage };
declare global { interface Window { __s8pont?: (w: Page) => void; __s8call?: Raw } }

let core: Promise<Raw> | null = null;
/** Appel direct au moteur (octets bruts compris). Hors de l'application, les essais fournissent `__s8call`. */
const call: Raw = async (cmd, args, opts) => (window.__s8call ?? (await (core ??= import("@tauri-apps/api/core").then((m) => m.invoke as Raw))))(cmd, args, opts);

const PHOTO = ["jpg", "jpeg", "png", "tif", "tiff"], VIDEO = ["mp4", "mov", "m4v", "webm", "mkv", "avi", "mts", "m2ts", "mxf", "3gp", "mpg", "mpeg", "wmv"];
export const forLooks = (path: string) => { const x = path.split(".").pop()!.toLowerCase(); return PHOTO.includes(x) || VIDEO.includes(x); };

/** Date (ms) d'un fichier ; null s'il n'existe plus. */
export const looksStamp = async (path: string): Promise<number | null> => { try { return ((await call("looks_fs", { op: "stat", a: path, b: null })) as { mtimeMs: number }).mtimeMs; } catch { return null; } };

/** Découpe une commande écrite par Studio 8 (mots, 'texte' et "texte"). */
export function words(cmd: string): string[] {
  const out: string[] = []; let w = "", on = false, q = "";
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { if (c === q) q = ""; else if (q === '"' && c === "\\") w += cmd[++i] ?? ""; else w += c; }
    else if (c === "'" || c === '"') { q = c; on = true; }
    else if (c === "\\") { w += cmd[++i] ?? ""; on = true; }
    else if (c === " ") { if (on) out.push(w); w = ""; on = false; }
    else { w += c; on = true; }
  }
  if (on) out.push(w); return out;
}

export const slash = (p: string) => p.replace(/\\/g, "/");
/** Copie de travail d'une photo que Looks ne lit pas (RAW…) : TIFF 16 bits à l'écart des dossiers de photos, et une remarque éventuelle.
 *  `replace` : la copie d'avant et sa date, réécrite sur place si personne ne l'a touchée. */
export const looksCopy = (source: string, replace: [string, number] | null) => call("looks_copy", { source, replace }) as Promise<[string, string]>;
/** Rotation faite dans l'application et notée à côté du fichier (0 : aucune). La page de Studio 8 ne la lit pas. */
export const looksTurned = (path: string) => call("looks_turned", { path }) as Promise<number>;
/** Modèle de reconnaissance des masques (téléchargé une fois, vérifié, gardé sur l'ordinateur). En démonstration : `/__ia/<nom>`. */
export const looksModel = async (name: string) => new Uint8Array(isTauri ? ((await call("looks_model", { name })) as ArrayBuffer) : await (await fetch(`/__ia/${name}`)).arrayBuffer());
/** Cadre d'une destination ; `pos` absent : centré sur les visages. */
export interface Frame { w: number; h: number; fit: "fill" | "blur" | "white" | "black"; pos: number | null }
/** Cadre, réduit et signe le JPEG rendu par Looks. Avec `dir` et `name`, il y est rangé sans rien remplacer (voir `looksPut`). */
export const looksFinish = (jpeg: Uint8Array, opts: { dir?: string; name?: string; frame?: Frame | null; maxEdge: number | null; quality: number; watermark: unknown }) =>
  call("looks_finish", jpeg, { headers: { opts: encodeURIComponent(JSON.stringify(opts)) } }) as Promise<ArrayBuffer>;
/** Le même, enregistré ; rend le chemin du fichier. */
export const looksPut = async (...a: Parameters<typeof looksFinish>) => new TextDecoder().decode(await looksFinish(...a));
export const looksExists = (path: string) => call("looks_fs", { op: "exists", a: path, b: null }) as Promise<boolean>;
export const looksMkdir = (path: string) => call("looks_fs", { op: "mkdir", a: path, b: null });

/** Copie de travail (`file`, faite pour `key`) et photo enregistrée avec son look (`out`, date `ot`). */
export interface LookCopy { file: string; key: string; out?: string; ot?: number }
const STORE = "s8.looks";
export const lookMap = () => JSON.parse(localStorage.getItem(STORE) ?? "{}") as Record<string, LookCopy>;
/** Une photo enregistrée avec son look n'est jamais oubliée ; les simples copies de travail, au-delà de 600. */
const putMap = (all: Record<string, LookCopy>) => { const l = Object.entries(all), old = new Set(l.filter(([, r]) => !r.out).slice(0, -600)); localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(l.filter((x) => !old.has(x))))); done = null; };
export function keepLook(path: string, r: LookCopy) { const all = lookMap(); delete all[path]; all[path] = r; putMap(all); }
let done: Set<string> | null = null;
/** Nouvelle place d'un fichier ; en renommage par lot, le nom d'arrivée de l'un peut être celui de départ d'un autre. */
const goTo = (p: string, moves: [string, string][]) => new Map(moves).get(p) ?? followPath(p, moves);
/** Photo déjà enregistrée avec un look (repère dans Trier et dans la Bibliothèque). */
export const hasLook = (path: string) => (done ??= new Set(Object.entries(lookMap()).filter(([, r]) => r.out).map(([p]) => p))).has(path);

/** Une photo à montrer (voir `s8Show` dans la page). */
export interface LookPhoto { path: string; alt: string; home: string; src?: string; fresh: boolean; quiet?: boolean; lm?: number; project?: boolean }
export interface LookState { undo: boolean; redo: boolean; paste: boolean; before: boolean; split: boolean; fit: boolean; info: string }
/** « photo » : la photo ou la vidéo ouverte, entre nos barres. « montage » : la page entière de Studio 8. */
export type LookKind = "photo" | "montage";

/** La page garde ses outils ; son habillage devient celui de l'application, et en « photo » ses barres laissent la place aux nôtres. */
const SKIN = `
:root{--bg:#18181a;--bg2:#1f1f22;--bg3:#26262a;--line:#34343a;--line2:#44444b;--tx:#e8e8ea;--tx2:#a9a9b0;--tx3:#8a8a92;--acc:#f2b33d;--acc2:#f7cb78;--view:#131315}
#brand,#modeSw,#bUpd,#bInstall,#grip{display:none!important}
#main{grid-template-columns:minmax(0,1fr) var(--s8pan,300px)!important;grid-template-rows:minmax(0,1fr)!important}
#left{display:flex!important;flex-direction:row-reverse!important}
#strip{width:var(--s8bin,200px)!important;border-right:1px solid var(--line);border-top:0!important}
#panel{grid-column:auto!important;grid-row:auto!important;border-top:0!important;border-left:1px solid var(--line)!important}
#bar{padding:5px 10px;min-height:38px}#bar button{padding:3px 8px;font-size:12px}
button{border-color:var(--line)}button:hover{background:#2f2f34;border-color:var(--line2)}
.top{grid-template-columns:minmax(0,1fr);padding:10px;display:grid}.top>*{min-width:0}.top select{min-width:0;flex:1 1 0;width:0}.top button{flex:none}input[type=checkbox]{accent-color:var(--acc)}#panel{scrollbar-width:thin}.top select,.top button{font-size:12px;padding:4px 8px}#bPre{background:var(--bg3);border-color:var(--line);color:var(--tx);font-weight:400}
.mod>header h2,.sbar .at{text-transform:none;letter-spacing:0}.mod>header h2{font-size:13px}
.tile{border-radius:8px;padding:10px 4px 7px}.tile:hover{background:#2f2f34}.tile.on{background:color-mix(in srgb,var(--acc) 12%,var(--bg3))}#tiles{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:8px 10px}
input[type=range]{-webkit-appearance:none;appearance:none;background:none;height:16px}
input[type=range]::-webkit-slider-runnable-track{height:3px;border-radius:2px;background:var(--line2)}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;margin-top:-5px;border-radius:50%;background:#dcdce0;border:0;box-shadow:0 0 0 1px #0007}
html.emb #bar,html.emb #strip,html.emb #hud,html.emb #drop{display:none!important}
html.emb #left{padding:var(--s8top,38px) 0 var(--s8foot,0px)}html.emb #panel{padding-top:var(--s8head,130px)}
html.mth.mth body.mt #mTrack{height:max(40px,var(--s8h))}html.mth body.mt #mInner{margin-bottom:min(0px,calc(var(--s8h) - 40px))}
html.nopan #panel,html.nobin #strip{display:none!important}html.nopan #main{grid-template-columns:minmax(0,1fr)!important}
html.emb #xWhat [data-v=all]{display:none}html.emb #nodes{top:0}html.emb dialog{top:var(--s8top,38px);bottom:var(--s8foot,0px);height:fit-content;max-height:calc(100dvh - var(--s8top,38px) - var(--s8foot,0px) - 12px)!important}
`;

export class Looks {
  private frame: HTMLIFrameElement | null = null;
  private urls = new Map<string, string>();
  private visible = false; private pending: string[] = []; private waitDom = 0;
  kind: LookKind = "photo";
  /** Un réglage, une annulation ou le zoom a changé dans Looks : la barre du haut suit. */
  onState: () => void = () => {};
  /** L'image vient d'être redessinée (l'histogramme suit). */
  onImage: (c: HTMLCanvasElement, r: { x: number; y: number; dw: number; dh: number }) => void = () => {};
  /** Touche frappée dans Looks ; vrai : l'application s'en occupe. */
  onKey: (e: KeyboardEvent) => boolean = () => false;
  constructor(private root: HTMLElement) {
    window.__s8pont = (w) => this.bridge(w);
    window.addEventListener("planche:moved", (e) => this.moved((e as CustomEvent<[string, string][]>).detail));
  }

  /** Un export ou un enregistrement est en cours : ne pas mettre l'application à jour. */
  get busy(): boolean { return !!this.ask("REC||XL"); }
  private get page(): Page | null { return (this.frame?.contentWindow as Page | null) ?? null; }
  ask(code: string): unknown { try { return this.page?.eval(code); } catch { return undefined; } }

  /** Prépare la page à l'avance : le premier passage est alors immédiat. */
  warm() { if (!this.frame) { this.frame = h("iframe.looks", { src: "/studio8/index.html", title: "Looks", allow: "autoplay; fullscreen; clipboard-write" }) as HTMLIFrameElement; this.frame.addEventListener("load", () => { if (this.page) ecouter(this.page); }); this.root.append(this.frame); } }
  show() { this.visible = true; this.warm(); void this.setKind(this.kind); }
  hide() { this.visible = false; this.ask("typeof cur==='object'&&cur&&cur.video&&!REC&&cur.video.pause()"); }
  focus() { this.page?.focus(); }

  /** Photos déplacées ou renommées dans l'application : leur look les suit. Page pas encore chargée : gardé pour son démarrage. */
  private moved(moves: [string, string][]) {
    const sl = moves.map(([a, b]) => [slash(a), slash(b)] as [string, string]);
    putMap(Object.fromEntries(Object.entries(lookMap()).map(([p, r]) => [goTo(p, moves), r.out ? { ...r, out: goTo(r.out, sl) } : r])));
    const wait = [...(JSON.parse(localStorage.getItem("s8.moved") ?? "[]") as [string, string][][]), sl];
    try { localStorage.setItem("s8.moved", JSON.stringify(wait)); } catch { /* place pleine : tant pis pour ces looks */ }
    if (this.frame) void this.ready();
  }
  private follow() {
    const wait = localStorage.getItem("s8.moved"); if (!wait) return; localStorage.removeItem("s8.moved");
    const all = JSON.parse(this.ask("JSON.stringify(cat.map(c=>c.path||''))") as string) as string[], now = all.map((p) => (JSON.parse(wait) as [string, string][][]).reduce(goTo, p));
    if (now.some((p, i) => p !== all[i])) this.ask(`(l=>{l.forEach((p,i)=>{if(p&&cat[i].path!==p){cat[i].path=p;cat[i].name=p.split('/').pop()}});renderCat();keepSoon()})(${JSON.stringify(now)})`);
  }

  /** La page a fini de démarrer (bibliothèque et réglages relus). */
  private async ready(): Promise<boolean> {
    this.warm();
    for (let i = 0; i < 300; i++) { if (this.ask("!!DESK&&window.__s8pend===null")) { this.follow(); return true; } await new Promise((ok) => setTimeout(ok, 60)); }
    return false;
  }
  async setKind(k: LookKind) {
    this.kind = k; this.root.classList.toggle("lk-free", k !== "photo"); this.dress(); if (!(await this.ready()) || this.kind !== k) return;
    this.dress(); if (k === "photo") this.ask("if(MT.on){MT.back=null;mtSet(false)}");
    else { this.ask("mtSet(true)"); const l = this.pending; this.pending = []; if (l.length) void this.ask(`(async l=>{for(const p of l){let i=cat.findIndex(c=>c.path===p);if(i<0){cat.push({id:++uid,file:null,name:p.split('/').pop(),thumb:null,state:null,sel:false,dir:null,fh:null,sz:0,lm:0,path:p});i=cat.length-1;renderCat();}const id=cat[i].id;await mtAdd.q;if(!MT.on)return;i=cat.findIndex(c=>c.id===id);if(i>=0&&!MT.segs.some(g=>g.cid===id))await mtAdd(i);}})(${JSON.stringify(l)})`); }
    this.ask("resize();renderCat()"); this.onState();
  }
  private dress() { const w = this.page as (Page & { s8emb?: boolean }) | null; if (!w) return; w.s8emb = this.kind === "photo"; w.document?.documentElement?.classList.toggle("emb", this.kind === "photo"); }
  /** Place prise par nos barres au-dessus de la page (haut, bande de photos, histogramme). */
  place(top: number, foot: number, head: number) {
    const w = this.page as (Page & { s8foot?: number }) | null, st = w?.document?.documentElement?.style; if (!w || !st) return; w.s8foot = foot;
    st.setProperty("--s8top", top + "px"); st.setProperty("--s8foot", foot + "px"); st.setProperty("--s8head", head + "px");
    const mine = getComputedStyle(this.root), off = this.root.classList; st.setProperty("--s8pan", mine.getPropertyValue("--d")); st.setProperty("--s8bin", mine.getPropertyValue("--m")); st.setProperty("--s8h", mine.getPropertyValue("--h"));
    w.document.documentElement.classList.toggle("nopan", off.contains("d-off")); w.document.documentElement.classList.toggle("nobin", off.contains("m-off")); w.document.documentElement.classList.toggle("mth", mine.getPropertyValue("--h") !== "76px");
  }

  /** Montage : la page entière, avec ces vidéos dans sa bibliothèque. */
  montage(paths: string[]) { this.pending = paths.map(slash); return this.setKind("montage"); }

  /** Montre (ou ajoute) une photo. Vrai quand elle est à l'écran. */
  async photo(o: LookPhoto): Promise<boolean> {
    if (!(await this.ready())) throw new Error("Looks ne répond pas : fermez puis rouvrez l'application."); this.dress();
    return !!(await (this.page as unknown as { eval(c: string): Promise<boolean> }).eval(`s8Show(${JSON.stringify(o)})`));
  }
  /** Coche exactement ces photos : « Coller » et « Exporter » portent sur elles. */
  check(paths: string[]) { this.ask(`(l=>{cat.forEach(c=>{c.sel=l.includes(c.path)});renderCat()})(${JSON.stringify(paths)})`); }
  paste() { this.ask("pasteSet()"); }
  exportBox(several: boolean, video = false) { this.ask(`XS.dest==='dl'&&!localStorage.getItem('s8v.home')&&(XS.dest='orig',localStorage.setItem('s8v.home','1'));$('#xDest').querySelector('[data-v=orig]').textContent='${video ? "Dossier des vidéos exportées" : "Dossier des photos retouchées"}';XS.what='${several ? "sel" : "cur"}';$('#bExport').click()`); }
  /** La photo affichée avec son look, pleine taille, en JPEG. */
  async jpeg(quality: number): Promise<Uint8Array> { const b = (await (this.page as unknown as { eval(c: string): Promise<Blob> }).eval(`s8Jpeg(${quality / 100})`)); return new Uint8Array(await b.arrayBuffer()).slice(); }
  /** Enregistre la photo affichée, avec son look, dans ce fichier. */
  async save(out: string): Promise<boolean> { return !!(await (this.page as unknown as { eval(c: string): Promise<unknown> }).eval(`(catI>=0&&cat[catI]?(cat[catI].out=${JSON.stringify(out)},rtSend()):false)`)); }
  state(): LookState | null {
    const s = this.ask("cur?JSON.stringify({undo:!$('#bUndo').disabled,redo:!$('#bRedo').disabled,paste:!$('#bPaste').disabled,before:view.before,split:view.split,fit:view.mode==='fit',info:Math.round(viewRect().z*100/Math.min(devicePixelRatio||1,2)*Math.min(devicePixelRatio||1,2))+' %  ·  '+cur.W+' × '+cur.H}):''");
    return typeof s === "string" && s ? (JSON.parse(s) as LookState) : null;
  }

  private bridge(w: Page) {
    const full = (p: string) => String(p), u8 = async (r: Promise<unknown>) => new w.Uint8Array((await r) as ArrayBuffer);
    const op = (o: string, a = "", b: string | null = null) => call("looks_fs", { op: o, a, b });
    const write = (p: string, d: unknown, append: boolean) => {
      const b = typeof d === "string" ? new TextEncoder().encode(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer as ArrayBuffer, d.byteOffset, d.byteLength) : new Uint8Array(d as ArrayBuffer);
      return call("looks_write", b.slice(), { headers: { path: encodeURIComponent(full(p)), append: append ? "1" : "0" } });
    };
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "", signal: null, truncated: false }), no = (e: unknown) => ({ code: 1, stdout: "", stderr: String(e), signal: null, truncated: false });
    // Studio 8 écrit quelques commandes ; on reconnaît celles-là et rien d'autre.
    const exec = async (cmd: string) => {
      try {
        if (cmd.startsWith("command -v ffmpeg")) return ok(await call("looks_run", { args: ["ffmpeg", "-version"] }).then(() => "ffmpeg\n", () => ""));
        const [exe, ...a] = words(cmd), name = exe.split("/").pop()!;
        if (name === "mv" && a[0] === "-f" && a.length === 3) { await op("rename", a[1], a[2]); return ok(); }
        if (name === "rm" && a[0] === "-f" && a.length === 2) { await op("drop", a[1]).catch(() => {}); return ok(); }
        if (["avconvert", "mdfind", "ffmpeg"].includes(name)) return { ...no(""), ...((await call("looks_run", { args: [name, ...a] })) as object) };
        return no("commande non prise en charge");
      } catch (e) { return no(e); }
    };
    const desktop = {
      fs: {
        readFile: async (p: string, enc?: string) => { const b = await u8(call("looks_read", { path: full(p) })); return enc ? new TextDecoder().decode(b) : b; },
        writeFile: (p: string, d: unknown) => write(p, d, false), appendFile: (p: string, d: unknown) => write(p, d, true),
        // Boîtes d'envoi de Photoshop et de Resolve : relevées seulement quand l'onglet est affiché.
        exists: async (p: string) => (/\/Pictures\/Studio 8\/(Photoshop|Resolve)$/.test(p) && !this.visible ? false : op("exists", p).catch(() => false)),
        mkdir: (p: string) => op("mkdir", p), readdir: (p: string) => op("readdir", p), rename: (a: string, b: string) => op("rename", a, b), stat: (p: string) => op("stat", p),
      },
      childProcess: { exec },
      os: { platform: async () => (navigator.userAgent.includes("Windows") ? "win32" : "darwin"), homedir: () => op("home") },
      app: { dock: { setIcon: async () => ({ written: false }) } }, permissions: { state: async () => "granted" }, install: { state: async () => "installed" },
      pathFor: () => "", // la fenêtre ne donne pas le chemin d'un fichier glissé ; Studio 8 en garde alors une copie
      chooseFiles: () => pickMany(), chooseFolder: async (t?: string) => slash((await pickFolder(t || "Choisissez un dossier")) ?? "") || null,
      reveal: async (p: string) => { await reveal(p.startsWith("~/") ? `${await op("home")}/${p.slice(2)}` : p); return true; },
    };
    const inApp = isTauri || !!window.__s8call;
    w.claude = { use: async (n: string) => (n === "desktop" && inApp ? desktop : null) };
    if (!inApp) return;
    Object.defineProperty(w, "s8Key", { get: () => settings.claudeKey, configurable: true }); // titres animés proposés par Claude : la clé des Réglages
    // Masques intelligents : la zone demandée est calculée dans l'application, jamais en ligne.
    w.s8Masque = async (a) => (await import("./masques/app")).zone(a);
    w.s8Suivi = async (a) => (await import("./masques/app")).suivre(a); // la même chose sur une vidéo, image après image
    w.s8Teintes = async (a) => (await import("./masques/app")).teintes(a);
    w.s8Visage = async (a) => (await import("./masques/app")).visage(a); // points des visages, et la retouche elle-même (tuile « Visage »)
    w.s8Media = (p) => { const u = isTauri ? fileUrl("media", p) : "/__media" + encodeURI(p); this.urls.set(u, p); return u; };
    // La page pose une question ou convertit une vidéo : elle doit être vue, même pendant « Ouverture… ».
    w.s8Ask = (on) => { this.root.classList.toggle("lk-ask", on); };
    // Exporter beaucoup de RAW : une copie de travail effacée entre-temps, faute de place, est refaite juste avant de servir.
    w.s8Ready = async (p) => { const s = Object.entries(lookMap()).find(([, r]) => r.file === p)?.[0]; if (s && !(await looksExists(p))) await looksCopy(s, null); };
    // Une vidéo sans cette permission rendrait l'image illisible par la carte graphique.
    const make = w.document.createElement.bind(w.document);
    w.document.createElement = ((t: string, o?: ElementCreationOptions) => { const e = make(t, o); if (t.toLowerCase() === "video") (e as HTMLVideoElement).crossOrigin = "anonymous"; return e; }) as typeof w.document.createElement;
    // WebKit remettrait à l'écran l'image d'avant après un calcul sur la même surface (vignettes, mesures).
    const proto = w.HTMLCanvasElement.prototype, ctx = proto.getContext as (this: HTMLCanvasElement, k: string, o?: object) => unknown;
    proto.getContext = function (this: HTMLCanvasElement, k: string, o?: object) { return ctx.call(this, k, k === "webgl2" ? { ...o, preserveDrawingBuffer: true } : o); } as typeof proto.getContext;
    w.addEventListener("DOMContentLoaded", () => { const s = make("style"); s.textContent = SKIN; w.document.head.append(s); this.dress(); this.root.dispatchEvent(new Event("looks-page"));
      // Haut de la ligne de montage : la barre à tirer de l'application s'y pose.
      const mt = w.document.getElementById("mt"); if (mt) new ResizeObserver(() => this.root.style.setProperty("--mt", mt.offsetHeight + "px")).observe(mt);
      const soon = () => { clearTimeout(this.waitDom); this.waitDom = window.setTimeout(() => this.onState(), 60); };
      for (const id of ["bar", "curtain", "flag"]) { const n = w.document.getElementById(id); if (n) new MutationObserver(soon).observe(n, { subtree: true, attributes: true, childList: true }); }
      (w as unknown as { s8seen: (r: never) => void }).s8seen = (r) => { soon(); this.onImage(w.document.getElementById("gl") as HTMLCanvasElement, r); };
    });
    w.addEventListener("keydown", touchesPage, true);
    w.addEventListener("keydown", (e) => {
      if (raccourci(e)) return;
      const t = e.target as HTMLElement; if (t.tagName === "TEXTAREA" || (t.tagName === "SELECT" && !isSelectAll(e)) || (t.tagName === "INPUT" && !/^(range|checkbox)$/.test((t as HTMLInputElement).type)) || w.document.querySelector("dialog[open]")) return;
      if (this.kind === "photo" && this.onKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    // Lecture d'une vidéo par morceaux (son, table des matières) : directement par le moteur, sans limite de taille.
    const net = w.fetch.bind(w);
    w.fetch = async (u: RequestInfo | URL, o?: RequestInit) => {
      const p = typeof u === "string" ? this.urls.get(u) : undefined, r = p && /^bytes=(\d+)-(\d+)$/.exec((o?.headers as Record<string, string>)?.Range ?? "");
      if (!r) return net(u, o);
      return new w.Response(await u8(call("looks_read", { path: p, start: +r[1], len: +r[2] - +r[1] + 1 })), { status: 206 });
    };
    // « Ajouter des photos » : la fenêtre de choix de l'ordinateur, qui donne le vrai emplacement des fichiers.
    w.addEventListener("click", (e) => {
      if ((e.target as HTMLElement | null)?.id !== "fOpen") return; e.preventDefault(); e.stopImmediatePropagation();
      void pickMany().then((l) => { if (l.length) this.ask(`deskAddPaths(${JSON.stringify(l)})`); });
    }, true);
  }
}

async function pickMany(): Promise<string[]> {
  if (!isTauri) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, title: "Choisissez les photos ou les vidéos", filters: [{ name: "Photos et vidéos", extensions: [...PHOTO, ...VIDEO] }] });
  return (Array.isArray(r) ? r : r ? [r] : []).map(slash);
}
