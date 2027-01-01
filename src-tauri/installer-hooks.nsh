; Lists Visor in Windows' Default apps page and in Open with for Markdown files. Tauri's own file association sets the
; Visor.Markdown class; these keys add the registration Settings looks for (ms-settings:defaultapps?registeredAppUser=Visor).
; Per-user install, so SHCTX is HKEY_CURRENT_USER. Windows keeps the user's own default choice until they change it.

!macro VISOR_TYPE EXT
  WriteRegStr SHCTX "Software\Visor\Capabilities\FileAssociations" ".${EXT}" "Visor.Markdown"
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Visor.Markdown" ""
  WriteRegStr SHCTX "Software\Classes\Applications\visor.exe\SupportedTypes" ".${EXT}" ""
!macroend

!macro VISOR_UNTYPE EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Visor.Markdown"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Visor\Capabilities" "ApplicationName" "Visor"
  WriteRegStr SHCTX "Software\Visor\Capabilities" "ApplicationDescription" "A small Markdown reader"
  WriteRegStr SHCTX "Software\Visor\Capabilities" "ApplicationIcon" "$\"$INSTDIR\visor.exe$\",0"
  !insertmacro VISOR_TYPE "md"
  !insertmacro VISOR_TYPE "markdown"
  !insertmacro VISOR_TYPE "mdown"
  !insertmacro VISOR_TYPE "mkd"
  WriteRegStr SHCTX "Software\Classes\Applications\visor.exe" "FriendlyAppName" "Visor"
  WriteRegStr SHCTX "Software\Classes\Applications\visor.exe\shell\open\command" "" "$\"$INSTDIR\visor.exe$\" $\"%1$\""
  WriteRegStr SHCTX "Software\RegisteredApplications" "Visor" "Software\Visor\Capabilities"
  ; Tell Explorer the associations changed.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Visor"
  DeleteRegKey SHCTX "Software\Visor\Capabilities"
  DeleteRegKey SHCTX "Software\Classes\Applications\visor.exe"
  !insertmacro VISOR_UNTYPE "md"
  !insertmacro VISOR_UNTYPE "markdown"
  !insertmacro VISOR_UNTYPE "mdown"
  !insertmacro VISOR_UNTYPE "mkd"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
