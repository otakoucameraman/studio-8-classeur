# Napkin Runbook

## Curation Rules
- Re-prioritize on every read.
- Keep recurring, high-value notes only.
- Max 10 items per category.
- Each item includes date + "Do instead".

## Execution & Validation (Highest Priority)
1. **[2026-12-23] Un écart de rendu se mesure, il ne se juge pas à l'œil sur une planche réduite**
   Do instead: comparer deux captures pixel à pixel (PIL `ImageChops.difference`) ou lire la mire `vrai/mire.png` avant de conclure à un défaut ; et tester sur de vraies photos de toutes carnations, pas seulement sur l'image de démonstration.
2. **[2026-12-23] Un push sur `main` publie une version (1 à 2 h, Mac + Windows)**
   Do instead: travailler sur la branche ; ne pousser sur `main` que sur un « oui » explicite pour cette version.
3. **[2026-12-23] La CI ne lance pas les tests Rust**
   Do instead: lancer `cargo test --lib` dans `src-tauri` (et `npx tsc --noEmit`, `npm run build`) avant chaque commit qui touche le moteur.
4. **[2026-12-23] `public/studio8/index.html` est modifié ici (478 Ko, un seul fichier)**
   Do instead: l'éditer par remplacement exact vérifié (une seule occurrence) ; ne jamais relancer `scripts/sync-studio8.mjs` sans `--ecraser` voulu. Nouvelle version de l'application web `studio-8-vision-app` (autre conversation, dernière reprise : v56) : fusion à trois avec `git merge-file` (base = dernière version reprise), jamais un remplacement ; son masque IA et son album client sont laissés de côté, on a les nôtres.
5. **[2026-12-23] Un rendu ne se juge pas sur le code**
   Do instead: rendre l'image de démonstration avant/après à 100 % et regarder les captures avant de dire qu'un outil est amélioré.
6. **[2026-12-23] Le job macos-latest peut être annulé faute de machine**
   Do instead: relancer les jobs en échec (`rerun-failed-jobs`) ; la version reste en brouillon tant que tous les builds ne sont pas verts.
7. **[2026-12-24] La partie Windows ne se voit qu'au moment de publier**
   Do instead: avant de proposer une version, `apt-get install gcc-mingw-w64-x86-64 g++-mingw-w64-x86-64` puis `cargo check --target x86_64-pc-windows-gnu` (3 min), et effacer ce dossier de `target` ensuite.
8. **[2026-12-24] La page du client se publie avant l'application, et avec tous ses fichiers**
   Do instead: déployer `worker.js`, `album.html`, `gallery.html`, `client.html`, `zip.js`, `wrangler.toml`, `fonts/` ensemble, puis `facade/` (`wrangler deploy -c facade/wrangler.toml` : l'adresse au nom du studio, elle passe tout à `planche-selection`) ; version 10 = espaces clients (`c/<nom-code>.json`, carte de fidélité dans `studio.json`) ; version de page « album » 8 = vidéos (`film/`, `play/`, `low/`, `poster/`), envoi en morceaux repris par `send_parts` ; d'abord les essais `live::` contre `wrangler dev --test-scheduled` ; `fonts/` aussi. L'aperçu de l'application (`src/album-art.ts`) et la consigne de Claude (`album_art.rs`) lisent `album.html` directement : garder `window.S8`, `defects()`, les noms de classes, et les lignes `const CHOICE` / `const TYPE` (relues par l'application). Essais `live::` l'un après l'autre (`--test-threads=1`) : chacun lance le ménage du serveur à une date future et effacerait les photos d'un autre.
9. **[2026-12-30] GitHub refuse l'envoi : l'installeur Windows se fabrique aussi ici (12 min)**
   Do instead: `CARGO_TARGET_DIR=<hors du dépôt> npx tauri build --target x86_64-pc-windows-gnu --bundles nsis --config '{"version":"…","bundle":{"createUpdaterArtifacts":false}}'`, avec un numéro plus petit que la prochaine version publiée pour que la mise à jour automatique passe ensuite. Pas de version Mac possible ici.

## Shell & Command Reliability
1. **[2026-12-23] Dans `public/studio8/index.html`, plusieurs instructions tiennent sur une même ligne**
   Do instead: n'y jamais ajouter de commentaire `//` (il efface la suite de la ligne, rendu noir) ; écrire `/* … */`, puis refaire un rendu avant de conclure.
2. **[2026-12-23] Ne pas modifier les sources pendant un essai navigateur ou un build**
   Do instead: finir l'essai, puis éditer, puis relancer vite avant un essai qui importe des modules ; pour un essai en parallèle, servir une copie du fichier sur un autre port.
3. **[2026-12-23] GraphQL GitHub est bloqué ; suppression/édition de releases aussi**
   Do instead: `gh api` en REST uniquement ; ne pas tenter de modifier une release.
4. **[2026-12-23] `innerText` d'un `<select>` ne contient pas le texte des options sous WebKit**
   Do instead: lire `selectedOptions[0].textContent`.
5. **[2026-12-24] Sous WebKit, une boucle par pixel dans une fonction `async` n'est pas accélérée (19 s au lieu de 3 s pour 24 Mpx)**
   Do instead: mettre la boucle dans une petite fonction ordinaire appelée par la fonction `async`.
6. **[2026-12-25] Export vidéo sous WKWebView : pas de « Safari » dans l'identité de la page, `setTimeout` presque arrêté quand la fenêtre est cachée, et l'encodeur d'Apple baisse son débit s'il est nourri plus vite que le temps réel**
   Do instead: reconnaître Apple par `AppleWebKit` sans Chrome ; attendre avec `MessageChannel` ; corriger le débit par `configure` à une image clé ; mesurer fenêtre visible.

7. **[2026-12-25] wine plante (« free(): invalid pointer ») avec l'environnement de la session**
   Do instead: le lancer par `env -i PATH=… HOME=… DISPLAY=… /usr/lib/wine/wine64` ; Xvfb + llvmpipe donnent OpenGL 4.5, assez pour essayer le plugin.
8. **[2026-12-25] `ps | grep | xargs kill` tue mon propre shell**
   Do instead: garder le numéro du programme au lancement et n'arrêter que lui.
9. **[2027-01-02] La corbeille du Mac par le Finder est lente, parfois refusée, et ne se vide pas depuis l'application**
   Do instead: « Faire de la place » passe par `corbeille.rs` (mis de côté sur le disque, remettable) ; ailleurs `files::bin`. Touche « supprimer » du Mac = `Backspace`.

## Domain Behavior Guardrails
1. **[2026-12-23] Aucune clé, aucun jeton, aucune donnée personnelle dans le dépôt (il est public)**
   Do instead: clés uniquement dans les réglages de l'application ; relire chaque fichier ajouté avant commit.
2. **[2026-12-23] Tout réglage à zéro doit laisser l'image inchangée**
   Do instead: contrôler le neutre par le calcul ou par capture à chaque nouvel outil (DCTL, Looks).
3. **[2026-12-23] Le DCTL exporté par Looks doit suivre le rendu de l'application**
   Do instead: quand un outil de Looks change (halation, grain…), accorder les paramètres exportés (`p_Hal…`) dans la même passe.

4. **[2026-12-23] Mode connecté : ne jamais supposer qu'il y a une carte dans l'appareil**
   Do instead: Nikon a deux réglages de destination (`capturetarget` pour le déclenchement à distance, `recordingmedia` pour le bouton du boîtier) : régler les deux ; pas de `--filename` avec `%C`, il fait refuser la visée ; tester sur l'appareil réel. Visée noire en studio = l'appareil simule l'exposition sans le flash (`unblind` dans tether.rs). Ne jamais refuser de démarrer parce que Capture One ou Lightroom est ouvert : essayer, puis proposer « Prendre l'appareil ». Les habitudes du photographe passent par `src/learn.ts` (copies, exports) et `habits.rs` (place des imports).
5. **[2026-12-23] Un outil de couleur par teinte emporte la peau et les lèvres**
   Do instead: tenir compte aussi de l'intensité (saturation / lumière) et vérifier le visage en gros plan sur une peau foncée.
6. **[2027-01-01] Montage : transitions, mouvements, titres et polices sont dans `public/studio8/mouvement.js` (même espace de noms que la page)**
   Do instead: avant d'y ajouter une fonction, chercher son nom dans `index.html` (`ttAnim` en double rendait les animations muettes) ; un effet = une ligne dans `TRX`, `MVX`, `TTIN`, `TTLP`, `TTST` ou `TTM2` ; vérifier aperçu = fichier exporté.
7. **[2027-01-01] `public/studio8/clip.js` : effets de plan et transitions façon clip ; dans un programme graphique, `pow()` d'un nombre négatif change selon la carte**
   Do instead: multiplier (`a*a*a`) ; un effet « who » a besoin de la silhouette (`s8Suivi`, ordinateur seulement) et doit laisser l'image intacte sans elle.
8. **[2027-01-01] Un encodeur vidéo peut réussir l'essai puis lâcher en plein export**
   Do instead: garder la relance automatique (`REC.cf`, `HQT`) et lire la taille du fichier rendu avant de dire que l'export marche.

## User Directives
1. **[2027-01-01] Tout en français, niveau débutant, une question à la fois, SANS note vocale : lire fatigue l'utilisateur, qui préfère l'appel vocal en direct**
   Do instead: ne plus envoyer de MP3 (consigne du 1er janvier, remplace celle du 31 décembre) ; répondre en quelques phrases courtes et parlées, avec les liens utiles. Appel : bouton « Parler à Claude » de la session, c'est l'utilisateur qui le lance.
2. **[2026-12-23] Économiser le crédit : modèle le plus coûteux seulement quand c'est nécessaire**
   Do instead: confier les tâches routinières (relectures, inventaires, corrections cadrées) à des assistants moins coûteux ; garder le modèle principal pour la science des couleurs et les décisions.
3. **[2027-01-01] Améliorer l'application de soi-même, sans attendre la demande ; proposer les nouveautés qui sortent**
   Do instead: à chaque séance, relire un morceau du code et corriger ce qui cloche (branche de travail), regarder ce qui sort ailleurs (montage, photo, IA) et proposer une nouveauté en une phrase. Revoir ainsi TOUS les outils de Looks, sans exception. Publier sur `main` reste soumis au feu vert, version par version.
4. **[2026-12-25] Plugin DaVinci Resolve commencé à la demande de l'utilisateur, Windows d'abord (`plugin-resolve/`)**
   Do instead: le moteur vient de Looks sans copie ; après un changement de Looks, refabriquer avec `construire.sh`, puis comparer (`essais/`). Essayer aussi la fenêtre et `hote.exe … @ cuda @` : une fonction ajoutée à Looks peut manquer au plugin (bouchons dans `src/pont.js`). Menus : `ordre.json`, ajouts à la fin seulement. L'inspecteur de Resolve doit réagir comme Looks : toucher un réglage allume l'outil, jamais de réglage grisé, titres de Looks = dossiers, chaque famille aussi en effet séparé. Mac et Premiere Pro ensuite. Mac : `construire-mac.sh` depuis Linux (zig). Copier les deux installeurs dans `plugin-resolve/telecharger/` et mettre à jour la page « Nos logiciels Studio 8 » à chaque version.
5. **[2026-12-23] Prévenir dès qu'une version est en ligne**
   Do instead: surveiller le build en arrière-plan et l'annoncer en une phrase.
6. **[2026-12-24] Pas d'application dans l'application : Looks parle à tous les onglets**
   Do instead: Looks s'ouvre sur la photo courante de Trier ou de la Bibliothèque (`LookHost` dans main.ts), notes et sélection passent par eux ; tout nouvel outil photo suit ce chemin, jamais un écran à part.
7. **[2026-12-24] Développer et Retouche (IA comprise) retirés à la demande de l'utilisateur, pas au niveau**
   Do instead: ne pas les remettre sans demande ; le code est dans git au commit aa7a78a. Seuls les masques intelligents sont revenus, sur demande, DANS Looks (`src/masques/`, un masque = un nœud). De même la retouche du visage : une seule tuile « Visage » de Looks (`src/visage/`), photo et vidéo, tout en gains (jamais d'ajout constant : la peau foncée griserait).
8. **[2026-12-24] Pellicules « Argentique » de Looks calculées depuis les fiches techniques (données MIT de spectral_film_lut)**
   Do instead: données refaites par `scripts/pellicules-donnees.py` (lecture seule, jamais exécuter ce projet), moteur `argLut` dans `public/studio8/index.html`, contrôle `node scripts/pellicules-verifier.cjs` ; nouvelles pellicules toujours à la FIN de STOCKS (index utilisé par les DCTL).
9. **[2026-12-31] Plugin Photoshop natif demandé (`plugin-photoshop/`) : agir en direct sur la photo ouverte, sans aller-retour de fichier**
   Do instead: panneau UXP fabriqué par `node plugin-photoshop/construire.mjs` à partir de Looks ; après un changement de Looks, refabriquer puis relancer `essais/`. Capture One ne permet pas l'équivalent : clic droit « Ouvrir dans Capture One » (l'utilisateur travaille en sessions).
10. **[2026-12-31] Écran « fouillis », « n'importe quel enfant de 10 ans doit s'y retrouver » : affichage simple par défaut, complet au choix**
   Do instead: toute nouvelle action va dans « Plus ▾ » ou « Affichage ▾ », jamais un bouton de plus dans la barre ; toute nouvelle vue doit suivre sur le deuxième écran (`src/ecrans.ts`). un bouton secondaire porte la classe `av` (et `data-g`, `data-nom`) dans une zone `.zone` : il passe tout seul dans « Plus d'options » (`ranges` dans menu.ts) ; `.si` = seulement en simple, `.co` = seulement en complet. Un nouvel écran a sa phrase dans `AIDE` (main.ts). Essais écrits pour l'ancien écran : ouvrir la démo avec `?complet`. Un écran de saisie se fait en questions numérotées (`.pas`), le reste dans « Plus d'options » (`details.imp-plus`), un seul bouton doré en bas (`.imp-go`) qui dit ce qui manque ; dans Looks, `.cmpl`/`.simp` = deux textes, et `motSimple()` enlève « nœud » et « étalonnage ». Sur iPad (`cloud/ipad/`, la même page + `ipad.css`/`ipad.js`) : fenêtres inspirées de DaVinci sur iPad, couché ET debout, à regarder dans les deux sens avant chaque livraison.
