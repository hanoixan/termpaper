#!/usr/bin/env bash
# install-test-macos.sh - The macOS install tests, with the test identity ("Termpaper Install Test",
# com.termpaper.installtest), so a Termpaper you use is never touched (INSTALL.md, "Install tests").
#
#   bash scripts/release/install-test-macos.sh <stage> --builds <folder>
#
# <folder> holds the test identity's builds at two versions (<folder>/0.1.1, <folder>/0.1.2, as
# updater-e2e.sh --prepare makes them). Stages:
#
#   updater   copies the older disk image's app into /Applications (as a drag does), serves the newer on
#             127.0.0.1:17633, starts it (open -g: it takes no focus), waits for it to find the update, asks
#             you to click Install and restart, checks the app in Applications is the newer and came back with
#             its windows, and stops it.
#   replace   puts the older app back in Applications and starts it, replaces it with the newer while it runs
#             (as a drag over it does), asks you to click Settings > Updates > Restart, checks it came back as
#             the newer with its windows, stops it, and removes the app from Applications (an uninstall),
#             checking the data was kept.
#   cleanup   removes the test identity's data folders and the app in Applications, if left, each checked to
#             be the test identity's first.
#
# Every wait is bounded; every process stopped is one a stage started, found by its program's path.
set -euo pipefail
# How long a stage waits for your click (seconds): CLICK_WAIT, default 300.
click_wait="${CLICK_WAIT:-300}"
[[ "$click_wait" =~ ^[0-9]+$ ]] || { echo "CLICK_WAIT is not a number of seconds" >&2; exit 2; }

stage="${1:-}"
shift || true
builds=''
while [ $# -gt 0 ]; do
  case "$1" in
    --builds) builds="$2"; shift 2 ;;
    *) echo "install-test-macos: unknown argument $1" >&2; exit 2 ;;
  esac
done
from='0.1.1'
to='0.1.2'
id='com.termpaper.installtest'
product='Termpaper Install Test'
app="/Applications/$product.app"
exe="$app/Contents/MacOS/termpaper"
data="$HOME/Library/Application Support/$id"
log="$HOME/Library/Logs/$id/termpaper.log"
port=17633
root="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nFAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok: %s\n' "$*"; }
wait_for() { # wait_for <seconds> <what> <command...>
  local seconds="$1" what="$2"; shift 2
  local tries=$((seconds * 2))
  while [ "$tries" -gt 0 ]; do
    if "$@" > /dev/null 2>&1; then pass "$what"; return 0; fi
    sleep 0.5
    tries=$((tries - 1))
  done
  fail "$what (not within ${seconds}s)"
}
# wait_click <seconds> <what> <alive> <command...>: wait_for, for a step that waits on your click, failing at
# once when the app is gone (<alive>, a command run as `eval`, fails for 15 s on end: its window closed, or it
# ended) rather than waiting for a click that cannot come.
wait_click() {
  local seconds="$1" what="$2" alive="$3"; shift 3
  local tries=$((seconds * 2)) gone=0
  while [ "$tries" -gt 0 ]; do
    if "$@" > /dev/null 2>&1; then pass "$what"; return 0; fi
    if eval "$alive"; then gone=0; else gone=$((gone + 1)); fi
    [ "$gone" -lt 30 ] || fail "the app is not running any more (its window closed, or it ended): $what cannot come; its log: $log"
    sleep 0.5
    tries=$((tries - 1))
  done
  fail "$what (not within ${seconds}s)"
}

log_has() { [ -f "$log" ] && tail -n "+$(( $1 + 1 ))" "$log" | grep -qE "$2"; }
lines() { if [ -f "$log" ]; then wc -l < "$log" | tr -d ' '; else echo 0; fi; }
pids() { pgrep -u "$(id -u)" -f "[/]Applications/$product.app/Contents/MacOS/termpaper" || true; }
version_in_applications() { /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist"; }
stop() {
  local pid
  for pid in $(pids); do kill -TERM "$pid" 2> /dev/null || true; done
  local tries=30
  while [ -n "$(pids)" ] && [ "$tries" -gt 0 ]; do sleep 0.5; tries=$((tries - 1)); done
  for pid in $(pids); do kill -KILL "$pid" 2> /dev/null || true; done
  [ -z "$(pids)" ] || fail "$product still runs"
}
# put_app <version>: the app from that version's disk image into Applications, in place of one there.
put_app() {
  local dmg mount
  dmg=("$builds/$1"/*.dmg)
  [ -f "${dmg[0]}" ] || fail "no disk image in $builds/$1"
  mount="$(mktemp -d /tmp/termpaper-itest-dmg.XXXXXX)"
  hdiutil attach -nobrowse -readonly -mountpoint "$mount" "${dmg[0]}" > /dev/null
  # Copied in a subshell, so a failed copy still detaches the image before the stage ends.
  local copied=0
  (
    set -e
    if [ -d "$app/Contents" ]; then rm -r -- "$app"; fi
    ditto "$mount/$product.app" "$app"
  ) || copied=$?
  hdiutil detach "$mount" > /dev/null || hdiutil detach -force "$mount" > /dev/null
  rmdir "$mount"
  [ "$copied" = 0 ] || fail "the app could not be copied into Applications"
  [ "$(version_in_applications)" = "$1" ] || fail "the app in Applications is not $1"
  pass "$product $1 in Applications"
}
settings() { # settings <check at start: true|false>
  mkdir -p "$data"
  printf '{"showLaunchWindow":false,"detailedLog":true,"checkForUpdates":%s}\n' "$1" > "$data/settings.json"
  echo "kept $(date +%s)" > "$data/itest-keep.txt"
}
kept() {
  [ -f "$data/itest-keep.txt" ] && [ -f "$data/settings.json" ] || fail "the data in $data was not kept"
  pass 'settings and data kept'
}
start() { open -g -n "$app" --args --unfocused; }

[ -n "$builds" ] || [ "$stage" = cleanup ] || fail 'give --builds <folder with 0.1.1/ and 0.1.2/>'

case "$stage" in
  updater)
    [ ! -e "$app" ] || fail "$app exists (run the cleanup stage)"
    [ ! -e "$data" ] || fail "$data exists (run the cleanup stage)"
    put_app "$from"
    say "Serve $to on 127.0.0.1:$port"
    node "$root/scripts/release/serve-updates.mjs" --dir "$builds/$to" --port "$port" > /tmp/termpaper-itest-server.out 2>&1 &
    server=$!
    trap 'kill "$server" 2> /dev/null || true' EXIT
    wait_for 10 'the server answers' curl -sf "http://127.0.0.1:$port/latest.json"
    settings true
    start
    wait_for 60 "it runs from Applications ($from)" log_has 0 "install: App $from"
    wait_for 90 "it found $to at its start" log_has 0 "update: $to is available"
    at="$(lines)"
    [ -n "$(pids)" ] || fail "the app is not running at the click (its window closed, or it ended): see $log"
    say "CLICK: in the Termpaper Install Test window, the gear (it has a dot) > Updates > Install and restart (it opened without the focus, so it may be behind other windows: its Dock icon is Termpaper Install Test)"
    wait_click "$click_wait" "it restarted as $to" '[ -n "$(pids)" ]' log_has "$at" "install: App $to"
    wait_for 30 'with its windows (the restore mark taken)' log_has "$at" 'restore mark found \(taken\)'
    [ "$(version_in_applications)" = "$to" ] || fail "the app in Applications is not $to"
    pass "the app in Applications replaced by $to's"
    kept
    stop
    say 'PASS: updater'
    ;;

  replace)
    [ -e "$data" ] || settings false
    stop
    put_app "$from"
    at="$(lines)"
    start
    wait_for 60 "it runs from Applications ($from)" log_has "$at" "install: App $from"
    pid="$(pids | head -1)"
    say "Replace it with $to while it runs"
    before="$(lines)"
    put_app "$to"
    kill -0 "$pid" || fail 'the running app ended'
    wait_for 10 'it saw the app replaced (the gear has its dot)' log_has "$before" 'update: the program was replaced'
    at="$(lines)"
    [ -n "$(pids)" ] || fail "the app is not running at the click (its window closed, or it ended): see $log"
    say "CLICK: in the Termpaper Install Test window, the gear > Updates > Restart (it opened without the focus, so it may be behind other windows: its Dock icon is Termpaper Install Test)"
    wait_click "$click_wait" "it restarted as $to" '[ -n "$(pids)" ]' log_has "$at" "install: App $to"
    wait_for 30 'with its windows (the restore mark taken)' log_has "$at" 'restore mark found \(taken\)'
    kept
    stop
    say 'Uninstall (the app out of Applications)'
    rm -r -- "$app"
    kept
    say 'PASS: replace'
    ;;

  cleanup)
    stop
    if [ -d "$app/Contents" ]; then rm -r -- "$app"; echo "removed $app"; fi
    for dir in "$data" "$HOME/Library/Logs/$id" "$HOME/Library/WebKit/$id" "$HOME/Library/Caches/$id" \
      "$HOME/Library/Saved Application State/$id.savedState" "$HOME/Library/HTTPStorages/$id"; do
      case "$dir" in *installtest*) ;; *) fail "not the test identity's: $dir" ;; esac
      if [ -d "$dir" ]; then rm -r -- "$dir"; echo "removed $dir"; fi
    done
    for file in "$HOME/Library/Preferences/$id.plist"; do
      if [ -f "$file" ]; then rm -- "$file"; echo "removed $file"; fi
    done
    say 'Clean'
    ;;

  *)
    sed -n '2,22p' "$0"
    exit 2
    ;;
esac
