// « Faire de la place » : la carte d'un disque ou d'un dossier (ce qui prend de la place), les dossiers
// oubliés, les gros fichiers et les caches. Des vignettes et les visages les plus vus disent ce qu'il y a
// dedans. Le photographe enlève ou garde ; ce qui part est mis de côté (il peut le remettre), puis supprimé
// pour de bon quand il le décide.
import { api, isTauri, listen, pickFolder, fileUrl, PersonCard, reveal } from "./api";
import { openDedupe } from "./dedupe";
import { closeMenu, contextMenu } from "./menu";
import { cotes, noteCote } from "./jobs";
import { son } from "./sons";
import { app, confirmBox, fmtSize, h, modal, plural, progressBar, saveSettings, settings, toast } from "./ui";

type What = "dir" | "file" | "raws" | "ici" | "bruts";
interface Row { what: What; rel: string; bytes: number; files: number; photos: number; newest: number; kinds: number[]; lock: string | null; open: string | null; safe: string | null; note: string | null; /** Un shooting : ses RAW, et les TIF qui resteraient. */ bruts?: { raws: number; bytes: number; tifs: number } | null; dirs: number; samples: string[] }
interface Shot { path: string; rel: string; bytes: number; lock: string | null }
interface View { rel: string; bytes: number; files: number; rows: Row[]; loose: number; more: number; moreBytes: number }
interface List { rows: Row[]; total: number; bytes: number }
interface Lists { old: List; big: List; safe: List }
interface Report { bytes: number; files: number; free: number | null }
interface Kept { files: number; bytes: number; times: number; left: string | null; cancelled?: boolean }
interface Trashed { done: number[]; files: number; bytes: number; skipped: { path: string; reason: string }[]; cancelled: boolean }
type Tab = "carte" | "old" | "big" | "safe";

const last = (rel: string) => rel.split("/").pop() || rel;
const up = (rel: string) => rel.split("/").slice(0, -1).join("/");
const keyOf = (r: { what: What; rel: string }) => r.what + ":" + r.rel;
const YEAR = 365 * 86_400_000;
const since = (t: number) => {
  const d = (Date.now() - t) / 86_400_000, y = Math.round(d / 36.525) / 10;
  return d < 31 ? "récent" : "pas touché depuis " + (d < 365 ? `${Math.round(d / 30.44)} mois` : y < 2 ? "plus d'un an" : `${Math.floor(y)} ans`);
};
const wedding = (rel: string) => /mariage|wedding|mari[ée]e?s/i.test(rel);
function put(el: Element, ...kids: (Node | string | null | undefined | false)[]) {
  el.replaceChildren(...kids.filter((k): k is Node | string => k !== null && k !== undefined && k !== false));
}

// ---------- ce que le photographe garde ----------

const KEEP = "s8.menage.garder";
const keeps = (): Record<string, string[]> => { try { return JSON.parse(localStorage.getItem(KEEP) ?? "{}"); } catch { return {}; } };

// ---------- moteur ----------

async function call<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  if (!isTauri) return (await demo(cmd, args)) as T;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** Les visages d'un dossier, du plus vu au moins vu. Un dossier à la fois, et jamais deux fois. */
const faces = new Map<string, Promise<PersonCard[]>>();
let line: Promise<unknown> = Promise.resolve();
function facesOf(root: string, r: Row, still: () => boolean): Promise<PersonCard[]> {
  const k = root + "|" + keyOf(r);
  let p = faces.get(k);
  if (!p) {
    p = line.then(async () => {
      if (!still()) throw new Error("fermé");
      if (!isTauri) return demoFaces(r.rel);
      const paths = await call<string[]>("menage_samples", { root, item: { what: r.what, rel: r.rel } });
      const all = (await api.peopleMeet(paths)).persons.filter((c) => c.face);
      const often = all.filter((c) => c.name || c.count > 1);
      return (often.length ? often : all).sort((a, b) => b.count - a.count).slice(0, wedding(r.rel) ? 2 : 4);
    });
    faces.set(k, p);
    line = p.catch(() => faces.delete(k));
  }
  return p;
}

// ---------- bulles ----------

/** Place des cercles serrés autour du centre, du plus gros au plus petit. */
export function pack(radii: number[]): { x: number; y: number; r: number }[] {
  const out: { x: number; y: number; r: number }[] = [];
  for (const r of radii) {
    if (!out.length) { out.push({ x: 0, y: 0, r }); continue; }
    if (out.length === 1) { out.push({ x: out[0].r + r, y: 0, r }); continue; }
    let best: { x: number; y: number; r: number } | null = null, far = Infinity;
    // Posé contre deux cercles déjà là : on garde la place la plus proche du centre.
    for (const a of out) for (const b of out) {
      if (a === b) continue;
      const da = a.r + r, db = b.r + r, dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
      if (d > da + db || d < 1e-6) continue;
      const t = (da * da - db * db + d * d) / (2 * d), k = Math.sqrt(Math.max(0, da * da - t * t));
      const x = a.x + (t * dx - k * dy) / d, y = a.y + (t * dy + k * dx) / d, dist = Math.hypot(x, y) + r;
      if (dist < far && out.every((c) => Math.hypot(c.x - x, c.y - y) >= c.r + r - 1e-3)) { best = { x, y, r }; far = dist; }
    }
    if (best) out.push(best);
  }
  return out;
}

// ---------- fenêtre ----------

let opened = false;

/** Sans disque choisi : on demande d'abord où regarder. */
export async function openMenage(root?: string): Promise<void> {
  if (opened) { toast("« Faire de la place » est déjà ouvert."); return; }
  if (root) return show(root);
  const m = modal("Faire de la place");
  const go = (p: string) => { m.close(); show(p); };
  const homes = (await api.homeDirs().catch(() => [])).filter((d) => d.name !== "Accueil");
  const spot = (ic: string, name: string, path: string) => h("button.find-row", { onclick: () => go(path), title: path }, h("span.mn-ic", ic), h("b.grow", name));
  m.body.append(h("p", "Où voulez-vous regarder ? Je montre ce qui prend de la place ; rien n'est supprimé sans votre accord."),
    h("div.find-list", ...app.disks().map((v) => spot("⛀", v.config?.name ?? v.name, v.path)), ...homes.map((d) => spot("🗀", d.name, d.path))));
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), h("div.grow"),
    h("button", { onclick: async () => { const p = await pickFolder("Quel dossier regarder ?"); if (p) go(p); } }, "Un autre dossier…"));
}

function show(root: string): void {
  const vol = app.volumes.find((v) => v.path === root);
  const name = vol?.config?.name ?? vol?.name ?? root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  const sep = root.includes("\\") ? "\\" : "/";
  const abs = (rel: string) => root.replace(/[\\/]$/, "") + sep + rel.split("/").join(sep);
  let busy = false, job = "", closed = false, tab: Tab = "carte", months = 12, showKept = false;
  let rep: Report, view: View, lists: Lists, cote: Kept = { files: 0, bytes: 0, times: 0, left: null }, bravo: HTMLElement | null = null;
  let autres: { root: string; bytes: number }[] = [];
  const picked = new Map<string, Row>();
  const kept = new Set(keeps()[root] ?? []);
  opened = true;

  const m = modal(`Faire de la place · ${name}`, { wide: true, onClose: () => { opened = false; closed = true; seen.disconnect(); closeMenu(); document.removeEventListener("keydown", keys, true); } });
  m.el.classList.add("dk-modal", "mn-modal");
  m.beforeClose = () => { if (busy) toast("Travail en cours : arrêtez-le ou attendez la fin."); return !busy; };
  const tabs = h("div.mn-tabs"), main = h("div.mn-main"), sum = h("div.mn-sum"), go = h("button.danger.dk-cta") as HTMLButtonElement;

  // Les visages ne se cherchent que pour les lignes qu'on a sous les yeux.
  const seen = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); (e.target as HTMLElement & { see?: () => void }).see?.(); } }, { rootMargin: "80px" });

  async function work<T>(title: string, note: string, cmd: string, args: Record<string, unknown>, tell: (done: number, total: number) => string): Promise<T> {
    const prog = progressBar(), p = h("p.small.muted", note);
    put(m.body, h("div.mn-scan", h("div.mn-orbe", h("i"), h("i"), h("i"), h("span", "✦")), h("b", title), prog.el, p)); son("part");
    const stop = h("button", { onclick: () => { stop.setAttribute("disabled", ""); void (isTauri ? call("diskorg_cancel", { job }) : 0); } }, "Arrêter");
    put(m.foot, stop);
    const was = busy; busy = true; job = "mn-" + Date.now().toString(36);
    const un = await listen<{ job: string; done: number; total: number; current: string }>("dedupe-progress", (x) => {
      if (x.job !== job) return;
      prog.set(x.done, x.total, last(x.current)); p.textContent = tell(x.done, x.total);
    });
    try { return await call<T>(cmd, { root, job, ...args }); } finally { un(); busy = was; }
  }
  /** Une seule chose à la fois, même pendant les vérifications qui précèdent. */
  async function seul(f: () => Promise<void>) { if (busy) return; busy = true; try { await f(); } finally { busy = false; } }
  async function readCote() { cote = await call<Kept>("menage_kept", { root }); noteCote(root, cote.files); }

  // Cmd ou Ctrl + Z annule, la flèche arrière remonte d'un dossier, « supprimer » enlève ce qui est choisi.
  function keys(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (busy || !rep || document.querySelector(".ctx") || [...document.querySelectorAll(".backdrop")].pop()?.contains(m.el) === false || t.tagName === "SELECT") return;
    const k = e.key, stop = () => { e.preventDefault(); e.stopPropagation(); };
    if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === "z") { stop(); void undo(); }
    else if (k === "Delete" || k === "Backspace") { stop(); if (chosen().length) void remove(chosen()); else toast("Cochez d'abord ce qui doit partir."); }
    else if (k === "ArrowLeft" && tab === "carte" && view.rel) { stop(); void enter(up(view.rel)); }
  }
  document.addEventListener("keydown", keys, true);

  // ----- 1. Lire le disque -----
  async function look() {
    picked.clear(); bravo = null;
    try {
      rep = await work<Report>("Je regarde ce qui prend de la place…", "Rien n'est modifié.", "menage_scan", {}, (n) => `${n.toLocaleString("fr-FR")} dossiers lus… Rien n'est modifié.`);
      [view, lists] = await Promise.all([call<View>("menage_dir", { root, rel: "" }), call<Lists>("menage_lists", { root, months }), readCote()]);
      autres = (await Promise.all(cotes().filter((r) => r !== root).map(async (r) => ({ root: r, bytes: (await call<Kept>("menage_kept", { root: r }).catch(() => null))?.bytes ?? 0 })))).filter((x) => x.bytes);
    } catch (e) {
      const stop = /arrêt/i.test(String(e));
      put(m.body, h("div.card" + (stop ? ".soft" : ".err"), stop ? "Arrêté. Rien n'a été modifié." : String(e)));
      put(m.foot, h("button", { onclick: () => m.close() }, "Fermer"), h("button.primary", { onclick: () => void look() }, "Recommencer"));
      return;
    }
    put(m.body, tabs, main);
    put(m.foot, sum, h("div.grow"), h("button", { onclick: () => m.close() }, "Fermer"), go);
    draw();
  }

  async function enter(rel: string) {
    try { view = await call<View>("menage_dir", { root, rel }); tab = "carte"; bravo = null; draw(); main.scrollTop = 0; } catch (e) { toast(String(e), "err", 7000); }
  }

  /** Un dossier de photos montre tout de suite toutes ses photos ; sinon, on entre voir ses sous-dossiers. */
  const ouvrir = (r: Row) => r.what !== "dir" || r.safe || (!r.dirs && (r.photos || r.kinds[2])) ? peek(r) : enter(r.rel);

  // ----- 2. Choisir -----
  const inside = (r: Row): boolean => [...picked.values()].some((p) => p.what === "dir" && (r.rel.startsWith(p.rel + "/") || (r.what === "raws" && r.rel === p.rel)));
  const chosen = () => [...picked.values()].filter((r) => !inside(r));
  const free = (r: Row) => !r.lock && !r.open && !kept.has(keyOf(r));

  function foot() {
    const l = chosen(), b = l.reduce((s, r) => s + r.bytes, 0);
    put(sum, l.length ? h("b", `${plural(l.length, "élément choisi", "éléments choisis")} · ${fmtSize(b)}`) : h("span.muted", "Cochez ce qui doit partir."),
      l.length ? h("button.linkish", { onclick: () => { picked.clear(); draw(); } }, "Tout décocher") : null);
    go.textContent = l.length ? `Enlever (${fmtSize(b)})` : "Enlever";
    go.disabled = !l.length;
  }
  const pick = (r: Row, on: boolean) => { if (on) picked.set(keyOf(r), r); else picked.delete(keyOf(r)); draw(); };
  const keep = (r: Row, on: boolean) => {
    if (on) { kept.add(keyOf(r)); picked.delete(keyOf(r)); } else kept.delete(keyOf(r));
    localStorage.setItem(KEEP, JSON.stringify({ ...keeps(), [root]: [...kept] }));
    draw();
  };

  const faceRow = (l: PersonCard[], rel: string) => l.length ? [h("span.small.muted", wedding(rel) && l.length > 1 ? "Sûrement les mariés" : "Les plus vus"),
    h("span.mn-faces", ...l.map((c) => h("span", { title: `${c.name ?? "Sans nom"} · sur ${plural(c.count, "photo")} de l'échantillon` }, h("img", { src: c.face ?? fileUrl("thumb", c.cover), draggable: false, alt: c.name ?? "" }), c.name ? h("i", c.name) : null)))]
    : [h("span.small.muted", "Aucun visage vu")];
  function who(r: Row): HTMLElement | null {
    if (!settings.recognize || r.what === "file" || r.photos < 3 || r.safe || r.open?.startsWith("Grand")) return null;
    const box = h("div.mn-who", h("span.small.muted", "Je cherche les visages…")) as HTMLElement & { see?: () => void };
    box.see = () => void facesOf(root, r, () => !closed).then((l) => put(box, ...faceRow(l, r.rel)), (e) => put(box, /fermé/.test(String(e)) ? null : h("span.small.muted", { title: String(e) }, "Visages non lus")));
    seen.observe(box);
    return box;
  }

  /** Voir dedans : toutes les photos, à faire défiler et à choisir une par une, et les visages. */
  async function peek(r: Row) {
    const p = modal(r.what === "raws" ? `RAW de « ${last(r.rel) || name} »` : last(r.rel) || name, { wide: true, onClose: () => { more.disconnect(); window.removeEventListener("keydown", keysIn, true); } });
    const grid = h("div.mn-grid", h("p.muted", "J'ouvre…")), heads = h("div.mn-who.big"), end = h("div.mn-end"), head = h("p.muted", about(r));
    let l: Shot[] = [], shown = 0, from = 0, big = false;
    const on = new Set<string>(), tiles = new Map<string, HTMLElement>();
    p.body.append(head, heads, grid, end);

    const paint = () => {
      for (const [k, t] of tiles) t.classList.toggle("on", on.has(k));
      const mine = l.filter((x) => on.has(x.rel)), b = mine.reduce((s, x) => s + x.bytes, 0);
      put(p.foot, ...(mine.length ? [h("b", `${plural(mine.length, "photo choisie", "photos choisies")} · ${fmtSize(b)}`), h("button.linkish", { onclick: () => { on.clear(); paint(); } }, "Tout décocher"), h("div.grow"),
        h("button.danger.dk-cta", { title: "Suppr. Vous pourrez encore les remettre.", onclick: () => void part() }, `Enlever (${fmtSize(b)})`)]
        : [h("button", { onclick: () => void reveal(abs(r.rel)) }, "Montrer le dossier"), h("span.small.muted", l.length ? "Cliquez sur les photos à enlever." : ""), h("div.grow"),
          free(r) ? h("button", { onclick: () => { p.close(); keep(r, true); } }, "✓ Je garde") : null,
          free(r) ? h("button.danger", { onclick: () => { p.close(); pick(r, true); } }, "Tout choisir pour enlever") : h("button", { onclick: () => p.close() }, "Fermer")]));
    };
    const toggle = (i: number, range = false) => {
      const x = l[i], to = !on.has(x.rel);
      if (x.lock) return void toast(`Gardé : ${x.lock.toLowerCase()}`);
      for (let k = range ? Math.min(from, i) : i; k <= (range ? Math.max(from, i) : i); k++) if (!l[k].lock) { if (to || range) on.add(l[k].rel); else on.delete(l[k].rel); }
      from = i; paint();
    };
    // Par paquets : un dossier de dix mille photos s'ouvre aussi vite qu'un petit.
    const next = () => {
      grid.append(...l.slice(shown, shown + 120).map((x) => {
        const at = () => l.indexOf(x);
        const t = h("div.mn-vig" + (x.lock ? ".lock" : ""), { title: last(x.rel), role: "checkbox", tabindex: "0", onclick: (e: MouseEvent) => toggle(at(), e.shiftKey), ondblclick: () => enlarge(at()) },
          h("img", { src: fileUrl("thumb", x.path), draggable: false, loading: "lazy", alt: "" }), h("i", "✓"), h("button", { title: "Voir en grand", "aria-label": "Voir en grand", onclick: (e: MouseEvent) => { e.stopPropagation(); enlarge(at()); } }, "⤢"));
        tiles.set(x.rel, t); return t;
      }));
      shown = Math.min(l.length, shown + 120);
      end.textContent = l.length < 2 ? "" : shown < l.length ? `${shown.toLocaleString("fr-FR")} sur ${l.length.toLocaleString("fr-FR")} : descendez pour voir la suite` : `Tout est là : ${l.length.toLocaleString("fr-FR")}`;
    };
    const more = new IntersectionObserver((es) => { if (shown < l.length && es.some((e) => e.isIntersecting)) { next(); paint(); more.unobserve(end); more.observe(end); } }, { rootMargin: "600px" });
    const fill = async () => {
      l = await call<Shot[]>("menage_photos", { root, item: { what: r.what === "file" ? "dir" : r.what, rel: r.what === "file" ? up(r.rel) : r.rel } }).catch(() => []);
      if (r.what === "file") l = l.filter((x) => x.rel === r.rel);
      const n = Math.max(shown, 120); shown = 0; tiles.clear();
      put(grid, l.length ? null : h("p.muted", "Ni photo ni vidéo dedans."));
      do next(); while (shown < Math.min(n, l.length));
      for (const k of [...on]) if (!l.some((x) => x.rel === k)) on.delete(k);
      paint(); more.unobserve(end); more.observe(end);
    };
    /** Le dossier a changé : la ligne, ses totaux et les photos sont relus. */
    const refresh = async () => { const now = [...view.rows, ...lists.old.rows, ...lists.big.rows].find((x) => keyOf(x) === keyOf(r)); if (now) Object.assign(r, now); head.textContent = about(r); const y = p.body.scrollTop; await fill(); p.body.scrollTop = y; };
    async function part() {
      const go = l.filter((x) => on.has(x.rel)); if (!go.length || busy) return;
      const was = cote.files;
      await remove(go.map((x) => ({ what: "file", rel: x.rel, bytes: x.bytes, files: 1, photos: 1, newest: 0, kinds: [0, 0, 0, 0], lock: null, open: null, safe: null, note: null, dirs: 0, samples: [] })));
      if (!p.el.isConnected) return;
      await refresh();
      const n = cote.files - was, left = go.filter((x) => l.some((y) => y.rel === x.rel)).length;
      if (left) toast(`${plural(left, "photo est restée", "photos sont restées")} en place : ouvertes ailleurs, ou changées depuis l'analyse.`, "err", 7000);
      else if (n > 0) toast(`${plural(go.length, "photo enlevée", "photos enlevées")}. Ctrl ou Cmd + Z pour remettre.`, "ok", 5000);
    }
    function keysIn(e: KeyboardEvent) {
      if (big || busy || [...document.querySelectorAll(".backdrop")].pop()?.contains(p.el) === false) return;
      const stop = () => { e.preventDefault(); e.stopPropagation(); }, cmd = e.metaKey || e.ctrlKey;
      if (cmd && e.key.toLowerCase() === "a") { stop(); l.forEach((x) => { if (!x.lock) on.add(x.rel); }); paint(); }
      else if (cmd && e.key.toLowerCase() === "z") { stop(); void undo().then(() => { if (p.el.isConnected) void refresh(); }); }
      else if (e.key === "Delete" || e.key === "Backspace") { stop(); if (on.size) void part(); else toast("Cliquez d'abord sur les photos à enlever."); }
    }
    window.addEventListener("keydown", keysIn, true);

    /** Une photo en grand ; les flèches passent à la suivante. */
    function enlarge(i: number) {
      big = true;
      const stage = h("div.mn-loupe-img"), say = h("span"), tick = h("button.small", { onclick: () => { toggle(i); show(); } });
      const show = () => { const x = l[i]; say.textContent = `${i + 1} sur ${l.length} · ${last(x.rel)}`; tick.textContent = x.lock ? "Gardée" : on.has(x.rel) ? "✓ Choisie pour partir" : "Choisir pour enlever"; tick.classList.toggle("danger", on.has(x.rel)); prev.disabled = i === 0; suiv.disabled = i === l.length - 1; };
      const go = (d: number) => {
        const n = i + d; if (n < 0 || n >= l.length) return;
        i = n; const x = l[i].path, film = /\.(mp4|mov|m4v|mxf|avi|mts|m2ts|mkv|webm)$/i.test(x);
        put(stage, film ? h("video", { src: fileUrl("media", x), controls: true, poster: fileUrl("thumb", x) }) : h("img", { src: fileUrl("preview", x), draggable: false, alt: "" }));
        show();
      };
      const prev = h("button.mn-fl", { title: "Photo d'avant (←)", onclick: () => go(-1) }, "‹") as HTMLButtonElement, suiv = h("button.mn-fl", { title: "Photo suivante (→)", onclick: () => go(1) }, "›") as HTMLButtonElement;
      const close = () => { box.remove(); window.removeEventListener("keydown", keysBig, true); big = false; tiles.get(l[i].rel)?.scrollIntoView({ block: "nearest" }); };
      const keysBig = (e: KeyboardEvent) => {
        const f = ({ ArrowRight: () => go(1), ArrowDown: () => go(1), ArrowLeft: () => go(-1), ArrowUp: () => go(-1), Escape: close, " ": () => { toggle(i); show(); }, Delete: () => { toggle(i); show(); }, Backspace: () => { toggle(i); show(); } } as Record<string, () => void>)[e.key];
        e.stopPropagation(); if (f) { e.preventDefault(); f(); }
      };
      let wheel = 0;
      const box = h("div.mn-loupe", { onclick: (e: MouseEvent) => { if (e.target === box || e.target === stage) close(); }, onwheel: (e: WheelEvent) => { const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY; if (Date.now() - wheel > 180 && Math.abs(d) > 8) { wheel = Date.now(); go(Math.sign(d)); } } },
        prev, stage, suiv, h("div.mn-loupe-bas", say, tick, h("button.small", { onclick: close }, "Fermer")));
      window.addEventListener("keydown", keysBig, true);
      document.body.append(box); go(0);
    }

    paint(); await fill();
    if (r.photos < 3 || r.what === "file") return;
    const find = () => { put(heads, h("span.small.muted", "Je cherche les visages…")); void facesOf(root, r, () => !closed).then((f) => put(heads, ...faceRow(f, r.rel)), (e) => put(heads, h("span.small.muted", String(e)))); };
    if (settings.recognize) find(); else put(heads, h("button", { onclick: () => { turnOn(); find(); } }, "Voir les visages"));
  }
  const turnOn = () => { settings.recognize = true; saveSettings(); draw(); };

  function about(r: Row): string {
    const k = r.kinds, top = k.indexOf(Math.max(...k)), part = r.bytes ? k[top] / r.bytes : 0;
    return [r.what === "file" ? null : r.photos ? plural(r.photos, r.what === "raws" ? "RAW" : "photo", r.what === "raws" ? "RAW" : undefined) : plural(r.files, "fichier"),
      r.what === "dir" && part > .6 ? ["surtout des RAW", "surtout des images", "surtout des vidéos", null][top] : null,
      r.newest ? since(r.newest) : "date inconnue", r.note].filter(Boolean).join(" · ");
  }

  function rowEl(r: Row, where: boolean): HTMLElement {
    const k = keyOf(r), isKept = kept.has(k), covered = inside(r), ok = free(r);
    const title = r.what === "raws" ? `Les ${r.files} RAW de « ${last(r.rel) || name} »` : r.what === "ici" ? `${plural(r.files, "photo ou vidéo posée", "photos et vidéos posées")} ici` : last(r.rel);
    const into = r.what === "ici" || (r.what === "dir" && !r.safe) ? () => void ouvrir(r) : null;
    return h("div.mn-row" + (picked.has(k) || covered ? ".on" : "") + (isKept ? ".kept" : ""), { oncontextmenu: (e: MouseEvent) => menu(e, r) },
      ok ? h("input", { type: "checkbox", checked: picked.has(k) || covered, disabled: covered, "aria-label": `Choisir ${title}`, onchange: (e: Event) => pick(r, (e.target as HTMLInputElement).checked) }) : h("span.mn-lock", { title: r.lock ?? r.open ?? "Vous le gardez" }, r.open && !r.lock ? "›" : "✓"),
      h("button.mn-pics" + (r.samples.length ? "" : ".none"), { title: "Voir ce qu'il y a dedans", onclick: () => void peek(r) }, ...(r.samples.length ? r.samples.slice(0, 4).map((x) => h("img", { src: fileUrl("thumb", x), draggable: false, loading: "lazy" })) : [r.what === "file" ? "🗎" : "🗀"])),
      h("div.mn-txt",
        h("div.dk-ellip", { title: abs(r.rel) }, into ? h("button.linkish.mn-name", { onclick: into }, title) : h("b", title)),
        where && up(r.rel) ? h("div.small.muted.dk-ellip", "dans " + up(r.rel)) : null,
        h("div.small.muted", r.safe ?? about(r)),
        r.lock ? h("div.small.dd-keep", "Gardé : " + r.lock.toLowerCase()) : r.open ? h("div.small.accent", r.open) : null),
      who(r),
      h("b.mn-size", fmtSize(r.bytes)),
      ok || (r.bruts && !isKept) ? h("span.mn-acts", r.bruts && !isKept ? h("button.small", { title: `${plural(r.bruts.raws, "RAW", "RAW")}, ${fmtSize(r.bruts.bytes)}. Les TIF et les JPEG restent. Vous pourrez annuler.`, onclick: () => void dropRaws(r) }, "Supprimer les RAW, garder les TIF") : null,
        ok ? h("button.small", { title: "Ne plus le proposer", onclick: () => keep(r, true) }, "Garder") : null, ok ? h("button.small.rouge", { title: "L'enlever maintenant (vous pourrez annuler)", onclick: () => void remove([r]) }, "Enlever") : null) : isKept ? h("button.small", { onclick: () => keep(r, false) }, "Ne plus garder") : h("span.mn-vide"));
  }

  /** Clic droit, sur une ligne ou une bulle. */
  function menu(e: MouseEvent, r: Row) {
    const win = navigator.userAgent.includes("Windows"), ok = free(r), on = picked.has(keyOf(r));
    contextMenu(e, [
      ...(r.what === "dir" && !r.safe ? [{ label: "Ouvrir", action: () => void ouvrir(r) }] : []),
      { label: "Voir ce qu'il y a dedans", action: () => void peek(r) },
      { label: win ? "Montrer dans l'Explorateur" : "Montrer dans le Finder", action: () => void reveal(abs(r.rel)) },
      ...(r.what === "file" ? [] : [{ label: "Ouvrir dans Trier", action: () => { m.close(); window.dispatchEvent(new CustomEvent("planche:open", { detail: abs(r.rel) })); } }]),
      { label: "Copier l'adresse du dossier", action: () => void navigator.clipboard.writeText(abs(r.rel)).then(() => toast("Adresse copiée", "ok")) }, "-",
      ...(r.bruts && !kept.has(keyOf(r)) ? [{ label: "Supprimer les RAW, garder les TIF", action: () => void dropRaws(r) }] : []),
      ...(ok ? [{ label: on ? "Décocher" : "Cocher", action: () => pick(r, !on) }, { label: "Je garde", action: () => keep(r, true) }, { label: "Enlever", key: "Suppr", danger: true, action: () => void remove([r]) }]
        : [{ label: r.lock ? `Gardé : ${r.lock.toLowerCase()}` : r.open ? "Ouvrez-le pour choisir dedans" : "Ne plus garder", disabled: !!(r.lock || r.open), action: () => keep(r, false) }]),
    ]);
  }

  /** Un cercle par dossier. Les fichiers posés là tiennent dans un seul cercle, qui les ouvre tous. */
  function bubbles(): HTMLElement {
    const big = view.rows.filter((r) => r.what === "dir").slice(0, 15), rest = view.bytes - view.loose - big.reduce((s, r) => s + r.bytes, 0);
    const all: [Row | null, number][] = big.filter((r) => r.bytes).map((r) => [r, r.bytes]);
    const ici = view.rows.find((r) => r.what === "ici") ?? view.rows.find((r) => r.what === "raws") ?? view.rows.find((r) => r.what === "file");
    if (ici && view.loose) all.push([{ ...ici, what: "ici", rel: view.rel }, view.loose]);
    if (rest > view.bytes * .004) all.push([null, rest]);
    all.sort((a, b) => b[1] - a[1]);
    const max = Math.sqrt(all[0]?.[1] ?? 1);
    const c = pack(all.map(([, b]) => Math.max(.1, Math.sqrt(b) / max) * 100 + 2));
    const x0 = Math.min(...c.map((b) => b.x - b.r)), x1 = Math.max(...c.map((b) => b.x + b.r)), y0 = Math.min(...c.map((b) => b.y - b.r)), y1 = Math.max(...c.map((b) => b.y + b.r));
    const s = Math.max(x1 - x0, y1 - y0, 1), box = h("div.mn-map");
    const now = Date.now();
    c.forEach((b, i) => {
      const r = all[i][0], d = ((b.r - 2) * 2 / s) * 100;
      const tone = !r ? ".autres" : picked.has(keyOf(r)) || inside(r) ? ".part" : r.lock || kept.has(keyOf(r)) ? ".garde" : r.safe ? ".cache" : r.newest && now - r.newest > YEAR ? ".vieux" : "";
      const label = !r ? "Le reste" : r.what === "ici" ? "Fichiers posés ici" : last(r.rel);
      const el = h("button.mn-bub" + tone, { oncontextmenu: (e: MouseEvent) => { if (r) menu(e, r); else e.preventDefault(); }, title: `${label} · ${fmtSize(all[i][1])}`, onclick: () => { if (r) { son("bulle"); void ouvrir(r); } } },
        d > 11 ? h("b", label) : null, d > 15 ? h("span", fmtSize(all[i][1])) : null);
      // Une petite disposition (un ou deux cercles) reste centrée dans le carré.
      Object.assign(el.style, { left: `${50 + ((b.x - (x0 + x1) / 2) / s) * 100}%`, top: `${50 + ((b.y - (y0 + y1) / 2) / s) * 100}%`, width: `${d}%`, height: `${d}%`, fontSize: `${Math.max(10, Math.min(17, d / 2.4))}px` });
      el.style.setProperty("--i", String(i));
      box.append(el);
    });
    return box;
  }

  const hidden = (l: Row[]) => l.filter((r) => kept.has(keyOf(r)));
  function listEl(l: List, empty: string): HTMLElement {
    const mine = hidden(l.rows), rows = showKept ? l.rows : l.rows.filter((r) => !kept.has(keyOf(r)));
    const can = rows.filter(free), full = can.length > 0 && can.every((r) => picked.has(keyOf(r)) || inside(r));
    return h("div",
      can.length > 1 || mine.length ? h("div.row.mn-all", can.length > 1 ? h("button.small", { onclick: () => { for (const r of can) if (full) picked.delete(keyOf(r)); else picked.set(keyOf(r), r); draw(); } }, full ? "Tout décocher" : "Tout cocher") : null,
        mine.length ? h("button.small", { onclick: () => { showKept = !showKept; draw(); } }, showKept ? "Cacher ce que je garde" : `Voir ce que je garde (${mine.length})`) : null) : null,
      rows.length ? h("div.mn-list", ...rows.map((r) => rowEl(r, true))) : h("div.card.soft", empty),
      l.total > l.rows.length ? h("p.small.muted", `… et ${plural(l.total - l.rows.length, "autre, plus petit", "autres, plus petits")}.`) : null);
  }

  function draw() {
    const at = main.scrollTop;
    seen.disconnect();
    const t = (id: Tab, label: string, l?: List) => h("button" + (tab === id ? ".on" : ""), { onclick: () => { tab = id; draw(); main.scrollTop = 0; } }, h("b", label), h("span.small.muted", l ? (l.total ? `${l.total.toLocaleString("fr-FR")} · ${fmtSize(l.bytes)}` : "rien") : `${fmtSize(rep.bytes)}${rep.free !== null ? `, ${fmtSize(rep.free)} libres` : ""}`));
    put(tabs, t("carte", "Vue d'ensemble"), t("old", "Oubliés", lists.old), t("big", "Gros fichiers", lists.big), t("safe", "Sans risque", lists.safe),
      vol && !vol.isCard ? h("button", { onclick: () => { m.close(); openDedupe(root); } }, h("b", "Doublons"), h("span.small.muted", "les chercher")) : null);
    const ask = settings.recognize ? null : h("div.card.soft.mn-ask", h("span.grow", "Je peux montrer les visages les plus vus dans chaque dossier : pour un mariage, ce sont les mariés. Tout reste sur cet ordinateur ; 53 Mo à télécharger la première fois."), h("button.primary", { onclick: turnOn }, "Montrer les visages"));
    if (tab === "carte") {
      const parts = view.rel ? view.rel.split("/") : [];
      put(main, coteEl(), ask, h("div.mn-crumbs", view.rel ? h("button.small", { title: "Dossier d'avant (flèche gauche)", onclick: () => void enter(up(view.rel)) }, "← Retour") : null, h("button.linkish", { onclick: () => void enter("") }, name), ...parts.flatMap((p, i) => [h("span.muted", "›"), h("button.linkish", { onclick: () => void enter(parts.slice(0, i + 1).join("/")) }, p)]), h("span.grow"), h("span.muted", fmtSize(view.bytes))),
        view.rows.length ? h("div.mn-cols", h("div", bubbles(), h("div.mn-leg.small", ...([["part", "à supprimer"], ["garde", "gardé"], ["vieux", "plus d'un an"], ["", "récent"], ["cache", "sans risque"]] as const).map(([c, n]) => h("span", h("i" + (c ? "." + c : "")), n)))),
          h("div.mn-list", ...view.rows.map((r) => rowEl(r, false)), view.more ? h("p.small.muted", `… et ${plural(view.more, "autre, plus petit", "autres, plus petits")} (${fmtSize(view.moreBytes)}).`) : null)) : h("div.card.soft", "Ce dossier est vide."));
    } else if (tab === "old") {
      put(main, coteEl(), ask, h("div.row", h("span", "Plus touchés depuis"), h("select", { onchange: async (e: Event) => { months = +(e.target as HTMLSelectElement).value; lists = await call<Lists>("menage_lists", { root, months }); draw(); } },
        ...([[6, "6 mois"], [12, "1 an"], [24, "2 ans"], [36, "3 ans"]] as const).map(([v, n]) => h("option", { value: String(v), selected: v === months }, n)))), listEl(lists.old, "Rien d'oublié ici."));
    } else if (tab === "big") put(main, coteEl(), ask, h("p.muted", "Les fichiers de plus de 300 Mo, du plus gros au plus petit."), listEl(lists.big, "Aucun gros fichier."));
    else put(main, coteEl(), h("p.muted", "Des aperçus et des caches que vos logiciels refont tout seuls, et des téléchargements jamais finis. Fermez d'abord Capture One, Lightroom, DaVinci et Premiere."), listEl(lists.safe, "Rien à nettoyer ici."));
    main.scrollTop = at;
    foot();
  }

  // ----- 3. Enlever, remettre, supprimer pour de bon -----
  /** Ce qui est de côté, pas encore supprimé : toujours sous les yeux, avec ses deux boutons. */
  function coteEl(): HTMLElement | null {
    const loin = autres.map((x) => h("div.card.soft.row", h("span.grow", `${fmtSize(x.bytes)} enlevés dans « ${last(x.root.replace(/[\\/]$/, "").replace(/\\/g, "/"))} », pas encore supprimés.`), h("button.small", { title: x.root, onclick: () => { m.close(); if (closed) show(x.root); } }, "Y aller")));
    const ici = coteIci(); return loin.length ? h("div", ici, ...loin) : ici;
  }
  function coteIci(): HTMLElement | null {
    if (!cote.files) return bravo;
    return h("div.card.soft.mn-fin.mn-cote", bravo ?? h("div", h("b", `${fmtSize(cote.bytes)} enlevés, pas encore supprimés`)),
      h("div.small.muted", "Tant que ce n'est pas supprimé pour de bon, la place n'est pas libérée et vous pouvez tout remettre."),
      h("div.row.mn-deux", h("button.big2", { title: "Cmd ou Ctrl + Z", onclick: () => void undo() }, cote.times > 1 ? "↶ Remettre le dernier" : "↶ Remettre"), h("button.danger.big2", { onclick: () => void empty() }, `Supprimer pour de bon (${fmtSize(cote.bytes)})`)));
  }
  const skips = (l: Trashed["skipped"]) => l.length ? h("div.mn-rate", h("b", `${plural(l.length, "élément est resté", "éléments sont restés")} en place`), ...l.slice(0, 20).map((s) => h("div.small", h("b", last(s.path.replace(/\\/g, "/"))), " : ", s.reason))) : null;
  const compte = (bytes: number) => {
    const el = h("strong.mn-gros", fmtSize(0)), t0 = performance.now();
    const pas = (t: number) => { const k = Math.max(0, Math.min(1, (t - t0) / 1100)); el.textContent = fmtSize(bytes * (1 - (1 - k) ** 3)); if (k < 1) requestAnimationFrame(pas); };
    requestAnimationFrame(pas); return el;
  };
  /** Relit la carte après un changement, sans perdre le dossier ouvert. */
  async function again(scan: boolean) {
    window.dispatchEvent(new Event("planche:fs-changed"));
    if (scan) rep = await work<Report>("Je remets la carte à jour…", "Rien n'est modifié.", "menage_scan", {}, (n) => `${n.toLocaleString("fr-FR")} dossiers lus…`);
    // Le dossier ouvert a pu partir : on remonte jusqu'à un dossier qui existe.
    let rel = view.rel;
    for (;;) { try { view = await call<View>("menage_dir", { root, rel }); break; } catch (e) { if (!rel) throw e; rel = up(rel); } }
    [lists] = await Promise.all([call<Lists>("menage_lists", { root, months }), readCote()]);
    put(m.body, tabs, main);
    put(m.foot, sum, h("div.grow"), h("button", { onclick: () => m.close() }, "Fermer"), go);
    draw(); main.scrollTop = 0;
  }
  function failed(e: unknown) {
    window.dispatchEvent(new Event("planche:fs-changed"));
    put(m.body, h("div.card.err", String(e)));
    put(m.foot, h("button", { onclick: () => m.close() }, "Fermer"), h("button.primary", { onclick: () => void look() }, "Relancer l'analyse"));
  }

  const remove = (l: Row[]) => seul(async () => {
    if (!l.length) return;
    put(sum, h("span", "Je vérifie…"));
    const bytes = l.reduce((s, r) => s + r.bytes, 0);
    // Des photos finies mêlées aux photos brutes, hors d'un dossier de retouches : on le dit avant. Sinon pas de question : ça s'annule.
    let finished = 0, unsure = 0;
    for (const r of l.filter((x) => x.what === "dir" && !x.safe)) await api.exportsInside(abs(r.rel)).then((x) => { finished += x.files; }, () => { unsure++; });
    const open = l.filter((r) => r.note === "Projet pas marqué livré").length;
    const warn = [finished ? `${plural(finished, "photo retouchée ou vidéo finie est", "photos retouchées ou vidéos finies sont")} dedans, sans copie dans votre dossier de retouches.` : "",
      unsure ? `Je n'ai pas pu vérifier s'il reste des retouches dans ${plural(unsure, "dossier")}.` : "", open ? `${plural(open, "projet n'est pas marqué livré", "projets ne sont pas marqués livrés")}.` : ""].filter(Boolean);
    if (warn.length && !(await confirmBox("Attention", `${warn.join(" ")} Vous pourrez encore remettre ces ${fmtSize(bytes)} tant que vous ne les supprimez pas pour de bon.`, "Enlever quand même", true))) return foot();
    try {
      const r = await work<Trashed>("J'enlève…", "Chaque élément est relu avant de partir.", "menage_trash", { items: l.map((x) => ({ what: x.what, rel: x.rel })) }, (d, n) => `${d} sur ${n}. Chaque élément est relu avant de partir.`);
      for (const i of r.done) picked.delete(keyOf(l[i]));
      for (const x of [...picked.values()]) if (l.some((y, i) => r.done.includes(i) && y.what === "dir" && x.rel.startsWith(y.rel + "/"))) picked.delete(keyOf(x));
      rep = { ...rep, bytes: rep.bytes - r.bytes };
      if (r.files) son("fini");
      bravo = h("div", r.bytes ? compte(r.bytes) : null, h("b", r.cancelled ? "Arrêté." : r.done.length || r.files ? "✓ Enlevé" : "Rien n'est parti."), skips(r.skipped));
      // Un élément parti seulement en partie : la carte est relue.
      await again(r.files > 0 && r.skipped.length > 0);
    } catch (e) { failed(e); }
  });

  /** Le shooting est fini : tous ses RAW partent (même convertis en TIF), ses TIF et ses JPEG restent. */
  async function dropRaws(r: Row) {
    const b = r.bruts!, raws = plural(b.raws, "RAW", "RAW");
    if (!b.tifs && !(await confirmBox("Il n'y a aucun TIF dans ce shooting", `Les ${raws} de « ${last(r.rel)} » n'ont pas été convertis en TIF. Si vous les supprimez, il ne restera pas de fichier natif, seulement les JPEG s'il y en a.`, "Supprimer les RAW quand même", true))) return;
    await remove([{ ...r, what: "bruts", bytes: b.bytes, files: b.raws }]);
  }

  const undo = () => seul(async () => {
    if (!cote.times) return void toast("Rien à annuler.");
    try {
      const r = await call<Trashed>("menage_undo", { root });
      son("bulle"); bravo = r.skipped.length ? h("div", skips(r.skipped)) : null;
      await again(true);
      if (r.done.length) toast(`${fmtSize(r.bytes)} remis à leur place`, "ok", 4000);
    } catch (e) { failed(e); }
  });

  const empty = () => seul(async () => {
    if (!(await confirmBox("Supprimer pour de bon ?", `${plural(cote.files, "fichier")}, ${fmtSize(cote.bytes)}. Après, plus personne ne peut les récupérer.`, "Supprimer pour de bon", true))) return;
    try {
      const r = await work<Kept>("Je supprime pour de bon…", "La place se libère.", "menage_empty", {}, (d, n) => `${d.toLocaleString("fr-FR")} fichiers sur ${n.toLocaleString("fr-FR")}`);
      if (rep.free !== null) rep = { ...rep, free: rep.free + r.bytes };
      son("fini");
      bravo = h("div.card.soft.mn-fin.bravo", compte(r.bytes), h("b", r.cancelled ? "Arrêté. Le reste est encore de côté." : r.left ? `Libérés. Une partie a été refusée : ${r.left}` : "✓ Libérés sur ce disque"));
      await again(false);
    } catch (e) { failed(e); }
  });
  go.onclick = () => void remove(chosen());

  void look();
}

// ---------- démonstration (navigateur seul) ----------

const GO = 1e9, demoGone = new Set<string>(), demoTimes: string[][] = [];
// chemin, Go, photos, années, genre (0 RAW, 1 image, 2 vidéo, 3 autre), gardé, ouvrir, sans risque, note
const DEMO: [string, number, number, number, number, string?, string?, string?, string?][] = [
  ["PHOTOS", 612, 21400, .1, 0, , "Grand dossier de rangement : ouvrez-le pour choisir dedans"], ["WEDDING", 388, 9800, 1.4, 0], ["VIDEOS", 274, 0, .2, 2, , "Grand dossier de rangement : ouvrez-le pour choisir dedans"],
  ["PHOTOS RETOUCHEES", 96, 6200, .1, 1, "Retouches ou livraison"], ["Sauvegarde 2022", 141, 4100, 3.6, 0], ["Lightroom", 62, 0, 2.2, 3, , "Un catalogue ou une application est dedans : ouvrez-le"], ["Vrac", 47, 320, 1.2, 3], ["Logiciels", 18, 0, 2.8, 3],
  ["WEDDING/Mariage Sarah et Koné", 128, 3100, 2.3, 0, , , , "Projet livré"], ["WEDDING/Mariage Aïcha et Yao", 117, 2900, 1.6, 0, , , , "Projet livré"], ["WEDDING/Mariage Grâce et Serge", 143, 3800, .3, 0, , , , "Projet pas marqué livré"],
  ["Sauvegarde 2022/Shooting Awa", 58, 1600, 3.9, 0], ["Sauvegarde 2022/Défilé Plateau", 83, 2500, 3.6, 0],
  ["Vrac/interview-brute.mov", 31, 0, 1.9, 2], ["Vrac/Captures", 4, 320, 1.2, 1], ["Vrac/installeur-capture-one.dmg", 1.2, 0, 2.1, 3], ["Lightroom/Previews.lrdata", 54, 0, 2.2, 3, , , "Aperçus de Lightroom, refaits tout seuls"], ["Lightroom/Studio.lrcat", 3, 0, 2.2, 3, "Catalogue ou séance d'un logiciel"],
  ["CLIENTS", 210, 5200, .1, 0, , "Grand dossier de rangement : ouvrez-le pour choisir dedans"], ["CLIENTS/Awa", 84, 2100, .1, 0, , "Grand dossier de rangement : ouvrez-le pour choisir dedans"], ["CLIENTS/Awa/PHOTOS", 84, 2100, .1, 0, , "Grand dossier de rangement : ouvrez-le pour choisir dedans"],
  ["CLIENTS/Awa/PHOTOS/Shooting 1", 52, 1300, 1.2, 0, , , , "Projet livré"], ["CLIENTS/Awa/PHOTOS/Shooting 2", 32, 800, .1, 0], ["CLIENTS/Awa/PHOTOS/Shooting 1/RAW", 44, 1100, 1.2, 0], ["CLIENTS/Awa/PHOTOS/Shooting 1/TIF", 7, 24, 1.2, 1, "Retouches ou livraison"], ["CLIENTS/Awa/PHOTOS/Shooting 1/JPEG", 1, 176, 1.2, 1, "Retouches ou livraison"],
  ["VIDEOS/CLIENTS", 274, 0, .2, 2, , "Grand dossier de rangement : ouvrez-le pour choisir dedans"], ["VIDEOS/CLIENTS/clip-final-prores.mov", 88, 0, .9, 2],
];
/** Têtes dessinées, pour la démonstration. */
function demoFaces(rel: string): PersonCard[] {
  let n = [...rel].reduce((x, c) => (x * 31 + c.charCodeAt(0)) >>> 0, 7);
  return Array.from({ length: wedding(rel) ? 2 : 1 + (n % 3) }, (_, i) => {
    n = (n * 1103515245 + 12345) >>> 0;
    const skin = ["#8d5a3c", "#6f4630", "#a9714b", "#5a3825"][n % 4], veil = wedding(rel) && !i, hue = (n >> 4) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="hsl(${hue},30%,72%)"/>${veil ? '<path d="M14 80Q12 14 40 12Q68 14 66 80Z" fill="#fff" opacity=".9"/>' : ""}<path d="M12 84Q14 58 40 58Q66 58 68 84Z" fill="${veil ? "#fdfdfd" : `hsl(${hue},35%,26%)`}"/><path d="M22 36Q20 14 40 14Q60 14 58 36Z" fill="#1d1512"/><ellipse cx="40" cy="39" rx="16" ry="20" fill="${skin}"/><path d="M24 34Q28 21 40 21Q52 21 56 34Q48 27 40 27Q32 27 24 34Z" fill="#1d1512"/><circle cx="34" cy="38" r="1.8"/><circle cx="46" cy="38" r="1.8"/><path d="M34 48Q40 53 46 48" stroke="#2b1710" stroke-width="2" fill="none"/></svg>`;
    return { id: rel + i, name: null, count: 24 - i * 5, face: "data:image/svg+xml;utf8," + encodeURIComponent(svg), cover: "" };
  });
}
async function demo(cmd: string, a: Record<string, unknown>): Promise<unknown> {
  await new Promise((r) => setTimeout(r, cmd === "menage_scan" ? 500 : 30));
  const live = DEMO.filter((d) => ![...demoGone].some((g) => d[0] === g || d[0].startsWith(g + "/")));
  const less = (p: string) => DEMO.filter((d) => demoGone.has(d[0]) && d[0].startsWith(p + "/")).reduce((s, d) => s + d[1], 0);
  const row = ([rel, go, photos, y, k, lock, open, safe, note]: (typeof DEMO)[0]): Row => ({ what: /\.(mov|dmg|lrcat)$/.test(rel) ? "file" : "dir", rel, bytes: (go - less(rel)) * GO, files: photos || 12, photos, newest: Date.now() - y * YEAR, kinds: [0, 1, 2, 3].map((i) => (i === k ? go * GO * .9 : 0)), lock: lock ?? null, open: open ?? null, safe: safe ?? null, note: note ?? null, bruts: /Shooting \d+$/.test(rel) && !demoGone.has(rel + "/RAW") ? { raws: photos, bytes: go * GO * .84, tifs: rel.endsWith("1") ? 24 : 0 } : null, dirs: DEMO.filter((d) => up(d[0]) === rel && !/\.\w+$/.test(d[0])).length, samples: photos ? [1, 2, 3, 4].map((i) => `/demo/${rel}/IMG_${i}.NEF`) : k === 2 ? [`/demo/${rel}`] : [] });
  const list = (f: (r: Row) => boolean): List => { const rows = live.map(row).filter(f).sort((x, y) => y.bytes - x.bytes); return { rows, total: rows.length, bytes: rows.reduce((s, r) => s + r.bytes, 0) }; };
  switch (cmd) {
    case "menage_scan": return { bytes: 1638 * GO, files: 48210, free: 92 * GO };
    case "menage_dir": { const rows = list((r) => up(r.rel) === a.rel).rows, bytes = rows.reduce((s, r) => s + r.bytes, 0); return { rel: a.rel, bytes, files: 1, rows, loose: rows.filter((r) => r.what !== "dir").reduce((s, r) => s + r.bytes, 0), more: 0, moreBytes: 0 }; }
    case "menage_lists": { const old = Date.now() - ((a.months as number) / 12) * YEAR; return { old: list((r) => !r.lock && !r.open && !r.safe && r.newest < old && (r.rel.includes("/") || r.rel === "Logiciels")), big: list((r) => r.what === "file" && !r.lock), safe: list((r) => !!r.safe) }; }
    case "menage_photos": return Array.from({ length: 500 }, (_, i) => `${(a.item as Row).rel}/IMG_${i}.NEF`).filter((rel) => !demoGone.has(rel)).map((rel) => ({ path: "/demo/" + rel, rel, bytes: 3e7, lock: null }));
    case "menage_samples": return Array.from({ length: 40 }, (_, i) => `/demo/${(a.item as Row).rel}/IMG_${i}.NEF`);
    case "menage_kept": { const l = demoTimes.flat(); return { files: l.length * 120, bytes: DEMO.filter((d) => l.includes(d[0])).reduce((x, d) => x + d[1], 0) * GO, times: demoTimes.length, left: null }; }
    case "menage_undo": { const l = demoTimes.pop() ?? []; l.forEach((x) => demoGone.delete(x)); return { done: l.map((_, i) => i), files: l.length, bytes: DEMO.filter((d) => l.includes(d[0])).reduce((x, d) => x + d[1], 0) * GO, skipped: [], cancelled: false }; }
    case "menage_empty": { const k = await demo("menage_kept", a); demoTimes.length = 0; return k; }
    case "menage_trash": { const it = (a.items as Row[]).map((x) => (x.what === "bruts" ? { ...x, rel: x.rel + "/RAW" } : x)); demoTimes.push(it.map((x) => x.rel)); it.forEach((x) => demoGone.add(x.rel)); return { done: it.map((_, i) => i), files: it.length, bytes: DEMO.filter((d) => it.some((x) => x.rel === d[0])).reduce((s, d) => s + d[1], 0) * GO, skipped: [], cancelled: false }; }
  }
  return null;
}
