#!/bin/sh
set -e

cd "$(dirname "$0")"

CC="${CC:-cc}"
ERRORS=0
BUILT=0

for f in *.c; do
    [ -f "$f" ] || continue
    name="${f%.c}"
    printf "Building %s ... " "$f"
    if $CC -Wall -Wextra -o "$name" "$f" -lpthread; then
        echo "OK"
        BUILT=$((BUILT + 1))
    else
        echo "FAILED"
        ERRORS=$((ERRORS + 1))
    fi
done

echo ""
echo "$BUILT built, $ERRORS failed."
[ "$ERRORS" -eq 0 ] || exit 1
