; Installeur du plugin DaVinci Resolve (Windows). makensis -DDOSSIER=<dossier de travail> -DVERSION=x installeur.nsi
Unicode true
Name "Sixtine Studio 8 pour DaVinci Resolve"
OutFile "${DOSSIER}/Sixtine-Studio-8-Resolve-Windows.exe"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
!include MUI2.nsh
!include x64.nsh
!define CLE "Software\Microsoft\Windows\CurrentVersion\Uninstall\SixtineStudio8Resolve"
!define MUI_ICON "../src-tauri/icons/icon.ico"
!define MUI_UNICON "../src-tauri/icons/icon.ico"
!define MUI_WELCOMEPAGE_TITLE "Sixtine Studio 8 pour DaVinci Resolve"
!define MUI_WELCOMEPAGE_TEXT "Vos looks, dans Resolve : pellicules, halation, grain, objectifs et couleurs.$\r$\n$\r$\nFermez DaVinci Resolve avant de continuer."
!define MUI_FINISHPAGE_TITLE "C'est installé"
!define MUI_FINISHPAGE_TEXT "Ouvrez DaVinci Resolve, page Étalonnage (Color).$\r$\n$\r$\nDans Effets (en haut à droite), cherchez « Looks », puis glissez-le sur un node.$\r$\n$\r$\nS'il n'apparaît pas : DaVinci Resolve > Préférences > Plugins vidéo, et cochez SixtineStudio8."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "French"
VIProductVersion "${VERSION}.0.0"
VIAddVersionKey /LANG=1036 "ProductName" "Sixtine Studio 8 pour DaVinci Resolve"
VIAddVersionKey /LANG=1036 "FileDescription" "Installeur du plugin Looks"
VIAddVersionKey /LANG=1036 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1036 "LegalCopyright" "Sixtine Studio 8"
Var LIEU
!macro LIEU
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Il faut Windows 64 bits."
    Abort
  ${EndIf}
  SetRegView 64
  StrCpy $LIEU "$COMMONFILES64\OFX\Plugins\SixtineStudio8.ofx.bundle"
!macroend
; Resolve ouvert garde le plugin verrouillé : on le dit, au lieu de laisser une moitié d'installation
!macro FERME F
  ${If} ${FileExists} "$LIEU\Contents\Win64\SixtineStudio8.ofx"
    ${Do}
      ClearErrors
      FileOpen $0 "$LIEU\Contents\Win64\SixtineStudio8.ofx" a
      ${IfNot} ${Errors}
        FileClose $0
        ${ExitDo}
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "DaVinci Resolve est encore ouvert. Fermez-le, puis cliquez sur Réessayer." /SD IDCANCEL IDRETRY +2
      Abort
    ${Loop}
  ${EndIf}
!macroend
Function .onInit
  !insertmacro LIEU
FunctionEnd
Function un.onInit
  !insertmacro LIEU
FunctionEnd
Section
  !insertmacro FERME i
  SetOutPath "$LIEU\Contents\Win64"
  File "${DOSSIER}/SixtineStudio8.ofx"
  SetOutPath "$LIEU\Contents\Resources"
  File "/oname=com.sixtine.studio8.looks.png" "../src-tauri/icons/128x128.png"
  SetOutPath "$PROGRAMFILES64\Sixtine Studio 8 Resolve"
  WriteUninstaller "$OUTDIR\Desinstaller.exe"
  File "${DOSSIER}/LICENCES.txt"
  WriteRegStr HKLM "${CLE}" "DisplayName" "Sixtine Studio 8 pour DaVinci Resolve"
  WriteRegStr HKLM "${CLE}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${CLE}" "Publisher" "Sixtine Studio 8"
  WriteRegStr HKLM "${CLE}" "DisplayIcon" "$OUTDIR\Desinstaller.exe"
  WriteRegStr HKLM "${CLE}" "UninstallString" '"$OUTDIR\Desinstaller.exe"'
SectionEnd
Section "Uninstall"
  !insertmacro FERME u
  Delete "$LIEU\Contents\Win64\SixtineStudio8.ofx"
  Delete "$LIEU\Contents\Resources\com.sixtine.studio8.looks.png"
  RMDir "$LIEU\Contents\Win64"
  RMDir "$LIEU\Contents\Resources"
  RMDir "$LIEU\Contents"
  RMDir "$LIEU"
  Delete "$PROGRAMFILES64\Sixtine Studio 8 Resolve\LICENCES.txt"
  Delete "$PROGRAMFILES64\Sixtine Studio 8 Resolve\Desinstaller.exe"
  RMDir "$PROGRAMFILES64\Sixtine Studio 8 Resolve"
  DeleteRegKey HKLM "${CLE}"
SectionEnd
