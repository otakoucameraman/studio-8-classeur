import "./dom-patch";
import "./style.css";
import { api, dirname, type Entry, focusWindow, isTauri, listen, notify } from "./api";
import { Browser } from "./browser";
import { Library } from "./library";
import { Importer } from "./importer";
import { Projects } from "./projects";
import { Studio } from "./studio";
import { Develop } from "./develop/view";
import { Looks } from "./looks";
import { Team } from "./team";
import { Assistant } from "./assistant";
import { afterUpdate, setBusyCheck, setTabCheck, startUpdateChecks, updateButton } from "./updates";
import { keepFresh, occupied } from "./fresh";
import { askDrive, cleanUnused, legacyEmptyDirs, openSettings, refreshVolumes } from "./settings-view";
import { icon } from "./icons";
import { claudeWorking } from "./background";
import { runningJobs } from "./jobs";
import { checkPendingDiskPlans, diskExamIdle, diskNews, diskOrganizerMenuItems, diskWindowOpen, isSystemDisk, queueDiskExam } from "./diskorg";
import { contextMenu } from "./menu";
import { app, h, loadSettings, saveSettings, settings, toast } from "./ui";

type Tab = "projets" | "bibliotheque" | "trier" | "developper" | "retouche" | "looks" | "importer" | "studio" | "equipe" | "assistant";

async function main() {
  await loadSettings();
  const views = { projets: h("main.view"), bibliotheque: h("main.view"), trier: h("main.view.browser"), developper: h("main.view.dev"), looks: h("main.view.lk"), importer: h("main.view"), studio: h("main.view"), equipe: h("main.view"), assistant: h("main.view") };
  const tabBtns = new Map<Tab, HTMLElement>();
  const show = (t: Tab) => {
    // « Retouche » est le même écran que « Développer », sur la même photo : seul le panneau change.
    const page = t === "retouche" ? "developper" : t;
    (Object.keys(views) as (keyof typeof views)[]).forEach((k) => views[k].classList.toggle("active", k === page));
    tabBtns.forEach((b, k) => b.classList.toggle("on", k === t));
    const from = nowTab; nowTab = t; if (t !== "assistant") lastTab = t;
    if (t === "projets") projects.refresh();
    if (t === "bibliotheque") library.show();
    if (page === "developper") { develop.setMode(t === "retouche"); void develop.show(browser.view, browser.view[browser.cur]?.path ?? null); } else develop.hide();
    if (t === "looks") {
      looks.show();
      // Depuis Développer ou Retouche : la photo ouverte suit, avec ce qui a été fait dessus.
      if (from === "developper" || from === "retouche") void develop.handToLooks((s) => looks.say(s)).then((r) => { if (r) looks.open([r.path], r.back, r.fresh); else looks.say(""); });
    } else looks.hide();
    if (t === "studio") studio.show(); else studio.hide();
    if (t === "equipe") team.show();
    if (t === "assistant") assistant.show();
    if (t === "trier") setTimeout(() => { browser.layout(); browser.render(true); browser.grid.focus(); }, 0);
  };
  const drivesBox = h("div.drives");
  const top = h("header.top",
    h("div.brand", h("span.logo"), "Studio 8 Sélection"),
    h("nav.tabs", ...([["projets", "Mes projets", "Délais et livraisons"], ["bibliotheque", "Bibliothèque", "Parcourir, regarder et ranger tous les fichiers"], ["trier", "Trier", "Regarder, noter et ranger les photos"], ["developper", "Développer", "Lumière, couleurs, contraste, calques et masques"], ["retouche", "Retouche", "Peau, yeux, dents, maquillage, cheveux, barbe et tatouages"], ["looks", "Looks", "Studio 8 : pellicules, tirages, objectifs, grain et montage vidéo"], ["importer", "Importer", "Copier une carte ou un dossier"], ["studio", "En connecté", "Shooter avec l'appareil branché"], ["equipe", "Équipe", "Les projets de toute l'équipe"], ["assistant", "Assistant", "Claude trie, vérifie, range et fait le point"]] as [Tab, string, string][]).map(([k, label, tip]) => {
      const b = h("button.tab-" + k, { onclick: () => show(k), title: tip }, icon(k), h("span", label)); tabBtns.set(k, b); return b;
    })),
    h("div.grow"), drivesBox,
    updateButton(),
    h("button.icon.settings-btn", { title: "Réglages", onclick: () => openSettings() }, icon("reglages")));
  document.body.append(top, views.projets, views.bibliotheque, views.trier, views.developper, views.looks, views.importer, views.studio, views.equipe, views.assistant);

  const projects = new Projects(views.projets);
  const browser = new Browser(views.trier);
  const library = new Library(views.bibliotheque, browser);
  let lastTab: Tab = "projets", nowTab: Tab = "projets";
  const develop = new Develop(views.developper);
  const looks = new Looks(views.looks);
  const importer = new Importer(views.importer);
  const studio = new Studio(views.studio);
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
  const reloadBrowser = () => { if (browser.folder) browser.open(browser.folder).catch(() => {}); };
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
  window.addEventListener("planche:looks", (e) => { const d = (e as CustomEvent<{ paths: string[]; back?: boolean }>).detail; nowTab = "looks"; looks.open(d.paths, d.back); show("looks"); });
  window.addEventListener("planche:develop", (e) => { const d = (e as CustomEvent<{ list: Entry[]; path: string }>).detail; develop.choose(d.list, d.path); show("developper"); });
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
          notify("Studio 8 Sélection", `Carte ${v.name} détectée : prête à importer`);
        }
      }
      // Disque inconnu : l'examen d'abord (avec l'enregistrement dans sa fenêtre), sinon la question du rôle.
    }
    if (!initial) projects.refresh();
    // Un disque rebranché avec un rangement pas terminé : on propose de le reprendre.
    if (!initial && added.length) void checkPendingDiskPlans();
    if (added.length) void examineThenCleanup(added, !initial);
  };
  await listen<{ added: string[]; initial: boolean }>("volumes-changed", (p) => onVolumes(p.added, p.initial));

  await refreshVolumes();
  projects.refresh();
  void checkPendingDiskPlans();
  // Disques déjà branchés au démarrage : examinés une fois, puis le nettoyage des dossiers vides.
  void examineThenCleanup(app.volumes.map((v) => v.path), false);
  // Rappels : toutes les heures. Aucun dossier n'est créé d'avance : seulement à l'import.
  setInterval(() => projects.refresh(), 3600_000);
  // La sélection d'un client arrive dans les 5 minutes qui suivent sa validation.
  setInterval(() => void projects.pollSelections(), 5 * 60_000);
  // Un import préparé mais pas lancé compte aussi : ses réponses seraient perdues.
  setBusyCheck(() => importer.busy || !importer.idle() || develop.busy || looks.busy || studio.running || runningJobs > 0 || claudeWorking());
  setTabCheck(() => (Object.keys(views) as (keyof typeof views)[]).find((k) => views[k].classList.contains("active")) ?? "projets");
  startUpdateChecks();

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
  else show((back && back in views ? back : "projets") as Tab);
  if (settings.lastFolder) browser.open(settings.lastFolder).catch(() => {});
  if (!isTauri) document.body.classList.add("demo");
}

main().catch((e) => { document.body.append(h("pre.fatal", String(e?.stack ?? e))); });
