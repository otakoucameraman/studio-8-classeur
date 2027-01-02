// Rapports d'erreur : attraper ce qui casse, dans les deux fenêtres, et le confier au moteur (rapports.rs), qui enlève
// les noms et les chemins avant d'écrire quoi que ce soit. La fenêtre et le réglage sont dans rapports-vue.ts.
import { call } from "./api";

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

/** Ne lance jamais d'erreur : elle reviendrait ici. */
export function signaler(kind: Sorte, erreur: unknown) {
  try {
    const e = erreur as { name?: string; message?: string; stack?: string } | null, message = String(e?.message ? `${e.name ?? "Error"}: ${e.message}` : erreur).slice(0, 4000);
    // Travail arrêté exprès, lecture vidéo coupée par la suivante, avertissement sans effet du navigateur.
    if (!message.trim() || /arrêté|annulé|ResizeObserver loop|^Script error|^AbortError|^NotAllowedError/i.test(message)) return;
    const du = echec && Date.now() - echec.at < 10_000 && echec.texte && message.includes(echec.texte) ? echec : null;
    // Un travail échoué montre souvent le même message en rouge juste après : un seul rapport.
    const cle = du ? du.cmd + du.texte : message, avant = vus.get(cle) ?? 0;
    if (Date.now() - avant < 10_000 || total > 300) return;
    if (vus.size > 100) vus.clear();
    vus.set(cle, Date.now()); total++;
    void call("rapport_ajouter", { kind, message, stack: String(e?.stack ?? "").slice(0, 20_000), cmd: du?.cmd ?? "", ecran }).catch(() => {});
  } catch { /* rien à faire de plus */ }
}

/** Erreurs d'une page : la nôtre, ou celle de Looks dans son cadre. */
export function ecouter(w: Window) {
  w.addEventListener("error", (e) => { if (e.error || e.message) signaler("js", e.error ?? e.message); });
  w.addEventListener("unhandledrejection", (e) => signaler("js", e.reason));
}

/** Écran figé : un fil à part envoie un signal par seconde. S'ils arrivent en retard et en paquet, la page était bloquée ;
 *  un ordinateur en veille arrête aussi ce fil, et ne compte donc pas. */
function veiller() {
  const fil = new Worker(URL.createObjectURL(new Blob(["setInterval(()=>postMessage(Date.now()),1000)"], { type: "text/javascript" })));
  let retard = 0;
  fil.onmessage = (e: MessageEvent<number>) => {
    if (Date.now() - e.data > 1500) { retard++; return; }
    if (retard >= 9 && document.visibilityState === "visible") signaler("blocage", "écran figé plus de 10 secondes");
    retard = 0;
  };
}

export function demarrerRapports(nom: string) {
  ecran = nom;
  ecouter(window);
  try { veiller(); } catch { /* sans ce fil, le reste marche */ }
}
