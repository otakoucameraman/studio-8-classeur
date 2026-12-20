#!/usr/bin/env bash
# Range gphoto2 (et toutes ses bibliothèques) dans src-tauri/gphoto, pour qu'il
# soit livré à l'intérieur de Planche.app : rien à installer chez l'utilisateur.
# À lancer sur un Mac de la même architecture que l'app construite.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=src-tauri/gphoto
brew list gphoto2 >/dev/null 2>&1 || brew install gphoto2
brew list dylibbundler >/dev/null 2>&1 || brew install dylibbundler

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

# Vérification : plus aucune référence à Homebrew.
if otool -L "$OUT"/bin/gphoto2 "$OUT"/lib/*.dylib "$OUT"/camlibs/*.so "$OUT"/iolibs/*.so | grep -E '/(opt/homebrew|usr/local)/'; then
  echo "Des chemins Homebrew restent dans le paquet" >&2; exit 1
fi
CAMLIBS="$OUT/camlibs" IOLIBS="$OUT/iolibs" "$OUT/bin/gphoto2" --version | head -3
CAMLIBS="$OUT/camlibs" IOLIBS="$OUT/iolibs" "$OUT/bin/gphoto2" --list-cameras | head -3
du -sh "$OUT"
