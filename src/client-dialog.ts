// « + Nouveau client » et « C'est pour un client… » : le photographe crée Stella (photo, vidéo ou les
// deux), puis montre un dossier déjà copié. L'appli sépare photos, vidéos et retouches et range tout
// chez Stella. Rien n'est supprimé ni écrasé ; un déplacement s'annule.
import { api, AssignReport, basename, Category, ClientInfo, ClientReq, dirname, listen, pickFolder } from "./api";
import { runJob } from "./jobs";
import { failedList, rekeyFolders, screens } from "./retouches";
import { app, CATEGORY_ICON, CATEGORY_LABEL, exportFolderPath, fmtSize, h, layoutTree, modal, personName, plural, progressBar, projectPath, toast, ymd } from "./ui";

const TYPES: Category[] = ["mariage", "evenement", "client", "perso"];
const drives = () => [...app.baladeurs(), ...app.archives()];
/** Sous Windows, le chemin d'un disque finit déjà par une barre (« E:\ »). */
const driveOf = (path: string) => drives().filter((v) => { const r = v.path.replace(/[\\/]$/, ""); return path === v.path || path.startsWith(r + "\\") || path.startsWith(r + "/"); }).sort((a, b) => b.path.length - a.path.length)[0];
/** « 2026-12-12 » -> « 12 décembre 2026 ». */
const longDate = (d: string) => (/^\d{4}-\d\d-\d\d$/.test(d) ? new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }) : "date inconnue");
/** Chemin lisible depuis la racine du disque : « PHOTOS › MARIAGES › 2026 › Stella ». */
function crumbs(path: string, drive: string): string {
  const rel = path.startsWith(drive) ? path.slice(drive.length) : path;
  return rel.split(/[\\/]/).filter(Boolean).join(" › ");
}
const line = (icon: string, label: string, where: string) => h("div.cl-line", h("span.cl-ico", icon), h("div", h("div.strong", label), h("div.cl-where", where)));

/** Aucun disque enregistré : on ne peut rien ranger. Rend vrai si la fenêtre d'aide a été montrée. */
function noDrive(): boolean {
  if (drives().length) return false;
  const m = modal("Branchez un disque de travail");
  m.body.append(h("p", "Les dossiers de vos clients sont rangés sur un baladeur ou une archive. Branchez votre disque, puis dites à Sixtine Studio 8 lequel des deux c'est."));
  m.foot.append(h("button", { onclick: () => m.close() }, "Fermer"),
    h("button.primary", { onclick: () => { m.close(); window.dispatchEvent(new CustomEvent("planche:settings", { detail: "disques" })); } }, "Voir mes disques"));
  return true;
}

function driveField(value: string, onPick: (path: string) => void): HTMLElement | null {
  const list = drives();
  if (list.length < 2) return null; // un seul disque : choisi d'office
  return h("label.field", h("span", "Disque"), h("select", { onchange: (e: Event) => onPick((e.target as HTMLSelectElement).value) },
    ...list.map((v) => h("option", { value: v.path, selected: v.path === value }, `${v.config!.name} · ${v.config!.role === "archive" ? "archive" : "baladeur"}`))));
}

/** « + Nouveau client ». `files` : fichiers déjà désignés (« C'est pour un client… »), on enchaîne sur leur rangement. */
export function openNewClient(o: { drive?: string; files?: string[] } = {}) {
  if (noDrive()) return;
  const st = {
    drive: (o.drive && drives().some((v) => v.path === o.drive) ? o.drive : drives()[0].path), name: "", category: null as Category | null,
    date: ymd(new Date()), media: null as "photo" | "video" | "both" | null,
  };
  const media = () => st.media ?? (st.category === "mariage" || st.category === "evenement" ? "both" : "photo");
  let known: ClientInfo[] = [];
  const m = modal("Nouveau client");
  const types = h("div.types.small-types"), what = h("div.seg.cl-seg"), preview = h("div.cl-preview"), err = h("p.err-text.small");
  const name = h("input", { type: "text", placeholder: "Stella", spellcheck: false, oninput: () => { st.name = name.value; paint(); } }) as HTMLInputElement;
  const date = h("input", { type: "date", value: st.date, onchange: () => { if (date.value) st.date = date.value; paint(); } }) as HTMLInputElement;
  const load = async () => { const d = st.drive; const l = await api.listClients(d).catch(() => []); if (d === st.drive) { known = l; paint(); } };

  const paint = () => {
    err.textContent = "";
    types.replaceChildren(...TYPES.map((c) => h("button.type." + c + (st.category === c ? ".on" : ""), { onclick: () => { st.category = c; paint(); } }, h("span.type-ico", CATEGORY_ICON[c]), h("span", CATEGORY_LABEL[c]))));
    what.replaceChildren(...([["photo", "Photo"], ["video", "Vidéo"], ["both", "Photo et vidéo"]] as const).map(([k, t]) => h("button" + (media() === k ? ".on" : ""), { onclick: () => { st.media = k; paint(); } }, t)));
    const lay = drives().find((v) => v.path === st.drive)?.config?.layout;
    const ready = !!st.name.trim() && !!st.category && !!lay;
    go.disabled = !ready;
    if (!ready) { preview.replaceChildren(h("p.small.muted", !st.name.trim() ? "Écrivez le nom du client pour voir les dossiers qui seront créés." : "Choisissez le type pour voir les dossiers qui seront créés.")); return; }
    const named = layoutTree(lay) === "nom", cat = st.category!, who = (n: string) => personName(n, cat).toLowerCase();
    // Déjà venue : le même jour, son shooting est repris ; un autre jour, le numéro suivant.
    const hers = named ? known.filter((k) => k.category === cat && who(k.name) === who(st.name)) : [];
    const no = (video: boolean) => {
      const num = (k: (typeof hers)[0]) => +((video ? k.videoDir : k.photoDir)?.match(/(?:shooting|tournage) (\d+)[^\\/]*$/i)?.[1] ?? 0);
      return hers.filter((k) => k.date === st.date).map(num).find(Boolean) ?? Math.max(0, ...hers.map(num)) + 1;
    };
    const at = (video: boolean) => projectPath(st.date, st.name, lay, cat, video, no(video)).join(" › "), done = (video: boolean) => exportFolderPath(st.date, st.name, lay, video, cat, no(video)).join(" › ");
    const photo = media() !== "video", video = media() !== "photo";
    const twin = known.find((k) => k.name.trim().toLowerCase() === st.name.trim().toLowerCase() && k.category === st.category && k.date === st.date);
    const box = [
      photo ? line("📷", "Photos brutes" + subs(lay!.photoSubdirs), at(false)) : null,
      video ? line("🎬", "Rushes vidéo" + subs(lay!.videoSubdirs), at(true)) : null,
      h("div.cl-apart", named ? "Avec la personne, et jamais supprimées avec les RAW :" : "À part, pour ne jamais les supprimer avec le reste :"),
      photo ? line("✨", "Photos retouchées", done(false)) : null,
      video ? line("✨", "Vidéos finales", done(true)) : null,
      twin ? h("p.small.cl-twin", `${st.name.trim()} existe déjà sur ce disque : ses dossiers seront repris, rien ne sera écrasé.`) : null,
    ];
    preview.replaceChildren(...box.filter((x): x is HTMLElement => !!x));
  };
  const subs = (l: string[]) => (l.length ? ` (avec ${l.join(", ")})` : "");

  const create = async () => {
    if (go.disabled) return;
    go.disabled = true;
    const req: ClientReq = { drive: st.drive, category: st.category!, name: st.name.trim(), date: st.date };
    try {
      const r = await api.createClient({ ...req, photo: media() !== "video", video: media() !== "photo" });
      void screens.refresh([r.photoDir, r.videoDir].filter((x): x is string => !!x).map(dirname));
      app.emit(); // l'onglet Projets relit sa liste
      m.close();
      if (o.files) { toast(`${req.name} est créé.`, "ok"); openAssign(o.files, req); } else created(req, r);
    } catch (e) { err.textContent = "Impossible de créer les dossiers : " + e; err.scrollIntoView({ block: "nearest" }); go.disabled = false; }
  };
  const go = h("button.primary", { onclick: create }, o.files ? "Créer et continuer" : "Créer le client") as HTMLButtonElement;
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void create(); } });

  m.body.append(...[
    driveField(st.drive, (d) => { st.drive = d; known = []; paint(); void load(); }),
    h("div.cl-two", h("label.field", h("span", "Nom du client"), name), h("label.field", h("span", "Date du shooting"), date)),
    h("div.field", h("span", "Type"), types),
    h("div.field", h("span", "Qu'est-ce que vous faites ?"), what),
    h("h3", "Dossiers"), preview, err,
  ].filter((x): x is HTMLElement => !!x));
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), go);
  paint(); void load();
  name.focus();
}

/** Le client vient d'être créé : on propose tout de suite de lui donner ses fichiers. */
function created(req: ClientReq, r: { photoDir: string | null; videoDir: string | null }) {
  const m = modal(`C'est prêt pour ${req.name}`);
  m.body.append(...[
    r.photoDir ? line("📷", "Photos", crumbs(r.photoDir, req.drive)) : null,
    r.videoDir ? line("🎬", "Vidéos", crumbs(r.videoDir, req.drive)) : null,
    h("p.cl-q", "Vous avez déjà copié ses photos ou ses vidéos quelque part ? Montrez-moi le dossier : je sépare les photos, les vidéos et les retouches, et je mets tout chez ", h("b", req.name), "."),
    h("button.primary.big", { onclick: async () => {
      const p = await pickFolder(`Le dossier qui contient les fichiers de ${req.name}`, req.drive);
      if (p) { m.close(); openAssign([p], req); }
    } }, "J'ai déjà les fichiers : choisir un dossier…"),
  ].filter((x): x is HTMLElement => !!x));
  m.foot.append(
    h("button", { onclick: () => { m.close(); window.dispatchEvent(new CustomEvent("planche:open", { detail: r.photoDir ?? r.videoDir })); } }, "Ouvrir le dossier"),
    h("button", { onclick: () => m.close() }, "Plus tard"));
}

/** « C'est pour un client… » : choisir le client, puis voir et valider ce qui va bouger. */
export function openAssignClient(paths: string[]) {
  if (!paths.length) return toast("Choisissez d'abord un dossier ou des fichiers.");
  if (noDrive()) return;
  let drive = (driveOf(paths[0]) ?? drives()[0]).path;
  let list: ClientInfo[] | null = null, error = "", query = "";
  const m = modal("C'est pour quel client ?");
  const rows = h("div.cl-list");
  const search = h("input", { type: "search", placeholder: "Chercher un client…", oninput: () => { query = search.value; paint(); } }) as HTMLInputElement;
  const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const paint = () => {
    search.style.display = (list?.length ?? 0) > 6 ? "" : "none";
    if (error) return rows.replaceChildren(h("p.err-text", error));
    if (!list) return rows.replaceChildren(h("p.muted", "Lecture des clients du disque…"));
    const shown = list.filter((c) => norm(c.name).includes(norm(query.trim())));
    if (!shown.length) return rows.replaceChildren(h("p.muted.center", list.length ? "Aucun client à ce nom." : "Pas encore de client sur ce disque. Créez-le avec « + Nouveau client »."));
    rows.replaceChildren(...shown.map((c) => h("button.cl-client", { onclick: () => { m.close(); openAssign(paths, { drive, category: c.category, name: c.name, date: c.date }); } },
      h("span.pcat-mini." + c.category, CATEGORY_ICON[c.category] ?? "◆"),
      h("span.grow", h("div.strong", c.name), h("div.small.muted", `${CATEGORY_LABEL[c.category] ?? c.category} · ${longDate(c.date)}`)),
      h("span.small.muted", [c.photoDir ? "photo" : "", c.videoDir ? "vidéo" : ""].filter(Boolean).join(" et ")))));
  };
  const load = async () => {
    const d = drive; list = null; error = ""; paint();
    try { const l = await api.listClients(d); if (d === drive) list = l; } catch (e) { if (d === drive) error = "Impossible de lire les clients : " + e; }
    paint();
  };
  m.body.append(...[
    h("p", paths.length === 1 ? ["Vous avez choisi ", h("b", basename(paths[0])), "."] : `Vous avez choisi ${plural(paths.length, "élément")}.`),
    driveField(drive, (d) => { drive = d; void load(); }), search, rows,
  ].filter((x): x is HTMLElement => !!x));
  m.foot.append(h("button.primary", { onclick: () => { m.close(); openNewClient({ drive, files: paths }); } }, "+ Nouveau client"), h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"));
  void load();
}

/** Ce qui va où : photos, vidéos et retouches, chacune à sa place. */
function reportLines(r: AssignReport, drive: string): HTMLElement[] {
  const at = (p: string | null) => (p ? crumbs(p, drive) : "");
  // Retouches et vidéos finales comptées ensemble : on montre leurs deux dossiers s'il y en a deux.
  const apart = [r.photoExports, r.videoExports].filter((x): x is string => !!x).map((p) => crumbs(p, drive)).join("  et  ");
  return [
    r.photos ? line("📷", plural(r.photos, "photo"), at(r.photoDir)) : null,
    r.videos ? line("🎬", plural(r.videos, "vidéo"), at(r.videoDir)) : null,
    r.retouched ? line("✨", plural(r.retouched, "retouche ou export", "retouches ou exports"), apart) : null,
    r.others ? line("📄", plural(r.others, "autre fichier", "autres fichiers"), "avec le reste (réglages, documents, musique…)") : null,
  ].filter((x): x is HTMLElement => !!x);
}

/** Aperçu, puis rangement chez ce client. */
export function openAssign(paths: string[], client: ClientReq) {
  const req = { ...client, paths };
  let open = true;
  const m = modal(`Ranger chez ${client.name}`, { onClose: () => { open = false; } });
  const title = m.el.querySelector(".modal-head h2")!;
  const driveName = drives().find((v) => v.path === client.drive)?.config?.name ?? basename(client.drive);

  const showPreview = async () => {
    m.body.replaceChildren(h("div.loading", h("div.spinner"), "Je regarde ce qu'il y a dedans…"));
    m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Annuler"));
    let r: AssignReport;
    try { r = await api.assignPreview(req); } catch (e) {
      m.body.replaceChildren(h("p.err-text", "Impossible de lire ces fichiers : " + e));
      return;
    }
    if (!open) return;
    const n = r.photos + r.videos + r.retouched + r.others;
    const other = h("button", { onclick: () => { m.close(); openAssignClient(paths); } }, "Changer de client");
    if (!n) {
      m.body.replaceChildren(h("p", "Il n'y a rien à ranger ici : ces fichiers sont déjà à leur place, ou le dossier est vide."), ...(r.failed.length ? [failedList(r.failed)] : []));
      m.foot.replaceChildren(other, h("div.grow"), h("button.primary", { onclick: () => m.close() }, "Fermer"));
      return;
    }
    m.body.replaceChildren(
      h("p", h("b", paths.length === 1 ? basename(paths[0]) : plural(paths.length, "élément")), ` → ${client.name}, ${CATEGORY_LABEL[client.category].toLowerCase()} du ${longDate(client.date)}, sur ${driveName}. En tout ${fmtSize(r.bytes)}.`),
      h("div.cl-preview", ...reportLines(r, client.drive)),
      ...(r.failed.length ? [failedList(r.failed)] : []),
      h("p.small.muted", r.copy
        ? `Ces fichiers sont sur un autre disque : je les copie et je vérifie chaque copie. L'original reste où il est, rien n'est supprimé.`
        : "Les fichiers changent de place sur le même disque. Rien n'est supprimé ni écrasé, et vous pourrez annuler."));
    const go = h("button.primary", { onclick: () => void run(r) }, r.copy ? "Copier (l'original reste sur l'autre disque)" : "Déplacer");
    m.foot.replaceChildren(other, h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), go);
    go.focus();
  };

  const run = async (before: AssignReport) => {
    const prog = progressBar();
    title.textContent = before.copy ? "Copie en cours…" : "Rangement en cours…";
    m.body.replaceChildren(h("p", `${before.copy ? "Je copie" : "Je range"} les fichiers de ${client.name}. Vous pouvez fermer cette fenêtre : le travail continue, il est affiché en bas à droite.`), prog.el);
    m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Continuer à travailler"));
    let stop: (() => void) | null = null;
    try {
      const r = await runJob(`${before.copy ? "Copie" : "Rangement"} chez ${client.name}`, async (job) => {
        stop = await listen<{ done: number; total: number; name?: string; job?: string }>("copy-progress", (p) => { if (p.job === job) prog.set(p.done, p.total, p.name); });
        return api.assignToClient(req, job);
      }, (x) => summary(x));
      if (r.moves.length) { rekeyFolders(r.moves); screens.moved(r.moves); }
      changed(r);
      if (open) done(r); else toast(summary(r), r.failed.length ? "err" : "ok", 12000, r.moves.length ? { label: "Annuler", run: () => void undo(r) } : undefined);
    } catch (e) {
      changed(before);
      const msg = "Le rangement s'est arrêté : " + e;
      if (!open) return toast(msg, "err", 12000);
      title.textContent = "Rangement interrompu";
      m.body.replaceChildren(h("p.err-text", msg), h("p", "Rien n'a été supprimé. Vous pouvez recommencer : ce qui est déjà rangé ne sera pas fait deux fois."));
      m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Fermer"), h("button.primary", { onclick: () => { title.textContent = `Ranger chez ${client.name}`; void showPreview(); } }, "Recommencer"));
    } finally { (stop as (() => void) | null)?.(); }
  };

  const summary = (r: AssignReport) => {
    const parts = [r.photos ? plural(r.photos, "photo") : "", r.videos ? plural(r.videos, "vidéo") : "", r.retouched ? plural(r.retouched, "retouche") : "", r.others ? plural(r.others, "autre fichier", "autres fichiers") : ""].filter(Boolean).join(", ");
    return `${r.copy ? "Copié" : "Rangé"} chez « ${client.name} » : ${parts || "rien"}${r.failed.length ? `, ${plural(r.failed.length, "échec")}` : ""}`;
  };
  const changed = (r: AssignReport) => {
    void screens.refresh([...paths.map(dirname), ...[r.photoDir, r.videoDir, r.photoExports, r.videoExports].filter((x): x is string => !!x).map(dirname)]);
    app.emit();
  };
  /** Rend faux si tout n'a pas pu revenir (disque débranché, fichier ouvert ailleurs) : on peut réessayer. */
  const undo = async (r: AssignReport): Promise<boolean> => {
    try {
      const n = await api.undoMoves(r.moves);
      rekeyFolders([...r.moves].reverse().map(([a, b]) => [b, a]));
      screens.undone(r.moves);
      if (n < r.moves.length) toast(`${n} sur ${r.moves.length} remis à leur place : le reste n'est plus là où je l'avais mis.`, "err", 9000);
      else toast("Annulé : tout est revenu à sa place d'avant.", "ok");
    } catch (e) {
      toast("Annulation incomplète : " + e, "err", 12000, open ? undefined : { label: "Réessayer", run: () => void undo(r) });
      changed(r); // une partie est peut-être revenue : les listes montrent ce qui est vrai
      return false;
    }
    changed(r);
    if (open) m.close();
    return true;
  };

  const done = (r: AssignReport) => {
    title.textContent = r.failed.length ? `Rangé chez ${client.name}, sauf quelques fichiers` : `C'est rangé chez ${client.name}`;
    m.body.replaceChildren(h("div.cl-preview", ...reportLines(r, client.drive)), ...(r.failed.length ? [failedList(r.failed)] : []),
      h("p.small.muted", r.copy ? "Les originaux sont toujours sur l'autre disque. Chaque copie a été vérifiée." : "Un doute ? « Annuler » remet tout à sa place d'avant."));
    const dir = r.photoDir ?? r.videoDir ?? r.photoExports ?? r.videoExports;
    m.foot.replaceChildren(...[
      r.moves.length ? h("button", { onclick: async (e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; b.disabled = await undo(r); } }, "Annuler le rangement") : null,
      h("div.grow"),
      dir ? h("button", { onclick: () => { m.close(); window.dispatchEvent(new CustomEvent("planche:open", { detail: dir })); } }, "Ouvrir le dossier") : null,
      h("button.primary", { onclick: () => m.close() }, "Terminé"),
    ].filter((x): x is HTMLElement => !!x));
  };
  void showPreview();
}
