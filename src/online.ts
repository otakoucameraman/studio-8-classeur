// Sélection client en ligne : Studio 8 Sélection met des JPEG légers sur le serveur du studio,
// le client choisit depuis un lien, et Studio 8 Sélection récupère les originaux choisis.
import { api, ApplyReport, basename, Category, copyText, dirname, Entry, join, listen, OnlineCfg, openUrl, pickFile, pickFolder, Project, ProjectEntry, reveal, Selection, Remark, fileUrl } from "./api";
import { openAlbum } from "./album";
import { CATEGORY_LABEL, confirmBox, fmtDate, fmtDateTime, h, modal, personLabel, plural, progressBar, saveSettings, settings, toast } from "./ui";

/** « client » ou « modèle » (shooting perso), en minuscules pour les phrases. */
const qui = (c: Category | null | undefined) => personLabel(c).toLowerCase();

export const cfg = (): OnlineCfg => ({ url: settings.online.url, token: settings.online.token });
export const onlineReady = () => !!(settings.online.url && settings.online.token);

/** Dernière sélection connue de chaque projet (chemin -> sélection). */
export const selCache = new Map<string, Selection | null>();
/** Dernière erreur de lecture (ex. galerie expirée et effacée en ligne). */
const selErr = new Map<string, string>();

export async function fetchSelection(p: ProjectEntry): Promise<Selection | null> {
  if (!p.gallery?.id || !onlineReady()) return null;
  const s = await api.gallerySelection(cfg(), p.path).then((s) => { selErr.delete(p.path); return s; }, (e) => { selErr.set(p.path, String(e)); return null; });
  selCache.set(p.path, s);
  return s;
}

// ---------- la sélection du client arrive toute seule ----------

/** Une photo en ligne = un RAW et son JPEG : on compare le dossier et le nom sans extension. */
export const pickKey = (path: string) => path.replace(/\\/g, "/").replace(/\.[^./]+$/, "").toLowerCase();

/** Photos d'origine choisies par le client, pour les signaler dans leur dossier. */
export function clientPicks(proj: [string, Project] | null): Set<string> {
  const g = proj?.[1].gallery;
  if (!proj || !g?.picked?.length) return new Set();
  return new Set(g.picked.map((n) => g.files[n]).filter(Boolean).map((r) => pickKey(/^([A-Za-z]:|\/|\\\\)/.test(r) ? r : join(proj[0], r))));
}

/** Coups de cœur et notes du client : sur la photo d'origine et sur sa copie dans le dossier Sélection. */
export function clientRemarks(proj: [string, Project] | null): (path: string) => Remark | undefined {
  const g = proj?.[1].gallery;
  if (!proj || !g?.notes || !g.picked?.length) return () => undefined;
  const exact = new Map<string, Remark>(), byName = new Map<string, Remark | null>();
  for (const n of g.picked) {
    const r = g.files[n], note = g.notes[n];
    if (!r) continue;
    const key = pickKey(/^([A-Za-z]:|\/|\\\\)/.test(r) ? r : join(proj[0], r)), name = key.slice(key.lastIndexOf("/") + 1);
    if (note) exact.set(key, note);
    // Deux photos choisies du même nom (deux appareils) : on ne devine pas laquelle c'est.
    byName.set(name, byName.has(name) ? null : note ?? null);
  }
  return (path) => {
    const key = pickKey(path), at = key.lastIndexOf("/");
    return exact.get(key) ?? (/selection|sélection/.test(basename(key.slice(0, at))) ? byName.get(key.slice(at + 1)) ?? undefined : undefined);
  };
}
/** Marques posées sur la vignette. */
export const remarkBadges = (r?: Remark) => r ? [r.love ? h("span.loveb", { title: "Coup de cœur du client" }, "★ Coup de cœur") : null, r.text ? h("span.noteb", { title: "Note du client : « " + r.text + " »" }, "✎ Note") : null] : [];
/** Encadré du panneau d'infos. */
export const remarkCard = (r?: Remark) => r ? h("div.card.soft.remark", r.love ? h("div.strong.love-text", "★ Coup de cœur du client") : null, r.text ? h("div", h("div.small.muted", "Note du client"), "« " + r.text + " »") : null) : null;

const applying = new Set<string>();

/** Le client a validé : ses photos sont copiées dans le dossier Sélection et signalées dans leur
 *  dossier d'origine, sans rien demander. Rend le résultat, ou null s'il n'y avait rien à faire. */
export async function applyValidated(p: ProjectEntry, s: Selection | null): Promise<ApplyReport | null> {
  const g = p.gallery;
  if (!g?.id || !s?.validated || !s.picked.length || applying.has(p.path)) return null;
  const known = g.picked ?? [];
  // Les notes d'abord : elles s'affichent dès que les photos arrivent.
  if (JSON.stringify(g.notes ?? {}) !== JSON.stringify(s.notes ?? {})) {
    await api.galleryNotes(p.path, s.notes ?? {});
    g.notes = s.notes ?? {};
    if (g.appliedAt) window.dispatchEvent(new CustomEvent("planche:picked"));
  }
  const same = known.length === s.picked.length && known.every((n) => s.picked.includes(n));
  if (g.appliedAt && same) return null;
  applying.add(p.path);
  try {
    // Déjà récupérée par une ancienne version : on signale les photos, sans les recopier.
    if (g.appliedAt && !known.length && (s.validatedAt ?? 0) <= g.appliedAt) {
      await api.galleryMark(p.path, s.picked);
      p.gallery = { ...g, picked: s.picked };
      window.dispatchEvent(new CustomEvent("planche:picked"));
      return null;
    }
    const r = await api.galleryApply(p.path, s.picked);
    p.gallery = { ...g, picked: s.picked, appliedAt: Date.now(), appliedCount: r.copied + r.already };
    window.dispatchEvent(new CustomEvent("planche:picked"));
    return r;
  } finally { applying.delete(p.path); }
}

/** Copie les photos choisies (en RAW) dans le dossier Sélection du projet, puis montre ce dossier. */
async function copyPicked(p: ProjectEntry, s: Selection): Promise<boolean> {
  if (!s.validated && !(await confirmBox("Récupérer maintenant ?", `Le ${qui(p.category)} n'a pas encore validé : sa sélection peut encore changer. Copier quand même les photos choisies pour l'instant ?`, "Copier"))) return false;
  try {
    if (s.notes) { await api.galleryNotes(p.path, s.notes); p.gallery!.notes = s.notes; }
    const r = await api.galleryApply(p.path, s.picked);
    p.gallery = { ...p.gallery!, picked: s.picked, appliedAt: Date.now(), appliedCount: r.copied + r.already };
    window.dispatchEvent(new CustomEvent("planche:picked"));
    toast(`${plural(r.copied, "original copié", "originaux copiés")} dans ${basename(r.dest)}${r.already ? ` (${r.already} déjà présents)` : ""}${r.missing.length ? ` · ${r.missing.length} introuvable(s)` : ""}`, r.missing.length ? "err" : "ok", 8000);
    reveal(r.dest);
    return true;
  } catch (e) { toast("Copie impossible : " + e, "err", 8000); return false; }
}

/** Clic droit sur un dossier › « Récupérer la sélection » : crée le dossier Sélection et y met les
 *  RAW des photos choisies par le client. */
export async function recoverSelection(folder: string, onDone: () => void) {
  if (!onlineReady()) return setupHelp();
  const found = await api.projectOf(folder).catch(() => null);
  if (!found?.[1].gallery?.id) return toast(`Aucun lien de sélection n'a été envoyé pour « ${basename(folder)} ». Utilisez d'abord « Faire choisir le client… ».`, "info", 7000);
  const p: ProjectEntry = { drivePath: "", driveName: "", lastFileChange: 0, fileCount: 0, ...found[1], path: found[0] };
  const s = await fetchSelection(p);
  if (!s) return toast("Sélection illisible : " + (selErr.get(p.path) ?? "vérifiez la connexion internet") + ".", "err", 8000);
  if (!s.picked.length) return toast(`Le ${qui(p.category)} n'a encore choisi aucune photo.`, "info", 6000);
  if (await copyPicked(p, s)) onDone();
}

const appliedText = (r: ApplyReport) =>
  `${plural(r.copied + r.already, "photo choisie", "photos choisies")} dans « ${basename(r.dest)} »${r.missing.length ? `, ${r.missing.length} introuvable${r.missing.length > 1 ? "s" : ""}` : ""}`;

/** Petite pastille dans la liste des projets. */
export function galleryChip(p: ProjectEntry, s: Selection | null | undefined): HTMLElement | null {
  const c = chip(p, s);
  return c ? h("div.follow", c) : null;
}

function chip(p: ProjectEntry, s: Selection | null | undefined): HTMLElement | null {
  const g = p.gallery;
  if (!g?.id) return null;
  const P = personLabel(p.category);
  if (g.appliedAt && !s) return h("span.fchip.ok", `🌐 Sélection ${qui(p.category)} reçue (${g.appliedCount})`);
  if (!s) return h("span.fchip", "🌐 En ligne · " + plural(g.count, "photo"));
  if (g.appliedAt && (s.validated || !s.picked.length)) return h("span.fchip.ok", `🌐 Sélection ${qui(p.category)} reçue (${g.appliedCount})`);
  if (s.validated) return h("span.fchip.ok", `🌐 ${P} : ${s.picked.length} choisies ✓`);
  if (s.picked.length) return h("span.fchip.warn", `🌐 ${P} en train de choisir · ${s.picked.length}${p.deliverCount ? "/" + p.deliverCount : ""}`);
  if (s.opened) return h("span.fchip.warn", `🌐 Lien ouvert par le ${qui(p.category)}`);
  return h("span.fchip", "🌐 Lien envoyé · pas encore ouvert");
}

const isPhoto = (e: Entry) => e.kind === "raw" || e.kind === "image";

/** Dossier des photos à proposer : 01_RAW (ou équivalent) dans les anciens projets, sinon le dossier
 *  du projet lui-même (nouveau rangement « Awa - 12 décembre » : photos directement dedans, lues sans
 *  descendre dans 02_SELECTION ni dans un ancien 04_LIVRAISON). */
async function defaultSource(p: ProjectEntry): Promise<string> {
  const dirs = await api.listDirs(p.path).catch(() => []);
  const raw = dirs.find((d) => /raw|brut|original/i.test(d.name)) ?? null;
  return raw ? raw.path : p.path;
}

function shareText(p: ProjectEntry, url: string, pin: string): string {
  const who = p.client ? `Bonjour ${p.client}` : "Bonjour";
  const n = p.deliverCount ? ` Vous pouvez en choisir ${p.deliverCount}.` : "";
  return `${who}, vos photos sont prêtes ! Choisissez vos préférées ici :${n}\n${url}${pin ? `\nCode : ${pin}` : ""}`;
}

/** Fenêtre principale : envoyer au client, suivre et récupérer sa sélection. */
export function openGallery(p: ProjectEntry, onChange: () => void) {
  if (!onlineReady()) return setupHelp();
  if (p.gallery?.id) return statusView(p, onChange);
  publishForm(p, onChange);
}

/** Photos à proposer d'emblée : un dossier précis, ou une sélection de fichiers. */
type Start = { dir?: string; files?: string[] };

/** Type de séance d'après le nom d'un dossier (même règle que main_category côté Rust). */
function categoryOfName(name: string): Category | null {
  const n = name.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/^[\d ]+/, "");
  if (n.includes("livr") || n.includes("retouch")) return null;
  if (n.includes("wedding") || n.includes("mariage")) return "mariage";
  if (n.includes("evenement") || n.includes("événement") || n.includes("event") || n.includes("anniv")) return "evenement";
  if (n.includes("perso")) return "perso";
  if (n === "client" || n === "clients" || n.startsWith("client ") || n.startsWith("clients ")) return "client";
  return null;
}
function guessCategory(path: string): Category | null {
  for (const part of path.split(/[\\/]/).filter(Boolean).reverse()) { const c = categoryOfName(part); if (c) return c; }
  return null;
}
// Dossier de travail d'une séance (RAW, CaptureOne, Sélection, ancien Livraison, jpg, Ori_Evoto…) : la séance est au-dessus.
const isRawDir = (p: string) => /^\d*[ _-]*(raw|brut|bruts|originals?|originaux|captureone|s[ée]lections?|s[ée]lection client .+|livraisons?|jpe?g|ext|exports?|ori_evoto\d*|aretoucher\d*|à retoucher)$/i.test(basename(p).trim());

/** Petite fenêtre : suivre le dossier comme projet avant d'envoyer. « album » : envoyer les photos sans projet. */
function askTrack(folder: string): Promise<[string, Project] | "album" | null> {
  // Depuis « 01_RAW », c'est le dossier au-dessus qui est le projet.
  const root = isRawDir(folder) ? dirname(folder) : folder;
  return new Promise((res) => {
    let done = false;
    // Le type se devine d'après les dossiers au-dessus (CLIENT/…), jamais d'après le dossier lui-même.
    let cat = guessCategory(dirname(root));
    const m = modal(`Faire choisir le ${qui(cat)}`, { onClose: () => !done && res(null) });
    const client = h("input", { type: "text", placeholder: "Ex. Awa Koné" }) as HTMLInputElement;
    const cats = h("div.seg");
    const who = h("span");
    const paint = () => {
      // Shooting perso : on parle du modèle, sinon du client.
      who.textContent = `Nom du ${qui(cat)} (obligatoire)`;
      client.placeholder = cat === "perso" ? "Ex. Awa (modèle)" : "Ex. Awa Koné";
      m.el.querySelector(".modal-head h2")!.textContent = `Faire choisir le ${qui(cat)}`;
      cats.replaceChildren(...(["client", "mariage", "evenement", "perso"] as const).map((c) => h("button" + (cat === c ? ".on" : ""), { onclick: () => { cat = c; paint(); } }, CATEGORY_LABEL[c])));
      (ok as HTMLButtonElement).disabled = !cat || !client.value.trim();
    };
    client.addEventListener("input", paint);
    const ok = h("button.primary", { onclick: async () => {
      if (!cat || !client.value.trim()) return;
      (ok as HTMLButtonElement).disabled = true;
      try {
        const list = await api.listFolder(root, true).catch(() => [] as Entry[]);
        const media = list.some((e) => e.kind === "video") && !list.some((e) => e.kind !== "video") ? "video" : "photo";
        const p = await api.trackProject(root, cat, media);
        const name = client.value.trim();
        if (name) { p.client = name; await api.updateProject(root, { client: name }).catch(() => {}); }
        done = true; m.close(); res([root, p]);
      } catch {
        // Ce dossier ne peut pas être un projet : jamais une raison de ne pas envoyer ses photos.
        toast("Ce dossier ne peut pas devenir un projet : ses photos partent en album, sans projet.", "info", 8000);
        album();
      }
    } }, "Continuer");
    const album = () => { done = true; m.close(); res("album"); };
    m.body.append(
      h("p", h("strong", "Ce dossier n'est pas encore un projet."), " C'est quel type de séance ?"),
      h("div.path", root),
      cats,
      h("label.field", who, client),
    );
    m.foot.append(h("button", { title: "Un album en ligne à télécharger, sans créer de projet", onclick: album }, "Livrer sans projet"), h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), ok);
    paint();
  });
}

/** « Faire choisir le client » depuis n'importe où (Bibliothèque, Trier) : un dossier, ou des photos choisies.
 *  Si le dossier n'est pas encore un projet, on demande le type de séance et on le suit. */
export async function sendToClient(folder: string, opts: { files?: string[]; onChange?: () => void } = {}) {
  if (!onlineReady()) return setupHelp();
  const onChange = opts.onChange ?? (() => {});
  let found = await api.projectOf(folder).catch(() => null);
  if (!found) {
    // Photos déjà retouchées : il n'y a plus rien à choisir, on les livre.
    if (await api.finishedPlace(folder).catch(() => false)) return openAlbum(folder, opts.files, onChange);
    const asked = await askTrack(folder);
    if (asked === "album") return openAlbum(folder, opts.files, onChange);
    if (!asked) return;
    found = asked;
    toast("Projet créé : il apparaît dans l'onglet Projets", "ok");
    onChange();
  }
  const [root, proj] = found;
  const p: ProjectEntry = { drivePath: "", driveName: "", lastFileChange: 0, fileCount: 0, ...proj, path: root };
  const start: Start | undefined = opts.files?.length ? { files: opts.files, dir: folder } : folder !== root ? { dir: folder } : undefined;
  if (p.gallery?.id) return statusView(p, onChange, false, start);
  publishForm(p, onChange, false, start);
}

export function setupHelp() {
  const m = modal("Sélection en ligne");
  m.body.append(
    h("p", "Pour envoyer un lien de sélection à vos clients, Studio 8 Sélection doit connaître le serveur en ligne du studio."),
    h("p.muted", "Allez dans Réglages → Sélection en ligne, puis collez l'adresse et la clé du serveur."),
  );
  m.foot.append(h("button.primary", { onclick: () => { m.close(); window.dispatchEvent(new CustomEvent("planche:settings", { detail: "online" })); } }, "Ouvrir les réglages"));
}

function publishForm(p: ProjectEntry, onChange: () => void, adding = false, start?: Start) {
  const o = settings.online;
  const w = qui(p.category);
  const m = modal((adding ? "Ajouter des photos · " : `Faire choisir le ${w} · `) + p.name, { wide: true, onClose: () => { closed = true; URL.revokeObjectURL(big.src); } });
  let closed = false;
  const st = { source: "", files: [] as Entry[], onlyRated: false, maxEdge: o.maxEdge || 1600, wm: o.watermark, days: o.days || 60 };
  const count = h("div.strong", "Recherche des photos…");
  const srcLabel = h("div.path", "…");
  const title = h("input", { type: "text", value: p.name }) as HTMLInputElement;
  const message = h("textarea", { rows: 3 }, (p.client ? `Bonjour ${p.client}, ` : "Bonjour, ") + "voici les photos de votre séance. Choisissez vos préférées en touchant le cœur ♥.") as HTMLTextAreaElement;
  const target = h("input.num", { type: "number", min: 0, max: 2000, value: p.deliverCount ?? "", placeholder: "15" }) as HTMLInputElement;
  const pin = h("input", { type: "text", value: p.gallery?.pin ?? "", placeholder: "Aucun", maxlength: 12, style: "max-width:140px" }) as HTMLInputElement;
  const studio = h("input", { type: "text", value: o.studio || settings.watermark.text.replace(/^©\s*/, ""), placeholder: "Nom du studio" }) as HTMLInputElement;

  // Photos choisies une à une : on les envoie toutes, même rejetées ; un dossier entier laisse les rejetées de côté.
  let picked = false;
  const visible = () => st.files.filter((e) => isPhoto(e) && (picked || e.rating >= 0) && (!st.onlyRated || e.rating > 0));
  // Un RAW et son JPEG font une seule photo en ligne.
  const grouped = (list: Entry[]) => {
    const by = new Map<string, Entry[]>();
    for (const e of list) { const k = e.dir + "/" + e.name.replace(/\.[^.]+$/, "").toLowerCase(); by.set(k, [...(by.get(k) ?? []), e]); }
    return [...by.values()];
  };
  const shots = (list: Entry[]) => grouped(list).length;

  // ---------- les photos envoyées, et l'une d'elles telle que le client la verra ----------
  const wm = settings.watermark, mark = { ...o.mark };
  const quality = () => (st.maxEdge <= 1200 ? 55 : 62);
  const watermark = () => (st.wm ? { text: wm.text || "©", logo: wm.logo, ...mark } : null);
  const strip = h("div.exp-grid.send-grid"), big = h("img", { draggable: false, alt: "" }) as HTMLImageElement, bigName = h("div.small.muted");
  let shown: Entry[] | null = null, drawing = false, again = false;
  /** Une image à la fois ; pendant ce temps, seul le dernier réglage compte. */
  const draw = async () => {
    if (drawing) { again = true; return; }
    drawing = true;
    do {
      again = false;
      const s = shown;
      if (!s) { big.removeAttribute("src"); bigName.textContent = ""; break; }
      try {
        const url = URL.createObjectURL(new Blob([await api.galleryPreview(s.map((e) => e.path), st.maxEdge, quality(), watermark())], { type: "image/jpeg" }));
        URL.revokeObjectURL(big.src);
        if (closed) { URL.revokeObjectURL(url); break; }
        big.src = url;
        await big.decode().catch(() => {}); // le nom ne change qu'avec l'image
        bigName.textContent = `${s[0].name} · telle que le ${w} la verra`;
      } catch (e) {
        big.removeAttribute("src");
        bigName.textContent = `${s[0].name} : aperçu impossible (${e})`;
      }
    } while (again);
    drawing = false;
  };
  /** En plein écran ; un clic ou Échap revient à la fenêtre, sans la fermer. */
  const enlarge = () => {
    if (!big.src) return;
    const esc = (e: KeyboardEvent) => { e.stopImmediatePropagation(); e.preventDefault(); off(); };
    const off = () => { el.remove(); window.removeEventListener("keydown", esc, true); };
    const el = h("div.send-big", { onclick: off }, h("img", { src: big.src }));
    window.addEventListener("keydown", esc, true);
    document.body.append(el);
  };
  const fill = () => {
    const list = grouped(visible());
    shown = list.find((s) => s.some((e) => e.path === shown?.[0].path)) ?? list[0] ?? null;
    strip.replaceChildren(...list.map((s) => {
      const el = h("div.exp-ph.on" + (s === shown ? ".seen" : ""), { title: s[0].name, onclick: () => {
        shown = s;
        strip.querySelector(".seen")?.classList.remove("seen"); el.classList.add("seen");
        void draw();
        bigName.textContent = `Préparation de ${s[0].name}…`;
      } }, h("img", { loading: "lazy", draggable: false, src: fileUrl("thumb", s[0].path, s[0].mtime) }), h("div.nm", s[0].name));
      return el;
    }));
    void draw();
  };
  const recount = () => {
    const n = shots(visible());
    const rejected = picked ? 0 : st.files.filter((e) => isPhoto(e) && e.rating < 0).length;
    count.textContent = n ? `${plural(n, "photo")} ${n > 1 ? "seront mises" : "sera mise"} en ligne` : "Aucune photo dans ce dossier";
    if (rejected) count.append(h("span.muted.small", ` · ${plural(rejected, "photo rejetée", "photos rejetées")} laissée${rejected > 1 ? "s" : ""} de côté`));
    const more = visible().length - n;
    if (more > 0) count.append(h("span.muted.small", ` · un RAW et son JPEG font une seule photo (${plural(n + more, "fichier")})`));
    (go as HTMLButtonElement).disabled = !n;
    fill();
  };
  const load = async (dir: string) => {
    st.source = dir; srcLabel.textContent = dir; picked = false;
    count.textContent = "Recherche des photos…";
    st.files = await api.listFolder(dir, false).catch(() => []);
    recount();
  };
  /** Seulement les photos choisies (dans la Bibliothèque, par exemple). */
  const loadFiles = async (paths: string[]) => {
    const want = new Set(paths);
    const dirs = [...new Set(paths.map(dirname))];
    st.source = dirs[0]; picked = true;
    srcLabel.textContent = `${plural(paths.length, "fichier choisi", "fichiers choisis")} dans « ${dirs.map((d) => basename(d)).join(", ")} »`;
    count.textContent = "Recherche des photos…";
    st.files = (await Promise.all(dirs.map((d) => api.listFolder(d, false).catch(() => [] as Entry[])))).flat().filter((e) => want.has(e.path));
    recount();
  };
  /** Photos choisies ou dossier entier : le nombre de chacun est affiché, on passe de l'un à l'autre. */
  const scope = h("div.seg.scope", { style: "display:none" });
  const offerAll = async (paths: string[], dir: string) => {
    const every = (await api.listFolder(dir, false).catch(() => [] as Entry[])).filter((e) => isPhoto(e) && e.rating >= 0);
    const all = shots(every), one = shots(st.files.filter(isPhoto));
    if (!m.body.isConnected || all <= one) return;
    const pick = async (whole: boolean) => {
      scope.replaceChildren(
        h("button" + (whole ? "" : ".on"), { onclick: () => void pick(false) }, one > 1 ? `Les ${one} photos choisies` : "La photo choisie"),
        h("button" + (whole ? ".on" : ""), { onclick: () => void pick(true) }, `Tout le dossier · ${plural(all, "photo")}`));
      await (whole ? load(dir) : loadFiles(paths));
    };
    scope.style.display = "";
    // Une galerie d'une seule photo n'a rien à faire choisir : on propose d'office tout le dossier.
    await pick(one === 1 && !adding);
  };

  const seg = <T,>(opts: [T, string][], get: () => T, set: (v: T) => void) => {
    const el = h("div.seg");
    const paint = () => el.replaceChildren(...opts.map(([v, t]) => h("button" + (get() === v ? ".on" : ""), { onclick: () => { set(v); paint(); } }, t)));
    paint();
    return el;
  };

  const markText = h("input", { type: "text", value: wm.text, placeholder: "© Votre studio", oninput: () => { wm.text = markText.value; paintMark(); void draw(); } }) as HTMLInputElement;
  const hint = h("span.warn.small");
  const example = () => { hint.textContent = !wm.logo && wm.text === "© Mon Studio" ? "« Mon Studio » est un nom d'exemple : écrivez le vôtre." : ""; };
  const logo = h("div.row");
  const paintLogo = () => logo.replaceChildren(
    h("button.small", { onclick: async () => { const f = await pickFile("Logo (PNG transparent)", ["png"]); if (f) { wm.logo = f; paintLogo(); paintMark(); void draw(); } } }, wm.logo ? "Changer de logo…" : "Mettre un logo…"),
    ...(wm.logo ? [h("span.muted.small", basename(wm.logo)), h("button.small", { onclick: () => { wm.logo = null; paintLogo(); paintMark(); void draw(); } }, "Revenir au texte")] : []));
  const paintMark = () => { markText.disabled = !!wm.logo; example(); box.classList.toggle("off", !st.wm); };
  const slider = (min: number, max: number, k: "opacity" | "scale") => h("input", { type: "range", min, max, value: Math.round(mark[k] * 100), oninput: (e: Event) => { mark[k] = +(e.target as HTMLInputElement).value / 100; void draw(); } });
  const box = h("div.wm-box",
    h("label.field", h("span", "Texte"), markText, hint), logo,
    h("label.field", h("span", "Position"), h("select", { onchange: (e: Event) => { mark.position = (e.target as HTMLSelectElement).value; void draw(); } },
      ...[["center", "Au centre"], ["tile", "Partout (mosaïque)"], ["bottom-right", "En bas à droite"], ["bottom-left", "En bas à gauche"]].map(([v, t]) => h("option", { value: v, selected: mark.position === v }, t)))),
    h("div.grid2", h("label.field", h("span", "Visibilité"), slider(5, 100, "opacity")), h("label.field", h("span", "Taille"), slider(5, 90, "scale"))));
  // Le nom du studio changé ici suit dans le filigrane, tant que celui-ci n'est que « © » et ce nom.
  let was = studio.value;
  studio.addEventListener("input", () => { if (wm.text === "© " + was) { markText.value = wm.text = "© " + studio.value; paintMark(); void draw(); } was = studio.value; });
  paintLogo(); paintMark();

  const prog = progressBar(); prog.el.style.display = "none";
  m.body.append(
    h("p.muted", `Studio 8 Sélection prépare des copies légères avec filigrane et les met en ligne. Le ${w} reçoit un lien, voit `, h("strong", "seulement ses photos"), " et choisit ses préférées depuis son téléphone. Vos originaux ne quittent pas le disque."),
    h("div.send-see",
      h("div", h("div.wm-preview", { title: "Agrandir", onclick: enlarge }, big), bigName),
      h("div",
        h("label.check", h("input", { type: "checkbox", checked: st.wm, onchange: (e: Event) => { st.wm = (e.target as HTMLInputElement).checked; paintMark(); void draw(); } }), "Filigrane sur les photos"),
        box)),
    strip,
    h("div.grid2",
      h("div",
        h("div.field", h("span", "Photos proposées"), scope, srcLabel, h("div.row", count), h("div.row",
          h("button.small", { onclick: async () => { const d = await pickFolder("Dossier des photos à proposer", st.source); if (d) { scope.style.display = "none"; void load(d); } } }, "Changer de dossier…"),
          h("label.check", h("input", { type: "checkbox", onchange: (e: Event) => { st.onlyRated = (e.target as HTMLInputElement).checked; recount(); } }), "Seulement les photos avec ★"))),
        h("label.field", h("span", "Titre de la galerie"), title),
        h("label.field", h("span", `Message pour le ${w}`), message),
        h("label.field", h("span", "Nom du studio"), studio)),
      h("div",
        h("label.field.inline", h("span", "Photos à choisir"), target, h("span.hint", `le ${w} voit un compteur « 8 / 15 »`)),
        h("div.field", h("span", "Code d'accès (facultatif)"), h("div.row", pin, h("button.small", { onclick: () => { pin.value = String(Math.floor(1000 + Math.random() * 9000)); } }, "Générer"), h("button.small", { onclick: () => { pin.value = ""; } }, "Sans code")),
          h("span.hint", "Le lien est déjà secret ; le code ajoute une protection si le lien circule.")),
        h("div.field", h("span", "Qualité en ligne"), seg<number>([[1200, "Légère · 1200 px"], [1600, "Normale · 1600 px"], [2048, "Grande · 2048 px"]], () => st.maxEdge, (v) => { st.maxEdge = v; void draw(); })),
        h("div.field", h("span", "La galerie s'efface toute seule après"), seg<number>([[30, "30 jours"], [60, "60 jours"], [90, "90 jours"], [0, "Jamais"]], () => st.days, (v) => (st.days = v))))),
    prog.el,
  );

  const go = h("button.primary", { onclick: async () => {
    const files = visible().map((e) => e.path);
    if (!files.length) return;
    (go as HTMLButtonElement).disabled = true; prog.el.style.display = "";
    o.studio = studio.value.trim(); o.maxEdge = st.maxEdge; o.watermark = st.wm; o.mark = mark; o.days = st.days; saveSettings();
    const job = "pub" + Date.now().toString(36);
    const off = await listen<{ done: number; total: number; name: string; job?: string }>("copy-progress", (x) => { if (x.job === job) prog.set(x.done, x.total, x.name); });
    try {
      // En ajout, les photos déjà en ligne sont gardées (elles ne sont pas renvoyées).
      const all = adding ? [...new Set([...Object.values(p.gallery?.files ?? {}).map((r) => (/^([A-Za-z]:|\/)/.test(r) ? r : join(p.path, r))), ...files])] : files;
      const had = p.gallery?.files ?? {};
      const r = await api.galleryPublish(cfg(), {
        project: p.path, files: all, title: title.value.trim() || p.name, studio: studio.value.trim(), message: message.value.trim(),
        target: Math.max(0, Math.round(+target.value || 0)), pin: pin.value.trim(),
        maxEdge: st.maxEdge, quality: quality(), expiresDays: st.days,
        watermark: watermark(),
      }, job);
      m.close();
      const more = adding && Object.keys(r.gallery.files).some((n) => !(n in had));
      p.gallery = r.gallery;
      p.deliverCount = Math.round(+target.value) > 0 ? Math.round(+target.value) : null;
      if (r.failed.length) toast(`${r.failed.length} photo(s) non envoyée(s) : ${r.failed[0][1]}`, "err", 9000);
      onChange();
      statusView(p, onChange, !more || await reopened(p));
    } catch (e) { toast("Envoi impossible : " + e, "err", 9000); (go as HTMLButtonElement).disabled = false; prog.el.style.display = "none"; }
    finally { off(); }
  } }, adding ? "Mettre à jour la galerie" : "Mettre en ligne");
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), go);
  if (start?.files?.length) { const f = start.files; void loadFiles(f).then(() => offerAll(f, start.dir ?? dirname(f[0]))); }
  else if (start?.dir) void load(start.dir);
  else defaultSource(p).then(load);
}

/** Photos ajoutées après la validation : le client ne peut les choisir que si sa sélection est rouverte.
 *  Faux : elle reste fermée. */
async function reopened(p: ProjectEntry): Promise<boolean> {
  if (!(await fetchSelection(p))?.validated) return true;
  const w = qui(p.category);
  if (await confirmBox("Rouvrir la sélection ?", `Le ${w} a déjà validé ses choix. Rouvrir sa sélection pour qu'il puisse aussi choisir parmi les nouvelles photos ? Ses choix sont gardés.`, "Rouvrir")) {
    try { await api.galleryReopen(cfg(), p.path); return true; } catch (e) { toast("Sélection non rouverte : " + e, "err", 9000); return false; }
  }
  toast(`Photos ajoutées, mais le ${w} ne peut pas encore les choisir : cliquez sur « Rouvrir pour le ${w} ».`, "info", 9000);
  return false;
}

async function statusView(p: ProjectEntry, onChange: () => void, fresh = false, start?: Start) {
  const g = p.gallery!;
  const m = modal("Sélection en ligne · " + p.name, { wide: true });
  const text = shareText(p, g.url, g.pin);
  const w = qui(p.category);
  const state = h("div.card.soft", h("div.loading", h("div.spinner"), `Lecture de la sélection du ${w}…`));
  const actions = h("div.row.wrap");
  const phone = h("input", { type: "tel", placeholder: "Ex. 07 08 09 10 11", value: settings.clientPhones[p.path] ?? "",
    onchange: () => { const v = phone.value.trim(); if (v) settings.clientPhones[p.path] = v; else delete settings.clientPhones[p.path]; saveSettings(); } }) as HTMLInputElement;
  m.body.append(
    fresh ? h("div.card.ok-box", h("strong", "C'est en ligne ! "), `${plural(g.count, "photo")} prêtes. Envoyez maintenant le lien au ${w}.`) : null,
    start ? h("div.card.soft", h("strong", "Ce projet a déjà une galerie en ligne. "), "Pour y mettre ",
      start.files?.length ? (start.files.length === 1 ? "le fichier choisi" : `les ${start.files.length} fichiers choisis`) : `les photos de « ${basename(start.dir!)} »`, ", touchez « Ajouter des photos… ». Le lien ne change pas.") : null,
    h("div.share",
      h("div.share-url", g.url),
      g.pin ? h("div.small", "Code d'accès : ", h("strong", g.pin)) : null,
      h("label.wa-phone", `Numéro WhatsApp du ${w} (facultatif) `, phone),
      h("div.row.wrap",
        h("button.primary", { onclick: async () => toast((await copyText(text)) ? "Message et lien copiés : collez-les dans WhatsApp ou un SMS" : "Copie impossible", "ok") }, "Copier le message"),
        h("button.wa", { onclick: () => sendWhatsApp(phone.value, text, w) }, "Envoyer par WhatsApp"),
        h("button", { onclick: () => openUrl(g.url + "?apercu") }, `Voir comme le ${w}`)),
      h("div.small.muted", `${plural(g.count, "photo")} en ligne depuis le ${fmtDate(g.published)}`, g.expires ? ` · effacée automatiquement le ${fmtDate(g.expires)}` : "")),
    state, actions,
  );
  m.foot.append(h("button", { onclick: () => m.close() }, "Fermer"));

  const s = await fetchSelection(p);
  let late = "";
  const got = await applyValidated(p, s).catch((e) => { late = String(e); return null; });
  onChange();
  const picked = s?.picked ?? [];
  const n = p.deliverCount ?? 0;
  state.replaceChildren(
    !s ? (/n'existe plus/.test(selErr.get(p.path) ?? "")
      ? h("div", h("div.strong.warn-text", "La galerie n'existe plus en ligne"), h("div.muted", "Elle a expiré ou a été effacée. « Ajouter des photos… » la remet en ligne avec le même lien."))
      : h("p.muted", "Sélection illisible pour le moment (connexion internet ?)."))
      : s.validated ? h("div", h("div.strong.ok-text", `✓ Sélection validée par le ${w}${s.validatedAt ? " le " + fmtDateTime(s.validatedAt) : ""}`),
        h("div", `${plural(picked.length, "photo choisie", "photos choisies")}${n ? ` sur ${n} prévues` : ""}${n && picked.length > n ? ` · ${picked.length - n} en plus` : ""}`),
        s.comment ? h("blockquote.small", "« " + s.comment + " »") : null)
        : picked.length ? h("div", h("div.strong.warn-text", `Le ${w} est en train de choisir`), h("div", `${picked.length}${n ? " / " + n : ""} photos choisies pour l'instant · ${fmtDateTime(s.updated)}`))
          : s.opened ? h("div", h("div.strong", `Le ${w} a ouvert le lien`), h("div.muted", "le " + fmtDateTime(s.opened) + " · aucune photo choisie pour l'instant"))
            : h("div", h("div.strong", `Pas encore ouvert par le ${w}`), h("div.muted", "Envoyez-lui le lien ci-dessus.")),
    notesBox(p, s),
    got ? h("div.strong.ok-text", { style: "margin-top:8px" }, "✓ Copiées toutes seules : " + appliedText(got)) : null,
    late ? h("div.warn-text", { style: "margin-top:8px" }, "Copie automatique impossible pour le moment : " + late) : null,
    p.gallery?.appliedAt ? h("div.small.muted", `Dernière récupération : ${plural(p.gallery.appliedCount, "photo")} le ${fmtDateTime(p.gallery.appliedAt)}. Dans le dossier d'origine, elles portent la marque « ♥ ${personLabel(p.category)} ».`) : null,
  );

  actions.replaceChildren(
    p.gallery?.picked?.length ? h("button.primary", { onclick: async () => {
      const first = p.gallery!.files[p.gallery!.picked!.find((n) => p.gallery!.files[n]) ?? ""];
      const full = first ? (/^([A-Za-z]:|\/|\\\\)/.test(first) ? first : join(p.path, first)) : "";
      m.close();
      window.dispatchEvent(new CustomEvent("planche:show-picked", { detail: full ? dirname(full) : p.path }));
    } }, `♥ Voir les photos choisies`) : null,
    picked.length ? h("button" + (s?.validated && !p.gallery?.appliedAt ? ".primary" : ""), { onclick: async () => { if (await copyPicked(p, s!)) { m.close(); onChange(); } } },
      p.gallery?.appliedAt ? "Recopier dans le dossier Sélection" : `Récupérer la sélection (${picked.length}) dans le dossier Sélection`) : null,
    h("button" + (start ? ".primary" : ""), { onclick: () => { m.close(); publishForm(p, onChange, true, start); } }, "Ajouter des photos…"),
    s?.validated ? h("button", { onclick: async () => {
      try { await api.galleryReopen(cfg(), p.path); toast(`Le ${w} peut à nouveau modifier sa sélection`, "ok"); m.close(); statusView(p, onChange); } catch (e) { toast(String(e), "err"); }
    } }, `Rouvrir pour le ${w}`) : null,
    h("button.danger", { onclick: async () => {
      if (!(await confirmBox("Supprimer la galerie en ligne ?", "Le lien ne fonctionnera plus et les copies en ligne seront effacées. Vos originaux et le dossier Sélection ne sont pas touchés.", "Supprimer en ligne", true))) return;
      try { await api.galleryRemove(cfg(), p.path); p.gallery = null; selCache.delete(p.path); toast("Galerie effacée en ligne", "ok"); m.close(); onChange(); } catch (e) { toast(String(e), "err"); }
    } }, "Supprimer en ligne"),
  );
}

/** Ce que le client a écrit, photo par photo ; ses coups de cœur en premier. */
function notesBox(p: ProjectEntry, s: Selection | null): HTMLElement | null {
  const list = (s?.picked ?? []).filter((n) => s!.notes?.[n]).map((n) => [n, s!.notes![n]] as const).sort((a, b) => +b[1].love - +a[1].love);
  if (!list.length) return null;
  const loves = list.filter(([, r]) => r.love).length, texts = list.filter(([, r]) => r.text).length;
  return h("div.notes-box",
    h("div.strong", [loves ? plural(loves, "coup de cœur", "coups de cœur") : "", texts ? plural(texts, "note") : ""].filter(Boolean).join(" et ")),
    h("div.notes-list", ...list.map(([n, r]) => {
      const f = p.gallery?.files[n], full = f ? (/^([A-Za-z]:|\/|\\\\)/.test(f) ? f : join(p.path, f)) : "";
      return h("div.note-row", full ? h("img", { src: fileUrl("thumb", full, 0), loading: "lazy" }) : null,
        h("div.grow", h("div.small.muted", f ? basename(f) : n), r.love ? h("div.love-text.small", "★ Coup de cœur") : null, r.text ? h("div", "« " + r.text + " »") : null));
    })));
}

/** Numéro au format international sans « + » (Côte d'Ivoire par défaut : 225). Vide si absent. */
export function waNumber(raw: string): string {
  const t = raw.trim();
  let d = t.replace(/\D/g, "");
  if (!d) return "";
  if (t.startsWith("+")) return d;
  if (d.startsWith("00")) return d.slice(2);
  if (d.length === 10 || d.length === 8) return "225" + d; // numéro ivoirien écrit localement
  return d;
}

/** Ouvre WhatsApp (l'application de l'ordinateur si elle est installée, sinon WhatsApp Web)
 *  avec le message prêt, directement dans la conversation du client si son numéro est connu. */
export async function sendWhatsApp(rawPhone: string, text: string, who = "client") {
  const n = waNumber(rawPhone);
  const msg = encodeURIComponent(text);
  try {
    await openUrl(`whatsapp://send?${n ? `phone=${n}&` : ""}text=${msg}`);
    toast(n ? `WhatsApp s'ouvre sur la conversation du ${who} : il reste à appuyer sur Envoyer` : `WhatsApp s'ouvre : choisissez le ${who}, puis appuyez sur Envoyer`, "ok", 6000);
  } catch {
    await openUrl(`https://wa.me/${n}?text=${msg}`);
  }
}
