#!/bin/bash
# Fabrique l'application iPad sans signature (le store alternatif signe avec le compte Apple de la personne).
# Usage : construire.sh <dossier de sortie> [simulateur]   — demande un Mac avec Xcode et Node.
set -euo pipefail
ici="$(cd "$(dirname "$0")" && pwd)"; sortie="$1"; mode="${2:-ipad}"
app="$sortie/$mode/Payload/Studio8.app"; mkdir -p "$app"
node "$ici/../cloud/ipad/assembler.mjs"
cp -R "$ici/../cloud/ipad/site" "$app/site"; cp "$ici/Info.plist" "$app/Info.plist"
for t in "AppIcon60x60@2x 120" "AppIcon60x60@3x 180" "AppIcon76x76@2x~ipad 152" "AppIcon83.5x83.5@2x~ipad 167"; do
  set -- $t; sips -s format png -z "$2" "$2" "$ici/../cloud/ipad/page/icon-512.png" --out "$app/$1.png" >/dev/null
done
if [ "$mode" = simulateur ]; then
  cp "$ici/essai.js" "$app/"; sdk=iphonesimulator; cible="$(uname -m)-apple-ios16.4-simulator"; opts="-D ESSAI"
else sdk=iphoneos; cible=arm64-apple-ios16.4; opts=""; fi
xcrun -sdk "$sdk" swiftc -O -parse-as-library -target "$cible" $opts "$ici/Studio8.swift" -o "$app/Studio8"
if [ "$mode" = simulateur ]; then codesign -s - "$app"; else (cd "$sortie/$mode" && zip -qry ../Studio-8-iPad.ipa Payload); fi
