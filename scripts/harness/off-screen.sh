#!/usr/bin/env bash
# Runs a command on a private X display of its own (Xvfb), never on the desktop's: used by run.sh for an
# automatic WSL run, whose windows WSLg would otherwise show on the Windows desktop, where its client
# (msrdc) activates each new window and takes the focus from the user's own work, whatever the window asks
# (GTK's accept-focus off is not honoured there). Termpaper and the harness are X11 clients of this display
# alone; the display ends with the command.
#
#   bash scripts/harness/off-screen.sh COMMAND [ARGS...]
set -euo pipefail

command -v Xvfb > /dev/null || {
  echo "Xvfb is not installed: an automatic WSL run opens its windows on a private display so they never take the Windows desktop's focus (sudo apt-get install -y xvfb)" >&2
  exit 2
}
# A display of its own, from :90 up, past any the desktop uses (WSLg's is :0), on Linux's abstract socket
# alone: WSLg's /tmp/.X11-unix is its own and not writable, and X clients try the abstract socket first.
xvfb=""
cleanup() {
  if [ -n "$xvfb" ]; then
    kill "$xvfb" 2> /dev/null || true
    wait "$xvfb" 2> /dev/null || true
  fi
}
trap cleanup EXIT
display=""
for n in $(seq 90 130); do
  [ -e "/tmp/.X$n-lock" ] && continue
  Xvfb ":$n" -screen 0 1920x1080x24 -nolisten tcp -nolisten unix > /dev/null 2>&1 &
  xvfb=$!
  # Ready once it holds the display's lock file; gone at once when the display was taken.
  for _ in $(seq 1 50); do
    kill -0 "$xvfb" 2> /dev/null || break
    [ -e "/tmp/.X$n-lock" ] && break
    sleep 0.1
  done
  if kill -0 "$xvfb" 2> /dev/null && [ -e "/tmp/.X$n-lock" ]; then
    display="$n"
    break
  fi
  wait "$xvfb" 2> /dev/null || true
  xvfb=""
done
[ -n "$display" ] || { echo "Xvfb did not start a display (:90 to :130)" >&2; exit 2; }
export DISPLAY=":$display"
# X11, and no Wayland: with WAYLAND_DISPLAY merely unset, GTK's Wayland backend still takes the default
# socket (wayland-0), WSLg's, and the windows showed on the desktop. A name with no socket, and GTK told X11
# (Termpaper keeps a GDK_BACKEND it is given: backend.rs).
export GDK_BACKEND=x11
export WAYLAND_DISPLAY=termpaper-off-screen-none
echo "display: a private one (Xvfb :$display), off the desktop"
"$@"
