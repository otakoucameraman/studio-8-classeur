// Essais des rapports d'erreur du serveur, sans internet : node cloud/essais-rapports.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Pages et polices : Cloudflare les donne en texte et en octets, ici une page vide suffit.
registerHooks({ load: (url, ctx, next) => (/\.(html|woff2)$/.test(url) ? { format: "module", source: 'export default ""', shortCircuit: true } : next(url, ctx)) });
const { default: serveur } = await import("./worker.js");
const { nettoyer } = await import("./nettoyer.js");

const JOUR = 86_400_000;
let heure = Date.now();
Date.now = () => heure;
class Seau {
  m = new Map(); e = 0;
  async get(k) { const o = this.m.get(k); return o ? { key: k, etag: o.etag, json: async () => JSON.parse(o.v) } : null; }
  async put(k, v, { onlyIf } = {}) {
    const o = this.m.get(k);
    if (onlyIf?.etagMatches && o?.etag !== onlyIf.etagMatches) return null;
    if (onlyIf?.etagDoesNotMatch && o) return null;
    this.m.set(k, { v, etag: String(++this.e), uploaded: new Date(heure) }); return {};
  }
  async delete(l) { for (const k of [l].flat()) this.m.delete(k); }
  async list({ prefix, delimiter }) {
    const objects = [...this.m].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, uploaded: o.uploaded, size: o.v.length }));
    return { objects: delimiter ? [] : objects, delimitedPrefixes: [], truncated: false };
  }
}
/** Un GitHub de démonstration, qui garde ce qu'il reçoit. */
let demandes = [], commentaires = [], panne = false, appels = 0;
globalThis.fetch = async (url, o = {}) => {
  appels++;
  assert.ok(url.startsWith("https://api.github.com/repos/studio/essai/issues"), url);
  assert.equal(o.headers.authorization, "Bearer gh");
  if (panne) return new Response("{}", { status: 503 });
  const b = o.body && JSON.parse(o.body);
  if (!b && /\/\d+$/.test(url)) { const d = demandes[url.split("/").pop() - 1]; return d ? Response.json({ ...d, state: d.ouverte ? "open" : "closed" }) : new Response("{}", { status: 404 }); }
  if (!b) return Response.json(demandes.filter((d) => d.ouverte));
  if (url.endsWith("/comments")) { commentaires.push(b.body); return Response.json({}); }
  const d = { number: demandes.length + 1, ouverte: true, ...b }; demandes.push(d); return Response.json(d);
};

const neuf = (plus = {}) => ({ BUCKET: new Seau(), ADMIN_TOKEN: "cle-du-studio", ...plus });
const rapport = (plus = {}) => ({ sig: "00112233aabbccdd", kind: "panique", app: "0.1.80", os: "windows", osv: "10.0.19045-x86_64", ecran: "trier", cmd: "", message: "disque [nom] plein", stack: "panique (src/diskorg.rs:10:2)\nplanche_lib::x::{{closure}} (?)", actions: ["list_folder|3", "diskorg::diskorg_scan"], n: 2, first: heure - 1000, last: heure, ...plus });
async function demander(env, methode, corps, cle = "cle-du-studio", entetes = {}) {
  const suite = [];
  const r = await serveur.fetch(new Request("https://x.dev/rapports", { method: methode, body: corps === undefined ? undefined : typeof corps === "string" ? corps : JSON.stringify(corps), headers: { ...(cle ? { authorization: "Bearer " + cle } : {}), ...entetes } }), env, { waitUntil: (p) => suite.push(p) });
  await Promise.all(suite);
  return [r.status, await r.json()];
}
const lot = (...l) => ({ v: 1, rapports: l });

// Clé obligatoire, pour envoyer comme pour lire.
let env = neuf();
assert.equal((await demander(env, "POST", lot(rapport()), ""))[0], 401);
assert.equal((await demander(env, "POST", lot(rapport()), "autre"))[0], 401);
assert.equal((await demander(env, "GET", undefined, ""))[0], 401);
assert.equal((await demander(neuf({ ADMIN_TOKEN: "" }), "GET", undefined, ""))[0], 401);
assert.equal(env.BUCKET.m.size, 0);
assert.equal((await demander(env, "DELETE"))[0], 405);

// Un rapport, deux fois : un seul fichier, un compteur.
assert.deepEqual(await demander(env, "POST", lot(rapport())), [200, { ok: true, recus: 1, refuses: 0 }]);
await demander(env, "POST", lot(rapport({ n: 3 })));
let [, lu] = await demander(env, "GET");
assert.deepEqual([lu.total, lu.rapports[0].n, lu.rapports[0].first], [1, 5, heure - 1000]);

// Forme stricte : rien de mal formé n'entre, le reste du lot passe.
const mauvais = [{ sig: "../../g/x" }, { kind: "autre" }, { kind: "toString" }, { n: 0 }, { n: 1.5 }, { first: -1 }, { message: "x".repeat(3001) }, { stack: "Awa Koné" }, { stack: "x (/Users/awa koné/a.js:1:2)" }, { cmd: "a b" }, { ecran: "é" }, { actions: Array(21).fill("a") }, { actions: [{}] }, { plus: 1 }, { os: undefined }];
for (const m of mauvais) assert.deepEqual(await demander(env, "POST", lot(rapport(m))), [200, { ok: true, recus: 0, refuses: 1 }], JSON.stringify(m));
assert.deepEqual((await demander(env, "POST", lot(null, rapport({ sig: "f".repeat(16) }))))[1], { ok: true, recus: 1, refuses: 1 });
for (const c of ["", "pas du json", "null", "[]", { v: 2, rapports: [rapport()] }, lot(), lot(...Array(11).fill(rapport()))]) assert.ok((await demander(env, "POST", c))[0] >= 400, JSON.stringify(c));
assert.equal((await demander(env, "POST", "x".repeat(97 * 1024)))[0], 413);
assert.equal((await demander(env, "POST", "x".repeat(97 * 1024), undefined, { "content-length": "5" }))[0], 413);
assert.ok([...env.BUCKET.m.keys()].every((k) => k.startsWith("r/")));

// Limites : 300 par jour, 500 erreurs différentes.
env = neuf();
const sig = (i) => i.toString(16).padStart(16, "0");
for (let i = 0; i < 300; i += 10) assert.equal((await demander(env, "POST", lot(...Array.from({ length: 10 }, (_, j) => rapport({ sig: sig(i + j) })))))[0], 200);
assert.equal((await demander(env, "POST", lot(rapport())))[0], 429);
heure += JOUR;
for (let i = 300; i < 600; i += 10) await demander(env, "POST", lot(...Array.from({ length: 10 }, (_, j) => rapport({ sig: sig(i + j) }))));
[, lu] = await demander(env, "GET");
assert.deepEqual([lu.total, lu.rapports.length], [500, 100]);
// Plein : les plus anciennes ont laissé la place aux nouvelles.
assert.ok(env.BUCKET.m.has(`r/${sig(599)}.json`) && !env.BUCKET.m.has(`r/${sig(50)}.json`) && env.BUCKET.m.has("r/jour.json"));

// Gardés 90 jours après la dernière fois ; les galeries ne sont pas touchées.
await env.BUCKET.put("studio.json", "{}");
await serveur.scheduled({ scheduledTime: heure + 89.5 * JOUR }, env);
assert.ok((await demander(env, "GET"))[1].total >= 200);
await serveur.scheduled({ scheduledTime: heure + 91 * JOUR }, env);
assert.deepEqual([...env.BUCKET.m.keys()], ["studio.json"]);

// Sans secret GitHub, aucun appel vers l'extérieur.
assert.equal(appels, 0);
env = neuf({ GITHUB_ISSUES_REPO: "studio/essai", GITHUB_ISSUES_TOKEN: "gh" });
const sale = "copie de D:\\CLIENTS\\Zoé Bamba\\a.jpg : Kobayashi absent, zoe@exemple.ci ``` @quelquun +225 07 08 09 10 11";
await demander(env, "POST", lot(rapport({ message: sale })));
assert.equal(demandes.length, 1);
assert.deepEqual(demandes[0].labels, ["rapport-auto"]);
assert.match(demandes[0].title, /^Rapport 00112233aabbccdd : panique du moteur$/);
for (const mot of ["Zoé", "Bamba", "CLIENTS", "Kobayashi", "exemple.ci", "07 08"]) assert.ok(!demandes[0].body.includes(mot), mot + "\n" + demandes[0].body);
assert.equal(demandes[0].body.split("```").length, 3);
// Le même jour : rien de plus. Le lendemain : un commentaire. Fermée puis revenue : une nouvelle demande.
await demander(env, "POST", lot(rapport()));
assert.deepEqual([demandes.length, commentaires.length], [1, 0]);
heure += JOUR + 1;
await demander(env, "POST", lot(rapport()));
assert.deepEqual([demandes.length, commentaires.length], [1, 1]);
demandes[0].ouverte = false; heure += JOUR + 1;
await demander(env, "POST", lot(rapport()));
assert.equal(demandes.length, 2);
// Deux ordinateurs au même moment : une seule demande.
await Promise.all([1, 2].map(() => demander(env, "POST", lot(rapport({ sig: sig(7) })))));
assert.equal(demandes.length, 3);
// Un conseil affiché en rouge n'est pas une panne ; avec une commande, si.
await demander(env, "POST", lot(rapport({ sig: sig(8), kind: "alerte" })));
assert.equal(demandes.length, 3);
// GitHub en panne : le rapport est gardé, et la demande part à l'envoi suivant.
panne = true;
assert.equal((await demander(env, "POST", lot(rapport({ sig: sig(9), kind: "alerte", cmd: "export_jpeg" }))))[0], 200);
panne = false;
await demander(env, "POST", lot(rapport({ sig: sig(9), kind: "alerte", cmd: "export_jpeg" })));
assert.equal(demandes.length, 4);
// Dix demandes par jour au plus.
for (let i = 20; i < 40; i += 10) await demander(env, "POST", lot(...Array.from({ length: 10 }, (_, j) => rapport({ sig: sig(i + j) }))));
assert.ok(demandes.length <= 14 && demandes.length > 10, String(demandes.length));

// Celles qui n'ont pas pu partir partent la nuit, dix par jour au plus, sans revenir deux fois.
let avant = demandes.length;
heure += JOUR;
await serveur.scheduled({ scheduledTime: heure }, env);
assert.equal(demandes.length, avant + 10);
heure += JOUR;
await serveur.scheduled({ scheduledTime: heure }, env);
assert.ok([20, 29, 39].every((i) => demandes.filter((d) => d.title.includes(sig(i))).length === 1));
avant = demandes.length;
await serveur.scheduled({ scheduledTime: heure }, env);
assert.equal(demandes.length, avant);
// Un ordinateur redémarré n'est pas une panne à publier. Un jeton ajouté plus tard publie ce qui attendait.
env = neuf();
await demander(env, "POST", lot(rapport({ sig: sig(50), kind: "coupure" }), rapport({ sig: sig(51) })));
Object.assign(env, { GITHUB_ISSUES_REPO: "studio/essai", GITHUB_ISSUES_TOKEN: "gh" });
panne = true;
await serveur.scheduled({ scheduledTime: heure }, env);
panne = false;
assert.equal(demandes.length, avant);
await serveur.scheduled({ scheduledTime: heure }, env);
assert.deepEqual([demandes.length, demandes.at(-1).title.includes(sig(51))], [avant + 1, true]);
// Plus de cent demandes ouvertes après elle : la sienne est retrouvée par son numéro.
const mienne = commentaires.length, liste = Array.from({ length: 120 }, (_, i) => ({ number: 1000 + i, ouverte: true, title: "autre" }));
demandes.push(...liste); heure += JOUR + 1;
await demander(env, "POST", lot(rapport({ sig: sig(51) })));
assert.deepEqual([commentaires.length, demandes.length], [mienne + 1, avant + 121]);

// Le deuxième nettoyage, seul.
for (const [s, p] of [
  ["/Volumes/Zoé Bamba/été 1.NEF : illisible", "[chemin] : illisible"], ["E:\\été à la plage\\x: accès refusé", "[chemin]: accès refusé"],
  ["file:///Users/zoe/Mon dossier/a.jpg", "[chemin]"], ["copie de CLIENTS/zoé/a : non", "[chemin] : non"], ["Zoé_0001.NEF illisible", "[fichier] illisible"],
  ["voir https://x.workers.dev/a/Ab12?p=1234 vite", "voir [adresse] vite"], ["clé sk-ant-api03-zz refusée", "clé [code] refusée"], ["« zoé » existe", "« [nom] » existe"],
  ["TypeError: Cannot read properties of undefined (reading 'path')", "TypeError: Cannot read properties of undefined (reading 'path')"],
  ["Rangé chez awa bamba : 12 photos, 1 échec", "Rangé chez [nom] : 12 photos, 1 échec"], ["mariage_awa_et_kofi manque", "[nom] manque"],
  ["l'album de 'awa d'abidjan' manque", "l'album de '[nom]' manque"], ["dossier de awa et kofi introuvable", "dossier de [nom] et [nom] introuvable"],
  ["Failed to execute 'removeChild' on 'Node'", "Failed to execute 'removeChild' on 'Node'"],
  ["impossible de copier [chemin] : accès refusé (os error 5)", "impossible de copier [chemin] : accès refusé (os error 5)"],
]) { assert.equal(nettoyer(s), p); assert.equal(nettoyer(nettoyer(s)), p); }
console.log("rapports : tout est bon");
