// Essais du tri des erreurs de l'écran : node scripts/essais-rapports-tri.mjs
import assert from "node:assert/strict";
import { aTaire, echecsPartiels } from "../src/rapports-tri.ts";

// Arrêté exprès : rien à signaler.
for (const m of ["arrêté", "Error: Arrêté.", "Analyse arrêtée.", "Error: Analyse annulée", "Questions arrêtées.", "Échec de la copie : arrêté", "a.jpg (arrêté avant la fin)", "Demande arrêtée : rien n'a changé.", "", "AbortError: play()"]) assert.ok(aTaire(m), m);
// Une cause suit : vraie panne.
for (const m of ["Shooting arrêté : l'appareil s'est déconnecté", "Suppression arrêtée : accès refusé (os error 5)", "Analyse arrêtée : Error: fichier tronqué", "Le shooting s'est arrêté.", "Annulation incomplète : disque absent", "Le rangement s'est arrêté : disque plein"]) assert.ok(!aTaire(m), m);

assert.deepEqual(echecsPartiels("copy_files", { copied: 195, failed: [["awa.jpg", "Accès refusé"], ["b", "x"]] }), { n: 2, raison: "Accès refusé" });
assert.deepEqual(echecsPartiels("rotate_files", [["awa.jpg", "lecture seule"]]), { n: 1, raison: "lecture seule" });
assert.deepEqual(echecsPartiels("add_to_selection", { failed: ["awa.jpg : non"] }), { n: 1, raison: "" });
for (const r of [null, "x", [["a", "b"]], { failed: [] }, { failed: 3 }, { failed: [["a", "arrêté avant la fin"]] }]) assert.equal(echecsPartiels("move_files", r), null);
console.log("tri des erreurs : tout est bon");
