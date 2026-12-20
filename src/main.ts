import "./dom-patch";
import "./style.css";
import { api, dirname, focusWindow, isTauri, listen, notify } from "./api";
import { Browser } from "./browser";
import { Importer } from "./importer";
import { Projects } from "./projects";
import { Studio } from "./studio";
import { Team } from "./team";
import { setBusyCheck, startUpdateChecks } from "./updates";
import { askDrive, openSettings, refreshVolumes } from "./settings-view";
import { icon } from "./icons";
import { accessHelp, app, h, loadSettings, settings, toast } from "./ui";

type Tab = "projets" | "trier" | "importer" | "studio" | "equipe";

async function main() {
  await loadSettings();
  const views = { projets: h("main.view"), trier: h("main.view.browser"), importer: h("main.view"), studio: h("main.view"), equipe: h("main.view") };
  const tabBtns = new Map<Tab, HTMLElement>();
  const show = (t: Tab) => {
    (Object.keys(views) as Tab[]).forEach((k) => views[k].classList.toggle("active", k === t));
    tabBtns.forEach((b, k) => b.classList.toggle("on", k === t));
    if (t === "projets") projects.refresh();
    if (t === "studio") studio.show();
    if (t === "equipe") team.show();
    if (t === "trier") setTimeout(() => { browser.layout(); browser.render(true); browser.grid.focus(); }, 0);
  };
  const drivesBox = h("div.drives");
  const top = h("header.top",
    h("div.brand", h("span.logo"), "Planche"),
    h("nav.tabs", ...([["projets", "Mes projets", "Délais et livraisons"], ["trier", "Trier", "Regarder, noter et ranger les photos"], ["importer", "Importer", "Copier une carte ou un dossier"], ["studio", "En connecté", "Shooter avec l'appareil branché"], ["equipe", "Équipe", "Les projets de toute l'équipe"]] as [Tab, string, string][]).map(([k, label, tip]) => {
      const b = h("button.tab-" + k, { onclick: () => show(k), title: tip }, icon(k), h("span", label)); tabBtns.set(k, b); return b;
    })),
    h("div.grow"), drivesBox,
    h("button.icon.settings-btn", { title: "Réglages", onclick: () => openSettings() }, icon("reglages")));
  document.body.append(top, views.projets, views.trier, views.importer, views.studio, views.equipe);

  const projects = new Projects(views.projets);
  const browser = new Browser(views.trier);
  const importer = new Importer(views.importer);
  const studio = new Studio(views.studio);
  const team = new Team(views.equipe);
  window.addEventListener("planche:team-publish", () => projects.publish());
  window.addEventListener("planche:settings", (e) => openSettings((e as CustomEvent<string>).detail));
  // Le tableau d'équipe se met à jour tout seul, même sans ouvrir « Mes projets ».
  setInterval(() => { if (settings.team.dir) projects.refresh(); }, 10 * 60_000);

  app.onChange(() => {
    drivesBox.replaceChildren(...app.volumes.filter((v) => v.config || v.isCard).map((v) =>
      h("span.drive-chip." + (v.config?.role ?? "carte"), { title: v.path, onclick: () => { if (v.isCard && !v.config) { show("importer"); importer.start(v.path); } else { show("trier"); browser.openTree(v.path); } } },
        v.isCard && !v.config ? "▣ " : v.config?.role === "archive" ? "⛁ " : "⛀ ", v.config?.name ?? v.name)));
  });

  window.addEventListener("planche:open", (e) => { show("trier"); const p = (e as CustomEvent<string>).detail; browser.openTree(dirname(p)); browser.open(p); });

  // Disques : branchement, débranchement, préparation des semaines.
  const prepare = async (path: string) => {
    const v = app.volumes.find((x) => x.path === path);
    if (!v?.config || v.config.role !== "baladeur") return;
    try {
      const n = await api.ensureTree(path);
      if (n) { toast(`${v.config.name} : dossiers des semaines à venir prêts`, "ok", 6000); notify("Planche", `${v.config.name} : dossiers des semaines à venir prêts`); }
    } catch (e) { if (!accessHelp(e)) toast(`${v.config.name} : ${e}`, "err"); }
  };
  const onVolumes = async (added: string[], initial: boolean) => {
    await refreshVolumes();
    for (const path of added) {
      const v = app.volumes.find((x) => x.path === path);
      if (!v) continue;
      if (v.config) { await prepare(path); if (!initial) toast(`${v.config.name} branché`, "info"); }
      else if (v.isCard) {
        if (!initial) {
          await focusWindow();
          // On n'écrase pas un import en cours ou un formulaire déjà rempli.
          if (importer.idle()) { show("importer"); importer.start(v.path); }
          else toast(`Carte ${v.name} détectée : elle apparaîtra dans « Changer de source » une fois l'import en cours terminé.`, "info", 8000);
          notify("Planche", `Carte ${v.name} détectée : prête à importer`);
        }
      } else if (!initial && !settings.ignoredDrives.includes(v.name + "|" + v.path)) { await focusWindow(); askDrive(v, () => projects.refresh()); }
    }
    if (!initial) projects.refresh();
  };
  await listen<{ added: string[]; initial: boolean }>("volumes-changed", (p) => onVolumes(p.added, p.initial));

  await refreshVolumes();
  for (const v of app.volumes) if (v.config) prepare(v.path);
  projects.refresh();
  // Rappels et préparation des semaines : toutes les heures.
  setInterval(() => { projects.refresh(); app.volumes.forEach((v) => prepare(v.path)); }, 3600_000);
  setBusyCheck(() => importer.busy || studio.running);
  startUpdateChecks();

  const card = app.volumes.find((v) => v.isCard && !v.config);
  if (card) { show("importer"); importer.start(card.path); }
  else show("projets");
  if (settings.lastFolder) browser.open(settings.lastFolder).catch(() => {});
  if (!isTauri) document.body.classList.add("demo");
}

main().catch((e) => { document.body.append(h("pre.fatal", String(e?.stack ?? e))); });
