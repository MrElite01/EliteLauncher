; Хуки NSIS для EliteLauncher.
;
; 1. Обновление с прежней Electron-сборки (electron-builder NSIS):
;    - если установщик запущен без /D= и Tauri-версия ещё не установлена,
;      берём папку прежней установки из реестра Electron-сборки, чтобы
;      обновление прошло на место (ярлыки и автообновление продолжат работать);
;    - удаляем файлы Electron (Chromium, app.asar, старый деинсталлятор и его
;      запись в реестре), чтобы не оставалось мусора и «чужого» деинсталлятора.
; 2. Сохраняем язык, выбранный в установщике, в resources\installer-language.txt.
;    Лаунчер прочитает этот файл при первом запуске (пока ещё нет config.json)
;    и включит тот же язык. Существующие настройки игрока не перезаписываются.

; GUID записи electron-builder в панели управления (производный от appId).
!define LEGACY_ELECTRON_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\8b0a5987-3678-575a-adc9-41285a766a5d"

; Возвращает в $R0 папку прежней Electron-установки или пустую строку,
; если её нет или в неё нельзя писать без повышения прав.
Function GetLegacyElectronDir
  StrCpy $R0 ""

  ; DisplayIcon electron-builder пишет как "<путь>\EliteLauncher.exe,0".
  ReadRegStr $0 HKLM "${LEGACY_ELECTRON_UNINSTALL_KEY}" "DisplayIcon"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${LEGACY_ELECTRON_UNINSTALL_KEY}" "DisplayIcon"
  ${EndIf}

  ${If} $0 != ""
    StrCpy $1 $0 1
    ${If} $1 == '"'
      StrCpy $0 $0 -1 1
      StrCpy $0 $0 -1
    ${EndIf}
    StrCpy $1 $0 1 -1
    ${If} $1 == "0"
    ${OrIf} $1 == "1"
      StrCpy $2 $0 1 -2
      ${If} $2 == ","
        StrCpy $0 $0 -2
      ${EndIf}
    ${EndIf}
    ${GetParent} $0 $1
  ${Else}
    ; Запасной вариант — InstallLocation (папка установки).
    ReadRegStr $0 HKLM "${LEGACY_ELECTRON_UNINSTALL_KEY}" "InstallLocation"
    ${If} $0 == ""
      ReadRegStr $0 HKCU "${LEGACY_ELECTRON_UNINSTALL_KEY}" "InstallLocation"
    ${EndIf}
    ${If} $0 == ""
      Return
    ${EndIf}
    StrCpy $1 $0 1
    ${If} $1 == '"'
      StrCpy $0 $0 -1 1
      StrCpy $0 $0 -1
    ${EndIf}
    StrCpy $1 $0
  ${EndIf}

  ${If} $1 == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$1\Uninstall EliteLauncher.exe"
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$1\EliteLauncher.exe"
    Return
  ${EndIf}

  ; Без прав администратора старая папка (например, Program Files) может быть
  ; недоступна для записи — тогда миграцию не делаем и ставимся как обычно.
  ClearErrors
  FileOpen $2 "$1\.elite-migration-probe" w
  ${If} ${Errors}
    Return
  ${EndIf}
  FileClose $2
  Delete "$1\.elite-migration-probe"
  StrCpy $R0 $1
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ${If} $CmdLineInstallDir == ""
    ReadRegStr $0 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\EliteLauncher" "UninstallString"
    ${If} $0 == ""
      Call GetLegacyElectronDir
      ${If} $R0 != ""
        StrCpy $INSTDIR $R0
        SetOutPath "$INSTDIR"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; Чистим файлы прежней Electron-сборки, только если она действительно лежит
  ; в целевой папке (по её характерным файлам).
  ${If} ${FileExists} "$INSTDIR\Uninstall EliteLauncher.exe"
  ${OrIf} ${FileExists} "$INSTDIR\resources\app.asar"
    Delete "$INSTDIR\Uninstall EliteLauncher.exe"
    Delete "$INSTDIR\resources\app.asar"
    Delete "$INSTDIR\resources\app-update.yml"
    Delete "$INSTDIR\resources\default_app.asar"
    Delete "$INSTDIR\resources\elevate.exe"
    RMDir /r "$INSTDIR\resources\app.asar.unpacked"

    Delete "$INSTDIR\chrome_100_percent.pak"
    Delete "$INSTDIR\chrome_200_percent.pak"
    Delete "$INSTDIR\d3dcompiler_47.dll"
    Delete "$INSTDIR\dxcompiler.dll"
    Delete "$INSTDIR\dxil.dll"
    Delete "$INSTDIR\electron_wer.dll"
    Delete "$INSTDIR\ffmpeg.dll"
    Delete "$INSTDIR\icudtl.dat"
    Delete "$INSTDIR\libEGL.dll"
    Delete "$INSTDIR\libGLESv2.dll"
    Delete "$INSTDIR\LICENSE.electron.txt"
    Delete "$INSTDIR\LICENSES.chromium.html"
    Delete "$INSTDIR\resources.pak"
    Delete "$INSTDIR\snapshot_blob.bin"
    Delete "$INSTDIR\v8_context_snapshot.bin"
    Delete "$INSTDIR\vk_swiftshader.dll"
    Delete "$INSTDIR\vk_swiftshader_icd.json"
    Delete "$INSTDIR\vulkan-1.dll"
    Delete "$INSTDIR\version"
    Delete "$INSTDIR\debug.log"
    RMDir /r "$INSTDIR\locales"
    RMDir /r "$INSTDIR\swiftshader"

    ; Запись старого деинсталлятора: без прав администратора HKLM не удалится,
    ; но сам файл деинсталлятора уже удалён и новый файлы лаунчера не тронет.
    DeleteRegKey HKLM "${LEGACY_ELECTRON_UNINSTALL_KEY}"
    DeleteRegKey HKCU "${LEGACY_ELECTRON_UNINSTALL_KEY}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; При миграции из Electron SetOutPath до выбора папки успевает создать
  ; пустую папку по умолчанию в LocalAppData — убираем её, если она пуста.
  RMDir "$LOCALAPPDATA\EliteLauncher"

  ${If} $LANGUAGE == 1049
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "ru"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1033
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "en"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1031
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "de"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1036
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "fr"
    FileClose $0
  ${ElseIf} $LANGUAGE == 3082
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "es"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1040
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "it"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1046
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "pt"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1045
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "pl"
    FileClose $0
  ${ElseIf} $LANGUAGE == 1055
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "tr"
    FileClose $0
  ${ElseIf} $LANGUAGE == 2052
    FileOpen $0 "$INSTDIR\resources\installer-language.txt" w
    FileWrite $0 "zh"
    FileClose $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\resources\installer-language.txt"
!macroend
