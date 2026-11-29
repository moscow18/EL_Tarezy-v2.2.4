@echo off
REM Runs this version on a COPY of your data only. Original data is never touched.
REM 1) Copy your data folder to C:\tarzy-test  2) Double-click this file.
set ELTARZY_DATA_DIR=C:\tarzy-test
npm start
