// Écran « Projets » : délais de livraison, comptes à rebours, rappels, archivage.
import { api, Category, listen, notify, ProjectEntry, reveal, Status } from "./api";
import { ago, app, CATEGORY_ICON, CATEGORY_LABEL, confirmBox, fmtDate, h, modal, plural, progressBar, saveSettings, settings, STATUS_LABEL, toast, ymd } from "./ui";

const DAY = 86_400_000;

/** Un projet photo et sa vidéo (même import) sont regroupés. */
export interface Group { id: string; main: ProjectEntry; parts: ProjectEntry[] }

export function daysLeft(p: ProjectEntry): number | null {
  if (!p.deadlineDays || p.status === "livre") return null;
  return Math.ceil((p.created + p.deadlineDays * DAY - Date.now()) / DAY);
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
    this.loading = true;
    this.render();
    try { this.list = await api.listProjects(); } catch (e) { toast("Projets illisibles : " + e, "err"); }
    this.loading = false;
    this.render();
    checkReminders(this.list);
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
    const vols = app.volumes.filter((v) => v.config);

    this.root.replaceChildren(h("div.proj",
      h("div.proj-head",
        h("h2", "Projets"),
        h("div.grow"),
        h("div.seg", ...(["all", "client", "mariage", "perso"] as const).map((f) => h("button" + (this.filter === f ? ".on" : ""), { onclick: () => { this.filter = f; this.render(); } }, f === "all" ? "Tous" : CATEGORY_LABEL[f]))),
        h("label.check", h("input", { type: "checkbox", checked: this.showDelivered, onchange: (e: Event) => { this.showDelivered = (e.target as HTMLInputElement).checked; this.render(); } }), "Afficher les livrés"),
        h("button.icon", { title: "Actualiser", onclick: () => this.refresh() }, "↻")),
      h("div.kpis",
        kpi(late.length, "en retard", "late"), kpi(soon.length, "à livrer sous 3 jours", "warn"),
        kpi(untouched.length, "pas encore touchés", "idle"), kpi(open.length, "en cours", "")),
      !vols.length ? h("div.card.soft.center",
        h("p.strong", "Aucun disque Planche branché"),
        h("p.muted", "Les projets sont enregistrés sur vos disques externes. Branchez votre disque Baladeur ou d'archive pour les voir ici.")) : null,
      this.loading && !this.list.length ? h("div.loading", h("div.spinner"), "Recherche des projets sur les disques…") : null,
      h("div.plist", ...shown.map((g) => this.row(g))),
      !this.loading && vols.length && !shown.length ? h("p.muted.center", "Aucun projet ici. Importez un shooting pour démarrer un compte à rebours.") : null,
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
      ? h("div.tl", h("div.tl-fill" + ((left ?? 1) < 0 ? ".late" : (left ?? 9) <= 2 ? ".warn" : ""), { style: `width:${Math.min(100, Math.max(3, ((Date.now() - p.created) / (p.deadlineDays * DAY)) * 100))}%` }))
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
        h("div.small" + (isTouched || p.status === "livre" ? ".muted" : ".idle-text"), isTouched ? "Dernière activité " + ago(Math.max(...g.parts.map(lastTouch))) : p.status === "livre" ? "" : "Pas encore touché depuis l'import · " + ago(p.created)),
      ),
      h("div.pside",
        pill,
        statusSel,
        h("div.row",
          h("button.small", { title: "Ouvrir pour trier", onclick: () => window.dispatchEvent(new CustomEvent("planche:open", { detail: p.path })) }, "Ouvrir"),
          p.category !== "perso" ? h("button.small", { title: "Changer le délai (ex. délai supplémentaire accordé au client)", onclick: () => this.editDeadline(g) }, "Délai") : null,
          h("button.small", { title: "Afficher dans le Finder / l'Explorateur", onclick: () => reveal(p.path) }, "⧉"),
          p.status === "livre" && archives.length ? h("button.small", { title: "Copier ce projet sur le disque d'archive", onclick: () => this.archive(g) }, p.archivedAt ? "Archivé ✓" : "Archiver") : null)),
    );
  }

  async save(g: Group, change: (p: ProjectEntry) => void) {
    for (const part of g.parts) {
      change(part);
      const { path, drivePath: _d, driveName: _n, lastFileChange: _l, fileCount: _f, ...proj } = part;
      await api.updateProject(path, proj).catch((e) => toast("Échec : " + e, "err"));
    }
    this.render();
  }

  setStatus(g: Group, s: Status) {
    this.save(g, (p) => { p.status = s; p.deliveredAt = s === "livre" ? Date.now() : null; p.lastActivity = Date.now(); });
    toast(`${g.main.name} : ${STATUS_LABEL[s]}`, "ok");
  }

  editDeadline(g: Group) {
    const p = g.main;
    const m = modal("Délai de livraison · " + p.name);
    const input = h("input.num", { type: "number", min: 1, max: 365, value: p.deadlineDays ?? settings.deadlines[p.category] ?? 7 }) as HTMLInputElement;
    const due = h("div.muted");
    const upd = () => { due.textContent = "Livraison prévue le " + fmtDate(p.created + (+input.value || 0) * DAY); };
    input.addEventListener("input", upd); upd();
    m.body.append(h("p.muted.small", "Compté à partir de l'import (" + fmtDate(p.created) + ")."),
      h("div.row", ...[7, 10, 14, 21, 30].map((d) => h("button.small", { onclick: () => { input.value = String(d); upd(); } }, d === 14 ? "2 semaines" : d + " j"))),
      h("label.field.inline", h("span", "Délai"), input, h("span", "jours")), due);
    m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => {
      const v = Math.max(1, +input.value || 7);
      this.save(g, (x) => { x.deadlineDays = v; });
      delete settings.notified[g.id]; saveSettings();
      m.close(); toast("Nouveau délai : " + plural(v, "jour"), "ok");
    } }, "Enregistrer"));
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
    if (seen.has(p.id) || p.status === "livre" || p.category === "perso" || !p.deadlineDays) continue;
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
  if (msgs.length <= 3) msgs.forEach((m) => notify("Planche · rappel client", m));
  else notify(`Planche · ${msgs.length} projets à surveiller`, msgs.slice(0, 4).join("\n") + (msgs.length > 4 ? "\n…" : ""));
}
