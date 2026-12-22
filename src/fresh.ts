// L'application se tient à jour toute seule : ce qui change sur le disque (copie en cours, Finder, Capture One)
// apparaît sans rien toucher.
import { api } from "./api";
import { isTyping } from "./ui";

let lastInput = Date.now();
for (const t of ["mousedown", "keydown", "wheel", "touchstart"]) window.addEventListener(t, () => { lastInput = Date.now(); }, { capture: true, passive: true });
let held = false;
window.addEventListener("mousedown", () => { held = true; }, true);
for (const t of ["mouseup", "dragend", "blur"]) window.addEventListener(t, () => { held = false; }, true);

/** Temps écoulé depuis le dernier geste dans l'application (ms). */
export const idleFor = () => Date.now() - lastInput;
/** Une fenêtre ou un menu est ouvert, ou un geste est en cours : on n'interrompt pas. */
export const occupied = () => {
  if (held || document.querySelector(".backdrop, .ctx")) return true;
  const t = document.activeElement as HTMLInputElement | null;
  // Un texte commencé n'est jamais effacé ; le curseur oublié dans la recherche ne bloque pas tout.
  return isTyping(t) && (idleFor() < 20_000 || (!!t!.value && !t!.classList.contains("search")));
};

export type Watched = { path: string; deep: boolean; refresh: () => Promise<void> };

/** Surveille le dossier affiché. `current` dit lequel (null : rien à surveiller en ce moment). */
export function keepFresh(current: () => Watched | null, every = 4000) {
  let key = "", known: string | null = null, seen: string | null = null, at = 0, asked = 0, running = false;
  setInterval(async () => {
    const w = current();
    if (!w || running) return;
    const k = w.path + "|" + w.deep;
    if (k !== key) { key = k; known = seen = null; asked = 0; }
    // Avec les sous-dossiers, la lecture est plus longue : quatre fois moins souvent.
    if (w.deep && Date.now() - asked < every * 4 - 100) return;
    running = true;
    try {
      asked = Date.now();
      const s = await api.folderStamp(w.path, w.deep).catch(() => null);
      const now = current();
      if (s === null || !now || now.path + "|" + now.deep !== key) return;
      const steady = s === seen;
      seen = s;
      if (known === null) { known = s; at = Date.now(); return; }
      if (s === known || occupied() || idleFor() < 1500) return;
      // Pendant une longue copie le dossier change sans arrêt : une actualisation toutes les 15 s suffit.
      if (!steady && Date.now() - at < 15_000) return;
      known = s; at = Date.now();
      await now.refresh();
    } finally { running = false; }
  }, every);
}
