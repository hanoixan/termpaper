@echo off
rem Builds the C examples into examples\c\out, then checks each against its Python twin (parity.py).
setlocal enabledelayedexpansion
cd /d "%~dp0"
python gen_pages.py || exit /b 1
if not exist out mkdir out
set ERRORS=0
for %%f in (*.c) do (
    echo Building %%~nf.c ...
    gcc -Wall -Wextra -O2 -o "out\%%~nf.exe" "%%f"
    if !errorlevel! neq 0 set /a ERRORS+=1
)
if %ERRORS% neq 0 (
    echo %ERRORS% failed to build.
    exit /b 1
)
python parity.py
