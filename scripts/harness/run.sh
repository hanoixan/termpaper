#!/usr/bin/env bash
# Starts the dev harness with a check list on this machine's desktop, for the user at it: Linux (WSL
# under WSLg included) or macOS. The harness's window opens in the lower right of the primary screen and
# Termpaper (its dev-harness build, from a scratch profile) to its left; on Wayland the compositor places
# them itself. Both take the focus, as any app the user starts. Builds both first unless --no-build.
#
#   bash scripts/harness/run.sh [--check smoke] [--platform NAME] [--results DIR] [--no-build] [--detach] [--release] [--allow-focus] [--auto-only | --manual ID,ID] [--all]
#   bash scripts/harness/run.sh --check ui-design --list-manual
#   bash scripts/harness/run.sh --check ui-design|all --plan [--release] [--all]
#   bash scripts/harness/run.sh --soak [--platform NAME] [--results DIR] [--no-build] [--detach] [-- <the harness's soak options>]
#
# --allow-focus runs the steps that take the focus from the desktop too (a step's "takesFocus": macOS's real
# full screen, for now); without it they are not run, neither passed nor failed.
#
# --release runs the steps kept for the release tests too (a step's "release": the file dialog's, for
# now), which are skipped otherwise.
#
# --auto-only runs the automatic steps alone (the harness's --auto-only): the manual ones are not run, the
# harness finishes by itself after the last, and neither window takes the focus.
#
# --manual a,b asks only those manual steps (the harness's --manual), to recheck a fix: every automatic
# step runs, and the other manual steps are "not rechecked" in the summary, neither passed nor failed. An
# id that is not one of the check's manual steps is refused before anything starts, naming them; not with
# --auto-only. --list-manual prints the check's manual steps (id: title) and starts nothing; it builds
# nothing either, so it reads the check with the harness already built.
#
# The regression schedule (docs/development.md, "Dev harness"): a run takes the steps that are active
# (new, not yet stable, failed of late, or what they cover changed since their last pass, each with its reason) and the
# stable ones that are due (a week since their last pass here, or --release); a stable manual step that is
# not due is not asked ("regression: not due"). Before it starts, the run prints that plan; a check with
# nothing to run is not started. --all runs every step. --plan prints the plan alone, for the check or, with
# --check all, every one, and starts and builds nothing (it reads the check with the harness already built).
#
# --soak runs the load and soak test (harness/soak/soak.json) instead of a check list, unfocused;
# scripts/soak.sh starts it with its options (what follows --: --soak-minutes, --sample-minutes, ...).
#
# --platform names the results' folder (wsl, linux or macos by default). --detach returns once the harness
# is started, leaving it to the user (for a start over ssh); otherwise this waits until the harness quits.
# The results folder is given absolute, so a harness macOS opens again with no arguments (Quit & Reopen,
# after a permission), which takes the run up from its record, writes where this said; on macOS a wait
# without --detach ends with the first harness, not the reopened one.
#
# WSL: a run of automatic steps alone (--auto-only, or --soak) opens its windows on a private X display
# (Xvfb, scripts/harness/off-screen.sh), never on WSLg's: WSLg's Windows client activates every new window,
# taking the focus from the user's own work. It needs Xvfb (sudo apt-get install -y xvfb), and does not start
# without it. A run with manual steps opens on WSLg, to be looked at.
#
# Linux over ssh (no DISPLAY or WAYLAND_DISPLAY here): the graphical session's environment is taken from
# its plasmashell (KDE). macOS: the harness is started with
# open (LaunchServices), so it runs in the user's session; it starts Termpaper itself.
#
# The harness must be a build whose helpers start with no window (568cb05, its --features says
# no-window-helpers): an older one opened a visible terminal window on Windows for each git it ran. It is
# asked first, before anything else of it runs, --no-build or not; an older build is refused.
#
# The run's results: <results>/<platform>/<check>/<stamp>/ (harness-results in the repository by default),
# and the harness's own output, should it fail to start, in <results>/<platform>/harness-output.txt.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
# The builds go in the repository's target-harness (ignored by git, kept by a checkout), except under
# WSL, where the repository is on the Windows drive and builds there are slow: ~/termpaper-harness-target.
case "$repo" in
  /mnt/*) target="${TERMPAPER_HARNESS_TARGET:-$HOME/termpaper-harness-target}" ;;
  *) target="${TERMPAPER_HARNESS_TARGET:-$repo/target-harness}" ;;
esac
check=smoke
platform=''
results="$repo/harness-results"
build=1
detach=0
release=()
allow_focus=()
auto_only=()
manual=()
list_manual=0
all=()
show_plan=0
soak=0
extra=()
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check="${2:?--check needs a name}"; shift 2 ;;
    --platform) platform="${2:?--platform needs a name}"; shift 2 ;;
    --results) results="${2:?--results needs a folder}"; shift 2 ;;
    --no-build) build=0; shift ;;
    --detach) detach=1; shift ;;
    --release) release=(--release); shift ;;
    --allow-focus) allow_focus=(--allow-focus); shift ;;
    --auto-only) auto_only=(--auto-only); shift ;;
    --manual) manual=(--manual "${2:?--manual needs step ids, as a,b}"); shift 2 ;;
    --list-manual) list_manual=1; build=0; shift ;;
    --all) all=(--all); shift ;;
    --plan) show_plan=1; build=0; shift ;;
    --soak) soak=1; check=soak; shift ;;
    --) shift; extra=("$@"); break ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$check" in
  "" | -* | *[!a-z0-9-]*) echo "--check $check: a check list's name is lower-case letters, digits and -" >&2; exit 2 ;;
esac
# The ids go into the harness's command line (over ssh too): ids and commas, nothing else.
if [ ${#manual[@]} -gt 0 ]; then
  case "${manual[1]}" in
    "" | [!a-z0-9]* | *[!a-z0-9,-]*) echo "--manual ${manual[1]}: step ids, lower-case letters, digits and -, with commas between" >&2; exit 2 ;;
  esac
  [ ${#auto_only[@]} -eq 0 ] || { echo "--manual asks some manual steps, --auto-only none: give one of them" >&2; exit 2; }
  [ "$soak" -eq 0 ] || { echo "--manual is for a check list's run, not --soak" >&2; exit 2; }
fi
os="$(uname -s)"
if [ -z "$platform" ]; then
  if [ "$os" = Darwin ]; then platform=macos
  elif [ -n "${WSL_DISTRO_NAME:-}" ] || [ -d /mnt/wslg ]; then platform=wsl
  else platform=linux
  fi
fi
[ "$build" -eq 0 ] || bash "$repo/scripts/harness/build.sh"

check_file="$repo/harness/checks/$check.json"
# TERMPAPER_SOAK_PLAN: another soak plan (a probe's), a soak.json under the repository's harness/.
if [ "$soak" -eq 1 ]; then
  check_file="$repo/harness/soak/soak.json"
  case "${TERMPAPER_SOAK_PLAN:-}" in
    "") ;;
    "$repo"/harness/*/soak.json) check_file="$TERMPAPER_SOAK_PLAN" ;;
    *) echo "TERMPAPER_SOAK_PLAN: a soak.json under $repo/harness/" >&2; exit 2 ;;
  esac
fi
termpaper="$target/termpaper/release/termpaper"
harness="$target/harness/release/termpaper-harness"
# The harness's build has the no-window helpers: an older one does not know --features, or does not list it.
[ -f "$harness" ] || { echo "missing: $harness (build with scripts/harness/build.sh)" >&2; exit 2; }
if ! "$harness" --features 2> /dev/null < /dev/null | grep -qx no-window-helpers; then
  echo "this harness was built without the no-window fix (568cb05): rebuild it from this checkout (run without --no-build)" >&2
  exit 1
fi
# The check's manual steps (id: title), with a --manual filter checked first: the harness's --list-manual,
# which opens no window and says what it refuses itself.
if [ "$list_manual" -eq 1 ] || [ ${#manual[@]} -gt 0 ]; then
  for f in "$check_file" "$harness"; do
    [ -f "$f" ] || { echo "missing: $f (build with scripts/harness/build.sh)" >&2; exit 2; }
  done
  if [ "$list_manual" -eq 1 ]; then exec "$harness" --check "$check_file" --list-manual ${manual[@]+"${manual[@]}"}; fi
  "$harness" --check "$check_file" --list-manual "${manual[@]}" > /dev/null || exit 2
fi
# The history of the harness's other clones on this machine (remote.ps1 -Dir: ~/termpaper-harness-*), read
# by the regression schedule too.
history=()
case "$(basename "$repo")" in
  termpaper-harness*)
    for d in "$(dirname "$repo")"/termpaper-harness*/harness-results; do
      if [ -d "$d" ] && [ "$d" != "$repo/harness-results" ]; then history+=(--history "$d"); fi
    done ;;
esac
# The regression schedule's plan, printed: the harness's --plan, which opens no window (exit 3: the check
# has nothing to run).
if [ "$soak" -eq 0 ]; then
  planned="$check_file"
  [ "$check" != all ] || planned="$repo/harness/checks"
  for f in "$planned" "$harness"; do
    [ -e "$f" ] || { echo "missing: $f (build with scripts/harness/build.sh)" >&2; exit 2; }
  done
  mkdir -p "$results"
  code=0
  "$harness" --check "$planned" --plan --results "$results" --platform "$platform" ${release[@]+"${release[@]}"} ${allow_focus[@]+"${allow_focus[@]}"} ${all[@]+"${all[@]}"} ${history[@]+"${history[@]}"} || code=$?
  if [ "$show_plan" -eq 1 ]; then [ "$code" -eq 3 ] && exit 0; exit "$code"; fi
  if [ "$code" -eq 3 ]; then echo "nothing to run: every step of $check is stable and not due on $platform (--all runs it)"; exit 0; fi
  [ "$code" -eq 0 ] || exit "$code"
fi
for f in "$check_file" "$termpaper" "$harness"; do
  [ -f "$f" ] || { echo "missing: $f (build with scripts/harness/build.sh)" >&2; exit 2; }
done
mkdir -p "$results/$platform"
results="$(cd "$results" && pwd)"
output="$results/$platform/harness-output.txt"
plan=(--check "$check_file")
[ "$soak" -eq 0 ] || plan=(--soak "$check_file")
args=("${plan[@]}" --termpaper "$termpaper" --results "$results" --platform "$platform" ${release[@]+"${release[@]}"} ${allow_focus[@]+"${allow_focus[@]}"} ${auto_only[@]+"${auto_only[@]}"} ${manual[@]+"${manual[@]}"} ${all[@]+"${all[@]}"} ${history[@]+"${history[@]}"} ${extra[@]+"${extra[@]}"})
echo "starting the harness on $platform with $check_file"
[ ${#manual[@]} -eq 0 ] || echo "manual steps asked: ${manual[1]} (the others: not rechecked)"
echo "results: $results/$platform/$check/<stamp>/"

if [ "$os" = Darwin ]; then
  app="$target/harness/release/bundle/macos/Termpaper Harness.app"
  [ -d "$app" ] || { echo "missing: $app (build with scripts/harness/build.sh)" >&2; exit 2; }
  # -n: a new instance even if one runs; --stdout/--stderr: its output, should it fail to start.
  # -g: a run no one is at (--soak, --auto-only) opens in the background, never brought to the front.
  background=()
  if [ "$soak" -eq 1 ] || [ ${#auto_only[@]} -gt 0 ]; then background=(-g); fi
  # The screen kept awake, and so unlocked, while the harness runs: an idle Mac starts its screen saver and
  # locks, and a locked Mac's WebKit draws no frames, so the run hangs at its first frame-timed command
  # (the experimental run of 2026-12-20). caffeinate -u wakes it as a user would; -d -i hold it until the
  # harness exits (-w).
  keep_awake() {
    local pid=""
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      pid="$(pgrep -n -f 'Termpaper Harness.app/Contents/MacOS/termpaper-harness' || true)"
      [ -n "$pid" ] && break
      sleep 1
    done
    if [ -n "$pid" ]; then
      caffeinate -u -t 5 > /dev/null 2>&1 &
      nohup caffeinate -d -i -w "$pid" > /dev/null 2>&1 < /dev/null &
      echo "screen: kept awake while the harness (pid $pid) runs"
    else
      echo "screen: no harness found to keep the screen awake for" >&2
    fi
  }
  if [ "$detach" -eq 1 ]; then
    open ${background[@]+"${background[@]}"} -n --stdout "$output" --stderr "$output" "$app" --args "${args[@]}"
    keep_awake
  else
    keep_awake &
    open ${background[@]+"${background[@]}"} -n -W --stdout "$output" --stderr "$output" "$app" --args "${args[@]}"
  fi
else
  if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
    # Over ssh: the graphical session's environment, from its plasmashell.
    pid="$(pgrep -u "$(id -u)" -x plasmashell | head -1 || true)"
    [ -n "$pid" ] || { echo "no display, and no plasmashell to take a graphical session's environment from" >&2; exit 2; }
    while IFS= read -r -d '' kv; do
      case "$kv" in
        WAYLAND_DISPLAY=*|DISPLAY=*|XAUTHORITY=*|XDG_RUNTIME_DIR=*|DBUS_SESSION_BUS_ADDRESS=*|XDG_CURRENT_DESKTOP=*|XDG_SESSION_TYPE=*|KDE_FULL_SESSION=*|XDG_SESSION_DESKTOP=*) export "$kv" ;;
      esac
    done < "/proc/$pid/environ"
  fi
  # KDE outside WSL (native Linux): the screen on, and kept from blanking while the harness runs. With it off
  # (DPMS), KWin draws nothing and sends no frame callbacks, so windows never take a new size and the drawing
  # steps fail (the restore run of 2026-11-11). kde-inhibit holds the inhibition until the harness exits.
  keep_on=()
  if [ "$platform" != wsl ] && command -v kscreen-doctor > /dev/null; then
    kscreen-doctor --dpms on > /dev/null 2>&1 || echo "kscreen-doctor --dpms on failed" >&2
    echo "screen: $(kscreen-doctor --dpms show 2>&1 | tr '\n' ' ')"
    if command -v kde-inhibit > /dev/null; then keep_on=(kde-inhibit --power --screenSaver); fi
  fi
  # WSL, automatic steps only (or a soak): the windows go on a private display (off-screen.sh), never on
  # WSLg's, whose Windows client activates every new window and takes the user's focus. A run with manual
  # steps stays on WSLg: those steps are answered by looking.
  if [ "$platform" = wsl ] && { [ ${#auto_only[@]} -gt 0 ] || [ "$soak" -eq 1 ]; }; then
    command -v Xvfb > /dev/null || {
      echo "Xvfb is not installed: an automatic WSL run opens its windows on a private display so they never take the Windows desktop's focus (sudo apt-get install -y xvfb)" >&2
      exit 2
    }
    keep_on=(bash "$repo/scripts/harness/off-screen.sh" ${keep_on[@]+"${keep_on[@]}"})
  fi
  if [ "$detach" -eq 1 ]; then
    # setsid -f: forked and in a session of its own before this shell ends. Started with "&", it was still
    # this shell's child when the shell ended, and under WSL the session's relay (what `wsl -e` runs it in)
    # then ends every process it started, so the harness went with `wsl -e bash -lc ...`.
    setsid -f nohup ${keep_on[@]+"${keep_on[@]}"} "$harness" "${args[@]}" > "$output" 2>&1 < /dev/null
  else
    ${keep_on[@]+"${keep_on[@]}"} "$harness" "${args[@]}" > "$output" 2>&1 < /dev/null
  fi
fi
if [ "$detach" -eq 1 ] && [ "$soak" -eq 1 ]; then echo "started: it ends by itself at its time, or early with scripts/soak.sh --stop"
elif [ "$detach" -eq 1 ] && [ ${#auto_only[@]} -gt 0 ]; then echo "started: it finishes by itself after the last automatic step"
elif [ "$detach" -eq 1 ]; then echo "started: it finishes by itself once the last manual step is answered"; else echo "the harness quit"; fi
