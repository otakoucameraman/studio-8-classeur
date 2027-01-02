// Barre « Chercher » : dossiers et fichiers par leur nom sur tous les disques branchés, photos par
// leur description. Pour les descriptions, Claude regarde une fois un échantillon de chaque dossier.
import { api, dirname, fileUrl, type FindHit, isTauri, listen, pickFolder, type SceneFound } from "./api";
import { background } from "./background";
import { folderIcon, icon } from "./icons";
import { carteMois, lecture, lireVue, moisDemande, relire, trouver } from "./mois";
import { fmtUsd } from "./review";
import { app, h, modal, plural, settings, toast } from "./ui";

let last = "";
let job = 0;

/** Le champ de la barre du haut : un clic (ou Ctrl/Cmd + K) ouvre la recherche. */
export function findButton(): HTMLElement {
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k" && !document.querySelector(".backdrop")) { e.preventDefault(); openFind(); }
  });
  return h("button.find-btn", { title: "Chercher un dossier, un fichier ou une photo sur tous les disques (Ctrl/Cmd + K)", onclick: () => openFind() }, icon("chercher"), h("span", "Chercher…"));
}

const noKey = () => {
  if (settings.claudeKey || !isTauri) return false;
  toast("Pour chercher une photo en la décrivant, ajoutez votre clé API Anthropic dans Réglages → Claude.", "err", 7000);
  return true;
};

/** « Kobayashi › PHOTOS › 2025 » */
export function where(path: string): string {
  const v = app.volumes.find((x) => path.startsWith(x.path)), rest = v ? path.slice(v.path.length) : path;
  return [v ? v.config?.name ?? v.name : "", ...rest.split(/[\\/]/)].filter(Boolean).join(" › ");
}

export function openFind() {
  let hits: FindHit[] = [], searching = false, more = false, allDirs = false, allFiles = false;
  let words: SceneFound[] = [], scenes: SceneFound[] | null = null, moved = 0, asking = false, described: number | null = null;
  let timer = 0, raf = 0;
  let mois: HTMLElement[] = [], pasLus: string[] | null = null;
  const mine = () => m.el.isConnected;

  const input = h("input.find-input", { type: "search", placeholder: "Nom d'un dossier, d'un fichier… ou décrivez une photo", value: last, spellcheck: false }) as HTMLInputElement;
  const state = h("div.small.muted.find-state"), out = h("div.find-out");
  const ask = h("button.claude", { onclick: () => void askClaude() }, "✦ Retrouver la photo décrite") as HTMLButtonElement;
  const m = modal("Chercher", { wide: true, onClose: () => { clearTimeout(timer); job++; void api.findStop(); void off.then((f) => f()); window.removeEventListener("planche:mois", chercheMois); } });
  m.el.classList.add("find");
  m.body.append(h("div.find-top", input, ask), state, out);

  const off = listen<{ job: number; hits: FindHit[] }>("find-hits", (p) => { if (p.job === job && p.hits.length) { hits.push(...p.hits); paint(); } });
  void api.sceneState().then((d) => { described = d.reduce((n, x) => n + x.count, 0); paint(); }).catch(() => { described = 0; });

  // « décembre » : les mois de la liste, et s'il manque des disques dedans, de quoi les lire tout de suite.
  let frais = true;
  function chercheMois() {
    const id = job, d = moisDemande(last);
    if (d) void lireVue(frais).then((v) => {
      frais = false;
      if (id !== job) return;
      mois = trouver(v, d).slice(0, 12).map((x) => carteMois(x, d, () => go("planche:mois-ouvrir", { id: x.id, q: d.reste.join(" ") })));
      pasLus = !v.months.length || v.unread.length ? v.unread : null; paint();
    }, () => {});
  }
  window.addEventListener("planche:mois", chercheMois);
  const lire = () => {
    const { enCours, texte } = lecture();
    return h("div.card.soft.mo-lit", enCours ? h("div.spinner") : null,
      h("span.grow", enCours ? texte + " Les mois vont apparaître ici." : pasLus?.length ? `Pas encore lu mois par mois : ${pasLus.map((x) => `« ${x} »`).join(", ")}.` : "Vos disques n'ont pas encore été lus mois par mois."),
      enCours ? null : h("button.small.primary", { onclick: () => { void relire(true); } }, "Lire maintenant"));
  };

  const go = (ev: string, detail: unknown) => { m.close(); window.dispatchEvent(new CustomEvent(ev, { detail })); };
  const openHit = (x: { path: string; isDir?: boolean; kind?: string | null }) =>
    x.isDir ? go("planche:open", x.path) : go("planche:reveal", { to: x.kind ? "trier" : "bibliotheque", path: x.path });

  function row(x: FindHit): HTMLElement {
    const pic = x.isDir ? folderIcon(x.name, "s", x.path) : x.kind ? h("img", { src: fileUrl("thumb", x.path), loading: "lazy", alt: "" }) : h("span", "▤");
    return h("button.find-row", { title: x.path, onclick: () => openHit(x) }, h("span.find-pic", pic), h("span.grow", h("b", x.name), h("span.small.muted", where(dirname(x.path)))));
  }
  function names(title: string, list: FindHit[], all: boolean, showAll: () => void): (HTMLElement | null)[] {
    if (!list.length) return [null];
    const n = all ? list.length : 8;
    return [h("h3", title, h("span.count", String(list.length) + (more ? "+" : ""))), h("div.find-list", ...list.slice(0, n).map(row)),
      list.length > n ? h("button.small", { onclick: showAll }, `Voir les ${list.length}`) : null];
  }
  function photo(x: SceneFound): HTMLElement {
    const folder = x.rel.split("/").slice(0, -1).pop() ?? "", day = x.date ? new Date(x.date + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }) : "";
    return h("button.find-card" + (x.path ? "" : ".off"), { title: x.path || `Branchez le disque « ${x.disk} » pour l'ouvrir : ${x.rel}`,
      onclick: () => x.path ? openHit({ path: x.path, kind: "image" }) : toast(`Cette photo est sur le disque « ${x.disk} », qui n'est pas branché : ${x.rel}`, "info", 9000) },
      x.path ? h("img", { src: fileUrl("thumb", x.path), loading: "lazy", alt: "" }) : h("span.find-off", "Disque débranché", h("b", x.disk)),
      h("b", folder), h("span.small.muted", day), h("span.small", x.text));
  }
  const photos = (title: string, list: SceneFound[]) => (list.length ? [h("h3", title, h("span.count", String(list.length))), h("div.find-grid", ...list.map(photo))] : [null]);

  function paint() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (mine()) draw(); }); }
  function draw() {
    const q = input.value.trim(), sorted = [...hits].sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path));
    const dirs = sorted.filter((x) => x.isDir), files = sorted.filter((x) => !x.isDir);
    ask.disabled = !q || asking;
    state.textContent = asking ? "Claude cherche dans les descriptions de vos photos…" : !q ? (app.volumes.length ? "Je cherche sur : " + [...app.volumes.map((v) => v.config?.name ?? v.name), "cet ordinateur"].join(", ") + "." : "Aucun disque branché : je cherche sur cet ordinateur.")
      : searching ? "Lecture des disques…" : hits.length || words.length || mois.length || pasLus || scenes?.length ? "" : `Aucun nom ne contient « ${q} » sur les disques branchés.`;
    const sure = scenes?.filter((x) => x.sure) ?? [], close = scenes?.filter((x) => !x.sure) ?? [];
    const seen = new Set(scenes?.map((x) => x.rel));
    const invite = !described && described !== null
      ? h("div.card.soft", h("b", "Retrouver une photo en la décrivant"),
        h("p.small", "Par exemple « une femme en rouge à la plage, en 2025 ». Il faut d'abord que Claude regarde un échantillon de vos photos, une seule fois par dossier."),
        h("button.primary", { onclick: () => prepare() }, "Préparer mes photos…"))
      : described ? h("div.row.find-foot", h("span.small.muted.grow", `${plural(described, "photo décrite", "photos décrites")} par Claude.` + (moved ? ` ${plural(moved, "photo a changé", "photos ont changé")} de place : mettez à jour pour les retrouver.` : "")),
        h("button.small", { onclick: () => prepare() }, "Mettre à jour…")) : null;
    out.replaceChildren(...[
      pasLus ? lire() : null,
      ...(mois.length ? [h("h3", "Par mois", h("span.count", String(mois.length))), h("div.mo-cartes", ...mois)] : []),
      ...photos("Photos qui correspondent", sure), ...photos("Photos proches de la demande", close),
      scenes && !scenes.length && !asking ? h("p.muted", "Claude n'a trouvé aucune photo de ce genre parmi celles qu'il a regardées.") : null,
      ...names("Dossiers", dirs, allDirs, () => { allDirs = true; draw(); }),
      ...photos("Photos décrites avec ces mots", words.filter((x) => !seen.has(x.rel))),
      ...names("Fichiers", files, allFiles, () => { allFiles = true; draw(); }),
      invite].filter((x): x is HTMLElement => !!x));
  }

  async function search() {
    const q = (last = input.value.trim()), id = ++job;
    hits = []; words = []; mois = []; pasLus = null; scenes = null; moved = 0; more = false; allDirs = allFiles = false; asking = false;
    if (q.length < 2) { searching = false; void api.findStop(); draw(); return; }
    searching = true; draw();
    chercheMois();
    void api.sceneWords(q).then((r) => { if (id === job) { words = r.photos; moved = r.moved; paint(); } }).catch(() => {});
    try {
      const home = (await api.homeDirs().catch(() => [])).filter((d) => d.name !== "Accueil").map((d) => d.path);
      if (id !== job) return;
      const r = await api.findNames(id, q, [...app.volumes.map((v) => v.path), ...home]);
      if (id === job) more = r.more;
    } catch (e) { if (id === job) toast("La recherche a échoué : " + e, "err"); }
    if (id === job) { searching = false; paint(); }
  }

  async function askClaude() {
    const q = input.value.trim();
    if (!q || asking || noKey()) return;
    if (!described) { prepare(); return; }
    const id = job;
    asking = true; scenes = null; draw();
    try {
      const r = await api.sceneSearch(settings.claudeKey, q, new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
      if (id === job) { scenes = r.photos; moved = r.moved; }
    } catch (e) { if (id === job && mine()) toast("Claude n'a pas pu chercher : " + e, "err", 8000); }
    if (id === job) { asking = false; paint(); }
  }
  const prepare = () => { if (noKey()) return; m.close(); openPrepare(); };

  input.addEventListener("input", () => { clearTimeout(timer); job++; asking = false; timer = window.setTimeout(() => void search(), 280); });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (input.value.trim() !== last) { clearTimeout(timer); void search(); }
    // Un seul mot : c'est un nom. Plusieurs : peut-être une scène à retrouver.
    if (described && input.value.trim().includes(" ")) void askClaude();
  });
  draw();
  input.focus(); input.select();
  if (last) void search();
}

/** Claude regarde les photos : choix des disques, prix, puis travail en arrière-plan. */
export function openPrepare() {
  const m = modal("Préparer la recherche par description");
  const bg = background(m, "Claude regarde vos photos");
  const roots = new Map<string, boolean>(app.disks().map((v) => [v.path, false]));
  const list = h("div.find-roots"), note = h("div");
  const run = h("button.primary", { disabled: true }, "Compter les photos") as HTMLButtonElement;
  const chosen = () => [...roots].filter((x) => x[1]).map((x) => x[0]);
  let turn = 0;

  const paint = () => {
    turn++; note.replaceChildren();
    list.replaceChildren(...[...roots].map(([p, on]) => h("label.check", h("input", { type: "checkbox", checked: on, onchange: (e: Event) => { roots.set(p, (e.target as HTMLInputElement).checked); paint(); } }), where(p))));
    run.disabled = !chosen().length; run.textContent = "Compter les photos"; run.onclick = () => void count();
  };
  async function count() {
    const id = ++turn, dirs = chosen();
    run.disabled = true; note.replaceChildren(h("p.muted", "Je compte les photos… Sur un gros disque, cela peut prendre quelques minutes. Rien n'est envoyé."));
    try {
      const r = await api.sceneEstimate(dirs);
      if (id !== turn) return;
      note.replaceChildren(h("div.card.soft", r.todo
        ? `${plural(r.photos, "photo")} dans ces dossiers. Claude en regardera ${r.todo.toLocaleString("fr-FR")}${r.known ? ` nouvelles (${r.known.toLocaleString("fr-FR")} déjà faites)` : ""}, bien réparties. Coût estimé : ${fmtUsd(r.usd)}.`
        : r.photos ? "Tout est déjà à jour dans ces dossiers." : "Aucune photo dans ces dossiers."));
      if (r.todo) { run.disabled = false; run.textContent = "Commencer"; run.onclick = () => void start(dirs, r.todo); }
    } catch (e) { if (id === turn) { note.replaceChildren(h("div.card.err", String(e))); run.disabled = false; } }
  }
  async function start(dirs: string[], todo: number) {
    const id = "scenes-" + Date.now().toString(36), bar = h("p", "Claude commence…");
    const stop = () => void api.sceneStop();
    const off = await listen<{ done: number; total: number; name: string; job: string }>("copy-progress", (p) => {
      if (p.job !== id) return;
      bg.progress(p.done, p.total, p.name);
      bar.textContent = `${p.done.toLocaleString("fr-FR")} photos sur ${p.total.toLocaleString("fr-FR")} · ${p.name}`;
    });
    m.body.replaceChildren(bar, h("p.small.muted", "Vous pouvez continuer à travailler. Si vous arrêtez, ce qui est fait est gardé et vous reprendrez plus tard."));
    m.foot.replaceChildren(h("button", { onclick: stop }, "Arrêter"), bg.button());
    bg.start("Claude regarde vos photos…", { label: "Arrêter", run: stop }); bg.progress(0, todo);
    let text = "", bad = false;
    try {
      const r = await api.scenePrepare(settings.claudeKey, dirs, id);
      const n = r.described + r.reused;
      bad = !!r.error;
      text = (n ? `${plural(n, "photo prête", "photos prêtes")} à être retrouvée${n > 1 ? "s" : ""}.` : "Aucune photo décrite.") + (r.refused ? ` Claude n'a pas voulu en décrire ${r.refused}.` : "")
        + (r.error ? ` Problème en route : ${r.error}. Relancez pour continuer.` : r.stopped ? " Arrêté : relancez quand vous voulez pour continuer." : "");
    } catch (e) { bad = true; text = String(e); }
    off();
    bg.end(text, bad);
    m.body.replaceChildren(h("div.card" + (bad ? ".err" : ".soft"), text));
    m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Fermer"), h("button.primary", { onclick: () => { m.close(); openFind(); } }, "Chercher une photo"));
  }

  m.body.append(
    h("p", "Claude regarde une photo sur dix dans chaque dossier et note ce qu'il voit : personne, vêtements, couleurs, lieu. C'est à faire une seule fois ; ensuite, seulement les nouveautés."),
    h("p.small.muted", "De petites copies de ces photos sont envoyées à Claude avec votre clé. Vos fichiers ne sont pas modifiés. Les vidéos ne sont pas regardées."),
    list,
    h("button.small", { onclick: async () => { const p = await pickFolder("Choisir un dossier"); if (p) { roots.set(p, true); paint(); } } }, "＋ Un seul dossier…"),
    note);
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), run);
  paint();
}
