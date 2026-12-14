; Older app versions launch the updater with --updated but without /S.
; Keep the directory chooser for manual installs, and hide update-only UI.
!macro customInit
  ${If} ${isUpdated}
    SetSilent silent
    ; Run before electron-builder invokes the old uninstaller. That uninstaller
    ; otherwise deletes every runtime file even when its bytes have not changed.
    ${If} $installMode == "CurrentUser"
    ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
      InitPluginsDir
      SetOutPath "$PLUGINSDIR\mupu-fast"
      File /oname=fast-update.7z "${BUILD_RESOURCES_DIR}\fast-update.7z"
      File /oname=fast-update.ps1 "${BUILD_RESOURCES_DIR}\fast-update.ps1"
      Nsis7z::Extract "$PLUGINSDIR\mupu-fast\fast-update.7z"
      ; Explicitly hidden; the helper never asks to install dependencies or log in.
      nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\mupu-fast\fast-update.ps1" -InstallDir "$INSTDIR" -PackageDir "$PLUGINSDIR\mupu-fast"'
      Pop $0
      Pop $1
      ${If} $0 == "0"
        WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion" "${VERSION}"
        SetOutPath "$INSTDIR"
        ${If} ${isForceRun}
          Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
        ${EndIf}
        ; The verified app can reopen while its installer baseline is cached.
        ; Caching the ~286 MB setup must not extend the closed-app interval.
        ${StdUtils.GetParentPath} $2 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
        CreateDirectory "$2"
        CopyFiles /SILENT "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
        SetErrorLevel 0
        Quit
      ${ElseIf} $0 != "10"
        ; Only the helper's explicit safe-fallback receipt permits full install.
        ; A crash or interrupted transaction must not destroy recovery backups.
        MessageBox MB_OK|MB_ICONEXCLAMATION "更新未完成，已保留恢复文件。请联系维护者处理后再打开幕谱。"
        SetErrorLevel 20
        Quit
      ${EndIf}
      ; No change was committed (or it was rolled back): use the complete package.
      ; Keep the decline receipt across the old uninstaller for later diagnosis.
      CopyFiles /SILENT "$INSTDIR\.mupu-update-result.json" "$PLUGINSDIR\mupu-fast-result.json"
      SetOutPath "$INSTDIR"
    ${EndIf}
  ${EndIf}
!macroend

; Allow Chromium's Windows sandbox to read the installed program files.
!macro customInstall
  ${If} ${FileExists} "$PLUGINSDIR\mupu-fast-result.json"
    CopyFiles /SILENT "$PLUGINSDIR\mupu-fast-result.json" "$INSTDIR\.mupu-update-result.json"
  ${EndIf}
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /T /Q'
  Pop $0
  Pop $1
  ${If} $0 != "0"
    MessageBox MB_OK|MB_ICONEXCLAMATION "幕谱已安装，但无法设置程序文件的沙箱读取权限。请安装到当前用户可访问的位置。"
  ${EndIf}
!macroend
