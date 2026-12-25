# Plugin DaVinci Resolve (Windows)

Le moteur de Looks (`public/studio8/index.html`), tel quel, dans un plugin OpenFX : `construire.mjs` extrait le moteur et la liste
des réglages, QuickJS l'exécute, OpenGL 3.3 calcule l'image. Un changement dans Looks arrive donc ici en refabriquant, sans rien recopier.

- Fabriquer : `bash plugin-resolve/construire.sh <dossier de travail>` (node, mingw-w64, makensis) → `Sixtine-Studio-8-Resolve-Windows.exe`.
- `ordre.json` : ordre des menus. Resolve enregistre un numéro : ne jamais réordonner ni retirer, les nouveautés vont à la fin.
- `src/pellicule.h` : `argLut` de Looks en C++ (vitesse). S'il change dans Looks, le changer ici.
- Essais : `essais/hote.cpp` (petit hôte, sous wine), `essais/looks.cjs` + `essais/ecart.py` (écart avec Looks), `essais/etats.mjs` (looks et copier-coller).
- Différence voulue avec l'application : « Garder l'exposition » est mesuré sur une charte de gris, pas sur chaque image, pour que le plan ne pompe pas.
- Non repris : masques, image de référence.
- En cas de souci sur un PC : `%TEMP%\studio8-resolve.txt` donne la carte graphique et l'erreur.
