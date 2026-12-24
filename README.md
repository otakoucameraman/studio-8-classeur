# Studio 8 Sélection

Logiciel de tri et de gestion de photos et vidéos pour photographe et vidéaste, sur Mac et Windows.
Il se veut rapide et stable, une alternative à Adobe Bridge.

- **Tri instantané des RAW** (Nikon, Sony, Canon, Fuji, Olympus, Panasonic, Pentax, DNG). Studio 8 Sélection affiche l'aperçu JPEG intégré par l'appareil, sans décoder le RAW, comme Photo Mechanic.
- **Étoiles, couleurs et rejet** enregistrés dans des fichiers `.xmp`. Lightroom et Bridge les relisent.
- **Paniers par couleur** : à retoucher, sélection client, à livrer… Un clic copie les fichiers dans le bon sous-dossier du projet.
- **Projets suivis** avec un compte à rebours de livraison (client 7 jours, mariage 30 jours, modifiable par projet) et des notifications de retard ou d'oubli.
- **Disques reconnus** : les baladeurs et le disque d'archives (par ex. « Kobayashi »). Au branchement, Studio 8 Sélection prépare l'arborescence du mois et de la semaine, avec 4 dossiers prêts par semaine.
- **Assistant d'import** : Studio 8 Sélection s'ouvre quand une carte est branchée. On choisit les jours ou une plage horaire, puis mariage, client ou perso. Studio 8 Sélection copie, vérifie et range tout seul. L'import depuis un dossier sert pour les séances en connecté. Plusieurs cartes pour un même shooting : « Derniers dossiers » liste les six derniers, un clic et la carte s'ajoute au même dossier.
- **Export JPEG pour le client** en trois préréglages : sélection avec filigrane, anti-utilisation (filigrane en mosaïque et basse qualité), haute qualité sans filigrane. Le texte ou le logo du filigrane se règle.
- **Shooting en connecté** : chaque photo prise arrive aussitôt dans le dossier du projet (et en option sur un second disque). Ouvrez ce dossier dans Capture One : les photos s'y affichent en direct.
- **Fluide comme Capture One** : à l'ouverture d'un dossier, après un import ou pendant un shooting, Studio 8 Sélection prépare les aperçus en arrière-plan et les garde sur l'ordinateur (12 Go maximum). On passe d'une photo à l'autre sans attendre, même depuis un disque externe lent.
- **Powered by Claude** : suggestion du type et du nom de projet à l'import, et pré-sélection des photos (netteté, yeux fermés, doublons).

## Installation

Les installeurs se trouvent dans l'onglet **Releases** du dépôt GitHub. Ils sont construits automatiquement par GitHub Actions.

### Mac
1. Télécharger le `.dmg` de votre Mac : `aarch64` pour un Mac Apple (M1, M2, M3, M4…), `x64` pour un Mac Intel (menu  → À propos de ce Mac). Glisser Studio 8 Sélection dans Applications.
2. L'application n'est pas signée par Apple. À la première ouverture, faire **clic droit, puis Ouvrir, puis Ouvrir**. Si macOS refuse encore, ouvrir le Terminal et lancer :
   ```bash
   xattr -dr com.apple.quarantine "/Applications/Studio 8 Sélection.app"
   ```
3. Autoriser les notifications quand macOS le demande. Si nécessaire, autoriser aussi l'accès aux volumes amovibles.

### Windows
1. Télécharger `Studio 8 Sélection_x.x.x_x64-setup.exe` (ou le `.msi`).
2. Si SmartScreen affiche « Windows a protégé votre ordinateur », cliquer sur **Informations complémentaires**, puis **Exécuter quand même**.

### Mises à jour
Studio 8 Sélection vérifie au démarrage, puis toutes les 6 heures, s'il existe une nouvelle version. Il propose alors de l'installer en un clic et redémarre. On peut aussi lancer la vérification dans Réglages → Général → « Rechercher une mise à jour ». Les mises à jour sont signées : Studio 8 Sélection refuse celles qui ne viennent pas de ce dépôt.

## Premiers pas

1. **Brancher chaque disque.** Studio 8 Sélection demande son nom et son rôle :
   - **Baladeur** : disque de travail qui voyage.
   - **Archive** : disque fixe, par exemple Kobayashi.

   Studio 8 Sélection écrit un petit fichier caché `.planche/disque.json` à la racine du disque. Le disque sera donc reconnu sur tous les ordinateurs où Studio 8 Sélection est installé.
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
   - **Appareil (câble USB)** : Studio 8 Sélection pilote l'appareil avec gphoto2, livré dans l'application Mac (rien à installer), compatible avec la plupart des Nikon, Canon, Sony, Fuji, Panasonic et Olympus. Fermez les logiciels qui utilisent déjà l'appareil (EOS Utility, Capture One en mode capture…).
   - **Dossier surveillé** : le logiciel gratuit de la marque (Nikon NX Tether, Canon EOS Utility, Sony Imaging Edge Remote) enregistre dans un dossier. Studio 8 Sélection récupère chaque photo dès qu'elle est complète et la range. C'est la solution conseillée sur Windows.
2. **Destination** : un nouveau projet, rangé comme un import (type, client et date), ou un dossier existant (par exemple le dossier « Capture » d'une session Capture One).
3. **Options** : renommage (`{projet}_{n}`), seconde copie de sécurité sur un autre disque.

Studio 8 Sélection ne traite pas les images pendant le shooting : il se contente de les ranger, pour que l'ordinateur reste fluide.

## Développer et Looks

- **Développer** (touche `D` dans Trier) : lumière, couleurs, contraste, détails, recadrage, réparation et clonage. Niveaux (RVB, rouge, vert, bleu : point noir, milieu, point blanc, sorties, Auto, pipettes) et courbes (RVB, Luma, rouge, vert, bleu, courbes prêtes, pipette dans la photo), avec l'histogramme derrière. Correction du voile calculée sur la photo (couleur et épaisseur du voile). Calques avec masques : Sujet, Fond, Personnes (peau, yeux, sourcils, lèvres, cheveux, vêtements), pinceau, pinceau magique, pinceau IA, dégradés, gommes. Tout se calcule sur l'ordinateur ; l'outil de reconnaissance est téléchargé une seule fois, à la première utilisation.
- **Retouche** (onglet à part, sur la même photo) : préréglages Naturel, Studio et Beauté, un curseur Force, puis une rubrique par partie. Visage et Cou et corps : boutons et taches, dodge & burn, lissage qui garde le grain, brillance, cernes et poches, rides une par une (front, lion, pattes d'oie, plis du sourire, marionnette, cou). Teint : même nuance, même saturation et même lumière sur toute la peau (visage, cou, bras, mains), teint choisi à la pipette. Yeux, Dents, Maquillage (rouge à lèvres, blush, contour, sourcils), Cheveux et barbe (lissage, mèches rebelles, éclat, couleur). La barbe et les tatouages sont reconnus et protégés du lissage ; un curseur estompe les tatouages. La photo est analysée une fois, sur l'ordinateur, puis tout bouge en direct. Copier puis Coller applique la retouche à une série : chaque photo est analysée pour elle-même et garde ses taches gardées à la main. Dans « Retouche », on copie la retouche ; dans « Développer », les réglages de développement.
- Les réglages sont gardés à côté de la photo dans un petit fichier `.s8dev` qui la suit partout. L'original n'est jamais modifié.
- **Looks** : pellicules, tirages, objectifs, grain, dans la même page que Développer et Retouche : même photo, même bande, seul le panneau de droite change. La photo y arrive avec son développement et sa retouche (copie de travail TIFF 16 bits hors des dossiers de photos). « Enregistrer la photo » l'écrit avec son look dans le dossier des photos retouchées. « Vidéos » et « Montage » sont dans la colonne de gauche. Depuis Trier : clic droit, « Ouvrir dans Looks ».

## Raccourcis (onglet Trier)

| Touche | Action |
|---|---|
| 0 à 5 | Étoiles |
| 6 / 7 / 8 / 9 / V | Rouge / jaune / vert / bleu / violet |
| X | Rejeter |
| Espace | Visionneuse plein écran (Z pour le zoom 100 %) |
| C | Comparer 2 à 4 photos |
| ← → | Photo précédente ou suivante |
| Ctrl/Cmd + Z | Annuler |
| Ctrl/Cmd + A / D | Tout sélectionner / désélectionner |
| Ctrl/Cmd + F | Rechercher |
| Ctrl/Cmd + E | Exporter en JPEG |
| Ctrl/Cmd + Maj + C | Copier vers… |
| Suppr (Cmd + Retour arrière sur Mac) | Mettre à la corbeille (sans confirmation pour une seule photo) |
| Tab | Masquer les panneaux |
| Retour arrière | Dossier parent |

## Limites connues

- L'export JPEG d'un RAW utilise l'aperçu intégré par l'appareil (rendu boîtier). Il convient pour une sélection client. Pour une livraison retouchée, passer par l'onglet Développer.
- Développer : les RAW Nikon « Haute efficacité » (HE, HE*) ne sont pas encore décodés, l'application part alors de l'image de l'appareil. Ajouter une autre image en calque n'est pas encore possible.
- Retouche : les barbes très blanches, les tout petits tatouages et les mèches rebelles peu contrastées ne sont pas toujours trouvés (à finir avec l'outil Réparer). Pas encore de remodelage du visage ou du corps.
- Pour les fichiers Canon CR3, le zoom est limité à l'aperçu intégré (environ 1620 px).
- Sous Windows, la lecture des vidéos HEVC/H.265 et ProRes dépend des codecs installés (extension « Vidéo HEVC » du Microsoft Store).
- Les rappels de délai ne s'affichent que si Studio 8 Sélection est ouvert. L'option « Lancer au démarrage » se trouve dans Réglages → Général.
- Le shooting par câble n'a pas encore été testé avec un vrai appareil. Sur Windows, il demande gphoto2, rarement installé : utilisez le dossier surveillé.
- La clé Claude est enregistrée en clair dans le fichier de réglages de l'ordinateur.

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

Construire les installeurs : pousser un tag `v0.1.0`, ou lancer le workflow « Construire Studio 8 Sélection » à la main dans l'onglet Actions. Les `.dmg`, `.msi` et `.exe` arrivent dans un brouillon de release.

Tauri v2 (Rust), TypeScript et Vite.
