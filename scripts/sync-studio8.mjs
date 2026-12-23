// Copie Studio 8 (pellicules, tirages, objectifs, montage) dans l'onglet « Looks ».
// node scripts/sync-studio8.mjs <dossier du dépôt studio-8-vision-app>
// Le fichier d'origine n'est jamais modifié ; on ne change ici que ce qui dépend de l'application qui l'affiche.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const src = process.argv[2];
if (!src) throw new Error("Indiquez le dossier de studio-8-vision-app.");
// Depuis décembre 2026, public/studio8/index.html est retravaillé ici (grain, halation…) : le recopier
// effacerait ce travail. Ne relancer qu'en connaissance de cause, avec « --ecraser ».
if (!process.argv.includes("--ecraser"))
  throw new Error("public/studio8/index.html est maintenant modifié dans ce dépôt. Ajoutez --ecraser pour le remplacer quand même.");
let t = readFileSync(join(src, "index.html"), "utf8");
const swap = (what, from, to) => {
  const n = t.split(from).length - 1;
  if (n !== 1) throw new Error(`${what} : trouvé ${n} fois au lieu d'une. Studio 8 a changé, adaptez ce script.`);
  t = t.replace(from, () => to);
};
// Le pont est posé avant tout le reste (voir src/looks.ts).
swap("début de page", '<meta charset="utf-8">', '<meta charset="utf-8">\n<script>try{parent.__s8pont&&parent.__s8pont(window)}catch(e){console.error(e)}</script>');
swap("manifeste", '<link rel="manifest" href="manifest.webmanifest">\n', "");
swap("icône 1", '<link rel="apple-touch-icon" href="icon-180.png">\n', "");
swap("icône 2", '<link rel="icon" type="image/png" href="icon-192.png">\n', "");
// Les vidéos sont lues par l'application, pas par des adresses file://.
swap("adresse des vidéos", "const fileUrl=p=>/^[A-Za-z]:", "const fileUrl=p=>window.s8Media?window.s8Media(p):/^[A-Za-z]:");
for (const need of ["function s8Open(", "function deskAddPaths(", "function rtReady(", "let DESK=null", 'id="fOpen"', 'id="brand"'])
  if (!t.includes(need)) throw new Error(`« ${need} » introuvable : Studio 8 a changé, adaptez ce script et src/looks.ts.`);
const out = new URL("../public/studio8/", import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL("index.html", out), t);
console.log("Studio 8, version", JSON.parse(readFileSync(join(src, "version.json"), "utf8")).v, ":", (t.length / 1000).toFixed(0), "ko");
