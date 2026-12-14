; Termpaper's hooks into Tauri's NSIS installer (tauri.windows.conf.json bundle.windows.nsis.installerHooks),
; included after Tauri's utils.nsh.
;
; Closing Termpaper: Tauri's CheckIfAppIsRunning (utils.nsh) ends the app through the Restart Manager,
; forcibly, without its saving anything. It is replaced here, for the installer and the uninstaller alike,
; by Termpaper's own (src-tauri/src/installer.rs): only the processes whose program is
; $INSTDIR\termpaper.exe are asked to quit or ended: not the uninstaller, which runs from there, and never a
; termpaper.exe by its name, so copies run from other folders (dev and release builds) go on running. The
; app is asked to save its window sets and quit; what is left after a while is ended once the user agrees
; (at once in silent and passive mode).
;
; Starting it again: after an install in silent or passive mode Termpaper is started again as it was
; (`relaunch`); in the installer's own window its finish page's Run starts it, and either way its windows come
; back (updates.rs, the restore mark). An install or uninstall that stops after the app was closed (a step
; refused, a file that cannot be written) starts it again too, so it is never left closed.
;
; The steps are run by a copy of termpaper.exe in $PLUGINSDIR: the installer's own new one, or, in the
; uninstaller, the installed one. The folder is passed as "$INSTDIR\.", so a folder ending in a backslash
; (a drive's root) cannot escape its closing quote.

!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executablePath productName
  !insertmacro TermpaperClose
!macroend

!define TERMPAPER_HELPER "$PLUGINSDIR\termpaper-installer.exe"

; ${TERMPAPER_HELPER}: the program that runs the steps.
!macro TermpaperHelper
  InitPluginsDir
  !ifdef __UNINSTALL__
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      CopyFiles /SILENT "$INSTDIR\${MAINBINARYNAME}.exe" "${TERMPAPER_HELPER}"
    ${EndIf}
  !else
    File "/oname=${TERMPAPER_HELPER}" "${MAINBINARYSRCPATH}"
  !endif
!macroend

; The Termpaper a close ended, started again, then stop: the install or uninstall goes no further.
!macro TermpaperRelaunchAndAbort
  ExecWait '"${TERMPAPER_HELPER}" --installer relaunch "$INSTDIR\."'
  Abort "$(termpaperNotClosed)"
!macroend

; Closes the Termpaper running from $INSTDIR, if one runs: asked first in the installer's window.
!macro TermpaperClose
  !define TPID ${__LINE__}
  !insertmacro TermpaperHelper
  ${If} ${FileExists} "${TERMPAPER_HELPER}"
    ClearErrors
    ExecWait '"${TERMPAPER_HELPER}" --installer list "$INSTDIR\."' $0
    ${If} ${Errors}
      StrCpy $0 "not run"
    ${EndIf}
    ${If} $0 == 0
      ; None runs.
    ${ElseIf} $0 == 1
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
      ExecWait '"${TERMPAPER_HELPER}" --installer close "$INSTDIR\."' $0
      ${If} $0 <> 0
        ${IfNot} ${Silent}
        ${AndIf} $PassiveMode <> 1
          MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(termpaperStillRunning)" IDOK tp_kill_${TPID}
          !insertmacro TermpaperRelaunchAndAbort
        ${EndIf}
        tp_kill_${TPID}:
        ExecWait '"${TERMPAPER_HELPER}" --installer kill "$INSTDIR\."' $0
        ${If} $0 <> 0
          !insertmacro TermpaperRelaunchAndAbort
        ${EndIf}
      ${EndIf}
    ${Else}
      ; The check itself failed (its exit code, or it could not run): said, and asked in the window.
      DetailPrint "$(termpaperCheckFailed) ($0)"
      ${IfNot} ${Silent}
      ${AndIf} $PassiveMode <> 1
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(termpaperCheckFailed)$\n$\n$(termpaperCheckFailedAsk)" IDOK tp_checked_${TPID}
        Abort "$(termpaperNotClosed)"
      ${EndIf}
      tp_checked_${TPID}:
    ${EndIf}
  ${EndIf}
  !undef TPID
!macroend

; Silent or passive: the Termpaper closed for the install starts again as it was, unless /R asks the
; installer to start it (the updater's install: it passes the app's arguments itself). In the installer's
; window the finish page's Run starts it; what the close left for a start again goes.
;
; The install folder goes on the user's PATH (user_path.rs), so `termpaper` runs from any shell started after.
!macro NSIS_HOOK_POSTINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --installer path-add "$INSTDIR\."'
  StrCpy $R9 "forget"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    ClearErrors
    ${GetOptions} $CMDLINE "/R" $R8
    ${If} ${Errors}
      StrCpy $R9 "relaunch"
    ${EndIf}
  ${EndIf}
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --installer $R9 "$INSTDIR\."'
!macroend

; An uninstall starts nothing again: what its close left for a start again goes (a later silent install
; would otherwise start the app it finds there). An upgrade's uninstall loses nothing by it: the installer's
; finish page starts the app then.
;
; An uninstall that is not an upgrade's (/UPDATE) also stops Termpaper being the default terminal, putting
; back the one before (default_terminal.rs): Windows would otherwise hand console programs to a program
; that is gone. It takes the install folder off the user's PATH too.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} ${FileExists} "${TERMPAPER_HELPER}"
    ExecWait '"${TERMPAPER_HELPER}" --installer forget "$INSTDIR\."'
    ${If} $UpdateMode <> 1
      ExecWait '"${TERMPAPER_HELPER}" --default-terminal off'
      ExecWait '"${TERMPAPER_HELPER}" --installer path-remove "$INSTDIR\."'
    ${EndIf}
  ${EndIf}
!macroend

; An install or uninstall that failed after its close: the Termpaper it closed starts again (nothing is
; started when it closed none).
Function .onInstFailed
  ${If} ${FileExists} "${TERMPAPER_HELPER}"
    ExecWait '"${TERMPAPER_HELPER}" --installer relaunch "$INSTDIR\."'
  ${EndIf}
FunctionEnd

Function un.onUninstFailed
  ${If} ${FileExists} "${TERMPAPER_HELPER}"
    ExecWait '"${TERMPAPER_HELPER}" --installer relaunch "$INSTDIR\."'
  ${EndIf}
FunctionEnd
