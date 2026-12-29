#!/bin/bash
# Écrit les fiches (.tbd) qui disent à l'assembleur où le Mac range les quelques fonctions système du plugin.
set -euo pipefail;D=$1
fiche(){ mkdir -p "$(dirname "$1")";printf -- "--- !tapi-tbd\ntbd-version: 4\ntargets: [ x86_64-macos, arm64-macos ]\ninstall-name: '%s'\nexports:\n  - targets: [ x86_64-macos, arm64-macos ]\n    symbols: [ %s ]\n...\n" "$2" "$3" >"$1"; }
c(){ printf '_%s, ' "$@"|sed 's/, $//'; }
fiche "$D/OpenGL.framework/OpenGL.tbd" /System/Library/Frameworks/OpenGL.framework/Versions/A/OpenGL "$(c CGLChoosePixelFormat CGLCreateContext CGLSetCurrentContext CGLDestroyContext CGLDestroyPixelFormat glBindTexture glDeleteTextures glDisable glDrawArrays glGenTextures glGetError glGetIntegerv glGetString glPixelStorei glReadPixels glTexImage2D glTexParameteri glTexSubImage2D glViewport)"
fiche "$D/CoreFoundation.framework/CoreFoundation.tbd" /System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation "$(c CFUserNotificationDisplayAlert)"
fiche "$D/libobjc.tbd" /usr/lib/libobjc.A.dylib "$(c objc_getClass sel_registerName objc_msgSend objc_autoreleasePoolPush objc_autoreleasePoolPop)"
