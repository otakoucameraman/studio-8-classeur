# Sixtine Studio 8

Logiciel de tri et de gestion de photos et vidéos pour photographe et vidéaste, sur Mac et Windows.
Il se veut rapide et stable, une alternative à Adobe Bridge.

- **Tri instantané des RAW** (Nikon, Sony, Canon, Fuji, Olympus, Panasonic, Pentax, DNG). Sixtine Studio 8 affiche l'aperçu JPEG intégré par l'appareil, sans décoder le RAW, comme Photo Mechanic.
- **Étoiles, couleurs et rejet** enregistrés dans des fichiers `.xmp`. Lightroom et Bridge les relisent.
- **Paniers par couleur** : à retoucher, sélection client, à livrer… Un clic copie les fichiers dans le bon sous-dossier du projet.
- **Projets suivis** avec un compte à rebours de livraison (client 7 jours, mariage 30 jours, modifiable par projet) et des notifications de retard ou d'oubli.
- **Disques reconnus** : les baladeurs et le disque d'archives (par ex. « Kobayashi »). Au branchement, Sixtine Studio 8 prépare l'arborescence du mois et de la semaine, avec 4 dossiers prêts par semaine.
- **Assistant d'import** : Sixtine Studio 8 s'ouvre quand une carte est branchée. On choisit les jours ou une plage horaire, puis mariage, client ou perso. Sixtine Studio 8 copie, vérifie et range tout seul. L'import depuis un dossier sert pour les séances en connecté. Plusieurs cartes pour un même shooting : « Derniers dossiers » liste les six derniers, un clic et la carte s'ajoute au même dossier.
- **Export JPEG pour le client** en trois préréglages : sélection avec filigrane, anti-utilisation (filigrane en mosaïque et basse qualité), haute qualité sans filigrane. Le texte ou le logo du filigrane se règle.
- **Shooting en connecté** : chaque photo prise arrive aussitôt dans le dossier du projet (et en option sur un second disque). Ouvrez ce dossier dans Capture One : les photos s'y affichent en direct.
- **Fluide comme Capture One** : à l'ouverture d'un dossier, après un import ou pendant un shooting, Sixtine Studio 8 prépare les aperçus en arrière-plan et les garde sur l'ordinateur (12 Go maximum). On passe d'une photo à l'autre sans attendre, même depuis un disque externe lent.
- **Powered by Claude** : suggestion du type et du nom de projet à l'import, et pré-sélection des photos (netteté, yeux fermés, doublons).

## Installation

Les installeurs se trouvent dans l'onglet **Releases** du dépôt GitHub. Ils sont construits automatiquement par GitHub Actions.

### Mac
1. Télécharger le `.dmg` de votre Mac : `aarch64` pour un Mac Apple (M1, M2, M3, M4…), `x64` pour un Mac Intel (menu  → À propos de ce Mac). Glisser Sixtine Studio 8 dans Applications.
2. L'application n'est pas signée par Apple. À la première ouverture, faire **clic droit, puis Ouvrir, puis Ouvrir**. Si macOS refuse encore, ouvrir le Terminal et lancer :
   ```bash
   xattr -dr com.apple.quarantine "/Applications/Sixtine Studio 8.app"
   ```
3. Autoriser les notifications quand macOS le demande. Si nécessaire, autoriser aussi l'accès aux volumes amovibles.

### Windows
1. Télécharger `Sixtine Studio 8_x.x.x_x64-setup.exe` (ou le `.msi`).
2. Si SmartScreen affiche « Windows a protégé votre ordinateur », cliquer sur **Informations complémentaires**, puis **Exécuter quand même**.

### Mises à jour
Sixtine Studio 8 vérifie au démarrage, puis toutes les 6 heures, s'il existe une nouvelle version. Il propose alors de l'installer en un clic et redémarre. On peut aussi lancer la vérification dans Réglages → Général → « Rechercher une mise à jour ». Les mises à jour sont signées : Sixtine Studio 8 refuse celles qui ne viennent pas de ce dépôt.

## Premiers pas

1. **Brancher chaque disque.** Sixtine Studio 8 demande son nom et son rôle :
   - **Baladeur** : disque de travail qui voyage.
   - **Archive** : disque fixe, par exemple Kobayashi.

   Sixtine Studio 8 écrit un petit fichier caché `.planche/disque.json` à la racine du disque. Le disque sera donc reconnu sur tous les ordinateurs où Sixtine Studio 8 est installé.
2. **Réglages → Disques et dossiers** : noms des dossiers (PHOTOS et VIDEOS, PERSO, CLIENTS, EVENEMENTS et MARIAGES), dossiers à part des retouches et des vidéos finales, sous-dossiers d'un projet (`02_SELECTION` en photo, `02_MONTAGE` et `03_ASSETS` en vidéo).
3. **Réglages → Délais** : délais par défaut (client 7 jours, mariage 30 jours).
4. **Réglages → Claude** : coller une clé API créée sur console.anthropic.com. L'utilisation est facturée à l'usage par Anthropic.

Arborescence créée sur un baladeur :

```
PHOTOS/
  CLIENTS/2026/Décembre/Awa - 12 décembre/     ← photos brutes + 02_SELECTION
  PERSO/2026/Décembre/…
  MARIAGES/2026/Stella/                        ← un dossier par client
  EVENEMENTS/2026/…
VIDEOS/
  CLIENTS/2026/Décembre/Awa - 12 décembre/     ← rushes + 02_MONTAGE, 03_ASSETS
  MARIAGES/2026/Stella/                        ← même nom que côté photo
PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/
VIDEOS EXPORTEES/2026/Décembre/Stella - 12 décembre/
```

Le dossier d'un projet ne contient que les photos brutes (ou les rushes) et ses dossiers de travail. Les photos retouchées et les vidéos finales vont toujours dans `PHOTOS RETOUCHEES` et `VIDEOS EXPORTEES`, à la racine du disque : elles ne partent pas quand vous supprimez les photos brutes d'un projet terminé.

Les mariages et les événements ne sont jamais rangés tout seuls : créez le client (« Stella ») avec **+ Nouveau client**, puis montrez à l'application les dossiers qui sont à elle.

## Shooting en connecté (onglet « En connecté »)

1. **Source**
   - **Appareil (câble USB)** : Sixtine Studio 8 pilote l'appareil avec gphoto2, livré dans l'application Mac (rien à installer), compatible avec la plupart des Nikon, Canon, Sony, Fuji, Panasonic et Olympus. Fermez les logiciels qui utilisent déjà l'appareil (EOS Utility, Capture One en mode capture…).
   - **Dossier surveillé** : le logiciel gratuit de la marque (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge Remote) enregistre dans un dossier. Sixtine Studio 8 récupère chaque photo dès qu'elle est complète et la range. C'est la solution conseillée sur Windows.
2. **Destination** : un nouveau projet, rangé comme un import (type, client et date), ou un dossier existant (par exemple le dossier « Capture » d'une session Capture One).
3. **Options** : renommage (`{projet}_{n}`), seconde copie de sécurité sur un autre disque.

Sixtine Studio 8 ne traite pas les images pendant le shooting : il se contente de les ranger, pour que l'ordinateur reste fluide.

## Looks

- Pellicules, tirages, objectifs et grain, sur les photos **et les vidéos** affichées dans Trier ou dans la Bibliothèque. Touche `D`, clic droit « Ouvrir dans Looks », bouton « Looks » de la visionneuse, ou simplement l'onglet : il s'ouvre toujours sur la photo courante, avec la même liste et les mêmes photos choisies.
- Masques intelligents : bouton « Masque » (sujet, fond, ciel, personne, objet, couleur, dégradé, rond, pinceau). Chaque masque a ses propres réglages ; copié sur une autre photo, il y retrouve son sujet. Au premier usage, l'application télécharge les modèles de reconnaissance.
- Dans Looks, étoiles, couleurs, rejet et « Mettre dans Sélection » marchent comme dans Trier. Clic droit sur la bande : voir la photo dans Trier ou dans la Bibliothèque, ou la livrer au client. Échap revient à la photo, là d'où elle venait.
- L'original n'est jamais modifié. « Enregistrer » écrit la photo avec son look dans le dossier des photos retouchées ; elle porte ensuite le repère « Look » dans Trier et dans la Bibliothèque. Un RAW est ouvert avec la luminosité de l'appareil, en 16 bits (copie de travail hors des dossiers de photos).
- « Montage » (colonne de gauche) assemble plusieurs vidéos.
- Les onglets Développer et Retouche des versions 0.1.44 à 0.1.54 ont été retirés. Leurs fichiers `.s8dev` et `.s8ia` ne sont plus lus, mais suivent toujours leur photo.

## Fenêtres et deux écrans

- Tirez le bord d'un panneau pour l'élargir ; double-clic : largeur d'origine ; la flèche du bord le cache. Dans le montage, le bord du haut de la ligne de montage laisse plus de place à la vidéo.
- Le bouton « Fenêtres », en haut, ouvre le deuxième écran et garde vos dispositions. Le deuxième écran suit l'onglet ouvert : photo, vidéo, mode connecté, rendu de Looks et du montage. Trier garde alors sa grille ici.
- Dans Trier et la Bibliothèque, « Affichage » contient le tri et les filtres moins courants, « Plus » les autres actions. Un clic sur le titre d'une rubrique la replie.

## Raccourcis (onglet Trier)

| Touche | Action |
|---|---|
| 0 à 5 | Étoiles |
| 6 / 7 / 8 / 9 / V | Rouge / jaune / vert / bleu / violet |
| X | Rejeter |
| G / E / C | Vue Grille / Grande image / Comparer (2 à 4 photos) |
| Espace | Plein écran |
| Z | Zoom 100 % |
| Échap | Quitter le zoom, puis revenir à la grille |
| ← → | Photo précédente ou suivante |
| Ctrl/Cmd + Z | Annuler |
| Ctrl/Cmd + A / D | Tout sélectionner / désélectionner |
| Ctrl/Cmd + F | Rechercher |
| Ctrl/Cmd + E | Exporter en JPEG |
| Ctrl/Cmd + Maj + C | Copier vers… |
| Suppr (touche « supprimer » du Mac) | Mettre à la corbeille (après confirmation) |
| Tab | Masquer les panneaux |
| Ctrl/Cmd + Maj + 2 | Ouvrir ou fermer le deuxième écran |

## Limites connues

- L'export JPEG d'un RAW utilise l'aperçu intégré par l'appareil (rendu boîtier). Il convient pour une sélection client. Pour une livraison retouchée, passer par l'onglet Looks ou par Capture One.
- Looks : les RAW Nikon « Haute efficacité » (HE, HE*) ne sont pas encore décodés, l'application part alors de l'image de l'appareil.
- Pour les fichiers Canon CR3, le zoom est limité à l'aperçu intégré (environ 1620 px).
- Sous Windows, la lecture des vidéos HEVC/H.265 et ProRes dépend des codecs installés (extension « Vidéo HEVC » du Microsoft Store).
- Les rappels de délai ne s'affichent que si Sixtine Studio 8 est ouvert. L'option « Lancer au démarrage » se trouve dans Réglages → Général.
- Le shooting par câble n'a pas encore été testé avec un vrai appareil. Sur Windows, il demande gphoto2, rarement installé : utilisez le dossier surveillé.
- La clé Claude est enregistrée en clair dans le fichier de réglages de l'ordinateur.

## Rapports d'erreur

Quand quelque chose casse, l'application garde un petit rapport : message, version, écran, dernières actions. Jamais de photo ; les noms, les chemins, les adresses et les numéros sont enlevés avant l'écriture. Elle demande une seule fois si elle peut les envoyer au serveur du studio (**Réglages › Général › Rapports d'erreur**, bouton **Voir les rapports**).

Sur le serveur (`cloud/`) :

1. `npx wrangler deploy` : la route `/rapports` existe, avec la clé du studio. Les rapports sont gardés 90 jours.
2. Facultatif, pour les lire sur GitHub : créer un jeton limité à ce dépôt, avec le seul droit « Issues : lecture et écriture », puis `npx wrangler secret put GITHUB_ISSUES_TOKEN`. Chaque erreur ouvre une demande publique « rapport-auto », nettoyée une deuxième fois. Ce qui n'a pas pu partir (dix par jour au plus, panne de GitHub, jeton ajouté plus tard) part la nuit. Sans ce jeton, rien ne va sur GitHub.

Essais du serveur, sans internet : `node cloud/essais-rapports.mjs`. Tri des erreurs de l'écran : `node scripts/essais-rapports-tri.mjs`.

## Développement

L'onglet Looks vient du dépôt `studio-8-vision-app`. Pour prendre sa dernière version : `node scripts/sync-studio8.mjs <dossier de studio-8-vision-app>` (le script s'arrête si la page a trop changé).

Composants tiers : rawler (LGPL-2.1, lecture des RAW), MediaPipe (Apache-2.0, reconnaissance des personnes et du sujet), mp4-muxer (MIT, dans Looks), tract (MIT/Apache-2.0, calcul des modèles), YuNet (MIT, détection des visages), SFace (Apache-2.0, reconnaissance des personnes), MobileNetV2 (Apache-2.0, décors), Bodoni Moda (SIL OFL 1.1, page album).

Prérequis : Node 20 et Rust stable. Sous Linux, il faut aussi les dépendances de Tauri (webkit2gtk 4.1).

```bash
npm install
```

```bash
npm run tauri dev
```

`npm run dev` seul ouvre l'interface dans un navigateur avec des données de démonstration.

Tests du moteur :

```bash
cd src-tauri && cargo test --lib
```

Construire les installeurs : pousser un tag `v0.1.0`, ou lancer le workflow « Construire Sixtine Studio 8 » à la main dans l'onglet Actions. Les `.dmg`, `.msi` et `.exe` arrivent dans un brouillon de release.

Tauri v2 (Rust), TypeScript et Vite.
