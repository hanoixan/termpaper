#!/usr/bin/env bash
# build-release.sh — Build a release version of Termpaper
set -euo pipefail

cd "$(dirname "$0")/.."

npm run tauri build
# A release has none of the dev harness (harness/): neither its feature nor its page side.
node scripts/check-no-harness.mjs --exe "${CARGO_TARGET_DIR:-src-tauri/target}/release/termpaper" --dist dist

echo ""
echo "Build complete. Binary: src-tauri/target/release/termpaper"
