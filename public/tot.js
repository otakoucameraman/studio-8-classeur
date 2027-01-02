// Chargé avant tout le reste, en vieux JavaScript : si l'application elle-même ne se charge pas (fenêtre blanche),
// c'est lui qui le dit au moteur. Sinon src/rapports.ts prend la suite et reçoit ce qu'il a gardé.
(function () {
  var t = (window.__tot = { l: [], pris: false });
  function garder(e) { if (!t.pris && t.l.length < 5) t.l.push(e); }
  window.addEventListener("error", function (e) {
    var s = e.target && e.target.tagName === "SCRIPT";
    if (s || e.error || e.message) garder(s ? "script non chargé" : e.error || e.message);
  }, true);
  window.addEventListener("unhandledrejection", function (e) { garder(e.reason); });
  setTimeout(function () {
    var m = window.__TAURI_INTERNALS__;
    if (t.pris || !m) return;
    t.l.forEach(function (e) {
      var texte = e && e.message ? (e.name || "Error") + ": " + e.message : String(e);
      m.invoke("rapport_ajouter", { kind: "js", message: texte.slice(0, 4000), stack: String((e && e.stack) || "").slice(0, 20000), cmd: "", ecran: "demarrage" }).catch(function () {});
    });
  }, 15000);
})();
