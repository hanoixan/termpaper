#!/usr/bin/env bash
# The Linux screen capture check (spec 6.3), in WSL (WebKitGTK through WSLg):
# builds and runs examples/capture_check.rs with a target directory of its own,
# and prints its JSON lines. Exits with its status.
# Usage, from Windows: wsl bash scripts/check-capture-wsl.sh
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
for pkg in webkit2gtk-4.1 gtk+-3.0 libsoup-3.0; do
  if ! pkg-config --exists "$pkg"; then
    echo "missing $pkg: sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev" >&2
    exit 2
  fi
done
if ! command -v cargo >/dev/null; then
  echo "missing cargo: install Rust in WSL with rustup" >&2
  exit 2
fi
# tauri::generate_context! embeds ../dist; the check needs only that it exists (dist/ is ignored by git).
if [ ! -f "$repo/dist/index.html" ]; then
  mkdir -p "$repo/dist"
  echo '<!doctype html>' > "$repo/dist/index.html"
fi
CARGO_TARGET_DIR="$HOME/termpaper-capture-check-target" \
  cargo run --release --example capture_check --manifest-path "$repo/src-tauri/Cargo.toml"
