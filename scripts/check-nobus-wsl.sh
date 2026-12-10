#!/usr/bin/env bash
# The Linux no-session-bus checks, in WSL (WSLg; it opens Termpaper windows for a few seconds each):
# a plain `termpaper` from an interactive terminal (under `script`) with no D-Bus session bus
# returns at once, printing nothing, leaving the app detached (a session of its own), which logs
# within seconds and never autolaunches a bus; its pane's shell gets none of the variables it made
# up; and a second plain launch hands itself to it and exits at once. With a real bus where GLib
# looks, nothing changes.
#
# A `dbus-launch` on PATH that hangs (as the user's did) shows whether GLib's autolaunch ran.
# Everything runs in a temp HOME (and XDG folders, and a channel folder of its own), so the user's
# own Termpaper data and running Termpaper are never touched; only the processes it started are
# stopped.
#
# Usage, from Windows: wsl -e bash scripts/check-nobus-wsl.sh <termpaper binary> [scenario...]
#   scenarios: wslg (no bus, WSLg's XDG_RUNTIME_DIR; also the second launch), no-runtime-dir (no
#   bus, XDG_RUNTIME_DIR unset: GLib looks in ~/.cache), real-bus (a dbus-daemon at
#   $XDG_RUNTIME_DIR/bus), no-display (no DISPLAY, WAYLAND_DISPLAY or Wayland socket: the launch says
#   Termpaper could not start, and why; no window). All four by default. Exit status 1 if any check failed.
set -u
exe=$(readlink -f "${1:?usage: check-nobus-wsl.sh <termpaper binary> [scenario...]}")
shift
scenarios=("$@")
[ ${#scenarios[@]} -eq 0 ] && scenarios=(wslg no-runtime-dir real-bus no-display)
for s in "${scenarios[@]}"; do
  case "$s" in
    wslg | no-runtime-dir | real-bus | no-display) ;;
    *) echo "unknown scenario: $s (wslg, no-runtime-dir, real-bus or no-display)" >&2; exit 2 ;;
  esac
done
fail=0
check() { if eval "$2"; then echo "ok: $1"; else echo "FAILED: $1"; fail=1; fi; }

# Every process under $1, deepest last.
descendants() { local c; for c in $(pgrep -P "$1"); do echo "$c"; descendants "$c"; done; }
# The apps this run started: processes running $exe whose environment names this run's channel
# folder $1 (the launch detaches the app, so it is no child of anything here).
apps_of() {
  local p
  for p in $(pgrep -x "$(basename "$exe")"); do
    [ "$(readlink "/proc/$p/exe" 2>/dev/null)" = "$exe" ] || continue
    tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -qx "TERMPAPER_RUNTIME_DIR=$1" && echo "$p"
  done
}
# Stops $1 and everything under it.
stop_tree() {
  local all
  all="$1 $(descendants "$1")"
  kill $all 2>/dev/null
  sleep 1
  kill -9 $all 2>/dev/null
}
env_of() { tr '\0' '\n' <"/proc/$1/environ"; }

run() {
  local scenario=$1
  echo
  echo "== $scenario"
  local T
  T=$(mktemp -d /tmp/tp-nobus-check-XXXXXX)
  mkdir -m 700 "$T/run" "$T/xdg" "$T/bin"
  printf '#!/bin/sh\ntouch "%s/autolaunched"\nexec tail -f "%s/autolaunched"\n' "$T" "$T" >"$T/bin/dbus-launch"
  chmod +x "$T/bin/dbus-launch"
  local daemon=
  (
    export HOME=$T XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache \
      XDG_STATE_HOME=$T/state TERMPAPER_RUNTIME_DIR=$T/run SHELL=/bin/bash PATH="$T/bin:$PATH"
    unset DBUS_SESSION_BUS_ADDRESS NO_AT_BRIDGE
    case $scenario in
      no-runtime-dir) unset XDG_RUNTIME_DIR ;;
      # No Wayland socket either: GTK, as libwayland, would find $XDG_RUNTIME_DIR/wayland-0.
      no-display) unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET; export XDG_RUNTIME_DIR=$T/xdg ;;
      real-bus)
        export XDG_RUNTIME_DIR=$T/xdg
        dbus-daemon --session --address="unix:path=$T/xdg/bus" --fork --print-pid >"$T/daemon.pid"
        ;;
    esac
    cd "$T" || exit 2
    t0=$(date +%s%N)
    timeout 20 script -qfec "$exe" /dev/null >"$T/script.out" 2>&1 </dev/null
    echo "$? $(( ($(date +%s%N) - t0) / 1000000 ))" >"$T/first.status"
    for _ in $(seq 1 200); do
      log=$(find "$T" -name termpaper.log 2>/dev/null | head -1)
      if [ -n "$log" ] && grep -q "started; log" "$log"; then break; fi
      sleep 0.1
    done
    echo "first log line after $(( ($(date +%s%N) - t0) / 1000000 )) ms"
    if [ "$scenario" = wslg ] && [ -n "$(apps_of "$T/run")" ]; then
      sleep 1.5
      s0=$(date +%s%N)
      timeout 40 script -qfec "$exe --shell /bin/sh" /dev/null </dev/null >"$T/second.out" 2>&1
      echo "$? $(( ($(date +%s%N) - s0) / 1000000 ))" >"$T/second.status"
      sleep 1
    fi
  )
  local app log shell code=1 ms=99999
  app=$(apps_of "$T/run" | head -1)
  log=$(find "$T" -name termpaper.log 2>/dev/null | head -1)
  [ -f "$T/daemon.pid" ] && daemon=$(head -1 "$T/daemon.pid")
  [ -f "$T/first.status" ] && read -r code ms <"$T/first.status"
  echo "the launch from the terminal: exit $code after $ms ms"
  if [ "$scenario" = no-display ]; then
    check "it fails, within 5 s" '[ "$code" -ne 0 ] && [ "$ms" -lt 5000 ]'
    check "saying why in one line, pointing at the log" '[ "$(wc -l <"$T/script.out")" -eq 1 ] && grep -q "^Termpaper could not start: no display (no DISPLAY, and no Wayland socket) (see .*termpaper.log)" "$T/script.out"'
    check "the log says so" '[ -n "$log" ] && grep -q "could not start: no display" "$log"'
    check "no app is left" '[ -z "$app" ]'
    cat "$T/script.out"
    for p in $(apps_of "$T/run"); do stop_tree "$p"; done
    if [ -d "$T" ] && [ "${T#/tmp/tp-nobus-check-}" != "$T" ]; then rm -rf "$T"; fi
    return
  fi
  check "it returns 0 once the app's window is open (under 5 s)" '[ "$code" -eq 0 ] && [ "$ms" -lt 5000 ]'
  check "it prints nothing" '[ ! -s "$T/script.out" ]'
  check "the app logs within 20 s" '[ -n "$log" ] && grep -q "started; log" "$log"'
  check "the app runs, detached (a session of its own)" '[ -n "$app" ] && [ "$(ps -o sid= -p "$app" | tr -d " ")" = "$app" ]'
  check "dbus-launch never ran" '[ ! -e "$T/autolaunched" ]'
  if [ "$scenario" = real-bus ]; then
    check "a bus where GLib looks: nothing said, nothing changed" '[ -n "$log" ] && ! grep -q "D-Bus" "$log"'
  else
    check "it says it uses no bus" '[ -n "$log" ] && grep -q "no D-Bus session bus: none used" "$log"'
  fi
  shell=
  if [ -n "$app" ]; then
    for _ in $(seq 1 100); do
      shell=$(pgrep -P "$app" -x bash | head -1)
      [ -n "$shell" ] && break
      sleep 0.1
    done
  fi
  check "a pane's shell started" '[ -n "$shell" ]'
  if [ -n "$shell" ] && [ "$scenario" != real-bus ]; then
    check "the pane has no made-up bus address" '! env_of "$shell" | grep -q "^DBUS_SESSION_BUS_ADDRESS="'
    check "the pane has no NO_AT_BRIDGE" '! env_of "$shell" | grep -q "^NO_AT_BRIDGE="'
  fi
  if [ -n "$shell" ]; then
    check "the pane has no detached mark" '! env_of "$shell" | grep -q "^TERMPAPER_DETACHED="'
  fi
  if [ "$scenario" = wslg ]; then
    code=1 ms=99999
    [ -f "$T/second.status" ] && read -r code ms <"$T/second.status"
    echo "second launch: exit $code after $ms ms"
    check "the second launch exits 0 at once (under 2 s)" '[ "$code" -eq 0 ] && [ "$ms" -lt 2000 ]'
    check "the app took it" 'grep -q "a launch handed over: 2 argument(s)" "$log"'
    check "one app still" '[ "$(apps_of "$T/run" | wc -l)" -eq 1 ]'
    check "the second launch said nothing" '[ ! -s "$T/second.out" ]'
  fi
  echo "--- log"
  cat "$log" 2>/dev/null
  for p in $(apps_of "$T/run"); do stop_tree "$p"; done
  [ -n "$daemon" ] && stop_tree "$daemon"
  if [ -e "$T/autolaunched" ]; then pkill -f "$T/autolaunched" 2>/dev/null; fi
  if [ -d "$T" ] && [ "${T#/tmp/tp-nobus-check-}" != "$T" ]; then rm -rf "$T"; fi
}

for s in "${scenarios[@]}"; do run "$s"; done
echo
if [ "$fail" -ne 0 ]; then echo "some checks failed"; exit 1; fi
echo "all checks passed"
