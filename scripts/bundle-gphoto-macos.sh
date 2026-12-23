#!/usr/bin/env bash
# Range gphoto2 (et toutes ses bibliothèques) dans src-tauri/gphoto, pour qu'il
# soit livré à l'intérieur de Studio 8 Sélection.app : rien à installer chez l'utilisateur.
# À lancer sur un Mac de la même architecture que l'app construite.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=src-tauri/gphoto

check() {
  # Plus aucune référence à Homebrew, et le programme se lance (sed et non head : head le couperait en route).
  if otool -L "$OUT"/bin/gphoto2 "$OUT"/lib/*.dylib "$OUT"/camlibs/*.so "$OUT"/iolibs/*.so | grep -E '/(opt/homebrew|usr/local)/'; then
    echo "Des chemins Homebrew restent dans le paquet" >&2; exit 1
  fi
  CAMLIBS="$OUT/camlibs" IOLIBS="$OUT/iolibs" "$OUT/bin/gphoto2" --version | sed -n 1,3p
  CAMLIBS="$OUT/camlibs" IOLIBS="$OUT/iolibs" "$OUT/bin/gphoto2" --list-cameras | sed -n 1,3p
  du -sh "$OUT"
}

# Mac Intel : Homebrew n'y fournit plus de paquets tout faits et recompile tout pendant des heures,
# jusqu'à l'échec. On reprend le gphoto2 (2.5.32) déjà livré et vérifié dans notre version 0.1.44.
# shortcut: pilote Intel figé, à refabriquer si gphoto2 doit évoluer.
if [ "$(uname -m)" = x86_64 ]; then
  T=$(mktemp -d)
  curl -fsSL --retry 5 -o "$T/app.tgz" https://github.com/otakoucameraman/studio-8-classeur/releases/download/v0.1.44/Studio.8.Selection_x64.app.tar.gz
  echo "60fa1bd36cc0626733331776487c02bcba5c03ab3d3dc2b879780c5975c0e499  $T/app.tgz" | shasum -a 256 -c -
  tar xzf "$T/app.tgz" -C "$T"
  rm -rf "$OUT"
  cp -R "$T"/*.app/Contents/Resources/gphoto "$OUT"
  check
  exit 0
fi

export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1
# Homebrew peut échouer à « lier » un paquet sans rapport (python…) alors que gphoto2 est bien installé : on vérifie le résultat plutôt
# que le code de retour.
brew list gphoto2 >/dev/null 2>&1 || brew install gphoto2 || true
brew list dylibbundler >/dev/null 2>&1 || brew install dylibbundler || true
[ -x "$(brew --prefix gphoto2)/bin/gphoto2" ] || { echo "gphoto2 n'a pas pu être installé" >&2; exit 1; }
command -v dylibbundler >/dev/null || [ -x "$(brew --prefix dylibbundler)/bin/dylibbundler" ] || { echo "dylibbundler manquant" >&2; exit 1; }
export PATH="$(brew --prefix dylibbundler)/bin:$PATH"

rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/lib" "$OUT/camlibs" "$OUT/iolibs"
cp "$(brew --prefix gphoto2)/bin/gphoto2" "$OUT/bin/"
LG="$(brew --prefix libgphoto2)"
CAM=$(ls -d "$LG"/lib/libgphoto2/*/ | head -1)
IO=$(ls -d "$LG"/lib/libgphoto2_port/*/ | head -1)
cp "$CAM"*.so "$OUT/camlibs/"
cp "$IO"*.so "$OUT/iolibs/"
chmod -R u+w "$OUT"

# Toutes les dépendances vont dans lib/ ; chaque fichier les trouve par
# @loader_path/../lib (bin/, camlibs/, iolibs/ et lib/ sont voisins).
FIX=(-x "$OUT/bin/gphoto2")
for f in "$OUT"/camlibs/*.so "$OUT"/iolibs/*.so; do FIX+=(-x "$f"); done
dylibbundler -of -b -cd -ns "${FIX[@]}" -d "$OUT/lib" -p @loader_path/../lib

# Les fichiers modifiés doivent être re-signés (signature locale) pour se lancer.
find "$OUT" -type f \( -name '*.dylib' -o -name '*.so' -o -path '*/bin/*' \) -exec codesign --force -s - {} \;

check
