/** Retouche IA : les modèles d'image de Google (« Nano Banana ») et leur prix par image rendue.
 *  Prix relevés sur la page officielle des tarifs de Google le 23 décembre 2026 (formule payante,
 *  il n'y a pas de formule gratuite pour ces modèles). À revoir si Google change ses tarifs. */

export interface IaModel {
  id: string;
  name: string;
  /** Taille de sortie -> prix en dollars d'une image rendue. */
  sizes: Record<string, number>;
  /** Sait ne toucher qu'une zone peinte (masque strict). */
  mask: boolean;
  note: string;
}

export const IA_MODELS: IaModel[] = [
  { id: "gemini-nano-banana-3", name: "Nano Banana 3 (le plus récent)", sizes: { "1K": 0.0336, "2K": 0.0504, "4K": 0.113, "8K": 0.3402 }, mask: true,
    note: "Le seul qui retouche une zone précise sans toucher au reste, et le seul qui monte à 8K." },
  { id: "gemini-nano-banana-2.1", name: "Nano Banana 2.1", sizes: { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 }, mask: false, note: "Même prix que le 3, sans la zone précise ni le 8K." },
  { id: "gemini-3-pro-image", name: "Nano Banana Pro", sizes: { "1K": 0.134, "2K": 0.134, "4K": 0.24 }, mask: false, note: "Le plus soigné pour les mises en scène complètes, mais le plus cher." },
  { id: "gemini-3.1-flash-image", name: "Nano Banana 2", sizes: { "0.5K": 0.045, "1K": 0.067, "2K": 0.101, "4K": 0.151 }, mask: false, note: "Rapide." },
  { id: "gemini-3.1-flash-lite-image", name: "Nano Banana 2 Lite", sizes: { "1K": 0.0336 }, mask: false, note: "Le plus rapide ; 1K seulement." },
  { id: "gemini-2.5-flash-image", name: "Nano Banana (le premier)", sizes: { "1K": 0.039 }, mask: false, note: "Ancien modèle : Google l'arrête le 15 mars 2027." },
];

export interface IaSettings {
  /** Clé Google AI Studio. Reste sur cet ordinateur ; elle ne part que vers Google. */
  googleKey: string;
  model: string;
  size: string;
  /** Francs CFA pour un dollar, pour afficher les prix. */
  fcfa: number;
}

export const IA_DEFAULTS: IaSettings = { googleKey: "", model: "gemini-nano-banana-3", size: "2K", fcfa: 600 };

export const iaModel = (id: string): IaModel => IA_MODELS.find((m) => m.id === id) ?? IA_MODELS[0];

/** Remet des réglages lus sur le disque dans les valeurs permises. */
export function iaClean(s: Partial<IaSettings> | null | undefined): IaSettings {
  const o = { ...IA_DEFAULTS, ...(s && typeof s === "object" ? s : {}) };
  const m = iaModel(String(o.model));
  const fcfa = Number(o.fcfa);
  return {
    googleKey: typeof o.googleKey === "string" ? o.googleKey.trim() : "",
    model: m.id,
    size: m.sizes[o.size] !== undefined ? o.size : m.sizes["2K"] !== undefined ? "2K" : Object.keys(m.sizes)[0],
    fcfa: fcfa >= 100 && fcfa <= 5000 ? Math.round(fcfa) : IA_DEFAULTS.fcfa,
  };
}

/** Prix d'une image rendue avec ces réglages, en dollars. */
export const iaPrice = (s: IaSettings): number => iaModel(s.model).sizes[s.size] ?? 0;

/** « 0,05 $ (≈ 30 F CFA) » */
export function iaMoney(usd: number, fcfa: number): string {
  const d = usd < 0.1 ? usd.toFixed(3).replace(/0$/, "") : usd.toFixed(2);
  return `${d.replace(".", ",")} $ (≈ ${Math.max(1, Math.round(usd * fcfa))} F CFA)`;
}
