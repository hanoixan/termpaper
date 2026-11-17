#!/usr/bin/env bash
# The load and soak test on Linux (WSL under WSLg included) or macOS (reference/designs/soak-test.md):
# the dev harness with harness/soak/soak.json, through scripts/harness/run.sh (the graphical session over
# ssh, perfbox's screen kept on, the Mac's harness started with open). Termpaper starts from a scratch
# profile with three windows, none of which takes the focus, each looping as fast as it can; a sample every
# --sample-minutes; a report at --first-report-minutes, then every --report-minutes, and at the end. Builds
# first unless --no-build.
#
#   bash scripts/soak.sh [--minutes 1440] [--sample-minutes 5] [--first-report-minutes 60] [--report-minutes 60]
#                        [--warmup-minutes 60] [--platform NAME] [--results DIR] [--no-build] [--detach]
#   bash scripts/soak.sh --stop [--platform NAME] [--results DIR]
#   bash scripts/soak.sh --report RUN_DIR
#
# --detach returns once the harness has started (for a start over ssh, or a day's run); otherwise this waits
# for the run's end, and its status is the run's (0 passed, 1 failed; on macOS, where open starts the
# harness, the report says). --stop ends the newest run of this platform early: it writes its report from
# what it has collected (the run's STOP file). --report reads a run's folder again and writes its report
# (no window opens; status 1 if it fails).
#
# The results: <results>/<platform>/soak/<stamp>/report.md (harness-results in the repository by default),
# with samples.jsonl, log.jsonl, soak-run.json, analysis.json and termpaper.log.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
minutes=1440
sample=5
first=60
every=60
warmup=60
platform=''
results="$repo/harness-results"
pass=()
stop=0
report=''
while [ $# -gt 0 ]; do
  case "$1" in
    --minutes) minutes="${2:?}"; shift 2 ;;
    --sample-minutes) sample="${2:?}"; shift 2 ;;
    --first-report-minutes) first="${2:?}"; shift 2 ;;
    --report-minutes) every="${2:?}"; shift 2 ;;
    --warmup-minutes) warmup="${2:?}"; shift 2 ;;
    --platform) platform="${2:?}"; pass+=(--platform "$2"); shift 2 ;;
    --results) results="${2:?}"; pass+=(--results "$2"); shift 2 ;;
    --no-build | --detach) pass+=("$1"); shift ;;
    --stop) stop=1; shift ;;
    --report) report="${2:?--report needs a run folder}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
for n in "$minutes" "$sample" "$first" "$every" "$warmup"; do
  case "$n" in '' | *[!0-9.]*) echo "minutes are numbers: $n" >&2; exit 2 ;; esac
done
case "$repo" in
  /mnt/*) target="${TERMPAPER_HARNESS_TARGET:-$HOME/termpaper-harness-target}" ;;
  *) target="${TERMPAPER_HARNESS_TARGET:-$repo/target-harness}" ;;
esac
if [ -n "$report" ]; then
  exec "$target/harness/release/termpaper-harness" --soak-report "$report"
fi
if [ "$stop" -eq 1 ]; then
  if [ -z "$platform" ]; then
    if [ "$(uname -s)" = Darwin ]; then platform=macos
    elif [ -n "${WSL_DISTRO_NAME:-}" ] || [ -d /mnt/wslg ]; then platform=wsl
    else platform=linux
    fi
  fi
  runs="$results/$platform/soak"
  newest="$(ls -1d "$runs"/*/ 2> /dev/null | sort | tail -1 || true)"
  [ -n "$newest" ] && [ -f "$newest/log.jsonl" ] || { echo "no soak run in $runs" >&2; exit 2; }
  : > "$newest/STOP"
  echo "asked $newest to stop: its report follows within a few minutes ($newest/report.md)"
  exit 0
fi
exec bash "$repo/scripts/harness/run.sh" --soak ${pass[@]+"${pass[@]}"} -- \
  --soak-minutes "$minutes" --sample-minutes "$sample" --first-report-minutes "$first" \
  --report-minutes "$every" --warmup-minutes "$warmup"
