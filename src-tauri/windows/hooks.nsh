; Kairo's additions to the Windows installer (bundle.windows.nsis.installerHooks in tauri.conf.json).

; Windows keeps a pinned app's taskbar icon in its icon cache. An update replaces Kairo.exe, and the pinned icon could come
; back blank (church PC, 6 Dec 2026, after 4.9.0). After every install, ask Windows to reload icons, the pinned shortcut's
; first.
!macro NSIS_HOOK_POSTINSTALL
  ; An update from the .msi install (lib.rs, updater): it runs without pages, so the page that would take the old copy off
  ; hasn't. The new copy is in by now; Windows asks once to let the old one go. Refused, the old copy stays beside it.
  ${If} ${Silent}
    Call FindWixInstall
    ${If} $R6 != ""
      StrCpy $1 $R6 "" 52   ; past "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\"
      ExecWait '"$SYSDIR\msiexec.exe" /x $1 /passive /norestart' $0
      ; Taking it off also clears what the two installs keep in the same place.
      WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR
      StrCpy $WixMode 1
      Call CreateOrUpdateStartMenuShortcut
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
  ${EndIf}

  StrCpy $0 "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${PRODUCTNAME}.lnk"
  IfFileExists $0 0 +2
    System::Call 'shell32::SHChangeNotify(i 0x00002000, i 0x0005, w r0, p 0)'   ; SHCNE_UPDATEITEM, SHCNF_PATHW
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'       ; SHCNE_ASSOCCHANGED, SHCNF_FLUSH
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
  Pop $0
!macroend
