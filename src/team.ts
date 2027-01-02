// Onglet « Équipe » : un tableau des projets de tous les postes, partagé par un
// simple dossier synchronisé (Google Drive, Dropbox, OneDrive…). Pas de serveur.
import { boutonPlus } from "./menu";
import { api, C1Summary, Category, pickFolder, ProjectEntry, Status } from "./api";
import { dueDate, leftDays } from "./deadline";
import { CATEGORY_ICON, CATEGORY_LABEL, ago, fmtDate, h, plural, saveSettings, settings, STATUS_LABEL, toast } from "./ui";

export interface TeamRow {
  id: string; name: string; client: string; category: Category; shootDate: string; created: number;
  deadlineDays: number | null; status: Status; driveName: string; photos: number;
  edited: number | null; exported: number | null; lastActivity: number; member: string; seen: number;
  deliverCount?: number | null; assignee?: string; selected?: number; selEdited?: number; selExported?: number;
}
interface TeamFile { member: string; updated: number; rows: TeamRow[] }

const isFile = (v: unknown): v is TeamFile => !!v && typeof v === "object" && Array.isArray((v as TeamFile).rows) && typeof (v as TeamFile).member === "string";

/** Écrit l'état des projets de ce poste. Les projets d'un disque débranché restent affichés. */
export async function publishTeam(list: ProjectEntry[], c1: Map<string, C1Summary | null>) {
  const { dir, name } = settings.team;
  if (!dir || !name) return;
  const now = Date.now();
  const rows = buildRows(list, c1, name);
  try {
    const mine = (await api.teamRead(dir)).filter(isFile).find((f) => f.member === name);
    for (const old of mine?.rows ?? []) {
      if (!rows.has(old.id) && old.status !== "livre" && now - old.seen < 60 * 86_400_000) rows.set(old.id, old);
    }
    await api.teamPublish(dir, name, { member: name, updated: now, rows: [...rows.values()] } satisfies TeamFile);
  } catch (e) { console.warn("équipe :", e); }
}

function buildRows(list: ProjectEntry[], c1: Map<string, C1Summary | null>, name: string): Map<string, TeamRow> {
  const now = Date.now();
  const rows = new Map<string, TeamRow>();
  for (const p of list) {
    const r = rows.get(p.id);
    const sum = p.media !== "video" ? c1.get(p.path) : undefined;
    if (r) {
      r.photos += p.media === "video" ? 0 : p.fileCount;
      if (sum) Object.assign(r, { edited: sum.edited, exported: sum.exported, selected: sum.selected, selEdited: sum.selEdited, selExported: sum.selExported });
      continue;
    }
    rows.set(p.id, {
      id: p.id, name: p.name, client: p.client ?? "", category: p.category, shootDate: p.shootDate, created: p.created,
      deadlineDays: p.deadlineDays, status: p.status, driveName: p.driveName, photos: p.media === "video" ? 0 : p.fileCount,
      edited: sum?.edited ?? null, exported: sum?.exported ?? null, lastActivity: Math.max(p.lastActivity, p.lastFileChange), member: name, seen: now,
      deliverCount: p.deliverCount ?? null, assignee: p.assignee ?? "", selected: sum?.selected ?? 0, selEdited: sum?.selEdited ?? 0, selExported: sum?.selExported ?? 0,
    });
  }
  return rows;
}

export class Team {
  root: HTMLElement;
  rows: TeamRow[] = [];
  members: TeamFile[] = [];
  filter: "open" | "all" = "open";
  mode: "table" | "cal" = "table";
  who = "";
  month = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })();
  timer = 0;

  constructor(root: HTMLElement) { this.root = root; }

  async show() {
    await this.load();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => { if (this.root.classList.contains("active")) this.load(); }, 60_000);
  }

  local = false;
  /** Formulaire « Partager avec l'équipe » ouvert : un rafraîchissement ne l'efface pas. */
  inSetup = false;

  async load() {
    if (!settings.team.dir || !settings.team.name) {
      // Sans dossier partagé : les projets de cet ordinateur, et une invitation à partager.
      if (this.rows.length && this.local) this.render();
      const list = await api.listProjects().catch(() => [] as ProjectEntry[]);
      const c1 = new Map<string, C1Summary | null>();
      for (const p of list) if (p.media !== "video") c1.set(p.path, await api.c1Summary(p.path).catch(() => null));
      this.local = true;
      this.members = [];
      this.rows = [...buildRows(list, c1, "Ce poste").values()];
      return this.render();
    }
    this.local = false;
    try {
      this.members = (await api.teamRead(settings.team.dir)).filter(isFile);
      this.rows = this.members.flatMap((m) => m.rows.map((r) => ({ ...r, member: m.member })));
    } catch (e) { toast("Dossier d'équipe illisible : " + e, "err"); }
    this.render();
  }

  setup() {
    this.inSetup = true;
    const t = settings.team;
    const dirLabel = h("div.path", t.dir || "Aucun dossier choisi");
    const nameIn = h("input", { type: "text", placeholder: "Ex. Awa, Studio, iMac retouche…", value: t.name }) as HTMLInputElement;
    this.root.replaceChildren(h("div.team-setup",
      h("div.team-hero", h("span.team-ico", "👥"), h("h2", "Travailler en équipe"),
        h("p.muted", "Tout le monde voit les projets de tout le monde : client ou modèle, délai, avancement de la retouche, qui s'en occupe.")),
      h("div.card",
        h("h3", "1. Un dossier partagé"),
        h("p.small.muted", "Créez un dossier dans Google Drive, Dropbox ou OneDrive, partagez-le avec vos collaborateurs, puis choisissez-le ici sur chaque ordinateur."),
        dirLabel,
        h("button", { onclick: async () => { const p = await pickFolder("Dossier partagé de l'équipe"); if (p) { t.dir = p; dirLabel.textContent = p; } } }, "Choisir le dossier…"),
        h("h3", { style: "margin-top:18px" }, "2. Le nom de cet ordinateur ou de la personne"),
        nameIn,
        h("button.primary.big", { onclick: () => {
          t.name = nameIn.value.trim();
          if (!t.dir || !t.name) return toast("Choisissez le dossier et indiquez un nom");
          saveSettings(); toast("Équipe activée", "ok");
          window.dispatchEvent(new CustomEvent("planche:team-publish"));
          this.inSetup = false;
          setTimeout(() => this.load(), 800);
        } }, "Activer l'équipe")),
      h("button", { onclick: () => { this.inSetup = false; this.render(); this.load(); } }, "← Retour au calendrier"),
      h("p.small.muted", "Seuls le nom des projets, les dates et l'avancement sont partagés. Les photos restent sur vos disques.")));
  }

  render() {
    if (this.inSetup) return;
    const q = (this.root.querySelector("input.search") as HTMLInputElement | null)?.value ?? "";
    const rows = this.rows
      .filter((r) => this.filter === "all" || r.status !== "livre")
      .filter((r) => !q || `${r.name} ${r.client} ${r.member} ${r.assignee ?? ""}`.toLowerCase().includes(q.toLowerCase()))
      .filter((r) => !this.who || this.whoOf(r) === this.who)
      .sort((a, b) => (leftDays(a) ?? 9999) - (leftDays(b) ?? 9999) || b.created - a.created);
    const search = h("input.search", { type: "search", placeholder: "Chercher un client, un modèle, un projet, une personne", value: q, oninput: () => this.render() });
    this.root.replaceChildren(h("div.team",
      h("div.proj-head.zone",
        h("h2", this.local ? "Suivi des livraisons" : "Équipe"),
        h("span.muted.small", this.members.map((m) => `${m.member} (${ago(m.updated)})`).join(" · ")),
        h("div.grow"),
        search,
        h("select" + (this.who ? "" : ".av"), { "data-g": "Montrer", "data-nom": "Qui", title: "Qui", onchange: (e: Event) => { this.who = (e.target as HTMLSelectElement).value; this.render(); } },
          h("option", { value: "" }, "Tout le monde"), ...[...new Set(this.rows.map((r) => this.whoOf(r)))].sort().map((n) => h("option", { value: n, selected: this.who === n }, n))),
        h("div.seg", ...([["table", "☰ Tableau"], ["cal", "▦ Calendrier"]] as const).map(([v, t]) => h("button" + (this.mode === v ? ".on" : ""), { onclick: () => { this.mode = v; this.render(); } }, t))),
        h("div.seg.av", { "data-g": "Montrer" }, ...([["open", "En cours"], ["all", "Tout"]] as const).map(([v, t]) => h("button" + (this.filter === v ? ".on" : ""), { onclick: () => { this.filter = v; this.render(); } }, t))),
        h("button.icon.av", { title: "Actualiser", onclick: () => this.load() }, "↻"),
        h("button.small" + (this.local ? ".primary" : ""), { title: "Dossier partagé et nom de ce poste", onclick: () => this.setup() }, this.local ? "Partager avec l'équipe…" : "Réglages équipe"), boutonPlus(undefined, ".si")),
      this.local ? h("div.card.soft.small", "Ces projets sont ceux de cet ordinateur. Pour voir ceux de vos collaborateurs, cliquez sur « Partager avec l'équipe » et choisissez un dossier Google Drive ou Dropbox commun.") : null,
      this.mode === "cal" ? this.calendar(rows) : rows.length ? h("div.team-table-wrap", h("table.team-table",
        h("thead", h("tr", ...["", "Projet", "Shooting", "Livraison", "Statut", "Sélection", "Retouche", "Qui", "Disque"].map((t) => h("th", t)))),
        h("tbody", ...rows.map((r) => this.row(r))))) :
        h("p.muted.center", { style: "margin-top:40px" }, "Aucun projet partagé pour l'instant. Ouvrez « Mes projets » sur chaque poste pour publier les siens."),
    ));
    if (q) { const s = this.root.querySelector("input.search") as HTMLInputElement; s.focus(); s.setSelectionRange(q.length, q.length); }
  }

  /** Calendrier des livraisons : chaque projet le jour où il doit être livré. */
  calendar(rows: TeamRow[]): HTMLElement {
    const m = this.month;
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7)); // lundi
    const byDay = new Map<string, TeamRow[]>();
    for (const r of rows) {
      const d = dueDate(r);
      if (d === null) continue;
      const k = new Date(d).toDateString();
      (byDay.get(k) ?? byDay.set(k, []).get(k)!).push(r);
    }
    const today = new Date().toDateString();
    const cells: HTMLElement[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const items = byDay.get(d.toDateString()) ?? [];
      cells.push(h("div.cal-day" + (d.getMonth() !== m.getMonth() ? ".out" : "") + (d.toDateString() === today ? ".today" : ""),
        h("div.cal-n", String(d.getDate())),
        ...items.map((r) => {
          const sel = r.selected ?? 0, done = Math.max(r.selEdited ?? 0, r.selExported ?? 0);
          const ready = r.status === "livre" || (sel > 0 && done >= sel);
          return h("div.cal-item." + r.category + (ready ? ".ready" : "") + (r.status !== "livre" && (leftDays(r) ?? 0) < 0 ? ".late" : ""),
            { title: `${r.name}\n${CATEGORY_LABEL[r.category]} · ${STATUS_LABEL[r.status]}${r.deliverCount ? `\n${r.deliverCount} photos à livrer` : ""}${sel ? ` · ${done}/${sel} retouchées` : ""}\n${this.whoOf(r)}` },
            h("span.cal-name", (ready ? "✓ " : "") + r.name), h("span.cal-who", this.whoOf(r)));
        })));
    }
    const label = m.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    const go = (n: number) => { this.month = new Date(m.getFullYear(), m.getMonth() + n, 1); this.render(); };
    return h("div.cal",
      h("div.cal-head", h("button", { onclick: () => go(-1) }, "‹"), h("h3.cal-title", label), h("button", { onclick: () => go(1) }, "›"),
        h("button.small", { onclick: () => { const d = new Date(); this.month = new Date(d.getFullYear(), d.getMonth(), 1); this.render(); } }, "Aujourd'hui"),
        h("div.grow"), h("span.small.muted", "Chaque projet apparaît le jour de sa livraison. ✓ = retouche finie.")),
      h("div.cal-grid", ...["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map((d) => h("div.cal-wd", d)), ...cells));
  }

  whoOf(r: TeamRow): string { return r.assignee || (this.local ? "À attribuer" : r.member); }

  row(r: TeamRow): HTMLElement {
    const left = r.status === "livre" ? null : leftDays(r);
    const due = dueDate(r);
    // Avec une sélection client, la retouche se compte sur la sélection.
    const sel = r.selected ?? 0;
    const doneSel = Math.max(r.selEdited ?? 0, r.selExported ?? 0);
    const base = sel ? sel : r.photos;
    const done = sel ? doneSel : r.edited;
    const pct = done !== null && base ? Math.min(100, Math.round((done / base) * 100)) : null;
    const n = r.deliverCount ?? 0;
    return h("tr." + r.category,
      h("td", h("span.pcat-mini." + r.category, { title: CATEGORY_LABEL[r.category] }, CATEGORY_ICON[r.category])),
      h("td", h("div.strong", r.name), r.client && (r.category === "perso" || !r.name.includes(r.client)) ? h("div.small.muted", r.category === "perso" ? "Modèle : " + r.client : r.client) : null),
      h("td.small", r.shootDate ? fmtDate(new Date(r.shootDate + "T12:00").getTime()) : "?"),
      h("td", r.status === "livre" ? h("span.pill.ok", "Livré") : left === null ? h("span.small.muted", "Sans délai") :
        h("span.pill" + (left < 0 ? ".late" : left <= 2 ? ".warn" : ""), { title: due ? "Livraison le " + fmtDate(due) : "" }, left < 0 ? `Retard ${plural(-left, "jour")}` : left === 0 ? "Aujourd'hui" : `J-${left}`)),
      h("td.small", STATUS_LABEL[r.status]),
      h("td", !n ? h("span.small.muted", sel ? String(sel) : "—") : h("span.fchip" + (sel >= n ? ".ok" : sel ? ".warn" : ""), sel ? `${sel}/${n}` : `0/${n} · attendue`)),
      h("td", pct === null ? h("span.small.muted", "—") : h("div.c1-prog", h("span" + (sel && doneSel >= sel ? ".ok-text" : ""), sel && doneSel >= sel ? `✓ ${done}/${base}` : `${done}/${base}`), h("span.mini-bar", h("span", { style: `width:${pct}%` })))),
      h("td", h("span.member", this.whoOf(r)), r.assignee && r.assignee !== r.member ? h("div.small.muted", /^ce poste$/i.test(r.member) ? "sur ce poste" : "poste " + r.member) : null),
      h("td.small.muted", r.driveName));
  }
}
