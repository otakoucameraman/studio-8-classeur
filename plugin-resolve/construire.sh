#!/bin/bash
# Fabrique le plugin Windows : bash plugin-resolve/construire.sh <dossier de travail>
# Il faut node, x86_64-w64-mingw32-g++ et makensis. Les briques (QuickJS, en-têtes OpenFX) sont téléchargées une fois, à version fixe.
set -euo pipefail
I=$(cd "$(dirname "$0")" && pwd);mkdir -p "$1";T=$(cd "$1" && pwd)
prendre(){ [ -d "$T/$1" ]||{ mkdir -p "$T/$1.tmp";curl -fsSL "https://codeload.github.com/$2"|tar xz -C "$T/$1.tmp" --strip-components=1;mv "$T/$1.tmp" "$T/$1"; }; }
prendre qjs quickjs-ng/quickjs/tar.gz/refs/tags/v0.10.1
prendre ofx AcademySoftwareFoundation/openfx/tar.gz/4249fe1b590a7e65caf4b1e4693b6b53220703f5
node "$I/construire.mjs" "$T/gen"
CC=x86_64-w64-mingw32-gcc;O="-O2 -D_WIN32_WINNT=0x0A00 -D__USE_MINGW_ANSI_STDIO=1 -D_GNU_SOURCE";cd "$T"
for f in quickjs libregexp libunicode cutils xsum;do [ -f $f.o ]&&continue;$CC $O -w -DNDEBUG -DWIN32_LEAN_AND_MEAN -c qjs/$f.c -o $f.o & done
for f in moteur plugin fenetre;do x86_64-w64-mingw32-g++ $O -std=c++17 -Wall -Wno-cast-function-type -Wno-misleading-indentation -Iqjs -Iofx/include -Igen -c "$I/src/$f.cpp" -o $f.o & done
for j in $(jobs -p);do wait $j;done
x86_64-w64-mingw32-g++ -shared -static -s -o SixtineStudio8.ofx moteur.o plugin.o fenetre.o quickjs.o libregexp.o libunicode.o cutils.o xsum.o -lopengl32 -lgdi32 -lcomdlg32 -lws2_32 -ladvapi32
ls -la SixtineStudio8.ofx
# essai du plugin hors de Resolve, livré avec l'installeur
x86_64-w64-mingw32-g++ $O -std=c++17 -static -s -Iofx/include "$I/essais/hote.cpp" -o Essai.exe
x86_64-w64-mingw32-g++ $O -std=c++17 -static -s -municode -mwindows "$I/src/verifier.cpp" -o Verifier.exe -lversion -lole32 -lshell32 -ladvapi32
{ echo "Sixtine Studio 8 pour DaVinci Resolve utilise :";echo;echo "=== QuickJS-ng ===";cat qjs/LICENSE;echo;echo "=== OpenFX (en-têtes) ===";cat ofx/LICENSE* 2>/dev/null;} >LICENCES.txt
cd "$I" && makensis -V2 "-DDOSSIER=$T" -DVERSION=1.3 -INPUTCHARSET UTF8 installeur.nsi && ls -la "$T"/*Windows.exe
