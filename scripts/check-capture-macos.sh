#!/usr/bin/env bash
# The macOS screen capture check (spec 6.3), run on the user's Mac over SSH:
# copies src-tauri to ~/termpaper-b3-check there (git archive of the working
# tree, so no target dir), builds and runs examples/capture_check.rs (Rust is in
# ~/.cargo on the Mac), prints its JSON lines, then deletes that folder.
# Exits with the check's status.
# Usage: scripts/check-capture-macos.sh user@mac [ssh option...]
set -euo pipefail
target="${1:?usage: $0 user@mac [ssh option...]}"
shift
ssh_options=("$@")
repo="$(cd "$(dirname "$0")/.." && pwd)"
remote='termpaper-b3-check'
mac() { ssh ${ssh_options[@]+"${ssh_options[@]}"} "$target" "$1"; }

# The working tree's src-tauri as a tree object, through an index of its own (the real index is untouched).
index="$(mktemp)"
rm -f -- "$index"
tree="$(cd "$repo" && GIT_INDEX_FILE="$index" git add -A -- src-tauri && GIT_INDEX_FILE="$index" git write-tree)"
rm -f -- "$index"

# Delete only that folder: the name is non-empty, the folder exists, and it is ~/termpaper-b3-check.
cleanup() {
  mac "d=\"\$HOME/$remote\"; if [ -n '$remote' ] && [ -d \"\$d\" ] && [ \"\$(cd \"\$d\" && pwd -P)\" = \"\$(cd && pwd -P)/$remote\" ]; then rm -r -- \"\$d\"; fi"
}
trap cleanup EXIT

# tauri::generate_context! embeds ../dist; the check needs only that it exists.
mac "mkdir -p ~/$remote/dist && echo '<!doctype html>' > ~/$remote/dist/index.html"
(cd "$repo" && git archive "$tree" src-tauri) | mac "tar -C ~/$remote -xf -"
mac "source ~/.cargo/env 2>/dev/null; cd ~/$remote/src-tauri && cargo run --release --example capture_check"
