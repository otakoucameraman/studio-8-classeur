// Couleurs de l'onglet Développer : rendus de départ, correction sélective, éditeur de couleurs avancé.
// Ici, les réglages et leur rangement pour la carte graphique ; le calcul est dans engine.ts (OKLab, comme le reste).
import type { Plage, Rendu } from "./types";

type V3 = [number, number, number];
/** Un rendu de départ : contraste (le noir, le gris moyen et le blanc ne bougent pas), saturation (la peau en reçoit moins), puis saturation et lumière des huit couleurs, dans l'ordre de BANDS. Aucun ne tourne les teintes. */
interface Look { name: string; tip: string; con: number; sat: number; bands: V3[] | null }
const FLAT: V3 = [0, 0, 0];
export const LOOKS: Record<Rendu, Look> = {
  standard: { name: "Standard", tip: "Le rendu habituel de Studio 8", con: 0, sat: 0, bands: null },
  portrait: { name: "Portrait", tip: "Contraste doux, rouges et oranges calmés : la peau reste naturelle", con: -0.34, sat: 0, bands: [[0, -0.12, 0.05], [0, -0.07, 0.06], [0, -0.05, 0.03], FLAT, FLAT, FLAT, FLAT, [0, -0.08, 0.02]] },
  paysage: { name: "Paysage", tip: "Bleus et verts plus profonds, contraste plus marqué", con: 0.42, sat: 0.05, bands: [FLAT, FLAT, [0, 0.06, 0], [0, 0.16, -0.16], [0, 0.14, -0.14], [0, 0.16, -0.2], [0, 0.05, -0.06], FLAT] },
  vif: { name: "Vif", tip: "Contraste et couleurs soutenus, la peau est ménagée", con: 0.62, sat: 0.24, bands: null },
  neutre: { name: "Neutre (fidèle)", tip: "Image plus plate et moins colorée : une base sage pour vos réglages", con: -0.6, sat: -0.14, bands: null },
  lineaire: { name: "Linéaire", tip: "Sans courbe de contraste : ombres ouvertes, image plate, tout reste à faire", con: 0, sat: 0, bands: null },
};
export const bandsOf = (r: Rendu): number[] => (LOOKS[r].bands ?? new Array<V3>(8).fill(FLAT)).flat();

/** Correction sélective : familles de couleurs (nom, pastille), puis blancs, neutres et noirs. */
export const FAMILIES: [string, string][] = [["Rouges", "#e0453f"], ["Jaunes", "#e2c53c"], ["Verts", "#55b352"], ["Cyans", "#3fb8c8"], ["Bleus", "#3f62dc"], ["Magentas", "#d34fa5"], ["Blancs", "#ececee"], ["Neutres", "#85858a"], ["Noirs", "linear-gradient(#000, #000) padding-box, #5a5a60"]];
export const INKS: [string, string, string][] = [["Cyan", "cy", "À gauche, plus de rouge ; à droite, moins de rouge"], ["Magenta", "mg", "À gauche, plus de vert ; à droite, moins de vert"], ["Jaune", "ye", "À gauche, plus de bleu ; à droite, moins de bleu"], ["Noir", "bk", "À gauche, plus clair ; à droite, plus dense. La teinte ne bouge pas"]];
/** Blancs, neutres et noirs couvrent presque toute l'image : la même course y agit plus doucement. */
export const inkUniform = (sel: number[][]): number[] => sel.flatMap((q, i) => q.map((v, k) => (v / 100) * (i < 6 ? 1 : k < 3 ? 0.3 : 0.6)));

/** Éditeur avancé : teinte et largeur en radians, puis effets, puis intensité (saturation / lumière : la même à l'ombre et au soleil). « Étendue » : demi-largeur pleine (0 à 90°) ; « Douceur » : fondu au-delà (6 à 66°). */
export const plageUniform = (list: Plage[]): number[] => list.flatMap((p) => [p.h, (p.w / 100) * (Math.PI / 2), ((6 + p.f * 0.6) * Math.PI) / 180, p.c, p.dh / 100, p.ds / 100, p.dl / 100, p.c / Math.max(p.l, 0.05)]);

const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
/** Couleur d'écran (0 à 255) -> OKLab en teinte (radians, 0 à 2π), saturation, lumière. */
export function lchOf(r: number, g: number, b: number): { h: number; c: number; l: number } {
  const [R, G, B] = [lin(r), lin(g), lin(b)], l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { h: (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2), c: Math.hypot(x, y), l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s };
}
/** La pastille d'une couleur prélevée. */
export const cssOf = (p: Plage) => `oklch(${(p.l * 100).toFixed(1)}% ${p.c.toFixed(4)} ${((p.h * 180) / Math.PI).toFixed(1)})`;
