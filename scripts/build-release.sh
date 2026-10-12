#!/usr/bin/env bash
# build-release.sh — Build a release version of Termpaper
set -euo pipefail

cd "$(dirname "$0")/.."

npm run tauri build

echo ""
echo "Build complete. Binary: src-tauri/target/release/termpaper"
