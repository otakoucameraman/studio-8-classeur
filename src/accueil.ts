// Accueil (affichage simple) : ce qu'on veut faire, en gros boutons, puis les derniers shootings avec une seule prochaine étape.
import { pickFolder } from "./api";
import { openAlbums } from "./album";
import { autreAffichage } from "./ecrans";
import { icon } from "./icons";
import { contextMenu, lieuItems } from "./menu";
import { sendToClient } from "./online";
import { daysLeft, type Projects } from "./projects";
import { app, h, modal, plural } from "./ui";

/** « Envoyer au client » : les deux seules choses qu'on envoie, dites simplement. */
function envoyer() {
  const m = modal("Envoyer au client"), choix = (titre: string, dit: string, go: () => void) => h("button.choice", { onclick: () => { m.close(); go(); } }, h("strong", titre), h("span.small.muted", dit));
  m.body.append(h("div.choices.two",
    choix("Votre client choisit ses photos", "Vous montrez un dossier de photos. Votre client reçoit un lien et choisit ses préférées.", async () => { const p = await pickFolder("Le dossier des photos à montrer"); if (p) void sendToClient(p); }),
    choix("Je livre les photos finies", "Votre client reçoit un lien et télécharge ses photos en haute définition.", () => void openAlbums())));
}

export class Accueil {
  private arrive = true;
  constructor(private root: HTMLElement, private projets: Projects, private aller: { importer(carte?: string): void; trier(): void; looks(): void; montage(): void; studio(): void; projets(): void }) {
    root.classList.add("accueil"); app.onChange(() => this.render()); projets.change = () => this.render();
  }
  render() {
    if (!this.root.classList.contains("active")) return;
    const carte = app.volumes.find((v) => v.isCard && !v.config), a = this.aller;
    const tuile = (ic: string, titre: string, dit: string, go: () => void, or = false) => h("button.tuile.t-" + ic + (or ? ".or" : ""), { onclick: go }, icon(ic), h("b", titre), h("span", dit));
    const gs = this.projets.groups().filter((g) => g.main.status !== "livre"), quand = (g: (typeof gs)[0]) => Math.max(...g.parts.map((p) => Math.max(p.created, p.lastActivity)));
    const retard = gs.filter((g) => (daysLeft(g.main) ?? 1) < 0).length;
    const haut = this.root.scrollTop;
    this.root.replaceChildren(h("div.acc",
      h("h2", "Que voulez-vous faire ?"),
      h("div.tuiles",
        tuile("importer", "Copier ma carte", carte ? `La carte « ${carte.name} » est branchée : cliquez pour copier ses photos.` : "Branchez la carte de l'appareil : ses photos vont sur votre disque, bien rangées.", () => a.importer(carte?.path), true),
        tuile("trier", "Choisir mes photos", "Regardez vos photos et gardez les meilleures.", a.trier),
        tuile("looks", "Donner un look", "Couleurs, pellicules et grain, sur une photo ou une vidéo.", a.looks),
        tuile("montage", "Monter une vidéo", "Mettez vos vidéos bout à bout, avec des titres et de la musique.", a.montage),
        tuile("envoyer", "Envoyer au client", "Un lien pour choisir ses photos, ou pour recevoir les photos finies.", envoyer),
        tuile("studio", "Shooter branché", "L'appareil relié par son câble : chaque photo arrive ici tout de suite.", a.studio)),
      h("div.acc-titre", h("h2", "Vos derniers shootings"), h("div.grow"),
        retard ? h("span.pill.late", retard > 1 ? `${retard} en retard` : "1 en retard") : null,
        gs.length ? h("button", { onclick: a.projets }, "Voir tous mes projets") : null),
      gs.length ? h("div.acc-liste", ...gs.sort((x, y) => quand(y) - quand(x)).slice(0, 5).map((g) => {
        const left = daysLeft(g.main), e = this.projets.etape(g);
        return h("div.acc-ligne", { oncontextmenu: (ev: MouseEvent) => contextMenu(ev, lieuItems(g.main.path)) },
          h("div.grow", h("div.strong", g.main.name), h("div.muted", e.dit)),
          left === null ? null : h("span.pill" + (left < 0 ? ".late" : left <= 2 ? ".warn" : ""), left < 0 ? `En retard de ${plural(-left, "jour")}` : left === 0 ? "À livrer aujourd'hui" : `À livrer dans ${plural(left, "jour")}`),
          h("button", { onclick: e.go }, e.fait + " →"));
      })) : h("p.muted", this.projets.loading ? "Recherche de vos shootings sur les disques…" : "Vos shootings apparaîtront ici dès que vous aurez copié une carte."),
      h("p.acc-pied.muted", "Un bouton vous manque ? Il est dans « Menu », en haut, ou dans « Plus d'options ». ", h("button.linkish", { onclick: () => (autreAffichage() as { action(): void }).action() }, "Afficher tous les boutons"))));
    this.root.scrollTop = haut;
    // L'entrée en douceur ne joue qu'à l'ouverture, pas à chaque mise à jour de la page.
    if (this.arrive) { this.arrive = false; this.root.classList.add("arrive"); setTimeout(() => this.root.classList.remove("arrive"), 1200); }
  }
}
