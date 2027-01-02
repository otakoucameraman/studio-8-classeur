// Sauvegarde progressive : une copie de tout un disque sur un autre, continuée à chaque branchement, avec
// ses dates d'avant. Le travail est fait par sauvegarde.rs.
import { api, listen, type Passage, pickFolder, type Sauvegarde, type SauveItem, type SauvePlan, type Volume } from "./api";
import { diskExamIdle, isSystemDisk } from "./diskorg";
import { ETAPES, fmtLeft, type Prog, runJob } from "./jobs";
import { askDrive } from "./settings-view";
import { accessHelp, ago, app, confirmBox, fmtSize, h, modal, plural, progressBar, saveSettings, settings, toast, ymd } from "./ui";

const nomDe = (v?: Volume) => v?.config?.name ?? v?.name ?? "";
const aCe = (path: string | null) => app.volumes.find((v) => v.path === path);
/** Le nom d'un passage, à l'heure de l'ordinateur : c'est aussi celui du dossier des anciennes versions. */
const moment = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, "0"); return `${ymd(d)} ${p(d.getHours())}h${p(d.getMinutes())}`; };
const quand = (ms: number) => new Date(ms).toLocaleString("fr-FR", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const duree = (s: number) => (s < 90 ? "une minute" : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} heures`);
const fichiers = (n: number) => plural(n, "fichier");

/** Ce qu'un passage a fait, en une ligne. */
export function resume(p: Passage): string {
  const l = [p.new && plural(p.new, "nouveau", "nouveaux"), p.changed && plural(p.changed, "changé"), p.moved && `${p.moved.toLocaleString("fr-FR")} à une nouvelle place`].filter(Boolean);
  return (l.length ? l.join(", ") : "rien de nouveau") + (p.complete ? "" : " · pas terminé");
}

/** Sauvegardes en cours, par disque protégé (son id) : l'écran les montre même quitté puis rouvert. */
const encours = new Map<string, { job: string; prog: Prog | null; t0: number; src: Volume; dst: Volume }>();
let ecoute: Promise<unknown> | null = null;
const redessine = new Set<() => void>();
const avance = new Set<() => void>();

function suivre(src: Volume, dst: Volume, job: string) {
  encours.set(src.config!.id, { job, prog: null, t0: Date.now(), src, dst });
  ecoute ??= listen<Prog>("copy-progress", (p) => {
    for (const e of encours.values()) if (e.job === p.job) { if (e.prog?.step !== p.step) e.t0 = Date.now(); e.prog = p; avance.forEach((f) => f()); }
  });
}

/** Lance (ou continue) la sauvegarde de `src` sur `dst`. */
export async function sauvegarder(src: Volume, dst: Volume): Promise<void> {
  const id = src.config!.id, nom = nomDe(src);
  if (encours.has(id)) return;
  settings.sauvegardes[id] = { ...settings.sauvegardes[id], vu: ymd(new Date()) }; saveSettings();
  try {
    const r = await runJob(`Sauvegarde de « ${nom} »`, (job) => { suivre(src, dst, job); redessine.forEach((f) => f()); return api.sauvegarder(src.path, dst.path, moment(), job); },
      (x) => (x.paused ? "En pause : rien n'est perdu" : resume(x.head)), false, { label: "Mettre en pause", run: (job) => void api.sauvegardeStop(job) });
    if (r.paused) toast(`Sauvegarde de « ${nom} » en pause. Ce qui est copié reste bon : elle continuera où elle s'est arrêtée.`, "info", 7000);
    else if (r.failed.length) pasCopies(nom, r.failed);
    else toast(`« ${nom} » est sauvegardé sur ${nomDe(dst)} : ${resume(r.head)}.`, "ok", 7000);
  } catch (e) { if (!accessHelp(e)) toast(`Sauvegarde de « ${nom} » arrêtée. ${e}`, "err", 12000); }
  finally { encours.delete(id); redessine.forEach((f) => f()); }
}

function pasCopies(nom: string, l: [string, string][]) {
  const m = modal(`« ${nom} » est sauvegardé, sauf ${plural(l.length, "élément")}`);
  m.body.append(h("p", "Tout le reste est copié et vérifié. Je réessaierai ceux-là la prochaine fois. D'ici là, gardez-les bien sur leur disque."),
    h("div.arc-list", ...l.slice(0, 200).map(([p, why]) => h("div.sv-rate", h("span", p || "Disque"), h("span.small.muted", why)))),
    l.length > 200 ? h("p.small.muted", `… et ${l.length - 200} autres.`) : "");
  m.foot.append(h("div.grow"), h("button.primary", { onclick: () => m.close() }, "D'accord"));
}

// ---------- l'écran ----------

export class SauvegardePage {
  private liste: Sauvegarde[] | null = null;
  private de = ""; private vers = ""; private plan: SauvePlan | null = null; private erreur = ""; private lecture = ""; private vus = 0;
  private nouveau = false;
  constructor(private root: HTMLElement) {
    root.classList.add("sv");
    app.onChange(() => { if (this.la) void this.show(); });
    redessine.add(() => { if (this.la) void this.show(); });
  }
  private get la() { return this.root.classList.contains("active"); }
  async show() {
    this.render();
    try { this.liste = await api.sauvegardes(); } catch (e) { toast("Sauvegardes illisibles : " + e, "err", 8000); this.liste ??= []; }
    // Un disque choisi puis débranché.
    if (this.de && !aCe(this.de)) this.choisir("", this.vers); if (this.vers && !aCe(this.vers)) this.choisir(this.de, "");
    this.render();
  }

  private render() {
    avance.clear();
    if (!this.liste) { this.root.replaceChildren(h("div.sv-page", h("h1", "Sauvegarde"), h("p.muted", "Je regarde vos disques…"))); return; }
    // Une première sauvegarde qui vient de partir n'est pas encore dans la liste lue.
    const l = [...this.liste, ...[...encours].filter(([id]) => !this.liste!.some((s) => s.id === id)).map(([id, e]): Sauvegarde => ({ home: "", archive: e.dst.path, id, name: nomDe(e.src), source: e.src.path, open: true, running: true, runs: [] }))];
    this.root.replaceChildren(h("div.sv-page",
      h("h1", "Sauvegarde"),
      h("p.muted", "Tout votre disque est copié sur un autre, avec les mêmes dossiers. Ensuite, seuls les fichiers nouveaux ou changés sont copiés. Rien n'est jamais effacé de la sauvegarde."),
      ...l.map((s) => this.carte(s)),
      l.length && !this.nouveau ? h("button", { onclick: () => { this.nouveau = true; this.render(); } }, "+ Sauvegarder un autre disque") : this.choix()));
  }

  private carte(s: Sauvegarde) {
    const src = aCe(s.source), dst = aCe(s.archive), fini = [...s.runs].reverse().find((r) => r.complete), dernier = s.runs[s.runs.length - 1], run = encours.get(s.id), rates = fini && !run ? dernier.bad : 0;
    const pref = settings.sauvegardes[s.id];
    return h("section.card.sv-carte",
      h("div.row", h("h2.grow", `${s.name}  →  ${nomDe(dst)}`), s.open && !run ? h("span.sv-etat.attente", "Pas terminée") : rates ? h("span.sv-etat.attente", "Presque tout est à l'abri") : fini && !run ? h("span.sv-etat.ok", "✓ À l'abri") : null),
      run ? this.avancement(run) : h("p", s.open
        ? "Elle s'est arrêtée avant la fin. Ce qui est copié est bon : elle continuera où elle en était."
        : fini ? `Dernière sauvegarde ${ago(dernier.date)} : ${resume(dernier)}. ${fichiers(dernier.files)}, ${fmtSize(dernier.bytes)}.` : "Pas encore commencée."),
      rates ? h("div.row", h("p.grow", `${plural(rates, "élément")} n'${rates > 1 ? "ont" : "a"} pas pu être copié${rates > 1 ? "s" : ""} : je réessaierai.`),
        h("button", { onclick: () => void api.sauvegardePasCopies(s.home, dernier.id).then((l) => pasCopies(s.name, l), (e) => toast(String(e), "err")) }, "Voir la liste")) : null,
      run ? null : h("div.row.sv-actions",
        h("button.primary", { disabled: !src || !dst || s.running, onclick: () => void sauvegarder(src!, dst!) }, "Continuer la sauvegarde"),
        h("button", { disabled: !s.runs.length, onclick: () => remonter(s) }, "Retrouver un fichier d'avant")),
      !src && !run ? h("p.small.muted", `Branchez « ${s.name} » pour continuer.`) : null,
      h("label.check.sv-prop", h("input", { type: "checkbox", checked: !pref?.non, onchange: (e: Event) => { settings.sauvegardes[s.id] = { ...pref, non: !(e.target as HTMLInputElement).checked }; saveSettings(); } }),
        h("span", "Me proposer de continuer quand les deux disques sont branchés (une fois par jour)")));
  }

  private avancement(e: { job: string; prog: Prog | null; t0: number }) {
    const bar = progressBar(), dit = h("span.grow"), reste = h("span.muted");
    const peindre = () => {
      const p = e.prog; if (!p) { dit.textContent = "Ça démarre…"; return; }
      dit.textContent = p.step === "regarde" ? `Je compare les disques… ${fichiers(p.files ?? 0)}` : `${(ETAPES[p.step ?? ""] ?? "").replace(/^j/, "J")} : ${(p.files ?? 0).toLocaleString("fr-FR")} sur ${fichiers(p.totalFiles ?? 0)}`;
      if (p.total) bar.set(p.done, p.total, p.name, true);
      const s = (Date.now() - e.t0) / 1000;
      reste.textContent = p.done > 0 && p.total > p.done && s > 2 ? fmtLeft((s / p.done) * (p.total - p.done)) + " restant" : "";
    };
    peindre(); avance.add(peindre);
    return h("div", h("div.row", dit, reste), bar.el, h("div.row.sv-actions", h("button", { onclick: (ev: Event) => { (ev.currentTarget as HTMLButtonElement).disabled = true; void api.sauvegardeStop(e.job); } }, "Mettre en pause"),
      h("span.small.muted", "Vous pouvez travailler pendant ce temps. Ne débranchez pas les disques sans mettre en pause.")));
  }

  /** Une sauvegarde neuve : deux questions, puis ce que ça va prendre. */
  private choix() {
    const disques = app.volumes.filter((v) => !isSystemDisk(v.path) && (v.config || !v.isCard));
    const bouton = (v: Volume, on: boolean, go: () => void) => h("button.choice" + (on ? ".on" : ""), { onclick: go }, h("strong", nomDe(v)), h("span.small.muted", v.config ? (v.config.role === "archive" ? "Disque d'archive" : "Disque de travail") : "Nouveau disque"));
    const vers = disques.filter((v) => v.path !== this.de).sort((a, b) => Number(b.config?.role === "archive") - Number(a.config?.role === "archive"));
    const src = aCe(this.de), dst = aCe(this.vers), p = this.plan, connu = this.liste!.some((s) => s.id === src?.config?.id && s.archive === this.vers);
    return h("section.card.sv-carte",
      h("h2.pas", h("i", "1"), "Quel disque voulez-vous protéger ?"),
      disques.length ? h("div.choices.two", ...disques.map((v) => bouton(v, v.path === this.de, () => {
        // Sans fiche, il ne serait pas reconnu la prochaine fois.
        if (!v.config) return askDrive(v, () => this.choisir(v.path, this.vers));
        this.choisir(v.path, this.vers === v.path ? "" : this.vers);
      }))) : h("p.muted", "Branchez le disque à protéger et celui qui recevra la copie."),
      src ? [h("h2.pas", h("i", "2"), "Sur quel disque mettre la copie ?"),
        vers.length ? h("div.choices.two", ...vers.map((v) => bouton(v, v.path === this.vers, () => this.choisir(this.de, v.path)))) : h("p.muted", "Branchez un deuxième disque : il apparaîtra ici.")] : null,
      src && dst ? [h("h2.pas", h("i", "3"), connu ? "Continuer la sauvegarde" : "Copier tout le disque"),
        h("div.sv-plan", this.erreur ? h("p.err-text", this.erreur) : p ? this.prevu(p, dst) : h("p.muted", h("span", { id: "sv-lu" }, this.compte()))),
        h("button.primary.sv-go", { disabled: !p || p.missing > 0 || encours.has(src.config!.id), onclick: () => { this.nouveau = false; this.choisir("", ""); void sauvegarder(src, dst); } }, connu ? "Continuer la sauvegarde" : "Commencer la sauvegarde")] : null);
  }
  private compte() { return "Je compare les disques…" + (this.vus ? ` ${fichiers(this.vus)}` : ""); }

  private prevu(p: SauvePlan, dst: Volume) {
    if (p.missing) return h("p.err-text", `Il manque ${fmtSize(p.missing)} sur « ${nomDe(dst)} » : il y a ${fmtSize(p.todoBytes)} à copier et ${fmtSize(p.free ?? 0)} de libre. Libérez de la place dans vos autres dossiers de ce disque, ou choisissez un disque plus grand.`);
    return [h("p", p.todo ? [h("strong", `${fichiers(p.todo)}, ${fmtSize(p.todoBytes)}`), ` à copier. Comptez à peu près ${duree(p.todoBytes / (p.speed || 60e6))}.`] : h("strong", "Tout est déjà sauvegardé."),
      p.moved ? ` ${fichiers(p.moved)} à remettre à ${p.moved > 1 ? "leur" : "sa"} nouvelle place, sans recopie.` : ""),
      h("p.small.muted", p.free !== null ? `${fmtSize(p.free)} libres sur « ${nomDe(dst)} ». ` : "", "Chaque fichier est vérifié. Vous pouvez mettre en pause : elle reprendra où elle en était.",
        p.unread ? ` ${plural(p.unread, "élément")} illisible${p.unread > 1 ? "s" : ""} : je vous donnerai la liste.` : "", p.links ? ` ${plural(p.links, "raccourci")} ne ${p.links > 1 ? "seront" : "sera"} pas copié${p.links > 1 ? "s" : ""}.` : ""),
      p.others.length ? h("p", `À savoir : ${p.others.length > 1 ? "les sauvegardes d'autres disques" : "la sauvegarde d'un autre disque"} (${p.others.join(", ")}) ne ${p.others.length > 1 ? "seront pas copiées" : "sera pas copiée"}. Pour en avoir une deuxième, branchez ce disque et sauvegardez-le directement.`) : null];
  }

  private choisir(de: string, vers: string) {
    if (this.lecture) void api.sauvegardeStop(this.lecture);
    this.de = de; this.vers = vers; this.plan = null; this.erreur = ""; this.vus = 0;
    const job = (this.lecture = de && vers ? "plan" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : "");
    this.render();
    if (!job) return;
    void (async () => {
      const off = await listen<Prog>("copy-progress", (p) => { if (p.job === job) { this.vus = p.files ?? 0; const el = document.getElementById("sv-lu"); if (el) el.textContent = this.compte(); } });
      try { const p = await api.sauvegardePlan(de, vers, job); if (this.lecture === job) this.plan = p; }
      catch (e) { if (this.lecture === job) { accessHelp(e); this.erreur = String(e); } }
      off();
      if (this.lecture === job) { this.lecture = ""; this.render(); }
    })();
  }
}

// ---------- remonter dans le temps ----------

/** Ce que le disque contenait à une date, et de quoi le reprendre. */
function remonter(s: Sauvegarde) {
  const m = modal(`Retrouver un fichier de « ${s.name} »`, { wide: true });
  let run = s.runs[s.runs.length - 1], ou = "", tour = 0;
  const date = h("select", { "aria-label": "Date", onchange: (e: Event) => { run = s.runs.find((r) => r.id === (e.target as HTMLSelectElement).value)!; void lire(""); } },
    ...[...s.runs].reverse().map((r) => h("option", { value: r.id }, `${quand(r.date)} (${resume(r)})`)));
  const chemin = h("div.row.sv-chemin"), corps = h("div.sv-liste"), tout = h("button.primary", { onclick: () => rendre(s, run, ou, ou ? ou.split("/").pop()! : `tout « ${s.name} »`) }) as HTMLButtonElement;
  m.body.append(h("label.field", h("span", "Le disque tel qu'il était le"), date), chemin, corps);
  m.foot.append(h("span.small.muted.grow", "Un fichier déjà là n'est jamais remplacé."), h("button", { onclick: () => m.close() }, "Fermer"), tout);
  const ligne = (x: SauveItem) => h("div.sv-ligne", h("button.sv-nom", { disabled: !x.dir, onclick: () => void lire(x.path) }, (x.dir ? "📁 " : "") + x.name),
    h("span.small.muted", x.dir ? `${fichiers(x.files)}, ${fmtSize(x.size)}` : `${fmtSize(x.size)} · ${quand(x.time)}`),
    h("button.small", { onclick: () => rendre(s, run, x.path, x.name) }, "Reprendre"));
  const lire = async (path: string) => {
    ou = path; const t = ++tour, parts = path ? path.split("/") : [];
    chemin.replaceChildren(...["", ...parts].flatMap((n, i) => [i ? h("span.muted", "›") : "", h("button.small", { disabled: i === parts.length, onclick: () => void lire(parts.slice(0, i).join("/")) }, i ? n : s.name)]));
    tout.textContent = ou ? "Reprendre tout ce dossier" : "Reprendre tout le disque";
    corps.replaceChildren(h("p.muted", "Lecture…"));
    try {
      const l = await api.sauvegardeVoir(s.home, run.id, path); if (t !== tour) return;
      const montrer = (n: number) => corps.replaceChildren(...l.slice(0, n).map(ligne), l.length > n ? h("button", { onclick: () => montrer(l.length) }, `Montrer les ${l.length - n} autres`) : "", l.length ? "" : h("p.muted", "Rien à cette date."));
      montrer(400);
    } catch (e) { if (t === tour) corps.replaceChildren(h("p.err-text", String(e))); }
  };
  void lire("");
}

function rendre(s: Sauvegarde, run: Passage, path: string, nom: string) {
  const m = modal(`Reprendre ${path ? `« ${nom} »` : nom} ?`), src = aCe(s.source);
  const go = async (dest: string | null) => {
    m.close();
    try {
      const r = await runJob(`Reprise de ${path ? `« ${nom} »` : nom}`, (job) => api.sauvegardeRendre(s.home, run.id, path, dest, job), (x) => `${plural(x.copied, "fichier remis", "fichiers remis")}`, false, { label: "Arrêter", run: (job) => void api.sauvegardeStop(job) });
      const dit = [r.copied ? `${plural(r.copied, "fichier remis", "fichiers remis")}` : "", r.there ? `${r.there.toLocaleString("fr-FR")} déjà là` : "", r.beside.length ? `${r.beside.length} mis à côté, avec « (2) » dans le nom : un autre fichier portait le même` : ""].filter(Boolean).join(" · ");
      if (r.failed.length) toast(`${dit ? dit + ". " : ""}${fichiers(r.failed.length)} pas remis : ${r.failed[0][0]} (${r.failed[0][1]})`, "err", 12000);
      else toast(dit + ".", "ok", 8000);
      window.dispatchEvent(new Event("planche:fs-changed"));
    } catch (e) { toast(String(e), "err", 10000); }
  };
  m.body.append(h("p", `Tel qu'il était le ${quand(run.date)}. La sauvegarde garde sa copie.`),
    h("div.choices.two",
      h("button.choice", { disabled: !src, onclick: async () => { if (path || await confirmBox("Remettre tout le disque ?", `Tous les fichiers de ce jour-là reviennent à leur ancienne place sur « ${s.name} ». Ceux qui y sont déjà ne sont pas touchés.`, "Remettre")) void go(null); } }, h("strong", `À sa place sur « ${s.name} »`), h("span.small.muted", src ? "Dans le dossier où il était ce jour-là." : "Ce disque n'est pas branché.")),
      h("button.choice", { onclick: async () => { const d = await pickFolder("Où le mettre ?"); if (d) void go(d); } }, h("strong", "Dans un dossier que je choisis"), h("span.small.muted", "Sur un disque neuf, par exemple."))));
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"));
}

// ---------- « on continue ? » ----------

let attente = 0;
/** Les deux disques sont branchés : proposer de continuer. Une fois par jour et par disque, jamais par-dessus une autre fenêtre. */
export function veillerSauvegardes(dans = 6000) {
  clearTimeout(attente);
  attente = window.setTimeout(async () => {
    await diskExamIdle();
    const today = ymd(new Date()), l = await api.sauvegardes().catch(() => [] as Sauvegarde[]);
    const s = l.find((x) => { const p = settings.sauvegardes[x.id], d = x.runs[x.runs.length - 1]; return x.source && !x.running && !encours.has(x.id) && !p?.non && p?.vu !== today && (x.open || !d || ymd(new Date(d.date)) !== today); });
    if (!s) return;
    if (document.querySelector(".backdrop")) return veillerSauvegardes(20_000);
    settings.sauvegardes[s.id] = { ...settings.sauvegardes[s.id], vu: today }; saveSettings();
    proposer(s);
  }, dans);
}

function proposer(s: Sauvegarde) {
  const d = s.runs[s.runs.length - 1], dst = aCe(s.archive);
  // Un autre disque peut attendre son tour.
  const m = modal(`Continuer la sauvegarde de « ${s.name} » ?`, { onClose: () => veillerSauvegardes() });
  m.body.append(h("p", `« ${s.name} » et « ${nomDe(dst)} » sont branchés. `, s.open ? "La dernière fois, elle s'est arrêtée avant la fin : elle reprendra où elle en était." : d ? `Dernière sauvegarde ${ago(d.date)}.` : ""),
    h("p.muted", "Seuls les fichiers nouveaux ou changés sont copiés. Vous pouvez travailler pendant ce temps."));
  m.foot.append(h("button", { onclick: () => { settings.sauvegardes[s.id] = { ...settings.sauvegardes[s.id], non: true }; saveSettings(); m.close(); } }, "Ne plus proposer pour ce disque"), h("div.grow"),
    h("button", { onclick: () => m.close() }, "Pas aujourd'hui"),
    h("button.primary", { onclick: () => { m.close(); const a = aCe(s.source), b = aCe(s.archive); if (a && b) void sauvegarder(a, b); else toast("Un des deux disques n'est plus branché.", "err"); } }, "Continuer"));
}
