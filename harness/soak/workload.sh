#!/usr/bin/env bash
# The soak test's workload in bash (reference/designs/soak-test.md), the same mix as workload.ps1: LINES
# lines with colours (16, 256 and 24-bit), wide characters (CJK, Hangul, an emoji) and every tenth one long
# enough to wrap; a file of 300 lines for the full-screen program (FILE); then a question the harness
# answers by typing. Each step says so with a marker naming TAG, which the harness waits for. bash 3.2
# (macOS's /bin/bash) is enough.
#
#   bash harness/soak/workload.sh TAG LINES FILE
tag="${1:?a tag}"
lines="${2:-2000}"
file="${3:?a file}"
e=$'\033'
wide='漢字 かな 한글 🙂 ✓'
long=''
for _ in $(seq 1 90); do long="${long}wrap-"; done
printf 'soak-start-%s\n' "$tag"
out=''
i=1
while [ "$i" -le "$lines" ]; do
  case $((i % 3)) in
    0) colour="$e[3$((i % 7 + 1))m" ;;
    1) colour="$e[38;5;$((i % 256))m" ;;
    *) colour="$e[38;2;$((i % 256));$((3 * i % 256));$((7 * i % 256))m" ;;
  esac
  case $((i % 4)) in
    0) style="$e[1m" ;;
    1) style="$e[4m" ;;
    *) style='' ;;
  esac
  line="${colour}${style}soak ${tag} line ${i} ${wide}${e}[0m"
  if [ $((i % 10)) -eq 0 ]; then line="${line} ${long}${i}"; fi
  out="${out}${line}"$'\n'
  if [ $((i % 200)) -eq 0 ]; then printf '%s' "$out"; out=''; fi
  i=$((i + 1))
done
printf '%s' "$out"
{
  i=1
  while [ "$i" -le 300 ]; do printf 'soak-file-%s line %s %s\n' "$tag" "$i" "$wide"; i=$((i + 1)); done
  printf 'soak-file-end-%s\n' "$tag"
} > "$file"
read -r -p "soak-type-${tag}: " typed
printf 'soak-done-%s typed=%s\n' "$tag" "$typed"
