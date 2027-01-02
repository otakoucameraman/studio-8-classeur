import "./dom-patch";
import "./style.css";
import { demarrerRapports, noterEcran, signaler } from "./rapports";
import { api, dirname, type Entry, focusWindow, type Kind, isTauri, listen, notify } from "./api";
import { Browser } from "./browser";
import { type Item, Library } from "./library";
import { Importer } from "./importer";
import { Projects } from "./projects";
import { Studio } from "./studio";
import { type LookHost, LooksPage } from "./looks-page";
import { SauvegardePage, veillerSauvegardes } from "./sauvegarde";
import { Team } from "./team";
import { Assistant } from "./assistant";
import { afterUpdate, setBusyCheck, setTabCheck, startUpdateChecks, updateButton } from "./updates";
import { Accueil } from "./accueil";
import { affichage, boutonFenetres, ecran, panneau, type Regard } from "./ecrans";
import { findButton } from "./find";
import { keepFresh, occupied } from "./fresh";
import { checkCuts } from "./reunir";
import { askDrive, cleanUnused, legacyEmptyDirs, openSettings, refreshVolumes } from "./settings-view";
import { icon } from "./icons";
import { claudeWorking } from "./background";
import { runningJobs } from "./jobs";
import { checkPendingDiskPlans, diskExamIdle, diskNews, diskOrganizerMenuItems, diskWindowOpen, isSystemDisk, queueDiskExam } from "./diskorg";
import { suivreRapports } from "./rapports-vue";
import { boutonPlus, contextMenu } from "./menu";
import { app, h, loadSettings, saveSettings, settings, toast, touchesPage } from "./ui";

type Tab = "accueil" | "projets" | "bibliotheque" | "trier" | "looks" | "importer" | "studio" | "sauvegarde" | "equipe" | "assistant";

/** Une phrase par écran, en affichage simple : la première chose à savoir. */
const AIDE: Record<Tab, string> = {
  accueil: "Cliquez sur ce que vous voulez faire. Le bouton « Accueil » vous ramène toujours ici.",
  importer: "Répondez aux questions, de haut en bas. Vos photos sont copiées et vérifiées ; la carte n'est pas vidée.",
  trier: "Cliquez sur une photo, puis appuyez sur 1 à 5 pour la noter, X pour la rejeter, Espace pour la voir en grand.",
  looks: "Touchez un effet à droite, réglez-le, puis « Enregistrer la photo ». Votre photo d'origine n'est jamais changée.",
  projets: "Une ligne par shooting. Le bouton à droite fait la prochaine étape.",
  bibliotheque: "« Par nom » : vos clients de A à Z. « Par mois » : vos photos mois par mois, sans rien déplacer. Espace montre une photo en grand.",
  studio: "Branchez l'appareil avec son câble, écrivez le nom, puis « Démarrer le shooting ».",
  sauvegarde: "Une copie de tout votre disque sur un autre. La première fois est longue ; ensuite, seulement ce qui a changé.",
  equipe: "Qui fait quoi, et pour quand.",
  assistant: "Écrivez ou dites ce que vous voulez, avec vos mots. Rien n'est supprimé sans votre accord.",
};
const AIDE_MONTAGE = "Ajoutez vos vidéos avec « + Importer », coupez avec « Couper ici », puis « Exporter ».";

async function main() {
  demarrerRapports("principal");
  await loadSettings();
  const views = { accueil: h("main.view"), projets: h("main.view"), bibliotheque: h("main.view"), trier: h("main.view.browser"), looks: h("main.view"), importer: h("main.view"), studio: h("main.view"), sauvegarde: h("main.view"), equipe: h("main.view"), assistant: h("main.view") };
  const tabBtns = new Map<Tab, HTMLElement>();
  const show = (t: Tab) => {
    // En quittant Looks, l'onglet d'où viennent les photos se place sur celle qu'on y regardait.
    if (t !== "looks") looks.hide();
    (Object.keys(views) as Tab[]).forEach((k) => views[k].classList.toggle("active", k === t));
    tabBtns.forEach((b, k) => b.classList.toggle("on", k === t));
    if (t !== "assistant") lastTab = t;
    noterEcran(t);
    if (t === "accueil") accueil.render();
    aider(t);
    if (t === "projets") projects.refresh();
    if (t === "bibliotheque") library.show();
    if (t === "trier" || t === "bibliotheque") source = t;
    if (t === "looks") void looks.show(hosts[source]);
    if (t === "studio") studio.show(); else studio.hide();
    if (t === "sauvegarde") void sauvegarde.show();
    if (t === "equipe") team.show();
    if (t === "assistant") assistant.show();
    if (t === "trier") setTimeout(() => { browser.layout(); browser.render(true); browser.repaint(); browser.scrollIntoView(browser.cur); browser.grid.focus(); }, 0);
  };
  const drivesBox = h("div.drives.av", { "data-g": "Voir un disque" });
  /** Onglets rangés dans « Menu » en affichage simple, avec le nom qu'ils y prennent. */
  const RANGES: Partial<Record<Tab, string>> = { bibliotheque: "Bibliothèque (tous mes fichiers)", studio: "Shooter branché (En connecté)", sauvegarde: "Sauvegarde (copier tout un disque)", equipe: "Équipe", assistant: "Assistant Claude" };
  const top = h("header.top.zone",
    h("div.brand", h("span.logo"), "Sixtine Studio 8"),
    h("nav.tabs", ...([["accueil", "Accueil", "Que voulez-vous faire ?"], ["projets", "Mes projets", "Délais et livraisons"], ["bibliotheque", "Bibliothèque", "Parcourir, regarder et ranger tous les fichiers"], ["trier", "Trier", "Regarder, noter et ranger les photos"], ["looks", "Looks", "Pellicules, tirages, objectifs et grain sur les photos et vidéos choisies dans Trier ou dans la Bibliothèque"], ["importer", "Importer", "Copier une carte ou un dossier"], ["studio", "En connecté", "Shooter avec l'appareil branché"], ["sauvegarde", "Sauvegarde", "Garder une copie de tout un disque, et reprendre un fichier d'avant"], ["equipe", "Équipe", "Les projets de toute l'équipe"], ["assistant", "Assistant", "Claude trie, vérifie, range et fait le point"]] as [Tab, string, string][]).map(([k, label, tip]) => {
      const b = h("button.tab-" + k + (k === "accueil" ? ".si" : RANGES[k] ? ".av" : ""), { onclick: () => show(k), title: tip, "data-g": "Aller à", "data-nom": RANGES[k] }, icon(k), h("span", label)); tabBtns.set(k, b); return b;
    })),
    h("div.grow"), findButton(), drivesBox,
    updateButton(), boutonFenetres(),
    boutonPlus(() => [], ".si.menu-btn", "☰ Menu"),
    h("button.icon.settings-btn.av", { title: "Réglages", onclick: () => openSettings() }, icon("reglages")),
    // Jamais à l'écran : seulement une ligne du « Menu ».
    h("button.av.si", { onclick: () => affichage("complet") }, "Affichage complet (tous les boutons)"));
  const aide = h("span.grow");
  const aider = (t: Tab) => { aide.textContent = t === "looks" && looks.monte ? AIDE_MONTAGE : AIDE[t]; };
  window.addEventListener("planche:aide", () => { if (views.looks.classList.contains("active")) aider("looks"); });
  const annuler = () => views.looks.classList.contains("active") ? looks.annuler() : void browser.undoLast().then(() => { if (library.visible) library.refresh(); });
  document.body.append(top, h("div.aide-bar.si", h("span.ampoule", "💡"), aide, h("button", { title: "Annule la dernière chose faite (Cmd/Ctrl + Z)", onclick: annuler }, "↶ Annuler")), views.accueil, views.projets, views.bibliotheque, views.trier, views.looks, views.importer, views.studio, views.sauvegarde, views.equipe, views.assistant);

  addEventListener("keydown", touchesPage, true);
  const projects = new Projects(views.projets);
  const browser = new Browser(views.trier);
  const library = new Library(views.bibliotheque, browser);
  let lastTab: Tab = "projets";
  const looks = new LooksPage(views.looks);
  const accueil = new Accueil(views.accueil, projects, {
    importer: (c) => { show("importer"); if (c && importer.idle()) importer.start(c); }, trier: () => show("trier"), looks: () => show("looks"), montage: () => { show("looks"); void looks.montage(true); }, studio: () => show("studio"), projets: () => show("projets"),
  });
  window.addEventListener("planche:affichage", () => { if (settings.affichage !== "simple" && views.accueil.classList.contains("active")) show("projets"); });
  // Looks travaille sur les photos de Trier ou de la Bibliothèque : le dernier des deux qu'on a regardé.
  type Source = "trier" | "bibliotheque"; let source = "trier" as Source;
  const hosts: Record<Source, LookHost> = {
    trier: {
      name: "Trier", now: () => ({ list: browser.view, cur: browser.view[browser.cur]?.path ?? null, sel: [...browser.sel] }),
      rate: (l, rating) => browser.applyMeta(l as Entry[], { rating }, false), label: (l, label) => browser.applyMeta(l as Entry[], { label }, false),
      point: (path) => browser.point(path), back: () => show("trier"),
    },
    bibliotheque: {
      name: "Bibliothèque", now: () => ({ list: library.shown.filter((x): x is typeof x & { kind: Kind } => !!x.kind), cur: library.shown[library.cur]?.path ?? null, sel: [...library.sel] }),
      rate: (l, n) => library.rate(n, l as Item[]), label: (l, c) => library.setLabel(l as Item[], c),
      point: (path) => library.point(path), back: () => show("bibliotheque"),
    },
  };
  // Panneaux réglables, dispositions et deuxième écran (ecrans.ts).
  panneau({ id: "trier.g", nom: "dossiers et filtres", boite: views.trier, base: 236, min: 170 });
  panneau({ id: "trier.d", nom: "informations", boite: views.trier, base: 272, min: 200 });
  panneau({ id: "trier.h", nom: "pellicule", boite: views.trier, base: 132, min: 78, max: 420 });
  panneau({ id: "bibliotheque.g", nom: "dossiers", boite: views.bibliotheque, base: 230, min: 160 });
  panneau({ id: "bibliotheque.d", nom: "aperçu", boite: views.bibliotheque, base: 300, min: 200, hors: "info-off", cacher: (oui) => library.togglePanel(!oui) });
  panneau({ id: "looks.g", nom: "outils", boite: views.looks, base: 78, min: 78, fixe: true });
  panneau({ id: "looks.d", nom: "réglages", boite: views.looks, base: 300, min: 260 });
  panneau({ id: "looks.m", nom: "médias du montage", boite: views.looks, base: 200, min: 130 });
  // Hauteur de la piste vidéo ; plus bas que 40, les pistes de son et d'effets passent dessous et la vidéo gagne leur place.
  panneau({ id: "looks.h", nom: "ligne de montage", boite: views.looks, base: 76, min: -20, max: 320 });
  const importer = new Importer(views.importer);
  const studio = new Studio(views.studio);
  panneau({ id: "studio.g", nom: "réglages du shooting", boite: views.studio.firstElementChild as HTMLElement, base: 360, min: 280, hors: "no-panel", cacher: (oui) => { studio.panel = !oui; studio.paintTools(); studio.layout(); } });
  /** Ce que montre l'onglet ouvert, pour le deuxième écran ; rien de nouveau dans les autres onglets : il garde sa dernière image. */
  const regard = (): Regard | null => {
    const on = (t: Tab) => views[t].classList.contains("active");
    if (on("looks")) return looks.regard();
    if (on("studio")) return studio.regard();
    const src = on("trier") ? "trier" as const : on("bibliotheque") ? "bibliotheque" as const : null; if (!src) return null;
    const host = hosts[src], { list, cur, sel } = host.now(), choix = new Set(sel), big = src === "trier" ? browser.viewer?.targets()[0]?.path : library.quick?.path, one = list.find((e) => e.path === (big ?? cur)) ?? null, l = one ? [one] : [];
    return { cur: one, sel: choix.size > 1 ? list.filter((e) => choix.has(e.path)) : l, liste: list, direct: false, montage: false, aller: (p) => host.point(p), noter: (n) => void host.rate(l, n), colorer: (c) => void host.label(l, c) };
  };
  ecran.brancher(regard);
  const sauvegarde = new SauvegardePage(views.sauvegarde);
  const team = new Team(views.equipe);
  const assistant = new Assistant(views.assistant, () => {
    if (lastTab === "bibliotheque") return library.context();
    const f = browser.folder;
    if (!f) return { text: "", label: "" };
    const sel = browser.view.filter((e) => browser.sel.has(e.path));
    const lines = [`Dossier ouvert dans Trier : ${f}`];
    if (browser.project) lines.push(`Projet de ce dossier : ${browser.project[1].name} (${browser.project[0]})`);
    if (sel.length) lines.push(`Fichiers sélectionnés (${sel.length}) :`, ...sel.slice(0, 200).map((e) => e.path));
    const name = f.split(/[\\/]/).pop();
    return { text: lines.join("\n"), label: `« ${name} »` + (sel.length ? ` et ${sel.length} sélectionné(s)` : "") };
  });
  // Ce que Claude a changé se voit tout de suite dans Trier.
  const reloadBrowser = () => { if (browser.folder) void browser.reload([browser.folder]); };
  listen("agent-changed", reloadBrowser);
  listen("agent-changed", () => window.dispatchEvent(new Event("planche:fs-changed")));
  window.addEventListener("planche:agent-done", reloadBrowser);
  window.addEventListener("planche:agent-ask", () => { if (!document.hasFocus()) { notify("Claude attend votre accord", "Ouvrez l'onglet Assistant pour autoriser ou refuser."); } });
  window.addEventListener("planche:ask-claude", (e) => { show("assistant"); assistant.input.value = (e as CustomEvent<string>).detail; assistant.send(); });
  window.addEventListener("planche:team-publish", () => projects.publish());
  window.addEventListener("planche:settings", (e) => openSettings((e as CustomEvent<string>).detail));
  // Le tableau d'équipe se met à jour tout seul, même sans ouvrir « Mes projets ».
  setInterval(() => { if (settings.team.dir) projects.refresh(); }, 10 * 60_000);

  app.onChange(() => {
    drivesBox.replaceChildren(...app.volumes.map((v) =>
      h("span.drive-chip." + (v.config?.role ?? "carte"), { title: v.path, onclick: () => { if (v.isCard && !v.config) { show("importer"); importer.start(v.path); } else { show("trier"); browser.openTree(v.path); } },
        // Clic droit sur un disque : le ranger en entier avec Claude.
        oncontextmenu: async (ev: MouseEvent) => { if (v.isCard) return; ev.preventDefault(); const news = await diskNews(v.path).catch(() => null); contextMenu(ev, diskOrganizerMenuItems(v.path, news)); } },
        v.isCard && !v.config ? "▣ " : v.config?.role === "archive" ? "⛁ " : "⛀ ", v.config?.name ?? v.name)));
  });

  window.addEventListener("focus", () => { void browser.refreshMarks(); void library.refreshMarks(); });
  window.addEventListener("planche:show-picked", (e) => { show("trier"); const p = (e as CustomEvent<string>).detail; browser.openTree(dirname(p)); void browser.showPicked(p); });
  window.addEventListener("planche:looks", () => show("looks"));
  // Depuis Looks : la photo dans son dossier, dans l'un ou l'autre onglet.
  window.addEventListener("planche:reveal", (e) => { const { to, path } = (e as CustomEvent<{ to: "trier" | "bibliotheque"; path: string }>).detail; show(to); void (to === "trier" ? browser : library).reveal(path); });
  // Une carte, plusieurs personnes : leurs photos ensemble, chacune restant dans son dossier.
  window.addEventListener("planche:open-many", (e) => { show("trier"); void browser.openMany((e as CustomEvent<{ dir: string; base: string; name: string }[]>).detail); });
  window.addEventListener("planche:mois-ouvrir", (e) => { const { id, q } = (e as CustomEvent<{ id: string; q: string }>).detail; show("bibliotheque"); void library.openMonth(id, q); });
  window.addEventListener("planche:open", (e) => { show("trier"); const p = (e as CustomEvent<string>).detail; browser.openTree(dirname(p)); browser.open(p); });

  // Après la mise à jour (rangement Année › Mois › Jour › Client) : on propose UNE fois par disque
  // de supprimer les dossiers vides créés par l'ancienne version. Rien n'est supprimé sans clic.
  // Seuls les dossiers de l'ancienne disposition sont proposés (jamais les dossiers vides d'une session
  // Capture One ou d'un client créé à la main). « Plus tard » : reproposé au prochain démarrage.
  let offering = false;
  const later = new Set<string>();
  const offerCleanup = async () => {
    if (offering || !isTauri) return;
    offering = true;
    try {
      for (const v of app.volumes) {
        if (!v.config || settings.cleanupOffered.includes(v.config.id) || later.has(v.config.id)) continue;
        const found = await api.unusedDirs(v.path).catch(() => null);
        if (!found) continue; // disque illisible : on réessaiera au prochain branchement
        const id = v.config.id;
        const decided = () => { if (!settings.cleanupOffered.includes(id)) { settings.cleanupOffered.push(id); saveSettings(); } };
        const dirs = legacyEmptyDirs(v, found);
        if (!dirs.length) { decided(); continue; }
        later.add(id); // pas deux fois pendant cette session
        // Une seule fenêtre à la fois : les autres disques seront proposés au prochain branchement ou démarrage.
        await cleanUnused(v, { dirs, decided });
        break;
      }
    } finally { offering = false; }
  };

  // Examen au branchement : c'est la PREMIÈRE chose proposée pour un disque (pas une carte, pas le disque
  // système), avant le nettoyage des dossiers vides. Une fois par branchement : un disque débranché puis
  // rebranché est réexaminé (« Plus tard » redemande au prochain branchement).
  const examined = new Set<string>();
  // Attend la fermeture de la fenêtre ouverte en dernier (askDrive ne rend pas la main).
  const waitClosed = () => new Promise<void>((r) => {
    const el = [...document.querySelectorAll(".backdrop")].pop();
    if (!el) return r();
    const t = setInterval(() => { if (!el.isConnected) { clearInterval(t); r(); } }, 250);
  });
  const examine = (paths: string[], askNew: boolean): Promise<void> | null => {
    let last: Promise<void> | null = null;
    for (const path of paths) {
      const v = app.volumes.find((x) => x.path === path);
      if (!v || v.isCard || isSystemDisk(path) || examined.has(path)) continue;
      examined.add(path);
      last = queueDiskExam(path, {
        onRegistered: () => projects.refresh(),
        // Rien à ranger (ou « Ne plus demander ») sur un disque inconnu : on demande seulement son rôle.
        otherwise: async () => {
          const cur = app.volumes.find((x) => x.path === path);
          if (!askNew || !cur || cur.config || settings.ignoredDrives.includes(cur.name + "|" + cur.path)) return;
          await focusWindow(); askDrive(cur, () => projects.refresh()); await waitClosed();
        },
      });
    }
    return last;
  };
  const examineThenCleanup = async (paths: string[], askNew: boolean) => {
    const q = examine(paths, askNew);
    if (q) { await focusWindow(); await q; }
    // Le nettoyage vient après tout examen en cours ou en file (un autre disque peut être en train
    // d'être examiné : la carte qu'on vient d'insérer n'en lance pas, mais ne passe pas devant) ;
    // jamais par-dessus une fenêtre d'examen ou de rangement ouverte.
    await diskExamIdle();
    if (!diskWindowOpen()) void offerCleanup();
  };

  // Disques : branchement, débranchement.
  const onVolumes = async (added: string[], initial: boolean) => {
    await refreshVolumes();
    for (const p of [...examined]) if (!app.volumes.some((v) => v.path === p)) examined.delete(p);
    for (const path of added) {
      const v = app.volumes.find((x) => x.path === path);
      if (!v) continue;
      if (v.config) { if (!initial) toast(`${v.config.name} branché`, "info"); }
      else if (v.isCard) {
        if (!initial) {
          await focusWindow();
          // On n'écrase pas un import en cours ou un formulaire déjà rempli.
          if (importer.idle()) { show("importer"); importer.start(v.path); }
          else toast(`Carte ${v.name} détectée : elle apparaîtra dans « Changer de source » une fois l'import en cours terminé.`, "info", 8000);
          notify("Sixtine Studio 8", `Carte ${v.name} détectée : prête à importer`);
        }
      }
      // Disque inconnu : l'examen d'abord (avec l'enregistrement dans sa fenêtre), sinon la question du rôle.
    }
    if (!initial) projects.refresh();
    // Un disque rebranché avec un rangement pas terminé : on propose de le reprendre.
    if (!initial && added.length) { void checkPendingDiskPlans(); void checkCuts(); }
    if (added.length) { void examineThenCleanup(added, !initial); veillerSauvegardes(); }
  };
  await listen<{ added: string[]; initial: boolean }>("volumes-changed", (p) => onVolumes(p.added, p.initial));

  await refreshVolumes();
  projects.refresh();
  void checkPendingDiskPlans();
  void checkCuts();
  // Disques déjà branchés au démarrage : examinés une fois, puis le nettoyage des dossiers vides.
  void examineThenCleanup(app.volumes.map((v) => v.path), false);
  veillerSauvegardes();
  // Disques restés branchés plusieurs jours : proposé chaque jour, une fois.
  setInterval(() => veillerSauvegardes(), 3600_000);
  // Rappels : toutes les heures. Aucun dossier n'est créé d'avance : seulement à l'import.
  setInterval(() => projects.refresh(), 3600_000);
  // La sélection d'un client arrive dans les 5 minutes qui suivent sa validation.
  setInterval(() => void projects.pollSelections(), 5 * 60_000);
  // Un import préparé mais pas lancé compte aussi : ses réponses seraient perdues.
  setBusyCheck(() => importer.busy || !importer.idle() || looks.busy || studio.running || runningJobs > 0 || claudeWorking());
  setTabCheck(() => (Object.keys(views) as (keyof typeof views)[]).find((k) => views[k].classList.contains("active")) ?? "projets");
  affichage();
  startUpdateChecks();
  suivreRapports();

  // Le dossier affiché et les projets s'actualisent tout seuls.
  keepFresh(() => (library.visible && library.cwd ? { path: library.cwd, deep: library.deep, refresh: () => library.autoRefresh() }
    : views.trier.classList.contains("active") && browser.folder ? { path: browser.folder, deep: browser.recursive, refresh: () => browser.autoRefresh() } : null));
  let projectsAt = Date.now();
  const freshProjects = async (after: number) => {
    if (!views.projets.classList.contains("active") || projects.loading || occupied() || Date.now() - projectsAt < after) return;
    projectsAt = Date.now();
    const top = views.projets.scrollTop;
    await projects.refresh();
    views.projets.scrollTop = top;
  };
  setInterval(() => void freshProjects(110_000), 15_000);
  window.addEventListener("focus", () => void freshProjects(20_000));

  const back = await afterUpdate().catch(() => null);
  const card = app.volumes.find((v) => v.isCard && !v.config);
  if (card) { show("importer"); importer.start(card.path); }
  else show((back && back in views ? back : settings.affichage === "simple" ? "accueil" : "projets") as Tab);
  if (settings.lastFolder) browser.open(settings.lastFolder).catch(() => {});
  if (!isTauri) document.body.classList.add("demo");
}

main().catch((e) => { signaler("js", e); document.body.append(h("pre.fatal", String(e?.stack ?? e))); });
