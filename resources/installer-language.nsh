; Сохраняем язык, выбранный в установщике, в resources\installer-language.txt.
; Лаунчер прочитает этот файл при первом запуске (пока ещё нет config.json)
; и включит тот же язык. Существующие настройки игрока не перезаписываются.
!macro customInstall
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
