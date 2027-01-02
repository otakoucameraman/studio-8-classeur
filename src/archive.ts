// Deux exemplaires du travail des clients : la copie sur le disque d'archive, demandée toute seule,
// et, longtemps après, la question « Avez-vous terminé ? » avant de libérer les disques.
import { api, basename, ProjectEntry, Sauvegarde, Volume } from "./api";
import { diskExamIdle } from "./diskorg";
import { orWipe, runJob } from "./jobs";
import { arrive, aRelire } from "./mois";
import { guardExports, screens } from "./retouches";
import { app, CATEGORY_LABEL, confirmBox, fmtDate, fmtSize, h, modal, plural, saveSettings, settings, toast, ymd } from "./ui";

const JOUR = 86_400_000;
/** Un client dont rien n'a bougé depuis ce nombre de jours : on demande si c'est fini. */
const LONGTEMPS = 30;
/** Le disque d'un dossier. Sous Windows, un disque s'écrit « D:\\ », barre comprise. */
const racine = (v: Volume) => v.path.replace(/[\\/]+$/, "");
export const disque = (p: string): Volume | undefined => app.volumes.filter((v) => p === v.path || p.startsWith(racine(v) + "/") || p.startsWith(racine(v) + "\\")).sort((a, b) => b.path.length - a.path.length)[0];
const surBaladeur = (p: string) => disque(p)?.config?.role === "baladeur";
/** Son disque a une sauvegarde entière et récente (sauvegarde.ts), relue sur un disque branché : une seule question, pas deux. */
export const suivi = (p: string, l: Sauvegarde[], now = Date.now()) => { const id = disque(p)?.config?.id; return !!id && !settings.sauvegardes[id]?.non && l.some((s) => s.id === id && s.runs.some((r) => r.complete && now - r.date < 7 * JOUR)); };
const nomDe = (v: Volume) => v.config?.name ?? v.name;
const oublier = (dirs: string[]) => { settings.aArchiver = settings.aArchiver.filter((x) => !dirs.includes(x.dir)); };

/** Copie vérifiée de ces dossiers sur l'archive, à la même place. Vrai si tout y est. */
async function copier(dirs: string[], name: string, vol: Volume): Promise<boolean> {
  let copied = 0, there = 0; const failed: [string, string][] = [];
  try {
    for (const d of dirs) {
      const r = await runJob(`Copie de « ${name} » sur ${nomDe(vol)}`, (job) => api.archiveProject(d, vol.path, job), (x) => `${plural(x.copied, "fichier copié", "fichiers copiés")}${x.failed.length ? ` · ${x.failed.length} en échec` : ""}`);
      copied += r.copied; there += r.skipped; failed.push(...r.failed); void arrive([r.dest]);
      // Des retouches rangées à part ont pu suivre.
      aRelire();
    }
  } catch (e) { toast(`« ${name} » n'est pas copié sur ${nomDe(vol)} : ${e}`, "err", 10000); return false; }
  if (failed.length) { toast(`« ${name} » : ${plural(failed.length, "fichier")} pas copié${failed.length > 1 ? "s" : ""} sur ${nomDe(vol)} (${failed[0][1]})`, "err", 10000); return false; }
  oublier(dirs); saveSettings();
  toast(copied ? `« ${name} » est aussi sur ${nomDe(vol)} : ${plural(copied, "fichier copié", "fichiers copiés")} et vérifié${copied > 1 ? "s" : ""}` : `« ${name} » était déjà sur ${nomDe(vol)} : ${plural(there, "fichier")}`, "ok", 6000);
  return true;
}

const choixDisque = (vols: Volume[]) => {
  const el = h("select", { "aria-label": "Disque d'archive" }, ...vols.map((v) => h("option", { value: v.path }, nomDe(v)))) as HTMLSelectElement;
  return { el, get: () => vols.find((v) => v.path === el.value) ?? vols[0] };
};

/** Après une copie sur le baladeur : « une deuxième copie sur l'archive ? ». `asked` : demandé par un clic, on répond toujours. */
export function proposerArchive(dirs: string[], name: string, asked = false): Promise<void> {
  const from = [...new Set(dirs)].filter(surBaladeur);
  if (!from.length) { if (asked) toast("Ce dossier n'est pas sur un disque baladeur : rien à copier sur l'archive.", "info", 6000); return Promise.resolve(); }
  return new Promise((res) => {
    const vols = app.archives(), m = modal("Une deuxième copie sur l'archive ?", { onClose: res }), pick = choixDisque(vols);
    const noter = () => { oublier(from); settings.aArchiver.push(...from.map((dir) => ({ dir, name }))); saveSettings(); };
    if (vols.length) {
      m.body.append(h("p", h("strong", `« ${name} »`), ` est sur ${nomDe(disque(from[0])!)}. Si ce disque tombe ou se perd, une copie sur l'archive garde tout le travail.`),
        vols.length > 1 ? h("label.field", h("span", "Sur quel disque"), pick.el) : h("p.muted", `Sur ${nomDe(vols[0])}, à la même place. Chaque fichier est vérifié, rien n'est supprimé.`));
      m.foot.append(asked ? h("button", { onclick: () => m.close() }, "Annuler") : h("button", { onclick: () => { settings.archiveNon.push(...from); oublier(from); saveSettings(); m.close(); } }, "Non, pas celui-ci"), h("div.grow"),
        asked ? "" : h("button", { onclick: () => { noter(); m.close(); } }, "Plus tard"),
        h("button.primary", { onclick: () => { m.close(); void copier(from, name, pick.get()); } }, "Copier sur l'archive"));
    } else {
      noter();
      m.body.append(h("p", h("strong", `« ${name} »`), ` n'existe que sur ${nomDe(disque(from[0])!)} pour l'instant.`), h("p", "Aucun disque d'archive n'est branché. Branchez-le quand vous voulez : je vous proposerai la copie à ce moment-là."),
        h("p.small.muted", "Votre disque d'archive est branché mais pas reconnu ? Clic droit sur lui, dans Trier, puis « C'est une archive »."));
      m.foot.append(h("button.primary", { onclick: () => m.close() }, "D'accord"));
    }
  });
}

interface Client { id: string; name: string; main: ProjectEntry; here: ProjectEntry[]; there: ProjectEntry[] }
/** Les clients (pas les modèles) encore sur un baladeur, avec leur copie sur l'archive si elle est branchée. */
export function clients(list: ProjectEntry[]): Client[] {
  const m = new Map<string, ProjectEntry[]>();
  for (const p of list) if (!p.misplaced && p.category !== "perso") m.set(p.id, [...(m.get(p.id) ?? []), p]);
  return [...m].map(([id, parts]) => { const here = parts.filter((p) => surBaladeur(p.path)), main = here.find((p) => p.media === "photo") ?? here[0]; return { id, name: main?.name ?? "", main, here, there: parts.filter((p) => disque(p.path)?.config?.role === "archive") }; }).filter((c) => c.here.length);
}
export const pasArchives = (list: ProjectEntry[]) => clients(list).filter((c) => !c.there.length && c.here.some((p) => !p.archivedAt && p.fileCount > 0 && !settings.archiveNon.includes(p.path)))
  .sort((a, b) => Number(b.main.category === "mariage") - Number(a.main.category === "mariage") || b.main.created - a.main.created);
const derniere = (c: Client) => Math.max(...c.here.map((p) => Math.max(p.created, p.lastActivity, p.lastFileChange, p.deliveredAt ?? 0)));
/** Rien n'a bougé depuis longtemps, et on n'a pas déjà répondu « plus tard » ou « ne plus demander ». */
export const vieux = (list: ProjectEntry[], now = Date.now()) => clients(list).filter((c) => now - derniere(c) > LONGTEMPS * JOUR && now > (settings.rappelFini[c.id] ?? 0)).sort((a, b) => derniere(a) - derniere(b));

/** L'archive est branchée : les clients qui n'y sont pas encore, à cocher. */
function proposerListe(cs: Client[], extra: { dir: string; name: string }[], refresh: () => void): Promise<void> {
  return new Promise((res) => {
    const todo = [...cs.map((c) => ({ name: c.name, dit: CATEGORY_LABEL[c.main.category] + (c.main.shootDate ? " · " + fmtDate(new Date(c.main.shootDate + "T12:00").getTime()) : ""), dirs: c.here.map((p) => p.path) })), ...extra.map((x) => ({ name: x.name, dit: basename(x.dir), dirs: [x.dir] }))];
    const m = modal("Copier vos clients sur l'archive ?", { onClose: res }), pick = choixDisque(app.archives()), on = new Set(todo);
    const ok = h("button.primary", { onclick: async () => { m.close(); const v = pick.get(); for (const t of todo) if (on.has(t)) await copier(t.dirs, t.name, v); refresh(); } }) as HTMLButtonElement;
    const dit = () => { ok.textContent = on.size ? `Copier ${plural(on.size, "client")}` : "Copier"; ok.disabled = !on.size; };
    m.body.append(h("p", `${todo.length > 1 ? "Ces clients ne sont" : "Ce client n'est"} que sur le disque de travail. Une copie sur l'archive garde le travail si ce disque tombe ou se perd.`),
      h("div.arc-list", ...todo.map((t) => h("label.check", h("input", { type: "checkbox", checked: true, onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) on.add(t); else on.delete(t); dit(); } }), h("span.grow", t.name), h("span.muted.small", t.dit)))),
      app.archives().length > 1 ? h("label.field", h("span", "Sur quel disque"), pick.el) : h("p.muted.small", `Sur ${nomDe(app.archives()[0])}. Chaque fichier est vérifié, rien n'est supprimé.`));
    dit();
    m.foot.append(h("button", { onclick: () => { settings.archiveNon.push(...todo.filter((t) => on.has(t)).flatMap((t) => t.dirs)); oublier(todo.flatMap((t) => t.dirs)); saveSettings(); m.close(); } }, "Ne plus demander pour ceux-là"), h("div.grow"), h("button", { onclick: () => m.close() }, "Plus tard"), ok);
  });
}

/** « Avez-vous terminé avec ce client ? » */
function demanderFini(c: Client, refresh: () => void): Promise<void> {
  return new Promise((res) => {
    const m = modal(`Avez-vous terminé avec « ${c.name} » ?`, { onClose: res }), jours = Math.floor((Date.now() - derniere(c)) / JOUR), vol = (c.there[0] && disque(c.there[0].path)) || app.archives()[0], ou = nomDe(disque(c.main.path)!);
    const later = (t: number) => { settings.rappelFini[c.id] = t; saveSettings(); m.close(); };
    const taille = h("span", "");
    void Promise.all(c.here.map((p) => api.dirStats(p.path).catch(() => null))).then((l) => { const n = l.reduce((s, x) => s + (x?.bytes ?? 0), 0); if (n) taille.textContent = ` Il prend ${fmtSize(n)}.`; });
    const jeter = async (parts: ProjectEntry[]) => {
      const dirs = parts.map((p) => p.path), rescued = await guardExports(dirs); if (!rescued) return false;
      try { for (const d of dirs) await orWipe([d], () => api.deleteDir(d, false), true); } catch (e) { toast("Suppression arrêtée : " + e, "err", 10000); return false; }
      await screens.refresh(dirs); refresh(); return true;
    };
    const liberer = h("button.choice", { disabled: !vol, onclick: async () => { m.close();
      // La copie est refaite et vérifiée juste avant : rien ne part du baladeur sans être sur l'archive.
      if (await copier(c.here.map((p) => p.path), c.name, vol) && await jeter(c.here)) toast(`« ${c.name} » n'est plus sur ${ou}. Il reste sur ${nomDe(vol)}. Videz la corbeille pour récupérer la place.`, "ok", 9000);
    } }, h("strong", `Oui : l'enlever de ${ou} et le garder sur l'archive`), h("span.small.muted", vol ? `Je vérifie d'abord que tout est bien sur ${nomDe(vol)}.` : "Branchez votre disque d'archive pour choisir cette réponse."));
    const tout = h("button.choice", { disabled: !vol, onclick: async () => {
      if (!(await confirmBox(`Supprimer « ${c.name} » partout ?`, `Les photos et vidéos brutes partent à la corbeille : ${[...c.here, ...c.there].map((p) => `${p.media === "video" ? "vidéos" : "photos"} sur ${p.driveName} (${p.fileCount})`).join(", ")}. Il n'en restera aucune copie sur ces disques.`, "Supprimer partout", true))) return;
      m.close(); if (await jeter([...c.here, ...c.there])) toast(`« ${c.name} » est à la corbeille. Videz-la pour récupérer la place.`, "ok", 9000);
    } }, h("strong", "Oui : le supprimer du baladeur et de l'archive"), h("span.small.muted", vol ? (c.there.length ? "Les deux copies partent à la corbeille." : `Aucune copie trouvée sur ${nomDe(vol)} : seul le baladeur est concerné.`) : "Branchez votre disque d'archive pour choisir cette réponse."));
    m.body.append(h("p", `Ce client est sur ${ou} et rien n'a bougé depuis ${plural(jours, "jour")}.`, c.main.status === "livre" ? " Ses photos sont livrées." : " Il n'est pas marqué comme livré.", taille),
      h("div.choices.two.arc-fini", liberer, tout), h("p.small.muted", "Vos photos retouchées sont gardées : s'il en reste dans ces dossiers, je vous propose de les mettre à l'abri avant."));
    m.foot.append(h("button", { onclick: () => later(Number.MAX_SAFE_INTEGER) }, "Ne plus demander"), h("div.grow"), h("button.primary", { onclick: () => later(Date.now() + LONGTEMPS * JOUR) }, "Pas encore, redemander dans un mois"));
  });
}

let occupe = false, branchees = "", attente = 0;
/** Après chaque lecture des projets : une seule question à la fois, jamais par-dessus une autre fenêtre. */
export function veillerClients(list: ProjectEntry[], refresh: () => void, dans = 4000) {
  clearTimeout(attente);
  // L'examen d'un disque qu'on vient de brancher passe d'abord ; une fenêtre ouverte n'est jamais recouverte.
  attente = window.setTimeout(async () => { await diskExamIdle(); if (occupe || document.querySelector(".backdrop")) veillerClients(list, refresh, 20_000); else void demander(list, refresh); }, dans);
}
async function demander(list: ProjectEntry[], refresh: () => void) {
  const arch = app.archives().map((v) => v.path).sort().join("|"), today = ymd(new Date());
  occupe = true;
  try {
    const sauves = await api.sauvegardes().catch(() => [] as Sauvegarde[]);
    // Le disque entier est en train d'être copié : on en reparle après.
    if (sauves.some((s) => s.running)) return veillerClients(list, refresh, 600_000);
    settings.aArchiver = settings.aArchiver.filter((x) => !disque(x.dir) || !list.some((p) => p.path === x.dir && p.archivedAt));
    // À chaque branchement de l'archive, une fois.
    if (arch && arch !== branchees) {
      branchees = arch;
      const cs = pasArchives(list).filter((c) => !suivi(c.main.path, sauves)), pris = new Set(cs.flatMap((c) => c.here.map((p) => p.path))), extra = settings.aArchiver.filter((x) => surBaladeur(x.dir) && !pris.has(x.dir) && !suivi(x.dir, sauves));
      if (cs.length + extra.length) return await proposerListe(cs, extra, refresh);
    }
    if (!arch) branchees = "";
    // Un vieux client par jour, pas plus.
    const c = vieux(list)[0];
    if (c && settings.notified["fini"] !== today) { settings.notified["fini"] = today; saveSettings(); await demanderFini(c, refresh); }
  } finally { occupe = false; }
}
