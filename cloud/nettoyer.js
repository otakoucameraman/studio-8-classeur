// Deuxième nettoyage des rapports d'erreur, avant GitHub (dépôt public). L'application a déjà enlevé les noms
// (src-tauri/src/rapports/nettoyer.rs, même liste de mots) : ici, tout ce qui ressemble encore à un nom, un chemin,
// une adresse, un numéro ou une clé part aussi.
import MOTS from "./rapports-mots.json" with { type: "json" };

const VOCABULAIRE = new Set(MOTS);
const plat = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const MARQUE = /(\[(?:nom|chemin|fichier|adresse|e-mail|numéro|code)\])/;
const FICHIER = /\S*\.(?:jpe?g|png|gif|webp|hei[cf]|bmp|tiff?|ps[db]|nef|nrw|cr[23]|crw|arw|raf|orf|rw2|dng|pef|raw|mp4|m4v|mov|avi|mkv|mts|mxf|wav|mp3|xmp|cos\w*|pdf|zip|docx?|xlsx?|csv|txt|json|db|tmp|bak)(?![\p{L}\p{N}])\S*/giu;

const ANNONCE = new Set("chez dossier client cliente modele mariage seance shooting album galerie projet disque".split(" "));
const LIENS = new Set("de du des d la le les l et".split(" "));
const CODE = /(?:^|[^\p{L}])(?:reading|setting|execute|on|property|export|named|token|evaluating)\s*$/u;
const connu = (x) => VOCABULAIRE.has(plat(x));

/** Majuscule inconnue, mots collés par « _ », numéro de photo, ou mot qui suit « chez », « dossier »… */
function noms(ligne) {
  let annonce = false;
  return ligne.split(MARQUE).map((m, i) => (i % 2 ? m : m.replace(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_]/gu, (x) => {
    if (!/[\p{L}\p{N}_]/u.test(x)) { annonce &&= " '’-".includes(x); return x; }
    const p = plat(x), lien = LIENS.has(p), suit = annonce && !lien && !VOCABULAIRE.has(p) && p.length > 1 && /\p{L}/u.test(p);
    annonce = (annonce && (lien || suit)) || ANNONCE.has(p);
    const colle = /[^_]_+[^_]/.test(p) && /\p{Ll}/u.test(x) && p.split("_").some((y) => y.length > 1 && /\p{L}/u.test(y) && !VOCABULAIRE.has(y));
    return suit || colle || (/^\p{Lu}./u.test(x) && !VOCABULAIRE.has(p) && !x.startsWith("ERR_")) || /\p{L}.*\d{3,}$/u.test(x) ? "[nom]" : x;
  }))).join("");
}

export function nettoyer(texte) {
  return String(texte).normalize("NFC").slice(0, 3000).split("\n").map((l) => noms(l.replace(/\p{C}/gu, " ")
    .replace(/[«“][^»”]*[»”]?/g, "« [nom] »")
    .replace(/(?<![\p{L}\p{N}])(['‘’])([\p{L}\p{N}].*?)(['‘’])(?![\p{L}\p{N}])/gu, (t, o, x, f, i, l) => (CODE.test(l.slice(0, i)) || x.split(/[^\p{L}\p{N}]+/u).every(connu) ? t : `${o}[nom]${f}`))
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[e-mail]")
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, "[adresse]")
    // Un chemin va jusqu'à « : » ou la fin : il peut contenir des espaces.
    .replace(/(?:\b[a-z]+:\/\/?|\b[a-z]:[\\/]|\\|~\/|(?<![\p{L}\p{N}])\/(?=[\p{L}\p{N}._])).*?(?= ?: |$)/giu, "[chemin]")
    .replace(/[^:]*(?:›|[\p{L}\p{N})\]]\/[\p{L}([]).*?(?= ?: |$)/gu, " [chemin]")
    .replace(FICHIER, "[fichier]")
    .replace(/\b(?:www\.)?(?:[\w-]+\.)+(?:com|net|org|dev|io|fr|ci|app|co|me)\b\S*/gi, "[adresse]")
    .replace(/\+?\d(?:[ .()\u00a0\u202f-]*\d){7,}/g, "[numéro]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[numéro]")
    .replace(/\bsk-\S+|(?=[\w.+/=~-]*\d)(?=[\w.+/=~-]*[a-z])[\w.+/=~-]{12,}/gi, "[code]"))
    .replace(/\[nom\](?:[ '’-]\[nom\])+/g, "[nom]").trim()).filter(Boolean).join("\n");
}
