#!/usr/bin/env bash
# build-macos.sh - Builds Termpaper's macOS disk image and the updater's files (INSTALL.md).
#
#   bash scripts/release/build-macos.sh [--version 0.2.0] [--out-dir release/macos/<version>]
#        [--target aarch64-apple-darwin|x86_64-apple-darwin] [--key-file <updater private key>]
#        [--test-identity] [--extra-config <json>] [--asset-base-url <url>]
#
# Makes, in --out-dir: the disk image (Termpaper_<v>_<arch>.dmg, the download: Termpaper.app and a link to
# Applications), the app as the updater installs it (Termpaper_<v>_<arch>.app.tar.gz) and its updater
# signature (.sig), and latest.json for the release (scripts/release/latest-json.mjs), adding its platform
# (darwin-aarch64 or darwin-x86_64) to a latest.json already in --out-dir for the same version. <arch> is
# aarch64 or x64. The release's tag is v<version>. Needs Xcode with the macOS 26 SDK, Node and npm ci done.
#
# The updater's private key: as scripts/release/build-linux.sh takes it.
#
# Code signing and notarization (off unless set), by Tauri's own variables:
#   APPLE_SIGNING_IDENTITY       a "Developer ID Application: ..." identity in the keychain (else the app is
#                                signed ad hoc, "-", which Apple silicon needs to run it at all)
#   APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD
#                                that certificate as a base64 .p12 and its password (CI: Tauri imports it
#                                into a keychain of its own)
#   APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID
#                                notarization with an Apple ID and an app-specific password; or
#   APPLE_API_ISSUER, APPLE_API_KEY, APPLE_API_KEY_PATH
#                                with an App Store Connect API key
# Notarized, the app is stapled; the disk image holds the notarized app.
#
# --test-identity builds the app as "Termpaper Install Test" (identifier com.termpaper.installtest): its
# settings, window sets and log are apart from Termpaper's, for the install tests (INSTALL.md).
set -euo pipefail

version=''
out_dir=''
triple=''
key_file=''
test_identity=0
extra_config=''
asset_base_url=''
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    --target) triple="$2"; shift 2 ;;
    --key-file) key_file="$2"; shift 2 ;;
    --test-identity) test_identity=1; shift ;;
    --extra-config) extra_config="$2"; shift 2 ;;
    --asset-base-url) asset_base_url="$2"; shift 2 ;;
    *) echo "build-macos: unknown argument $1" >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "$0")/../.." && pwd)"
repo='hanoixan/termpaper'
cd "$root"
# Over ssh there is no login shell: rustup's and Homebrew's PATH.
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v node >/dev/null || { echo "missing: node" >&2; exit 2; }

[ -n "$version" ] || version="$(node -p "require('./src-tauri/tauri.conf.json').version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a version: $version" >&2; exit 2; }
[ -n "$out_dir" ] || out_dir="$root/release/macos/$version"
if [ -z "$triple" ]; then
  case "$(uname -m)" in arm64) triple=aarch64-apple-darwin ;; *) triple=x86_64-apple-darwin ;; esac
fi
case "$triple" in
  aarch64-apple-darwin) arch=aarch64; platform=darwin-aarch64 ;;
  x86_64-apple-darwin) arch=x64; platform=darwin-x86_64 ;;
  *) echo "Not a macOS target: $triple" >&2; exit 2 ;;
esac

# The SDK the app is built with sets how its controls look: macOS 26's, or they look old and small.
sdk="$(xcrun --sdk macosx --show-sdk-version)"
[ "${sdk%%.*}" -ge 26 ] || { echo "The macOS SDK is $sdk: Termpaper needs the macOS 26 SDK (Xcode 26)" >&2; exit 2; }

# The updater's private key, as build-linux.sh takes it.
if [ -n "$key_file" ] || [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  given="$key_file"
  if [ -z "$key_file" ]; then
    common="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" ||
      { echo 'Not in a git checkout: give the updater key with --key-file or TAURI_SIGNING_PRIVATE_KEY' >&2; exit 2; }
    key_file="$(dirname "$(dirname "$common")")/Termpaper-keys/termpaper-updater.key"
  fi
  [ -f "$key_file" ] || { echo "No updater private key: $key_file (INSTALL.md, Updater key)" >&2; exit 2; }
  TAURI_SIGNING_PRIVATE_KEY="$(tr -d '\r' < "$key_file")"
  export TAURI_SIGNING_PRIVATE_KEY
  if [ -n "$given" ] || [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ]; then
    password_file="${key_file%.key}.password"
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''
    if [ -f "$password_file" ]; then TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(tr -d '\r\n' < "$password_file")"; fi
    export TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  fi
fi

identity="${APPLE_SIGNING_IDENTITY:-}"
if [ -n "$identity" ]; then
  echo "Signing as $identity"
  if [ -n "${APPLE_ID:-}${APPLE_API_KEY:-}" ]; then echo 'Notarizing'; else echo 'Not notarized (no APPLE_ID or APPLE_API_KEY)'; fi
else
  echo 'Signed ad hoc (no APPLE_SIGNING_IDENTITY): not notarized'
  identity='-'
fi

if [ "$test_identity" = 1 ]; then
  product='Termpaper Install Test'
  extra=',"productName":"Termpaper Install Test","identifier":"com.termpaper.installtest"'
else
  product='Termpaper'
  extra=''
fi
target="${CARGO_TARGET_DIR:-$root/src-tauri/target}"
mkdir -p "$target"
config="$target/release-macos.conf.json"
node -e '
  const [version, identity, extra] = process.argv.slice(1);
  const config = { version, bundle: { active: true, createUpdaterArtifacts: true, macOS: { signingIdentity: identity } } };
  Object.assign(config, JSON.parse(`{${extra.replace(/^,/, "")}}`));
  process.stdout.write(JSON.stringify(config, null, 2));
' "$version" "$identity" "$extra" > "$config"

bundle="$target/$triple/release/bundle"
# This build's bundles only: an earlier build's would be taken for them.
for dir in macos dmg; do
  if [ -d "$bundle/$dir" ]; then rm -r -- "${bundle:?}/$dir"; fi
done

# The licenses of the crates and npm packages built in, made now so they are current (tauri.ship.conf.json).
python3 "$root/scripts/release/notices.py"
# The backgrounds the app ships: backgrounds/ship.json's, as build.rs stages them (tauri.ship.conf.json).
configs=(--config "$config" --config "$root/src-tauri/tauri.ship.conf.json")
if [ -n "$extra_config" ]; then
  [ -f "$extra_config" ] || { echo "No such configuration: $extra_config" >&2; exit 2; }
  configs+=(--config "$(cd "$(dirname "$extra_config")" && pwd)/$(basename "$extra_config")")
fi
# Tauri's dmg script lays out the window with Finder (AppleScript), which would ask for Automation
# permission and bring Finder forward on the desktop of the Mac it builds on: CI=true skips that step
# (its --skip-jenkins): the disk image still holds the app and the link to Applications, unarranged.
(cd "$root/src-tauri" && CI=true npx tauri build --target "$triple" "${configs[@]}")

# A release has none of the dev harness (harness/): neither its feature nor its page side.
node scripts/check-no-harness.mjs --exe "$target/$triple/release/termpaper" --dist dist

dmg="$bundle/dmg/${product}_${version}_${arch}.dmg"
tarball="$bundle/macos/$product.app.tar.gz"
for file in "$dmg" "$tarball" "$tarball.sig"; do
  [ -f "$file" ] || { echo "The build made no $file" >&2; exit 1; }
done
# The updater's bundle named for its version and architecture: both architectures go in one release.
named="${product}_${version}_${arch}.app.tar.gz"
mkdir -p "$out_dir"
cp -f "$dmg" "$out_dir/"
cp -f "$tarball" "$out_dir/$named"
cp -f "$tarball.sig" "$out_dir/$named.sig"

latest="$out_dir/latest.json"
if [ -n "$asset_base_url" ]; then
  where=(--url "${asset_base_url%/}/$(node -p 'encodeURIComponent(process.argv[1])' "$named")")
else
  where=(--repo "$repo" --file "$named")
fi
node scripts/release/latest-json.mjs --out "$latest" --version "$version" --platform "$platform" \
  --signature "$out_dir/$named.sig" "${where[@]}"

echo
echo "Built $product $version for macOS ($arch) in $out_dir"
ls -l "$out_dir"
