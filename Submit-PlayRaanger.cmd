@echo off
setlocal
cd /d "%~dp0"
call npm.cmd run submit -- %*
set "RESULT=%ERRORLEVEL%"
echo.
if not "%RESULT%"=="0" echo Verification did not pass. Check runs\submission-*\delivery.json and stage logs.
if "%RESULT%"=="0" echo Package created under runs\submission-*. No upload performed.
exit /b %RESULT%
