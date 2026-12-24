@echo off
chcp 65001 >nul
title Columbina Voice
"F:\dsh\voice\runtime\node.exe" "F:\dsh\voice\scripts\foreground-service.mjs"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [Service exited with code %RC%] See the log above. Press any key to close.
  pause ^>nul
)
