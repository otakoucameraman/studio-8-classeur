; L'application s'appelait « Studio 8 Sélection » : sans ceci, l'ancienne resterait installée à côté de la nouvelle.
; Son désinstalleur enlève le programme et ses raccourcis ; les réglages (com.planche.tri) sont gardés.
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Studio 8 Sélection" "InstallLocation"
  ${If} $R0 != ""
    StrCpy $R1 $R0 1
    ${If} $R1 == '"'
      StrCpy $R0 $R0 -1 1
    ${EndIf}
    ${If} $R0 != $INSTDIR
    ${AndIf} ${FileExists} "$R0\uninstall.exe"
      StrCpy $R1 0
      ${If} ${FileExists} "$DESKTOP\Studio 8 Sélection.lnk"
        StrCpy $R1 1
      ${EndIf}
      ExecWait '"$R0\uninstall.exe" /S _?=$R0'
      Delete "$R0\uninstall.exe"
      RMDir "$R0"
      ; Une mise à jour ne crée pas de raccourci : on remet ceux qui viennent de partir, au nouveau nom.
      StrCpy $R2 $UpdateMode
      StrCpy $UpdateMode 0
      Call CreateOrUpdateStartMenuShortcut
      ${If} $R1 = 1
        Call CreateOrUpdateDesktopShortcut
      ${EndIf}
      StrCpy $UpdateMode $R2
    ${EndIf}
  ${EndIf}
!macroend
