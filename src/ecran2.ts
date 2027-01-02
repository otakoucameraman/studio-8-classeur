// Page de la deuxième fenêtre (autre écran) : elle suit la fenêtre principale (ecrans.ts) et lui renvoie clics, flèches et notes.
import "./dom-patch";
import "./style.css";
import { COLORS, fileUrl, isFullscreen, isTauri, setFullscreen } from "./api";
import { dire1, entendre2, type Etat, lireImage, type Vue } from "./ecran-fil";
import { demarrerRapports } from "./rapports";
import { h } from "./ui";

type Mode = "image" | "grille" | "comparer";
const RANGE = "s8.ecran2";
let mode = (localStorage.getItem(RANGE) ?? "image") as Mode, fige = false;
let etat: Etat = { cur: null, sel: [], direct: false, montage: false }, liste: Vue[] = [], reference: Vue | null = null;
/** Dernière photo reçue : on la garde quand la fenêtre principale est sur un onglet sans photo. */
let vue: Vue | null = null;

const scene = h("div.e2-scene"), bas = h("div.e2-bas"), haut = h("div.e2-haut");
/** Rendu en direct de Looks, du montage ou de la visée. */
const toile = h("canvas.e2-img") as HTMLCanvasElement;
/** La toile montre bien la photo du moment ; avant, l'aperçu de cette photo reste à l'écran. */
let frais = false;
const cases = new Map<string, HTMLElement>();

// ---------- ce qui est affiché ----------

const img = (v: Vue) => {
  const petite = h("img.e2-img", { src: fileUrl("thumb", v.path, v.mtime), alt: "" }), net = h("img.e2-img", { src: fileUrl("preview", v.path, v.mtime), alt: v.name, onload: () => petite.remove(), onerror: () => net.remove() });
  return h("div.e2-photo", petite, net);
};
const media = (v: Vue) => (v.kind === "video" ? h("div.e2-photo", h("video.e2-img", { src: fileUrl("media", v.path), poster: fileUrl("thumb", v.path, v.mtime), controls: true, preload: "metadata", onplay: () => void dire1({ son: true }) })) : img(v));
const rien = (t: string, s = "") => h("div.e2-rien", h("p.strong", t), s ? h("p.muted", s) : null);
const legende = (v: Vue) => [h("span.strong", v.name), v.label ? h("span.dot." + v.label) : null, v.rating < 0 ? h("span", "✕ Rejetée") : v.rating ? h("span.accent", "★".repeat(v.rating)) : null];

let fait = "";
/** Refait la scène seulement si ce qu'elle montre a changé : une vidéo en lecture n'est jamais coupée par une note. */
function peindre() {
  const nom = (v: Vue | null) => (v ? v.path + v.mtime : ""), deux = mode === "comparer" ? (etat.sel.length > 1 ? etat.sel.slice(0, 4) : [reference, vue].filter((v): v is Vue => !!v)) : [];
  const direct = mode === "image" && etat.direct && frais, cle = [mode, direct, direct ? "" : mode === "image" ? nom(vue) : deux.map(nom).join()].join("|");
  if (cle !== fait) {
    fait = cle; scene.className = "e2-scene " + mode + (deux.length > 2 ? " quatre" : "");
    if (mode === "grille") remplir();
    else if (mode === "comparer") scene.replaceChildren(...(deux.length ? deux.map((v) => h("figure", media(v), h("figcaption"))) : [rien("Rien à comparer", "Choisissez 2 à 4 photos dans la fenêtre principale.")]));
    else if (direct) scene.replaceChildren(toile);
    else scene.replaceChildren(vue ? media(vue) : rien("Rien à montrer pour l'instant", "Ouvrez un dossier dans Trier ou dans la Bibliothèque : la photo choisie s'affichera ici en grand."));
  }
  if (mode === "comparer") scene.querySelectorAll("figcaption").forEach((c, i) => c.replaceChildren(...legende(deux[i]), h("span.muted", (etat.sel.length > 1 ? deux[i].path === vue?.path : i || deux.length < 2) ? "photo en cours" : etat.sel.length > 1 ? "" : "référence")));
  if (mode === "grille") marquer();
  barres();
}
function remplir() {
  cases.clear();
  scene.replaceChildren(...(liste.length ? liste.map((v) => { const c = h("button.e2-case", { title: v.name, onclick: () => { if (fige) figer(false); void dire1({ aller: v.path }); }, ondblclick: () => choisir("image") }, h("img", { loading: "lazy", src: fileUrl("thumb", v.path, v.mtime), alt: v.name }), h("span.e2-nom")); cases.set(v.path, c); return c; }) : [rien("Aucune photo dans la fenêtre principale")]));
  liste.forEach(noter);
}
const noter = (v: Vue) => cases.get(v.path)?.querySelector(".e2-nom")?.replaceChildren(...legende(v));
let ici = "";
function marquer() {
  const choix = new Set(etat.sel.map((v) => v.path));
  cases.forEach((c, p) => { c.classList.toggle("cur", p === vue?.path); c.classList.toggle("sel", choix.has(p)); });
  if (vue && vue.path !== ici) cases.get(ici = vue.path)?.scrollIntoView({ block: "nearest" });
}

function barres() {
  const b = (m: Mode, t: string, tip: string) => h("button" + (mode === m ? ".on" : ""), { title: tip, onclick: () => choisir(m) }, t);
  haut.replaceChildren(
    h("div.seg", b("image", "Grande image", "Touche E"), b("grille", "Grille", "Touche G"), b("comparer", "Comparer", "2 à 4 photos choisies, sinon la photo du moment gardée à côté des suivantes (touche C)")),
    mode === "comparer" && etat.sel.length < 2 ? h("button.small", { title: "La photo en cours devient la référence", onclick: () => { reference = vue; peindre(); } }, "Garder comme référence") : null,
    h("div.grow"),
    h("div.seg", h("button" + (fige ? "" : ".on"), { title: "Montre toujours ce que vous regardez dans la fenêtre principale", onclick: () => figer(false) }, "Suivre"), h("button" + (fige ? ".on" : ""), { title: "Garde cette image pendant que vous continuez à travailler", onclick: () => figer(true) }, "Figer")),
    h("button.small", { title: "Touche F", onclick: () => void plein() }, "⛶ Plein écran"));
  bas.hidden = mode !== "image" || !vue || etat.montage; if (bas.hidden || !vue) return;
  const v = vue; bas.replaceChildren(h("span.strong", v.name), h("span.e2-notes", ...[1, 2, 3, 4, 5].map((n) => h("button.star" + (v.rating >= n ? ".on" : ""), { title: `${n} étoile(s)`, disabled: fige, onclick: () => void dire1({ note: v.rating === n ? 0 : n }) }, "★"))),
    ...COLORS.map((c) => h(`button.dotbtn${v.label === c ? ".on" : ""}`, { disabled: fige, onclick: () => void dire1({ couleur: v.label === c ? null : c }) }, h("span.dot." + c))), v.rating < 0 ? h("span.muted", "✕ Rejetée") : null);
}

// ---------- ce qu'on y fait ----------

function choisir(m: Mode) { if (m === "comparer" && mode !== m) reference = vue; mode = m; localStorage.setItem(RANGE, m); peindre(); if (m === "image" && etat.direct && !fige) void dire1({ bonjour: true }); }
function figer(oui: boolean) { fige = oui; if (oui) barres(); else { etat = attente; vue = etat.cur ?? vue; peindre(); if (etat.direct) void dire1({ bonjour: true }); } }
const plein = async () => setFullscreen(!(await isFullscreen()));
/** Colonnes de la grille à l'écran, pour les flèches haut et bas. */
const colonnes = () => { const l = [...cases.values()], y = l[0]?.offsetTop; return Math.max(1, l.findIndex((c) => c.offsetTop !== y) < 0 ? l.length : l.findIndex((c) => c.offsetTop !== y)); };

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return; const k = e.key.toLowerCase(), va = (n: number) => { const i = liste.findIndex((v) => v.path === vue?.path), p = liste[Math.max(0, Math.min(liste.length - 1, i + n))]; if (p && !fige) void dire1({ aller: p.path }); };
  // e.code : les chiffres marchent sans Maj sur un clavier AZERTY.
  const d = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1], c = ({ "6": "red", "7": "yellow", "8": "green", "9": "blue", v: "purple" } as const)[d ?? k], film = scene.querySelector("video");
  if (k === "arrowright") va(1); else if (k === "arrowleft") va(-1); else if (k === "arrowdown" && mode === "grille") va(colonnes()); else if (k === "arrowup" && mode === "grille") va(-colonnes());
  else if (k === "e" || (k === "enter" && mode === "grille")) choisir("image"); else if (k === "g") choisir("grille"); else if (k === "c") choisir("comparer");
  else if (k === "f") void plein(); else if (k === "escape") void isFullscreen().then((on) => { if (on) void setFullscreen(false); });
  else if (k === " " && film) { if (film.paused) void film.play(); else film.pause(); }
  else if (fige) return;
  else if (d && +d <= 5) void dire1({ note: +d }); else if (k === "x") void dire1({ note: (vue?.rating ?? 0) < 0 ? 0 : -1 }); else if (c) void dire1({ couleur: vue?.label === c ? null : c });
  else return;
  e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur();
}, true);

// ---------- ce qui arrive ----------

let attente = etat;
async function direct(m: true | Blob) {
  try {
    if (fige) return;
    const url = URL.createObjectURL(await lireImage(m)), i = new Image(); i.src = url;
    try { await i.decode(); } finally { URL.revokeObjectURL(url); }
    if (toile.width !== i.naturalWidth || toile.height !== i.naturalHeight) { toile.width = i.naturalWidth; toile.height = i.naturalHeight; }
    toile.getContext("2d")!.drawImage(i, 0, 0);
    if (etat.direct && !frais && !fige) { frais = true; peindre(); }
  } catch { /* image abîmée ou fenêtre qui se ferme : la suivante arrive */ }
  // Personne ne regarde le direct : une image de temps en temps suffit.
  finally { if (document.hidden || fige || mode !== "image") await new Promise((ok) => setTimeout(ok, 900)); void dire1({ vu: true }); }
}
void entendre2((m) => {
  if (m.fin) return window.close();
  if (m.image) return void direct(m.image);
  if (m.etat) { attente = m.etat; if (!fige) { etat = m.etat; vue = etat.cur ?? vue; if (!etat.direct) frais = false; peindre(); } }
  if (m.liste) { liste = m.liste; if (mode === "grille") { remplir(); marquer(); } }
  if (m.notes) { const n = new Map(m.notes.map((v) => [v.path, v])); liste = liste.map((v) => n.get(v.path) ?? v); m.notes.forEach(noter); }
}).then(() => dire1({ bonjour: true }));
if (!isTauri) window.addEventListener("pagehide", () => void dire1({ ferme: true })); // dans l'application, ecran.rs prévient
// Boutons cachés en plein écran quand la souris ne bouge plus.
let repos = 0; const bouge = () => { document.body.classList.remove("calme"); clearTimeout(repos); repos = window.setTimeout(() => document.body.classList.add("calme"), 2500); };
document.addEventListener("mousemove", bouge); window.addEventListener("resize", () => void isFullscreen().then((on) => document.body.classList.toggle("e2-plein", on)));

demarrerRapports("ecran2");
document.body.classList.add("e2"); document.body.append(haut, scene, bas); peindre();
