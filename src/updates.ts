// Mises à jour automatiques : au démarrage puis toutes les 6 heures, Studio 8 Sélection
// regarde s'il existe une version plus récente (signée) et propose de l'installer.
import { isTauri } from "./api";
import { h, modal, progressBar, toast } from "./ui";

/** Renvoie vrai si un travail en cours (copie, shooting) interdit de redémarrer. */
let busy: () => boolean = () => false;
export function setBusyCheck(f: () => boolean) { busy = f; }

let shown = false;

export async function appVersion(): Promise<string> {
  if (!isTauri) return "démo";
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

export async function checkForUpdate(manual = false): Promise<void> {
  if (!isTauri) { if (manual) toast("Mises à jour : disponible dans l'application installée"); return; }
  if (shown) return;
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const up = await check();
    if (!up) { if (manual) toast("Studio 8 Sélection est à jour (" + (await appVersion()) + ")", "ok"); return; }
    shown = true;
    const m = modal(`Nouvelle version de Studio 8 Sélection : ${up.version}`, { onClose: () => { shown = false; } });
    const prog = progressBar();
    m.body.append(
      h("p", `Vous avez la version ${up.currentVersion}. La mise à jour se télécharge et s'installe toute seule, puis Studio 8 Sélection redémarre.`),
      up.body ? h("p.small.muted", up.body) : null,
    );
    const later = h("button", { onclick: () => m.close() }, "Plus tard");
    const go = h("button.primary", { onclick: async () => {
      if (busy()) { toast("Une copie ou un shooting est en cours : installez la mise à jour une fois terminé.", "err", 7000); return; }
      (go as HTMLButtonElement).disabled = true; (later as HTMLButtonElement).disabled = true;
      m.body.append(prog.el);
      let total = 0, done = 0;
      try {
        await up.downloadAndInstall((ev) => {
          if (ev.event === "Started") total = ev.data.contentLength ?? 0;
          else if (ev.event === "Progress") { done += ev.data.chunkLength; prog.set(done, total || done, "Téléchargement…"); }
          else if (ev.event === "Finished") prog.set(1, 1, "Installation…");
        });
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      } catch (e) {
        toast("Échec de la mise à jour : " + e, "err", 9000);
        (go as HTMLButtonElement).disabled = false; (later as HTMLButtonElement).disabled = false;
      }
    } }, "Mettre à jour maintenant");
    m.foot.append(later, go);
  } catch (e) {
    // Hors connexion, ou version en cours de publication : on réessaiera plus tard.
    // Version en ligne pas encore prête pour cet ordinateur (fabrication en cours) : rien d'anormal.
    if (manual && /platforms|fallback/i.test(String(e))) toast("Une nouvelle version est en cours de publication pour votre ordinateur. Réessayez dans une demi-heure.", "info", 8000);
    else if (manual) toast("Impossible de vérifier les mises à jour : " + e, "err", 7000);
  }
}

export function startUpdateChecks() {
  setTimeout(() => checkForUpdate(false), 8000);
  setInterval(() => checkForUpdate(false), 6 * 3600_000);
}
