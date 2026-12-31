// Sélection (02_SELECTION, à ouvrir dans Capture One) et retouches à l'abri : le dossier des photos
// brutes est supprimé à la fin d'un projet, il ne doit donc jamais emporter des photos retouchées.
import { api, basename, copyText, dirname, Project, reveal } from "./api";
import { confirmBox, h, isExportFolder, isExportsPlace, modal, plural, settings, saveSettings, toast } from "./ui";

const inside = (p: string, parent: string) => p === parent || p.startsWith(parent + (parent.includes("\\") ? "\\" : "/"));
const openFolder = (p: string) => api.openDefault(p).catch(() => reveal(p)).catch((e) => toast("Impossible d'ouvrir le dossier : " + e, "err", 7000));

/** Clic droit : ouvre le dossier (ou la photo) dans Capture One. */
export const openInC1 = (p: string) => api.c1Open(p).then(
  () => toast(`« ${basename(p)} » s'ouvre dans Capture One.`, "ok", 5000),
  (e) => toast("Impossible d'ouvrir dans Capture One : " + e, "err", 8000));

/** Branché par l'écran Trier : Ctrl+Z pour les déplacements faits ici, et rafraîchissement des écrans. */
export const screens = {
  moved: (_moves: [string, string][]) => {},
  undone: (_moves: [string, string][]) => {},
  refresh: async (_dirs: string[]) => {},
};

/** Les couleurs et icônes choisies suivent les dossiers déplacés ou renommés ; les écrans ouverts dessus et les looks des photos aussi. */
export function rekeyFolders(moves: [string, string][]) {
  if (!moves.length) return;
  let changed = false;
  for (const map of [settings.folderColors, settings.folderIcons]) for (const [from, to] of moves) for (const k of Object.keys(map)) {
    if (!inside(k, from)) continue;
    map[to + k.slice(from.length)] = map[k];
    delete map[k]; changed = true;
  }
  if (changed) saveSettings();
  window.dispatchEvent(new CustomEvent("planche:moved", { detail: moves }));
}

/** Liste lisible de ce qui n'a pas pu être fait : [chemin, raison]. */
export function failedList(failed: [string, string][]): HTMLElement {
  return h("div.card.err",
    h("div.strong", plural(failed.length, "élément n'a pas pu être traité", "éléments n'ont pas pu être traités") + " :"),
    h("div.cl-failed", ...failed.slice(0, 200).map(([p, why]) => h("div.small", { title: p }, h("b", basename(p)), " : ", why))));
}

// ---------- mettre dans Sélection ----------

/** Copie dans 02_SELECTION les photos choisies ; sinon les photos étoilées affichées. `cursor` : une
 *  seule photo est sous le curseur (Trier la choisit tout seul), on demande donc laquelle des deux. */
export async function putInSelection(o: { chosen: string[]; starred: string[]; cursor?: boolean }) {
  // Une photo déjà dans la sélection n'est pas à recopier.
  const inSel = (p: string) => /^\d*[ _-]*s[ée]lections?$/i.test(basename(dirname(p)).normalize("NFC"));
  const starred = o.starred.filter((p) => !inSel(p) && !isExportFolder(basename(dirname(p))));
  let files = o.chosen.filter((p) => !inSel(p));
  if (o.chosen.length && !files.length && !(o.cursor && starred.length)) return toast("Ces photos sont déjà dans la sélection.", "info", 4000);
  if (o.cursor && starred.length && !(starred.length === 1 && starred[0] === files[0])) {
    const pick = await chooseStarred(files, starred);
    if (!pick) return;
    files = pick;
  } else if (!files.length) {
    if (!starred.length) return toast("Choisissez des photos, ou donnez des étoiles à celles que vous gardez (touches 1 à 5).", "info", 6000);
    files = starred;
    const n = files.length;
    if (n > 50 && !(await confirmBox("Mettre dans Sélection", `${plural(n, "photo étoilée affichée", "photos étoilées affichées")} : les copier dans le dossier Sélection ? Les originaux restent à leur place.`, `Copier les ${n} photos`))) return;
    if (n <= 50) toast(`Aucune photo choisie : je prends ${n > 1 ? `les ${n} photos étoilées affichées` : "la photo étoilée affichée"}.`, "info", 4000);
  }
  try {
    const r = await api.addToSelection(files);
    // Rien à copier et pas de dossier : photos déjà retouchées, ou refusées (la raison est dans la liste).
    if (!r.dest) {
      toast(r.failed.length ? "Aucune photo copiée dans Sélection." : "Rien à copier dans Sélection.", r.failed.length ? "err" : "info", 9000);
      if (r.failed.length) {
        const m = modal("Ces photos ne vont pas dans Sélection");
        m.body.append(h("p", "Rien n'a bougé."), h("div.cl-failed", ...r.failed.slice(0, 200).map((f) => h("div.small", f))));
        m.foot.append(h("button.primary", { onclick: () => m.close() }, "Compris"));
      }
      return;
    }
    const name = basename(r.dest);
    const msg = r.copied
      ? `${plural(r.copied, "photo copiée", "photos copiées")} dans ${name}${r.already ? ` (${r.already} y ${r.already > 1 ? "étaient" : "était"} déjà)` : ""}.`
      : r.already ? `${r.already > 1 ? `Ces ${r.already} photos sont` : "Cette photo est"} déjà dans ${name}.` : `Aucune photo copiée dans ${name}.`;
    toast(msg, r.failed.length ? "err" : "ok", 12000, { label: "Ouvrir dans Capture One", run: () => void openInC1(r.dest) });
    if (r.failed.length) {
      const m = modal("Certaines photos n'ont pas été copiées");
      m.body.append(h("p", r.failed.every((f) => f.includes("déjà retouchée")) ? "Les originaux n'ont pas bougé." : "Les originaux n'ont pas bougé. Vérifiez la place libre sur le disque, puis recommencez."),
        h("div.cl-failed", ...r.failed.slice(0, 200).map((f) => h("div.small", f))));
      m.foot.append(h("button.primary", { onclick: () => m.close() }, "Compris"));
    }
    window.dispatchEvent(new Event("planche:fs-changed"));
  } catch (e) { toast("Impossible de copier dans Sélection : " + e, "err", 9000); }
}

function chooseStarred(chosen: string[], starred: string[]): Promise<string[] | null> {
  return new Promise((res) => {
    let done = false;
    const m = modal("Mettre dans Sélection", { onClose: () => !done && res(null) });
    const end = (v: string[]) => { done = true; m.close(); res(v); };
    const all = h("button.choice", { onclick: () => end(starred) }, h("strong", starred.length > 1 ? `★ Les ${starred.length} photos étoilées affichées` : "★ La photo étoilée affichée"), h("span.small.muted", "Toutes celles que vous avez notées, de 1 à 5 étoiles"));
    m.body.append(h("p", "Quelles photos copier dans le dossier Sélection ?"),
      h("div.choices.two", all,
        chosen.length ? h("button.choice", { onclick: () => end(chosen) }, h("strong", `Seulement ${basename(chosen[0])}`), h("span.small.muted", "La photo sur laquelle vous êtes")) : null),
      h("p.small.muted", "Les originaux restent à leur place."));
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"));
    all.focus();
  });
}

// ---------- dossier à part ----------

export const isVideoProject = (p: Project) => p.media === "video";
export const exportsLabel = (p: Project) => (isVideoProject(p) ? "📂 Mes vidéos finales" : "📂 Mes photos retouchées");
export const exportsHint = (p: Project) => (isVideoProject(p)
  ? "Ce dossier est à part : il ne part pas quand vous supprimez les rushes. Exportez vos vidéos finales ici."
  : "Ce dossier est à part : il ne part pas quand vous supprimez les photos brutes. Exportez vos retouches ici.");

/** Ouvre le dossier à part du projet et copie son chemin, à coller comme destination d'export. */
export async function openExports(path: string, p: Project) {
  try {
    const d = await api.deliveryFolder(path);
    const copied = await copyText(d);
    await openFolder(d);
    toast(`${isVideoProject(p) ? "Dossier de vos vidéos finales" : "Dossier de vos photos retouchées"} ouvert : ${basename(d)}. Il est à part, il ne part pas quand vous supprimez ${isVideoProject(p) ? "les rushes" : "les photos brutes"}.${copied ? ` Son chemin est copié : collez-le comme destination d'export dans ${isVideoProject(p) ? "votre logiciel de montage" : "Capture One"}.` : ""}`, "ok", 9000);
  } catch (e) { toast("Impossible d'ouvrir ce dossier : " + e, "err", 7000); }
}

// ---------- avant de supprimer un dossier ----------

/** Avant de supprimer des dossiers : y reste-t-il des retouches ou des exports ? Propose de les mettre
 *  à l'abri. Rend null s'il ne faut PAS supprimer, sinon les déplacements faits (peut-être aucun). */
export async function guardExports(dirs: string[]): Promise<[string, string][] | null> {
  dirs = dirs.filter((d) => !isExportsPlace(d)); // le dossier à part lui-même : la fenêtre de suppression le dit déjà
  const found: { dir: string; files: number; dirs: string[] }[] = [];
  try {
    for (const d of dirs) { const r = await api.exportsInside(d); if (r.files) found.push({ dir: d, ...r }); }
  } catch (e) {
    return (await confirmBox("Je n'ai pas pu vérifier ce dossier", `Il y a peut-être des photos retouchées ou des vidéos finales dedans : je n'ai pas réussi à le vérifier (${e}). Regardez d'abord le dossier avant de le supprimer.`, "Supprimer quand même", true)) ? [] : null;
  }
  if (!found.length) return [];
  const n = found.reduce((s, x) => s + x.files, 0);
  const how = await new Promise<"rescue" | "anyway" | null>((res) => {
    let done = false;
    const m = modal(n > 1 ? "Attention, il reste des retouches dedans" : "Attention, il reste une retouche dedans", { onClose: () => !done && res(null) });
    const end = (v: "rescue" | "anyway" | null) => { done = true; m.close(); res(v); };
    const rescue = h("button.primary.big", { onclick: () => end("rescue") }, "Mettre les retouches à l'abri, puis supprimer");
    m.body.append(
      h("p", h("strong", plural(n, "photo retouchée ou vidéo exportée", "photos retouchées ou vidéos exportées")), ` ${n > 1 ? "se trouvent" : "se trouve"} encore ici :`),
      h("div.cl-failed", ...found.flatMap((x) => x.dirs.map((d) => h("div.path", { title: d }, d === x.dir ? basename(d) : basename(x.dir) + " › " + d.slice(x.dir.length + 1).split(/[\\/]/).join(" › "))))),
      h("p.small.muted", "Je peux les déplacer dans le dossier à part de vos retouches, qui ne bouge pas quand vous supprimez les photos brutes."),
      rescue);
    m.foot.append(h("button.danger", { onclick: () => end("anyway") }, "Supprimer quand même"), h("div.grow"), h("button", { onclick: () => end(null) }, "Annuler"));
    rescue.focus();
  });
  if (!how) return null;
  if (how === "anyway") return [];
  const moves: [string, string][] = [], failed: [string, string][] = [];
  let moved = 0, dest = "";
  try {
    for (const x of found) {
      const r = await api.rescueExports(x.dir);
      moves.push(...r.moves); failed.push(...r.failed); moved += r.moved; dest = r.dest || dest;
    }
  } catch (e) { failed.push([found[0].dir, String(e)]); }
  // On recompte sur le disque : rien n'est supprimé tant qu'il reste une retouche dedans.
  let left = 0;
  if (!failed.length) try { for (const x of found) left += (await api.exportsInside(x.dir)).files; } catch (e) { failed.push([found[0].dir, String(e)]); }
  if (moves.length) rekeyFolders(moves);
  if (failed.length || left) {
    if (moves.length) screens.moved(moves);
    const m = modal("Je n'ai rien supprimé");
    m.body.append(h("p", "Toutes les retouches n'ont pas pu être mises à l'abri. Le dossier est donc resté en place."));
    if (failed.length) m.body.append(failedList(failed));
    m.foot.append(h("button.primary", { onclick: () => m.close() }, "Compris"));
    window.dispatchEvent(new Event("planche:fs-changed"));
    return null;
  }
  toast(`${plural(moved || n, "retouche mise", "retouches mises")} à l'abri dans « ${basename(dest)} »`, "ok", 9000, { label: "Ouvrir", run: () => void openFolder(dest) });
  return moves;
}
