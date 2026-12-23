// Onglet « Looks » : l'application Studio 8 (pellicules, tirages, objectifs, montage vidéo) telle quelle,
// dans un cadre. Elle ne parle aux fichiers que par `claude.use("desktop")` : on lui fournit ici cette porte.
// La page vient de scripts/sync-studio8.mjs (public/studio8/index.html).
import { fileUrl, isTauri, pickFolder, reveal } from "./api";
import { h } from "./ui";

type Raw = (cmd: string, args?: unknown, opts?: { headers: Record<string, string> }) => Promise<unknown>;
type Page = Window & typeof globalThis & { claude?: unknown; s8Media?: (p: string) => string; s8Open?: (l: { path: string; from: string }[]) => void };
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

export class Looks {
  private frame: HTMLIFrameElement | null = null;
  private visible = false;
  private pending: { path: string; back: boolean; fresh: boolean }[] = [];
  private urls = new Map<string, string>();
  constructor(private root: HTMLElement) { window.__s8pont = (w) => this.bridge(w); }

  /** Un export ou un enregistrement est en cours : ne pas mettre l'application à jour. */
  get busy(): boolean { return !!this.ask("REC||XL"); }
  private get page(): Page | null { return (this.frame?.contentWindow as Page | null) ?? null; }
  private ask(code: string): unknown { try { return this.page?.eval(code); } catch { return undefined; } }

  show() {
    this.visible = true;
    if (!this.frame) { this.frame = h("iframe.looks", { src: "/studio8/index.html", title: "Looks", allow: "autoplay; fullscreen; clipboard-write" }) as HTMLIFrameElement; this.root.append(this.frame); }
    this.deliver(); this.frame.contentWindow?.focus();
  }
  private note: HTMLElement | null = null;
  /** Bandeau « votre photo arrive », par-dessus Looks ; vide : on l'enlève. */
  say(t: string) { this.note?.remove(); this.note = t ? h("div.dv-wait.on", h("span.dv-spin"), t) : null; if (this.note) this.root.append(this.note); }
  hide() { this.visible = false; this.ask("typeof cur==='object'&&cur&&cur.video&&!REC&&cur.video.pause()"); }

  /** Ouvre des fichiers. `back` : photo venue de Développer, « ↩ Renvoyer » l'enregistre à sa place. */
  open(paths: string[], back = false, fresh = true) { this.pending.push(...paths.filter(forLooks).map((path) => ({ path: path.replace(/\\/g, "/"), back, fresh }))); if (this.visible) this.deliver(); }

  private deliver(tries = 0) {
    if (!this.pending.length) return;
    // Studio 8 démarre (bibliothèque, réglages) : on attend sa fin (rtReady).
    if (!this.ask("!!DESK&&window.__s8pend===null")) { if (tries < 200) setTimeout(() => this.deliver(tries + 1), 100); return; }
    const l = this.pending; this.pending = []; this.say("");
    // Déjà dans Looks : même photo, elle est seulement rouverte ; photo refaite, son ancien aperçu est oublié (ses réglages de look restent).
    const known = new Set(this.ask("cat.map(c=>c.path)") as string[]); for (const p of l) if (p.back && known.has(p.path)) {
      if (!p.fresh) p.back = false;
      else this.ask(`(p=>{const i=cat.findIndex(c=>c.path===p),id=cat[i].id;pvMem.delete(id);dbTx('files','readwrite',s=>s.delete('p'+id)).catch(()=>{});if(i===catI){saveCur();catI=-1;}})(${JSON.stringify(p.path)})`);
    }
    const back = l.filter((p) => p.back), plain = l.filter((p) => !p.back).map((p) => p.path);
    if (back.length) this.page!.s8Open!(back.map((p) => ({ path: p.path, from: "developper" })));
    if (plain.length) this.ask(`(l=>{const i=cat.findIndex(c=>c.path===l[0]),n=l.filter(p=>!cat.some(c=>c.path===p));if(n.length)deskAddPaths(n);if(i>=0){cat[i].file=null;openCat(i);}})(${JSON.stringify(plain)})`);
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
        if (cmd.startsWith("command -v ffmpeg")) return ok("ffmpeg\n");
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
      chooseFiles: () => pickMany(), chooseFolder: async (t?: string) => (await pickFolder(t || "Choisissez un dossier"))?.replace(/\\/g, "/") ?? null,
      reveal: async (p: string) => { await reveal(p.startsWith("~/") ? `${await op("home")}/${p.slice(2)}` : p); return true; },
    };
    const inApp = isTauri || !!window.__s8call;
    w.claude = { use: async (n: string) => (n === "desktop" && inApp ? desktop : null) };
    if (!inApp) return;
    w.s8Media = (p) => { const u = isTauri ? fileUrl("media", p) : "/__media" + encodeURI(p); this.urls.set(u, p); return u; };
    // Une vidéo sans cette permission rendrait l'image illisible par la carte graphique.
    const make = w.document.createElement.bind(w.document);
    w.document.createElement = ((t: string, o?: ElementCreationOptions) => { const e = make(t, o); if (t.toLowerCase() === "video") (e as HTMLVideoElement).crossOrigin = "anonymous"; return e; }) as typeof w.document.createElement;
    // WebKit remettrait à l'écran l'image d'avant après un calcul sur la même surface (vignettes, mesures).
    const proto = w.HTMLCanvasElement.prototype, ctx = proto.getContext as (this: HTMLCanvasElement, k: string, o?: object) => unknown;
    proto.getContext = function (this: HTMLCanvasElement, k: string, o?: object) { return ctx.call(this, k, k === "webgl2" ? { ...o, preserveDrawingBuffer: true } : o); } as typeof proto.getContext;
    w.addEventListener("DOMContentLoaded", () => { const s = make("style"); s.textContent = ".top{grid-template-columns:minmax(0,1fr)}"; w.document.head.append(s); });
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
  return (Array.isArray(r) ? r : r ? [r] : []).map((p) => p.replace(/\\/g, "/"));
}
