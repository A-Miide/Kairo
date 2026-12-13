; Kairo's additions to the Windows installer (bundle.windows.nsis.installerHooks in tauri.conf.json).

; Windows keeps a pinned app's taskbar icon in its icon cache. An update replaces Kairo.exe, and the pinned icon could come
; back blank (church PC, 6 Dec 2026, after 4.9.0). After every install, ask Windows to reload icons, the pinned shortcut's
; first.
!macro NSIS_HOOK_POSTINSTALL
  StrCpy $0 "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${PRODUCTNAME}.lnk"
  IfFileExists $0 0 +2
    System::Call 'shell32::SHChangeNotify(i 0x00002000, i 0x0005, w r0, p 0)'   ; SHCNE_UPDATEITEM, SHCNF_PATHW
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'       ; SHCNE_ASSOCCHANGED, SHCNF_FLUSH
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
  Pop $0
!macroend
