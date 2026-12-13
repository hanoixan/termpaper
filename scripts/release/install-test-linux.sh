#!/usr/bin/env bash
# install-test-linux.sh - The Linux install tests, on a KDE or GNOME desktop (native Linux), with the test
# identity ("Termpaper Install Test", com.termpaper.installtest, program termpaper-installtest), so a
# Termpaper you use is never touched (INSTALL.md, "Install tests").
#
#   bash scripts/release/install-test-linux.sh <stage> --builds <folder>
#
# <folder> holds the test identity's builds at two versions, each in its own folder (<folder>/0.1.1,
# <folder>/0.1.2, as updater-e2e.sh --prepare makes them, the Flatpaks beside the packages). Stages:
#
#   deb       sudo apt-get installs the older .deb, starts it, installs the newer over it while it runs
#             (it runs on), asks you to click Settings > Updates > Restart, checks it came back as the newer
#             version with its windows, stops it, sudo apt-get removes it, checks the data was kept.
#   appimage  copies the older AppImage into ~/termpaper-itest/apps, serves the newer on 127.0.0.1:17633,
#             starts it, waits for it to find the update, asks you to click Install and restart, checks the
#             file was replaced and it came back with its windows, stops it and the server.
#   flatpak   flatpak installs (--user) the older bundle, starts it, checks its pane's shell runs on the host,
#             installs the newer over it, starts it again, checks the version and the data, uninstalls it.
#   cleanup   removes what the stages left: the test identity's data folders and ~/termpaper-itest, each
#             checked to be the test identity's first. Never a package or a runtime (the steps say how).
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
    *) echo "install-test-linux: unknown argument $1" >&2; exit 2 ;;
  esac
done
from='0.1.1'
to='0.1.2'
id='com.termpaper.installtest'
# The Flatpak's own ID (build-flatpak.sh --test-identity); inside it the app keeps its identifier, $id.
flatpak_id='io.github.hanoixan.TermpaperInstallTest'
binary='termpaper-installtest'
package='termpaper-install-test'
product='Termpaper Install Test'
work="$HOME/termpaper-itest"
data="${XDG_DATA_HOME:-$HOME/.local/share}/$id"
flatpak_data="$HOME/.var/app/$flatpak_id"
port=17633

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nFAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok: %s\n' "$*"; }

# wait_for <seconds> <what> <command...>: runs the command every half second until it succeeds.
wait_for() {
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

# The graphical session's environment, from its shell, for a start over ssh; the screen on (KWin draws
# nothing with it off).
gui_env() {
  if [ -z "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]; then
    local pid
    pid="$({ pgrep -u "$(id -u)" -x plasmashell || pgrep -u "$(id -u)" -x gnome-shell || true; } | head -1)"
    [ -n "$pid" ] || fail 'no graphical session (plasmashell, gnome-shell) to start the app in'
    while IFS= read -r -d '' kv; do
      case "$kv" in
        WAYLAND_DISPLAY=*|DISPLAY=*|XAUTHORITY=*|XDG_RUNTIME_DIR=*|DBUS_SESSION_BUS_ADDRESS=*|XDG_CURRENT_DESKTOP=*|XDG_SESSION_TYPE=*|KDE_FULL_SESSION=*|XDG_SESSION_DESKTOP=*) export "$kv" ;;
      esac
    done < "/proc/$pid/environ"
  fi
  if command -v kscreen-doctor > /dev/null; then kscreen-doctor --dpms on > /dev/null 2>&1 || true; fi
}

# start <command...>: in a session of its own, unfocused, its output in $work/app.out.
start() {
  mkdir -p "$work"
  setsid -f "$@" --unfocused > "$work/app.out" 2>&1 < /dev/null
}

# The test app's processes: those whose program is `$1` (a path), by /proc/<pid>/exe.
pids_of() {
  local exe="$1" pid link
  for pid in $(pgrep -u "$(id -u)" -f "[t]ermpaper-installtest" || true); do
    link="$(readlink "/proc/$pid/exe" 2>/dev/null || true)"
    case "$link" in "$exe" | "$exe (deleted)") echo "$pid" ;; esac
  done
}

# host_shell_runs: whether the user's login shell runs as a child of the host's flatpak-session-helper
# (what flatpak-spawn --host starts its commands from), by the program each child runs. pgrep -x cannot
# name the helper: its name is longer than the 15 characters pgrep matches.
host_shell_runs() {
  local want helper pid
  want="$(readlink -f "$(getent passwd "$(id -un)" | cut -d: -f7)")"
  for helper in $(pgrep -u "$(id -u)" -f '[f]latpak-session-helper' || true); do
    for pid in $(pgrep -P "$helper" || true); do
      if [ "$(readlink -f "/proc/$pid/exe" 2> /dev/null)" = "$want" ]; then return 0; fi
    done
  done
  return 1
}

# flatpak_pane_seen: whether the host's watcher (src-tauri/src/flatpak.rs) reports a pane whose shell is
# the user's login shell, with that shell as its terminal's foreground (it sits at its prompt).
flatpak_pane_seen() {
  local want state pid fg
  want="$(readlink -f "$(getent passwd "$(id -un)" | cut -d: -f7)")"
  for state in "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/app/$flatpak_id/termpaper/panes/"*.state; do
    [ -f "$state" ] || continue
    read -r pid fg < "$state" || continue
    if [ "$(readlink -f "/proc/$pid/exe" 2> /dev/null)" = "$want" ] && [ "$fg" = "$pid" ]; then return 0; fi
  done
  return 1
}

# appimage_pids <file>: the apps of that AppImage (its program runs from the AppImage's mount, so they are
# found by the AppImage's own name in their environment).
appimage_pids() {
  local pid
  for pid in $(pgrep -u "$(id -u)" -f "[t]ermpaper-installtest" || true); do
    if tr '\0' '\n' < "/proc/$pid/environ" 2> /dev/null | grep -qx "APPIMAGE=$1"; then echo "$pid"; fi
  done
}
appimage_runs() { [ -n "$(appimage_pids "$1")" ]; }
appimage_gone() { ! appimage_runs "$1"; }

# appimage_pane_clean <file>: whether a pane's shell of that AppImage's app runs with the user's
# environment: none of the AppImage's variables, nothing from its mount (src-tauri/src/appimage.rs).
appimage_pane_clean() {
  local app child env
  for app in $(appimage_pids "$1"); do
    for child in $(pgrep -P "$app" || true); do
      case "$(readlink "/proc/$child/exe" 2> /dev/null)" in */bash | */zsh | */fish | */sh) ;; *) continue ;; esac
      env="$(tr '\0' '\n' < "/proc/$child/environ" 2> /dev/null)" || continue
      if printf '%s\n' "$env" | grep -qE '^(APPDIR|APPIMAGE|ARGV0|OWD|PYTHONHOME|GTK_PATH|GTK_EXE_PREFIX|GTK_DATA_PREFIX|GSETTINGS_SCHEMA_DIR|GIO_MODULE_DIR|GDK_PIXBUF_MODULE_FILE)=|/\.mount_'; then
        printf 'the pane %s has the AppImage'"'"'s environment:\n%s\n' "$child" "$(printf '%s\n' "$env" | grep -E '^(APPDIR|APPIMAGE|PYTHONHOME|GTK_|GIO_|GDK_|GSETTINGS)|/\.mount_')" >&2
        return 1
      fi
      return 0
    done
  done
  return 1
}

# stop <program>: ends the test app's processes of that program (TERM, then KILL after 15 s).
stop() {
  local exe="$1" pid
  for pid in $(pids_of "$exe"); do kill -TERM "$pid" 2>/dev/null || true; done
  local tries=30
  while [ -n "$(pids_of "$exe")" ] && [ "$tries" -gt 0 ]; do sleep 0.5; tries=$((tries - 1)); done
  for pid in $(pids_of "$exe"); do kill -KILL "$pid" 2>/dev/null || true; done
  [ -z "$(pids_of "$exe")" ] || fail "$exe still runs"
}

# log_has <file> <from line> <pattern>: whether the log, after its first <from line> lines, matches.
log_has() {
  [ -f "$1" ] && tail -n "+$(( $2 + 1 ))" "$1" | grep -qE "$3"
}
lines_of() { if [ -f "$1" ]; then wc -l < "$1"; else echo 0; fi; }

# The settings the tests start with: no launch window (the windows come back by themselves), the log
# detailed, the check at start as given; and a file of the tests' own, to see the data folder kept.
settings() { # settings <data folder> <check at start: true|false>
  mkdir -p "$1"
  printf '{"showLaunchWindow":false,"detailedLog":true,"checkForUpdates":%s}\n' "$2" > "$1/settings.json"
  echo "kept $(date +%s)" > "$1/itest-keep.txt"
}
kept() { # kept <data folder>
  [ -f "$1/itest-keep.txt" ] && [ -f "$1/settings.json" ] || fail "the data in $1 was not kept"
  pass "settings and data kept in $1"
}

file_in() { # file_in <folder> <glob>: the one file matching
  local found=("$1"/$2)
  [ "${#found[@]}" = 1 ] && [ -f "${found[0]}" ] || fail "no single $2 in $1"
  echo "${found[0]}"
}

[ -n "$builds" ] || [ "$stage" = cleanup ] || fail 'give --builds <folder with 0.1.1/ and 0.1.2/>'
# Every stage's own folder (the app's and the server's output), which cleanup removes: made here, for each.
if [ "$stage" != cleanup ]; then mkdir -p "$work"; fi

case "$stage" in
  deb)
    old="$(file_in "$builds/$from" '*.deb')"
    new="$(file_in "$builds/$to" '*.deb')"
    exe="/usr/bin/$binary"
    say "Precheck: no test package, nothing at $exe, no test data"
    ! dpkg-query -W "$package" > /dev/null 2>&1 || fail "$package is installed already (sudo apt-get remove $package)"
    [ ! -e "$exe" ] || fail "$exe exists"
    [ ! -e "$data" ] || fail "$data exists (run the cleanup stage)"
    gui_env
    log="$data/logs/termpaper.log"
    say "Install $from (sudo apt-get install)"
    sudo apt-get install -y "$old"
    [ "$(dpkg-query -W -f '${Version}' "$package")" = "$from" ] || fail "not $from"
    # The entry is named after the windows' app id, the program's name (build-linux.sh), not the product's.
    [ -x "$exe" ] && [ -f "/usr/share/applications/$binary.desktop" ] || fail 'the program or the menu entry is missing'
    [ ! -e "/usr/share/applications/$product.desktop" ] || fail "a second entry, $product.desktop"
    grep -qx "StartupWMClass=$binary" "/usr/share/applications/$binary.desktop" || fail 'StartupWMClass'
    pass "$package $from installed: $exe, its menu entry and icons"
    settings "$data" false
    start "$exe"
    wait_for 60 "it runs as a .deb ($from)" log_has "$log" 0 "install: Deb $from"
    pid="$(pids_of "$exe" | head -1)"
    say "Upgrade to $to while it runs"
    before="$(lines_of "$log")"
    sudo apt-get install -y "$new"
    [ "$(dpkg-query -W -f '${Version}' "$package")" = "$to" ] || fail "not $to"
    kill -0 "$pid" || fail 'the running app ended with the upgrade'
    readlink "/proc/$pid/exe" | grep -q ' (deleted)$' || fail 'its program was not replaced'
    pass "upgraded in place to $to; the running app ($pid) runs on"
    wait_for 10 "it saw the program replaced (the gear has its dot)" log_has "$log" "$before" "update: the program was replaced"
    at="$(lines_of "$log")"
    alive='[ -n "$(pids_of "$exe")" ]'
    eval "$alive" || fail "the app is not running at the click (its window closed, or it ended): see $log"
    say "CLICK: in the Termpaper Install Test window, the gear > Updates > Restart (it opened without the focus, so it may be behind other windows: its taskbar entry is Termpaper)"
    wait_click "$click_wait" "it restarted as $to" "$alive" log_has "$log" "$at" "install: Deb $to"
    wait_for 30 'with its windows (the restore mark taken)' log_has "$log" "$at" 'restore mark found \(taken, '
    # A restart runs the new program in place (the same process, its shells kept): none runs the old one.
    for p in $(pids_of "$exe"); do
      if readlink "/proc/$p/exe" | grep -q ' (deleted)$'; then fail "the run $p still runs the replaced program"; fi
    done
    pass "it runs the new program ($to), none the replaced one"
    kept "$data"
    stop "$exe"
    say 'Uninstall (sudo apt-get remove)'
    sudo apt-get remove -y "$package"
    [ ! -e "$exe" ] || fail "$exe is still there"
    kept "$data"
    say 'PASS: deb'
    ;;

  appimage)
    old="$(file_in "$builds/$from" '*.AppImage')"
    serve="$builds/$to"
    [ -f "$serve/latest.json" ] || fail "no $serve/latest.json"
    [ ! -e "$data" ] || fail "$data exists (run the cleanup stage)"
    mkdir -p "$work/apps"
    image="$work/apps/$(basename "$old")"
    cp -f "$old" "$image"
    chmod +x "$image"
    gui_env
    log="$data/logs/termpaper.log"
    say "Serve $to on 127.0.0.1:$port"
    python3 -m http.server --bind 127.0.0.1 --directory "$serve" "$port" > "$work/server.out" 2>&1 &
    server=$!
    trap 'kill "$server" 2> /dev/null || true' EXIT
    wait_for 10 'the server answers' python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:$port/latest.json')"
    settings "$data" true
    start "$image"
    wait_for 60 "it runs as an AppImage ($from)" log_has "$log" 0 "install: AppImage $from"
    wait_for 30 "its pane has your environment, not the AppImage's ($from)" appimage_pane_clean "$image"
    wait_for 90 "it found $to at its start" log_has "$log" 0 "update: $to is available"
    at="$(lines_of "$log")"
    alive='appimage_runs "$image"'
    eval "$alive" || fail "the app is not running at the click (its window closed, or it ended): see $log"
    say "CLICK: in the Termpaper Install Test window, the gear (it has a dot) > Updates > Install and restart (it opened without the focus, so it may be behind other windows: its taskbar entry is Termpaper)"
    wait_click "$click_wait" "it restarted as $to" "$alive" log_has "$log" "$at" "install: AppImage $to"
    wait_for 30 'with its windows (the restore mark taken)' log_has "$log" "$at" 'restore mark found \(taken, '
    [ -x "$image" ] || fail "$image is gone"
    cmp -s "$image" "$(file_in "$builds/$to" '*.AppImage')" || fail "$image is not $to's AppImage"
    pass "$image replaced by $to's, under the same name"
    kept "$data"
    wait_for 30 "its pane has your environment, not the AppImage's (again, as $to)" appimage_pane_clean "$image"
    # The AppImage's program runs from its mount: found by the AppImage's own name in its environment.
    for pid in $(appimage_pids "$image"); do kill -TERM "$pid" 2> /dev/null || true; done
    wait_for 15 'it ended' appimage_gone "$image"
    say 'PASS: appimage'
    ;;

  flatpak)
    old="$(file_in "$builds/$from" '*.flatpak')"
    new="$(file_in "$builds/$to" '*.flatpak')"
    command -v flatpak > /dev/null || fail 'no flatpak'
    ! flatpak info --user "$flatpak_id" > /dev/null 2>&1 || fail "$flatpak_id is installed already (flatpak uninstall --user $flatpak_id)"
    [ ! -e "$flatpak_data" ] || fail "$flatpak_data exists (run the cleanup stage)"
    gui_env
    log="$flatpak_data/data/$id/logs/termpaper.log"
    say "Install $from (flatpak install --user)"
    flatpak install --user --noninteractive "$old"
    settings "$flatpak_data/data/$id" false
    start flatpak run "$flatpak_id"
    wait_for 90 "it runs as a Flatpak ($from)" log_has "$log" 0 "install: Flatpak $from"
    # Its pane's shell is the host's: a child of the host's flatpak-session-helper, outside the sandbox.
    wait_for 30 "its pane runs your login shell on the host ($(getent passwd "$(id -un)" | cut -d: -f7))" host_shell_runs
    wait_for 15 "Termpaper sees the pane's host shell and its foreground (flatpak.rs's watcher)" flatpak_pane_seen
    say "Upgrade to $to"
    flatpak install --user --noninteractive --reinstall "$new"
    flatpak kill "$flatpak_id" 2> /dev/null || true
    wait_for 20 'the old run ended' bash -c "! flatpak ps --columns=application | grep -qx '$flatpak_id'"
    at="$(lines_of "$log")"
    start flatpak run "$flatpak_id"
    wait_for 90 "it runs as $to" log_has "$log" "$at" "install: Flatpak $to"
    kept "$flatpak_data/data/$id"
    flatpak kill "$flatpak_id" 2> /dev/null || true
    wait_for 20 'it ended' bash -c "! flatpak ps --columns=application | grep -qx '$flatpak_id'"
    say 'Uninstall (flatpak uninstall --user)'
    flatpak uninstall --user --noninteractive "$flatpak_id"
    kept "$flatpak_data/data/$id"
    say 'PASS: flatpak'
    ;;

  cleanup)
    for dir in "$data" "$flatpak_data" "$HOME/.cache/$id" "$HOME/.cache/$binary" "$HOME/.local/share/$binary" "$work"; do
      case "$dir" in *installtest* | "$flatpak_data" | "$HOME/termpaper-itest") ;; *) fail "not the test identity's: $dir" ;; esac
      if [ -d "$dir" ]; then rm -r -- "$dir"; echo "removed $dir"; fi
    done
    say 'Clean (packages and runtimes, if any, are removed with apt-get and flatpak: see the steps)'
    ;;

  *)
    sed -n '2,22p' "$0"
    exit 2
    ;;
esac
