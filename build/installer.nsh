; Meridian Launcher uninstaller customization.
;
; The launcher is built as a one-click installer, but the uninstaller only gets
; the hidden "instfiles" page in that mode.  During the uninstaller build we
; drop ONE_CLICK so the uninstaller uses the assisted page flow (welcome /
; options -> progress -> finish) while the installer itself stays one-click.

!ifdef BUILD_UNINSTALLER
  !ifdef ONE_CLICK
    !undef ONE_CLICK
  !endif
  ; The assisted uninstaller UI references setInstallModePerAllUsers, which is
  ; normally defined for assisted/per-machine builds.  Our install is per-user,
  ; so the mode page itself skips, but the macro still has to compile.
  !define INSTALL_MODE_PER_ALL_USERS_REQUIRED

  !include "LogicLib.nsh"
  !include "WinMessages.nsh"
  !include "FileFunc.nsh"
  !include "nsDialogs.nsh"
  !include "assisted-messages.nsh"

  ; electron-builder's common.nsh turns the details pane off.  The uninstaller
  ; runs after that include, so switch the details pane back on here to show
  ; the live deletion log under the progress bar.
  !macro customHeader
    ShowUninstDetails show
  !macroend

  Var MeridianFullCleanup
  Var MeridianTotalFiles
  Var MeridianProcessedFiles
  Var MeridianDeletedFiles
  Var MeridianWelcomeCheckbox
  Var MeridianWelcomeHint
  Var MeridianFinishText

  ; Read the internal --delete-app-data flag (used by the updater / unattended
  ; uninstall).  Regular interactive uninstalls always start unchecked.
  !macro customUnInit
    StrCpy $MeridianFullCleanup "0"

    ClearErrors
    ${GetParameters} $R0
    ${GetOptions} $R0 "--delete-app-data" $R1
    ${IfNot} ${Errors}
      StrCpy $MeridianFullCleanup "1"
    ${EndIf}

    !ifdef DELETE_APP_DATA_ON_UNINSTALL
      ${IfNot} ${isUpdated}
        StrCpy $MeridianFullCleanup "1"
      ${EndIf}
    !endif
  !macroend

  ; The stock electron-builder check spawns PowerShell several times.  With the
  ; assisted uninstaller that would leave an empty progress page for seconds
  ; before the first file is touched, so use nsProcess instead (fast, local).
  !macro customCheckAppRunning
    StrCpy $R1 0
    MeridianCheckLoop:
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 != 0
        Goto MeridianCheckDone
      ${EndIf}

      ${If} ${isUpdated}
        ${If} $R1 == 0
          Sleep 700
          ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
          ${If} $R0 != 0
            Goto MeridianCheckDone
          ${EndIf}
        ${EndIf}
      ${ElseIf} $R1 == 0
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK MeridianStopProcess
        Quit
      ${EndIf}

      MeridianStopProcess:
      ${If} $R1 == 0
        DetailPrint "$(appClosing)"
      ${EndIf}
      ${nsProcess::CloseProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      Sleep 400
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 == 0
        ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
        Sleep 300
        ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${EndIf}
      ${If} $R0 != 0
        Goto MeridianCheckDone
      ${EndIf}

      IntOp $R1 $R1 + 1
      ${If} $R1 >= 2
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY MeridianCheckLoop
        Quit
      ${EndIf}
      Sleep 500
      Goto MeridianCheckLoop
    MeridianCheckDone:
  !macroend

  ; Welcome page with the optional full-cleanup checkbox.
  !macro customUnWelcomePage
    !define MUI_WELCOMEPAGE_TITLE "Удаление Meridian Launcher"
    !define MUI_WELCOMEPAGE_TEXT "Мастер удалит Meridian Launcher с этого компьютера.$\r$\n$\r$\nПеред продолжением закройте лаунчер и Minecraft."
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.MeridianWelcomeShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.MeridianWelcomeLeave

    Function un.MeridianWelcomeShow
      ${NSD_CreateLabel} 131u 128u 164u 42u "Будут удалены настройки, скины, скачанный Minecraft, моды и миры. Отменить это действие нельзя."
      Pop $MeridianWelcomeHint
      SetCtlColors $MeridianWelcomeHint "0x555555" "FFFFFF"

      ${NSD_CreateCheckbox} 120u 112u 175u 12u "Удалить полностью все файлы лаунчера"
      Pop $MeridianWelcomeCheckbox
      SetCtlColors $MeridianWelcomeCheckbox "000000" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $MeridianWelcomeCheckbox, p 0, i 0, i 0, i 0, i 0, i 0x0003)'

      ${If} $MeridianFullCleanup == "1"
        SendMessage $MeridianWelcomeCheckbox ${BM_SETCHECK} ${BST_CHECKED} 0
      ${EndIf}

      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:Удалить"
    FunctionEnd

    Function un.MeridianWelcomeLeave
      ${NSD_GetState} $MeridianWelcomeCheckbox $0
      StrCpy $MeridianFullCleanup $0
    FunctionEnd

    !insertmacro MUI_UNPAGE_WELCOME
  !macroend

  ; Finish page: plain text only (no stats panel).
  !macro customUninstallPage
    !define MUI_FINISHPAGE_TITLE "Удаление завершено"
    !define MUI_FINISHPAGE_TEXT ""
    !define MUI_FINISHPAGE_BUTTON "Закрыть"
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.MeridianFinishShow

    Function un.MeridianFinishShow
      ${If} $MeridianFullCleanup == "1"
        StrCpy $0 "Meridian Launcher и все файлы лаунчера удалены с компьютера."
      ${Else}
        StrCpy $0 "Meridian Launcher удалён с компьютера.$\r$\nНастройки, скины и скачанный Minecraft сохранены."
      ${EndIf}

      ${NSD_CreateLabel} 120u 45u 172u 84u "$0"
      Pop $MeridianFinishText
      SetCtlColors $MeridianFinishText "000000" "FFFFFF"
    FunctionEnd

    !insertmacro MUI_UNPAGE_FINISH
  !macroend

  ; Set progress bar position ($0 = percent).  Preserves all registers.
  ; The progress bar (ID 1004) lives on the inner MUI instfiles dialog, so it
  ; is reached through the "#32770" child of $HWNDPARENT.  The bar's range is
  ; switched to 0..100 because NSIS otherwise uses a much larger scale.
  Function un.MeridianSetProgress
    Push $1
    Push $2
    StrCpy $1 $0
    FindWindow $2 "#32770" "" $HWNDPARENT
    StrCmp $2 0 +4
      GetDlgItem $2 $2 1004
      StrCmp $2 0 +2
        SendMessage $2 0x0406 0 100
        SendMessage $2 ${PBM_SETPOS} $1 0
    Pop $2
    Pop $1
  FunctionEnd

  ; Count files recursively.  $0 = directory, called with the path on the stack.
  Function un.MeridianCountDir
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4

    StrCpy $1 "$0\*.*"
    FindFirst $2 $3 "$1"
    CountLoop:
      StrCmp $3 "" CountDone
      StrCmp $3 "." CountNext
      StrCmp $3 ".." CountNext
      StrCpy $4 "$0\$3"
      IfFileExists "$4\*.*" CountIsDir CountIsFile
    CountIsDir:
      Push "$4"
      Call un.MeridianCountDir
      Goto CountNext
    CountIsFile:
      IntOp $MeridianTotalFiles $MeridianTotalFiles + 1
    CountNext:
      FindNext $2 $3
      Goto CountLoop

    CountDone:
      FindClose $2
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
  FunctionEnd

  ; Delete files recursively with live progress.  $0 = directory, path on stack.
  Function un.MeridianDeleteDir
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4

    StrCpy $1 "$0\*.*"
    FindFirst $2 $3 "$1"
    DeleteLoop:
      StrCmp $3 "" DeleteDone
      StrCmp $3 "." DeleteNext
      StrCmp $3 ".." DeleteNext
      StrCpy $4 "$0\$3"
      IfFileExists "$4\*.*" DeleteIsDir DeleteIsFile
    DeleteIsDir:
      Push "$4"
      Call un.MeridianDeleteDir
      Goto DeleteNext
    DeleteIsFile:
      Delete "$4"
      IfFileExists "$4" 0 DeleteFileGone
        SetFileAttributes "$4" NORMAL
        Delete "$4"
      DeleteFileGone:
      IfFileExists "$4" 0 DeleteFileRemoved
        Goto DeleteFileCounted
      DeleteFileRemoved:
        IntOp $MeridianDeletedFiles $MeridianDeletedFiles + 1
      DeleteFileCounted:
      Call un.MeridianUpdateProgress
    DeleteNext:
      FindNext $2 $3
      Goto DeleteLoop

    DeleteDone:
      FindClose $2
      RMDir "$0"
      ClearErrors
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
  FunctionEnd

  ; Advance progress bar and update the status line.  Preserves all registers.
  Function un.MeridianUpdateProgress
    Push $0
    Push $1
    Push $2

    IntOp $MeridianProcessedFiles $MeridianProcessedFiles + 1

    ${If} $MeridianTotalFiles > 0
      IntOp $0 $MeridianProcessedFiles * 100
      IntOp $0 $0 / $MeridianTotalFiles
      ${If} $0 > 100
        StrCpy $0 100
      ${EndIf}
    ${Else}
      StrCpy $0 100
    ${EndIf}

    FindWindow $1 "#32770" "" $HWNDPARENT
    StrCmp $1 0 +3
      GetDlgItem $1 $1 1004
      StrCmp $1 0 +2
        SendMessage $1 ${PBM_SETPOS} $0 0

    IntOp $2 $MeridianProcessedFiles % 25
    ${If} $2 == 0
    ${OrIf} $MeridianProcessedFiles == $MeridianTotalFiles
      DetailPrint "Удаление файлов: $MeridianProcessedFiles из $MeridianTotalFiles"
    ${EndIf}

    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Count all files that are about to be removed.
  Function un.MeridianCountTargets
    Push $0

    ${If} $INSTDIR != ""
    ${AndIf} ${FileExists} "$INSTDIR\*.*"
      Push "$INSTDIR"
      Call un.MeridianCountDir
    ${EndIf}

    ${If} $MeridianFullCleanup == "1"
      ${If} ${FileExists} "$APPDATA\Meridian Launcher\*.*"
        Push "$APPDATA\Meridian Launcher"
        Call un.MeridianCountDir
      ${EndIf}
      ${If} ${FileExists} "$APPDATA\.meridian\*.*"
        Push "$APPDATA\.meridian"
        Call un.MeridianCountDir
      ${EndIf}
      ${If} ${FileExists} "$LOCALAPPDATA\meridian-launcher-updater\*.*"
        Push "$LOCALAPPDATA\meridian-launcher-updater"
        Call un.MeridianCountDir
      ${EndIf}
      ${If} ${FileExists} "$APPDATA\meridian-launcher\*.*"
        Push "$APPDATA\meridian-launcher"
        Call un.MeridianCountDir
      ${EndIf}
      ${If} ${FileExists} "$LOCALAPPDATA\meridian-launcher\*.*"
        Push "$LOCALAPPDATA\meridian-launcher"
        Call un.MeridianCountDir
      ${EndIf}
    ${EndIf}

    Pop $0
  FunctionEnd

  ; Delete the app and, when requested, every launcher / Minecraft data file.
  Function un.MeridianDeleteTargets
    Push $0

    ${If} $INSTDIR != ""
    ${AndIf} ${FileExists} "$INSTDIR\*.*"
      StrCpy $0 "$INSTDIR"
      Push "$0"
      Call un.MeridianDeleteDir
      RMDir /r "$0"
    ${EndIf}

    ${If} $MeridianFullCleanup == "1"
      ${If} ${FileExists} "$APPDATA\Meridian Launcher\*.*"
        StrCpy $0 "$APPDATA\Meridian Launcher"
        Push "$0"
        Call un.MeridianDeleteDir
        RMDir /r "$0"
      ${EndIf}
      ${If} ${FileExists} "$APPDATA\.meridian\*.*"
        StrCpy $0 "$APPDATA\.meridian"
        Push "$0"
        Call un.MeridianDeleteDir
        RMDir /r "$0"
      ${EndIf}
      ${If} ${FileExists} "$LOCALAPPDATA\meridian-launcher-updater\*.*"
        StrCpy $0 "$LOCALAPPDATA\meridian-launcher-updater"
        Push "$0"
        Call un.MeridianDeleteDir
        RMDir /r "$0"
      ${EndIf}
      ${If} ${FileExists} "$APPDATA\meridian-launcher\*.*"
        StrCpy $0 "$APPDATA\meridian-launcher"
        Push "$0"
        Call un.MeridianDeleteDir
        RMDir /r "$0"
      ${EndIf}
      ${If} ${FileExists} "$LOCALAPPDATA\meridian-launcher\*.*"
        StrCpy $0 "$LOCALAPPDATA\meridian-launcher"
        Push "$0"
        Call un.MeridianDeleteDir
        RMDir /r "$0"
      ${EndIf}
    ${EndIf}

    Pop $0
  FunctionEnd

  ; Replaces the stock file-removal block so we can show live progress.
  !macro customRemoveFiles
    ${if} ${isUpdated}
      CreateDirectory "$PLUGINSDIR\old-install"

      Push ""
      Call un.atomicRMDir
      Pop $R0

      ${if} $R0 != 0
        DetailPrint "Файл занят, удаление отменено: $R0"

        Push ""
        Call un.restoreFiles
        Pop $R0

        Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
      ${endif}
    ${endif}

    SetOutPath $TEMP

    ${If} $installMode == "all"
      SetShellVarContext current
    ${EndIf}

    StrCpy $MeridianTotalFiles 0
    StrCpy $MeridianProcessedFiles 0
    StrCpy $MeridianDeletedFiles 0

    DetailPrint "Подсчёт файлов..."
    StrCpy $0 0
    Call un.MeridianSetProgress
    Call un.MeridianCountTargets
    Call un.MeridianDeleteTargets

    ${If} $MeridianTotalFiles > 0
      DetailPrint "Удалено файлов: $MeridianDeletedFiles из $MeridianTotalFiles"
    ${Else}
      DetailPrint "Удалено файлов: $MeridianDeletedFiles"
    ${EndIf}
    StrCpy $0 100
    Call un.MeridianSetProgress

    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  !macroend
!endif
