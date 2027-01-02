// Bibliothèque « Par mois » et « Par nom » : des dossiers qui n'existent que dans l'application (mois.rs).
// Ici : comprendre « décembre », « Awa décembre », « mois dernier », et dessiner les cartes.
import { api, dirname, fileUrl, listen, type MonthsView, type MonthSum, type Off, type PersonSum } from "./api";
import { folderIcon } from "./icons";
import { accessHelp, h, MONTHS, plural, toast } from "./ui";

export const PAR_MOIS = "mois:", PAR_NOM = "nom:", SANS_DATE = "sans-date";
/** Un dossier de l'application, pas du disque. */
export const virtuel = (p: string | null | undefined) => !!p && (p.startsWith(PAR_MOIS) || p.startsWith(PAR_NOM));
export const moisTitre = (id: string) => (id === SANS_DATE ? "Sans date" : `${MONTHS[+id.slice(5, 7) - 1]} ${id.slice(0, 4)}`);

const plat = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// ---------- comprendre la demande ----------

/** Mois demandés (`y` vide : toutes les années), et les mots qui restent (« awa »). */
export interface Demande { mois: { y?: number; m: number }[]; sansDate: boolean; reste: string[]; mots: string[] }

const NOMS = MONTHS.map(plat);
const COURTS: Record<string, number> = { janv: 1, fevr: 2, juil: 7 };
/** « dec », « décembre », « decmbre » ; « jui » est juin ou juillet. Jamais « Juliette », « Octavie » ou « Mariam ». */
function moisDuMot(w: string): number[] {
  if (w.length < 3 || !/^[a-z]+$/.test(w)) return [];
  if (COURTS[w]) return [COURTS[w]];
  const debut = NOMS.flatMap((n, i) => (n.startsWith(w) ? [i + 1] : []));
  if (debut.length) return debut;
  // Une lettre oubliée, en trop ou changée, dans un mot assez long.
  const proche = (n: string) => n.length >= 6 && w.length >= 6 && w[0] === n[0] && ecart(w, n);
  return NOMS.flatMap((n, i) => (proche(n) ? [i + 1] : []));
}
function ecart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = a.length, k = b.length;
  while (i < j && i < k && a[i] === b[i]) i++;
  while (j > i && k > i && a[j - 1] === b[k - 1]) j--, k--;
  return j - i <= 1 && k - i <= 1;
}

export function moisDemande(q: string, now = new Date()): Demande | null {
  const d: Demande = { mois: [], sansDate: false, reste: [], mots: [] };
  const avant = (n: number) => { const x = new Date(now.getFullYear(), now.getMonth() - n, 1); return { y: x.getFullYear(), m: x.getMonth() + 1 }; };
  const ws = plat(q).split(/[\s,;]+/).filter(Boolean), annees: number[] = [], noms: number[] = [];
  const passe = (w = "") => /^(dernier|derniere|passe|precedent)$/.test(w);
  let recent = false;
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i], suite = ws[i + 1], m1 = /^(\d{1,2})[/.-]((?:19|20)\d\d)$/.exec(w), m2 = /^((?:19|20)\d\d)[/.-](\d{1,2})$/.exec(w);
    const chiffres = m1 ? { y: +m1[2], m: +m1[1] } : m2 ? { y: +m2[1], m: +m2[2] } : null;
    if (chiffres && chiffres.m >= 1 && chiffres.m <= 12) d.mois.push(chiffres);
    else if (w === "sans" && /^dates?$/.test(suite ?? "")) { d.sansDate = true; i++; }
    else if (w === "mois" && passe(suite)) { d.mois.push(avant(1)); i++; }
    else if (w === "dernier" && suite === "mois") { d.mois.push(avant(1)); i++; }
    else if (/^(ce|ce-mois|ce-mois-ci)$/.test(w) && (w !== "ce" || /^mois(-?ci)?$/.test(suite ?? ""))) { d.mois.push(avant(0)); if (w === "ce") i++; }
    else if (/^(19|20)\d\d$/.test(w)) annees.push(+w);
    else if (moisDuMot(w).length) { noms.push(...moisDuMot(w)); d.mots.push(w); if (passe(suite)) { recent = true; i++; } }
    else d.reste.push(w);
  }
  for (const m of noms) {
    if (recent) { const n = avant(0); d.mois.push({ y: m < n.m ? n.y : n.y - 1, m }); }
    else if (annees.length) for (const y of annees) d.mois.push({ y, m });
    else d.mois.push({ m });
  }
  // « 2026 » tout seul n'est pas un mois.
  if (!noms.length) d.reste.push(...annees.map(String));
  d.reste = d.reste.filter((w) => !/^(de|du|des|d'|en|au|les|la|le|dans|pour)$/.test(w)).map((w) => w.replace(/^d'/, ""));
  return d.mois.length || d.sansDate ? d : null;
}
export const dansMois = (d: Demande, id: string) => (id === SANS_DATE ? d.sansDate : d.mois.some((x) => x.m === +id.slice(5, 7) && (!x.y || x.y === +id.slice(0, 4))));
export const moisDe = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Les mots qui nomment quelqu'un : « photos awa » → « awa ». */
const personne = (reste: string[]) => reste.filter((w) => !/^(photos?|videos?|images?|films?|mois)$/.test(w));
/** Mois et personne demandés : « Awa décembre » ne garde que les mois de décembre où il y a une Awa. */
export function trouver(v: MonthsView, d: Demande): MonthSum[] {
  const who = personne(d.reste);
  return v.months.filter((m) => dansMois(d, m.id) && who.every((w) => m.names.some(([n]) => plat(n).includes(w))));
}

// ---------- la liste, et la lecture des disques ----------

let vue: MonthsView | null = null, attente: Promise<MonthsView> | null = null, relue = 0, ecrit = "", enCours = false, bouge = false;
/** La liste déjà connue ; `frais` : relue maintenant. */
export function lireVue(frais = false): Promise<MonthsView> {
  if (vue && !frais) return Promise.resolve(vue);
  if (attente && !frais) return attente;
  // Une lecture déjà partie ne connaît pas ce qui vient de changer : on relit après elle.
  const p: Promise<MonthsView> = (attente ?? Promise.resolve()).then(() => 0, () => 0).then(() => api.monthsView()).then((v) => (vue = v)).finally(() => { if (attente === p) attente = null; });
  return (attente = p);
}
const dire = () => window.dispatchEvent(new Event("planche:mois"));
export const lecture = () => ({ enCours, texte: ecrit });
/** Quelque chose a changé sur un disque : la prochaine ouverture relit. */
export const aRelire = () => { bouge = true; };
let suivi: Promise<unknown> = Promise.resolve();
/** Ce qui vient d'arriver ou de partir est déjà dans la liste. */
export const aJour = () => suivi;
/** Import, copie, export, déplacement : la liste suit sans relire tout le disque (fichiers ou dossiers, anciens et nouveaux). */
export function arrive(chemins: (string | null | undefined)[]): Promise<unknown> {
  const l = [...new Set(chemins.filter((p): p is string => !!p))];
  if (!l.length) return suivi;
  if (new Set(l.map(dirname)).size > 60) { aRelire(); return suivi; }
  return (suivi = suivi.then(() => api.monthsUpdate(l, true)).then(() => lireVue(true)).then(() => { window.dispatchEvent(new CustomEvent("planche:mois", { detail: "change" })); }).catch(aRelire));
}

let plusTard = 0, aideAcces = false;
/** Relit les disques en arrière-plan : au plus toutes les 10 minutes, ou 2 si des fichiers ont bougé. */
export async function relire(force = false) {
  if (enCours) return;
  clearTimeout(plusTard);
  const reste = relue + (bouge ? 120_000 : 600_000) - Date.now();
  if (!force && reste > 0) { if (bouge) plusTard = window.setTimeout(() => void relire(), reste + 100); return; }
  enCours = true; bouge = false; ecrit = "Je regarde vos disques…"; dire();
  let peint = Date.now(), neuf = false;
  const nb = (n: number) => n.toLocaleString("fr-FR");
  const off = await listen<[string, number, number]>("months-progress", ([disk, vus, lus]) => {
    ecrit = `Je lis les dates de vos photos sur « ${disk} » : ${nb(vus)} regardées` + (lus ? `, dont ${nb(lus)} nouvelles.` : ".");
    // Première lecture d'un gros disque : les mois apparaissent au fur et à mesure.
    if (lus && Date.now() - peint > 8000) { peint = Date.now(); void lireVue(true).then(dire); } else dire();
  });
  try {
    const r = await api.monthsScan();
    neuf = !!(r.read || r.gone);
    if (r.stopped) toast("Lecture arrêtée. Ce qui est déjà lu est gardé.", "info", 4000);
  } catch (e) { neuf = true; if (aideAcces || !(aideAcces = accessHelp(e))) toast("Je n'ai pas pu tout lire : " + e + ". Ce qui est déjà lu est gardé.", "err", 8000); }
  off(); enCours = false; ecrit = ""; relue = Date.now();
  if (bouge) void relire();
  await lireVue(true).catch(() => null);
  window.dispatchEvent(new CustomEvent("planche:mois", { detail: neuf ? "change" : "" }));
}

// ---------- dessin ----------

export const horsLigne = (off: Off[]) => off.map((o) => `${plural(o.count, "fichier")} sur « ${o.disk} », débranché`).join(" · ");
const compte = (x: { photos: number; videos: number }) => [x.photos || !x.videos ? plural(x.photos, "photo") : "", x.videos ? plural(x.videos, "vidéo") : ""].filter(Boolean).join(", ");
const image = (p: string) => { const i = h("img", { src: fileUrl("thumb", p), loading: "lazy", decoding: "async", alt: "", draggable: false }) as HTMLImageElement; i.onerror = () => i.remove(); return i; };

/** Un mois : ses photos, ses comptes, et qui est dedans. */
export function carteMois(m: MonthSum, d: Demande | null, ouvrir: () => void): HTMLElement {
  const who = d ? personne(d.reste) : [], eux = m.names.filter(([n]) => who.some((w) => plat(n).includes(w))), dit = eux.map(([n]) => n);
  // « Awa décembre » : ses photos et ses disques débranchés, pas ceux des autres.
  const images = dit.length ? eux.flatMap(([, , , p]) => (p ? [p] : [])).slice(0, 4) : m.covers, absents = eux.reduce((k, [, , x]) => k + x, 0);
  const noms = m.names.slice(0, 5).map(([n]) => n).join(", ") + (m.names.length > 5 ? ` et ${m.names.length - 5} autre${m.names.length > 6 ? "s" : ""}` : "");
  const titre = moisTitre(m.id) + (dit.length ? " · " + dit.slice(0, 3).join(", ") : "");
  return h("button.mo-carte", { title: `Ouvrir « ${titre} ». Ce dossier est seulement dans l'application : rien ne bouge sur vos disques.`, onclick: ouvrir },
    h("div.mo-pic.n" + Math.min(4, images.length), ...(images.length ? images.map(image) : [folderIcon(moisTitre(m.id), "l")])),
    h("b", titre), h("span.small", dit.length ? plural(eux.reduce((k, [, x]) => k + x, 0), "fichier") + " à ce nom" : compte(m)), noms && !dit.length ? h("span.small.muted.mo-noms", { title: m.names.map(([n, k]) => `${n} (${k})`).join("\n") }, noms) : null,
    m.byFile && !dit.length ? h("span.small.muted", `${m.byFile} d'après la date du fichier`) : null,
    dit.length ? absents ? h("span.small.mo-off", `⚠ dont ${plural(absents, "fichier")} sur un disque débranché (${m.off.map((o) => `« ${o.disk} »`).join(" ou ")})`) : null
      : m.off.length ? h("span.small.mo-off", "⚠ " + horsLigne(m.off)) : null);
}

const TYPES: [string, string][] = [["client", "Clients"], ["perso", "Modèles"], ["mariage", "Mariages"], ["evenement", "Événements"], ["", "Autres dossiers"]];
/** Tout le monde, de A à Z, par type. */
export function listeNoms(l: PersonSum[], ouvrir: (p: PersonSum, ev: MouseEvent) => void): HTMLElement[] {
  return TYPES.flatMap(([cat, titre]) => {
    const ici = l.filter((p) => p.cat === cat);
    return ici.length ? [h("h3.mo-titre", titre, h("span.count", String(ici.length))), h("div.mo-gens", ...ici.map((p) => {
      const absent = !p.places.some((x) => x.path), disques = [...new Set(p.places.map((x) => x.disk))].join(", ");
      return h("button.mo-qui" + (absent ? ".off" : ""), { title: absent ? `Branchez « ${disques} » pour ouvrir ce dossier.` : p.places.map((x) => x.path).filter(Boolean).join("\n"), onclick: (e: MouseEvent) => ouvrir(p, e) },
        h("span.mo-min", p.cover ? image(p.cover) : folderIcon(p.name, "s")),
        h("span.grow", h("b", p.name), h("span.small.muted", (p.photos || p.videos ? compte(p) : "Vide") + " · " + (absent ? `« ${disques} » débranché` : disques))));
    }))] : [];
  });
}
export const nomContient = (n: string, q: string) => plat(q).split(/\s+/).filter(Boolean).every((w) => plat(n).includes(w));
