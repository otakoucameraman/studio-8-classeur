// Sélection client en ligne : Studio 8 Sélection met des JPEG légers sur le serveur du studio,
// le client choisit depuis un lien, et Studio 8 Sélection récupère les originaux choisis.
import { api, basename, copyText, Entry, join, listen, OnlineCfg, openUrl, pickFolder, ProjectEntry, reveal, Selection } from "./api";
import { confirmBox, fmtDate, fmtDateTime, h, modal, plural, progressBar, saveSettings, settings, toast } from "./ui";

export const cfg = (): OnlineCfg => ({ url: settings.online.url, token: settings.online.token });
export const onlineReady = () => !!(settings.online.url && settings.online.token);

/** Dernière sélection connue de chaque projet (chemin -> sélection). */
export const selCache = new Map<string, Selection | null>();
/** Dernière erreur de lecture (ex. galerie expirée et effacée en ligne). */
const selErr = new Map<string, string>();

export async function fetchSelection(p: ProjectEntry): Promise<Selection | null> {
  if (!p.gallery?.id || !onlineReady()) return null;
  const s = await api.gallerySelection(cfg(), p.path).then((s) => { selErr.delete(p.path); return s; }, (e) => { selErr.set(p.path, String(e)); return null; });
  selCache.set(p.path, s);
  return s;
}

/** Petite pastille dans la liste des projets. */
export function galleryChip(p: ProjectEntry, s: Selection | null | undefined): HTMLElement | null {
  const c = chip(p, s);
  return c ? h("div.follow", c) : null;
}

function chip(p: ProjectEntry, s: Selection | null | undefined): HTMLElement | null {
  const g = p.gallery;
  if (!g?.id) return null;
  if (g.appliedAt) return h("span.fchip.ok", `🌐 Sélection client récupérée (${g.appliedCount})`);
  if (!s) return h("span.fchip", "🌐 En ligne · " + plural(g.count, "photo"));
  if (s.validated) return h("span.fchip.ok", `🌐 Client : ${s.picked.length} choisies ✓ à récupérer`);
  if (s.picked.length) return h("span.fchip.warn", `🌐 Client en train de choisir · ${s.picked.length}${p.deliverCount ? "/" + p.deliverCount : ""}`);
  if (s.opened) return h("span.fchip.warn", "🌐 Lien ouvert par le client");
  return h("span.fchip", "🌐 Lien envoyé · pas encore ouvert");
}

const isPhoto = (e: Entry) => e.kind === "raw" || e.kind === "image";

/** Dossier des photos à proposer : 01_RAW (ou équivalent), sinon le projet. */
async function defaultSource(p: ProjectEntry): Promise<string> {
  const dirs = await api.listDirs(p.path).catch(() => []);
  const raw = dirs.find((d) => /raw|brut|original/i.test(d.name)) ?? null;
  return raw ? raw.path : p.path;
}

function shareText(p: ProjectEntry, url: string, pin: string): string {
  const who = p.client ? `Bonjour ${p.client}` : "Bonjour";
  const n = p.deliverCount ? ` Vous pouvez en choisir ${p.deliverCount}.` : "";
  return `${who}, vos photos sont prêtes ! Choisissez vos préférées ici :${n}\n${url}${pin ? `\nCode : ${pin}` : ""}`;
}

/** Fenêtre principale : envoyer au client, suivre et récupérer sa sélection. */
export function openGallery(p: ProjectEntry, onChange: () => void) {
  if (!onlineReady()) return setupHelp();
  if (p.gallery?.id) return statusView(p, onChange);
  publishForm(p, onChange);
}

function setupHelp() {
  const m = modal("Sélection en ligne");
  m.body.append(
    h("p", "Pour envoyer un lien de sélection à vos clients, Studio 8 Sélection doit connaître le serveur en ligne du studio."),
    h("p.muted", "Allez dans Réglages → Sélection en ligne, puis collez l'adresse et la clé du serveur."),
  );
  m.foot.append(h("button.primary", { onclick: () => { m.close(); window.dispatchEvent(new CustomEvent("planche:settings", { detail: "online" })); } }, "Ouvrir les réglages"));
}

function publishForm(p: ProjectEntry, onChange: () => void, adding = false) {
  const o = settings.online;
  const m = modal((adding ? "Ajouter des photos · " : "Envoyer au client pour sélection · ") + p.name, { wide: true });
  const st = { source: "", files: [] as Entry[], onlyRated: false, maxEdge: o.maxEdge || 1600, wm: o.watermark, days: o.days || 60 };
  const count = h("div.strong", "Recherche des photos…");
  const srcLabel = h("div.path", "…");
  const title = h("input", { type: "text", value: p.name }) as HTMLInputElement;
  const message = h("textarea", { rows: 3 }, (p.client ? `Bonjour ${p.client}, ` : "Bonjour, ") + "voici les photos de votre séance. Choisissez vos préférées en touchant le cœur ♥.") as HTMLTextAreaElement;
  const target = h("input.num", { type: "number", min: 0, max: 2000, value: p.deliverCount ?? "", placeholder: "15" }) as HTMLInputElement;
  const pin = h("input", { type: "text", value: p.gallery?.pin ?? "", placeholder: "Aucun", maxlength: 12, style: "max-width:140px" }) as HTMLInputElement;
  const studio = h("input", { type: "text", value: o.studio || settings.watermark.text.replace(/^©\s*/, ""), placeholder: "Nom du studio" }) as HTMLInputElement;

  const visible = () => st.files.filter((e) => isPhoto(e) && e.rating >= 0 && (!st.onlyRated || e.rating > 0));
  const recount = () => {
    const n = visible().length;
    const rejected = st.files.filter((e) => isPhoto(e) && e.rating < 0).length;
    count.textContent = n ? `${plural(n, "photo")} seront mises en ligne` : "Aucune photo dans ce dossier";
    if (rejected) count.append(h("span.muted.small", ` · ${plural(rejected, "photo rejetée")} laissée${rejected > 1 ? "s" : ""} de côté`));
    (go as HTMLButtonElement).disabled = !n;
  };
  const load = async (dir: string) => {
    st.source = dir; srcLabel.textContent = dir;
    count.textContent = "Recherche des photos…";
    st.files = await api.listFolder(dir, false).catch(() => []);
    recount();
  };

  const seg = <T,>(opts: [T, string][], get: () => T, set: (v: T) => void) => {
    const el = h("div.seg");
    const paint = () => el.replaceChildren(...opts.map(([v, t]) => h("button" + (get() === v ? ".on" : ""), { onclick: () => { set(v); paint(); } }, t)));
    paint();
    return el;
  };

  const prog = progressBar(); prog.el.style.display = "none";
  m.body.append(
    h("p.muted", "Studio 8 Sélection prépare des copies légères avec filigrane et les met en ligne. Le client reçoit un lien, voit ", h("strong", "seulement ses photos"), " et choisit ses préférées depuis son téléphone. Vos originaux ne quittent pas le disque."),
    h("div.grid2",
      h("div",
        h("div.field", h("span", "Photos proposées"), srcLabel, h("div.row", count), h("div.row",
          h("button.small", { onclick: async () => { const d = await pickFolder("Dossier des photos à proposer", st.source); if (d) load(d); } }, "Changer de dossier…"),
          h("label.check", h("input", { type: "checkbox", onchange: (e: Event) => { st.onlyRated = (e.target as HTMLInputElement).checked; recount(); } }), "Seulement les photos avec ★"))),
        h("label.field", h("span", "Titre de la galerie"), title),
        h("label.field", h("span", "Message pour le client"), message),
        h("label.field", h("span", "Nom du studio"), studio)),
      h("div",
        h("label.field.inline", h("span", "Photos à choisir"), target, h("span.hint", "le client voit un compteur « 8 / 15 »")),
        h("div.field", h("span", "Code d'accès (facultatif)"), h("div.row", pin, h("button.small", { onclick: () => { pin.value = String(Math.floor(1000 + Math.random() * 9000)); } }, "Générer"), h("button.small", { onclick: () => { pin.value = ""; } }, "Sans code")),
          h("span.hint", "Le lien est déjà secret ; le code ajoute une protection si le lien circule.")),
        h("div.field", h("span", "Qualité en ligne"), seg<number>([[1200, "Légère · 1200 px"], [1600, "Normale · 1600 px"], [2048, "Grande · 2048 px"]], () => st.maxEdge, (v) => (st.maxEdge = v))),
        h("label.check", h("input", { type: "checkbox", checked: st.wm, onchange: (e: Event) => (st.wm = (e.target as HTMLInputElement).checked) }), `Filigrane « ${settings.watermark.logo ? "logo" : settings.watermark.text || "©"} » au centre`),
        h("div.field", h("span", "La galerie s'efface toute seule après"), seg<number>([[30, "30 jours"], [60, "60 jours"], [90, "90 jours"], [0, "Jamais"]], () => st.days, (v) => (st.days = v))))),
    prog.el,
  );

  const go = h("button.primary", { onclick: async () => {
    const files = visible().map((e) => e.path);
    if (!files.length) return;
    (go as HTMLButtonElement).disabled = true; prog.el.style.display = "";
    o.studio = studio.value.trim(); o.maxEdge = st.maxEdge; o.watermark = st.wm; o.days = st.days; saveSettings();
    const job = "pub" + Date.now().toString(36);
    const off = await listen<{ done: number; total: number; name: string; job?: string }>("copy-progress", (x) => { if (x.job === job) prog.set(x.done, x.total, x.name); });
    try {
      const wm = settings.watermark;
      // En ajout, les photos déjà en ligne sont gardées (elles ne sont pas renvoyées).
      const all = adding ? [...new Set([...Object.values(p.gallery?.files ?? {}).map((r) => (/^([A-Za-z]:|\/)/.test(r) ? r : join(p.path, r))), ...files])] : files;
      const r = await api.galleryPublish(cfg(), {
        project: p.path, files: all, title: title.value.trim() || p.name, studio: studio.value.trim(), message: message.value.trim(),
        target: Math.max(0, Math.round(+target.value || 0)), pin: pin.value.trim(),
        maxEdge: st.maxEdge, quality: st.maxEdge <= 1200 ? 55 : 62, expiresDays: st.days,
        watermark: st.wm ? { text: wm.text || "©", logo: wm.logo, position: "center", opacity: 0.35, scale: 0.45 } : null,
      }, job);
      m.close();
      p.gallery = r.gallery;
      if (+target.value > 0 && !p.deliverCount) p.deliverCount = Math.round(+target.value);
      if (r.failed.length) toast(`${r.failed.length} photo(s) non envoyée(s) : ${r.failed[0][1]}`, "err", 9000);
      onChange();
      statusView(p, onChange, true);
    } catch (e) { toast("Envoi impossible : " + e, "err", 9000); (go as HTMLButtonElement).disabled = false; prog.el.style.display = "none"; }
    finally { off(); }
  } }, adding ? "Mettre à jour la galerie" : "Mettre en ligne");
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), go);
  defaultSource(p).then(load);
}

async function statusView(p: ProjectEntry, onChange: () => void, fresh = false) {
  const g = p.gallery!;
  const m = modal("Sélection en ligne · " + p.name, { wide: true });
  const text = shareText(p, g.url, g.pin);
  const state = h("div.card.soft", h("div.loading", h("div.spinner"), "Lecture de la sélection du client…"));
  const actions = h("div.row.wrap");
  const phone = h("input", { type: "tel", placeholder: "Ex. 07 08 09 10 11", value: settings.clientPhones[p.path] ?? "",
    onchange: () => { const v = phone.value.trim(); if (v) settings.clientPhones[p.path] = v; else delete settings.clientPhones[p.path]; saveSettings(); } }) as HTMLInputElement;
  m.body.append(
    fresh ? h("div.card.ok-box", h("strong", "C'est en ligne ! "), `${plural(g.count, "photo")} prêtes. Envoyez maintenant le lien au client.`) : null,
    h("div.share",
      h("div.share-url", g.url),
      g.pin ? h("div.small", "Code d'accès : ", h("strong", g.pin)) : null,
      h("label.wa-phone", "Numéro WhatsApp du client (facultatif) ", phone),
      h("div.row.wrap",
        h("button.primary", { onclick: async () => toast((await copyText(text)) ? "Message et lien copiés : collez-les dans WhatsApp ou un SMS" : "Copie impossible", "ok") }, "Copier le message"),
        h("button.wa", { onclick: () => sendWhatsApp(phone.value, text) }, "Envoyer par WhatsApp"),
        h("button", { onclick: () => openUrl(g.url + "?apercu") }, "Voir comme le client")),
      h("div.small.muted", `${plural(g.count, "photo")} en ligne depuis le ${fmtDate(g.published)}`, g.expires ? ` · effacée automatiquement le ${fmtDate(g.expires)}` : "")),
    state, actions,
  );
  m.foot.append(h("button", { onclick: () => m.close() }, "Fermer"));

  const s = await fetchSelection(p);
  onChange();
  const picked = s?.picked ?? [];
  const n = p.deliverCount ?? 0;
  state.replaceChildren(
    !s ? (/n'existe plus/.test(selErr.get(p.path) ?? "")
      ? h("div", h("div.strong.warn-text", "La galerie n'existe plus en ligne"), h("div.muted", "Elle a expiré ou a été effacée. « Ajouter des photos… » la remet en ligne avec le même lien."))
      : h("p.muted", "Sélection illisible pour le moment (connexion internet ?)."))
      : s.validated ? h("div", h("div.strong.ok-text", `✓ Sélection validée par le client${s.validatedAt ? " le " + fmtDateTime(s.validatedAt) : ""}`),
        h("div", `${plural(picked.length, "photo choisie", "photos choisies")}${n ? ` sur ${n} prévues` : ""}${n && picked.length > n ? ` · ${picked.length - n} en plus` : ""}`),
        s.comment ? h("blockquote.small", "« " + s.comment + " »") : null)
        : picked.length ? h("div", h("div.strong.warn-text", "Le client est en train de choisir"), h("div", `${picked.length}${n ? " / " + n : ""} photos choisies pour l'instant · ${fmtDateTime(s.updated)}`))
          : s.opened ? h("div", h("div.strong", "Le client a ouvert le lien"), h("div.muted", "le " + fmtDateTime(s.opened) + " · aucune photo choisie pour l'instant"))
            : h("div", h("div.strong", "Pas encore ouvert par le client"), h("div.muted", "Envoyez-lui le lien ci-dessus.")),
    g.appliedAt ? h("div.small.muted", `Dernière récupération : ${plural(g.appliedCount, "photo")} le ${fmtDateTime(g.appliedAt)}`) : null,
  );

  actions.replaceChildren(
    picked.length ? h("button" + (s?.validated ? ".primary" : ""), { onclick: async () => {
      if (!s!.validated && !(await confirmBox("Récupérer maintenant ?", "Le client n'a pas encore validé : sa sélection peut encore changer. Copier quand même les photos choisies pour l'instant ?", "Copier"))) return;
      try {
        const r = await api.galleryApply(p.path, picked);
        p.gallery = { ...g, appliedAt: Date.now(), appliedCount: r.copied + r.already };
        toast(`${plural(r.copied, "original copié", "originaux copiés")} dans ${basename(r.dest)}${r.already ? ` (${r.already} déjà présents)` : ""}${r.missing.length ? ` · ${r.missing.length} introuvable(s)` : ""}`, r.missing.length ? "err" : "ok", 8000);
        reveal(r.dest);
        m.close(); onChange();
      } catch (e) { toast("Copie impossible : " + e, "err", 8000); }
    } }, `Récupérer la sélection (${picked.length}) dans le dossier Sélection`) : null,
    h("button", { onclick: () => { m.close(); publishForm(p, onChange, true); } }, "Ajouter des photos…"),
    s?.validated ? h("button", { onclick: async () => {
      try { await api.galleryReopen(cfg(), p.path); toast("Le client peut à nouveau modifier sa sélection", "ok"); m.close(); statusView(p, onChange); } catch (e) { toast(String(e), "err"); }
    } }, "Rouvrir pour le client") : null,
    h("button.danger", { onclick: async () => {
      if (!(await confirmBox("Supprimer la galerie en ligne ?", "Le lien ne fonctionnera plus et les copies en ligne seront effacées. Vos originaux et le dossier Sélection ne sont pas touchés.", "Supprimer en ligne", true))) return;
      try { await api.galleryRemove(cfg(), p.path); p.gallery = null; selCache.delete(p.path); toast("Galerie effacée en ligne", "ok"); m.close(); onChange(); } catch (e) { toast(String(e), "err"); }
    } }, "Supprimer en ligne"),
  );
}

/** Numéro au format international sans « + » (Côte d'Ivoire par défaut : 225). Vide si absent. */
export function waNumber(raw: string): string {
  const t = raw.trim();
  let d = t.replace(/\D/g, "");
  if (!d) return "";
  if (t.startsWith("+")) return d;
  if (d.startsWith("00")) return d.slice(2);
  if (d.length === 10 || d.length === 8) return "225" + d; // numéro ivoirien écrit localement
  return d;
}

/** Ouvre WhatsApp (l'application de l'ordinateur si elle est installée, sinon WhatsApp Web)
 *  avec le message prêt, directement dans la conversation du client si son numéro est connu. */
export async function sendWhatsApp(rawPhone: string, text: string) {
  const n = waNumber(rawPhone);
  const msg = encodeURIComponent(text);
  try {
    await openUrl(`whatsapp://send?${n ? `phone=${n}&` : ""}text=${msg}`);
    toast(n ? "WhatsApp s'ouvre sur la conversation du client : il reste à appuyer sur Envoyer" : "WhatsApp s'ouvre : choisissez le client, puis appuyez sur Envoyer", "ok", 6000);
  } catch {
    await openUrl(`https://wa.me/${n}?text=${msg}`);
  }
}
