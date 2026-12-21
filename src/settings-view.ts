// Réglages et enregistrement des disques.
import { appVersion, checkForUpdate } from "./updates";
import { api, Category, COLORS, DriveConfig, setAutostart, Volume } from "./api";
import { app, CATEGORY_LABEL, fmtSize, h, modal, saveSettings, settings, toast, accessHelp } from "./ui";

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

/** Liste les dossiers vides créés d'avance sur un disque et les supprime après accord. */
export async function cleanUnused(v: Volume) {
  if (!v.config) return toast("Dites d'abord si ce disque est un baladeur ou une archive.", "err");
  const m = modal("Dossiers inutilisés · " + v.config.name);
  m.body.append(h("div.loading", h("div.spinner"), "Recherche des dossiers vides…"));
  let dirs: string[];
  try { dirs = await api.unusedDirs(v.path); } catch (e) { m.close(); if (!accessHelp(e)) toast(String(e), "err", 8000); return; }
  const rel = (d: string) => d.slice(v.path.length).replace(/^[\\/]+/, "").replace(/[\\/]/g, " › ");
  m.body.replaceChildren(
    !dirs.length ? h("p", "✓ Aucun dossier vide : tout est propre.")
      : h("div",
        h("p", h("strong", dirs.length + (dirs.length > 1 ? " dossiers vides" : " dossier vide")), " dans ", v.config.layout.photos, " et ", v.config.layout.videos,
          ". Ils ne contiennent aucune photo, aucune vidéo, aucun fichier : rien ne sera perdu."),
        h("div.unused-list", ...dirs.slice(0, 300).map((d) => h("div.small", "📁 ", rel(d)))),
        dirs.length > 300 ? h("p.muted.small", `… et ${dirs.length - 300} autres`) : null));
  m.foot.append(h("button", { onclick: () => m.close() }, dirs.length ? "Annuler" : "Fermer"));
  if (dirs.length) m.foot.append(h("button.primary.danger", { onclick: async (e: Event) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    try {
      const n = await api.removeUnusedDirs(v.path, dirs);
      toast(`${n} ${n > 1 ? "dossiers vides supprimés" : "dossier vide supprimé"}`, "ok");
      window.dispatchEvent(new CustomEvent("planche:refresh-tree"));
    } catch (err) { if (!accessHelp(err)) toast(String(err), "err", 8000); }
    m.close();
  } }, `Supprimer ${dirs.length > 1 ? "les " + dirs.length + " dossiers vides" : "le dossier vide"}`));
}

export function openSettings(tab = "general") {
  const m = modal("Réglages", { wide: true });
  const tabs: [string, string, () => HTMLElement][] = [
    ["general", "Général", general], ["paniers", "Couleurs et paniers", paniers], ["delais", "Délais", delais],
    ["disques", "Disques et dossiers", disques], ["online", "Sélection en ligne", online], ["claude", "Claude", claude], ["raccourcis", "Raccourcis", raccourcis],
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
    h("p.muted.small", "Chaque couleur a un nom et un dossier. « Copier → » dans un panier copie les fichiers de cette couleur dans ce dossier, à l'intérieur du projet."),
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

function driveEditor(v: Volume): HTMLElement {
  const c: DriveConfig = structuredClone(v.config!);
  const l = c.layout;
  const inp = (val: string, set: (s: string) => void, cls = "") => h("input" + cls, { type: "text", value: val, oninput: (e: Event) => set((e.target as HTMLInputElement).value) });
  return h("div.card.drive",
    h("div.row", h("strong.grow", c.name), h("span.tag." + c.role, c.role === "archive" ? "Archive" : "Baladeur"), h("span.muted.small", v.path)),
    h("div.grid2",
      h("label.field", h("span", "Nom"), inp(c.name, (s) => (c.name = s))),
      h("label.field", h("span", "Rôle"), h("select", { onchange: (e: Event) => (c.role = (e.target as HTMLSelectElement).value as never) }, h("option", { value: "baladeur", selected: c.role === "baladeur" }, "Baladeur"), h("option", { value: "archive", selected: c.role === "archive" }, "Archive"))),
      h("label.field", h("span", "Dossier photos"), inp(l.photos, (s) => (l.photos = s))),
      h("label.field", h("span", "Dossier vidéos"), inp(l.videos, (s) => (l.videos = s)))),
    h("div.small.muted", "Types de projets : dossier et nom des dossiers préparés"),
    ...l.categories.map((cat) => h("div.row", h("span.w80", CATEGORY_LABEL[cat.key]), inp(cat.folder, (s) => (cat.folder = s)), inp(cat.prefix, (s) => (cat.prefix = s)))),
    h("div.row.wrap",
      h("label.check", h("input", { type: "checkbox", checked: l.weekly, onchange: (e: Event) => (l.weekly = (e.target as HTMLInputElement).checked) }), "Un dossier par semaine"),
),
    h("label.field", h("span", "Sous-dossiers d'un projet photo"), inp(l.photoSubdirs.join(", "), (s) => (l.photoSubdirs = s.split(",").map((x) => x.trim()).filter(Boolean)))),
    h("label.field", h("span", "Sous-dossiers d'un projet vidéo"), inp(l.videoSubdirs.join(", "), (s) => (l.videoSubdirs = s.split(",").map((x) => x.trim()).filter(Boolean)))),
    h("div.hint", "Exemple : ", `${l.photos}/${l.categories[1]?.folder}/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/${l.categories[1]?.prefix} 1/${l.photoSubdirs[0] ?? ""}`),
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
    h("p.muted.small", "Ensuite : Projets → bouton « En ligne » sur un projet photo."));
}

function claude(): HTMLElement {
  return h("div",
    h("p", "Claude aide à classer les imports (type et nom du projet) et à trier les séries (flou, yeux fermés, doublons, meilleures images). Il propose ; vous décidez."),
    h("label.field", h("span", "Clé API Anthropic"), h("input", { type: "password", value: settings.claudeKey, placeholder: "sk-ant-…", oninput: (e: Event) => { settings.claudeKey = (e.target as HTMLInputElement).value.trim(); saveSettings(); } }),
      h("span.hint", "À créer sur console.anthropic.com (facturée à l'usage, séparément de l'abonnement Claude). Elle reste sur cet ordinateur.")),
    h("p.muted.small", "Seules des vignettes réduites (512 px) et les noms de fichiers sont envoyés à Claude, et uniquement quand vous cliquez sur un bouton ✦."));
}

function raccourcis(): HTMLElement {
  const rows: [string, string][] = [
    ["0 à 5", "Étoiles (0 = aucune)"], ["6 7 8 9 / V", "Rouge, jaune, vert, bleu / violet"], ["X", "Rejeter / annuler le rejet"],
    ["Espace ou Entrée", "Visionneuse plein écran"], ["Z", "Zoom 100 % (visionneuse)"], ["C", "Comparer 2 à 4 photos sélectionnées"],
    ["Flèches, Maj+flèches", "Se déplacer, étendre la sélection"], ["Ctrl/Cmd + A, D", "Tout sélectionner, désélectionner"],
    ["Ctrl/Cmd + Z", "Annuler"], ["Ctrl/Cmd + Maj + C", "Copier vers…"], ["Ctrl/Cmd + E", "Exporter en JPEG"], ["Ctrl/Cmd + F", "Rechercher"],
    ["Suppr", "Mettre à la corbeille"], ["Tab", "Masquer les panneaux"], ["Retour arrière", "Dossier parent"], ["F5", "Actualiser"],
  ];
  return h("dl.keys", ...rows.flatMap(([k, d]) => [h("dt", h("kbd", k)), h("dd", d)]));
}
