#!/bin/sh
set -e
cd "$(dirname "$0")"
python3 gen_vectors.py
mkdir -p out
"${CC:-cc}" -std=gnu99 -Wall -Wextra -o out/test_protocol test_protocol.c
./out/test_protocol
