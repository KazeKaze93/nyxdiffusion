; What the installer and the uninstaller do besides Tauri's own (bundle > windows > nsis >
; installerHooks). The uninstaller removes the program; what the user made and chose stays, and it
; says so and where. NyxDiffusion's own Python (Engine\python: downloaded packages, nothing of the
; user's) is offered apart, No by default. Library is never deleted and never offered.

!include LogicLib.nsh
!include FileFunc.nsh

; Beside the program from before the first file to after the last one: with it there, the install
; did not get to its end, and the program says so and offers to install again (src/update.rs).
!define UNFINISHED "install-unfinished"
; A file held by another program can be tried again or the install stopped, never left out: that
; would be a mix of two versions too.
AllowSkipFiles off

; Room beyond the files themselves, MB: what Windows and the program write meanwhile.
!define SPARE_ROOM 200

; Takes the size of a folder of the program of before off the room needed, in $1: its files are written over.
!macro nyxWrittenOver NAME
  ${If} ${FileExists} "$INSTDIR\${NAME}\*.*"
    ${GetSize} "$INSTDIR\${NAME}" "/S=0M" $3 $4 $5
    IntOp $1 $1 - $3
  ${EndIf}
!macroend

; Before the first file, and before the mark: the program is written first, over the old one, and on a full
; disk nothing would be left of either. The room is counted from the files as they are unpacked.
!macro nyxAskForRoom
  IntOp $1 ${ESTIMATEDSIZE} / 1024
  !insertmacro nyxWrittenOver "core"
  !insertmacro nyxWrittenOver "nyxdiffusion"
  !insertmacro nyxWrittenOver "ui"
  !insertmacro nyxWrittenOver "fonts"
  !insertmacro nyxWrittenOver "uv"
  !insertmacro nyxWrittenOver "ffmpeg"
  ${If} $1 < 0
    StrCpy $1 0
  ${EndIf}
  IntOp $1 $1 + ${SPARE_ROOM}
  ; What this user may still write there. A disk that does not say stops nothing.
  System::Call 'kernel32::GetDiskFreeSpaceExW(w "$INSTDIR", *l .r2, p 0, p 0) i .r0'
  ${If} $0 <> 0
    System::Int64Op $2 / 1048576
    Pop $2
    ${If} $2 < $1
      ; Nobody answers a silent install: it ends with the code alone.
      MessageBox MB_OK|MB_ICONSTOP "$(nyxNoRoom)" /SD IDOK
      SetOutPath "$TEMP"
      RMDir "$INSTDIR" ; only one that is empty: made for this install
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro nyxAskForRoom
  ; The template asks this right after; asked here first, a "no" leaves no mark of an install that
  ; changed nothing.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  FileOpen $0 "$INSTDIR\${UNFINISHED}" w
  FileWrite $0 "${VERSION}"
  FileClose $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\${UNFINISHED}"
!macroend

; By number: this file is read before the languages are loaded. English first, it is the default.
LangString nyxNoRoom 1033 "There is not enough room to install NyxDiffusion ${VERSION}: $1 MB are needed, $2 MB are free.$\n$\n$INSTDIR$\n$\nNothing was changed. Free some room on this disk and install again."
LangString nyxNoRoom 1049 "Не хватает места, чтобы установить NyxDiffusion ${VERSION}: нужно $1 МБ, свободно $2 МБ.$\n$\n$INSTDIR$\n$\nНичего не изменено. Освободите место на этом диске и запустите установку ещё раз."
LangString nyxNoRoom 2052 "空间不足，无法安装 NyxDiffusion ${VERSION}：需要 $1 MB，可用 $2 MB。$\n$\n$INSTDIR$\n$\n未做任何更改。请释放该磁盘的空间，然后重新安装。"
LangString nyxStays 1033 "The program will be removed. What is yours stays in the folder below: Library (pictures, styles, keys of the sites), Engine, Logs and the settings. A library you moved stays where it is. Models are not touched. The box removes only the data of the program's window."
LangString nyxStays 1049 "Программа будет удалена. Всё ваше останется в папке ниже: Library (картинки, стили, ключи сайтов), Engine, Logs и настройки. Перенесённая библиотека останется на месте. Модели не затрагиваются. Галочка удаляет только данные окна программы."
LangString nyxStays 2052 "程序将被删除。您的内容会保留在下面的文件夹中：Library（图片、样式、网站密钥）、Engine、Logs 和设置。已移动到其他文件夹的图库会留在原处。模型不受影响。勾选框只删除程序窗口的数据。"
LangString nyxPython 1033 "Also remove NyxDiffusion's own Python, about 5 GB?$\n$\n$INSTDIR\Engine\python$\n$\nIt holds only downloaded packages; a new install downloads them again. Your Library stays either way."
LangString nyxPython 1049 "Удалить и собственный Python NyxDiffusion, около 5 ГБ?$\n$\n$INSTDIR\Engine\python$\n$\nВ нём только скачанные пакеты; при новой установке они скачаются заново. Папка Library останется в любом случае."
LangString nyxPython 2052 "是否同时删除 NyxDiffusion 自带的 Python（约 5 GB）？$\n$\n$INSTDIR\Engine\python$\n$\n其中只有下载的软件包，重新安装时会再次下载。无论如何 Library 都会保留。"

!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(nyxStays)"

Var RemovePython

; The __pycache__ folders under the folder on the stack: Python writes them beside the code, and
; with them inside a folder is not empty and stays. A link to another place is not followed.
Function un.RemoveCompiled
  Exch $0
  Push $1
  Push $2
  Push $3
  FindFirst $1 $2 "$0\*"
  ${DoWhile} $2 != ""
    ${If} $2 != "."
    ${AndIf} $2 != ".."
      System::Call 'kernel32::GetFileAttributesW(w "$0\$2") i .r3'
      IntOp $3 $3 & 0x410 ; a folder (0x10), a link (0x400)
      ${If} $3 = 0x10
        ${If} $2 == "__pycache__"
          RMDir /r "$0\$2"
        ${Else}
          Push "$0\$2"
          Call un.RemoveCompiled
        ${EndIf}
      ${EndIf}
    ${EndIf}
    FindNext $1 $2
  ${Loop}
  FindClose $1
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $RemovePython 0
  ${If} $UpdateMode <> 1
    ${If} $PassiveMode <> 1
    ${AndIf} ${FileExists} "$INSTDIR\Engine\python\*.*"
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "$(nyxPython)" /SD IDNO IDNO +2
      StrCpy $RemovePython 1
    ${EndIf}
    Delete "$INSTDIR\${UNFINISHED}"
    Push "$INSTDIR\core"
    Call un.RemoveCompiled
    Push "$INSTDIR\nyxdiffusion"
    Call un.RemoveCompiled
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $RemovePython = 1
    ; Not RMDir /r: it goes through links, and in a folder that was moved uv's link still leads to
    ; the old place. The engine that ran a moment ago may still hold a file: tried again.
    ${For} $0 1 5
      nsExec::Exec '"$SYSDIR\cmd.exe" /d /c rd /s /q "$INSTDIR\Engine\python"'
      Pop $1
      ${IfNot} ${FileExists} "$INSTDIR\Engine\python\*.*"
        ${Break}
      ${EndIf}
      Sleep 1000
    ${Next}
  ${EndIf}
!macroend
