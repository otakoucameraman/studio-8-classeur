// Planche · sélection client en ligne.
// Le client ouvre /g/<code> et choisit ses photos ; Planche (avec la clé ADMIN_TOKEN)
// met les photos en ligne et relit la sélection.
//
// Stockage R2 :
//   g/<id>/manifest.json   titre, studio, nombre à choisir, liste des photos, expiration, PIN (haché)
//   g/<id>/img/<nom>.jpg   photos en petite qualité, avec filigrane (préparées par Planche)
//   g/<id>/selection.json  { picked: [...], validated, updated, comment, opened, downloaded }
//   g/<id>/full/<nom>.jpg  album de livraison : photos en haute définition, sans filigrane
//
// Un album de livraison (/a/<code>) est une galerie dont le manifeste porte kind: "album" :
// rien à choisir, le client regarde et télécharge. Après la date `until`, les fichiers en haute définition
// (full/) sont effacés pour libérer la place ; l'album, lui, reste visible.
import PAGE from "./gallery.html";
import ALBUM from "./album.html";
import BODONI from "./fonts/bodoni.woff2";
import BODONI_I from "./fonts/bodoni-italique.woff2";
import { zipSize, zipStream } from "./zip.js";

const ID = /^[A-Za-z0-9]{10,40}$/;
const NAME = /^[^/\\]{1,180}\.jpg$/;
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
const hd = (m) => !m.cleared && (!m.until || Date.now() < m.until);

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

/** Le studio a répondu : la demande de temps du client est close. */
async function answered(env, base) {
  const s = await readJson(env, base + "selection.json");
  if (s?.keep) { delete s.keep; await env.BUCKET.put(base + "selection.json", JSON.stringify(s)); }
}

async function admin(req, env, parts) {
  const auth = req.headers.get("authorization") || "";
  if (!env.ADMIN_TOKEN || !sameText(auth, "Bearer " + env.ADMIN_TOKEN)) return json({ error: "clé refusée" }, 401);
  // /api/admin/ping
  if (parts[0] === "ping") return json({ ok: true, album: 3 });
  // Place prise sur le stockage gratuit.
  if (parts[0] === "usage") return json({ used: (await listAll(env, "g/")).reduce((n, o) => n + o.size, 0), free: FREE });
  // /api/admin/g/<id>/...
  const [g, id, what, name] = parts;
  if (g !== "g" || !ID.test(id || "")) return json({ error: "introuvable" }, 404);
  const base = `g/${id}/`;
  if (what === "img" && req.method === "PUT") {
    if (!NAME.test(name || "")) return json({ error: "nom de fichier invalide" }, 400);
    if (+(req.headers.get("content-length") || 0) > MAX_IMG) return json({ error: "photo trop lourde" }, 413);
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_IMG) return json({ error: "photo trop lourde" }, 413);
    const b = new Uint8Array(buf, 0, Math.min(3, buf.byteLength));
    if (b.length < 3 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return json({ error: "ce n'est pas une photo JPEG" }, 400);
    await env.BUCKET.put(base + "img/" + name, buf, { httpMetadata: { contentType: "image/jpeg" } });
    return json({ ok: true });
  }
  // Photo en haute définition : écrite au fil de l'eau, elle ne tient pas toujours en mémoire.
  if (what === "full" && req.method === "PUT") {
    const len = +(req.headers.get("content-length") || 0), crc = +(req.headers.get("x-crc") || -1);
    if (!NAME.test(name || "") || !len || !(crc >= 0)) return json({ error: "envoi invalide" }, 400);
    if (len > MAX_FULL) return json({ error: "photo trop lourde" }, 413);
    await env.BUCKET.put(base + "full/" + name, req.body, { httpMetadata: { contentType: "image/jpeg" }, customMetadata: { crc: String(crc) } });
    return json({ ok: true });
  }
  // Ce qui est déjà en ligne : un envoi coupé reprend où il s'était arrêté.
  if (what === "have" && req.method === "GET") {
    const l = await listAll(env, base + "full/", ["customMetadata"]);
    return json({ files: Object.fromEntries(l.map((o) => [o.key.slice(base.length + 5), { size: o.size, crc: +(o.customMetadata?.crc ?? -1) }])) });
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
      out.until = m.until ? +m.until : 0;
      out.client = String(m.client || "").slice(0, 120);
      out.date = String(m.date || "").slice(0, 60);
      out.thanks = String(m.thanks || "").slice(0, 1200);
      out.theme = ["noel", "mariage", "anniversaire", "naissance"].includes(m.theme) ? m.theme : "";
    }
    if (m.pin === undefined && old) out.pinHash = old.pinHash; // PIN inchangé
    else if (m.pin) out.pinHash = await sha256(out.salt + ":" + String(m.pin));
    const there = out.kind === "album" ? (await listAll(env, base)).map((o) => o.key) : [];
    if (out.kind === "album") { // le ménage de la nuit a pu passer pendant l'envoi
      const has = new Set(there);
      if (out.photos.some((p) => !has.has(base + "full/" + p.n) || !has.has(base + "img/" + p.n))) return json({ error: "des photos manquent en ligne, réessayez" }, 409);
    }
    await env.BUCKET.put(base + "manifest.json", JSON.stringify(out), { httpMetadata: { contentType: "application/json" } });
    if (out.kind === "album") {
      // Photos retirées de l'album : effacées, elles prendraient de la place pour rien.
      const keep = new Set(out.photos.map((p) => p.n));
      const dead = there.filter((k) => /\/(img|full)\/[^/]+$/.test(k) && !keep.has(k.slice(k.lastIndexOf("/") + 1)));
      for (let i = 0; i < dead.length; i += 1000) await env.BUCKET.delete(dead.slice(i, i + 1000));
      await answered(env, base);
    }
    return json({ ok: true });
  }
  if (what === "selection" && req.method === "GET") {
    const m = await readJson(env, base + "manifest.json");
    if (!m) return json({ error: "galerie introuvable" }, 404);
    const s = (await readJson(env, base + "selection.json")) || { picked: [], validated: false, updated: 0, comment: "" };
    return json({ ...s, opened: s.opened || 0 });
  }
  // Durée d'un album déjà en ligne (expires), ou de son téléchargement (until) : 0 = pour toujours.
  // Les photos ne sont pas renvoyées.
  if ((what === "expires" || what === "until") && req.method === "PUT") {
    const m = await readJson(env, base + "manifest.json"), b = await req.json().catch(() => null);
    if (!m) return json({ error: "galerie introuvable" }, 404);
    if (!b || !(b[what] === 0 || b[what] > Date.now())) return json({ error: "date invalide" }, 400);
    if (what === "until" && m.cleared) return json({ error: "les photos en haute définition ont été effacées en ligne : renvoyez-les avec « Remettre le téléchargement »" }, 409);
    await env.BUCKET.put(base + "manifest.json", JSON.stringify({ ...m, [what]: +b[what] }), { httpMetadata: { contentType: "application/json" } });
    await answered(env, base);
    return json({ ok: true });
  }
  if (what === "reopen" && req.method === "POST") {
    if (!(await env.BUCKET.head(base + "manifest.json"))) return json({ error: "galerie introuvable" }, 404);
    const s = (await readJson(env, base + "selection.json")) || { picked: [] };
    s.validated = false;
    s.updated = Date.now();
    await env.BUCKET.put(base + "selection.json", JSON.stringify(s));
    return json({ ok: true });
  }
  if (!what && req.method === "DELETE") {
    await removeGallery(env, id);
    return json({ ok: true });
  }
  return json({ error: "action inconnue" }, 404);
}

async function client(req, env, parts, url) {
  // /api/g/<id>            -> galerie + sélection
  // /api/g/<id>/selection  -> enregistre la sélection
  const [g, id, what] = parts;
  if (g !== "g" || !ID.test(id || "")) return json({ error: "introuvable" }, 404);
  const m = await manifest(env, id);
  if (!m) return json({ error: "Cette galerie n'existe pas ou a expiré." }, 404);
  const pin = req.headers.get("x-pin") || url.searchParams.get("p") || "";
  if (!(await pinOk(m, pin))) return json({ pin: true, error: pin ? "Code incorrect" : "Code demandé" }, 401);
  const key = `g/${id}/selection.json`;
  const s = (await readJson(env, key)) || { picked: [], validated: false, updated: 0, comment: "" };
  if (!what && req.method === "GET") {
    // « Voir comme le client » depuis Planche (?apercu) ne compte pas comme une ouverture par le client.
    if (!s.opened && !url.searchParams.has("apercu")) { s.opened = Date.now(); await env.BUCKET.put(key, JSON.stringify(s)); }
    if (m.kind === "album") return json({ kind: "album", title: m.title, client: m.client, date: m.date, studio: m.studio, message: m.message, thanks: m.thanks, theme: m.theme || "", photos: m.photos.map(({ n, w, h, s }) => ({ n, w, h, s })), expires: m.expires, until: m.until || 0, hd: hd(m), keep: !!s.keep });
    return json({ title: m.title, studio: m.studio, message: m.message, target: m.target, photos: m.photos, expires: m.expires, selection: s });
  }
  // Le client demande plus de temps (album ou téléchargement) : le studio le voit dans l'application.
  if (what === "keep" && req.method === "POST" && m.kind === "album") {
    if ((m.expires || m.until) && !s.keep && !url.searchParams.has("apercu")) await env.BUCKET.put(key, JSON.stringify({ ...s, keep: Date.now() }));
    return json({ ok: true });
  }
  if (what === "selection" && req.method === "POST") {
    if (m.kind === "album") return json({ error: "action inconnue" }, 404);
    if (s.validated) return json({ error: "Sélection déjà validée. Contactez le studio pour la modifier." }, 409);
    const b = await req.json().catch(() => ({}));
    const names = new Set(m.photos.map((p) => p.n));
    const picked = [...new Set((Array.isArray(b.picked) ? b.picked : []).filter((n) => names.has(n)))];
    // Photos vues et écartées par le client : gardées à part, il peut les reprendre. Une page ouverte avant
    // cette nouveauté ne les envoie pas : on garde alors celles déjà connues.
    const inPicked = new Set(picked);
    const rejected = [...new Set((Array.isArray(b.rejected) ? b.rejected : s.rejected || []).filter((n) => names.has(n) && !inPicked.has(n)))];
    // Coup de cœur et petit mot, photo par photo.
    let notes = s.notes || {};
    if (b.notes && typeof b.notes === "object" && !Array.isArray(b.notes)) {
      notes = {};
      for (const [n, v] of Object.entries(b.notes)) {
        const text = String(v?.text || "").trim().slice(0, 300), love = !!v?.love;
        if (names.has(n) && (text || love)) notes[n] = { love, text };
      }
    }
    const out = { ...s, picked, rejected, notes, comment: String(b.comment || "").slice(0, 2000), validated: !!b.validate, updated: Date.now() };
    if (out.validated) out.validatedAt = Date.now();
    await env.BUCKET.put(key, JSON.stringify(out));
    return json({ ok: true, selection: out });
  }
  return json({ error: "action inconnue" }, 404);
}

async function image(req, env, id, name, url) {
  if (!ID.test(id) || !NAME.test(name)) return new Response("Introuvable", { status: 404 });
  const m = await manifest(env, id);
  if (!m || !(await pinOk(m, url.searchParams.get("p") || ""))) return new Response("Introuvable", { status: 404 });
  const o = await env.BUCKET.get(`g/${id}/img/${name}`);
  if (!o) return new Response("Introuvable", { status: 404 });
  return new Response(o.body, {
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", etag: o.httpEtag, "x-robots-tag": "noindex" },
  });
}

/** Le photographe voit dans l'application que son client a téléchargé ses photos. */
async function markDownloaded(env, id) {
  const key = `g/${id}/selection.json`, s = (await readJson(env, key)) || {};
  if (!s.downloaded) await env.BUCKET.put(key, JSON.stringify({ ...s, downloaded: Date.now() }));
}

const attached = (name) => `attachment; filename="${name.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** /full/<id>/<nom>.jpg : une photo ; /zip/<id>/<nom>.zip : tout l'album. */
async function download(env, ctx, what, id, name, url) {
  // « Voir comme le client » (?apercu) ne compte pas comme un téléchargement.
  const seen = () => (url.searchParams.has("apercu") ? null : markDownloaded(env, id));
  const no = () => new Response("Introuvable", { status: 404 });
  const m = ID.test(id) ? await manifest(env, id) : null;
  if (!m || m.kind !== "album" || !hd(m) || !(await pinOk(m, url.searchParams.get("p") || ""))) return no();
  const headers = { "cache-control": "private, no-store", "x-robots-tag": "noindex" };
  const open = (n) => env.BUCKET.get(`g/${id}/full/${n}`);
  if (what === "full") {
    const o = m.photos.some((p) => p.n === name) ? await open(name) : null;
    if (!o) return no();
    ctx.waitUntil(Promise.resolve(seen()));
    return new Response(o.body, { headers: { ...headers, "content-type": "image/jpeg", "content-length": String(o.size), "content-disposition": attached(name) } });
  }
  if (!m.photos.length) return no();
  const { readable, writable } = new FixedLengthStream(zipSize(m.photos));
  ctx.waitUntil(Promise.all([zipStream(m.photos, m.created, async (p) => (await open(p.n))?.body, writable).catch((e) => writable.abort(e).catch(() => {})), seen()]));
  return new Response(readable, { headers: { ...headers, "content-type": "application/zip", "content-disposition": attached(name) } });
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Page de l'album : son titre et sa couverture apparaissent quand le lien est collé dans WhatsApp (sauf code d'accès). */
async function albumPage(env, id, url) {
  const m = await manifest(env, id);
  const t = m && m.kind === "album" ? [m.client || m.title, m.studio].filter(Boolean).join(" · ") : "Album";
  const img = m && m.kind === "album" && !m.pinHash && m.photos[0] ? `<meta property="og:image" content="${esc(`${url.origin}/img/${id}/${encodeURIComponent(m.photos[0].n)}`)}">` : "";
  return ALBUM.replace("<title>Album</title>", () => `<title>${esc(t)}</title>\n<meta property="og:title" content="${esc(t)}">\n<meta property="og:description" content="Vos photos sont prêtes.">\n${img}`);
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
      if (parts[0] === "api") return await client(req, env, parts.slice(1), url);
      if (parts[0] === "img" && parts.length === 3) return await image(req, env, parts[1], parts[2], url);
      if (parts[0] === "g" && ID.test(parts[1] || "")) {
        return new Response(PAGE, { headers: PAGE_HEADERS });
      }
      if (parts[0] === "a" && ID.test(parts[1] || "")) return new Response(await albumPage(env, parts[1], url), { headers: PAGE_HEADERS });
      if ((parts[0] === "full" || parts[0] === "zip") && parts.length === 3) return await download(env, ctx, parts[0], parts[1], parts[2], url);
      if (parts[0] === "font" && parts.length === 2) {
        return new Response(parts[1] === "italique.woff2" ? BODONI_I : BODONI, { headers: { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable" } });
      }
      return new Response("Planche · sélection client", { headers: { "content-type": "text/plain; charset=utf-8" } });
    } catch (e) {
      return json({ error: "Erreur du serveur : " + (e && e.message) }, 500);
    }
  },
  // Ménage : supprime les galeries expirées, et la haute définition des albums dont le téléchargement est fini.
  async scheduled(ev, env) {
    const now = ev.scheduledTime || Date.now();
    let cursor;
    do {
      const l = await env.BUCKET.list({ prefix: "g/", delimiter: "/", cursor });
      for (const p of l.delimitedPrefixes || []) {
        const id = p.slice(2, -1);
        const m = await readJson(env, `g/${id}/manifest.json`);
        if (m && m.expires && now > m.expires + 86_400_000) await removeGallery(env, id);
        else if (m && m.until && !m.cleared && now > m.until + 86_400_000) {
          const old = (await listAll(env, `g/${id}/full/`)).map((o) => o.key);
          for (let i = 0; i < old.length; i += 1000) await env.BUCKET.delete(old.slice(i, i + 1000));
          await env.BUCKET.put(`g/${id}/manifest.json`, JSON.stringify({ ...m, cleared: true }), { httpMetadata: { contentType: "application/json" } });
        }
      }
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
  },
};
