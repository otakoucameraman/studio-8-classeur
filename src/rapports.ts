// Rapports d'erreur : attraper ce qui casse, dans les deux fenêtres, et le confier au moteur (rapports.rs), qui enlève
// les noms et les chemins avant d'écrire quoi que ce soit. La fenêtre et le réglage sont dans rapports-vue.ts.
import { call } from "./api";
import { aTaire, echecsPartiels } from "./rapports-tri";

export type Sorte = "js" | "alerte" | "tache" | "blocage";
let ecran = "";
let echec: { cmd: string; texte: string; at: number } | null = null;
/** Mêmes textes vus il y a peu, et nombre total : une erreur en boucle ne doit pas ralentir l'application. */
const vus = new Map<string, number>();
let total = 0;

/** Une commande du moteur a refusé : si son message s'affiche en rouge, on saura laquelle. */
export function noterEchec(cmd: string, e: unknown) {
  if (!cmd.startsWith("rapport")) echec = { cmd, texte: String(e), at: Date.now() };
}

export function noterEcran(nom: string) {
  ecran = nom;
  void call("rapport_ecran", { ecran: nom }).catch(() => {});
}

/** Copie, export, envoi ou rotation faits en partie : sans ce rapport, seule une phrase rouge le dirait, sans la commande. */
export function noterResultat(cmd: string, r: unknown) {
  const e = echecsPartiels(cmd, r);
  if (!e) return;
  if (e.raison) noterEchec(cmd, e.raison);
  signaler("tache", `${e.n} en échec${e.raison ? " : " + e.raison : ""}`, cmd);
}

/** Ne lance jamais d'erreur : elle reviendrait ici. */
export function signaler(kind: Sorte, erreur: unknown, cmd = "") {
  try {
    const e = erreur as { name?: string; message?: string; stack?: string } | null, message = String(e?.message ? `${e.name ?? "Error"}: ${e.message}` : erreur).slice(0, 4000);
    if (aTaire(message)) return;
    const du = echec && Date.now() - echec.at < 10_000 && echec.texte && message.includes(echec.texte) ? echec : null;
    // Un travail échoué montre souvent le même message en rouge juste après : un seul rapport.
    const cle = du ? du.cmd + du.texte : message, avant = vus.get(cle) ?? 0;
    if (Date.now() - avant < 10_000 || total > 300) return;
    if (vus.size > 100) vus.clear();
    vus.set(cle, Date.now()); total++;
    void call("rapport_ajouter", { kind, message, stack: String(e?.stack ?? "").slice(0, 20_000), cmd: du?.cmd ?? cmd, ecran }).catch(() => {});
  } catch { /* rien à faire de plus */ }
}

/** Erreurs d'une page : la nôtre, ou celle de Looks dans son cadre. */
export function ecouter(w: Window) {
  w.addEventListener("error", (e) => { if (e.error || e.message) signaler("js", e.error ?? e.message); });
  w.addEventListener("unhandledrejection", (e) => signaler("js", e.reason));
}

type Tot = { l: unknown[]; pris: boolean };
type Moteur = { invoke(c: string): Promise<unknown> };

/** Un fil à part donne l'heure chaque seconde. Fenêtre principale : il fait dire au moteur que la page vit, et c'est le
 *  moteur qui remarque le silence (une page figée pour de bon ne peut plus rien dire). Deuxième écran : si ces signaux
 *  arrivent en retard et en paquet, la page était bloquée ; en veille, ce fil s'arrête aussi. */
function veiller() {
  const fil = new Worker(URL.createObjectURL(new Blob(["setInterval(()=>postMessage(Date.now()),1000)"], { type: "text/javascript" })));
  const moteur = (window as { __TAURI_INTERNALS__?: Moteur }).__TAURI_INTERNALS__, principal = ecran === "principal";
  let retard = 0, n = 0;
  fil.onmessage = (e: MessageEvent<number>) => {
    if (principal) { if (n++ % 3 === 0) moteur?.invoke("rapport_vivant").catch(() => {}); return; }
    if (Date.now() - e.data > 1500) { retard++; return; }
    if (retard >= 9 && document.visibilityState === "visible") signaler("blocage", "écran figé plus de 10 secondes");
    retard = 0;
  };
}

export function demarrerRapports(nom: string) {
  ecran = nom;
  // Erreurs d'avant ce module, gardées par public/tot.js.
  const tot = (window as { __tot?: Tot }).__tot;
  if (tot) { tot.pris = true; tot.l.splice(0).forEach((e) => signaler("js", e)); }
  ecouter(window);
  try { veiller(); } catch { /* sans ce fil, le reste marche */ }
}
