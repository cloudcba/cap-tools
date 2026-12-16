; Use the assisted installer's supported page hook; electron-builder still
; handles the installed application, Start Menu and application data.
!ifdef ONE_CLICK
  !error "Cap Tools requires the assisted installer for its desktop shortcut choice."
!endif
!include "nsDialogs.nsh"

; Separate ownership from electron-builder's upgrade registry cleanup.
!define CAP_SHORTCUT_REGISTRY "Software\${APP_GUID}-DesktopShortcut"

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    LangString CapShortcutTitle ${LANG_ENGLISH} "Desktop shortcut"
    LangString CapShortcutTitle ${LANG_SIMPCHINESE} "桌面快捷方式"
    LangString CapShortcutSubtitle ${LANG_ENGLISH} "Choose how to open Cap Tools after installation."
    LangString CapShortcutSubtitle ${LANG_SIMPCHINESE} "选择安装后如何打开 Cap Tools。"
    LangString CapShortcutLabel ${LANG_ENGLISH} "Add a Cap Tools shortcut to the desktop"
    LangString CapShortcutLabel ${LANG_SIMPCHINESE} "在桌面添加 Cap Tools 快捷方式"
    LangString CapShortcutExplain ${LANG_ENGLISH} "You can always open Cap Tools from the Start menu. An existing desktop shortcut will not be replaced."
    LangString CapShortcutExplain ${LANG_SIMPCHINESE} "始终可以从开始菜单打开 Cap Tools。已有同名桌面快捷方式不会被替换。"

    Var CapShortcutCheck
    Var CapShortcutChoice

    Function CapShortcutShow
      ${If} ${isUpdated}
      ${OrIf} ${isNoDesktopShortcut}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "$(CapShortcutTitle)" "$(CapShortcutSubtitle)"
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateCheckbox} 0 12u 100% 12u "$(CapShortcutLabel)"
      Pop $CapShortcutCheck
      ${If} $CapShortcutChoice == ${BST_CHECKED}
        ${NSD_Check} $CapShortcutCheck
      ${EndIf}
      ${NSD_CreateLabel} 0 37u 100% 32u "$(CapShortcutExplain)"
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function CapShortcutLeave
      ${NSD_GetState} $CapShortcutCheck $CapShortcutChoice
    FunctionEnd
  !else
    ; Remove owned shortcuts only after the application uninstall succeeds.
    Function un.onUninstSuccess
      ${IfNot} ${isKeepShortcuts}
        ReadRegStr $R0 SHELL_CONTEXT "${CAP_SHORTCUT_REGISTRY}" ManagedDigest
        ${If} $R0 != ""
        ${AndIf} ${FileExists} "$oldDesktopLink"
          ${StdUtils.HashFile} $R1 "SHA2-256" "$oldDesktopLink"
          ${If} $R1 == $R0
            WinShell::UninstShortcut "$oldDesktopLink"
            Delete "$oldDesktopLink"
            System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
          ${EndIf}
        ${EndIf}
        DeleteRegKey SHELL_CONTEXT "${CAP_SHORTCUT_REGISTRY}"
        ClearErrors
      ${EndIf}
    FunctionEnd
  !endif
!macroend

!macro customPageAfterChangeDir
  Page custom CapShortcutShow CapShortcutLeave
!macroend

!macro customInstall
  ${If} $CapShortcutChoice == ${BST_CHECKED}
  ${AndIfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
  ${AndIfNot} ${isNoDesktopShortcut}
  ${AndIfNot} ${FileExists} "$newDesktopLink"
    ClearErrors
    CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ${IfNot} ${Errors}
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${StdUtils.HashFile} $R0 "SHA2-256" "$newDesktopLink"
      ; StdUtils returns a 64-character hex digest on success.
      StrLen $R1 $R0
      ${If} $R1 == 64
        WriteRegStr SHELL_CONTEXT "${CAP_SHORTCUT_REGISTRY}" ManagedDigest "$R0"
      ${EndIf}
      System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend
