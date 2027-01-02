// Ce qui est une panne, et ce qui n'en est pas une. À part, sans rien d'autre, pour les essais (scripts/essais-rapports-tri.mjs).

/** Travail arrêté exprès, seul ou au bout de la phrase (« Échec : arrêté »). Une cause écrite après en fait une vraie panne. */
const EXPRES = /(^|: |\()(arrêté( avant la fin)?|analyse (arrêtée|annulée)|questions arrêtées|demande arrêtée : rien n'a changé)\.?\)?$/i;
/** Lecture vidéo coupée par la suivante, avertissement sans effet du navigateur. */
const BRUIT = /ResizeObserver loop|^Script error|^AbortError|^NotAllowedError/i;

export const aTaire = (message: string) => !message.trim() || EXPRES.test(message.trim()) || BRUIT.test(message);

/** Une commande qui réussit en partie ne refuse rien : ses échecs sont dans sa réponse. Rend leur nombre et la première raison. */
export function echecsPartiels(cmd: string, r: unknown): { n: number; raison: string } | null {
  const l = cmd === "rotate_files" || cmd === "write_iptc" ? r : (r as { failed?: unknown } | null)?.failed;
  if (!Array.isArray(l)) return null;
  // Le premier mot de chaque paire est un nom de fichier : jamais repris.
  const raisons = l.map((x) => (Array.isArray(x) ? String(x[1] ?? "") : "")).filter((x) => !x || !aTaire(x));
  return raisons.length ? { n: raisons.length, raison: raisons[0] } : null;
}
