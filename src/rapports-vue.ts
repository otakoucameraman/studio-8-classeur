// Rapports d'erreur : la question posée une seule fois, le réglage, la fenêtre « Voir les rapports » et l'envoi.
import { api, copyText } from "./api";
import { occupied } from "./fresh";
import { runningJobs } from "./jobs";
import { fmtDateTime, h, modal, plural, saveSettings, settings, toast } from "./ui";

const SORTES: Record<string, string> = { panique: "Erreur du moteur", js: "Erreur de l'écran", alerte: "Message d'erreur", tache: "Travail échoué", fermeture: "L'application s'est arrêtée seule", coupure: "Ordinateur redémarré, application ouverte", blocage: "Application bloquée" };
const relie = () => !!settings.online.url && !!settings.online.token;
const detail = () => [
  h("p", h("strong", "Ce qui part : "), "le message d'erreur, la version de l'application et de l'ordinateur, l'écran ouvert et les dernières actions (« copier », « exporter »…)."),
  h("p", h("strong", "Ce qui ne part jamais : "), "vos photos et vos clés. Les noms de clients, de fichiers, de dossiers et de disques, les adresses et les numéros sont enlevés avant."),
  h("p.muted.small", "Le tri est automatique : si un nom vous semble rester, regardez avec « Voir les rapports » avant d'accepter. Si votre studio a branché GitHub, le rapport, trié une deuxième fois, est aussi publié sur la page publique du logiciel."),
];

export async function envoyerRapports() {
  // Sans internet, ils attendent sur l'ordinateur : rien à dire.
  if (settings.rapports === "oui" && relie()) await api.rapportsEnvoyer({ url: settings.online.url, token: settings.online.token }).catch(() => {});
}

export async function voirRapports() {
  const m = modal("Rapports d'erreur", { wide: true });
  const liste = h("div.rapports");
  const peindre = async () => {
    const l = await api.rapportsLire().catch(() => []);
    liste.replaceChildren(...(l.length ? l.map((r) => h("details.card.soft",
      h("summary.row", h("strong.grow", SORTES[r.kind] ?? r.kind), h("span.small.muted", `${fmtDateTime(r.last)} · ${r.n} fois · ${r.envoye ? "envoyé" : settings.rapports === "oui" ? "pas encore envoyé" : "gardé ici"}`)),
      h("pre.rapport", r.texte),
      h("button.small", { onclick: async () => { if (await copyText(r.texte)) toast("Rapport copié", "ok"); else toast("Copie impossible : sélectionnez le texte à la main.", "info"); } }, "Copier"))) : [h("p.muted", "Aucune erreur : tout va bien.")]));
    tout.disabled = vider.disabled = !l.length;
    tout.onclick = async () => { if (await copyText(l.map((r) => r.texte).join("\n\n"))) toast(`${plural(l.length, "rapport copié", "rapports copiés")}`, "ok"); };
  };
  const tout = h("button", "Copier tout") as HTMLButtonElement, vider = h("button", { onclick: async () => { await api.rapportsEffacer().catch(() => {}); await peindre(); } }, "Effacer") as HTMLButtonElement;
  m.body.append(h("p.muted.small", "Cliquez sur une ligne : c'est le texte exact, sans rien de caché. Les noms et les chemins sont déjà enlevés."), liste);
  m.foot.append(vider, tout, h("button.primary", { onclick: () => m.close() }, "Fermer"));
  await peindre();
}

/** Posée une seule fois, à la première erreur ; la réponse se change dans Réglages. */
function demander() {
  let dit = false;
  const repondre = (r: "oui" | "non") => { dit = true; settings.rapports = r; saveSettings(); m.close(); if (r === "oui") void envoyerRapports().then(() => toast("Merci. Vous pouvez changer d'avis dans Réglages.", "ok")); };
  const m = modal("Envoyer les rapports d'erreur ?", { onClose: () => { if (!dit) repondre("non"); } });
  m.body.append(h("p", "L'application a rencontré une erreur. Elle peut envoyer un petit rapport au serveur de votre studio, pour qu'elle soit corrigée."), ...detail(),
    h("button.small", { onclick: () => void voirRapports() }, "Voir les rapports"));
  m.foot.append(h("button", { onclick: () => repondre("non") }, "Ne pas envoyer"), h("button.primary", { onclick: () => repondre("oui") }, "Envoyer"));
}

/** Dans Réglages › Général. */
export function reglageRapports(): HTMLElement {
  return h("div.field", h("span", "Rapports d'erreur"),
    h("label.check.block", h("input", { type: "checkbox", checked: settings.rapports === "oui", onchange: (e: Event) => { settings.rapports = (e.target as HTMLInputElement).checked ? "oui" : "non"; saveSettings(); void envoyerRapports(); } }),
      h("span", "Envoyer les rapports d'erreur", h("span.hint", "Sans photo, sans nom de client, sans nom de dossier. " + (relie() ? "Ils vont au serveur de votre studio." : "Il faut d'abord régler le serveur du studio (Sélection en ligne). En attendant, ils restent sur cet ordinateur.")))),
    h("div.row", h("button.small", { onclick: () => void voirRapports() }, "Voir les rapports")));
}

export function suivreRapports() {
  let demande = false, tours = 0;
  const tour = async () => {
    if (settings.rapports === "oui") { if (tours++ % 10 === 0) await envoyerRapports(); return; }
    // Sans serveur réglé, rien ne peut partir : la question attendra.
    if (settings.rapports || demande || !relie() || occupied() || runningJobs || !(await api.rapportsLire().catch(() => [])).some((r) => r.kind !== "coupure") || occupied()) return;
    demande = true; demander();
  };
  // Toutes les 30 secondes pour trouver un moment calme ; les envois, toutes les 5 minutes.
  setInterval(tour, 30_000);
}
