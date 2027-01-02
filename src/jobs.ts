// Tâches en cours (copies, imports, exports, archivage…) : plusieurs peuvent tourner en même
// temps ; chacune a sa carte et sa barre dans le panneau en bas à droite.
import { api, listen } from "./api";
import { signaler } from "./rapports";
import { son } from "./sons";
import { confirmBox, h, plural, progressBar } from "./ui";

/** `octets` : une sauvegarde (sauvegarde.rs) compte en octets et dit son étape. */
export type Prog = { done: number; total: number; name?: string; job?: string; octets?: boolean; step?: string; files?: number; totalFiles?: number };
export const ETAPES: Record<string, string> = { regarde: "je compare les disques", verifie: "je vérifie des fichiers", range: "je remets à leur nouvelle place", copie: "je copie" };
const cards = new Map<string, (p: Prog) => void>();
let dock: HTMLElement | null = null;
let listening: Promise<unknown> | null = null;
export let runningJobs = 0;

export function ensureDock(): HTMLElement {
  if (!dock) { dock = h("div.jobs-dock"); document.body.append(dock); }
  if (!listening) listening = listen<Prog>("copy-progress", (p) => { if (p.job) cards.get(p.job)?.(p); });
  return dock;
}

export const fmtLeft = (s: number) => (s >= 3600 ? `≈ ${Math.floor(s / 3600)} h ${Math.ceil((s % 3600) / 60)} min` : s >= 60 ? `≈ ${Math.ceil(s / 60)} min` : `≈ ${Math.max(1, Math.ceil(s))} s`);

/** Lance une tâche longue et affiche sa progression. `fn` reçoit l'identifiant à passer au moteur.
 *  `quiet` : sans carte (la fenêtre qui l'a lancée montre déjà l'avancement). */
export async function runJob<T>(title: string, fn: (job: string) => Promise<T>, summary?: (r: T) => string, quiet = false, stop?: { label: string; run: (job: string) => void }): Promise<T> {
  const d = ensureDock();
  await listening;
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const prog = progressBar();
  const state = h("span.small.muted", "démarrage…");
  const card = h("div.job", h("div.row", h("strong.grow", title), state), prog.el);
  const arret = stop ? h("button.mini", { onclick: () => { arret!.setAttribute("disabled", ""); stop.run(id); } }, stop.label) : null;
  if (arret) card.append(h("div.row", h("div.grow"), arret));
  if (!quiet) d.append(card);
  runningJobs++;
  let t0 = Date.now(), etape = "";
  cards.set(id, (p) => {
    // Chaque étape a sa vitesse : le temps restant repart de zéro.
    if (p.step && p.step !== etape) { etape = p.step; t0 = Date.now(); state.textContent = ETAPES[etape] ?? ""; }
    prog.set(p.done, p.total, p.name, p.octets);
    if (p.done > 0 && p.total > p.done) state.textContent = fmtLeft(((Date.now() - t0) / p.done) * (p.total - p.done) / 1000) + " restant";
  });
  const close = h("button.mini", { title: "Fermer", onclick: () => card.remove() }, "✕");
  try {
    const r = await fn(id);
    card.classList.add("ok");
    state.textContent = (r as { paused?: boolean } | null)?.paused ? "en pause" : "✓ terminé"; if (!quiet) son("fini");
    if (summary) prog.el.replaceWith(h("div.small", summary(r)));
    card.querySelector(".row")!.append(close);
    setTimeout(() => card.remove(), 12000);
    return r;
  } catch (e) {
    card.classList.add("err");
    state.textContent = "✗ échec"; signaler("tache", e);
    prog.el.replaceWith(h("div.small", String(e)));
    card.querySelector(".row")!.append(close);
    throw e;
  } finally {
    arret?.parentElement?.remove();
    cards.delete(id);
    runningJobs--;
  }
}

/** Met à la corbeille, avec une carte de progression dès qu'il y en a beaucoup. */
export const binFiles = (paths: string[]) => runJob(`Mise à la corbeille de ${plural(paths.length, "élément")}`, (job) => api.trashFiles(paths, job), (n) => `${plural(n, "fichier")} à la corbeille`, paths.length < 20);

/** Efface pour de bon fichiers et dossiers (déjà confirmé à l'écran). `big` : un dossier, on montre l'avancement. */
export const wipeFiles = (paths: string[], big = false) => runJob(`Suppression de ${plural(paths.length, "élément")}`, (job) => api.trashFiles(paths, job, true), () => "Supprimé pour de bon", !big && paths.length < 20);

/** Dossiers où l'on a mis des choses de côté (« Faire de la place », doublons) : ailleurs, on rappelle qu'elles y sont encore. */
export const cotes = (): string[] => JSON.parse(localStorage.getItem("s8.cotes") ?? "[]") as string[];
export function noteCote(root: string, files: number) {
  const l = cotes().filter((r) => r !== root); if (files) l.push(root);
  localStorage.setItem("s8.cotes", JSON.stringify(l));
}

/** La corbeille peut refuser (Windows : trop gros, ou disque sans corbeille) : on propose d'effacer pour de bon ce qui reste.
 *  Rend vrai si c'est parti sans corbeille ; l'erreur d'origine si l'utilisateur ne veut pas. */
export async function orWipe(paths: string[], bin: () => Promise<unknown>, big = false): Promise<boolean> {
  try { await bin(); return false; } catch (e) {
    // Occupé pour l'instant : réessayer plus tard suffit, rien à effacer pour de bon.
    if (/en cours de rangement|ouvert dans|introuvable|débranch/i.test(String(e))) throw e;
    if (!(await confirmBox("La corbeille a refusé", `Raison : ${String(e)}. Voulez-vous supprimer pour de bon ce qui reste ? Vous ne pourrez plus le récupérer.`, "Supprimer pour de bon", true))) throw e;
    await wipeFiles(paths, big);
    return true;
  }
}
