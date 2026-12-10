#!/bin/sh
# Builds the C examples into examples/c/out, then checks each against its Python twin (parity.py).
set -e
cd "$(dirname "$0")"
python3 gen_pages.py
mkdir -p out
for f in *.c; do
    [ -f "$f" ] || continue
    echo "Building $f ..."
    "${CC:-cc}" -Wall -Wextra -O2 -o "out/${f%.c}" "$f" -lm
done
python3 parity.py
