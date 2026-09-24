!macro customInstall
  ; حذف install.id من مجلد التثبيت القديم (تنظيف للنسخ القديمة)
  Delete "$INSTDIR\.install.id"
  ; حذف install.id من AppData ← يجبر على تفعيل جديد عند كل إعادة تثبيت
  Delete "$APPDATA\el-tarzy\.install.id"
!macroend

!macro customUnInstall
  ; حذف install.id والترخيص عند إلغاء التثبيت
  Delete "$INSTDIR\.install.id"
  Delete "$APPDATA\el-tarzy\.install.id"
  Delete "$APPDATA\el-tarzy\.lic"
!macroend
