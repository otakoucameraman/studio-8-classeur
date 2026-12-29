#!/bin/bash
# Fabrique le plugin Mac (Apple Silicon et Intel) depuis Linux : bash plugin-resolve/construire-mac.sh <dossier de travail>
# Il faut node, python3, cpio, llvm-lipo, les en-têtes OpenGL (libgl-dev) et zig (« pip install ziglang », puis ZIG="python3 -m ziglang").
# Aucun fichier d'Apple n'est nécessaire : mac/cadres.sh n'écrit que le nom des fonctions utilisées.
set -euo pipefail
I=$(cd "$(dirname "$0")" && pwd);mkdir -p "$1";T=$(cd "$1" && pwd);V=$(sed -n 's/^#define VERSION "\(.*\)"/\1/p' "$I/src/plugin.cpp");ZIG=${ZIG:-zig}
LIPO=$(command -v llvm-lipo||ls /usr/lib/llvm*/bin/llvm-lipo|tail -1)
prendre(){ [ -d "$T/$1" ]||{ mkdir -p "$T/$1.tmp";curl -fsSL "https://codeload.github.com/$2"|tar xz -C "$T/$1.tmp" --strip-components=1;mv "$T/$1.tmp" "$T/$1"; }; }
prendre qjs quickjs-ng/quickjs/tar.gz/refs/tags/v0.10.1
prendre ofx AcademySoftwareFoundation/openfx/tar.gz/4249fe1b590a7e65caf4b1e4693b6b53220703f5
node "$I/construire.mjs" "$T/gen"
mkdir -p "$T/gl";cp -r /usr/include/GL /usr/include/KHR "$T/gl/";bash "$I/mac/cadres.sh" "$T/cadres"
cd "$T";O="-O2 -fvisibility=hidden -D_GNU_SOURCE"
for a in aarch64 x86_64;do
  mkdir -p $a;C="-target $a-macos.11.0"
  for f in quickjs libregexp libunicode cutils xsum;do [ -f $a/$f.o ]&&continue;$ZIG cc $C $O -w -DNDEBUG -c qjs/$f.c -o $a/$f.o & done
  for f in moteur plugin fenetre mac;do $ZIG c++ $C $O -std=c++17 -Wall -Wno-misleading-indentation -Wno-unused-function -Iqjs -Iofx/include -Igen -Igl -c "$I/src/$f.cpp" -o $a/$f.o & done
done;for j in $(jobs -p);do wait $j;done
for a in aarch64 x86_64;do C="-target $a-macos.11.0 -F$T/cadres -L$T/cadres"
  $ZIG c++ $C -shared -s -Wl,-install_name,@rpath/SixtineStudio8.ofx -o $a/SixtineStudio8.ofx $a/{moteur,plugin,fenetre,mac,quickjs,libregexp,libunicode,cutils,xsum}.o -framework OpenGL -framework CoreFoundation -lobjc
  $ZIG c++ $C -O2 -std=c++17 -s -Iofx/include "$I/essais/hote.cpp" -o $a/Essai;done
B=SixtineStudio8.ofx.bundle;mkdir -p $B/Contents/MacOS $B/Contents/Resources
$LIPO -create {aarch64,x86_64}/SixtineStudio8.ofx -output $B/Contents/MacOS/SixtineStudio8.ofx;$LIPO -create {aarch64,x86_64}/Essai -output Essai
sed "s/VERSION/$V/g" "$I/mac/Info.plist" >$B/Contents/Info.plist
{ echo "Sixtine Studio 8 pour DaVinci Resolve utilise :";echo;echo "=== QuickJS-ng ===";cat qjs/LICENSE;echo;echo "=== OpenFX (en-têtes) ===";cat ofx/LICENSE* 2>/dev/null;} >$B/Contents/Resources/LICENCES.txt
python3 "$I/mac/installeur.py" "$T/$B" "$V" "$T/Sixtine-Studio-8-Resolve-Mac-$V.pkg";ls -la "$T"/*.pkg
