# Sixtine Studio 8 dans Photoshop

Un panneau Photoshop (UXP, Photoshop 2025 ou plus récent, Mac et Windows) avec tous les outils Looks. Il agit sur la photo ouverte, sans fichier à envoyer ni à reprendre.

**Installer** : double-cliquer sur `Sixtine-Studio-8-Photoshop.ccx`, accepter dans Creative Cloud, puis Photoshop › Modules externes › Sixtine Studio 8. Il remplace l'ancien panneau « Studio 8 » (même identifiant).

## Ce qu'il pose sur la photo

Un groupe « Sixtine Studio 8 », tout en haut ; la photo dessous n'est jamais modifiée.

- **Couleur (Looks)** : calque de réglage natif « Consultation de couleurs », mis à jour pendant qu'on règle (table 33 × 33 × 33 dans le profil de la photo).
- **Grain et effets (Looks)** : grain, halation, glow, diffusion, objectif, prisme, netteté et usure dépendent des pixels voisins ; ils sont calculés en pleine définition dès qu'on lâche le curseur.

Une sélection en cours devient le masque du groupe. Un geste de curseur = une seule étape d'historique. Photos RVB, 8 ou 16 bits.

## Fabriquer et vérifier

    node plugin-photoshop/construire.mjs <sortie>
    NODE_PATH=$(npm root -g) node plugin-photoshop/essais/essai.mjs <sortie>/plugin <captures> [couleur geste effets secours documents captures]
    python3 -I plugin-photoshop/essais/icc.py <captures>/lut.icc

`src/main.js` parle à Photoshop, `src/page.js` conduit Looks, `src/pont.js` les relie, `src/icc.js` écrit la table de couleurs. Les essais passent par un faux Photoshop (`essais/faux-photoshop.js`) : ils ne remplacent pas un essai dans le vrai.

En cas de souci, le panneau écrit `journal.txt` dans son dossier de données (Adobe/UXP/PluginsStorage/…/com.studio8.photoshop/PluginData).
