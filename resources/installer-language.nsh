; Сохраняем язык, выбранный в установщике, в resources\installer-language.txt.
; Лаунчер прочитает этот файл при первом запуске (пока ещё нет config.json)
; и включит тот же язык. Существующие настройки игрока не перезаписываются.

; Запоминаем выбранный язык в реестре, чтобы внутренний процесс установщика,
; запущенный через UAC для установки «для всех пользователей», не показывал
; окно выбора языка второй раз.
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "Software\EliteLauncher\Installer"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Language"

!macro preInit
  ; Внешний процесс всегда начинает с чистого состояния и показывает выбор языка.
  ; Внутренний (elevated) процесс оставляет сохранённое значение и пропускает окно.
  ${IfNot} ${UAC_IsInnerInstance}
    DeleteRegValue "HKCU" "Software\EliteLauncher\Installer" "Language"
  ${EndIf}
!macroend

!macro customInit
  WriteRegStr "HKCU" "Software\EliteLauncher\Installer" "Language" $LANGUAGE
!macroend

!macro customInstall
  DeleteRegValue "HKCU" "Software\EliteLauncher\Installer" "Language"
  StrCpy $0 ""
  StrCmp $LANGUAGE 1049 0 +2
    StrCpy $0 "ru"
  StrCmp $LANGUAGE 1033 0 +2
    StrCpy $0 "en"
  StrCmp $LANGUAGE 1031 0 +2
    StrCpy $0 "de"
  StrCmp $LANGUAGE 1036 0 +2
    StrCpy $0 "fr"
  StrCmp $LANGUAGE 3082 0 +2
    StrCpy $0 "es"
  StrCmp $LANGUAGE 1040 0 +2
    StrCpy $0 "it"
  StrCmp $LANGUAGE 1046 0 +2
    StrCpy $0 "pt"
  StrCmp $LANGUAGE 1045 0 +2
    StrCpy $0 "pl"
  StrCmp $LANGUAGE 1055 0 +2
    StrCpy $0 "tr"
  StrCmp $LANGUAGE 2052 0 +2
    StrCpy $0 "zh"

  ; Если язык не распознан (например, тихая установка без /LANG), файл не
  ; создаём — лаунчер сам определит язык системы через app.getLocale().
  StrCmp $0 "" +5 0
  CreateDirectory "$INSTDIR\resources"
  FileOpen $1 "$INSTDIR\resources\installer-language.txt" w
  FileWrite $1 $0
  FileClose $1
!macroend
