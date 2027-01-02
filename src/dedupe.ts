// « Supprimer les doublons » : on cherche sur un disque les dossiers identiques et les photos
// ou vidéos présentes en plusieurs exemplaires, on montre la liste, puis on met les exemplaires
// en trop à la corbeille. Rien n'est supprimé avant le clic ; chaque fichier est comparé octet
// par octet avec l'exemplaire gardé juste avant de partir. Claude n'est pas appelé : c'est gratuit.
import { isTauri, listen } from "./api";
import { noteCote } from "./jobs";
import { app, confirmBox, fmtSize, h, modal, plural, progressBar, toast } from "./ui";

export interface DdFolder { id: number; keep: string; remove: string[]; files: number; bytes: number }
export interface DdBatch { id: number; dir: string; keepDir: string; files: number; bytes: number; samples: string[] }
export interface DdReport {
  root: string; scannedFiles: number; scannedBytes: number;
  folders: DdFolder[]; batches: DdBatch[]; foldersTotal: number; batchesTotal: number;
  files: number; bytes: number; protected: number; warnings: string[]; ms: number;
}
export interface DdSkip { path: string; reason: string }
export interface DdApply { folders: number; files: number; bytes: number; emptied: number; skipped: DdSkip[]; skippedCount: number; cancelled: boolean }
interface DdProgress { job: string; phase: string; done: number; total: number; current: string }

const fmtN = (n: number) => n.toLocaleString("fr-FR");
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const relOf = (root: string, p: string) => (p === root ? "(racine du disque)" : p.startsWith(root) ? p.slice(root.length).replace(/^[\\/]/, "") : p);
const fsChanged = () => window.dispatchEvent(new Event("planche:fs-changed"));
function put(el: Element, ...kids: (Node | string | null | undefined | false)[]) {
  el.replaceChildren(...kids.filter((k): k is Node | string => k !== null && k !== undefined && k !== false));
}
async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}
const stopped = (e: unknown) => /arrêt/i.test(String(e));

// ---------- démonstration (navigateur seul) ----------

const mockState = { cancel: false };
function mockReport(root: string): DdReport {
  const folders: DdFolder[] = [
    { id: 0, keep: `${root}/WEDDING/Kone & Sarah`, remove: [`${root}/WEDDING/Kone & Sarah copie`], files: 2100, bytes: 98.1e9 },
    { id: 1, keep: `${root}/PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre`, remove: [`${root}/Sauvegarde/Awa`, `${root}/Bureau/Awa (2)`], files: 412, bytes: 36.4e9 },
  ];
  const batches: DdBatch[] = [
    { id: 0, dir: `${root}/Sauvegarde iPhone/2024`, keepDir: `${root}/PHOTOS/PERSO/2024/Août/Vacances - 03 août`, files: 218, bytes: 4.6e9, samples: ["IMG_2210.JPG", "IMG_2211.JPG", "IMG_2212.MOV"] },
    { id: 1, dir: `${root}/Vrac`, keepDir: `${root}/Vrac`, files: 12, bytes: 0.5e9, samples: ["DSC_0412 copie.NEF", "DSC_0413 (2).NEF"] },
  ];
  return { root, scannedFiles: 48210, scannedBytes: 1.42e12, folders, batches, foldersTotal: 2, batchesTotal: 2, files: 2100 + 824 + 230, bytes: 139.6e9, protected: 3, warnings: [], ms: 4200 };
}
async function mockRun<T>(job: string, phase: string, onProg: (p: DdProgress) => void, result: () => T): Promise<T> {
  mockState.cancel = false;
  for (let i = 1; i <= 20; i++) {
    await new Promise((r) => setTimeout(r, 90));
    if (mockState.cancel) throw new Error("Arrêté.");
    onProg({ job, phase, done: i * 5, total: 100, current: `Dossier ${i}/IMG_${1000 + i}.NEF` });
  }
  return result();
}

// ---------- moteur ----------

const jobs = new Map<string, string>();
async function run<T>(root: string, cmd: string, args: Record<string, unknown>, onProg: (p: DdProgress) => void, demo: () => T): Promise<T> {
  const job = "dd-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  jobs.set(root, job);
  try {
    if (!isTauri) return await mockRun(job, cmd === "dedupe_scan" ? "comparaison" : "suppression", onProg, demo);
    const un = await listen<DdProgress>("dedupe-progress", (p) => { if (p.job === job) onProg(p); });
    try { return await invoke<T>(cmd, { root, job, ...args }); } finally { un(); }
  } finally { if (jobs.get(root) === job) jobs.delete(root); }
}
function cancel(root: string): void {
  if (!isTauri) { mockState.cancel = true; return; }
  const job = jobs.get(root);
  if (job) void invoke<void>("diskorg_cancel", { job });
}

// ---------- fenêtre ----------

const opened = new Set<string>();
export const dedupeOpen = (root?: string) => (root ? opened.has(root) : opened.size > 0);

/** Ouvre « Supprimer les doublons » pour un disque : la recherche démarre tout de suite (elle ne modifie rien). */
export function openDedupe(root: string): void {
  if (opened.has(root)) { toast("La recherche des doublons de ce disque est déjà ouverte."); return; }
  const vol = app.volumes.find((v) => v.path === root);
  if (vol?.isCard) { toast("C'est une carte mémoire : importez-la plutôt.", "err"); return; }
  opened.add(root);
  const drive = vol?.config?.name ?? vol?.name ?? base(root);
  let busy = false;

  const m = modal(`Supprimer les doublons · ${drive}`, { wide: true, onClose: () => opened.delete(root) });
  m.el.classList.add("dk-modal");
  const body = h("div.dk-body");
  m.body.append(body);
  // Pendant un travail, la fenêtre ne se ferme pas (Échap, clic à côté, ✕).
  const xBtn = m.el.querySelector(".modal-head button") as HTMLButtonElement | null;
  const backdrop = m.el.parentElement!;
  const guardKey = (e: KeyboardEvent) => { if (busy && e.key === "Escape") { e.stopPropagation(); toast("Travail en cours : arrêtez-le ou attendez la fin."); } };
  const guardMouse = (e: MouseEvent) => { if (busy && e.target === backdrop) e.stopPropagation(); };
  window.addEventListener("keydown", guardKey, true);
  document.body.addEventListener("mousedown", guardMouse, true);
  const close0 = m.close;
  m.close = () => { if (busy) return; window.removeEventListener("keydown", guardKey, true); document.body.removeEventListener("mousedown", guardMouse, true); close0(); };
  if (xBtn) xBtn.onclick = () => m.close();
  const setBusy = (b: boolean) => { busy = b; if (xBtn) xBtn.disabled = b; };
  const closeBtn = (label = "Fermer") => h("button", { onclick: () => m.close() }, label);
  const stat = (n: string, label: string, hint?: string) => h("div.dk-stat", h("div.dk-stat-n", n), h("div.small", label), hint ? h("div.small.muted", hint) : null);

  // ----- 1. Recherche -----
  async function search() {
    const prog = progressBar();
    const note = h("p.small.muted", "Lecture des dossiers… Sur un gros disque, cela peut prendre plusieurs minutes. Rien n'est modifié pendant la recherche.");
    put(body, h("div.card.dk-big", h("b", "Recherche des doublons…"), prog.el, note));
    const stop = h("button", { onclick: () => { stop.setAttribute("disabled", ""); cancel(root); } }, "Arrêter");
    put(m.foot, stop);
    setBusy(true);
    try {
      const rep = await run<DdReport>(root, "dedupe_scan", {}, (p) => {
        if (p.phase === "parcours") { prog.set(0, 0, p.current ? base(p.current) : undefined); note.textContent = `${fmtN(p.done)} dossiers lus… Rien n'est modifié pendant la recherche.`; }
        else { prog.set(p.done, p.total, p.current ? base(p.current) : undefined); note.textContent = "Comparaison du contenu des fichiers de même taille…"; }
      }, () => mockReport(root));
      setBusy(false);
      review(rep);
    } catch (e) {
      setBusy(false);
      put(body, h("div.card" + (stopped(e) ? ".soft" : ".err"), stopped(e) ? "Recherche arrêtée. Rien n'a été enlevé." : "La recherche a échoué : " + String(e)));
      put(m.foot, closeBtn(), h("button.primary", { onclick: () => void search() }, "Recommencer"));
    }
  }

  // ----- 2. Vérifier la liste -----
  function review(rep: DdReport) {
    if (!rep.foldersTotal && !rep.batchesTotal) {
      put(body, h("div.card.soft.dk-big", h("b", "✓ Aucun doublon à supprimer."),
        h("p.small.muted", { style: "margin:6px 0 0" }, `${fmtN(rep.scannedFiles)} fichiers comparés (${fmtSize(rep.scannedBytes)}).`,
          rep.protected ? ` ${plural(rep.protected, "photo")} en double ${rep.protected > 1 ? "sont laissées" : "est laissée"} en place : tous les exemplaires servent à Capture One ou Lightroom.` : "")));
      put(m.foot, closeBtn());
      return;
    }
    const offF = new Set<number>();
    const offB = new Set<number>();
    const count = () => {
      const f = rep.folders.filter((x) => !offF.has(x.id));
      const b = rep.batches.filter((x) => !offB.has(x.id));
      // Les lignes non affichées (au-delà de la liste) restent comprises.
      const hiddenFiles = rep.files - rep.folders.reduce((s, x) => s + x.files * x.remove.length, 0) - rep.batches.reduce((s, x) => s + x.files, 0);
      const hiddenBytes = rep.bytes - rep.folders.reduce((s, x) => s + x.bytes, 0) - rep.batches.reduce((s, x) => s + x.bytes, 0);
      return {
        folders: f.reduce((s, x) => s + x.remove.length, 0),
        files: f.reduce((s, x) => s + x.files * x.remove.length, 0) + b.reduce((s, x) => s + x.files, 0) + Math.max(0, hiddenFiles),
        bytes: f.reduce((s, x) => s + x.bytes, 0) + b.reduce((s, x) => s + x.bytes, 0) + Math.max(0, hiddenBytes),
      };
    };
    const stats = h("div.dk-stats");
    const go = h("button.danger.dk-cta") as HTMLButtonElement;
    const refresh = () => {
      const c = count();
      put(stats,
        stat(fmtN(c.folders), c.folders > 1 ? "dossiers en double" : "dossier en double", "identiques à un autre"),
        stat(fmtN(c.files), c.files > 1 ? "fichiers en trop" : "fichier en trop", "dossiers compris"),
        stat(fmtSize(c.bytes || 1), "à libérer", "en supprimant pour de bon à la fin"));
      go.textContent = c.files ? `Supprimer les doublons (${fmtSize(c.bytes || 1)})` : "Rien de coché";
      go.disabled = !c.files;
    };
    const check = (on: boolean, set: (v: boolean) => void) => h("input", { type: "checkbox", checked: on, onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); refresh(); } });
    const section = <T extends { id: number }>(title: string, hint: string, rows: T[], total: number, off: Set<number>, draw: (r: T) => HTMLElement[]) => {
      if (!rows.length) return null;
      const list = h("div.dd-list");
      const render = () => put(list, ...rows.map((r) => h("label.dd-row", check(!off.has(r.id), (v) => { if (v) off.delete(r.id); else off.add(r.id); }), h("div.dd-main", ...draw(r)))),
        total > rows.length ? h("p.small.muted", `… et ${fmtN(total - rows.length)} autres lignes, plus petites, comprises aussi.`) : null);
      render();
      const all = (v: boolean) => { off.clear(); if (!v) rows.forEach((r) => off.add(r.id)); render(); refresh(); };
      return h("div.dd-sec",
        h("div.row", h("h3.grow", { style: "margin:0" }, title), h("button.mini", { onclick: () => all(true) }, "Tout cocher"), h("button.mini", { onclick: () => all(false) }, "Tout décocher")),
        h("p.small.muted", { style: "margin:2px 0 6px" }, hint), list);
    };
    const size = (n: number, bytes: number) => h("span.muted.small", `  ${plural(n, "fichier")} · ${fmtSize(bytes || 1)}`);
    put(body,
      stats,
      h("div.card.soft", h("b", "Ce qui est sûr : "), "un exemplaire est toujours gardé. Juste avant de partir, chaque fichier est comparé ", h("b", "octet par octet"),
        " avec l'exemplaire gardé. Ce qui part est d'abord ", h("b", "mis de côté"), " : vous pouvez tout remettre tant que vous ne supprimez pas pour de bon. Jamais touchés : les séances Capture One, les catalogues Lightroom, et vos dossiers de sélection, de retouches et de livraison."),
      ...rep.warnings.map((w) => h("div.card.err.small", w)),
      section("Dossiers en double", "Ces dossiers contiennent exactement les mêmes fichiers qu'un autre. Le dossier barré part, l'autre reste.", rep.folders, rep.foldersTotal, offF, (f) => [
        ...f.remove.map((r) => h("div.dk-ellip", { title: r }, h("span.dd-del", "🗑 " + relOf(root, r)))),
        h("div.dk-ellip.small", { title: f.keep }, h("span.dd-keep", "✓ gardé : "), relOf(root, f.keep), size(f.files * f.remove.length, f.bytes)),
      ]),
      section("Photos et vidéos en double", "Ces fichiers existent ailleurs à l'identique. L'exemplaire du dossier barré part.", rep.batches, rep.batchesTotal, offB, (b) => [
        h("div.dk-ellip", { title: b.dir }, h("span.dd-del", "🗑 " + plural(b.files, "fichier") + " de « " + relOf(root, b.dir) + " »"), size(b.files, b.bytes)),
        h("div.dk-ellip.small", { title: b.keepDir }, h("span.dd-keep", "✓ gardé" + (b.files > 1 ? "s" : "") + " dans : "), b.dir === b.keepDir ? "le même dossier (sous un autre nom)" : relOf(root, b.keepDir)),
        h("div.dk-ellip.small.muted", b.samples.join(", ") + (b.files > b.samples.length ? "…" : "")),
      ]),
      rep.protected ? h("p.small.muted", `${plural(rep.protected, "photo")} en double ${rep.protected > 1 ? "restent" : "reste"} en place : tous les exemplaires servent à Capture One ou Lightroom.`) : null);
    go.onclick = async () => {
      const c = count();
      if (!(await confirmBox("Supprimer les doublons ?",
        `${plural(c.files, "fichier")}${c.folders ? ` (dont ${plural(c.folders, "dossier")} en double)` : ""} seront enlevés : ${fmtSize(c.bytes || 1)}. Un exemplaire de chaque fichier est gardé, et vous pourrez tout remettre.`,
        "Enlever les doublons", true))) return;
      void remove([...offF], [...offB], c.bytes);
    };
    refresh();
    put(m.foot, closeBtn("Annuler"), h("button", { onclick: () => void search() }, "Relancer la recherche"), go);
  }

  // ----- 3. Supprimer -----
  async function remove(skipFolders: number[], skipBatches: number[], bytes: number) {
    const prog = progressBar();
    const t0 = Date.now();
    const note = h("p.small.muted", "Chaque fichier est comparé avec l'exemplaire gardé avant de partir.");
    put(body, h("div.card.dk-big", h("b", "Suppression des doublons…"), prog.el, note));
    const stop = h("button", { onclick: () => { stop.setAttribute("disabled", ""); cancel(root); } }, "Arrêter");
    put(m.foot, stop);
    setBusy(true);
    try {
      const r = await run<DdApply>(root, "dedupe_apply", { skipFolders, skipBatches }, (p) => {
        prog.set(p.total ? Math.round((p.done / p.total) * 100) : 0, 100, p.current ? base(p.current) : undefined);
        if (p.done > 0 && p.total > p.done) note.textContent = `Vérification · encore ≈ ${Math.max(1, Math.ceil(((Date.now() - t0) / p.done) * (p.total - p.done) / 60000))} min. Vous pouvez arrêter : ce qui est déjà parti peut être remis.`;
      }, () => ({ folders: 3, files: 3154, bytes, emptied: 2, skipped: [{ path: `${root}/Vrac/DSC_0500.NEF`, reason: "gardé : ses réglages (« DSC_0500.xmp ») diffèrent de ceux de l'exemplaire conservé" }], skippedCount: 1, cancelled: false }));
      await readCote().catch(() => {});
      setBusy(false);
      fsChanged();
      done(r);
    } catch (e) {
      setBusy(false);
      fsChanged();
      put(body, h("div.card.err", "La suppression s'est arrêtée : " + String(e)));
      put(m.foot, closeBtn(), h("button.primary", { onclick: () => void search() }, "Relancer la recherche"));
    }
  }

  function done(r: DdApply) {
    put(body,
      h("div.card.soft.dk-big",
        h("b", r.cancelled ? "Suppression arrêtée." : r.files ? "✓ Doublons enlevés." : "Rien n'a été enlevé."),
        h("p", { style: "margin:6px 0 0" }, `${plural(r.files, "fichier")} mis de côté`, r.folders ? ` (dont ${plural(r.folders, "dossier")} en double)` : "", ` : ${fmtSize(r.bytes || 1)}.`,
          r.emptied ? ` ${plural(r.emptied, "dossier")} devenu${r.emptied > 1 ? "s" : ""} vide${r.emptied > 1 ? "s" : ""} ${r.emptied > 1 ? "sont partis" : "est parti"} aussi.` : ""),
        ...(r.files ? [h("p.small.muted", { style: "margin:6px 0 0" }, "La place est libérée quand vous supprimez pour de bon. Avant, vous pouvez encore tout remettre.", cote.times > 1 ? ` « Supprimer pour de bon » efface aussi ce que vous aviez déjà enlevé avant sur ce disque (${fmtSize(cote.bytes)} en tout).` : ""),
          h("div.row.mn-deux", h("button.big2", { onclick: () => void after("menage_undo") }, "↶ Remettre"), h("button.danger.big2", { onclick: () => void after("menage_empty") }, `Supprimer pour de bon (${fmtSize(cote.bytes || r.bytes || 1)})`))] : [])),
      r.skippedCount ? h("div.dd-sec",
        h("h3", { style: "margin:0 0 4px" }, `${plural(r.skippedCount, "fichier")} laissé${r.skippedCount > 1 ? "s" : ""} en place`),
        h("div.dd-list", ...r.skipped.map((s) => h("div.dd-row", h("div.dd-main", h("div.dk-ellip", { title: s.path }, relOf(root, s.path)), h("div.small.muted", s.reason)))),
          r.skippedCount > r.skipped.length ? h("p.small.muted", `… et ${fmtN(r.skippedCount - r.skipped.length)} autres.`) : null)) : null);
    put(m.foot, r.cancelled ? h("button", { onclick: () => void search() }, "Relancer la recherche") : null, closeBtn());
  }

  /** Après coup : tout remettre, ou effacer pour de bon ce qui est de côté sur ce disque. */
  let cote = { files: 0, bytes: 0, times: 0 };
  async function readCote() { cote = isTauri ? await invoke<typeof cote>("menage_kept", { root }) : { files: 3154, bytes: 3e9, times: 1 }; noteCote(root, cote.files); }
  async function after(cmd: "menage_undo" | "menage_empty") {
    const empty = cmd === "menage_empty";
    if (empty && !(await confirmBox("Supprimer pour de bon ?", `${plural(cote.files, "fichier")}, ${fmtSize(cote.bytes)}${cote.times > 1 ? ", y compris ce que vous aviez enlevé avant" : ""}. Après, plus personne ne peut les récupérer.`, "Supprimer pour de bon", true))) return;
    const prog = progressBar();
    put(body, h("div.card.dk-big", h("b", empty ? "Je supprime pour de bon…" : "Je remets tout en place…"), prog.el));
    put(m.foot);
    setBusy(true);
    let box: HTMLElement;
    try {
      const r = await run<{ bytes: number; left?: string | null; skipped?: { path: string; reason: string }[] }>(root, cmd, {}, (p) => prog.set(p.done, p.total), () => ({ bytes: 3e9 }));
      await readCote().catch(() => {});
      const bad = r.left ?? r.skipped?.[0]?.reason;
      box = h("div.card.soft.dk-big", h("b", r.bytes ? `✓ ${fmtSize(r.bytes)} ${empty ? "libérés sur ce disque" : "remis à leur place"}` : empty ? "Rien n'a été supprimé." : "Rien n'a pu être remis."), bad ? h("p", `Une partie est restée de côté : ${bad}`) : null);
    } catch (e) { box = h("div.card.err", String(e)); }
    setBusy(false);
    fsChanged();
    put(body, box);
    put(m.foot, closeBtn());
  }

  void search();
}
