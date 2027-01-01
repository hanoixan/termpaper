#!/usr/bin/env bash
# Runs a command on a private X display of its own (Xvfb), never on the desktop's: used by run.sh for an
# automatic WSL run, whose windows WSLg would otherwise show on the Windows desktop, where its client
# (msrdc) activates each new window and takes the focus from the user's own work, whatever the window asks
# (GTK's accept-focus off is not honoured there). Termpaper sees no Wayland display, so it is an X11 client
# of this display (backend.rs); the display ends with the command.
#
#   bash scripts/harness/off-screen.sh COMMAND [ARGS...]
set -euo pipefail

command -v Xvfb > /dev/null || {
  echo "Xvfb is not installed: an automatic WSL run opens its windows on a private display so they never take the Windows desktop's focus (sudo apt-get install -y xvfb)" >&2
  exit 2
}
number="$(mktemp)"
# -displayfd: Xvfb picks a free display and writes its number once it is ready.
Xvfb -displayfd 3 -screen 0 1920x1080x24 -nolisten tcp 3> "$number" > /dev/null 2>&1 &
xvfb=$!
cleanup() {
  kill "$xvfb" 2> /dev/null || true
  wait "$xvfb" 2> /dev/null || true
  [ -n "$number" ] && [ -f "$number" ] && rm -f -- "$number"
}
trap cleanup EXIT
for _ in $(seq 1 100); do
  [ -s "$number" ] && break
  kill -0 "$xvfb" 2> /dev/null || break
  sleep 0.1
done
display="$(head -1 "$number" 2> /dev/null || true)"
[ -n "$display" ] || { echo "Xvfb did not start a display" >&2; exit 2; }
export DISPLAY=":$display"
unset WAYLAND_DISPLAY
echo "display: a private one (Xvfb :$display), off the desktop"
"$@"
