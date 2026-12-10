#!/usr/bin/env bash
# updater-e2e.sh - The updater's end-to-end test on Linux (the AppImage) or macOS (the app), with nothing
# published (INSTALL.md, "Updater test"). The Windows one is updater-e2e.ps1.
#
#   bash scripts/release/updater-e2e.sh --prepare [--work <folder>]   # builds; installs nothing
#   bash scripts/release/updater-e2e.sh --serve [--work <folder>]     # serves the update until Ctrl+C
#        [--from 0.1.1] [--to 0.1.2] [--port 17633]
#
# --prepare makes, in --work (default release/updater-e2e-<os>): a signing key of the test's own (never the
# real updater key), and the test identity's builds ("Termpaper Install Test") at --from and --to, both
# with an updater that trusts that key and reads http://127.0.0.1:<port>/latest.json (plain HTTP, allowed
# for these builds alone). --to's folder holds its latest.json, whose download URL is on the same server.
# Linux builds with build-linux.sh (the AppImage), macOS with build-macos.sh (the app's .app.tar.gz).
#
# --serve serves --to's folder there, on this machine alone (scripts/release/serve-updates.mjs, or
# Python's http.server where there is no Node). Started from --from's AppImage (or its app, copied into
# Applications or ~/Applications), the test build finds --to at its start (or Settings > Updates > Check
# now), and "Install and restart" replaces the AppImage (the app) and starts it again with its windows.
set -euo pipefail

prepare=0
serve=0
from='0.1.1'
to='0.1.2'
port=17633
work=''
build_args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --prepare) prepare=1; shift ;;
    --serve) serve=1; shift ;;
    --from) from="${2:?--from needs a value}"; shift 2 ;;
    --to) to="${2:?--to needs a value}"; shift 2 ;;
    --port) port="${2:?--port needs a value}"; shift 2 ;;
    --work) work="${2:?--work needs a value}"; shift 2 ;;
    # Passed on to the build script (build-linux.sh --no-frontend, where there is no Node).
    --no-frontend) build_args+=("$1"); shift ;;
    *) echo "updater-e2e: unknown argument $1" >&2; exit 2 ;;
  esac
done
[[ "$port" =~ ^[0-9]+$ ]] || { echo "Not a port: $port" >&2; exit 2; }
root="$(cd "$(dirname "$0")/../.." && pwd)"
case "$(uname -s)" in
  Darwin) os=macos; build="$root/scripts/release/build-macos.sh" ;;
  Linux) os=linux; build="$root/scripts/release/build-linux.sh" ;;
  *) echo "updater-e2e.sh is for Linux and macOS (updater-e2e.ps1 on Windows)" >&2; exit 2 ;;
esac
[ -n "$work" ] || work="$root/release/updater-e2e-$os"
base="http://127.0.0.1:$port"
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
native() { case "$(command -v "$1" 2>/dev/null)" in "" | /mnt/*) return 1 ;; esac; }

if [ "$prepare" = 1 ]; then
  mkdir -p "$work"
  key="$work/test-updater.key"
  password_file="$work/test-updater.password"
  if [ ! -f "$key" ]; then
    head -c 24 /dev/urandom | base64 | tr -d '\n' > "$password_file"
    if native node; then tauri=(npx tauri); elif [ -n "${TAURI_CLI:-}" ]; then tauri=("$TAURI_CLI"); else tauri=(cargo-tauri); fi
    (cd "$root" && "${tauri[@]}" signer generate --ci -p "$(cat "$password_file")" -w "$key" > /dev/null)
  fi
  pubkey="$(tr -d '\r\n' < "$key.pub")"
  extra="$work/updater-e2e.conf.json"
  printf '{"plugins":{"updater":{"pubkey":"%s","endpoints":["%s/latest.json"],"dangerousInsecureTransportProtocol":true}}}\n' \
    "$pubkey" "$base" > "$extra"
  for version in "$from" "$to"; do
    bash "$build" --version "$version" --out-dir "$work/$version" --key-file "$key" --test-identity \
      --extra-config "$extra" --asset-base-url "$base" ${build_args[@]+"${build_args[@]}"}
  done
  # Without Node, build-linux.sh writes no latest.json: the update's own, one platform.
  if [ ! -f "$work/$to/latest.json" ]; then
    python3 - "$work/$to" "$to" "$base" <<'PY'
import glob, json, os, sys, time, urllib.parse
folder, version, base = sys.argv[1:4]
images = glob.glob(os.path.join(folder, '*.AppImage'))
if not images:
    sys.exit(f'no AppImage in {folder}')
image = images[0]
name = os.path.basename(image)
with open(image + '.sig') as f:
    signature = f.read().strip()
latest = {'version': version, 'notes': '', 'pub_date': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
          'platforms': {'linux-x86_64': {'signature': signature, 'url': base + '/' + urllib.parse.quote(name)}}}
with open(os.path.join(folder, 'latest.json'), 'w') as f:
    f.write(json.dumps(latest, indent=2) + '\n')
PY
  fi
  echo
  echo "Ready: start $work/$from's build, then run --serve."
fi

if [ "$serve" = 1 ]; then
  dir="$work/$to"
  [ -f "$dir/latest.json" ] || { echo "Nothing to serve: run --prepare first ($dir)" >&2; exit 2; }
  if native node; then
    node "$root/scripts/release/serve-updates.mjs" --dir "$dir" --port "$port"
  else
    python3 -m http.server --bind 127.0.0.1 --directory "$dir" "$port"
  fi
fi

if [ "$prepare" = 0 ] && [ "$serve" = 0 ]; then echo 'Give --prepare or --serve (see the top of this script).'; fi
