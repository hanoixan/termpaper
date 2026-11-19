; Termpaper's hooks into Tauri's NSIS installer (tauri.windows.conf.json bundle.windows.nsis.installerHooks),
; included after Tauri's utils.nsh.
;
; Closing Termpaper: Tauri's CheckIfAppIsRunning (utils.nsh) ends the app through the Restart Manager,
; forcibly, without its saving anything. It is replaced here, for the installer and the uninstaller alike,
; by Termpaper's own (src-tauri/src/installer.rs): only the processes whose program is exactly
; $INSTDIR\termpaper.exe are touched: not the uninstaller, which runs from there, and never a termpaper.exe
; by its name, so copies run from other folders (dev and release builds) go on
; running. The app is asked to save its window sets and quit; what is left after a while is ended once the
; user agrees (at once in silent and passive mode). After an install in silent or passive mode Termpaper is
; started again as it was (`relaunch`); in the installer's own window its finish page's Run starts it, and
; either way its windows come back (updates.rs, the restore mark).
;
; The steps are run by a copy of termpaper.exe in $PLUGINSDIR: the installer's own new one, or, in the
; uninstaller, the installed one.

!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executablePath productName
  !insertmacro TermpaperClose
!macroend

; $PLUGINSDIR\termpaper-installer.exe: the program that runs the steps.
!macro TermpaperHelper
  InitPluginsDir
  !ifdef __UNINSTALL__
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      CopyFiles /SILENT "$INSTDIR\${MAINBINARYNAME}.exe" "$PLUGINSDIR\termpaper-installer.exe"
    ${EndIf}
  !else
    File "/oname=$PLUGINSDIR\termpaper-installer.exe" "${MAINBINARYSRCPATH}"
  !endif
!macroend

; Closes the Termpaper running from $INSTDIR, if one runs: asked first in the installer's window.
!macro TermpaperClose
  !define TPID ${__LINE__}
  !insertmacro TermpaperHelper
  ${If} ${FileExists} "$PLUGINSDIR\termpaper-installer.exe"
    ClearErrors
    ExecWait '"$PLUGINSDIR\termpaper-installer.exe" --installer list "$INSTDIR"' $0
    ${IfNot} ${Errors}
    ${AndIf} $0 = 1
      ${IfNot} ${Silent}
      ${AndIf} $PassiveMode <> 1
        !ifdef __UNINSTALL__
          MessageBox MB_OKCANCEL|MB_ICONINFORMATION "$(termpaperRunningUninstall)" IDOK tp_close_${TPID}
        !else
          MessageBox MB_OKCANCEL|MB_ICONINFORMATION "$(termpaperRunningInstall)" IDOK tp_close_${TPID}
        !endif
        Abort "$(termpaperNotClosed)"
      ${EndIf}
      tp_close_${TPID}:
      DetailPrint "$(termpaperClosing)"
      ExecWait '"$PLUGINSDIR\termpaper-installer.exe" --installer close "$INSTDIR"' $0
      ${If} $0 <> 0
        ${IfNot} ${Silent}
        ${AndIf} $PassiveMode <> 1
          MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(termpaperStillRunning)" IDOK tp_kill_${TPID}
          Abort "$(termpaperNotClosed)"
        ${EndIf}
        tp_kill_${TPID}:
        ExecWait '"$PLUGINSDIR\termpaper-installer.exe" --installer kill "$INSTDIR"' $0
        ${If} $0 <> 0
          Abort "$(termpaperNotClosed)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ; An uninstall starts nothing again: what a close left for a start again goes (a silent install
    ; within the hour would otherwise start the app it finds there). An upgrade's uninstall loses nothing
    ; by it: the installer's finish page starts the app then.
    !ifdef __UNINSTALL__
      ExecWait '"$PLUGINSDIR\termpaper-installer.exe" --installer forget "$INSTDIR"'
    !endif
    Delete "$PLUGINSDIR\termpaper-installer.exe"
  ${EndIf}
  !undef TPID
!macroend

; Silent or passive: the Termpaper closed for the install starts again as it was, unless /R asks the
; installer to start it (the updater's install: it passes the app's arguments itself). In the installer's
; window the finish page's Run starts it; what the close left for a start again goes.
!macro NSIS_HOOK_POSTINSTALL
  StrCpy $R9 "forget"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    ClearErrors
    ${GetOptions} $CMDLINE "/R" $R8
    ${If} ${Errors}
      StrCpy $R9 "relaunch"
    ${EndIf}
  ${EndIf}
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --installer $R9 "$INSTDIR"'
!macroend
