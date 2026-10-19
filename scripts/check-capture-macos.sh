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

# Removes the local temp folder (mktemp -d's tmp.*) and the Mac's ~/termpaper-b3-check, each only when
# its name is non-empty, it exists, and it is that folder.
scratch=''
cleanup() {
  if [ -n "$scratch" ] && [ -d "$scratch" ]; then
    case "$(basename "$scratch")" in tmp.*) rm -r -- "$scratch" ;; esac
  fi
  if [ -n "${tree:-}" ]; then
    mac "d=\"\$HOME/$remote\"; if [ -n '$remote' ] && [ -d \"\$d\" ] && [ \"\$(cd \"\$d\" && pwd -P)\" = \"\$(cd && pwd -P)/$remote\" ]; then rm -r -- \"\$d\"; fi"
  fi
}
trap cleanup EXIT

# The working tree's src-tauri as a tree object, through an index of its own (the real index is untouched).
scratch="$(mktemp -d)"
tree="$(cd "$repo" && GIT_INDEX_FILE="$scratch/index" git add -A -- src-tauri && GIT_INDEX_FILE="$scratch/index" git write-tree)"

# tauri::generate_context! embeds ../dist; the check needs only that it exists.
mac "mkdir -p ~/$remote/dist && echo '<!doctype html>' > ~/$remote/dist/index.html"
(cd "$repo" && git archive "$tree" src-tauri) | mac "tar -C ~/$remote -xf -"
mac "source ~/.cargo/env 2>/dev/null; cd ~/$remote/src-tauri && cargo run --release --example capture_check"
