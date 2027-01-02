// Réglages et enregistrement des disques.
import { affichage } from "./ecrans";
import { FCFA_PER_USD } from "./diskorg";
import { forgetAll, learned, learning, setLearning } from "./learn";
import { appVersion, checkForUpdate } from "./updates";
import { api, Category, COLORS, DriveConfig, setAutostart, Volume } from "./api";
import { reglageRapports } from "./rapports-vue";
import { waNumber } from "./online";
import { app, CATEGORY_LABEL, exportFolderPath, fmtSize, h, layoutTree, modal, MONTHS, projectPath, saveSettings, sendAiPrefs, settings, toast, accessHelp } from "./ui";

export async function refreshVolumes() {
  app.volumes = await api.volumes().catch(() => []);
  app.emit();
}

/** Nouveau disque branché : on demande son rôle. */
export function askDrive(v: Volume, onDone?: () => void) {
  const m = modal("Nouveau disque détecté");
  const name = h("input", { type: "text", value: v.name }) as HTMLInputElement;
  let role: "baladeur" | "archive" = "baladeur";
  const roles = (["baladeur", "archive"] as const).map((r) => h("button.choice" + (r === role ? ".on" : ""), { onclick: (e: Event) => {
    role = r; m.body.querySelectorAll(".choice").forEach((b) => b.classList.remove("on")); (e.currentTarget as HTMLElement).classList.add("on");
  } }, h("strong", r === "baladeur" ? "⛀ Baladeur" : "⛁ Archive"),
    h("span.small.muted", r === "baladeur" ? "Disque de travail qui se déplace. Les dossiers sont créés au fur et à mesure des imports." : "Disque fixe d'archivage. Sixtine Studio 8 y copie les projets livrés.")));
  m.body.append(
    h("p", "« ", h("strong", v.name), " » vient d'être branché. Voulez-vous l'utiliser avec Sixtine Studio 8 ?"),
    h("label.field", h("span", "Nom du disque"), name),
    h("div.choices.two", ...roles),
    h("p.muted.small", "Sixtine Studio 8 écrit une petite fiche cachée sur le disque : il sera reconnu sur tous vos ordinateurs (Mac et Windows)."),
  );
  m.foot.append(
    h("button", { onclick: () => { settings.ignoredDrives.push(v.name + "|" + v.path); saveSettings(); m.close(); } }, "Ignorer ce disque"),
    h("button.primary", { onclick: async (ev: Event) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        await api.registerDrive(v.path, name.value.trim() || v.name, role);
        toast(`${name.value} enregistré comme ${role === "archive" ? "disque d'archive" : "baladeur"}. Les dossiers seront créés au moment de chaque import.`, "ok", 6000);
        m.close(); await refreshVolumes(); onDone?.();
      } catch (e) { if (!accessHelp(e)) toast("Impossible d'écrire sur ce disque : " + e, "err", 8000); }
      finally { btn.disabled = false; }
    } }, "Utiliser ce disque"),
  );
}

export function roleLabel(v: Volume): string {
  return v.config ? (v.config.role === "archive" ? "Archive" : "Baladeur") : "pas encore enregistré";
}

/** Donne (ou change) le rôle d'un disque : c'est l'utilisateur qui décide, jamais l'application. */
export async function setDriveRole(v: Volume, role: "baladeur" | "archive"): Promise<boolean> {
  try {
    await api.registerDrive(v.path, v.config?.name ?? v.name, role);
    await refreshVolumes();
    toast(`${v.config?.name ?? v.name} : ${role === "archive" ? "disque d'archive" : "disque baladeur"}`, "ok");
    return true;
  } catch (e) { if (!accessHelp(e)) toast("Impossible d'écrire sur ce disque : " + e, "err", 8000); return false; }
}

/** Deux boutons « Baladeur / Archive » pour le disque choisi. */
export function rolePicker(v: Volume, onDone?: () => void): HTMLElement {
  const btn = (r: "baladeur" | "archive") => h("button.small" + (v.config?.role === r ? ".on.primary" : ""), {
    onclick: async (e: Event) => { e.stopPropagation(); if (v.config?.role !== r && (await setDriveRole(v, r))) onDone?.(); },
  }, r === "baladeur" ? "⛀ Baladeur" : "⛁ Archive");
  return h("div.row.role-pick", h("span.small.muted", "Ce disque est :"), btn("baladeur"), btn("archive"));
}

/** Parmi les dossiers vides, ceux que l'ancienne version créait d'avance : années, mois, jours, semaines,
 *  « Client 1 »…, 01_RAW / 01_RUSHES / 03_A_RETOUCHER… Un dossier vide dont un seul niveau a un autre nom
 *  (client créé à la main, « Awa - 12 décembre », session Capture One avec Output / Trash vides…) n'est
 *  jamais proposé, ni un dossier de travail (02_SELECTION, 02_MONTAGE, 03_ASSETS, ou un ancien 04_LIVRAISON, 03_EXPORT…).
 *  Seul le chemin est jugé ici : c'est `unused_dirs` (drives.rs) qui garantit le contenu. Il ne rend jamais
 *  un dossier qui contient un dossier de travail (hors « Client 1 » préparé) ou un projet récent, ni un
 *  dossier au chemin « de l'application » (2025, Mars, Semaine 3…) qui contient plus bas un dossier nommé
 *  autrement (client créé à la main) : il rend alors ce dossier-là, que le filtre ci-dessous écarte. */
export function legacyEmptyDirs(v: Volume, dirs: string[]): string[] {
  const l = v.config?.layout;
  if (!l) return [];
  const norm = (s: string) => s.normalize("NFC").trim().toLowerCase();
  const fold = (s: string) => norm(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  const prefixes = new Set(l.categories.map((c) => norm(c.prefix)).filter(Boolean));
  // Dossiers de travail : jamais proposés (sauf l'ancien dossier des photos quand rawInRoot est faux).
  const keep = new Set([...(l.rawInRoot === false ? l.photoSubdirs.slice(1) : l.photoSubdirs), ...(l.rawInRoot === false ? l.videoSubdirs.slice(1) : l.videoSubdirs)].map(norm));
  const isWork = (seg: string) => keep.has(norm(seg)) || /selection|livraison|montage|export|asset/.test(fold(seg));
  const obsolete = (seg: string) => {
    const f = fold(seg);
    return /^\d*(aretoucher|retoucheafaire)$/.test(f) || (l.rawInRoot !== false && /^\d*(raw|rushes)$/.test(f));
  };
  const months = MONTHS.map(norm);
  const numMonths = MONTHS.map((m, i) => `${String(i + 1).padStart(2, "0")} - ${norm(m)}`);
  const appLike = (seg: string) => {
    const n = norm(seg);
    if (/^(19|20)\d\d$/.test(n) || months.includes(n) || numMonths.includes(n) || /^semaine \d+\b/.test(n) || /^0\d_[a-z_]+$/.test(n)) return true;
    // Jour de la version intermédiaire : « 12 décembre ».
    const day = n.match(/^\d{1,2} (.+)$/);
    if (day && months.includes(day[1])) return true;
    const ph = n.match(/^(.+) \d+$/);
    return !!ph && prefixes.has(ph[1]);
  };
  const bases = [l.photos, l.videos].map(norm);
  return dirs.filter((d) => {
    const segs = d.slice(v.path.length).split(/[\\/]+/).filter(Boolean);
    // <PHOTOS>/<CATÉGORIE>/… : tout ce qui est sous la catégorie doit venir de l'application,
    // et le dossier lui-même ne doit pas être un dossier de travail.
    if (segs.length < 3 || !bases.includes(norm(segs[0]))) return false;
    const leaf = segs[segs.length - 1];
    if (isWork(leaf)) return false;
    // 01_RAW / 01_RUSHES / 03_A_RETOUCHER vides : plus utilisés, proposés même dans un dossier de client.
    if (obsolete(leaf)) return true;
    return segs.slice(2).every(appLike);
  });
}

/** Liste les dossiers vides créés d'avance sur un disque et les supprime après accord (jamais sans clic).
 *  Avec `offer` (appel au démarrage, après la mise à jour) : les dossiers sont déjà trouvés et la fenêtre
 *  présente la nouvelle organisation, avec « Plus tard ». */
export async function cleanUnused(v: Volume, offer?: { dirs: string[]; decided?: () => void }) {
  if (!v.config) return toast("Dites d'abord si ce disque est un baladeur ou une archive.", "err");
  const m = modal(offer ? "Nouvelle organisation · " + v.config.name : "Dossiers inutilisés · " + v.config.name);
  let dirs: string[];
  if (offer) dirs = offer.dirs;
  else {
    m.body.append(h("div.loading", h("div.spinner"), "Recherche des dossiers vides…"));
    try { dirs = await api.unusedDirs(v.path); } catch (e) { m.close(); if (!accessHelp(e)) toast(String(e), "err", 8000); return; }
  }
  const rel = (d: string) => d.slice(v.path.length).replace(/^[\\/]+/, "").replace(/[\\/]/g, " › ");
  const list = h("div.unused-list", ...dirs.slice(0, 300).map((d) => h("div.small", "📁 ", rel(d))));
  const more = dirs.length > 300 ? h("p.muted.small", `… et ${dirs.length - 300} autres`) : null;
  const count = dirs.length + (dirs.length > 1 ? " dossiers vides" : " dossier vide");
  m.body.replaceChildren(
    !dirs.length ? h("p", "✓ Aucun dossier vide : tout est propre.")
      : offer ? h("div",
        h("p", h("strong", "Nouvelle organisation : un dossier par personne, de A à Z"), " (ex. CLIENTS › Awa › PHOTOS › Shooting 1). Plus de mois ni d'années. Dans chaque shooting : RAW, SELECTION, TIF et JPEG. Les retouches restent avec la personne ; « Supprimer les RAW, garder les TIF » libère la place sans y toucher. Un dossier marqué « pas concerné » n'est jamais touché."),
        h("p", "Sixtine Studio 8 peut supprimer les ", h("strong", count), " créés par l'ancienne version (Client 1…, 01_RAW, 03_A_RETOUCHER, semaines vides…). Vos photos ne sont pas touchées, ni les dossiers de sélection et de retouches."),
        h("details", h("summary.small", "Voir la liste"), list, more))
      : h("div",
        h("p", h("strong", count), " dans ", v.config.layout.photos, " et ", v.config.layout.videos,
          ". Ils ne contiennent aucune photo, aucune vidéo, aucun fichier : rien ne sera perdu."),
        list, more));
  m.foot.append(h("button", { onclick: () => m.close() }, offer ? "Plus tard" : dirs.length ? "Annuler" : "Fermer"));
  if (offer && dirs.length) m.foot.append(h("button", { onclick: () => { offer.decided?.(); m.close(); } }, "Non merci"));
  if (dirs.length) m.foot.append(h("button.primary.danger", { onclick: async (e: Event) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    offer?.decided?.();
    try {
      const n = await api.removeUnusedDirs(v.path, dirs);
      toast(`${n} ${n > 1 ? "dossiers vides supprimés" : "dossier vide supprimé"}`, "ok");
      window.dispatchEvent(new CustomEvent("planche:refresh-tree"));
    } catch (err) { if (!accessHelp(err)) toast(String(err), "err", 8000); }
    m.close();
  } }, offer ? "Supprimer les dossiers vides" : `Supprimer ${dirs.length > 1 ? "les " + dirs.length + " dossiers vides" : "le dossier vide"}`));
}

export function openSettings(tab = "general") {
  const m = modal("Réglages", { wide: true, onClose: () => window.removeEventListener("planche:affichage", seen) });
  const tabs: [string, string, () => HTMLElement][] = [
    ["general", "Général", general], ["paniers", "Couleurs et paniers", paniers], ["delais", "Délais", delais],
    ["disques", "Disques et dossiers", disques], ["online", "Sélection en ligne", online], ["habitudes", "Mes habitudes", habitudes], ["claude", "Claude", claude], ["raccourcis", "Raccourcis", raccourcis],
  ];
  const nav = h("nav.tabs-v");
  const pane = h("div.tab-pane");
  const show = (id: string) => {
    nav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
    pane.replaceChildren(tabs.find((t) => t[0] === id)![2]());
  };
  const btn = (id: string) => h("button", { "data-id": id, onclick: () => show(id) }, tabs.find((t) => t[0] === id)![1]);
  const groups: [string, string, string[]][] = [["L'application", "Sa présentation, ses mises à jour, son clavier.", ["general", "raccourcis"]], ["Mes photos", "Où elles vont, et ce que veut dire chaque couleur.", ["disques", "paniers"]],
    ["Mes clients", "Quand livrer, et comment envoyer les photos.", ["delais", "online"]], ["Les aides", "Ce que l'application retient, et Claude.", ["habitudes", "claude"]]];
  const paint = () => nav.replaceChildren(...(settings.affichage === "simple" ? groups.flatMap(([t, d, ids]) => [h("div.set-g", h("b", t), h("span.small.muted", d)), ...ids.map(btn)]) : tabs.map(([id]) => btn(id))));
  paint();
  const seen = () => { const on = nav.querySelector<HTMLElement>("button.on")?.dataset.id ?? tab; paint(); nav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.id === on)); };
  window.addEventListener("planche:affichage", seen);
  m.body.append(h("div.settings", nav, pane));
  m.foot.append(h("button.primary", { onclick: () => { saveSettings(); m.close(); app.emit(); } }, "Terminé"));
  show(tab);
}

const check = (label: string, get: () => boolean, set: (v: boolean) => void, hint?: string) =>
  h("label.check.block", h("input", { type: "checkbox", checked: get(), onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); saveSettings(); } }), h("span", label, hint ? h("span.hint", hint) : null));

function general(): HTMLElement {
  const cache = h("span.muted", "…");
  api.cacheInfo().then((b) => (cache.textContent = fmtSize(b)));
  return h("div",
    h("div.field", h("span", "Affichage"), h("div.choices.two", ...([["simple", "Simple", "L'essentiel, en grand. Le reste est dans « Plus d'options » et « Menu »."], ["complet", "Complet", "Tous les boutons à l'écran."]] as const).map(([v, t, d]) => h("button.choice" + (settings.affichage === v ? ".on" : ""), { onclick: (e: Event) => {
      const b = e.currentTarget as HTMLElement; b.parentElement!.querySelectorAll(".choice").forEach((x) => x.classList.toggle("on", x === b)); affichage(v);
    } }, h("strong", t), h("span.small.muted", d))))),
    check("Avancer automatiquement après une note ou une couleur", () => settings.autoAdvance, (v) => (settings.autoAdvance = v)),
    check("Petits sons", () => settings.sons, (v) => (settings.sons = v), "Un son doux quand une copie, un export ou un nettoyage est terminé."),
    check("Rappels de livraison (notifications)", () => settings.notify, (v) => (settings.notify = v), "Une notification par projet et par jour au maximum : retard, échéance proche, projet pas encore touché."),
    check("Lancer Sixtine Studio 8 au démarrage de l'ordinateur", () => settings.autostart, (v) => { settings.autostart = v; setAutostart(v).catch((e) => toast(String(e), "err")); }, "Conseillé pour recevoir les rappels et détecter les cartes."),
    reglageRapports(),
    (() => { const v = h("span.muted", "…"); appVersion().then((x) => (v.textContent = "Version " + x)); return h("div.field", h("span", "Mises à jour"), h("div.row", v, h("button.small", { onclick: () => checkForUpdate(true) }, "Rechercher une mise à jour"))); })(),
    h("div.field", h("span", "Cache des vignettes et aperçus"), h("div.row", cache, h("button.small", { onclick: async () => { await api.clearCache(); cache.textContent = "0 Ko"; toast("Cache vidé", "ok"); } }, "Vider"))),
  );
}

function paniers(): HTMLElement {
  return h("div",
    h("p.muted.small", "Chaque couleur a un nom et un dossier. « Copier → » dans un panier copie les fichiers de cette couleur dans ce dossier, à l'intérieur du projet. Deux couleurs vont toujours avec les photos finies (le dossier JPEG du shooting), pour ne pas partir avec les photos brutes : la verte (« À livrer ») et la bleue (« Réseaux sociaux »)."),
    h("div.label-grid", h("span"), h("span.small.muted", "Nom"), h("span.small.muted", "Dossier de copie"),
      ...COLORS.flatMap((c) => [
        h("span.dot." + c),
        h("input", { type: "text", value: settings.labels[c].name, oninput: (e: Event) => { settings.labels[c].name = (e.target as HTMLInputElement).value; saveSettings(); } }),
        h("input", { type: "text", value: settings.labels[c].folder, oninput: (e: Event) => { settings.labels[c].folder = (e.target as HTMLInputElement).value; saveSettings(); } }),
      ])),
    h("p.muted.small", "Les couleurs sont écrites dans les fichiers XMP : Lightroom, Bridge et Capture One les retrouvent (rouge, jaune, vert, bleu, violet)."));
}

function delais(): HTMLElement {
  // Vide = sans délai (enregistré 0 pour ne pas revenir au délai par défaut).
  const row = (k: Category) => h("label.field.inline", h("span", k === "perso" ? "Perso (modèles)" : CATEGORY_LABEL[k]),
    h("input.num", { type: "number", min: 1, max: 365, placeholder: "aucun", value: settings.deadlines[k] || "", oninput: (e: Event) => { settings.deadlines[k] = +(e.target as HTMLInputElement).value || (k === "perso" ? 0 : null); saveSettings(); } }), h("span", "jours"));
  return h("div", h("p.muted.small", "Délai proposé à l'import. Vous pouvez le changer pour chaque projet (bouton « Délai » dans Projets)."), row("client"), row("evenement"), row("mariage"), row("perso"),
    h("p.muted.small", "Shootings perso avec un modèle : même compte à rebours et mêmes rappels. Laissez vide pour « sans délai »."));
}

function disques(): HTMLElement {
  const vols = app.volumes.filter((v) => v.config);
  const unknown = app.volumes.filter((v) => !v.config && !v.isCard);
  return h("div",
    !vols.length ? h("p.muted", "Aucun disque Sixtine Studio 8 branché.") : null,
    ...vols.map((v) => driveEditor(v)),
    unknown.length ? h("div.card.soft", h("div.small.muted", "Autres disques branchés"), ...unknown.map((v) => h("div.row", h("span.grow", v.name), rolePicker(v)))) : null,
  );
}

function driveEditor(v: Volume, draft?: DriveConfig): HTMLElement {
  const c: DriveConfig = draft ?? structuredClone(v.config!);
  const l = c.layout;
  const hint = h("div.hint.drive-ex");
  const rawRoot = () => l.rawInRoot !== false, named = layoutTree(l) === "nom";
  const example = () => {
    const at = (key: string, name: string, video = false) => projectPath("2026-12-12", name, l, key, video).join(" › ");
    if (named) return hint.replaceChildren(
      h("div", `Client : ${at("client", "Awa")} (${l.photoSubdirs.join(", ")})`),
      h("div", `Ses vidéos : ${at("client", "Awa", true)} (${l.videoSubdirs.join(", ")})`),
      h("div", "Modèle : " + at("perso", "Lyne")), h("div", "Mariage : " + at("mariage", "Stella et Marc")),
      h("div", "Ses retouches : " + exportFolderPath("2026-12-12", "Awa", l).join(" › ")),
      h("div", "Un dossier marqué « pas concerné » n'est jamais touché."));
    const extra = rawRoot() ? l.photoSubdirs : l.photoSubdirs.slice(1);
    hint.replaceChildren(
      h("div", "Client : " + at("client", "Awa") + (rawRoot() ? " (photos directement dedans" : ` › ${l.photoSubdirs[0] ?? ""} (photos`) + (extra.length ? `, avec ${extra.join(", ")})` : ")")),
      h("div", "Mariage : " + at("mariage", "Stella")),
      h("div", "Ses retouches, à part : " + exportFolderPath("2026-12-12", "Stella", l).join(" › ")));
  };
  example();
  const inp = (val: string, set: (s: string) => void, cls = "", placeholder = "") => h("input" + cls, { type: "text", value: val, placeholder, oninput: (e: Event) => set((e.target as HTMLInputElement).value) });
  const simple = settings.affichage === "simple";
  const box = h("div.card.drive",
    h("div.row", h("strong.grow", c.name), h("span.tag." + c.role, c.role === "archive" ? "Archive" : "Baladeur"), h("span.muted.small", v.path)),
    h("div.grid2",
      h("label.field", h("span", "Nom"), inp(c.name, (s) => (c.name = s))),
      h("label.field", h("span", "Rôle"), h("select", { onchange: (e: Event) => (c.role = (e.target as HTMLSelectElement).value as never) }, h("option", { value: "baladeur", selected: c.role === "baladeur" }, "Baladeur"), h("option", { value: "archive", selected: c.role === "archive" }, "Archive"))),
      h("label.field", h("span", "Dossier photos"), inp(l.photos, (s) => (l.photos = s))),
      h("label.field", h("span", "Dossier vidéos"), inp(l.videos, (s) => (l.videos = s))),
      named ? null : h("label.field", h("span", "Dossier des photos retouchées"), inp(l.photoExports ?? "", (s) => { l.photoExports = s.trim() || "PHOTOS RETOUCHEES"; example(); }, "", "PHOTOS RETOUCHEES")),
      named ? null : h("label.field", h("span", "Dossier des vidéos exportées"), inp(l.videoExports ?? "", (s) => { l.videoExports = s.trim() || "VIDEOS EXPORTEES"; example(); }, "", "VIDEOS EXPORTEES"))),
    named ? null : h("p.hint", "Ces deux dossiers sont à part, à la racine du disque : quand vous supprimez les photos brutes d'un projet terminé, vos retouches et vos vidéos finales restent."),
    h("div.small.muted", "Types de projets : dossier" + (named || layoutTree(l) === "jour" ? "" : " et nom des dossiers préparés")),
    ...l.categories.map((cat) => h("div.row", h("span.w80", CATEGORY_LABEL[cat.key]), inp(cat.folder, (s) => { cat.folder = s; example(); }), named || layoutTree(l) === "jour" ? null : inp(cat.prefix, (s) => (cat.prefix = s)))),
    h("label.field", h("span", "Rangement des séances"), h("select", { onchange: (e: Event) => {
      l.tree = (e.target as HTMLSelectElement).value as "nom" | "jour" | "semaine" | "mois"; l.weekly = l.tree === "semaine";
      // Les sous-dossiers ne sont pas les mêmes (Layout::to_names et before_names, dans drives.rs).
      const nom = l.tree === "nom", model = l.categories.find((x) => x.key === "perso");
      if (nom !== named) {
        l.rawInRoot = !nom;
        l.photoSubdirs = nom ? ["RAW", "SELECTION", "TIF", "JPEG"] : ["02_SELECTION"];
        l.videoSubdirs = nom ? ["RUSHES", "MONTAGE", "EXPORTS"] : ["02_MONTAGE", "03_ASSETS"];
        if (model && model.folder === (nom ? "PERSO" : "MODELES")) model.folder = nom ? "MODELES" : "PERSO";
      }
      if (nom) l.placeholders = 0;
      // Pas de dossiers préparés (« Client 1 »…) en rangement par client et date : un dossier vide du
      // même nom trouvé dans le mois ne doit jamais être renommé à l'import.
      if (l.tree === "jour") l.placeholders = 0;
      // Les dossiers préparés n'existent pas en rangement par client et date : on redessine la carte.
      const card = (e.target as HTMLElement).closest(".card.drive");
      card?.replaceWith(driveEditor(v, c));
    } }, ...([["nom", "Par nom, de A à Z (Clients › Awa › Photos › Shooting 1)"], ["jour", "Par client et date (ancien)"], ["semaine", "Par semaine (ancien)"], ["mois", "Par mois (ancien)"]] as const).filter(([k]) => k === "nom" || k === layoutTree(v.config?.layout ?? l)).map(([k, t]) =>
      h("option", { value: k, selected: layoutTree(l) === k }, t)))),
    named || layoutTree(l) === "jour" ? null : h("label.field.inline", h("span", "Dossiers préparés à l'avance"), h("input.num", { type: "number", min: 0, max: 20, value: l.placeholders, oninput: (e: Event) => (l.placeholders = Math.max(0, +(e.target as HTMLInputElement).value || 0)) })),
    named ? null : h("label.check.block", h("input", { type: "checkbox", checked: rawRoot(), onchange: (e: Event) => {
      l.rawInRoot = (e.target as HTMLInputElement).checked;
      // On redessine : les explications des sous-dossiers changent.
      (e.target as HTMLElement).closest(".card.drive")?.replaceWith(driveEditor(v, c));
    } }), h("span", "Photos directement dans le dossier du client",
      h("span.hint", rawRoot() ? "Les photos et les rushes sont copiés directement dans « Awa - 12 décembre »." : "Les photos vont dans le premier sous-dossier de la liste ci-dessous (ancien rangement)."))),
    named ? null : h("label.field", h("span", "Sous-dossiers d'un projet photo"), inp(l.photoSubdirs.join(", "), (s) => { l.photoSubdirs = s.split(",").map((x) => x.trim()).filter(Boolean); example(); }, "", "02_SELECTION"),
      h("span.hint", rawRoot() ? "Créés vides à côté des photos. 02_SELECTION reçoit les photos choisies, à ouvrir dans Capture One. Pas de dossier de retouches ici : il partirait avec les photos brutes." : "Le premier reçoit les photos ; les autres sont créés vides.")),
    named ? null : h("label.field", h("span", "Sous-dossiers d'un projet vidéo"), inp(l.videoSubdirs.join(", "), (s) => { l.videoSubdirs = s.split(",").map((x) => x.trim()).filter(Boolean); example(); }, "", "02_MONTAGE, 03_ASSETS"),
      h("span.hint", rawRoot() ? "Créés vides à côté des rushes. La vidéo finale va dans le dossier à part, pas ici." : "Le premier reçoit les rushes ; les autres sont créés vides.")),
    hint,
    h("div.row",
      h("button.small", { onclick: () => cleanUnused(v) }, "Supprimer les dossiers vides…"),
      h("button.primary.small", { onclick: async () => { try { await api.saveDriveConfig(v.path, c); toast("Disque enregistré", "ok"); refreshVolumes(); } catch (e) { toast(String(e), "err"); } } }, "Enregistrer")));
  // Affichage simple : le nom, le rôle et l'exemple ; les noms de dossiers et de sous-dossiers se déplient.
  if (simple) {
    const [grid, ...rest] = [...box.children].slice(1, -2), plus = h("details.imp-plus", { open: !!draft }, h("summary", "Plus d'options : noms des dossiers"), h("div.grid2", ...[...grid.children].slice(2)), ...rest);
    hint.before(plus); plus.before(h("p.small.muted", "Exemple de rangement sur ce disque :"), hint);
  }
  return box;
}

function online(): HTMLElement {
  const o = settings.online;
  const status = h("span.muted.small");
  const field = (label: string, key: "url" | "token" | "studio", type: string, ph: string, hint?: string) =>
    h("label.field", h("span", label), h("input", { type, value: o[key], placeholder: ph, oninput: (e: Event) => { o[key] = (e.target as HTMLInputElement).value.trim(); saveSettings(); status.textContent = ""; } }), hint ? h("span.hint", hint) : null);
  return h("div",
    h("p", "Envoyez à un client un lien où il choisit lui-même ses photos (depuis son téléphone). Sixtine Studio 8 met en ligne des copies légères avec filigrane, puis copie les originaux choisis dans le dossier Sélection du projet."),
    field("Adresse du serveur", "url", "url", "https://planche-selection.….workers.dev"),
    field("Clé du serveur", "token", "password", "Clé secrète", "Donnée une seule fois à l'installation du serveur. Elle reste sur cet ordinateur : ne la partagez qu'avec vos collaborateurs."),
    field("Nom du studio (affiché au client)", "studio", "text", "Studio 8"),
    h("div.row", h("button.small", { onclick: async () => {
      status.textContent = "Test…";
      try { await api.onlinePing({ url: o.url, token: o.token }); status.textContent = "✓ Connexion réussie"; status.className = "ok-text small"; }
      catch (e) { status.textContent = "✕ " + e; status.className = "err-text small"; }
    } }, "Tester la connexion"), status),
    roomField(), loyalty(),
    h("p.muted.small", "Ensuite : Projets → « En ligne » pour faire choisir le client, « Livrer au client » pour envoyer les photos finies."));
}

/** La carte de fidélité que chaque client voit dans son espace. Elle est gardée en ligne : la même sur tous les ordinateurs du studio. */
function loyalty(): HTMLElement {
  const o = settings.online, box = h("div.field.fidelite", h("span", "Carte de fidélité des clients"));
  if (!o.url || !o.token) return box;
  void api.spaces({ url: o.url, token: o.token }).then((c) => {
    const said = h("span.small.muted");
    const save = async () => {
      const card = { every: +every.value, gift: gift.value.trim() || "5 photos offertes", phone: waNumber(phone.value) };
      line.style.display = card.every ? "" : "none";
      try { await api.loyaltySave({ url: o.url, token: o.token }, card); said.textContent = "✓ Enregistré : tous vos clients voient cette carte"; } catch (e) { said.textContent = "Non enregistré : " + e; }
    };
    const every = h("select", { onchange: save }, h("option", { value: 0, selected: !c.every }, "Pas de carte"), ...[2, 3, 4, 5, 6, 8, 10].map((n) => h("option", { value: n, selected: n === c.every }, `Un cadeau au ${n}e passage`))) as HTMLSelectElement;
    const gift = h("input", { type: "text", value: c.gift, maxlength: 120, placeholder: "5 photos offertes", onchange: save }) as HTMLInputElement, phone = h("input", { type: "tel", value: c.phone ? "+" + c.phone : "", placeholder: "Ex. 07 08 09 10 11", onchange: save }) as HTMLInputElement;
    const line = h("label.field", { style: c.every ? "" : "display:none" }, h("span", "Le cadeau"), gift);
    box.append(every, h("span.hint", "Chaque client a son espace : un seul lien à son nom, avec toutes ses séances et sa carte. Une séance compte pour un passage."), line,
      h("label.field", h("span", "Votre WhatsApp, pour le bouton « Réserver ma prochaine séance » (facultatif)"), phone), said);
  }, (e) => box.append(h("span.hint", /404/.test(String(e)) ? "Elle arrive avec la nouvelle page en ligne du studio, à mettre à jour d'abord." : "Impossible de la lire pour l'instant : " + e)));
  return box;
}

/** Place achetée chez Cloudflare : dans les réglages et dans la fenêtre d'un album. */
export function roomField(change: () => void = () => {}): HTMLElement {
  const o = settings.online;
  return h("label.field", h("span", "Espace en ligne pour les photos"), h("select", { onchange: (e: Event) => { o.maxGo = +(e.target as HTMLSelectElement).value; saveSettings(); change(); } },
    ...[10, 50, 100, 200, 500].map((n) => h("option", { value: n, selected: n === o.maxGo }, n === 10 ? "10 Go : gratuit" : `${n} Go : jusqu'à ${(Math.round((n - 10) * 0.0185 * FCFA_PER_USD / 10) * 10).toLocaleString("fr-FR")} FCFA par mois`))),
    h("span.hint", "Les 10 premiers Go sont gratuits. Au-delà, Cloudflare vous fait payer seulement la place vraiment utilisée. L'application ne dépasse jamais votre choix."));
}

/** Ce que l'application a compris de sa façon de travailler. */
function habitudes(): HTMLElement {
  const box = h("div"), paint = () => {
    const l = learned();
    box.replaceChildren(...[
      h("p", "L'application regarde comment vous copiez, déplacez, importez et exportez vos photos, et retient vos habitudes. Elle propose ensuite vos dossiers habituels (★) dans Trier, et Claude en tient compte."),
      h("label.check", h("input", { type: "checkbox", checked: learning(), onchange: (e: Event) => { setLearning((e.target as HTMLInputElement).checked); paint(); } }), "Apprendre ma façon de travailler"),
      learning() ? h("div.card.soft.habits", h("strong", "Ce qu'elle a compris"), l.length ? h("ul", ...l.map((x) => h("li", x)))
        : h("p.muted", "Rien pour l'instant : il faut faire la même chose au moins deux fois. Continuez à travailler normalement.")) : null,
      l.length ? h("button", { onclick: () => { forgetAll(); paint(); } }, "Tout oublier") : null,
      h("p.muted.small", "Ces habitudes restent sur cet ordinateur. Elles sont jointes à votre message seulement quand vous parlez à Claude ou lui demandez de ranger. L'application apprend de ce que vous faites ici ; pour vos copies faites dans le Finder, elle regarde les dossiers déjà rangés du disque au moment d'importer."),
    ].filter((x) => x !== null));
  };
  paint();
  return box;
}

function claude(): HTMLElement {
  return h("div",
    h("p", "Claude aide à classer les imports (type et nom du projet) et à trier les séries (flou, yeux fermés, doublons, meilleures images). Il propose ; vous décidez."),
    h("label.field", h("span", "Clé API Anthropic"), h("input", { type: "password", value: settings.claudeKey, placeholder: "sk-ant-…", oninput: (e: Event) => { settings.claudeKey = (e.target as HTMLInputElement).value.trim(); saveSettings(); } }),
      h("span.hint", "À créer sur console.anthropic.com (facturée à l'usage, séparément de l'abonnement Claude). Elle reste sur cet ordinateur.")),
    organizeModelField(),
    h("p.muted.small", "Seules des vignettes réduites (512 px) et les noms de fichiers sont envoyés à Claude, et uniquement quand vous cliquez sur un bouton ✦."));
}

/** Modèle utilisé par « Ranger avec Claude » et « Ranger tout le disque ». */
function organizeModelField(): HTMLElement {
  const opts: ["fable" | "opus", string][] = [
    ["fable", "Fable 5.2 (le plus poussé, recommandé)"],
    ["opus", "Opus 5.5 (plus rapide)"],
  ];
  const sel = h("select", { onchange: () => {
    settings.organizeModel = sel.value === "opus" ? "opus" : "fable";
    saveSettings(); sendAiPrefs();
  } }, ...opts.map(([v, t]) => h("option", { value: v, selected: settings.organizeModel === v }, t))) as HTMLSelectElement;
  return h("label.field", h("span", "Modèle pour ranger les dossiers et les disques"), sel,
    h("span.hint", "Fable 5.2 réfléchit plus longtemps et coûte environ deux fois plus cher qu'Opus 5.5. Si Fable n'est pas disponible sur votre compte, le rangement se fait automatiquement avec Opus 5.5."));
}

function raccourcis(): HTMLElement {
  const rows: [string, string][] = [
    ["0 à 5", "Étoiles (0 = aucune)"], ["6 7 8 9 / V", "Rouge, jaune, vert, bleu / violet"], ["X", "Rejeter / annuler le rejet"], ["S", "Mettre dans Sélection (à ouvrir dans Capture One)"], ["D", "Développer la photo (lumière, couleurs, masques)"],
    ["G", "Vue Grille"], ["E", "Vue Grande image"], ["C", "Vue Comparer (2 à 4 photos sélectionnées)"],
    ["Espace ou Entrée", "Plein écran"], ["Z", "Zoom 100 %"], ["Échap", "Quitter le zoom, puis revenir à la grille"],
    ["Flèches, Maj+flèches", "Se déplacer, étendre la sélection"], ["Ctrl/Cmd + A, D", "Tout sélectionner, désélectionner"],
    ["Ctrl/Cmd + Z", "Annuler"], ["Ctrl/Cmd + Maj + C", "Copier vers…"], ["Ctrl/Cmd + E", "Exporter en JPEG"], ["Ctrl/Cmd + F", "Rechercher"],
    ["Suppr ou Retour arrière", "Mettre à la corbeille"], ["Tab", "Masquer les panneaux"], ["Ctrl/Cmd + Maj + 2", "Ouvrir ou fermer le deuxième écran"], ["F5", "Actualiser"],
  ];
  return h("dl.keys", ...rows.flatMap(([k, d]) => [h("dt", h("kbd", k)), h("dd", d)]));
}
