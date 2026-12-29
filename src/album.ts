// Album de livraison en ligne : les photos finies d'un shooting, présentées comme un catalogue,
// que le client télécharge en haute définition depuis un lien. Même serveur que la sélection en ligne.
import { api, basename, copyText, Design, dirname, Entry, fileUrl, Gallery, join, listen, notify, openUrl, pickFolder, pickPhotos, Project, ProjectEntry } from "./api";
import { preview } from "./album-art";
import { livePreview } from "./live-preview";
import { watermarkBox } from "./watermark-box";
import { roomField } from "./settings-view";
import { cfg, onlineReady, sendWhatsApp, setupHelp } from "./online";
import { confirmBox, fmtDate, fmtDateTime, fmtSize, h, isExportFolder, isExportsPlace, modal, personLabel, plural, progressBar, saveSettings, settings, toast } from "./ui";

/** Pas de limite au nombre de photos : un mariage entier part en un seul album. Au-delà de ces seuils, on prévient
 *  seulement que l'envoi sera long ; la page du client découpe alors le téléchargement en plusieurs fichiers. */
const BIG = 150, BIG_BYTES = 2e9, sent = (e: Entry) => Math.min(e.size, /\.jpe?g$/i.test(e.name) ? 95 * 1024 * 1024 : 30e6);
/** Claude ne regarde que les premières photos (même nombre dans album_art.rs) ; la page range les suivantes. */
const SEEN = 60;
const isPhoto = (e: Entry) => e.kind !== "video";

/** Le projet d'un dossier ; les retouches sont rangées à part, on cherche alors à quel projet elles sont. */
async function ownerOf(dir: string): Promise<[string, Project] | null> {
  const p = await api.projectOf(dir).catch(() => null);
  if (p) return p;
  if (isExportsPlace(dir)) {
    for (const x of await api.listProjects().catch(() => [] as ProjectEntry[])) {
      const d = await api.deliveryFolder(x.path).catch(() => "");
      if (d && (dir === d || dir.startsWith(d + "/") || dir.startsWith(d + "\\"))) return [x.path, x];
    }
  }
  return null;
}

type Sent = [path: string, p: Project];
/** Tous les albums envoyés, du plus récent au plus ancien ; ceux d'avant la 0.1.54 sont dans la fiche de leur projet. */
async function sentAlbums(list?: ProjectEntry[]): Promise<Sent[]> {
  const [free, all] = await Promise.all([api.albumsFree().catch(() => [] as Sent[]), list ?? api.listProjects().catch(() => [] as ProjectEntry[])]);
  return [...free, ...all.filter((p) => p.album?.url).map((p) => [p.path, p] as Sent)].sort((a, b) => b[1].album!.published - a[1].album!.published);
}
/** Projets dont des photos ont été livrées : leur bouton est allumé. */
export const delivered = new Set<string>();
export async function readDelivered() {
  const l = await api.albumsFree().catch(() => null);
  if (l) { delivered.clear(); for (const [, p] of l) if (p.albumOf) delivered.add(p.albumOf); }
}
const sentRow = ([path, p]: Sent, close: () => void, onChange: () => void) => h("div.recent-row",
  h("div.grow", h("div.strong", p.client || p.name), h("div.small.muted", `${plural(p.album!.count, "photo")} · envoyé le ${fmtDate(p.album!.published)}`, p.album!.locked ? h("span.warn-text", " · à solder") : null)),
  h("button.small", { onclick: () => { close(); void status(path, p, onChange); } }, "Voir le lien"));

/** « Livrer un album » : n'importe quel dossier ou photos de l'ordinateur ; les liens déjà envoyés restent à portée. */
export async function openAlbums() {
  if (!onlineReady()) return setupHelp();
  const m = modal("Livrer des photos"), sent = h("div.recent");
  const pick = async () => { const d = await pickFolder("Dossier des photos à livrer"); if (d) { m.close(); void openAlbum(d); } };
  const some = async () => { const l = await pickPhotos("Photos à livrer"); if (l.length) { m.close(); void openAlbum(dirname(l[0]), l); } };
  m.body.append(h("p", "Choisissez des photos finies, n'importe où sur l'ordinateur ou un disque. Chaque envoi crée un nouveau lien : ceux déjà envoyés ne changent pas."),
    h("div.row.wrap", h("button.primary", { onclick: () => void pick() }, "Choisir un dossier…"), h("button", { onclick: () => void some() }, "Choisir des photos…")), sent);
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Fermer"));
  const l = await sentAlbums();
  if (l.length) sent.append(h("strong.small", "Liens déjà envoyés"), ...l.map((x) => sentRow(x, () => m.close(), () => {})));
}

/** Livrer un dossier ou des photos : toujours un nouveau lien. */
export async function openAlbum(dir: string, files: string[] = [], onChange: () => void = () => {}) {
  if (!onlineReady()) return setupHelp();
  const own = await ownerOf(dir), all = await sentAlbums();
  const before = all.filter(([path, p]) => p.exports === dir || (own && (path === own[0] || p.albumOf === own[0])));
  const p = { name: basename(dir), client: "", category: "", ...own?.[1], album: null } as Project;
  return form({ dir, own: own?.[0] ?? "", p, before }, onChange, files);
}

/** L'occasion change le dessin et les mots de l'album ; les couleurs, elles, viennent toujours des photos. */
const THEMES: [id: string, name: string, message: string, thanks: string][] = [
  ["", "Aucune", "Voici vos photos. Prenez le temps de les regarder.", ""],
  ["noel", "Noël", "Joyeux Noël. Voici vos photos, à partager avec ceux que vous aimez.", "Pour votre confiance, et pour ces moments partagés.\nTrès belles fêtes à vous et à vos proches."],
  ["mariage", "Mariage", "Voici les images de votre mariage. Prenez le temps de revivre cette journée.", "Pour votre confiance, et pour la place que vous nous avez faite ce jour-là.\nTous nos vœux de bonheur à vous deux."],
  ["anniversaire", "Anniversaire", "Joyeux anniversaire. Voici vos photos, pour garder ce jour longtemps.", "Pour votre confiance, et pour ces moments partagés.\nTrès belle année à vous."],
  ["naissance", "Naissance", "Bienvenue au tout-petit. Voici vos photos, à garder pour plus tard.", "Pour votre confiance, et pour ces instants si doux.\nTout le bonheur du monde à votre famille."],
];
/** L'occasion devinée d'après le type de projet et les noms de dossiers ; le photographe la voit et peut la changer. */
function guessTheme(p: Project, where: string): string {
  const t = `${p.name} ${where}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(noel|christmas|xmas)\b/.test(t) ? "noel" : /\b(anniversaire|anniv|birthday)\b/.test(t) ? "anniversaire" : /\b(naissance|nouveau[- ]ne|newborn|bebe|bapteme|baby)\b/.test(t) ? "naissance" : p.category === "mariage" || /\b(mariage|wedding)\b/.test(t) ? "mariage" : "";
}

/** Un envoi à la fois : deux envois du même dossier en même temps se mélangeraient. */
let sending = false;
/** « DIAWARA - 24 décembre » : le nom, et la date écrite à la suite (l'année vient des dossiers au-dessus). */
function nameAndDate(name: string, dir: string): [string, string] {
  const m = /^(.*\S)\s+[-–]\s+(\d{1,2}(?:er)?\s+\p{L}+)(\s+20\d\d)?$/u.exec(name.normalize("NFC"));
  if (!m) return [name, ""];
  const year = m[3]?.trim() ?? dir.split(/[\\/]/).reverse().map((x) => /(?:^|\D)(20\d\d)$/.exec(x)?.[1]).find(Boolean);
  return [m[1], year ? `${m[2]} ${year}` : m[2]];
}

/** Nouvel envoi (`at` vide), ou modification voulue d'un album déjà en ligne (`at` : sa fiche). */
async function form(src: { dir: string; own: string; p: Project; before?: Sent[]; at?: string }, onChange: () => void, files: string[]) {
  const { dir, own, p } = src, edit = !!src.at;
  let at = src.at ?? "";
  const o = settings.online, who = personLabel(p.category).toLowerCase();
  const m = modal(edit ? `Modifier l'album · ${p.client || p.name}` : `Nouvel album pour le ${who} · ${p.name}`, { wide: true, onClose: () => live.stop() });
  let list: Entry[] = [], cover = "";
  const grid = h("div.alb-grid"), count = h("div.strong", "Recherche des photos…"), room = h("div.small.muted"), warn = h("div.small.warn-text"), long = h("div.small.muted");
  const input = (value: string, placeholder = "") => h("input", { type: "text", value, placeholder, spellcheck: false }) as HTMLInputElement;
  const area = (value: string, rows: number) => h("textarea", { rows }, value) as HTMLTextAreaElement;
  const [short, day] = nameAndDate(p.name, dir);
  const name = input(p.client || (!own && !edit && isExportFolder(p.name) ? "" : short.charAt(0).toUpperCase() + short.slice(1)), "Ex. Awa Koné"), date = input(p.shootDate ? new Date(p.shootDate + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }) : day), studio = input(o.studio || settings.watermark.text.replace(/^©\s*/, ""));
  const g = p.album?.url ? p.album : null, words = (id: string) => { const t = THEMES.find((x) => x[0] === id)!; return [t[2], t[3] || o.thanks]; };
  let theme = g?.theme ?? guessTheme(p, dir);
  const message = area(g?.message || words(theme)[0], 2), thanks = area(g?.thanks || words(theme)[1], 4);
  // Le dessin : par Claude, nouveau pour chaque album, ou la page simple.
  let art: Design | null = g?.design ?? null, artOf = "", byClaude = edit ? !!art : o.claude && !!settings.claudeKey;
  const said = (el: HTMLTextAreaElement, i: 0 | 1) => { const v = el.value.trim(); return [words(theme)[i], [art?.message, art?.thanks][i]].includes(v) ? "" : v; };
  const artSeg = h("div.seg"), artHint = h("span.hint");
  const paintArt = () => {
    artSeg.replaceChildren(...([[true, "Par Claude"], [false, "Simple"]] as const).map(([v, t]) => h("button" + (byClaude === v ? ".on" : ""), { onclick: () => {
      if (v && !settings.claudeKey) return toast("Ajoutez votre clé Claude dans Réglages → Claude pour qu'il dessine vos albums.", "err", 8000);
      byClaude = o.claude = v; saveSettings(); paintArt(); paint();
    } }, t)));
    artHint.textContent = byClaude ? "Claude regarde vos photos (en petit) et invente une page pour ce client : couleurs, lettres, mise en page, dessin et mots. Vous la voyez avant l'envoi." : "La même page pour tous ; les couleurs viennent de la photo de couverture.";
  };
  paintArt();
  const themeSeg = h("div.seg");
  const paintTheme = () => themeSeg.replaceChildren(...THEMES.map(([id, t]) => h("button" + (theme === id ? ".on" : ""), { onclick: () => {
    // Les mots suivent l'occasion, sauf ceux que le photographe a écrits lui-même.
    const [a, b] = words(theme), [c, d] = words(id);
    if (message.value === a) message.value = c;
    if (thanks.value === b) thanks.value = d;
    theme = id; paintTheme();
  } }, t)));
  paintTheme();
  const pin = h("input", { type: "text", value: p.album?.pin ?? "", placeholder: "Aucun", maxlength: 12, style: "max-width:140px" }) as HTMLInputElement;
  let days = edit && p.album?.locked ? p.album.days ?? 14 : edit && !p.album?.until && !p.album?.expires ? 0 : [14, 30, 0].includes(o.dlDays) ? o.dlDays : 14;

  // ---------- déjà payé, ou à solder : le client regarde de petites photos, et télécharge quand le studio débloque ----------
  let locked = !!g?.locked;
  const mark = () => { const w = settings.watermark; return { ...w, text: !w.text.trim() || w.text === "© Mon Studio" ? "© " + (studio.value.trim() || "Aperçu") : w.text, ...o.lockMark }; };
  const seen = h("img", { alt: "La photo telle que le client la verra" }) as HTMLImageElement, live = livePreview(seen, () => (locked && cover ? { files: [cover], maxEdge: o.lockWm ? 1280 : 1000, quality: 76, watermark: o.lockWm ? mark() : null } : null));
  const signed = watermarkBox(settings.watermark, o.lockMark, () => { saveSettings(); void live.draw(); });
  const wmOn = h("input", { type: "checkbox", checked: o.lockWm, onchange: () => { o.lockWm = wmOn.checked; saveSettings(); paintLock(); } }) as HTMLInputElement;
  // Ce que le client doit encore, et où il le paie : affichés sur sa page.
  const due = h("input", { type: "text", inputMode: "numeric", value: g?.due ? fcfa(g.due) : "", placeholder: "Ex. 25 000", onblur: () => { due.value = owed() ? fcfa(owed()) : ""; } }) as HTMLInputElement, owed = () => +due.value.replace(/\D/g, "") || 0;
  const wave = h("input", { type: "text", value: o.wave, placeholder: "https://pay.wave.com/m/…", spellcheck: false, oninput: () => { waveHint.textContent = waveOk() ? "" : "Ce n'est pas un lien Wave : il commence par https://pay.wave.com/"; } }) as HTMLInputElement, waveHint = h("span.small.warn"), waveOk = () => !wave.value.trim() || /^https:\/\/([a-z0-9-]+\.)*wave\.com\/\S*$/i.test(wave.value.trim());
  const payPhone = h("input", { type: "tel", value: o.payPhone, placeholder: "Ex. 07 08 09 10 11" }) as HTMLInputElement, autoHint = h("p.small.muted");
  const payReady = () => {
    if (!locked) return true;
    if (!waveOk()) { toast("Le lien Wave n'est pas bon : il commence par https://pay.wave.com/", "err"); wave.focus(); return false; }
    return true;
  };
  const lockBox = h("div",
    h("label.field", h("span", "Reste à payer (FCFA)"), due), h("div.grid2", h("label.field", h("span", "Votre lien Wave"), wave, waveHint), h("label.field", h("span", "Ou votre numéro"), payPhone)), autoHint,
    h("div.wm-preview", seen), h("label.check", wmOn, " Ajouter mon filigrane sur les photos"), signed.el), lockSeg = h("div.seg"), lockHint = h("span.hint");
  const paintLock = () => {
    lockSeg.replaceChildren(...([[false, "Oui, déjà payé"], [true, "Non, à solder"]] as const).map(([v, t]) => h("button" + (locked === v ? ".on" : ""), { onclick: () => { locked = v; paintLock(); } }, t)));
    lockHint.textContent = locked ? `Le ${who} voit toutes ses photos, en petite taille : assez pour regarder, trop peu pour imprimer. Il ne peut rien télécharger. Une fois le solde réglé, l'album se débloque : le même lien donne tout, en haute qualité.` : `Le ${who} peut télécharger tout de suite.`;
    signed.el.style.display = o.lockWm ? "" : "none"; lockBox.style.display = locked ? "" : "none"; if (locked) void live.draw();
  };
  paintLock();

  let drawnFor = "";
  const paint = () => {
    if (!list.some((e) => e.path === cover)) cover = list[0]?.path ?? "";
    if (locked && drawnFor !== cover) { drawnFor = cover; void live.draw(); }
    grid.replaceChildren(...list.map((e) => h("div.alb-t" + (e.path === cover ? ".on" : ""),
      h("button.alb-i", { title: "Mettre en couverture", onclick: () => { cover = e.path; paint(); } }, h("img", { src: fileUrl("thumb", e.path, e.mtime), loading: "lazy" })),
      e.path === cover ? h("span.alb-c", "Couverture") : null,
      h("button.alb-x", { title: "Retirer de l'album", onclick: () => { list = list.filter((x) => x !== e); paint(); } }, "✕"))));
    const raw = list.filter((e) => e.kind === "raw").length, weight = list.reduce((n, e) => n + sent(e), 0);
    count.textContent = list.length ? `${plural(list.length, "photo")} · ${fmtSize(list.reduce((n, e) => n + e.size, 0))}` : "Aucune photo ici";
    long.textContent = [list.length > BIG || weight > BIG_BYTES ? `Grand album (environ ${fmtSize(weight)} en ligne) : l'envoi peut durer plusieurs heures selon votre connexion. Laissez l'application ouverte ; s'il est coupé, relancez-le : seules les photos manquantes repartent. Le client le téléchargera en plusieurs fichiers.` : "",
      byClaude && list.length > SEEN ? `Claude regarde les ${SEEN} premières photos pour dessiner la page ; les suivantes sont rangées à la suite, dans l'ordre.` : ""].filter(Boolean).join(" ");
    warn.textContent = raw ? `${plural(raw, "photo")} en RAW : vos retouches ne sont pas dessus. Choisissez plutôt le dossier des photos retouchées.`
      : !list.length ? "Cliquez sur « Changer de dossier… » et choisissez celui où vous avez exporté vos photos, n'importe où sur l'ordinateur." : "";
    go.disabled = !list.length;
  };
  const load = async (d: string) => {
    list = (await api.listFolder(d, false).catch(() => [] as Entry[])).filter((e) => isPhoto(e) && e.rating >= 0);
    if (m.body.isConnected) paint();
  };
  const daySeg = h("div.seg");
  const paintDays = () => daySeg.replaceChildren(...([[14, "2 semaines"], [30, "1 mois"], [0, "Toujours"]] as const).map(([v, t]) => h("button" + (days === v ? ".on" : ""), { onclick: () => { days = v; paintDays(); } }, t)));
  paintDays();
  const prog = progressBar(); prog.el.style.display = "none";
  const look = () => {
    if (!payReady()) return;
    if (!name.value.trim()) { toast(`Écrivez le nom du ${who} : il est sur la couverture de l'album`); return name.focus(); }
    const photos = [...list.filter((e) => e.path === cover), ...list.filter((e) => e.path !== cover)], now = photos.map((e) => e.path).join("\n");
    // Photos changées depuis le dessin : il garde son style, la page les range elle-même.
    if (art && artOf && artOf !== now) art = { ...art, rows: [] };
    artOf = now;
    preview({ photos, claude: byClaude, design: byClaude ? art : null, own: { message: said(message, 0), thanks: said(thanks, 1) }, occasion: theme ? THEMES.find((x) => x[0] === theme)![1] : "", past: o.looks, key: settings.claudeKey,
      album: () => ({ client: name.value.trim(), date: date.value.trim(), studio: studio.value.trim(), message: message.value.trim(), thanks: thanks.value.trim(), theme, days, locked, signed: locked && o.lockWm, due: owed(), wave: wave.value.trim(), phone: payPhone.value.trim() }),
      drawn: (d) => { const a = said(message, 0), b = said(thanks, 1); art = d; if (!a) message.value = d.message; if (!b) thanks.value = d.thanks; },
      go: edit ? "Mettre l'album à jour" : "Créer le lien", send: (d) => void send(d) });
  };
  const go = h("button.primary", { disabled: true, onclick: look }, "Voir l'album") as HTMLButtonElement;
  const send = async (design: Design | null) => {
    if (!name.value.trim()) { toast(`Écrivez le nom du ${who} : il est sur la couverture de l'album`); return name.focus(); }
    const order = [cover, ...list.map((e) => e.path).filter((x) => x !== cover)];
    if (sending) return toast("Un album est déjà en cours d'envoi. Attendez qu'il soit fini.");
    sending = go.disabled = true; prog.el.style.display = "";
    o.studio = studio.value.trim(); if (!theme && !design) o.thanks = thanks.value.trim(); o.dlDays = days; if (locked) { o.wave = wave.value.trim(); o.payPhone = payPhone.value.trim(); } saveSettings();
    let rec = p;
    const job = "alb" + Date.now().toString(36);
    const off = await listen<{ done: number; total: number; name: string; job?: string }>("copy-progress", (x) => { if (x.job === job) prog.set(x.done, x.total, x.name); });
    try {
      if (!at) [at, rec] = await api.albumNew(dirOf(), own);
      rec.album = await api.albumPublish(cfg(), { project: at, files: order, client: name.value.trim(), date: date.value.trim(), studio: o.studio, message: message.value.trim(), thanks: thanks.value.trim(), theme, design, pin: pin.value.trim(), days, locked, mark: locked && o.lockWm ? mark() : null, due: owed(), wave: wave.value.trim(), phone: payPhone.value.trim(), maxGo: o.maxGo }, job);
      if (rec.media === "album") rec.client = name.value.trim();
      if (own) delivered.add(own);
      if (design) { const f = [...new Set(design.css.match(/Bodoni|Cormorant|Garamond|Gloock|Italiana|Pinyon|Jost|DM Sans|Syne|Fredoka|Big Shoulders/g))]; o.looks = [`${design.concept} (${f.join(", ")})`, ...o.looks].slice(0, 6); saveSettings(); }
      m.close(); onChange(); void status(at, rec, onChange, edit ? "edit" : "new");
    } catch (e) { toast("Album non envoyé : " + e, "err", 12000); go.disabled = false; prog.el.style.display = "none"; }
    finally { sending = false; off(); }
  };

  const prev = src.before ?? [];
  m.body.append(
    edit ? h("div.card.soft", `Le lien reste le même : ${p.client || `le ${who}`} verra ces photos à la place des anciennes. Pour un autre envoi, fermez et utilisez « Livrer au client » : il aura son propre lien.`)
      : prev.length ? h("div.card.soft", h("div.recent", h("strong.small", "Déjà envoyé d'ici. Ce nouvel envoi aura son propre lien, les anciens ne changent pas."), ...prev.slice(0, 3).map((x) => sentRow(x, () => m.close(), onChange)))) : null,
    h("p.muted", `Le ${who} reçoit un lien vers une page à son nom, comme un catalogue : ses photos en grand, votre mot de remerciement, puis le téléchargement en qualité d'origine, sans filigrane.`),
    h("div.grid2.alb",
      h("div", h("div.row", count, h("div.grow"), h("button.small", { onclick: async () => { const d = await pickFolder("Dossier des photos finies", dirOf()); if (d) void load(d); } }, "Changer de dossier…"),
        h("button.small", { onclick: async () => { const l = await pickPhotos("Photos à ajouter", dirOf()), add = (await entries(l)).filter((e) => !list.some((x) => x.path === e.path)); list = [...list, ...add]; paint(); } }, "Ajouter des photos…")),
        warn, long, h("div.small.muted", "Cliquez sur une photo pour la mettre en couverture."), grid, room, roomField(() => paintRoom())),
      h("div",
        h("div.field", h("span", `Le ${who} a tout payé ?`), lockSeg, lockHint), lockBox,
        h("label.field", h("span", "Nom sur la couverture"), name), h("label.field", h("span", "Date"), date),
        h("div.field", h("span", "Dessin de l'album"), artSeg, artHint), h("div.field", h("span", "Occasion"), themeSeg, h("span.hint", "Elle change le dessin et les mots.")),
        h("label.field", h("span", "Mot d'ouverture"), message), h("label.field", h("span", "Après « Merci »"), thanks),
        h("label.field", h("span", "Nom du studio"), studio),
        h("div.field", h("span", "Téléchargement possible pendant"), daySeg, h("span.hint", "Pour un album à solder, le compte commence le jour où vous débloquez. Ensuite, les fichiers en haute définition s'effacent en ligne pour libérer votre espace. Le lien marche toujours et l'album reste visible. Vos photos sur le disque ne bougent pas.")),
        h("div.field", h("span", "Code d'accès (facultatif)"), h("div.row", pin, h("button.small", { onclick: () => { pin.value = String(Math.floor(1000 + Math.random() * 9000)); } }, "Générer"))))),
    prog.el);
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Annuler"), go);
  const dirOf = () => list[0]?.dir ?? dir;
  let used = -1; const paintRoom = () => { if (used >= 0) room.textContent = `Votre espace en ligne : ${fmtSize(used)} utilisés sur ${Math.max(10, o.maxGo)} Go${o.maxGo > 10 ? "" : " gratuits"}.`; };
  api.onlineUsage(cfg()).then((u) => { used = u.used; paintRoom(); autoHint.textContent = u.wave ? "Paiement Wave relié : dès que le montant est payé, l'album se débloque tout seul." : "Quand le client dit avoir payé, l'application vous prévient : vérifiez dans Wave, puis débloquez en un clic."; }, () => {});
  if (files.length) { list = await entries(files); paint(); }
  else await load(own && dir === own ? await api.deliveryFolder(own).catch(() => dir) : dir);
}

/** Les fiches de ces photos, dans l'ordre donné ; un fichier absent est laissé de côté. */
async function entries(files: string[]): Promise<Entry[]> {
  const dirs = [...new Set(files.map(dirname))];
  const all = new Map((await Promise.all(dirs.map((d) => api.listFolder(d, false).catch(() => [] as Entry[])))).flat().map((e) => [e.path.normalize("NFC"), e])); // le Mac écrit « é » de deux façons
  const out = files.flatMap((f) => { const e = all.get(f.normalize("NFC")); return e && isPhoto(e) ? [e] : []; });
  if (out.length < files.length) toast(`${plural(files.length - out.length, "fichier")} introuvable${files.length - out.length > 1 ? "s" : ""} ou d'un format non pris en charge.`, "err", 8000);
  return out;
}

const fcfa = (n: number) => n.toLocaleString("fr-FR").replace(/\u202f/g, " ");
const WEEKS = 14 * 86_400_000;
/** Ce que le client doit savoir : jusqu'à quand télécharger, ou jusqu'à quand l'album est là. */
function lasts(g: Gallery): string {
  if (g.locked) return "";
  if (g.until) return `Téléchargez vos photos jusqu'au ${fmtDate(g.until)}. Après cette date, votre album reste visible avec ce lien, mais les photos ne peuvent plus être téléchargées.`;
  if (!g.expires) return "Il reste en ligne sans limite de durée.";
  const d = Math.round((g.expires - g.published) / 86_400_000);
  return `Il est disponible ${d >= 364 && d <= 367 ? "pendant 1 an, " : d >= 29 && d <= 31 ? "pendant 1 mois, " : ""}jusqu'au ${fmtDate(g.expires)}.`;
}

let asked = 0, billed = 0;
/** Albums à solder, toutes les 5 minutes : le client dit avoir payé, ou Wave le confirme et l'album s'est ouvert seul. */
async function watchBills(list: ProjectEntry[]) {
  if (Date.now() - billed < 290_000) return;
  billed = Date.now();
  for (const [path, p] of await sentAlbums(list)) {
    const g = p.album!; if (!g.locked) continue;
    const s = await api.albumState(cfg(), path).catch(() => null); if (!s) continue;
    const open = s.locked === false, key = open ? `paid:${g.id}:${s.paid}` : s.claimed ? `claim:${g.id}:${s.claimed}` : "";
    if (!key || settings.notified[key]) continue;
    settings.notified[key] = new Date().toISOString().slice(0, 10); saveSettings();
    const t = open ? `${p.client || p.name} a payé : l'album est débloqué.` : `${p.client || p.name} dit avoir payé le reste. Vérifiez dans Wave, puis débloquez l'album.`;
    if (open) { g.locked = false; g.until = s.until; }
    toast(t, "ok", 15000, { label: "Voir l'album", run: () => void status(path, p, () => {}) });
    if (settings.notify) notify("Sixtine Studio 8 · album", t);
  }
}
/** Une fois par heure : prévient quand un client demande plus de temps, ou n'a rien téléchargé à 3 jours de la fin. */
export async function watchAlbums(list: ProjectEntry[]) {
  if (!onlineReady()) return;
  await watchBills(list);
  if (Date.now() - asked < 3600_000) return;
  asked = Date.now();
  for (const [path, p] of await sentAlbums(list)) {
    const g = p.album!, end = g.until || g.expires, asks = `keep:${g.id}:${end}`, late = `late:${g.id}:${end}`;
    const soon = !!g.until && g.until > Date.now() && g.until - Date.now() < 3 * 86_400_000 && !settings.notified[late];
    // Au-delà d'un mois après la fin, on ne demande plus rien au serveur pour cet album.
    if (!end || Date.now() > end + (g.until ? 30 * 86_400_000 : 0) || (settings.notified[asks] && !soon)) continue;
    const s = await api.albumState(cfg(), path).catch(() => null);
    const key = s?.keep && !settings.notified[asks] ? asks : s && soon && !s.downloaded ? late : "";
    if (!key) continue;
    settings.notified[key] = new Date().toISOString().slice(0, 10); saveSettings();
    const t = key === late ? `${p.client || p.name} n'a pas encore téléchargé ${s!.got?.length ? "toutes " : ""}ses photos : c'est possible jusqu'au ${fmtDate(end)}.`
      : g.until ? `${p.client || p.name} demande plus de temps pour télécharger ses photos.` : `${p.client || p.name} demande à garder son album en ligne.`;
    toast(t, "ok", 15000, { label: "Voir l'album", run: () => void status(path, p, () => {}) });
    if (settings.notify) notify("Sixtine Studio 8 · album", t);
  }
}

async function status(path: string, p: Project, onChange: () => void, fresh: "" | "new" | "edit" | "paid" = "") {
  const g = p.album!, who = personLabel(p.category).toLowerCase(), own = p.media === "album" ? p.albumOf || "" : path;
  const m = modal(`Album en ligne · ${p.media === "album" ? p.client || p.name : p.name}`, { wide: true });
  const text = g.locked ? `${p.client ? `Bonjour ${p.client}` : "Bonjour"}, vos photos sont prêtes ! Vous pouvez déjà toutes les regarder ici :\n${g.url}${g.pin ? `\nCode : ${g.pin}` : ""}\n${g.due ? `Reste à payer : ${fcfa(g.due)} FCFA. ` : ""}Dès que votre solde est réglé, ce même lien vous permet de les télécharger en haute qualité.`
    : fresh === "paid" ? `${p.client ? `Bonjour ${p.client}` : "Bonjour"}, votre solde est bien reçu, merci ! Vos photos sont débloquées, avec le même lien :\n${g.url}${g.pin ? `\nCode : ${g.pin}` : ""}\n${lasts(g)}`
    : `${p.client ? `Bonjour ${p.client}` : "Bonjour"}, vos photos sont prêtes. Merci pour votre confiance !\nVotre album, à regarder et à télécharger :\n${g.url}${g.pin ? `\nCode : ${g.pin}` : ""}\n${lasts(g)}`;
  const phone = h("input", { type: "tel", placeholder: "Ex. 07 08 09 10 11", value: settings.clientPhones[path] ?? settings.clientPhones[own] ?? "",
    onchange: () => { const v = phone.value.trim(); if (v) settings.clientPhones[path] = v; else delete settings.clientPhones[path]; saveSettings(); } }) as HTMLInputElement;
  const state = h("div.card.soft", h("span.muted", "Lecture…"));
  const over = !!g.until && g.until < Date.now();
  const keep = async (date: number, until: boolean) => {
    try { p.album = await api.albumKeep(cfg(), path, date, until); toast(until ? `Téléchargement possible jusqu'au ${fmtDate(date)}` : "Album gardé pour toujours", "ok"); m.close(); onChange(); void status(path, p, onChange); }
    catch (e) { toast("Durée non changée : " + e, "err", 9000); }
  };
  const unlock = async () => {
    if (!(await confirmBox("Le solde est bien reçu ?", `Le ${who} pourra télécharger toutes ses photos en haute définition.`, "Débloquer l'album"))) return;
    try { p.album = await api.albumUnlock(cfg(), path); m.close(); onChange(); void status(path, p, onChange, "paid"); }
    catch (e) { toast("Album non débloqué : " + e, "err", 9000); }
  };
  const change = () => {
    // Les photos de l'album telles qu'elles sont, la couverture d'abord.
    const f = Object.entries(g.files).sort(([a], [b]) => Number(b === g.cover) - Number(a === g.cover)).map(([, x]) => (/^([\\/]|[A-Za-z]:)/.test(x) ? x : join(path, x)));
    m.close(); void form({ dir: p.exports && p.media === "album" ? p.exports : path, own, p, at: path }, onChange, f);
  };
  m.body.append(
    ...(fresh ? [h("div.card.ok-box", h("strong", fresh === "new" ? "Le nouveau lien est prêt. " : fresh === "paid" ? "L'album est débloqué. " : "L'album est à jour. "), fresh === "new" ? `Il reste à l'envoyer au ${who}.` : fresh === "paid" ? `Prévenez le ${who} : le lien est le même.` : "Le lien n'a pas changé.")] : []),
    g.locked ? h("div.card.soft", h("div.strong", g.due ? `Album à solder : reste ${fcfa(g.due)} FCFA` : "Album à solder"), h("p.small.muted", `Le ${who} voit ses photos en petite taille, sans pouvoir les télécharger.`), h("button.primary", { onclick: () => void unlock() }, "Solde reçu : débloquer")) : null,
    h("div.share", h("div.share-url", g.url), g.pin ? h("div.small", "Code d'accès : ", h("strong", g.pin)) : null,
      h("label.wa-phone", `Numéro WhatsApp du ${who} (facultatif) `, phone),
      h("div.row.wrap",
        h("button.primary", { onclick: async () => toast((await copyText(text)) ? "Message et lien copiés : collez-les dans WhatsApp ou un SMS" : "Copie impossible", "ok") }, "Copier le message"),
        h("button.wa", { onclick: () => sendWhatsApp(phone.value, text, who) }, "Envoyer par WhatsApp"),
        h("button", { onclick: () => openUrl(g.url + "?apercu") }, `Voir comme le ${who}`)),
      h("div.small.muted", `${plural(g.count, "photo")} en ligne depuis le ${fmtDate(g.published)}`, g.expires ? ` · jusqu'au ${fmtDate(g.expires)}` : " · pour toujours", g.until ? (over ? ` · téléchargement terminé le ${fmtDate(g.until)}` : ` · téléchargement jusqu'au ${fmtDate(g.until)}`) : "")),
    state,
    h("div.row.wrap",
      h("button", { title: "Changer les photos ou les textes de ce lien", onclick: change }, "Modifier cet album…"),
      g.until ? (over ? h("button", { title: "Renvoie les photos en haute définition, avec le même lien", onclick: change }, "Remettre le téléchargement…")
        : h("button", { onclick: () => void keep(g.until! + WEEKS, true) }, "2 semaines de plus")) : null,
      g.expires ? h("button", { onclick: () => void keep(0, false) }, "Garder pour toujours") : null,
      own && p.status !== "livre" ? h("button", { onclick: async () => {
        try { await api.updateProject(own, { status: "livre", deliveredAt: Date.now() }); toast("Projet marqué livré", "ok"); m.close(); onChange(); } catch (e) { toast(String(e), "err"); }
      } }, "Marquer le projet comme livré") : null,
      h("button.danger", { onclick: async () => {
        if (!(await confirmBox("Supprimer l'album en ligne ?", "Le lien ne fonctionnera plus. Vos photos sur le disque ne sont pas touchées.", "Supprimer en ligne", true))) return;
        try { await api.albumRemove(cfg(), path); p.album = null; void readDelivered(); toast("Album effacé en ligne", "ok"); m.close(); onChange(); } catch (e) { toast(String(e), "err"); }
      } }, "Supprimer en ligne")));
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Fermer"));
  try {
    const s = await api.albumState(cfg(), path);
    // Payé pendant ce temps : l'album s'est ouvert tout seul.
    if (g.locked && s.locked === false && m.body.isConnected) { g.locked = false; g.until = s.until; m.close(); onChange(); return void status(path, p, onChange, "paid"); }
    const some = (s.got ?? []).filter((n) => n in g.files).length;
    state.replaceChildren(...(s.paid ? [h("div.strong.ok-text", `✓ ${fcfa(s.paidSum ?? 0)} FCFA payés par Wave le ${fmtDateTime(s.paid)}`)] : g.locked && s.claimed ? [h("div.warn-text", `Le ${who} dit avoir payé le ${fmtDateTime(s.claimed)}. Vérifiez dans Wave, puis cliquez sur « Solde reçu : débloquer ».`)] : []), s.downloaded ? h("div.strong.ok-text", `✓ Photos téléchargées par le ${who} le ${fmtDateTime(s.downloaded)}`)
      : some ? h("div.strong", `Le ${who} a téléchargé ${plural(some, "photo")} sur ${g.count} pour l'instant.`)
      : s.opened ? h("div.strong", `Le ${who} a ouvert l'album le ${fmtDateTime(s.opened)}, ${g.locked ? "pour regarder ses photos" : "sans rien télécharger pour l'instant"}.`)
        : h("div.strong", `Pas encore ouvert par le ${who}.`),
    ...(s.keep && g.until ? [h("div.warn-text", over ? `Le ${who} demande à nouveau ses photos. Si vous êtes d'accord, cliquez sur « Remettre le téléchargement… ».` : `Le ${who} demande plus de temps pour télécharger. Si vous êtes d'accord, cliquez sur « 2 semaines de plus ».`)] : []),
    ...(s.keep && g.expires ? [h("div.warn-text", `Le ${who} demande à garder son album en ligne après le ${fmtDate(g.expires)}. Si vous êtes d'accord, cliquez sur « Garder pour toujours ».`)] : []));
  } catch (e) { state.replaceChildren(h("div.warn-text", /n'existe plus/.test(String(e)) ? "Cet album n'est plus en ligne. « Modifier cet album… » le remet avec le même lien." : String(e))); }
}
