!ifmacrodef installKimiProtocol
  !macro customInstall
    !insertmacro installKimiProtocol
  !macroend
!endif

!macro customUnInstall
  ${IfNot} ${isUpdated}
    StrCpy $R8 1
    ClearErrors
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --restore-lid-sleep-on-uninstall' $R8
    ${If} ${Errors}
      StrCpy $R8 1
    ${EndIf}
    ${If} $R8 != 0
      DetailPrint "Lid-close power settings restore returned $R8"
      ${If} $R8 == 2
        StrCpy $R9 "${PRODUCT_NAME} is still running in the background, so lid-close power settings could not be restored.$\r$\n$\r$\nClose ${PRODUCT_NAME} completely and retry, or continue uninstalling and check Windows Power Options > Lid close action afterwards.$\r$\n$\r$\nContinue uninstalling?"
        ${If} $LANGUAGE == 2052
          StrCpy $R9 "${PRODUCT_NAME} 仍在后台运行，无法恢复合盖电源设置。$\r$\n$\r$\n请完全退出 ${PRODUCT_NAME} 后重试；也可以继续卸载，并稍后在 Windows 电源选项的「合上盖子操作」中检查设置。$\r$\n$\r$\n是否继续卸载？"
        ${ElseIf} $LANGUAGE == 1028
          StrCpy $R9 "${PRODUCT_NAME} 仍在背景執行，無法還原闔上螢幕的電源設定。$\r$\n$\r$\n請完全結束 ${PRODUCT_NAME} 後重試；也可以繼續解除安裝，並稍後在 Windows 電源選項的「闔上螢幕動作」中檢查設定。$\r$\n$\r$\n是否繼續解除安裝？"
        ${EndIf}
      ${Else}
        StrCpy $R9 "Could not restore lid-close power settings automatically (administrator approval may have been declined, or the saved power plan backup is unavailable).$\r$\n$\r$\nYou can continue uninstalling and restore it manually in Control Panel > Power Options > Change plan settings > Change advanced power settings > Power buttons and lid > Lid close action.$\r$\n$\r$\nContinue uninstalling?"
        ${If} $LANGUAGE == 2052
          StrCpy $R9 "无法自动恢复合盖电源设置（可能未允许管理员授权，或原电源计划备份不可用）。$\r$\n$\r$\n你可以继续卸载，之后在「控制面板 → 电源选项 → 更改计划设置 → 更改高级电源设置 → 电源按钮和盖子 → 合上盖子操作」中手动恢复。$\r$\n$\r$\n是否继续卸载？"
        ${ElseIf} $LANGUAGE == 1028
          StrCpy $R9 "無法自動還原闔上螢幕的電源設定（可能未允許系統管理員授權，或原電源計畫備份無法使用）。$\r$\n$\r$\n你可以繼續解除安裝，之後在「控制台 → 電源選項 → 變更計畫設定 → 變更進階電源設定 → 電源按鈕和螢幕蓋 → 闔上螢幕動作」中手動還原。$\r$\n$\r$\n是否繼續解除安裝？"
        ${EndIf}
      ${EndIf}
      StrCpy $R7 0
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON1 "$R9" /SD IDYES IDYES +2
      StrCpy $R7 1
      ${If} $R7 == 1
        SetErrorLevel 1
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}
  !ifmacrodef uninstallKimiProtocol
    !insertmacro uninstallKimiProtocol
  !endif
!macroend
