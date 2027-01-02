// Planche · sélection client en ligne.
// Le client ouvre /g/<code> et choisit ses photos ; Planche (avec la clé ADMIN_TOKEN)
// met les photos en ligne et relit la sélection.
//
// Stockage R2 :
//   g/<id>/manifest.json   titre, studio, nombre à choisir, liste des photos, expiration, PIN (haché)
//   g/<id>/img/<nom>.jpg   photos en petite qualité, avec filigrane (préparées par Planche)
//   g/<id>/selection.json  { picked: [...], validated, updated, comment, opened, got: [...], downloaded }
//   g/<id>/full/<nom>.jpg  album de livraison : photos en haute définition, sans filigrane
//   g/<id>/film/<code>.mp4 album : la vidéo d'origine, à télécharger ; play/ : sa version légère, à regarder ; low/ : très réduite,
//                          la seule que reçoit le client d'un album à solder ; poster/<code>.jpg : son image fixe
//   c/<nom-code>.json     espace d'un client : son nom et ses séances [{ id de l'album, v : la séance, at, label }]
//   studio.json            ce que tous les espaces montrent : numéro du studio et carte de fidélité { phone, every, gift }
//   r/<signature>.json     rapport d'erreur de l'application, avec son compteur ; effacé 90 jours après le dernier
//   r/jour.json            combien de rapports et de demandes GitHub aujourd'hui
//   g/<id>/lock/<nom>.jpg  album à solder : la même photo, réduite (et signée, au choix) ; c'est la seule que le client reçoit
//
// Un album de livraison (/a/<code>) est une galerie dont le manifeste porte kind: "album" :
// rien à choisir, le client regarde et télécharge. Après la date `until`, les fichiers en haute définition
// (full/) sont effacés pour libérer la place ; l'album, lui, reste visible.
// Album verrouillé (`locked`) : le client n'a pas encore soldé. Ni img/ ni full/ ne sortent d'ici avant que le studio débloque.
import PAGE from "./gallery.html";
import ALBUM from "./album.html";
import SPACE from "./client.html";
import BODONI from "./fonts/bodoni.woff2";
import BODONI_I from "./fonts/bodoni-italique.woff2";
import CORMORANT from "./fonts/cormorant.woff2";
import CORMORANT_ITALIQUE from "./fonts/cormorant-italique.woff2";
import GARAMOND from "./fonts/garamond.woff2";
import GARAMOND_ITALIQUE from "./fonts/garamond-italique.woff2";
import GLOOCK from "./fonts/gloock.woff2";
import ITALIANA from "./fonts/italiana.woff2";
import PINYON from "./fonts/pinyon.woff2";
import JOST from "./fonts/jost.woff2";
import JOST_ITALIQUE from "./fonts/jost-italique.woff2";
import DMSANS from "./fonts/dmsans.woff2";
import SYNE from "./fonts/syne.woff2";
import FREDOKA from "./fonts/fredoka.woff2";
import BIGSHOULDERS from "./fonts/bigshoulders.woff2";
import { nettoyer } from "./nettoyer.js";
import { zipParts, zipSize, zipStream } from "./zip.js";

const FONTS = { droit: BODONI, italique: BODONI_I, cormorant: CORMORANT, "cormorant-italique": CORMORANT_ITALIQUE, garamond: GARAMOND, "garamond-italique": GARAMOND_ITALIQUE, gloock: GLOOCK, italiana: ITALIANA, pinyon: PINYON, jost: JOST, "jost-italique": JOST_ITALIQUE, dmsans: DMSANS, syne: SYNE, fredoka: FREDOKA, bigshoulders: BIGSHOULDERS };

/** L'espace d'un client : /awa-kone-k7mq2x. Le nom se lit, le code au bout empêche de deviner celui d'un autre. */
const SLUG = /^[a-z0-9-]{1,48}-[a-z2-9]{6}$/;
const ID = /^[A-Za-z0-9]{10,40}$/;
/** Lien de paiement du studio : rien d'autre que Wave ne peut être proposé au client. */
const WAVE_LINK = /^https:\/\/([a-z0-9-]+\.)*wave\.com\/\S*$/i;
const NAME = /^[^/\\]{1,180}\.jpg$/;
/** Une vidéo a un code (tiré de son contenu par l'application) ; son vrai nom est dans le manifeste. */
const VID = /^[a-f0-9]{16}\.(mp4|m4v|mov)$/, MIME = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime" };
const poster = (n) => n.replace(/\w+$/, "jpg"), light = (n) => n.replace(/\w+$/, "mp4");
const MAX_IMG = 25 * 1024 * 1024; // une photo en ligne fait quelques centaines de Ko

const MAX_FULL = 95 * 1024 * 1024; // limite d'un envoi chez Cloudflare (100 Mo) avec une marge
const FREE = 10 * 1024 ** 3; // stockage R2 gratuit

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });

async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a, b) {
  // Comparaison en temps constant (clé d'administration, PIN).
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function readJson(env, key) {
  const o = await env.BUCKET.get(key);
  return o ? o.json() : null;
}

async function manifest(env, id) {
  const m = await readJson(env, `g/${id}/manifest.json`);
  if (!m) return null;
  if (m.expires && Date.now() > m.expires) return null;
  return m;
}

/** Les photos en haute définition sont-elles encore à télécharger ? */
const hd = (m) => !m.locked && !m.cleared && (!m.until || Date.now() < m.until);

const saveManifest = (env, id, m) => env.BUCKET.put(`g/${id}/manifest.json`, JSON.stringify(m), { httpMetadata: { contentType: "application/json" } });

// ---------- solde payé par Wave ----------
// WAVE_KEY : clé « Checkout » du compte Wave Business, posée avec « wrangler secret put ». Sans elle, la page montre le lien et
// le numéro du studio, et c'est lui qui débloque. Le retour du client sur la page ne prouve rien : seule la réponse de Wave compte.
const wave = async (env, path, body) => {
  const r = await fetch((env.WAVE_API || "https://api.wave.com") + "/v1/checkout/sessions" + path, {
    method: body ? "POST" : "GET", headers: { authorization: "Bearer " + env.WAVE_KEY, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  return r?.ok ? r.json().catch(() => null) : null;
};
/** Fin du dernier jour de téléchargement (0 = sans limite), comme dans online.rs. */
const lastMoment = (days) => (days > 0 ? (Math.floor(Date.now() / 86_400_000) + days + 1) * 86_400_000 - 1 : 0);
/** Demande à Wave où en sont les paiements de cet album ; soldé, il s'ouvre. Rend la fiche à jour et les paiements encore ouverts. */
async function settle(env, id, m, s) {
  if (!m.locked || !m.due || !env.WAVE_KEY || !s.pay?.length) return { m, open: [] };
  const told = await Promise.all(s.pay.map((p) => wave(env, "/" + p)));
  // Un paiement dont on ne sait rien, ou que Wave traite encore : surtout ne pas en proposer un second.
  const wait = told.some((x) => !x || (x.checkout_status === "complete" && x.payment_status === "processing"));
  const all = told.filter((x) => x && x.client_reference === id && x.currency === "XOF");
  const got = all.filter((x) => x.payment_status === "succeeded" && !x.when_refunded).reduce((n, x) => n + (+x.amount || 0), 0);
  if (got < m.due) return { m, got, wait, open: all.filter((x) => x.checkout_status === "open") };
  const now = (await readJson(env, `g/${id}/manifest.json`)) || m; // modifié par le studio pendant la question à Wave
  if (now.locked) await saveManifest(env, id, Object.assign(now, { locked: false, until: lastMoment(now.days) }));
  await change(env, id, ({ pay, claimed, ...x }) => ({ ...x, paid: Date.now(), paidSum: got }));
  return { m: now, open: [] };
}

async function pinOk(m, pin) {
  return !m.pinHash || (pin && sameText(await sha256(m.salt + ":" + pin), m.pinHash));
}

async function removeGallery(env, id) {
  let cursor;
  do {
    const l = await env.BUCKET.list({ prefix: `g/${id}/`, cursor });
    if (l.objects.length) await env.BUCKET.delete(l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
}

/** Tous les fichiers rangés sous un préfixe. */
async function listAll(env, prefix, include) {
  const out = [];
  let cursor;
  do {
    const l = await env.BUCKET.list({ prefix, cursor, include });
    out.push(...l.objects);
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
  return out;
}

/** Modifie selection.json : `edit(s)` rend le nouveau contenu, ou rien pour ne pas écrire. Si un autre téléphone
 *  a écrit entre-temps, on recommence avec ce qu'il a enregistré. */
const change = (env, id, edit) => rewrite(env, `g/${id}/selection.json`, (s) => edit(s || { picked: [], validated: false, updated: 0, comment: "" }));
async function rewrite(env, key, edit, label) {
  for (let i = 1; ; i++) {
    const o = await env.BUCKET.get(key);
    const out = edit(o ? await o.json() : null);
    if (!out) return null;
    const ok = await env.BUCKET.put(key, JSON.stringify(out), { ...(label ? { customMetadata: label(out) } : {}), onlyIf: o ? { etagMatches: o.etag } : { etagDoesNotMatch: "*" } }).catch((e) => { if (i > 5) throw e; });
    if (ok) return out;
    if (i > 5) throw new Error("enregistrement impossible, réessayez");
    await new Promise((r) => setTimeout(r, 200 * i + Math.random() * 200));
  }
}

/** Le dessin de l'album fait par Claude : du style, des traits et l'ordre des photos, jamais de code ni d'adresse. */
function drawing(d) {
  if (!d || typeof d.css !== "string" || !d.css || d.css.length > 40000 || /<\/|@import|url\(|@font-face|\\/i.test(d.css)) return null;
  const list = (x) => (Array.isArray(x) ? x : []);
  return {
    css: d.css,
    motif: list(d.motif).filter((p) => typeof p === "string" && p.length <= 6000 && /^\s*[Mm][\s\d,.+\-eEMmLlHhVvCcSsQqTtAaZz]*$/.test(p)).slice(0, 80),
    rows: list(d.rows).slice(0, 120).map((r) => ({ style: String(r?.style || "").replace(/[^a-z0-9 -]/g, "").slice(0, 60), photos: list(r?.photos).filter(Number.isInteger), say: String(r?.say || "").slice(0, 200) })),
  };
}

/** Le caractère d'un album animé : des mots que la page compare à ses propres listes, et des tracés sans rien d'autre. */
function character(s) {
  if (!s || typeof s !== "object") return null;
  const out = {};
  for (const k of ["lettres", "fond", "teinte", "forme", "lever", "ruban", "arrivee", "toucher", "fin", "semis"]) if (typeof s[k] === "string" && /^[A-Za-z][A-Za-z ]{1,19}$/.test(s[k])) out[k] = s[k];
  if (Number.isInteger(s.coin) && s.coin > 0 && s.coin < 100) out.coin = s.coin;
  out.motifs = (Array.isArray(s.motifs) ? s.motifs : []).map((m) => m?.d).filter((d) => typeof d === "string" && d.length <= 1200 && /^[Mm][\s\d,.+\-eEMmLlHhVvCcSsQqTtAaZz]*$/.test(d)).slice(0, 9).map((d) => ({ d }));
  return out;
}

// ---------- espace client ----------
/** Une séance compte une fois, même envoyée en deux albums (`v` : la séance). */
const visits = (s) => new Set(s.sessions.map((x) => x.v)).size;
/** « Awa N'Guessan » -> « awa-nguessan-k7mq2x » */
function newSlug(name) {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789", code = [...crypto.getRandomValues(new Uint32Array(6))].map((n) => abc[n % abc.length]).join("");
  const own = name.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "");
  return (own || "client") + "-" + code;
}
/** La fiche d'un espace, avec ce que la liste des clients montre sans ouvrir chaque fichier. */
const saveSpace = (env, slug, edit) => rewrite(env, `c/${slug}.json`, edit, (s) => ({ name: encodeURIComponent(s.name).slice(0, 900), visits: String(visits(s)), at: String(Math.max(0, ...s.sessions.map((x) => x.at))) }));
const sessions = (l) => (Array.isArray(l) ? l : []).filter((x) => x && ID.test(x.id || "")).slice(0, 200).map((x) => ({ id: x.id, v: String(x.v || x.id).slice(0, 80), at: +x.at || Date.now(), label: String(x.label || "").slice(0, 60) }));

async function spaces(req, env, slug) {
  if (!slug && req.method === "GET") return json({ ...(await card(env)), list: (await listAll(env, "c/", ["customMetadata"])).map((o) => ({ slug: o.key.slice(2, -5), name: safe(o.customMetadata?.name || ""), visits: +(o.customMetadata?.visits || 0), at: +(o.customMetadata?.at || 0) })).sort((a, b) => b.at - a.at) });
  if (slug && !SLUG.test(slug)) return json({ error: "espace introuvable" }, 404);
  if (req.method === "POST" && !slug) {
    const b = await req.json().catch(() => null), name = String(b?.name || "").trim().slice(0, 120);
    if (!name) return json({ error: "nom du client manquant" }, 400);
    const at = newSlug(name), s = await saveSpace(env, at, (old) => (old ? null : { name, created: Date.now(), sessions: sessions(b.add) }));
    return s ? json({ slug: at, visits: visits(s) }) : json({ error: "réessayez" }, 409);
  }
  const s = slug && (await readJson(env, `c/${slug}.json`));
  if (!s) return json({ error: "espace introuvable" }, 404);
  if (req.method === "GET") return json({ slug, ...s, visits: visits(s) });
  if (req.method === "PUT") {
    const b = await req.json().catch(() => null), add = sessions(b?.add), gone = new Set(Array.isArray(b?.drop) ? b.drop : []);
    // Un album corrigé puis renvoyé garde sa place et sa date : il ne compte pas deux fois.
    const out = await saveSpace(env, slug, (s) => s && { ...s, sessions: [...s.sessions.filter((x) => !gone.has(x.id)).map((x) => { const y = add.find((y) => y.id === x.id); return y ? { ...y, at: x.at } : x; }), ...add.filter((y) => !s.sessions.some((x) => x.id === y.id))] });
    if (out && !out.sessions.length) await env.BUCKET.delete(`c/${slug}.json`);
    return out ? json({ slug, visits: visits(out) }) : json({ error: "espace introuvable" }, 404);
  }
  return json({ error: "action inconnue" }, 404);
}
/** La carte de fidélité du studio, la même pour tous ; `every` : 0 = pas de carte. */
const card = async (env) => ({ phone: "", every: 3, gift: "5 photos offertes", ...(await readJson(env, "studio.json")) });
const safe = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Ce que le client voit dans son espace. Un album avec code garde sa couverture pour lui ; un album effacé reste compté. */
async function space(env, slug) {
  const s = SLUG.test(slug) ? await readJson(env, `c/${slug}.json`) : null;
  if (!s) return null;
  const list = [...s.sessions].sort((a, b) => b.at - a.at), st = await card(env);
  const seen = await Promise.all(list.slice(0, 60).map(async ({ id, at, label }) => {
    const m = await manifest(env, id);
    if (!m || m.kind !== "album") return { at, date: label };
    const v = m.videos || [], open = !m.pinHash;
    return { id, at, date: m.date || label, photos: m.photos.length, videos: v.length, pin: !open, locked: !!m.locked, until: hd(m) ? m.until || 0 : -1, studio: m.studio,
      pics: open ? (m.photos.length ? m.photos.slice(0, 4).map((p) => ({ u: `/img/${id}/${encodeURIComponent(p.n)}`, r: p.w / p.h || 1 })) : v.slice(0, 4).map((x) => ({ u: `/poster/${id}/${poster(x.n)}`, r: x.w / x.h || 1.78 }))) : [] };
  }));
  return { name: s.name, studio: seen.find((x) => x.studio)?.studio || "", phone: st.phone, every: st.every, gift: st.gift, visits: visits(s), sessions: seen };
}
/** L'adresse que voient les clients : celle au nom du studio (cloud/facade), quand elle existe. */
const home = (env, url) => (env.FACADE && url.hostname.endsWith(".workers.dev") ? url.origin.replace(/\/\/[^.]+\./, `//${env.FACADE}.`) : url.origin);

/** Le studio a répondu : la demande de temps du client est close. */
const answered = (env, id) => change(env, id, ({ keep, ...s }) => (keep ? s : null));

async function admin(req, env, parts) {
  const auth = req.headers.get("authorization") || "", ask = new URL(req.url).searchParams;
  if (!env.ADMIN_TOKEN || !sameText(auth, "Bearer " + env.ADMIN_TOKEN)) return json({ error: "clé refusée" }, 401);
  // /api/admin/ping
  if (parts[0] === "ping") return json({ ok: true, album: 10, home: home(env, new URL(req.url)) });
  if (parts[0] === "c") return await spaces(req, env, parts[1]);
  if (parts[0] === "studio" && req.method === "PUT") {
    const b = await req.json().catch(() => null), every = Math.max(0, Math.min(20, b?.every | 0));
    if (!b) return json({ error: "contenu invalide" }, 400);
    await env.BUCKET.put("studio.json", JSON.stringify({ phone: String(b.phone || "").replace(/[^\d+ .-]/g, "").slice(0, 30), every: every < 2 ? 0 : every, gift: String(b.gift || "").trim().slice(0, 120) }));
    return json({ ok: true });
  }
  // Place prise sur le stockage gratuit.
  if (parts[0] === "usage") return json({ used: (await listAll(env, "g/")).reduce((n, o) => n + o.size, 0), free: FREE, wave: !!env.WAVE_KEY, album: 10 });
  // /api/admin/g/<id>/...
  const [g, id, what, name] = parts;
  if (g !== "g" || !ID.test(id || "")) return json({ error: "introuvable" }, 404);
  const base = `g/${id}/`;
  if ((what === "img" || what === "poster") && req.method === "PUT") {
    if (!NAME.test(name || "")) return json({ error: "nom de fichier invalide" }, 400);
    if (+(req.headers.get("content-length") || 0) > MAX_IMG) return json({ error: "photo trop lourde" }, 413);
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_IMG) return json({ error: "photo trop lourde" }, 413);
    const b = new Uint8Array(buf, 0, Math.min(3, buf.byteLength));
    if (b.length < 3 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return json({ error: "ce n'est pas une photo JPEG" }, 400);
    await env.BUCKET.put(base + what + "/" + name, buf, { httpMetadata: { contentType: "image/jpeg" } });
    return json({ ok: true });
  }
  // Photo en haute définition : écrite au fil de l'eau, elle ne tient pas toujours en mémoire.
  if ((what === "full" || what === "lock") && req.method === "PUT") {
    const len = +(req.headers.get("content-length") || 0), crc = +(req.headers.get("x-crc") || -1);
    if (!NAME.test(name || "") || !len || !(crc >= 0)) return json({ error: "envoi invalide" }, 400);
    if (len > MAX_FULL) return json({ error: "photo trop lourde" }, 413);
    await env.BUCKET.put(base + what + "/" + name, req.body, { httpMetadata: { contentType: "image/jpeg" }, customMetadata: { crc: String(crc) } });
    return json({ ok: true });
  }
  // Une vidéo arrive en morceaux : POST l'ouvre, PUT ajoute un morceau, POST ?id= la termine. Coupé, l'envoi reprend au morceau suivant ;
  // abandonné, Cloudflare l'efface au bout de 7 jours.
  if (["film", "play", "low"].includes(what)) {
    if (!VID.test(name || "")) return json({ error: "nom de fichier invalide" }, 400);
    const key = base + what + "/" + name, up = ask.get("id") || "", part = ask.get("part") | 0;
    if (req.method === "POST" && !up) return json({ id: (await env.BUCKET.createMultipartUpload(key, { httpMetadata: { contentType: MIME[name.split(".")[1]] } })).uploadId });
    const len = +(req.headers.get("content-length") || 0);
    if (req.method === "PUT" && (!part || part < 1 || part > 10000 || !len || len > MAX_FULL)) return json({ error: "envoi invalide" }, 400);
    try {
      const u = env.BUCKET.resumeMultipartUpload(key, up);
      if (req.method === "PUT") return json({ etag: (await u.uploadPart(part, req.body)).etag });
      const b = await req.json();
      await u.complete(b.parts.map((etag, i) => ({ partNumber: i + 1, etag: String(etag) })));
      return json({ ok: true });
    } catch (e) { return json({ error: "envoi de la vidéo à reprendre : " + (e && e.message) }, 410); }
  }
  // Ce qui est déjà en ligne : un envoi coupé reprend où il s'était arrêté.
  if (what === "have" && req.method === "GET") {
    const of = async (d) => Object.fromEntries((await listAll(env, base + d, ["customMetadata"])).map((o) => [o.key.slice(base.length + 5), { size: o.size, crc: +(o.customMetadata?.crc ?? -1) }]));
    const films = Object.fromEntries((await Promise.all(["film/", "play/", "low/", "poster/"].map((d) => listAll(env, base + d)))).flat().map((o) => [o.key.slice(base.length), o.size]));
    return json({ files: await of("full/"), locks: await of("lock/"), films });
  }
  if (what === "manifest" && req.method === "PUT") {
    const m = await req.json().catch(() => null);
    if (!m || typeof m !== "object") return json({ error: "contenu invalide" }, 400);
    const old = await readJson(env, base + "manifest.json");
    const out = {
      title: String(m.title || "").slice(0, 200),
      studio: String(m.studio || "").slice(0, 120),
      message: String(m.message || "").slice(0, 600),
      target: Math.max(0, Math.min(5000, m.target | 0)),
      photos: (Array.isArray(m.photos) ? m.photos : []).filter((p) => p && NAME.test(p.n)).map((p) => (m.kind === "album" ? { n: p.n, w: p.w | 0, h: p.h | 0, s: +p.s || 0, c: +p.c || 0 } : { n: p.n, w: p.w | 0, h: p.h | 0 })),
      expires: m.expires ? +m.expires : 0,
      created: old?.created || Date.now(),
      updated: Date.now(),
      salt: old?.salt || crypto.randomUUID(),
      pinHash: null,
    };
    if (m.kind === "album") {
      out.kind = "album";
      out.videos = (Array.isArray(m.videos) ? m.videos : []).filter((v) => v && VID.test(v.n)).slice(0, 200).map((v) => ({ n: v.n, t: String(v.t || v.n).replace(/[\\/]/g, " ").slice(0, 180), w: v.w | 0, h: v.h | 0, d: Math.max(0, +v.d || 0), s: +v.s || 0 }));
      out.until = m.until ? +m.until : 0;
      out.client = String(m.client || "").slice(0, 120);
      out.date = String(m.date || "").slice(0, 60);
      out.thanks = String(m.thanks || "").slice(0, 1200);
      out.theme = ["noel", "mariage", "anniversaire", "naissance"].includes(m.theme) ? m.theme : "";
      out.design = drawing(m.design);
      out.style = character(m.style);
      out.seed = /^[\w-]{1,40}$/.test(m.seed || "") ? m.seed : "";
      // Une application d'avant cette nouveauté ne dit rien du verrou : un album verrouillé le reste.
      const k = m.locked === undefined && old ? old : m;
      out.locked = !!k.locked;
      out.signed = !!k.signed;
      out.due = Math.max(0, Math.min(1e9, Math.round(+k.due || 0)));
      out.days = Math.max(0, Math.min(3650, k.days | 0));
      out.wave = WAVE_LINK.test(k.wave || "") ? String(k.wave).slice(0, 300) : "";
      out.phone = String(k.phone || "").replace(/[^\d+ .-]/g, "").slice(0, 30);
      if (out.locked) out.until = 0; // le temps de télécharger compte à partir du solde
    }
    if (m.pin === undefined && old) out.pinHash = old.pinHash; // PIN inchangé
    else if (m.pin) out.pinHash = await sha256(out.salt + ":" + String(m.pin));
    const there = out.kind === "album" ? (await listAll(env, base)).map((o) => o.key) : [];
    if (out.kind === "album") { // le ménage de la nuit a pu passer pendant l'envoi
      const has = new Set(there);
      if (out.photos.some((p) => !has.has(base + "full/" + p.n) || !has.has(base + "img/" + p.n) || (out.locked && !has.has(base + "lock/" + p.n)))) return json({ error: "des photos manquent en ligne, réessayez" }, 409);
      if (out.videos.some((v) => !has.has(base + "film/" + v.n) || !has.has(base + "poster/" + poster(v.n)))) return json({ error: "des vidéos manquent en ligne, réessayez" }, 409);
      // Avec une version légère à regarder, ou très réduite pour un album à solder.
      for (const v of out.videos) { v.p = has.has(base + "play/" + light(v.n)) ? 1 : 0; v.l = has.has(base + "low/" + light(v.n)) ? 1 : 0; }
    }
    await env.BUCKET.put(base + "manifest.json", JSON.stringify(out), { httpMetadata: { contentType: "application/json" } });
    if (out.kind === "album") {
      // Photos retirées de l'album : effacées, elles prendraient de la place pour rien.
      const keep = new Set(out.photos.map((p) => p.n));
      const films = new Set(out.videos.flatMap((v) => ["film/" + v.n, "play/" + light(v.n), "low/" + light(v.n), "poster/" + poster(v.n)]));
      const dead = there.filter((k) => (/\/(img|full|lock)\/[^/]+$/.test(k) && !keep.has(k.slice(k.lastIndexOf("/") + 1))) || (/\/(film|play|low|poster)\/[^/]+$/.test(k) && !films.has(k.slice(base.length))) || (!out.locked && /\/(lock|low)\/[^/]+$/.test(k)));
      for (let i = 0; i < dead.length; i += 1000) await env.BUCKET.delete(dead.slice(i, i + 1000));
      await answered(env, id);
    }
    return json({ ok: true });
  }
  if (what === "selection" && req.method === "GET") {
    const m = await readJson(env, base + "manifest.json");
    if (!m) return json({ error: "galerie introuvable" }, 404);
    const read = async () => (await readJson(env, base + "selection.json")) || { picked: [], validated: false, updated: 0, comment: "" };
    let s = await read();
    const now = (await settle(env, id, m, s)).m;
    if (m.locked && !now.locked) s = await read();
    return json({ ...s, opened: s.opened || 0, ...(m.kind === "album" ? { locked: !!now.locked, until: now.until || 0 } : {}) });
  }
  // Durée d'un album déjà en ligne (expires), ou de son téléchargement (until) : 0 = pour toujours.
  // Les photos ne sont pas renvoyées.
  if ((what === "expires" || what === "until") && req.method === "PUT") {
    const m = await readJson(env, base + "manifest.json"), b = await req.json().catch(() => null);
    if (!m) return json({ error: "galerie introuvable" }, 404);
    if (!b || !(b[what] === 0 || b[what] > Date.now())) return json({ error: "date invalide" }, 400);
    if (what === "until" && m.cleared) return json({ error: "les photos en haute définition ont été effacées en ligne : renvoyez-les avec « Remettre le téléchargement »" }, 409);
    await env.BUCKET.put(base + "manifest.json", JSON.stringify({ ...m, [what]: +b[what] }), { httpMetadata: { contentType: "application/json" } });
    await answered(env, id);
    return json({ ok: true });
  }
  // Le client a soldé : le même lien s'ouvre, et le temps de télécharger commence.
  if (what === "unlock" && req.method === "PUT") {
    const m = await readJson(env, base + "manifest.json"), b = await req.json().catch(() => null);
    if (!m || m.kind !== "album") return json({ error: "album introuvable" }, 404);
    if (!b || !(b.until === 0 || b.until > Date.now())) return json({ error: "date invalide" }, 400);
    await env.BUCKET.put(base + "manifest.json", JSON.stringify({ ...m, locked: false, until: +b.until }), { httpMetadata: { contentType: "application/json" } });
    await change(env, id, ({ pay, claimed, ...x }) => (pay || claimed ? x : null));
    return json({ ok: true });
  }
  if (what === "reopen" && req.method === "POST") {
    if (!(await env.BUCKET.head(base + "manifest.json"))) return json({ error: "galerie introuvable" }, 404);
    await change(env, id, (s) => ({ ...s, validated: false, updated: Date.now() }));
    return json({ ok: true });
  }
  if (!what && req.method === "DELETE") {
    await removeGallery(env, id);
    return json({ ok: true });
  }
  return json({ error: "action inconnue" }, 404);
}

// ---------- rapports d'erreur ----------
// Envoyer demande la même clé que le reste (ADMIN_TOKEN) : seules les applications du studio l'ont, dans leurs réglages.
// Une clé à part, écrite dans l'application, serait lisible par tous (le code est public) et n'arrêterait personne.
// Option GitHub : avec le secret GITHUB_ISSUES_TOKEN (« wrangler secret put »), chaque erreur ouvre une demande
// « rapport-auto » dans GITHUB_ISSUES_REPO. Sans lui, rien ne quitte ce serveur.
const MAX_LOT = 96 * 1024, MAX_RAPPORTS = 10, MAX_SORTES = 500, PAR_JOUR = 300, DEMANDES_JOUR = 10, GARDE = 90 * 86_400_000;
const SIG = /^[a-f0-9]{16}$/, PILE = /^[\w$.<>:{}#-]{1,120} \((?:\?|[\w./-]{1,120}:\d{1,7}:\d{1,7})\)$/;
const SORTES = { panique: "panique du moteur", js: "erreur de l'écran", alerte: "message d'erreur", tache: "travail échoué", fermeture: "arrêt sans fermeture", coupure: "ordinateur redémarré", blocage: "application bloquée" };
const mot = (max) => (x) => typeof x === "string" && x.length <= max && /^[\w:|.-]*$/.test(x);
const date = (x) => Number.isSafeInteger(x) && x > 0 && x < 1e14;
const RAPPORT = {
  sig: (x) => typeof x === "string" && SIG.test(x), kind: (x) => typeof x === "string" && Object.hasOwn(SORTES, x),
  app: mot(60), os: mot(60), osv: mot(60), ecran: mot(60), cmd: mot(60),
  message: (x) => typeof x === "string" && x.length <= 3000, stack: (x) => typeof x === "string" && x.length <= 6500 && (!x || x.split("\n").every((l) => PILE.test(l))),
  actions: (x) => Array.isArray(x) && x.length <= 20 && x.every(mot(60)), n: (x) => Number.isSafeInteger(x) && x > 0 && x < 1e6, first: date, last: date,
};
/** Exactement ces champs, ni plus ni moins. */
const valable = (r) => !!r && typeof r === "object" && Object.keys(r).length === Object.keys(RAPPORT).length && Object.entries(RAPPORT).every(([k, ok]) => Object.hasOwn(r, k) && ok(r[k]));

/** Le corps de la demande, sans jamais garder plus de `max` octets, même si la taille annoncée est fausse. */
async function court(req, max) {
  if (+(req.headers.get("content-length") || 0) > max || !req.body) return null;
  const out = [], lecteur = req.body.getReader();
  for (let n = 0; ;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    if ((n += value.byteLength) > max) { await lecteur.cancel().catch(() => {}); return null; }
    out.push(value);
  }
  return new Blob(out).text();
}

async function rapports(req, env, ctx) {
  if (!env.ADMIN_TOKEN || !sameText(req.headers.get("authorization") || "", "Bearer " + env.ADMIN_TOKEN)) return json({ error: "clé refusée" }, 401);
  if (req.method === "GET") {
    const l = (await listAll(env, "r/")).filter((o) => SIG.test(o.key.slice(2, -5))).sort((a, b) => b.uploaded - a.uploaded);
    return json({ total: l.length, rapports: (await Promise.all(l.slice(0, 100).map((o) => readJson(env, o.key)))).filter(Boolean) });
  }
  if (req.method !== "POST") return json({ error: "action inconnue" }, 405);
  const corps = await court(req, MAX_LOT);
  if (corps === null) return json({ error: "envoi vide ou trop gros" }, 413);
  let b; try { b = JSON.parse(corps); } catch { return json({ error: "contenu invalide" }, 400); }
  if (b?.v !== 1 || !Array.isArray(b.rapports) || !b.rapports.length || b.rapports.length > MAX_RAPPORTS) return json({ error: "contenu invalide" }, 400);
  const bons = b.rapports.filter(valable), jour = Math.floor(Date.now() / 86_400_000);
  const place = bons.length && (await rewrite(env, "r/jour.json", (j) => { const n = (j?.jour === jour ? j.n : 0) + bons.length; return n > PAR_JOUR ? null : { jour, n, demandes: j?.jour === jour ? j.demandes : 0 }; }));
  if (bons.length && !place) return json({ error: "trop de rapports aujourd'hui" }, 429);
  // Du plus ancien au plus récent.
  const connus = new Set((await listAll(env, "r/")).filter((o) => SIG.test(o.key.slice(2, -5))).sort((a, b) => a.uploaded - b.uploaded).map((o) => o.key)), gardes = [];
  for (const r of bons) {
    const key = `r/${r.sig}.json`;
    // Plein : le plus ancien laisse sa place. Refuser perdrait l'erreur, que l'application croit reçue.
    if (!connus.has(key) && connus.size >= MAX_SORTES) { const [vieux] = connus; await env.BUCKET.delete(vieux); connus.delete(vieux); }
    connus.delete(key); connus.add(key);
    gardes.push(await rewrite(env, key, (v) => ({ ...v, ...r, n: (v?.n || 0) + r.n, first: Math.min(v?.first || r.first, r.first), last: Math.max(v?.last || 0, r.last), recu: Date.now() })));
  }
  if (branche(env)) {
    // L'une après l'autre : deux demandes à la fois pour la même erreur feraient un doublon.
    ctx.waitUntil((async () => { for (const r of gardes) await signaler(env, r).catch((e) => console.warn("rapport-auto", r.sig, e?.message)); })());
  }
  // Un rapport mal formé est refusé pour de bon : il ne doit pas revenir à chaque envoi.
  return json({ ok: true, recus: gardes.length, refuses: b.rapports.length - gardes.length });
}

const branche = (env) => !!env.GITHUB_ISSUES_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_ISSUES_REPO || "");
const PLEIN = "assez de demandes aujourd'hui";
const github = async (env, chemin, corps) => {
  const r = await fetch(`${env.GITHUB_API || "https://api.github.com"}/repos/${env.GITHUB_ISSUES_REPO}${chemin}`, {
    method: corps ? "POST" : "GET", body: corps && JSON.stringify(corps), signal: AbortSignal.timeout(10_000),
    headers: { authorization: "Bearer " + env.GITHUB_ISSUES_TOKEN, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "sixtine-studio-8-rapports", "content-type": "application/json" },
  });
  if (!r.ok) throw new Error("GitHub " + r.status);
  return r.json();
};

/** Ouvre une demande publique, ou complète celle qui est déjà ouverte (une fois par jour au plus). */
async function signaler(env, r) {
  // Un message rouge sans commande derrière est un conseil (« Choisissez un dossier »), pas une panne.
  // Ordinateur redémarré : presque toujours une coupure de courant.
  if ((r.kind === "alerte" && !r.cmd) || r.kind === "coupure") return;
  const key = `r/${r.sig}.json`, t = Date.now();
  // Place prise avant d'écrire à GitHub : deux ordinateurs qui envoient ensemble ne font qu'une demande.
  if (!(await rewrite(env, key, (v) => (!v || t - (v.dit || 0) < 86_400_000 ? null : { ...v, dit: t })))) return;
  try {
    const titre = `Rapport ${r.sig} : ${SORTES[r.kind]}${r.cmd ? ` (${r.cmd})` : ""}`, net = (s) => nettoyer(s).replace(/`/g, "'");
    const texte = [`Erreur reçue automatiquement de l'application, ${r.n} fois. Noms, chemins et numéros ont été enlevés.`, "", "```text",
      `signature : ${r.sig}`, `version : ${r.app}`, `système : ${r.os} ${r.osv}`, `écran : ${r.ecran}`, `commande : ${r.cmd}`, `première fois : ${new Date(r.first).toISOString().slice(0, 10)}`, `dernière fois : ${new Date(r.last).toISOString().slice(0, 10)}`,
      "", "message :", net(r.message), "", "pile :", r.stack || "(aucune)", "", "dernières actions :", r.actions.join(", ") || "(aucune)", "```"].join("\n");
    // Seul le studio peut poser l'étiquette : une demande d'un inconnu avec le même titre ne compte pas.
    const deja = r.demande ? await github(env, `/issues/${r.demande}`).then((i) => (i.state === "open" ? i : null), (e) => { if (/ 4(04|10)$/.test(e.message)) return null; throw e; })
      : (await github(env, "/issues?state=open&labels=rapport-auto&per_page=100")).find((i) => i.title?.startsWith(`Rapport ${r.sig} `));
    if (deja) await github(env, `/issues/${deja.number}/comments`, { body: texte });
    else {
      const jour = Math.floor(t / 86_400_000);
      if (!(await rewrite(env, "r/jour.json", (j) => (j?.jour === jour && j.demandes >= DEMANDES_JOUR ? null : { jour, n: j?.jour === jour ? j.n : 0, demandes: (j?.jour === jour ? j.demandes : 0) + 1 })))) throw new Error(PLEIN);
      const { number } = await github(env, "/issues", { title: titre, body: texte, labels: ["rapport-auto"] });
      await rewrite(env, key, (v) => v && { ...v, demande: number });
    }
  } catch (e) {
    // Rien n'est parti : on réessaiera au prochain envoi de cette erreur, ou la nuit (rattraper).
    await rewrite(env, key, (v) => v && { ...v, dit: 0 });
    throw e;
  }
}

/** Chaque nuit : les erreurs jamais publiées (limite du jour, GitHub en panne, jeton ajouté après coup). */
async function rattraper(env, now) {
  const l = (await listAll(env, "r/")).filter((o) => SIG.test(o.key.slice(2, -5))).sort((a, b) => a.uploaded - b.uploaded);
  let rates = 0;
  for (const o of l) {
    const r = await readJson(env, o.key);
    if (!r || r.dit || r.demande) continue;
    // Un essai raté réécrit le fichier, qui paraîtrait neuf : c'est la date de réception qui compte.
    if (now - (r.recu || now) > GARDE) { await env.BUCKET.delete(o.key); continue; }
    try { await signaler(env, r); } catch (e) {
      console.warn("rapport-auto", r.sig, e?.message);
      if (e?.message === PLEIN || ++rates > 2) return;
    }
  }
}

async function client(req, env, parts, url) {
  // /api/g/<id>            -> galerie + sélection
  // /api/g/<id>/selection  -> enregistre la sélection
  // /api/c/<nom-code>      -> espace du client ; /api/hello : cette adresse répond
  if (parts[0] === "hello") return json({ ok: true });
  if (parts[0] === "c") { const s = await space(env, parts[1] || ""); return s ? json(s) : json({ error: "introuvable" }, 404); }
  const [g, id, what] = parts;
  if (g !== "g" || !ID.test(id || "")) return json({ error: "introuvable" }, 404);
  let m = await manifest(env, id);
  if (!m) return json({ error: "Cette galerie n'existe pas ou a expiré." }, 404);
  const pin = req.headers.get("x-pin") || url.searchParams.get("p") || "";
  if (!(await pinOk(m, pin))) return json({ pin: true, error: pin ? "Code incorrect" : "Code demandé" }, 401);
  const s = (await readJson(env, `g/${id}/selection.json`)) || { picked: [], validated: false, updated: 0, comment: "" };
  if (!what && req.method === "GET") {
    // « Voir comme le client » depuis Planche (?apercu) ne compte pas comme une ouverture par le client.
    if (!s.opened && !url.searchParams.has("apercu")) await change(env, id, (s) => (s.opened ? null : { ...s, opened: Date.now() }));
    const now = await settle(env, id, m, s);
    m = now.m;
    const bill = m.locked ? { signed: !!m.signed, due: Math.max(0, (m.due || 0) - (now.got || 0)), wave: m.wave || "", phone: m.phone || "", auto: !!(env.WAVE_KEY && m.due), paying: !!s.pay?.length, claimed: !!s.claimed } : {};
    if (m.kind === "album") return json({ kind: "album", title: m.title, client: m.client, date: m.date, studio: m.studio, message: m.message, thanks: m.thanks, theme: m.theme || "", design: m.design || null, style: m.style || null, seed: m.seed || "", photos: m.photos, videos: (m.videos || []).map((v) => ({ n: v.n, t: v.t, w: v.w, h: v.h, d: v.d, s: v.s, see: !m.locked || !!v.l })), zips: zipParts(m.photos).map((l) => l.length), expires: m.expires, until: m.until || 0, hd: hd(m), locked: !!m.locked, ...bill, keep: !!s.keep });
    return json({ title: m.title, studio: m.studio, message: m.message, target: m.target, photos: m.photos, expires: m.expires, selection: s });
  }
  // Le client demande plus de temps (album ou téléchargement) : le studio le voit dans l'application.
  if (what === "keep" && req.method === "POST" && m.kind === "album") {
    if ((m.expires || m.until) && !s.keep && !url.searchParams.has("apercu")) await change(env, id, (s) => (s.keep ? null : { ...s, keep: Date.now() }));
    return json({ ok: true });
  }
  // Payer le reste : une page Wave au montant exact. Un paiement déjà ouvert est repris, pour ne jamais payer deux fois.
  if (what === "pay" && req.method === "POST" && m.kind === "album") {
    if (!m.locked) return json({ paid: true });
    if (!env.WAVE_KEY || !m.due) return json({ error: "paiement indisponible" }, 404);
    const now = await settle(env, id, m, s);
    if (!now.m.locked) return json({ paid: true });
    if (now.wait) return json({ error: "paiement en cours de vérification", wait: true }, 409);
    const left = m.due - (now.got || 0), same = now.open.find((x) => +x.amount === left && Date.parse(x.when_expires) > Date.now() + 300_000);
    const back = `${url.origin}/a/${id}`;
    const x = same || (await wave(env, "", { amount: String(left), currency: "XOF", client_reference: id, success_url: back, error_url: back }));
    if (!x?.id || !WAVE_LINK.test(x.wave_launch_url || "")) return json({ error: "Wave ne répond pas" }, 502);
    if (!same) await change(env, id, (s) => ({ ...s, pay: [...(s.pay || []), x.id].slice(-20) }));
    return json({ url: x.wave_launch_url });
  }
  // « J'ai payé » : le studio est prévenu et vérifie lui-même. Cela n'ouvre rien.
  if (what === "paid" && req.method === "POST" && m.kind === "album") {
    if (m.locked && !s.claimed && !url.searchParams.has("apercu")) await change(env, id, (s) => (s.claimed ? null : { ...s, claimed: Date.now() }));
    return json({ ok: true });
  }
  if (what === "selection" && req.method === "POST") {
    if (m.kind === "album") return json({ error: "action inconnue" }, 404);
    const b = await req.json().catch(() => ({}));
    const names = new Set(m.photos.map((p) => p.n)), list = (l) => (Array.isArray(l) ? l : []);
    // `only` : photos touchées sur ce téléphone. Les autres gardent ce qui a été enregistré depuis un autre écran.
    // Une page ouverte avant cette nouveauté ne l'envoie pas : sa liste remplace tout.
    const only = Array.isArray(b.only) ? new Set(b.only) : null;
    const mix = (mine, known) => (only ? [...list(known).filter((n) => !only.has(n)), ...mine.filter((n) => only.has(n))] : mine);
    const out = await change(env, id, (s) => {
      if (s.validated) return null;
      const picked = [...new Set(mix(list(b.picked), s.picked).filter((n) => names.has(n)))];
      // Photos vues et écartées par le client : gardées à part, il peut les reprendre. Une page ouverte avant
      // cette nouveauté ne les envoie pas : on garde alors celles déjà connues.
      const inPicked = new Set(picked);
      const rejected = [...new Set((Array.isArray(b.rejected) ? mix(b.rejected, s.rejected) : list(s.rejected)).filter((n) => names.has(n) && !inPicked.has(n)))];
      // Coup de cœur et petit mot, photo par photo.
      let notes = s.notes || {};
      if (b.notes && typeof b.notes === "object" && !Array.isArray(b.notes)) {
        notes = only ? Object.fromEntries(Object.entries(notes).filter(([n]) => !only.has(n))) : {};
        for (const [n, v] of Object.entries(b.notes)) {
          const text = String(v?.text || "").trim().slice(0, 300), love = !!v?.love;
          if (names.has(n) && (!only || only.has(n)) && (text || love)) notes[n] = { love, text };
        }
      }
      const at = Date.now();
      return { ...s, picked, rejected, notes, comment: String(b.comment || "").slice(0, 2000), validated: !!b.validate, updated: at, ...(b.validate ? { validatedAt: at } : {}) };
    });
    if (!out) return json({ error: "Sélection déjà validée. Contactez le studio pour la modifier." }, 409);
    return json({ ok: true, selection: out });
  }
  return json({ error: "action inconnue" }, 404);
}

async function image(req, env, id, name, url, what) {
  if (!ID.test(id) || !NAME.test(name)) return new Response("Introuvable", { status: 404 });
  const m = await manifest(env, id);
  if (!m || !(await pinOk(m, url.searchParams.get("p") || ""))) return new Response("Introuvable", { status: 404 });
  const o = await env.BUCKET.get(`g/${id}/${what === "poster" ? what : m.locked ? "lock" : "img"}/${name}`);
  if (!o) return new Response("Introuvable", { status: 404 });
  return new Response(o.body, {
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", etag: o.httpEtag, "x-robots-tag": "noindex" },
  });
}

/** Le photographe voit dans l'application ce que son client a téléchargé ; `downloaded` : toutes les photos y sont. */
const markDownloaded = (env, id, m, names) => change(env, id, (s) => {
  const got = [...new Set([...(s.got || []), ...names])], all = [...m.photos, ...(m.videos || [])].every((p) => got.includes(p.n));
  if (s.downloaded || (!all && got.length === s.got?.length)) return null;
  return { ...s, got, ...(all ? { downloaded: Date.now() } : {}) };
});

const attached = (name) => `attachment; filename="${name.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** Un fichier en entier, ou le morceau demandé : téléchargement qui reprend, lecture d'une vidéo (l'iPhone n'en lit aucune autrement). */
async function serve(req, env, ctx, key, headers, done) {
  const h = await env.BUCKET.head(key), no = () => new Response("Introuvable", { status: 404 });
  if (!h) return no();
  const part = [null, h.httpEtag].includes(req.headers.get("if-range")) ? /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") || "") : null;
  const from = part ? +part[1] : 0, to = part?.[2] ? Math.min(+part[2], h.size - 1) : h.size - 1;
  if (from > to) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${h.size}` } });
  const o = await env.BUCKET.get(key, { range: { offset: from, length: to - from + 1 } });
  if (!o) return no();
  const { readable, writable } = new FixedLengthStream(to - from + 1);
  ctx.waitUntil(o.body.pipeTo(writable).then(() => (to === h.size - 1 ? done?.() : null)).catch(() => {}));
  return new Response(readable, { status: part ? 206 : 200, headers: { "accept-ranges": "bytes", etag: h.httpEtag, ...headers, ...(part ? { "content-range": `bytes ${from}-${to}/${h.size}` } : {}) } });
}

/** Regarder une vidéo sans la télécharger : possible tant que l'album est visible. À solder, seule la version très réduite sort d'ici. */
async function watch(req, env, ctx, id, name, url) {
  const m = ID.test(id) ? await manifest(env, id) : null, v = m?.videos?.find((v) => v.n === name);
  if (!v || !(await pinOk(m, url.searchParams.get("p") || "")) || (m.locked && !v.l)) return new Response("Introuvable", { status: 404 });
  const at = m.locked ? "low/" + light(name) : v.p ? "play/" + light(name) : "film/" + name;
  return serve(req, env, ctx, `g/${id}/${at}`, { "content-type": MIME[at.split(".").pop()], "cache-control": "private, max-age=86400", "x-robots-tag": "noindex" });
}

/** /film/<id>/<code>.mp4 : une vidéo ; /full/<id>/<nom>.jpg : une photo ; /zip/<id>/<nom>.zip : tout l'album, ou sa partie « n » (?n=2) quand il est gros. */
async function download(req, env, ctx, what, id, name, url) {
  // « Voir comme le client » (?apercu) ne compte pas comme un téléchargement. Appelé une fois tout envoyé.
  const seen = (names) => (url.searchParams.has("apercu") ? null : markDownloaded(env, id, m, names));
  const no = () => new Response("Introuvable", { status: 404 });
  const m = ID.test(id) ? await manifest(env, id) : null;
  if (!m || m.kind !== "album" || !hd(m) || !(await pinOk(m, url.searchParams.get("p") || ""))) return no();
  const headers = { "cache-control": "private, no-store", "x-robots-tag": "noindex" };
  if (what === "full") {
    if (!m.photos.some((p) => p.n === name)) return no();
    return serve(req, env, ctx, `g/${id}/full/${name}`, { ...headers, "content-type": "image/jpeg", "content-disposition": attached(name) }, () => seen([name]));
  }
  if (what === "film") {
    const v = m.videos?.find((v) => v.n === name);
    return v ? serve(req, env, ctx, `g/${id}/film/${name}`, { ...headers, "content-type": MIME[name.split(".")[1]], "content-disposition": attached(v.t) }, () => seen([name])) : no();
  }
  // Une page ouverte avant cette nouveauté ne dit pas quelle partie elle veut : elle reçoit la première.
  const list = zipParts(m.photos)[(url.searchParams.get("n") || 1) - 1];
  if (!list) return no();
  const { readable, writable } = new FixedLengthStream(zipSize(list));
  ctx.waitUntil(zipStream(list, m.created, async (p) => (await env.BUCKET.get(`g/${id}/full/${p.n}`))?.body, writable)
    .then(() => seen(list.map((p) => p.n)), (e) => writable.abort(e).catch(() => {})));
  return new Response(readable, { headers: { ...headers, "content-type": "application/zip", "content-disposition": attached(name) } });
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Page de l'album : son titre et sa couverture apparaissent quand le lien est collé dans WhatsApp (sauf code d'accès). */
async function albumPage(env, id, url) {
  const m = await manifest(env, id);
  const t = m && m.kind === "album" ? [m.client || m.title, m.studio].filter(Boolean).join(" · ") : "Album";
  const v = m?.videos?.[0], pic = m?.kind === "album" && !m.pinHash && (m.photos[0] ? `img/${id}/${encodeURIComponent(m.photos[0].n)}` : v && `poster/${id}/${poster(v.n)}`);
  const img = pic ? `<meta property="og:image" content="${esc(`${url.origin}/${pic}`)}">` : "", ready = !v ? "Vos photos sont prêtes." : m.photos.length ? "Vos photos et vos vidéos sont prêtes." : m.videos.length > 1 ? "Vos vidéos sont prêtes." : "Votre vidéo est prête.";
  return ALBUM.replace("<title>Album</title>", () => `<title>${esc(t)}</title>\n<meta property="og:title" content="${esc(t)}">\n<meta property="og:description" content="${ready}">\n${img}`);
}

/** L'espace client : même aperçu dans WhatsApp, avec la couverture de la dernière séance. */
async function spacePage(env, slug, url) {
  const s = await space(env, slug), t = s ? [s.name, s.studio].filter(Boolean).join(" · ") : "Espace client", pic = s?.sessions.find((x) => x.pics?.length)?.pics[0].u;
  return new Response(SPACE.replace("<title>Espace client</title>", () => `<title>${esc(t)}</title>\n<meta property="og:title" content="${esc(t)}">\n<meta property="og:description" content="Vos séances, vos photos et votre carte de fidélité.">\n${pic ? `<meta property="og:image" content="${esc(url.origin + pic)}">` : ""}`), { status: s ? 200 : 404, headers: PAGE_HEADERS });
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-cache",
  "x-robots-tag": "noindex",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'",
};

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    let parts;
    try {
      parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      return json({ error: "adresse invalide" }, 400);
    }
    try {
      if (parts[0] === "api" && parts[1] === "admin") return await admin(req, env, parts.slice(2));
      if (parts[0] === "rapports" && parts.length === 1) return await rapports(req, env, ctx);
      if (parts[0] === "api") return await client(req, env, parts.slice(1), url);
      if ((parts[0] === "img" || parts[0] === "poster") && parts.length === 3) return await image(req, env, parts[1], parts[2], url, parts[0]);
      if (parts[0] === "play" && parts.length === 3) return await watch(req, env, ctx, parts[1], parts[2], url);
      if (parts[0] === "g" && ID.test(parts[1] || "")) {
        return new Response(PAGE, { headers: PAGE_HEADERS });
      }
      if (parts[0] === "a" && ID.test(parts[1] || "")) return new Response(await albumPage(env, parts[1], url), { headers: PAGE_HEADERS });
      if (["full", "film", "zip"].includes(parts[0]) && parts.length === 3) return await download(req, env, ctx, parts[0], parts[1], parts[2], url);
      if (parts[0] === "font" && parts.length === 2) {
        const f = parts[1].replace(/\.woff2$/, "");
        if (!Object.hasOwn(FONTS, f)) return new Response("police introuvable", { status: 404 });
        return new Response(FONTS[f], { headers: { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable" } });
      }
      if (parts.length === 1 && SLUG.test(parts[0])) return await spacePage(env, parts[0], url);
      return new Response("Espace client", { headers: { "content-type": "text/plain; charset=utf-8" } });
    } catch (e) {
      return json({ error: "Erreur du serveur : " + (e && e.message) }, 500);
    }
  },
  // Ménage : supprime les vieux rapports, les galeries expirées et les envois abandonnés, et la haute définition des albums dont le téléchargement est fini.
  async scheduled(ev, env) {
    const now = ev.scheduledTime || Date.now();
    const vieux = (await listAll(env, "r/")).filter((o) => now - o.uploaded.getTime() > GARDE).map((o) => o.key);
    for (let i = 0; i < vieux.length; i += 1000) await env.BUCKET.delete(vieux.slice(i, i + 1000));
    let cursor;
    do {
      const l = await env.BUCKET.list({ prefix: "g/", delimiter: "/", cursor });
      for (const p of l.delimitedPrefixes || []) {
        const id = p.slice(2, -1);
        const m = await readJson(env, `g/${id}/manifest.json`);
        if (!m) {
          // Envoi abandonné : rien ne s'y ajoute depuis 7 jours, et aucun client n'a de lien.
          const l = await listAll(env, p);
          if (l.length && l.every((o) => now - o.uploaded.getTime() > 7 * 86_400_000)) await removeGallery(env, id);
        } else if (m.expires && now > m.expires + 86_400_000) await removeGallery(env, id);
        else if (m.until && !m.cleared && now > m.until + 86_400_000) {
          // Une vidéo sans version légère reste : c'est elle que le client regarde.
          const old = [...(await listAll(env, `g/${id}/full/`)).map((o) => o.key), ...(m.videos || []).filter((v) => v.p).map((v) => `g/${id}/film/${v.n}`)];
          for (let i = 0; i < old.length; i += 1000) await env.BUCKET.delete(old.slice(i, i + 1000));
          await env.BUCKET.put(`g/${id}/manifest.json`, JSON.stringify({ ...m, cleared: true }), { httpMetadata: { contentType: "application/json" } });
        }
      }
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
    // En dernier : GitHub en panne ne doit pas gêner le reste du ménage.
    if (branche(env)) await rattraper(env, now).catch((e) => console.warn("rapport-auto", e?.message));
  },
};
