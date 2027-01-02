// Mises à jour toutes seules : au démarrage, puis toutes les 20 minutes et au retour dans l'application,
// Sixtine Studio 8 cherche une version plus récente (signée), la télécharge en arrière-plan, puis
// s'installe et redémarre dès que personne ne s'en sert. Le bouton du haut fait la même chose tout de suite.
import type { Update } from "@tauri-apps/plugin-updater";
import { api, isTauri, pendingCalls, setAutostart } from "./api";
import { idleFor, occupied } from "./fresh";
import { h, modal, progressBar, settings, toast } from "./ui";

/** Renvoie vrai si un travail en cours (copie, shooting) interdit de redémarrer. */
let busy: () => boolean = () => false;
export function setBusyCheck(f: () => boolean) { busy = f; }
/** Onglet ouvert, pour y revenir après le redémarrage. */
let tabNow: () => string = () => "projets";
export function setTabCheck(f: () => string) { tabNow = f; }

/** Sans un geste dans l'application pendant ce temps, elle peut redémarrer. */
const CALM = 2 * 60_000;
/** Plus long quand on travaille dans un autre logiciel : le redémarrage fait passer la fenêtre devant. */
const CALM_AWAY = 6 * 60_000;
let ready: Update | null = null;
let loading = false, installing = false, asked = 0;
let button: HTMLElement | null = null;

export async function appVersion(): Promise<string> {
  if (!isTauri) return "démo";
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

/** Bouton de version, en haut : il dit aussi où en est la mise à jour. */
export function updateButton(): HTMLElement {
  button = h("button.small.update-btn.av", { "data-g": "L'application", "data-nom": "Vérifier les mises à jour",  title: "Les mises à jour se font toutes seules. Cliquez pour vérifier maintenant.", onclick: () => checkForUpdate(true) }, "⟳ Mise à jour");
  appVersion().then((v) => { if (!ready && !loading) button!.textContent = `⟳ v${v}`; }, () => {});
  return button;
}

async function find(): Promise<Update | null> {
  const { check } = await import("@tauri-apps/plugin-updater");
  return check();
}

async function install(up: Update) {
  installing = true;
  try {
    // Retenu avant : si l'installation ne prend pas, on ne redémarre pas en boucle.
    settings.resume = { tab: tabNow(), version: up.version };
    await api.saveSettings(settings);
    await api.rapportArretVoulu(true).catch(() => {});
    await up.install();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) { installing = false; ready = null; void api.rapportArretVoulu(false).catch(() => {}); throw e; }
}

/** Téléchargée : elle s'installera au premier moment calme. */
function markReady(up: Update) {
  ready = up;
  if (button) { button.textContent = `⟳ v${up.version} prête`; button.classList.add("ready"); button.title = "Elle s'installe toute seule dès que vous n'utilisez plus l'application pendant 2 minutes. Cliquez pour l'installer maintenant."; }
}

/** Cherche et télécharge sans rien demander. */
async function fetchQuietly() {
  if (!isTauri || ready || loading || installing || Date.now() - asked < 15 * 60_000) return;
  asked = Date.now();
  try {
    const up = await find();
    // Déjà essayée sans succès : on ne recommence pas toute seule, le bouton reste là.
    if (!up || settings.resume?.version === up.version) return;
    loading = true;
    if (button) button.textContent = `⟳ v${up.version} arrive…`;
    await up.download();
    markReady(up);
  } catch { /* hors connexion, ou version pas encore prête pour cet ordinateur : on réessaiera */
    if (button) appVersion().then((v) => { button!.textContent = `⟳ v${v}`; }, () => {});
  } finally { loading = false; }
}

/** Un message commencé pour Claude ne doit pas se perdre. */
const drafting = () => [...document.querySelectorAll<HTMLTextAreaElement>("textarea.as-input")].some((t) => t.value.trim());

async function installWhenCalm() {
  if (!ready || installing || busy() || pendingCalls > 0 || occupied() || drafting() || idleFor() < (document.hasFocus() ? CALM : CALM_AWAY)) return;
  await install(ready).catch((e) => toast("La mise à jour n'a pas pu s'installer : " + e, "err", 9000));
}

let shown = false;
export async function checkForUpdate(manual = false): Promise<void> {
  if (!isTauri) { if (manual) toast("Mises à jour : disponible dans l'application installée"); return; }
  if (shown || installing) return;
  try {
    const up = ready ?? await find();
    if (!up) { if (manual) toast("Sixtine Studio 8 est à jour (" + (await appVersion()) + ")", "ok"); return; }
    shown = true;
    const m = modal(`Nouvelle version de Sixtine Studio 8 : ${up.version}`, { onClose: () => { shown = false; } });
    const prog = progressBar();
    m.body.append(
      h("p", `Vous avez la version ${up.currentVersion}. La mise à jour se télécharge et s'installe toute seule, puis Sixtine Studio 8 redémarre.`),
      up.body ? h("p.small.muted", up.body) : null,
    );
    const later = h("button", { onclick: () => m.close() }, "Plus tard");
    const go = h("button.primary", { onclick: async () => {
      if (busy() || pendingCalls > 0) { toast("Une copie, un envoi en ligne ou un shooting est en cours : installez la mise à jour une fois terminé.", "err", 7000); return; }
      (go as HTMLButtonElement).disabled = true; (later as HTMLButtonElement).disabled = true;
      m.body.append(prog.el);
      let total = 0, done = 0;
      try {
        if (up !== ready) await up.download((ev) => {
          if (ev.event === "Started") total = ev.data.contentLength ?? 0;
          else if (ev.event === "Progress") { done += ev.data.chunkLength; prog.set(done, total || done, "Téléchargement…"); }
        });
        markReady(up);
        // Une copie ou un envoi a pu commencer pendant le téléchargement.
        if (busy() || pendingCalls > 0) { toast("Mise à jour prête : elle s'installera dès que le travail en cours sera fini.", "ok", 7000); m.close(); return; }
        prog.set(1, 1, "Installation…");
        await install(up);
      } catch (e) {
        // Lancée depuis le DMG ou Téléchargements, macOS fait tourner l'application depuis une copie verrouillée : elle ne peut pas se remplacer.
        const locked = /AppTranslocation|Read-only file system|os error 30/i.test(String(e));
        toast(locked ? "Mise à jour impossible ici : quittez Sixtine Studio 8, glissez-la dans le dossier Applications, puis rouvrez-la depuis ce dossier." : "Échec de la mise à jour : " + e, "err", locked ? 20000 : 9000);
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

/** Juste après une mise à jour : l'annonce, et rend l'onglet où l'on était. */
export async function afterUpdate(): Promise<string | null> {
  const name = "Sixtine Studio 8";
  if (isTauri && settings.autostart && settings.autostartName !== name)
    await setAutostart(true).then(() => { settings.autostartName = name; return api.saveSettings(settings); }).catch(() => {});
  const r = settings.resume;
  if (!r || !isTauri || (await appVersion()) !== r.version) return null;
  settings.resume = null;
  await api.saveSettings(settings).catch(() => {});
  toast(`Sixtine Studio 8 s'est mis à jour : version ${r.version}`, "ok", 8000);
  return r.tab;
}

export function startUpdateChecks() {
  setTimeout(fetchQuietly, 8000);
  setInterval(fetchQuietly, 20 * 60_000);
  window.addEventListener("focus", () => void fetchQuietly());
  setInterval(() => void installWhenCalm(), 15_000);
}
