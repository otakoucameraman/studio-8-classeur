// Une fenêtre de travail qui se met en arrière-plan : pendant que Claude analyse, classe ou range,
// la fermer la réduit en une petite carte (en bas à droite). On continue à utiliser l'application,
// puis « Ouvrir » la ramène telle quelle. Rien ne s'arrête quand on la réduit.
import { notify } from "./api";
import { ensureDock } from "./jobs";
import { h, ModalHandle, progressBar, settings } from "./ui";

/** Travaux de Claude en cours (l'application ne redémarre pas pour une mise à jour pendant ce temps). */
let running = 0;
export const claudeWorking = () => running > 0;

export interface Background {
  readonly busy: boolean;
  /** Un travail commence. `stop` : bouton pour l'arrêter depuis la carte. */
  start(text: string, stop?: { label: string; run: () => void }): void;
  progress(done: number, total: number, name?: string): void;
  /** Le travail est fini, ou attend le photographe : `text` le dit sur la carte. */
  end(text: string, failed?: boolean): void;
  hide(): void;
  show(): void;
  /** Bouton « Continuer en arrière-plan ». */
  button(): HTMLElement;
}

export function background(m: ModalHandle, title: string): Background {
  let busy = false, hidden = false;
  let card: HTMLElement | null = null;
  let stop: { label: string; run: () => void } | undefined;
  let text = "", failed = false;
  let last: [number, number, string?] | null = null;
  const state = h("div.small.muted");
  let prog = progressBar();

  const paint = () => {
    if (!card) return;
    card.classList.toggle("ok", !busy && !failed);
    card.classList.toggle("err", !busy && failed);
    state.textContent = busy ? text : (failed ? "✗ " : "✓ ") + text;
    prog = progressBar();
    if (last) prog.set(...last);
    const stopBtn = busy && stop ? h("button.mini", { onclick: () => { stopBtn!.setAttribute("disabled", ""); stop!.run(); } }, stop.label) : null;
    card.replaceChildren(
      h("div.row", h("strong.grow", title)), state,
      ...(busy && last ? [prog.el] : []),
      h("div.row", h("div.grow"), ...(stopBtn ? [stopBtn] : []), h("button.mini" + (busy ? "" : ".primary"), { onclick: () => bg.show() }, busy ? "Afficher" : "Ouvrir")));
  };

  // ✕, Échap, clic à côté : pendant un travail, la fenêtre se réduit au lieu de se fermer.
  m.beforeClose = () => {
    if (busy) { bg.hide(); return false; }
    card?.remove(); card = null;
    return true;
  };

  const bg: Background = {
    get busy() { return busy; },
    start(t, s) {
      if (!busy) running++;
      busy = true; failed = false; text = t; stop = s; last = null;
      paint();
    },
    progress(done, total, name) {
      if (!busy) return;
      const first = !last;
      last = [done, total, name];
      if (first) paint(); else if (card) prog.set(done, total, name);
    },
    end(t, bad = false) {
      if (busy) running--;
      busy = false; failed = bad; text = t; stop = undefined; last = null;
      if (!hidden) return;
      paint();
      // L'application est derrière une autre fenêtre : un avertissement du système.
      if (settings.notify && !document.hasFocus()) void notify(title, t);
    },
    hide() {
      if (hidden) return;
      hidden = true;
      m.hide();
      card = h("div.job.bg-job");
      ensureDock().append(card);
      paint();
    },
    show() {
      if (!hidden) return;
      hidden = false;
      card?.remove(); card = null;
      m.show();
    },
    button: () => h("button", { title: "La fenêtre se réduit en bas à droite ; le travail continue", onclick: () => bg.hide() }, "Continuer en arrière-plan"),
  };
  return bg;
}
