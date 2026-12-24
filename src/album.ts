// Album de livraison en ligne : les photos finies d'un shooting, présentées comme un catalogue,
// que le client télécharge en haute définition depuis un lien. Même serveur que la sélection en ligne.
import { api, basename, copyText, Entry, fileUrl, listen, openUrl, pickFolder, Project, ProjectEntry } from "./api";
import { cfg, onlineReady, sendWhatsApp, setupHelp } from "./online";
import { confirmBox, fmtDate, fmtDateTime, fmtSize, h, isExportsPlace, modal, personLabel, plural, progressBar, saveSettings, settings, toast } from "./ui";

/** Au-delà, l'album devient lourd à envoyer et à regarder : un mariage entier se livre autrement. */
const MAX = 60;
const isPhoto = (e: Entry) => e.kind !== "video";

/** Le projet d'un dossier ; les retouches sont rangées à part, on cherche alors à quel projet elles sont.
 *  Sans projet, l'album se rattache au dossier lui-même. */
async function ownerOf(dir: string): Promise<[string, Project]> {
  const p = await api.projectOf(dir).catch(() => null);
  if (p) return p;
  if (isExportsPlace(dir)) {
    for (const x of await api.listProjects().catch(() => [] as ProjectEntry[])) {
      const d = await api.deliveryFolder(x.path).catch(() => "");
      if (d && (dir === d || dir.startsWith(d + "/") || dir.startsWith(d + "\\"))) return [x.path, x];
    }
  }
  return api.albumFree(dir);
}

/** « Livrer un album » : un dossier au choix, projet ou pas ; les albums déjà envoyés ainsi restent à portée. */
export async function openAlbums() {
  if (!onlineReady()) return setupHelp();
  const pick = async () => { const d = await pickFolder("Dossier des photos à livrer"); if (d) void openAlbum(d); };
  const sent = await api.albumsFree().catch(() => [] as [string, Project][]);
  if (!sent.length) return pick();
  const m = modal("Livrer un album");
  m.body.append(h("p.muted", "Choisissez le dossier des photos finies. Pas besoin d'un projet."),
    h("div.recent", h("strong.small", "Albums déjà envoyés"), ...sent.map(([path, p]) => h("div.recent-row",
      h("div.grow", h("div.strong", p.client || p.name), h("div.small.muted", `${plural(p.album!.count, "photo")} · ${fmtDate(p.album!.published)}`)),
      h("button.small", { onclick: () => { m.close(); void status(path, p, () => {}); } }, "Voir")))));
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => { m.close(); void pick(); } }, "Choisir un dossier…"));
}

export async function openAlbum(dir: string, files: string[] = [], onChange: () => void = () => {}) {
  if (!onlineReady()) return setupHelp();
  const found = await ownerOf(dir).catch((e) => { toast("Album impossible : " + e, "err", 8000); return null; });
  if (!found) return;
  const [path, p] = found;
  if (p.album?.url) return status(path, p, onChange, false, files);
  return form(path, p, onChange, files);
}

async function form(path: string, p: Project, onChange: () => void, files: string[]) {
  const o = settings.online, who = personLabel(p.category).toLowerCase(), free = p.media === "album";
  const m = modal(`Album pour le ${who} · ${p.name}`, { wide: true });
  let list: Entry[] = [], cover = "";
  const grid = h("div.alb-grid"), count = h("div.strong", "Recherche des photos…"), room = h("div.small.muted"), warn = h("div.small.warn-text");
  const input = (value: string, placeholder = "") => h("input", { type: "text", value, placeholder, spellcheck: false }) as HTMLInputElement;
  const area = (value: string, rows: number) => h("textarea", { rows }, value) as HTMLTextAreaElement;
  const name = input(p.client || (free ? "" : p.name), "Ex. Awa Koné"), date = input(p.shootDate ? new Date(p.shootDate + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }) : ""), studio = input(o.studio || settings.watermark.text.replace(/^©\s*/, ""));
  const message = area("Voici vos photos. Prenez le temps de les regarder.", 2), thanks = area(o.thanks, 4);
  const pin = h("input", { type: "text", value: p.album?.pin ?? "", placeholder: "Aucun", maxlength: 12, style: "max-width:140px" }) as HTMLInputElement;
  let days = o.albumKeep;

  const paint = () => {
    if (!list.some((e) => e.path === cover)) cover = list[0]?.path ?? "";
    grid.replaceChildren(...list.map((e) => h("div.alb-t" + (e.path === cover ? ".on" : ""),
      h("button.alb-i", { title: "Mettre en couverture", onclick: () => { cover = e.path; paint(); } }, h("img", { src: fileUrl("thumb", e.path, e.mtime), loading: "lazy" })),
      e.path === cover ? h("span.alb-c", "Couverture") : null,
      h("button.alb-x", { title: "Retirer de l'album", onclick: () => { list = list.filter((x) => x !== e); paint(); } }, "✕"))));
    const raw = list.filter((e) => e.kind === "raw").length;
    count.textContent = list.length ? `${plural(list.length, "photo")} · ${fmtSize(list.reduce((n, e) => n + e.size, 0))}` : "Aucune photo dans ce dossier";
    warn.textContent = list.length > MAX ? `Un album contient ${MAX} photos au plus. Retirez-en, ou choisissez-les d'abord dans Trier.`
      : raw ? `${plural(raw, "photo")} en RAW : vos retouches ne sont pas dessus. Choisissez plutôt le dossier des photos retouchées.` : "";
    go.disabled = !list.length || list.length > MAX;
  };
  const load = async (d: string) => {
    list = (await api.listFolder(d, false).catch(() => [] as Entry[])).filter((e) => isPhoto(e) && e.rating >= 0);
    if (m.body.isConnected) paint();
  };
  const daySeg = h("div.seg");
  const paintDays = () => daySeg.replaceChildren(...([[7, "1 semaine"], [30, "1 mois"], [90, "3 mois"], [365, "1 an"]] as const).map(([v, t]) => h("button" + (days === v ? ".on" : ""), { onclick: () => { days = v; paintDays(); } }, t)));
  paintDays();
  const prog = progressBar(); prog.el.style.display = "none";
  const go = h("button.primary", { disabled: true, onclick: async () => {
    if (!name.value.trim()) { toast(`Écrivez le nom du ${who} : il est sur la couverture de l'album`); return name.focus(); }
    const order = [cover, ...list.map((e) => e.path).filter((x) => x !== cover)];
    go.disabled = true; prog.el.style.display = "";
    o.studio = studio.value.trim(); o.thanks = thanks.value.trim(); o.albumKeep = days; saveSettings();
    const job = "alb" + Date.now().toString(36);
    const off = await listen<{ done: number; total: number; name: string; job?: string }>("copy-progress", (x) => { if (x.job === job) prog.set(x.done, x.total, x.name); });
    try {
      p.album = await api.albumPublish(cfg(), { project: path, files: order, client: name.value.trim(), date: date.value.trim(), studio: o.studio, message: message.value.trim(), thanks: o.thanks, pin: pin.value.trim(), expiresDays: days }, job);
      if (free) p.client = name.value.trim();
      m.close(); onChange(); void status(path, p, onChange, true);
    } catch (e) { toast("Album non envoyé : " + e, "err", 12000); go.disabled = false; prog.el.style.display = "none"; }
    finally { off(); }
  } }, p.album?.url ? "Mettre l'album à jour" : "Mettre l'album en ligne") as HTMLButtonElement;

  m.body.append(
    h("p.muted", `Le ${who} reçoit un lien vers une page à son nom, comme un catalogue : ses photos en grand, votre mot de remerciement, puis le téléchargement en qualité d'origine, sans filigrane.`),
    h("div.grid2.alb",
      h("div", h("div.row", count, h("div.grow"), h("button.small", { onclick: async () => { const d = await pickFolder("Dossier des photos finies", dirOf()); if (d) void load(d); } }, "Changer de dossier…")),
        warn, h("div.small.muted", "Cliquez sur une photo pour la mettre en couverture."), grid, room),
      h("div",
        h("label.field", h("span", "Nom sur la couverture"), name), h("label.field", h("span", "Date"), date),
        h("label.field", h("span", "Mot d'ouverture"), message), h("label.field", h("span", "Après « Merci »"), thanks),
        h("label.field", h("span", "Nom du studio"), studio),
        h("div.field", h("span", "Combien de temps en ligne"), daySeg, h("span.hint", `Le ${who} télécharge ses photos avant cette date, puis l'album s'efface tout seul et la place se libère. Vos fichiers ne bougent pas.`)),
        h("div.field", h("span", "Code d'accès (facultatif)"), h("div.row", pin, h("button.small", { onclick: () => { pin.value = String(Math.floor(1000 + Math.random() * 9000)); } }, "Générer"))))),
    prog.el);
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), go);
  const dirOf = () => list[0]?.dir ?? (free ? p.exports! : path);
  api.onlineUsage(cfg()).then((u) => { room.textContent = `Votre espace en ligne gratuit : ${fmtSize(u.used)} utilisés sur ${Math.round(u.free / 1024 ** 3)} Go. Jamais au-delà : rien à payer.`; }, () => {});
  if (files.length) {
    const want = new Set(files), dirs = [...new Set(files.map((f) => f.slice(0, -basename(f).length - 1)))];
    list = (await Promise.all(dirs.map((d) => api.listFolder(d, false).catch(() => [] as Entry[])))).flat().filter((e) => want.has(e.path) && isPhoto(e));
    paint();
  } else await load(free ? p.exports! : await api.deliveryFolder(path).catch(() => path));
}

async function status(path: string, p: Project, onChange: () => void, fresh = false, files: string[] = []) {
  const g = p.album!, who = personLabel(p.category).toLowerCase();
  const m = modal(`Album en ligne · ${p.media === "album" ? p.client || p.name : p.name}`, { wide: true });
  const text = `${p.client ? `Bonjour ${p.client}` : "Bonjour"}, vos photos sont prêtes. Merci pour votre confiance !\nVotre album, à regarder et à télécharger :\n${g.url}${g.pin ? `\nCode : ${g.pin}` : ""}${g.expires ? `\nÀ télécharger avant le ${fmtDate(g.expires)}.` : ""}`;
  const phone = h("input", { type: "tel", placeholder: "Ex. 07 08 09 10 11", value: settings.clientPhones[path] ?? "",
    onchange: () => { const v = phone.value.trim(); if (v) settings.clientPhones[path] = v; else delete settings.clientPhones[path]; saveSettings(); } }) as HTMLInputElement;
  const state = h("div.card.soft", h("span.muted", "Lecture…"));
  m.body.append(
    ...(fresh ? [h("div.card.ok-box", h("strong", "L'album est en ligne. "), `Il reste à envoyer le lien au ${who}.`)] : []),
    ...(!fresh && files.length ? [h("div.card.soft", "Un album est déjà en ligne ici. « Changer les photos… » le remplace par les photos choisies, avec le même lien.")] : []),
    h("div.share", h("div.share-url", g.url), g.pin ? h("div.small", "Code d'accès : ", h("strong", g.pin)) : null,
      h("label.wa-phone", `Numéro WhatsApp du ${who} (facultatif) `, phone),
      h("div.row.wrap",
        h("button.primary", { onclick: async () => toast((await copyText(text)) ? "Message et lien copiés : collez-les dans WhatsApp ou un SMS" : "Copie impossible", "ok") }, "Copier le message"),
        h("button.wa", { onclick: () => sendWhatsApp(phone.value, text, who) }, "Envoyer par WhatsApp"),
        h("button", { onclick: () => openUrl(g.url + "?apercu") }, `Voir comme le ${who}`)),
      h("div.small.muted", `${plural(g.count, "photo")} en ligne depuis le ${fmtDate(g.published)}`, g.expires ? ` · jusqu'au ${fmtDate(g.expires)}` : "")),
    state,
    h("div.row.wrap",
      h("button", { onclick: () => { m.close(); void form(path, p, onChange, files); } }, "Changer les photos…"),
      p.status !== "livre" && p.media !== "album" ? h("button", { onclick: async () => {
        try { await api.updateProject(path, { status: "livre", deliveredAt: Date.now() }); toast("Projet marqué livré", "ok"); m.close(); onChange(); } catch (e) { toast(String(e), "err"); }
      } }, "Marquer le projet comme livré") : null,
      h("button.danger", { onclick: async () => {
        if (!(await confirmBox("Supprimer l'album en ligne ?", "Le lien ne fonctionnera plus. Vos photos sur le disque ne sont pas touchées.", "Supprimer en ligne", true))) return;
        try { await api.albumRemove(cfg(), path); p.album = null; toast("Album effacé en ligne", "ok"); m.close(); onChange(); } catch (e) { toast(String(e), "err"); }
      } }, "Supprimer en ligne")));
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Fermer"));
  try {
    const s = await api.albumState(cfg(), path);
    state.replaceChildren(s.downloaded ? h("div.strong.ok-text", `✓ Photos téléchargées par le ${who} le ${fmtDateTime(s.downloaded)}`)
      : s.opened ? h("div.strong", `Le ${who} a ouvert l'album le ${fmtDateTime(s.opened)}, sans rien télécharger pour l'instant.`)
        : h("div.strong", `Pas encore ouvert par le ${who}.`));
  } catch (e) { state.replaceChildren(h("div.warn-text", /n'existe plus/.test(String(e)) ? "Cet album n'est plus en ligne. « Changer les photos… » le remet avec le même lien." : String(e))); }
}
