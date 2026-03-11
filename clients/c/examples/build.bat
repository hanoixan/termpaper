@echo off
setlocal enabledelayedexpansion

set ERRORS=0
set BUILT=0

if not exist "%~dp0out" mkdir "%~dp0out"

for %%f in ("%~dp0*.c") do (
    echo Building %%~nf.c ...
    gcc -Wall -Wextra -o "%~dp0out\%%~nf.exe" "%%f" -lpthread
    if !errorlevel! neq 0 (
        echo   FAILED: %%~nf.c
        set /a ERRORS+=1
    ) else (
        echo   OK: %%~nf.exe
        set /a BUILT+=1
    )
)

echo.
echo %BUILT% built, %ERRORS% failed.
if %ERRORS% neq 0 exit /b 1
