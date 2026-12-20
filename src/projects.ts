// Écran « Projets » : délais de livraison, comptes à rebours, rappels, archivage.
import { api, C1Summary, Category, listen, notify, Project, ProjectEntry, reveal, Status } from "./api";
import { publishTeam } from "./team";
import { deliveryDialog } from "./delivery";
import { editFollowDialog, followLine, step } from "./suivi";
import { editDeadlineDialog, elapsed, leftDays } from "./deadline";
import { fetchSelection, galleryChip, onlineReady, openGallery, selCache } from "./online";
import { ago, app, CATEGORY_ICON, CATEGORY_LABEL, confirmBox, fmtDate, h, modal, plural, progressBar, saveSettings, settings, STATUS_LABEL, toast, ymd } from "./ui";

const DAY = 86_400_000;

/** Un projet photo et sa vidéo (même import) sont regroupés. */
export interface Group { id: string; main: ProjectEntry; parts: ProjectEntry[] }

export function daysLeft(p: ProjectEntry): number | null {
  if (!p.deadlineDays || p.status === "livre") return null;
  return leftDays(p);
}
export function touched(p: ProjectEntry): boolean {
  return p.lastActivity > p.created + 10 * 60_000 || p.lastFileChange > p.created + 10 * 60_000;
}
function lastTouch(p: ProjectEntry): number { return Math.max(p.lastActivity, p.lastFileChange > p.created ? p.lastFileChange : 0); }

export class Projects {
  root: HTMLElement;
  list: ProjectEntry[] = [];
  filter: "all" | Category = "all";
  showDelivered = false;
  loading = false;

  constructor(root: HTMLElement) {
    this.root = root;
    app.onChange(() => this.refresh());
  }

  async refresh() {
    this.c1Cache.clear();
    this.loading = true;
    this.render();
    try { this.list = await api.listProjects(); } catch (e) { toast("Projets illisibles : " + e, "err"); }
    this.loading = false;
    this.render();
    checkReminders(this.list);
    this.publish();
  }

  /** Tableau d'équipe : publie une fois les avancements Capture One lus. */
  async publish() {
    const photos = this.list.filter((p) => p.media !== "video" && !this.c1Cache.has(p.path) && (settings.team.dir || p.deliverCount));
    for (const p of photos) this.c1Cache.set(p.path, await api.c1Summary(p.path).catch(() => null));
    followReminders(this.list, this.c1Cache);
    this.pollSelections();
    if (settings.team.dir && settings.team.name) publishTeam(this.list, this.c1Cache);
  }

  /** Sélections en ligne : relues en arrière-plan, notification quand le client valide. */
  async pollSelections() {
    if (!onlineReady()) return;
    const today = ymd(new Date());
    for (const p of this.list.filter((x) => x.gallery?.id && !x.gallery.appliedAt && x.status !== "livre")) {
      const s = await fetchSelection(p);
      const key = "sel:" + p.id;
      if (s?.validated && settings.notify && !settings.notified[key]) {
        settings.notified[key] = today; saveSettings();
        notify("Studio 8 Sélection · sélection reçue", `${p.client || p.name} a choisi ${plural(s.picked.length, "photo")}. Ouvrez Projets → En ligne pour la récupérer.`);
      }
    }
    this.render();
  }

  groups(): Group[] {
    const m = new Map<string, ProjectEntry[]>();
    for (const p of this.list) (m.get(p.id) ?? m.set(p.id, []).get(p.id)!).push(p);
    return [...m.entries()].map(([id, parts]) => ({ id, parts, main: parts.find((p) => p.media === "photo") ?? parts[0] }));
  }

  render() {
    const gs = this.groups();
    const open = gs.filter((g) => g.main.status !== "livre");
    const late = open.filter((g) => (daysLeft(g.main) ?? 1) < 0);
    const soon = open.filter((g) => { const d = daysLeft(g.main); return d !== null && d >= 0 && d <= 3; });
    const untouched = open.filter((g) => g.main.category !== "perso" && !g.parts.some(touched));
    const shown = gs
      .filter((g) => (this.filter === "all" || g.main.category === this.filter) && (this.showDelivered || g.main.status !== "livre"))
      .sort((a, b) => (daysLeft(a.main) ?? 9999) - (daysLeft(b.main) ?? 9999) || b.main.created - a.main.created);

    this.root.replaceChildren(h("div.proj",
      h("div.proj-head",
        h("h2", "Projets"),
        h("div.grow"),
        h("div.seg", ...(["all", "client", "evenement", "mariage", "perso"] as const).map((f) => h("button" + (this.filter === f ? ".on" : ""), { onclick: () => { this.filter = f; this.render(); } }, f === "all" ? "Tous" : CATEGORY_LABEL[f]))),
        h("label.check", h("input", { type: "checkbox", checked: this.showDelivered, onchange: (e: Event) => { this.showDelivered = (e.target as HTMLInputElement).checked; this.render(); } }), "Afficher les livrés"),
        h("button.icon", { title: "Actualiser", onclick: () => this.refresh() }, "↻")),
      h("div.kpis",
        kpi(late.length, "en retard", "late"), kpi(soon.length, "à livrer sous 3 jours", "warn"),
        kpi(untouched.length, "pas encore touchés", "idle"), kpi(open.length, "en cours", "")),
      !this.loading && !this.list.length ? h("div.card.soft.center",
        h("p.strong", "Aucun projet trouvé sur les disques branchés"),
        h("p.muted", "Chaque dossier rangé dans CLIENT, WEDDING ou PROJET PERSO (sur n'importe quel disque, archive comprise) devient un projet tout seul. Les imports aussi.")) : null,
      this.loading && !this.list.length ? h("div.loading", h("div.spinner"), "Recherche des projets sur les disques…") : null,
      h("div.plist", ...shown.map((g) => this.row(g))),
      !this.loading && this.list.length && !shown.length ? h("p.muted.center", "Aucun projet dans ce filtre. Cochez « Afficher les livrés » pour voir les anciens.") : null,
    ));
  }

  row(g: Group): HTMLElement {
    const p = g.main;
    const left = daysLeft(p);
    const isTouched = g.parts.some(touched);
    const pill = p.status === "livre" ? h("span.pill.ok", "Livré " + (p.deliveredAt ? fmtDate(p.deliveredAt) : ""))
      : left === null ? h("span.pill", "Sans délai")
        : h("span.pill" + (left < 0 ? ".late" : left <= 2 ? ".warn" : ""), left < 0 ? `En retard · ${plural(-left, "jour")}` : left === 0 ? "Aujourd'hui" : `J-${left}`);
    const bar = p.deadlineDays && p.status !== "livre"
      ? h("div.tl", h("div.tl-fill" + ((left ?? 1) < 0 ? ".late" : (left ?? 9) <= 2 ? ".warn" : ""), { style: `width:${Math.min(100, Math.max(3, elapsed(p) * 100))}%` }))
      : null;
    const statusSel = h("select.small", { onchange: (e: Event) => this.setStatus(g, (e.target as HTMLSelectElement).value as Status) },
      ...Object.entries(STATUS_LABEL).map(([v, t]) => h("option", { value: v, selected: p.status === v }, t)));
    const archives = app.archives();
    return h("div.prow." + p.category,
      h("div.pcat", { title: CATEGORY_LABEL[p.category] }, CATEGORY_ICON[p.category]),
      h("div.pmain",
        h("div.pname", p.name, p.client && !p.name.includes(p.client) ? h("span.muted", " · " + p.client) : null),
        h("div.small.muted",
          CATEGORY_LABEL[p.category], " · shooting du ", p.shootDate ? fmtDate(new Date(p.shootDate + "T12:00").getTime()) : "?", " · ", p.driveName,
          " · ", g.parts.map((x) => `${x.media === "video" ? "vidéo" : "photos"} (${x.fileCount})`).join(" + ")),
        bar,
        this.c1Badge(g),
        galleryChip(p, selCache.get(p.path)),
        h("div.small" + (isTouched || p.status === "livre" ? ".muted" : ".idle-text"), isTouched ? "Dernière activité " + ago(Math.max(...g.parts.map(lastTouch))) : p.status === "livre" ? "" : "Pas encore touché depuis l'import · " + ago(p.created)),
      ),
      h("div.pside",
        pill,
        statusSel,
        h("div.row",
          h("button.small", { title: "Ouvrir pour trier", onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: p.path })) }, "Ouvrir"),
          p.category !== "perso" ? h("button.small", { title: "Photos à livrer et personne qui retouche", onclick: () => this.editFollow(g) }, "Suivi") : null,
          p.media !== "video" ? h("button.small" + (p.gallery?.id ? ".on" : ""), { title: "Envoyer un lien au client pour qu'il choisisse ses photos", onclick: () => openGallery(p, () => this.render()) }, "En ligne") : null,
          p.media !== "video" && p.category !== "perso" ? h("button.small", { title: "Comparer le dossier Livraison avec la sélection du client", onclick: () => deliveryDialog(p.path, p.name, async () => {
            await api.updateProject(p.path, { status: "livre", deliveredAt: Date.now() }).then(() => toast("Projet marqué livré", "ok"), (e) => toast("Échec : " + e, "err"));
            this.refresh();
          }) }, "Livraison") : null,
          h("button.small", { title: "Changer le délai (express, délai supplémentaire…), compté depuis le jour du shooting", onclick: () => this.editDeadline(g) }, "Délai"),
          h("button.small", { title: "Afficher dans le Finder / l'Explorateur", onclick: () => reveal(p.path) }, "⧉"),
          p.status === "livre" && archives.length ? h("button.small", { title: "Copier ce projet sur le disque d'archive", onclick: () => this.archive(g) }, p.archivedAt ? "Archivé ✓" : "Archiver") : null)),
    );
  }

  c1Cache = new Map<string, C1Summary | null>();
  /** Avancement de la retouche (Capture One), lu en arrière-plan. */
  c1Badge(g: Group): HTMLElement {
    const part = g.parts.find((x) => x.media !== "video");
    const el = h("div.c1-wrap");
    const fill = (c: C1Summary | null) => {
      const follow = followLine(g.main, c);
      const pct = c && c.total ? Math.round((c.edited / c.total) * 100) : 0;
      el.replaceChildren(
        follow ?? h("span"),
        c && c.total && c.edited && !g.main.deliverCount ? h("div.small.c1-prog", h("span", `✎ Retouche ${c.edited}/${c.total}`, c.exported ? ` · ✓ ${c.exported} exportées` : ""), h("span.mini-bar", h("span", { style: `width:${pct}%` }))) : h("span"));
    };
    if (!part) { fill(null); return el; }
    if (this.c1Cache.has(part.path)) fill(this.c1Cache.get(part.path)!);
    else { fill(null); api.c1Summary(part.path).then((c) => { this.c1Cache.set(part.path, c); fill(c); }, () => this.c1Cache.set(part.path, null)); }
    return el;
  }

  editFollow(g: Group) {
    const part = g.parts.find((x) => x.media !== "video");
    editFollowDialog(g.main, part ? this.c1Cache.get(part.path) : null, (patch) => {
      this.save(g, patch);
      if (part) this.c1Cache.delete(part.path);
      toast("Suivi enregistré", "ok");
      this.publish();
    });
  }

  /** N'envoie que les champs modifiés : le reste est relu sur le disque. */
  async save(g: Group, patch: Partial<Project>) {
    for (const part of g.parts) {
      Object.assign(part, patch);
      await api.updateProject(part.path, patch).catch((e) => toast("Échec : " + e, "err"));
    }
    this.render();
  }

  setStatus(g: Group, s: Status) {
    this.save(g, { status: s, deliveredAt: s === "livre" ? Date.now() : null, lastActivity: Date.now() });
    toast(`${g.main.name} : ${STATUS_LABEL[s]}`, "ok");
  }

  editDeadline(g: Group) {
    editDeadlineDialog(g.main, (patch) => {
      this.save(g, patch);
      delete settings.notified[g.id]; saveSettings();
      toast(patch.deadlineDays ? "Nouveau délai : " + plural(patch.deadlineDays, "jour") + " après le shooting" : "Délai retiré", "ok");
    });
  }

  async archive(g: Group) {
    const archives = app.archives();
    const target = archives[0];
    if (!(await confirmBox("Archiver", `Copier « ${g.main.name} » (${g.parts.length > 1 ? "photos et vidéos" : g.main.media === "video" ? "vidéos" : "photos"}) sur ${target.config!.name} ? La copie est vérifiée ; rien n'est supprimé du disque Baladeur.`, "Archiver"))) return;
    const m = modal("Archivage sur " + target.config!.name);
    const prog = progressBar();
    m.body.append(prog.el);
    const off = await listen<{ done: number; total: number; name: string }>("copy-progress", (x) => prog.set(x.done, x.total, x.name));
    try {
      let copied = 0, failed = 0;
      for (const part of g.parts) {
        const r = await api.archiveProject(part.path, target.path);
        copied += r.copied; failed += r.failed.length;
      }
      m.close();
      toast(failed ? `${failed} fichiers en échec pendant l'archivage` : `Archivé et vérifié : ${plural(copied, "fichier")}`, failed ? "err" : "ok", 7000);
      this.refresh();
    } catch (e) { m.close(); toast("Archivage impossible : " + e, "err"); }
    finally { off(); }
  }
}

function kpi(n: number, label: string, cls: string) {
  return h("div.kpi" + (cls ? "." + cls : "") + (n ? "" : ".zero"), h("div.kpi-n", String(n)), h("div.kpi-l", label));
}

/** Rappels : une notification par projet et par jour au maximum. */
export function checkReminders(list: ProjectEntry[]) {
  if (!settings.notify) return;
  const today = ymd(new Date());
  const msgs: string[] = [];
  const seen = new Set<string>();
  for (const p of list) {
    if (seen.has(p.id) || p.status === "livre" || !p.deadlineDays) continue;
    seen.add(p.id);
    if (settings.notified[p.id] === today) continue;
    const left = daysLeft(p)!;
    const parts = list.filter((x) => x.id === p.id);
    const isTouched = parts.some(touched);
    const age = Math.floor((Date.now() - p.created) / DAY);
    let msg = "";
    if (left < 0) msg = `${p.name} : en retard de ${plural(-left, "jour")}`;
    else if (left <= 2) msg = `${p.name} : livraison ${left === 0 ? "aujourd'hui" : `dans ${plural(left, "jour")}`}${isTouched ? "" : ", pas encore touché"}`;
    else if (!isTouched && age >= 2) msg = `${p.name} : pas touché depuis ${plural(age, "jour")} (livraison dans ${plural(left, "jour")})`;
    if (msg) { msgs.push(msg); settings.notified[p.id] = today; }
  }
  if (!msgs.length) return;
  saveSettings();
  if (msgs.length <= 3) msgs.forEach((m) => notify("Studio 8 Sélection · rappel client", m));
  else notify(`Studio 8 Sélection · ${msgs.length} projets à surveiller`, msgs.slice(0, 4).join("\n") + (msgs.length > 4 ? "\n…" : ""));
}

/** Relances du suivi : sélection attendue, retouche finie à livrer. Une fois par jour et par projet. */
export function followReminders(list: ProjectEntry[], c1: Map<string, C1Summary | null>) {
  if (!settings.notify) return;
  const today = ymd(new Date());
  const msgs: string[] = [];
  for (const p of list) {
    if (p.media === "video" || !p.deliverCount || p.status === "livre") continue;
    const key = "suivi:" + p.id;
    if (settings.notified[key] === today) continue;
    const c = c1.get(p.path);
    const st = step(p, c);
    const who = p.assignee ? ` (${p.assignee})` : "";
    const age = Math.floor((Date.now() - p.created) / DAY);
    let msg = "";
    if (st === "pret") msg = `${p.name} : les ${p.deliverCount} photos sont retouchées, prêtes à livrer${who}`;
    else if (st === "retouche" && c) { const l = daysLeft(p); if (l !== null && l <= 3) msg = `${p.name} : retouche ${Math.max(c.selEdited, c.selExported)}/${c.selected}, livraison ${l < 0 ? "en retard" : l === 0 ? "aujourd'hui" : `dans ${plural(l, "jour")}`}${who}`; }
    else if ((st === "selection" || st === "selection_part") && age >= 3) msg = `${p.name} : sélection du client ${c?.selected ? `incomplète (${c.selected}/${p.deliverCount})` : "toujours attendue"}`;
    if (msg) { msgs.push(msg); settings.notified[key] = today; }
  }
  if (!msgs.length) return;
  saveSettings();
  if (msgs.length <= 3) msgs.forEach((m) => notify("Studio 8 Sélection · suivi", m));
  else notify(`Studio 8 Sélection · ${msgs.length} projets à suivre`, msgs.slice(0, 4).join("\n") + "\n…");
}
