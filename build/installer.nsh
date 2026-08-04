!include "nsDialogs.nsh"
!include "WinMessages.nsh"

LangString ActifyFinishInstalled 1033 "Actify has been installed."
LangString ActifyFinishInstalled 1049 "Actify установлен на ваш компьютер."
LangString ActifyFinishChoose 1033 "Choose additional actions before completing the installation:"
LangString ActifyFinishChoose 1049 "Выберите дополнительные действия перед завершением установки:"
LangString ActifyFinishRun 1033 "Launch Actify now"
LangString ActifyFinishRun 1049 "Запустить Actify сейчас"
LangString ActifyFinishStartup 1033 "Launch Actify when Windows starts"
LangString ActifyFinishStartup 1049 "Запускать Actify при входе в Windows"
LangString ActifyFinishDesktop 1033 "Create a desktop shortcut"
LangString ActifyFinishDesktop 1049 "Создать ярлык на рабочем столе"
LangString ActifyFinishStartMenu 1033 "Add a shortcut to the Start menu"
LangString ActifyFinishStartMenu 1049 "Добавить ярлык в меню «Пуск»"

!ifndef BUILD_UNINSTALLER
Var ActifyFinishRunCheckbox
Var ActifyFinishStartupCheckbox
Var ActifyFinishDesktopCheckbox
Var ActifyFinishStartMenuCheckbox

Function ActifyFinishCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 18u "$(ActifyFinishInstalled)"
  Pop $0
  ${NSD_CreateLabel} 0 20u 100% 28u "$(ActifyFinishChoose)"
  Pop $0

  ${NSD_CreateCheckbox} 0 56u 100% 14u "$(ActifyFinishRun)"
  Pop $ActifyFinishRunCheckbox
  ${NSD_SetState} $ActifyFinishRunCheckbox ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 76u 100% 14u "$(ActifyFinishStartup)"
  Pop $ActifyFinishStartupCheckbox
  ${NSD_SetState} $ActifyFinishStartupCheckbox ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 96u 100% 14u "$(ActifyFinishDesktop)"
  Pop $ActifyFinishDesktopCheckbox
  ${NSD_SetState} $ActifyFinishDesktopCheckbox ${BST_CHECKED}

  ${NSD_CreateCheckbox} 0 116u 100% 14u "$(ActifyFinishStartMenu)"
  Pop $ActifyFinishStartMenuCheckbox
  ${NSD_SetState} $ActifyFinishStartMenuCheckbox ${BST_CHECKED}

  nsDialogs::Show
FunctionEnd

Function ActifyFinishLeave
  ${NSD_GetState} $ActifyFinishStartupCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Actify" '"$INSTDIR\${APP_FILENAME}.exe" --hidden'
  ${Else}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Actify"
  ${EndIf}

  ${NSD_GetState} $ActifyFinishDesktopCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    CreateShortCut "$DESKTOP\Actify.lnk" "$INSTDIR\${APP_FILENAME}.exe" "" "$INSTDIR\${APP_FILENAME}.exe" 0
  ${Else}
    Delete "$DESKTOP\Actify.lnk"
  ${EndIf}

  ${NSD_GetState} $ActifyFinishStartMenuCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    CreateShortCut "$SMPROGRAMS\Actify.lnk" "$INSTDIR\${APP_FILENAME}.exe" "" "$INSTDIR\${APP_FILENAME}.exe" 0
  ${Else}
    Delete "$SMPROGRAMS\Actify.lnk"
  ${EndIf}

  ${NSD_GetState} $ActifyFinishRunCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    ExecShell "open" "$INSTDIR\${APP_FILENAME}.exe"
  ${EndIf}
FunctionEnd

!macro customFinishPage
  Page custom ActifyFinishCreate ActifyFinishLeave
!macroend
!endif

!macro customUnInstall
  Delete "$DESKTOP\Actify.lnk"
  Delete "$SMPROGRAMS\Actify.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Actify"
!macroend
