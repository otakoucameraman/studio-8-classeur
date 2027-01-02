// Petits sons de l'application, fabriqués sur place (aucun fichier). Se coupent dans les réglages.
import { settings } from "./ui";

let ctx: AudioContext | null = null;
/** Une note douce : hauteur (Hz), départ et durée (s), force. */
function note(f: number, t: number, d: number, v: number, vers = f, type: OscillatorType = "sine") {
  const c = ctx!, o = c.createOscillator(), g = c.createGain(), at = c.currentTime + t;
  o.type = type; o.frequency.setValueAtTime(f, at); o.frequency.exponentialRampToValueAtTime(vers, at + d);
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + .012); g.gain.exponentialRampToValueAtTime(.0001, at + d);
  o.connect(g).connect(c.destination); o.start(at); o.stop(at + d + .02);
}

/** `bulle` : on ouvre un dossier ; `part` : on commence ; `fini` : travail terminé. */
export function son(nom: "bulle" | "part" | "fini") {
  if (!settings.sons) return;
  try {
    ctx ??= new AudioContext(); void ctx.resume();
    if (nom === "bulle") note(420, 0, .13, .07, 780);
    else if (nom === "part") { note(262, 0, .5, .05, 392); note(392, .1, .6, .035, 587); }
    else [523, 659, 784, 1047].forEach((f, i) => { note(f, i * .09, .9, .06); note(f * 2, i * .09, .5, .014, f * 2, "triangle"); });
  } catch { /* pas de sortie son : l'application marche pareil */ }
}
