// Réglages et enregistrement des disques.
import { appVersion, checkForUpdate } from "./updates";
import { api, Category, COLORS, DriveConfig, setAutostart, Volume } from "./api";
import { IA_MODELS, iaClean, iaModel, iaMoney, iaPrice } from "./ia-models";
import { app, CATEGORY_LABEL, exportFolderPath, fmtSize, h, layoutTree, modal, MONTHS, saveSettings, sendAiPrefs, settings, shootFolderPath, toast, accessHelp } from "./ui";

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
    h("span.small.muted", r === "baladeur" ? "Disque de travail qui se déplace. Les dossiers sont créés au fur et à mesure des imports." : "Disque fixe d'archivage. Studio 8 Sélection y copie les projets livrés.")));
  m.body.append(
    h("p", "« ", h("strong", v.name), " » vient d'être branché. Voulez-vous l'utiliser avec Studio 8 Sélection ?"),
    h("label.field", h("span", "Nom du disque"), name),
    h("div.choices.two", ...roles),
    h("p.muted.small", "Studio 8 Sélection écrit une petite fiche cachée sur le disque : il sera reconnu sur tous vos ordinateurs (Mac et Windows)."),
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
        h("p", h("strong", "Nouvelle organisation : Année › Mois › Client - date"), " (ex. 2026 › Décembre › Awa - 12 décembre) : les photos vont directement dans le dossier du client, avec un dossier 02_SELECTION. Les photos retouchées et les vidéos finales vont à part, dans ", h("strong", v.config.layout.photoExports || "PHOTOS RETOUCHEES"), " et ", h("strong", v.config.layout.videoExports || "VIDEOS EXPORTEES"), " : vous pouvez supprimer les photos brutes sans les perdre."),
        h("p", "Studio 8 Sélection peut supprimer les ", h("strong", count), " créés par l'ancienne version (Client 1…, 01_RAW, 03_A_RETOUCHER, semaines vides…). Vos photos ne sont pas touchées, ni les dossiers de sélection et de retouches."),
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
  const m = modal("Réglages", { wide: true });
  const tabs: [string, string, () => HTMLElement][] = [
    ["general", "Général", general], ["paniers", "Couleurs et paniers", paniers], ["delais", "Délais", delais],
    ["disques", "Disques et dossiers", disques], ["online", "Sélection en ligne", online], ["claude", "Claude", claude], ["ia", "Retouche IA", retoucheIa], ["raccourcis", "Raccourcis", raccourcis],
  ];
  const nav = h("nav.tabs-v");
  const pane = h("div.tab-pane");
  const show = (id: string) => {
    nav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
    pane.replaceChildren(tabs.find((t) => t[0] === id)![2]());
  };
  tabs.forEach(([id, label]) => nav.append(h("button", { "data-id": id, onclick: () => show(id) }, label)));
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
    check("Avancer automatiquement après une note ou une couleur", () => settings.autoAdvance, (v) => (settings.autoAdvance = v)),
    check("Rappels de livraison (notifications)", () => settings.notify, (v) => (settings.notify = v), "Une notification par projet et par jour au maximum : retard, échéance proche, projet pas encore touché."),
    check("Lancer Studio 8 Sélection au démarrage de l'ordinateur", () => settings.autostart, (v) => { settings.autostart = v; setAutostart(v).catch((e) => toast(String(e), "err")); }, "Conseillé pour recevoir les rappels et détecter les cartes."),
    (() => { const v = h("span.muted", "…"); appVersion().then((x) => (v.textContent = "Version " + x)); return h("div.field", h("span", "Mises à jour"), h("div.row", v, h("button.small", { onclick: () => checkForUpdate(true) }, "Rechercher une mise à jour"))); })(),
    h("div.field", h("span", "Cache des vignettes et aperçus"), h("div.row", cache, h("button.small", { onclick: async () => { await api.clearCache(); cache.textContent = "0 Ko"; toast("Cache vidé", "ok"); } }, "Vider"))),
  );
}

function paniers(): HTMLElement {
  return h("div",
    h("p.muted.small", "Chaque couleur a un nom et un dossier. « Copier → » dans un panier copie les fichiers de cette couleur dans ce dossier, à l'intérieur du projet. Deux couleurs vont toujours dans un dossier à part, dans PHOTOS RETOUCHEES, pour ne pas partir avec les photos brutes : la verte (« À livrer ») et la bleue (« Réseaux sociaux »)."),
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
    !vols.length ? h("p.muted", "Aucun disque Studio 8 Sélection branché.") : null,
    ...vols.map((v) => driveEditor(v)),
    unknown.length ? h("div.card.soft", h("div.small.muted", "Autres disques branchés"), ...unknown.map((v) => h("div.row", h("span.grow", v.name), rolePicker(v)))) : null,
  );
}

function driveEditor(v: Volume, draft?: DriveConfig): HTMLElement {
  const c: DriveConfig = draft ?? structuredClone(v.config!);
  const l = c.layout;
  const hint = h("div.hint.drive-ex");
  const rawRoot = () => l.rawInRoot !== false;
  const example = () => {
    const at = (key: string, name: string) => [l.photos, (l.categories.find((x) => x.key === key) ?? l.categories[0])?.folder, ...shootFolderPath("2026-12-12", name, l, key)].filter(Boolean).join(" › ");
    const extra = rawRoot() ? l.photoSubdirs : l.photoSubdirs.slice(1);
    hint.replaceChildren(
      h("div", "Client : " + at("client", "Awa") + (rawRoot() ? " (photos directement dedans" : ` › ${l.photoSubdirs[0] ?? ""} (photos`) + (extra.length ? `, avec ${extra.join(", ")})` : ")")),
      h("div", "Mariage : " + at("mariage", "Stella")),
      h("div", "Ses retouches, à part : " + exportFolderPath("2026-12-12", "Stella", l).join(" › ")));
  };
  example();
  const inp = (val: string, set: (s: string) => void, cls = "", placeholder = "") => h("input" + cls, { type: "text", value: val, placeholder, oninput: (e: Event) => set((e.target as HTMLInputElement).value) });
  return h("div.card.drive",
    h("div.row", h("strong.grow", c.name), h("span.tag." + c.role, c.role === "archive" ? "Archive" : "Baladeur"), h("span.muted.small", v.path)),
    h("div.grid2",
      h("label.field", h("span", "Nom"), inp(c.name, (s) => (c.name = s))),
      h("label.field", h("span", "Rôle"), h("select", { onchange: (e: Event) => (c.role = (e.target as HTMLSelectElement).value as never) }, h("option", { value: "baladeur", selected: c.role === "baladeur" }, "Baladeur"), h("option", { value: "archive", selected: c.role === "archive" }, "Archive"))),
      h("label.field", h("span", "Dossier photos"), inp(l.photos, (s) => (l.photos = s))),
      h("label.field", h("span", "Dossier vidéos"), inp(l.videos, (s) => (l.videos = s))),
      h("label.field", h("span", "Dossier des photos retouchées"), inp(l.photoExports ?? "", (s) => { l.photoExports = s.trim() || "PHOTOS RETOUCHEES"; example(); }, "", "PHOTOS RETOUCHEES")),
      h("label.field", h("span", "Dossier des vidéos exportées"), inp(l.videoExports ?? "", (s) => { l.videoExports = s.trim() || "VIDEOS EXPORTEES"; example(); }, "", "VIDEOS EXPORTEES"))),
    h("p.hint", "Ces deux dossiers sont à part, à la racine du disque : quand vous supprimez les photos brutes d'un projet terminé, vos retouches et vos vidéos finales restent."),
    h("div.small.muted", "Types de projets : dossier" + (layoutTree(l) === "jour" ? "" : " et nom des dossiers préparés")),
    ...l.categories.map((cat) => h("div.row", h("span.w80", CATEGORY_LABEL[cat.key]), inp(cat.folder, (s) => { cat.folder = s; example(); }), layoutTree(l) === "jour" ? null : inp(cat.prefix, (s) => (cat.prefix = s)))),
    h("label.field", h("span", "Rangement des séances"), h("select", { onchange: (e: Event) => {
      l.tree = (e.target as HTMLSelectElement).value as "jour" | "semaine" | "mois"; l.weekly = l.tree === "semaine";
      // Pas de dossiers préparés (« Client 1 »…) en rangement par client et date : un dossier vide du
      // même nom trouvé dans le mois ne doit jamais être renommé à l'import.
      if (l.tree === "jour") l.placeholders = 0;
      // Les dossiers préparés n'existent pas en rangement par client et date : on redessine la carte.
      const card = (e.target as HTMLElement).closest(".card.drive");
      card?.replaceWith(driveEditor(v, c));
    } }, ...([["jour", "Par client et date (Année › Mois › Client - date)"], ["semaine", "Par semaine (ancien)"], ["mois", "Par mois"]] as const).map(([k, t]) =>
      h("option", { value: k, selected: layoutTree(l) === k }, t)))),
    layoutTree(l) === "jour" ? null : h("label.field.inline", h("span", "Dossiers préparés à l'avance"), h("input.num", { type: "number", min: 0, max: 20, value: l.placeholders, oninput: (e: Event) => (l.placeholders = Math.max(0, +(e.target as HTMLInputElement).value || 0)) })),
    h("label.check.block", h("input", { type: "checkbox", checked: rawRoot(), onchange: (e: Event) => {
      l.rawInRoot = (e.target as HTMLInputElement).checked;
      // On redessine : les explications des sous-dossiers changent.
      (e.target as HTMLElement).closest(".card.drive")?.replaceWith(driveEditor(v, c));
    } }), h("span", "Photos directement dans le dossier du client",
      h("span.hint", rawRoot() ? "Les photos et les rushes sont copiés directement dans « Awa - 12 décembre »." : "Les photos vont dans le premier sous-dossier de la liste ci-dessous (ancien rangement)."))),
    h("label.field", h("span", "Sous-dossiers d'un projet photo"), inp(l.photoSubdirs.join(", "), (s) => { l.photoSubdirs = s.split(",").map((x) => x.trim()).filter(Boolean); example(); }, "", "02_SELECTION"),
      h("span.hint", rawRoot() ? "Créés vides à côté des photos. 02_SELECTION reçoit les photos choisies, à ouvrir dans Capture One. Pas de dossier de retouches ici : il partirait avec les photos brutes." : "Le premier reçoit les photos ; les autres sont créés vides.")),
    h("label.field", h("span", "Sous-dossiers d'un projet vidéo"), inp(l.videoSubdirs.join(", "), (s) => { l.videoSubdirs = s.split(",").map((x) => x.trim()).filter(Boolean); example(); }, "", "02_MONTAGE, 03_ASSETS"),
      h("span.hint", rawRoot() ? "Créés vides à côté des rushes. La vidéo finale va dans le dossier à part, pas ici." : "Le premier reçoit les rushes ; les autres sont créés vides.")),
    hint,
    h("div.row",
      h("button.small", { onclick: () => cleanUnused(v) }, "Supprimer les dossiers vides…"),
      h("button.primary.small", { onclick: async () => { try { await api.saveDriveConfig(v.path, c); toast("Disque enregistré", "ok"); refreshVolumes(); } catch (e) { toast(String(e), "err"); } } }, "Enregistrer")));
}

function online(): HTMLElement {
  const o = settings.online;
  const status = h("span.muted.small");
  const field = (label: string, key: "url" | "token" | "studio", type: string, ph: string, hint?: string) =>
    h("label.field", h("span", label), h("input", { type, value: o[key], placeholder: ph, oninput: (e: Event) => { o[key] = (e.target as HTMLInputElement).value.trim(); saveSettings(); status.textContent = ""; } }), hint ? h("span.hint", hint) : null);
  return h("div",
    h("p", "Envoyez à un client un lien où il choisit lui-même ses photos (depuis son téléphone). Studio 8 Sélection met en ligne des copies légères avec filigrane, puis copie les originaux choisis dans le dossier Sélection du projet."),
    field("Adresse du serveur", "url", "url", "https://planche-selection.….workers.dev"),
    field("Clé du serveur", "token", "password", "Clé secrète", "Donnée une seule fois à l'installation du serveur. Elle reste sur cet ordinateur : ne la partagez qu'avec vos collaborateurs."),
    field("Nom du studio (affiché au client)", "studio", "text", "Studio 8"),
    h("div.row", h("button.small", { onclick: async () => {
      status.textContent = "Test…";
      try { await api.onlinePing({ url: o.url, token: o.token }); status.textContent = "✓ Connexion réussie"; status.className = "ok-text small"; }
      catch (e) { status.textContent = "✕ " + e; status.className = "err-text small"; }
    } }, "Tester la connexion"), status),
    h("label.field", h("span", "Espace en ligne pour les photos"), h("select", { onchange: (e: Event) => { o.maxGo = +(e.target as HTMLSelectElement).value; saveSettings(); } },
      ...[10, 50, 100, 200, 500].map((n) => h("option", { value: n, selected: n === o.maxGo }, n === 10 ? "10 Go : gratuit" : `${n} Go : jusqu'à ${(Math.round((n - 10) * 0.0185 * settings.ia.fcfa / 10) * 10).toLocaleString("fr-FR")} FCFA par mois`))),
      h("span.hint", "Les 10 premiers Go sont gratuits. Au-delà, Cloudflare vous fait payer seulement la place vraiment utilisée. L'application ne dépasse jamais votre choix.")),
    h("p.muted.small", "Ensuite : Projets → « En ligne » pour faire choisir le client, « Livrer au client » pour envoyer les photos finies."));
}

function claude(): HTMLElement {
  return h("div",
    h("p", "Claude aide à classer les imports (type et nom du projet) et à trier les séries (flou, yeux fermés, doublons, meilleures images). Il propose ; vous décidez."),
    h("label.field", h("span", "Clé API Anthropic"), h("input", { type: "password", value: settings.claudeKey, placeholder: "sk-ant-…", oninput: (e: Event) => { settings.claudeKey = (e.target as HTMLInputElement).value.trim(); saveSettings(); } }),
      h("span.hint", "À créer sur console.anthropic.com (facturée à l'usage, séparément de l'abonnement Claude). Elle reste sur cet ordinateur.")),
    organizeModelField(),
    h("p.muted.small", "Seules des vignettes réduites (512 px) et les noms de fichiers sont envoyés à Claude, et uniquement quand vous cliquez sur un bouton ✦."));
}

/** Retouche IA : la clé Google du photographe, le modèle Nano Banana et la taille rendue, avec le prix. */
function retoucheIa(): HTMLElement {
  const o = settings.ia;
  const status = h("span.small.muted");
  const price = h("p");
  const note = h("span.hint");
  const size = h("select", { onchange: () => { o.size = (size as HTMLSelectElement).value; save(); } }) as HTMLSelectElement;
  const model = h("select", { onchange: () => { o.model = (model as HTMLSelectElement).value; save(); } },
    IA_MODELS.map((m) => h("option", { value: m.id, selected: m.id === o.model }, m.name))) as HTMLSelectElement;
  const paint = () => {
    const m = iaModel(o.model);
    size.replaceChildren(...Object.keys(m.sizes).map((k) => h("option", { value: k, selected: k === o.size }, `${k} : ${iaMoney(m.sizes[k], o.fcfa)}`)));
    note.textContent = m.note + (m.mask ? "" : " Il refait toute l'image : pas de retouche limitée à une zone.");
    price.replaceChildren("Chaque envoi coûtera environ ", h("strong", iaMoney(iaPrice(o), o.fcfa)), ", payé directement à Google. Le prix exact est affiché avant chaque envoi.");
  };
  const save = () => { Object.assign(o, iaClean(o)); saveSettings(); status.textContent = ""; paint(); };
  paint();
  return h("div",
    h("p", "La retouche IA envoie la photo (ou seulement la zone à retoucher) à Google, avec votre propre clé : vous payez Google directement, sans intermédiaire."),
    h("label.field", h("span", "Clé Google AI Studio"), h("input", { type: "password", value: o.googleKey, placeholder: "AIza…", autocomplete: "off", oninput: (e: Event) => { o.googleKey = (e.target as HTMLInputElement).value.trim(); saveSettings(); status.textContent = ""; } }),
      h("span.hint", "À créer sur aistudio.google.com, avec le paiement activé (ces modèles n'ont pas de formule gratuite). Elle reste sur cet ordinateur.")),
    h("label.field", h("span", "Modèle"), model, note),
    h("label.field", h("span", "Taille de l'image rendue"), size, h("span.hint", "Plus grand = plus de détail, plus cher et plus lent. 2K suffit pour une zone (visage, cheveux) ; 4K ou 8K pour refaire une image entière.")),
    h("label.field", h("span", "Francs CFA pour 1 dollar"), h("input", { type: "number", min: "100", max: "5000", step: "1", value: String(o.fcfa), onchange: (e: Event) => { o.fcfa = Number((e.target as HTMLInputElement).value); save(); (e.target as HTMLInputElement).value = String(o.fcfa); } })),
    price,
    h("div.row", h("button.small", { onclick: async () => {
      status.textContent = "Test…"; status.className = "small muted";
      try { const n = await api.iaKeyTest(o.googleKey, o.model); status.textContent = `✓ Clé reconnue par Google (${n}). Rien n'a été dépensé.`; status.className = "ok-text small"; }
      catch (e) { status.textContent = "✕ " + e; status.className = "err-text small"; }
    } }, "Tester la clé"), status),
    h("p.muted.small", "Le test vérifie la clé, pas le paiement : si le paiement n'est pas activé chez Google, le premier envoi sera refusé et rien ne sera débité. Google indique ne pas utiliser les photos des comptes payants pour entraîner ses modèles."));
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
    ["Espace ou Entrée", "Visionneuse plein écran"], ["Z", "Zoom 100 % (visionneuse)"], ["C", "Comparer 2 à 4 photos sélectionnées"],
    ["Flèches, Maj+flèches", "Se déplacer, étendre la sélection"], ["Ctrl/Cmd + A, D", "Tout sélectionner, désélectionner"],
    ["Ctrl/Cmd + Z", "Annuler"], ["Ctrl/Cmd + Maj + C", "Copier vers…"], ["Ctrl/Cmd + E", "Exporter en JPEG"], ["Ctrl/Cmd + F", "Rechercher"],
    ["Suppr", "Mettre à la corbeille"], ["Tab", "Masquer les panneaux"], ["Retour arrière", "Dossier parent"], ["F5", "Actualiser"],
  ];
  return h("dl.keys", ...rows.flatMap(([k, d]) => [h("dt", h("kbd", k)), h("dd", d)]));
}
