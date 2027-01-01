# Plugin DaVinci Resolve (Windows et Mac)

Le moteur de Looks (`public/studio8/index.html`), tel quel, dans un plugin OpenFX : `construire.mjs` extrait le moteur et la liste
des réglages, QuickJS l'exécute, OpenGL 3.3 calcule l'image. Un changement dans Looks arrive donc ici en refabriquant, sans rien recopier.

- Fabriquer : `bash plugin-resolve/construire.sh <dossier de travail>` (node, mingw-w64, makensis) → `Sixtine-Studio-8-Resolve-Windows.exe`.
- Fabriquer pour Mac, depuis Linux : `ZIG="python3 -m ziglang" bash plugin-resolve/construire-mac.sh <dossier de travail>` → `Sixtine-Studio-8-Resolve-Mac-<version>.pkg` (Apple Silicon et Intel). Même code ; `src/compat.h` et `src/mac.cpp` remplacent les appels de Windows, `mac/` contient l'installeur. Le journal est dans `~/Library/Logs/studio8-resolve.txt`.
- La partie Linux de `src/mac.cpp` ne sert qu'aux essais : elle fait tourner ici le même code que sur Mac (moteur et fenêtre), sauf les boîtes de dialogue et OpenGL d'Apple.
- « Ouvrir Looks » : `src/fenetre.cpp` sert la page de Looks (plus `src/page.js` et `src/page.css`) sur 127.0.0.1, à une adresse secrète, et l'ouvre dans Edge ou Chrome sans barre d'adresse. L'image est la dernière que Resolve a fait calculer.
- `src/commun.js` : mesure de l'exposition, la même dans la fenêtre et dans le rendu.
- `src/verifier.cpp` : essai hors de Resolve, lancé à l'installation et depuis le menu Démarrer ; il pose un rapport sur le Bureau en cas de panne.
- Rien ne doit toucher à l'inspecteur dans `OfxActionCreateInstance` : Resolve crée une copie de l'effet par rendu.
- Panneau de Resolve : un dossier par outil, un par titre de l'outil, plus un menu par marque d'objectif et par famille de pellicule (`CATALOGUES`). Toucher un réglage allume son outil.
- Un même fichier contient l'effet complet « Looks » et un effet par famille (`FAMILLES` dans `src/plugin.cpp`, ajouts à la fin) : même moteur, seuls ses réglages sont montrés, et sa fenêtre ne montre qu'elle. Essai : `hote.exe plugin.ofx#9 …`.
- `ordre.json` : ordre des menus. Resolve enregistre un numéro : ne jamais réordonner ni retirer, les nouveautés vont à la fin.
- `src/pellicule.h` : `argLut` de Looks en C++ (vitesse). S'il change dans Looks, le changer ici.
- Essais : `essais/hote.cpp` (petit hôte, sous wine), `essais/looks.cjs` + `essais/ecart.py` (écart avec Looks), `essais/etats.mjs` (looks et copier-coller).
- Différence voulue avec l'application : « Garder l'exposition » est mesuré sur une charte de gris, pas sur chaque image, pour que le plan ne pompe pas.
- Non repris : masques, image de référence.
- Cartes NVIDIA : `src/cuda.h` reçoit les images de Resolve en mémoire CUDA et les passe à OpenGL sans revenir au processeur. Si le pont est refusé, l'image fait le tour par la mémoire ordinaire. `essais/nvcuda.cpp` est une fausse nvcuda.dll pour essayer ce chemin sans carte (`CUDA_HORS=1` : pont refusé) ; `hote.exe … @ cuda @` compare les deux chemins. Jamais essayé ici sur une vraie carte.
- En cas de souci sur un PC : `%TEMP%\studio8-resolve.txt` donne la carte graphique et l'erreur.
