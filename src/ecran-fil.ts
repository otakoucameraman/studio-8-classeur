// Ce que se disent la fenêtre principale et la deuxième (ecrans.ts et ecran2.ts).
import { isTauri, type Entry } from "./api";

export type Vue = Pick<Entry, "path" | "name" | "kind" | "mtime" | "rating" | "label">;
/** « direct » : l'image dessinée par Looks, par le montage ou par la visée, envoyée au fur et à mesure. */
export interface Etat { cur: Vue | null; sel: Vue[]; direct: boolean; montage: boolean }
/** Vers la deuxième fenêtre. `notes` : seulement les photos dont la note ou la couleur a changé. */
export interface Vers2 { etat?: Etat; liste?: Vue[]; notes?: Vue[]; image?: true | Blob; fin?: true }
/** Vers la fenêtre principale. */
export interface Vers1 { bonjour?: true; aller?: string; note?: number; couleur?: Vue["label"]; vu?: true; son?: true; ferme?: true }

// Dans un navigateur (essais), les deux pages se parlent directement.
const canal = isTauri ? null : new BroadcastChannel("ecran");
const noyau = () => import("@tauri-apps/api/core");

const dire = async (nom: string, m: object) => { if (canal) canal.postMessage([nom, m]); else await (await import("@tauri-apps/api/event")).emit(nom, m); };
export const dire2 = (m: Vers2) => dire("ecran-2", m);
export const dire1 = (m: Vers1) => dire("ecran-1", m);
const entendre = async <T>(nom: string, f: (m: T) => void) => {
  if (canal) canal.addEventListener("message", (e) => { if (e.data[0] === nom) f(e.data[1]); });
  else await (await import("@tauri-apps/api/event")).listen<T>(nom, (e) => f(e.payload));
};
export const entendre2 = (f: (m: Vers2) => void) => entendre("ecran-2", f);
export const entendre1 = (f: (m: Vers1) => void) => entendre("ecran-1", f);

export async function poserImage(b: Blob) {
  if (canal) return dire2({ image: b });
  await (await noyau()).invoke("ecran_image", new Uint8Array(await b.arrayBuffer()));
}
export const lireImage = async (m: true | Blob) => (m === true ? new Blob([await (await noyau()).invoke<ArrayBuffer>("ecran_lire")], { type: "image/jpeg" }) : m);

/** Vrai si la deuxième fenêtre est ouverte. `siAutre` : ne l'ouvrir que s'il y a un autre écran. */
export async function ouvrir(siAutre: boolean): Promise<boolean> {
  if (!canal) return (await noyau()).invoke<boolean>("ecran_ouvrir", { siAutre });
  return !siAutre && !!window.open("/ecran2.html", "ecran2", "popup,width=1100,height=740");
}
export async function fermer() { if (canal) await dire2({ fin: true }); else await (await noyau()).invoke("ecran_fermer"); }
