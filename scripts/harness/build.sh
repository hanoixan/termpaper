#!/usr/bin/env bash
# Builds the dev harness on Linux (WSL included) or macOS: Termpaper's development build with the
# harness's side in it (the dev-harness cargo feature, its frontend from dist-dev-harness), then the
# harness app (its page from harness/dist). Never a release: the release scripts build neither.
#
#   bash scripts/harness/build.sh
#
# The frontends are built with npm where there is Node; where there is none (WSL, perfbox) they must have
# been built already, on Windows (npm run build:dev-harness and npm run build:harness-ui), and copied here
# (scripts/harness/remote.ps1 -Action push does it). Cargo builds into the repository's target-harness, or
# under WSL into ~/termpaper-harness-target, off the Windows drive, which is slow to build on
# (TERMPAPER_HARNESS_TARGET names another). As tauri build
# would, through TAURI_CONFIG and tauri's custom-protocol feature, so no Tauri CLI is needed.
#
# The programs: <target>/termpaper/release/termpaper and <target>/harness/release/termpaper-harness, and on
# macOS <target>/harness/release/bundle/macos/Termpaper Harness.app (started with open: scripts/harness/run.sh).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
# The builds go in the repository's target-harness (ignored by git, kept by a checkout), except under
# WSL, where the repository is on the Windows drive and builds there are slow: ~/termpaper-harness-target.
case "$repo" in
  /mnt/*) target="${TERMPAPER_HARNESS_TARGET:-$HOME/termpaper-harness-target}" ;;
  *) target="${TERMPAPER_HARNESS_TARGET:-$repo/target-harness}" ;;
esac
# Over ssh or `wsl bash` there is no login shell: rustup's and Homebrew's PATH.
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v cargo >/dev/null || { echo "missing: cargo (rustup)" >&2; exit 2; }

cd "$repo"
# Node of this system's own: under WSL, PATH also reaches Windows' (/mnt/c/...), which cannot run here.
native() { case "$(command -v "$1" 2>/dev/null)" in "" | /mnt/*) return 1 ;; esac; }
if native npm; then
  [ -d node_modules ] || npm ci --no-audit --no-fund
  npm run build:dev-harness
  npm run build:harness-ui
fi
for page in dist-dev-harness/index.html harness/dist/index.html; do
  [ -f "$page" ] || { echo "missing: $repo/$page (no Node here: build it on Windows, npm run build:dev-harness and npm run build:harness-ui, then copy it: scripts/harness/remote.ps1 -Action push)" >&2; exit 2; }
done
# Pages built elsewhere are this checkout's: their stamp's commit (scripts/stamp-pages.mjs) has the same
# page sources as HEAD. Older pages would run this checkout's check lists against old harness code, which
# leaves a new command's params unheard (a WSL run once read a blink with no blur sent, its pages from before
# the blur's command).
# A git worktree made on Windows names its git folder by a Windows path (gitdir: D:/...), which WSL's git
# cannot follow: the same folder through /mnt.
if ! git rev-parse HEAD >/dev/null 2>&1 && [ -f .git ]; then
  gitdir="$(sed -n 's/^gitdir: \([A-Za-z]\):\//\/mnt\/\L\1\//p' .git)"
  if [ -n "$gitdir" ] && [ -d "$gitdir" ]; then export GIT_DIR="$gitdir" GIT_WORK_TREE="$repo"; fi
fi
pages_of() {
  local stamp="$1/source-stamp.json" commit
  [ -f "$stamp" ] || { echo "$1 has no source stamp: build it again on Windows (npm run build:dev-harness, npm run build:harness-ui)" >&2; exit 2; }
  commit="$(sed -n 's/.*"commit":"\([0-9a-f]*\)".*/\1/p' "$stamp")"
  if ! git cat-file -e "$commit^{commit}" 2>/dev/null; then
    echo "$1 was built from $commit, which this checkout does not have: build it again on Windows" >&2; exit 2
  fi
  if ! git diff --quiet "$commit" HEAD -- src vendor/xterm index.html vite package.json package-lock.json \
      tsconfig.json tsconfig.build.json harness/ui harness/vite.config.ts; then
    echo "$1 was built from ${commit:0:7}, and its sources changed since (HEAD $(git rev-parse --short HEAD)): build it again on Windows" >&2; exit 2
  fi
  if grep -q '"dirty":true' "$stamp"; then echo "note: $1 was built with changes not committed on ${commit:0:7}" >&2; fi
}
if ! native npm; then
  pages_of dist-dev-harness
  pages_of harness/dist
fi

TAURI_CONFIG='{"build":{"frontendDist":"../dist-dev-harness"}}' CARGO_TARGET_DIR="$target/termpaper" \
  cargo build --release --features dev-harness,tauri/custom-protocol --manifest-path "$repo/src-tauri/Cargo.toml"
termpaper="$target/termpaper/release/termpaper"
CARGO_TARGET_DIR="$target/harness" \
  cargo build --release --features tauri/custom-protocol --manifest-path "$repo/harness/src-tauri/Cargo.toml"
harness="$target/harness/release/termpaper-harness"

# The dev-harness build has the harness (the marks the release check looks for are the ones it has).
if native node; then
  node scripts/check-no-harness.mjs --expect --exe "$termpaper" --dist dist-dev-harness
elif ! grep -q 'devharness-request' "$termpaper"; then
  echo "$termpaper lacks the harness: not a dev-harness build" >&2
  exit 1
fi

# macOS: the harness as an app, so `open` starts it in the user's session (LaunchServices).
if [ "$(uname -s)" = Darwin ]; then
  app="$target/harness/release/bundle/macos/Termpaper Harness.app"
  rm_app() { if [ -n "$app" ] && [ -d "$app/Contents" ]; then rm -r -- "$app"; fi; }
  rm_app
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  cp "$harness" "$app/Contents/MacOS/termpaper-harness"
  cp "$repo/src-tauri/icons/icon.icns" "$app/Contents/Resources/icon.icns"
  cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>termpaper-harness</string>
  <key>CFBundleIdentifier</key><string>com.termpaper.harness</string>
  <key>CFBundleName</key><string>Termpaper Harness</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
  # Signed with a stable identity where the Mac has one ("Termpaper Harness Dev", in its own keychain under
  # ~/.termpaper-dev-signing, trusted once by hand with setup-once.sh there): macOS keeps a permission
  # (Screen & System Audio Recording) for the app's identity, which an ad-hoc signature changes with
  # every build. Without it the app keeps the linker's ad-hoc signature, and each build asks again.
  devsign="$HOME/.termpaper-dev-signing"
  if [ -f "$devsign/termpaper-dev.keychain-db" ] && [ -f "$devsign/pass" ]; then
    security unlock-keychain -p "$(cat "$devsign/pass")" "$devsign/termpaper-dev.keychain-db" 2>/dev/null || true
    if security find-identity -v -p codesigning "$devsign/termpaper-dev.keychain-db" | grep -q '"Termpaper Harness Dev"'; then
      codesign --force --identifier com.termpaper.harness -s "Termpaper Harness Dev" "$app"
      echo "Harness app signed: Termpaper Harness Dev"
    else
      echo "Harness app signed ad hoc: the dev identity is not trusted yet (run ~/.termpaper-dev-signing/setup-once.sh once)"
    fi
  fi
  echo "Harness app: $app"
fi
echo "Termpaper (dev harness): $termpaper"
echo "Harness: $harness"
