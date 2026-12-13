#!/usr/bin/env bash
# cargo-deny's advisory check of both Rust workspaces (src-tauri and harness) against deny.toml, on Linux
# or macOS (scripts/ci-linux.sh and scripts/ci-mac.sh run it; scripts/ci.ps1 does the same on Windows).
# cargo-deny 0.21.0, pinned (0.22 needs Rust 1.95), is installed on first use in target/tools-<system>.
# The exit status is 1 if either workspace fails.
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
tools="$repo/target/tools-$(uname -s | tr '[:upper:]' '[:lower:]')"
deny="$tools/bin/cargo-deny"
if [ ! -x "$deny" ]; then
  cargo install -q --locked --root "$tools" cargo-deny --version 0.21.0 || exit 1
fi
status=0
for dir in src-tauri harness; do
  (cd "$repo/$dir" && "$deny" deny --config "$repo/deny.toml" check advisories) || status=1
done
exit "$status"
