@echo off
setlocal
cd /d "%~dp0"
python gen_vectors.py || exit /b 1
if not exist out mkdir out
gcc -std=c99 -Wall -Wextra -o out\test_protocol.exe test_protocol.c || exit /b 1
out\test_protocol.exe
