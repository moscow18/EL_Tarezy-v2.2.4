@echo off
chcp 65001 >nul

:: Check for administrative rights
net session >nul 2>&1
if %errorLevel% neq 0 (
    powershell -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

echo ========================================================
echo جاري تحديث نظام الترزي EL-TARZY بأحدث التعديلات...
echo ========================================================

echo 1. إغلاق البرنامج بالكامل...
taskkill /F /IM El-Tarzy.exe >nul 2>&1
timeout /t 3 /nobreak >nul

set "SOURCE_FILE=%~dp0temp_updated.asar"

set "DEST_DIR=C:\Program Files\El-Tarzy"
if not exist "%DEST_DIR%\El-Tarzy.exe" (
    set "DEST_DIR=%LOCALAPPDATA%\Programs\El-Tarzy"
)

echo 2. جاري نسخ ملفات التحديث...
echo المصدر: %SOURCE_FILE%
echo الوجهة: %DEST_DIR%\resources\app.asar

copy /Y "%SOURCE_FILE%" "%DEST_DIR%\resources\app.asar"
if %errorlevel% neq 0 (
    echo.
    echo [خطأ] فشل نسخ الملف! يرجى التأكد من إغلاق البرنامج والمحاولة مجدداً.
    pause
    exit /b
)

echo.
echo ========================================================
echo  [تم التحديث بنجاح]
echo  - تم إضافة زرار فتح درج النقدية في الداش بورد ونقطة البيع (F9)
echo  - تم تفعيل عرض وتكبير الصور من الواتساب
echo  - تم تفعيل تشغيل وحفظ التسجيلات الصوتية (الريكوردات)
echo  - تم تفعيل لوحة إرسال الإيموجي في المحادثة
echo  - تم إصلاح خصم السلف والمصروفات من إنستا باي في تقفيل الشيفت
echo ========================================================
echo.
echo جاري تشغيل البرنامج المحدث الآن...
start "" "%DEST_DIR%\El-Tarzy.exe"
timeout /t 4 /nobreak >nul

