// Onglet « Équipe » : un tableau des projets de tous les postes, partagé par un
// simple dossier synchronisé (Google Drive, Dropbox, OneDrive…). Pas de serveur.
import { api, C1Summary, Category, pickFolder, ProjectEntry, Status } from "./api";
import { dueDate, leftDays } from "./deadline";
import { CATEGORY_ICON, CATEGORY_LABEL, ago, fmtDate, h, plural, saveSettings, settings, STATUS_LABEL, toast } from "./ui";

export interface TeamRow {
  id: string; name: string; client: string; category: Category; shootDate: string; created: number;
  deadlineDays: number | null; status: Status; driveName: string; photos: number;
  edited: number | null; exported: number | null; lastActivity: number; member: string; seen: number;
}
interface TeamFile { member: string; updated: number; rows: TeamRow[] }

const isFile = (v: unknown): v is TeamFile => !!v && typeof v === "object" && Array.isArray((v as TeamFile).rows) && typeof (v as TeamFile).member === "string";

/** Écrit l'état des projets de ce poste. Les projets d'un disque débranché restent affichés. */
export async function publishTeam(list: ProjectEntry[], c1: Map<string, C1Summary | null>) {
  const { dir, name } = settings.team;
  if (!dir || !name) return;
  const now = Date.now();
  const rows = new Map<string, TeamRow>();
  for (const p of list) {
    const r = rows.get(p.id);
    const sum = p.media !== "video" ? c1.get(p.path) : undefined;
    if (r) {
      r.photos += p.media === "video" ? 0 : p.fileCount;
      if (sum) { r.edited = sum.edited; r.exported = sum.exported; }
      continue;
    }
    rows.set(p.id, {
      id: p.id, name: p.name, client: p.client ?? "", category: p.category, shootDate: p.shootDate, created: p.created,
      deadlineDays: p.deadlineDays, status: p.status, driveName: p.driveName, photos: p.media === "video" ? 0 : p.fileCount,
      edited: sum?.edited ?? null, exported: sum?.exported ?? null, lastActivity: Math.max(p.lastActivity, p.lastFileChange), member: name, seen: now,
    });
  }
  try {
    const mine = (await api.teamRead(dir)).filter(isFile).find((f) => f.member === name);
    for (const old of mine?.rows ?? []) {
      if (!rows.has(old.id) && old.status !== "livre" && now - old.seen < 60 * 86_400_000) rows.set(old.id, old);
    }
    await api.teamPublish(dir, name, { member: name, updated: now, rows: [...rows.values()] } satisfies TeamFile);
  } catch (e) { console.warn("équipe :", e); }
}

export class Team {
  root: HTMLElement;
  rows: TeamRow[] = [];
  members: TeamFile[] = [];
  filter: "open" | "all" = "open";
  timer = 0;

  constructor(root: HTMLElement) { this.root = root; }

  async show() {
    await this.load();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => { if (this.root.classList.contains("active")) this.load(); }, 60_000);
  }

  async load() {
    if (!settings.team.dir || !settings.team.name) return this.setup();
    try {
      this.members = (await api.teamRead(settings.team.dir)).filter(isFile);
      this.rows = this.members.flatMap((m) => m.rows.map((r) => ({ ...r, member: m.member })));
    } catch (e) { toast("Dossier d'équipe illisible : " + e, "err"); }
    this.render();
  }

  setup() {
    const t = settings.team;
    const dirLabel = h("div.path", t.dir || "Aucun dossier choisi");
    const nameIn = h("input", { type: "text", placeholder: "Ex. Awa, Studio, iMac retouche…", value: t.name }) as HTMLInputElement;
    this.root.replaceChildren(h("div.team-setup",
      h("div.team-hero", h("span.team-ico", "👥"), h("h2", "Travailler en équipe"),
        h("p.muted", "Tout le monde voit les projets de tout le monde : client, délai, avancement de la retouche, qui s'en occupe.")),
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
          setTimeout(() => this.load(), 800);
        } }, "Activer l'équipe")),
      h("p.small.muted", "Seuls le nom des projets, les dates et l'avancement sont partagés. Les photos restent sur vos disques.")));
  }

  render() {
    const q = (this.root.querySelector("input.search") as HTMLInputElement | null)?.value ?? "";
    const rows = this.rows
      .filter((r) => this.filter === "all" || r.status !== "livre")
      .filter((r) => !q || `${r.name} ${r.client} ${r.member}`.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => (leftDays(a) ?? 9999) - (leftDays(b) ?? 9999) || b.created - a.created);
    const search = h("input.search", { type: "search", placeholder: "Chercher un client, un projet, une personne", value: q, oninput: () => this.render() });
    this.root.replaceChildren(h("div.team",
      h("div.proj-head",
        h("h2", "Équipe"),
        h("span.muted.small", this.members.map((m) => `${m.member} (${ago(m.updated)})`).join(" · ")),
        h("div.grow"),
        search,
        h("div.seg", ...([["open", "En cours"], ["all", "Tout"]] as const).map(([v, t]) => h("button" + (this.filter === v ? ".on" : ""), { onclick: () => { this.filter = v; this.render(); } }, t))),
        h("button.icon", { title: "Actualiser", onclick: () => this.load() }, "↻"),
        h("button.small", { title: "Changer le dossier partagé ou le nom", onclick: () => this.setup() }, "Réglages équipe")),
      rows.length ? h("div.team-table-wrap", h("table.team-table",
        h("thead", h("tr", ...["", "Projet", "Shooting", "Livraison", "Statut", "Retouche", "Qui", "Disque"].map((t) => h("th", t)))),
        h("tbody", ...rows.map((r) => this.row(r))))) :
        h("p.muted.center", { style: "margin-top:40px" }, "Aucun projet partagé pour l'instant. Ouvrez « Mes projets » sur chaque poste pour publier les siens."),
    ));
    if (q) { const s = this.root.querySelector("input.search") as HTMLInputElement; s.focus(); s.setSelectionRange(q.length, q.length); }
  }

  row(r: TeamRow): HTMLElement {
    const left = r.status === "livre" ? null : leftDays(r);
    const due = dueDate(r);
    const pct = r.edited !== null && r.photos ? Math.min(100, Math.round((r.edited / r.photos) * 100)) : null;
    return h("tr." + r.category,
      h("td", h("span.pcat-mini." + r.category, { title: CATEGORY_LABEL[r.category] }, CATEGORY_ICON[r.category])),
      h("td", h("div.strong", r.name), r.client && !r.name.includes(r.client) ? h("div.small.muted", r.client) : null),
      h("td.small", r.shootDate ? fmtDate(new Date(r.shootDate + "T12:00").getTime()) : "?"),
      h("td", r.status === "livre" ? h("span.pill.ok", "Livré") : left === null ? h("span.small.muted", "Sans délai") :
        h("span.pill" + (left < 0 ? ".late" : left <= 2 ? ".warn" : ""), { title: due ? "Livraison le " + fmtDate(due) : "" }, left < 0 ? `Retard ${plural(-left, "jour")}` : left === 0 ? "Aujourd'hui" : `J-${left}`)),
      h("td.small", STATUS_LABEL[r.status]),
      h("td", pct === null ? h("span.small.muted", "—") : h("div.c1-prog", h("span", `${r.edited}/${r.photos}`), h("span.mini-bar", h("span", { style: `width:${pct}%` })))),
      h("td", h("span.member", r.member)),
      h("td.small.muted", r.driveName));
  }
}
