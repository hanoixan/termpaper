#!/usr/bin/env bash
# build-linux.sh - Builds Termpaper's Linux packages and the updater's files (INSTALL.md).
#
#   bash scripts/release/build-linux.sh [--version 0.2.0] [--out-dir release/linux/<version>]
#        [--key-file <updater private key>] [--test-identity] [--extra-config <json>]
#        [--asset-base-url <url>] [--no-frontend] [--appimage-sources]
#
# Makes, in --out-dir: the .deb (Termpaper_<v>_amd64.deb), the .rpm (Termpaper-<v>-1.x86_64.rpm), the
# AppImage (Termpaper_<v>_amd64.AppImage, which the updater installs) and its updater signature (.sig),
# and, where Node is, latest.json for the release (scripts/release/latest-json.mjs; else run that on
# another machine). The release's tag is v<version>. Build on the oldest Linux the packages are for
# (Ubuntu 22.04: GitHub's runner, or WSL): a program built on a newer glibc does not start on an older one.
#
# The Tauri CLI: `npx tauri` where Node is; else $TAURI_CLI, or cargo-tauri on PATH (`cargo install
# tauri-cli --locked --root <folder>`, the version in package.json). Without Node the frontend (dist/)
# must be built already (npm run build, on another machine) and --no-frontend given.
#
# The updater's private key: --key-file (over the variables), else TAURI_SIGNING_PRIVATE_KEY (the key itself,
# as CI has it), else Termpaper-keys/termpaper-updater.key beside the repository's folder. Its password:
# TAURI_SIGNING_PRIVATE_KEY_PASSWORD, else termpaper-updater.password beside the key file.
#
# GPG signing (off unless set): LINUX_GPG_KEY_ID names a secret key in the user's GPG keyring (CI imports
# it from its secrets first), LINUX_GPG_PASSPHRASE its passphrase. Signed then: the .rpm (its own
# signature, which rpm and dnf check: Tauri's TAURI_SIGNING_RPM_KEY), and every file gets a detached
# ASCII signature (<file>.asc), with SHA256SUMS and SHA256SUMS.asc for the folder.
#
# --appimage-sources also makes Termpaper_<v>_AppImage-sources.tar, the source of every library the AppImage
# bundles (scripts/release/appimage-sources.sh; the release has it, THIRD_PARTY_NOTICES.md), signed with the rest.
#
# --test-identity builds the packages as "Termpaper Install Test" (identifier com.termpaper.installtest,
# program termpaper-installtest, package termpaper-install-test): installed, it keeps its settings, window
# sets and log apart from Termpaper's, and its program is not `termpaper`, for the install tests (INSTALL.md).
#
# --extra-config adds a configuration file of its own over the others (the updater test's endpoint and key:
# scripts/release/updater-e2e.sh); --asset-base-url is where latest.json says the AppImage is, instead of
# the GitHub release v<version>.
set -euo pipefail
# gpg with the passphrase on its standard input (never on a command line, which others can read).
gpg_pass() { gpg --batch --pinentry-mode loopback --passphrase-fd 0 "$@" <<< "${LINUX_GPG_PASSPHRASE:-}"; }

version=''
out_dir=''
key_file=''
test_identity=0
extra_config=''
asset_base_url=''
frontend=1
appimage_sources=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    --key-file) key_file="$2"; shift 2 ;;
    --test-identity) test_identity=1; shift ;;
    --extra-config) extra_config="$2"; shift 2 ;;
    --asset-base-url) asset_base_url="$2"; shift 2 ;;
    --no-frontend) frontend=0; shift ;;
    --appimage-sources) appimage_sources=1; shift ;;
    *) echo "build-linux: unknown argument $1" >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "$0")/../.." && pwd)"
repo='hanoixan/termpaper'
cd "$root"
# Over ssh or `wsl bash` there is no login shell: rustup's PATH.
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi

# Node of this system's own: under WSL, PATH also reaches Windows' (/mnt/c/...), which cannot run here.
native() { case "$(command -v "$1" 2>/dev/null)" in "" | /mnt/*) return 1 ;; esac; }
json_field() { # json_field <file> <field>: a top-level string field
  if native node; then node -p "require('$1')['$2']"; else python3 -c "import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$1" "$2"; fi
}

[ -n "$version" ] || version="$(json_field "$root/src-tauri/tauri.conf.json" version)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a version: $version" >&2; exit 2; }
[ -n "$out_dir" ] || out_dir="$root/release/linux/$version"

if native node; then
  tauri=(npx tauri)
elif [ -n "${TAURI_CLI:-}" ]; then
  tauri=("$TAURI_CLI")
elif command -v cargo-tauri >/dev/null; then
  tauri=(cargo-tauri)
else
  echo "No Tauri CLI: npx (Node), \$TAURI_CLI or cargo-tauri on PATH" >&2; exit 2
fi
if [ "$frontend" = 0 ] || ! native node; then
  [ -f "$root/dist/index.html" ] || { echo "No frontend in dist/: build it first (npm run build)" >&2; exit 2; }
  frontend=0
fi

# The updater's private key: --key-file, given, over the variables (the updater test's own key). The
# key and its password are this process's only, never written anywhere.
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

# GPG: the .rpm's own signature (Tauri's), and detached signatures below.
gpg_key="${LINUX_GPG_KEY_ID:-}"
if [ -n "$gpg_key" ]; then
  TAURI_SIGNING_RPM_KEY="$(gpg_pass --armor --export-secret-keys "$gpg_key")"
  [ -n "$TAURI_SIGNING_RPM_KEY" ] || { echo "No GPG secret key $gpg_key" >&2; exit 2; }
  export TAURI_SIGNING_RPM_KEY
  if [ -n "${LINUX_GPG_PASSPHRASE:-}" ]; then export TAURI_SIGNING_RPM_KEY_PASSPHRASE="$LINUX_GPG_PASSPHRASE"; fi
  echo "GPG signing with key $gpg_key"
else
  echo 'Not GPG signed (no LINUX_GPG_KEY_ID)'
fi

if [ "$test_identity" = 1 ]; then
  product='Termpaper Install Test'
  identity=',"productName":"Termpaper Install Test","identifier":"com.termpaper.installtest","mainBinaryName":"termpaper-installtest"'
  binary='termpaper-installtest'
else
  product='Termpaper'
  identity=''
  binary='termpaper'
fi
# Without Node the frontend is the one already built: the build runs no command for it.
before=''
if [ "$frontend" = 0 ]; then before=',"build":{"beforeBuildCommand":""}'; fi

target="${CARGO_TARGET_DIR:-$root/src-tauri/target}"
mkdir -p "$target"
config="$target/release-linux.conf.json"
# The menu entry is named after the windows' app id, the program's name (<program>.desktop): Wayland desktops
# take a window's entry, and its icon, by that name (KWin's frame showed its stand-in "W" icon without it).
# Tauri names its entry after the product (Termpaper.desktop). The .rpm's is hidden (linux/hidden.desktop)
# and the real one added from here; the .deb's is renamed after the build (its template is the AppImage's
# too, which must stay visible).
entry="$target/linux-entry/$binary.desktop"
mkdir -p "$(dirname "$entry")"
comment="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["bundle"]["shortDescription"])' "$root/src-tauri/tauri.linux.conf.json")"
sed -e "s|{{name}}|$product|g" -e "s|{{comment}}|$comment|g" -e "s|{{exec}}|$binary|g" -e "s|{{icon}}|$binary|g" \
  "$root/src-tauri/linux/termpaper.desktop" > "$entry"
if grep -q '{{' "$entry"; then echo "$entry: a template field is left" >&2; exit 1; fi
# The .deb's scripts (x-terminal-emulator) name this identity's program: /usr/bin/termpaper is not the test
# identity's, and update-alternatives refused it, which left its package unconfigured.
for script in postinst prerm; do
  sed "s|/usr/bin/termpaper\b|/usr/bin/$binary|g" "$root/src-tauri/linux/deb/$script" > "$target/linux-entry/$script"
  chmod 755 "$target/linux-entry/$script"
done
grep -q "/usr/bin/$binary 30\$" "$target/linux-entry/postinst" || { echo "postinst does not name /usr/bin/$binary" >&2; exit 1; }
linux="\"linux\":{\"rpm\":{\"files\":{\"/usr/share/applications/$binary.desktop\":\"$entry\"}},"
linux+="\"deb\":{\"postInstallScript\":\"$target/linux-entry/postinst\",\"preRemoveScript\":\"$target/linux-entry/prerm\"}}"
printf '{"version":"%s","bundle":{"active":true,"createUpdaterArtifacts":true,%s}%s%s}\n' \
  "$version" "$linux" "$identity" "$before" > "$config"

bundle="$target/release/bundle"
# This build's packages only: an earlier build's would be taken for them.
for dir in deb rpm appimage; do
  if [ -d "$bundle/$dir" ]; then rm -r -- "${bundle:?}/$dir"; fi
done

# The licenses of the crates and npm packages built in, made now so they are current (tauri.ship.conf.json).
python3 "$root/scripts/release/notices.py"
# The backgrounds the packages ship: backgrounds/ship.json's, as build.rs stages them (tauri.ship.conf.json).
configs=(--config "$config" --config "$root/src-tauri/tauri.ship.conf.json")
if [ -n "$extra_config" ]; then
  [ -f "$extra_config" ] || { echo "No such configuration: $extra_config" >&2; exit 2; }
  configs+=(--config "$(cd "$(dirname "$extra_config")" && pwd)/$(basename "$extra_config")")
fi
# linuxdeploy (the AppImage's tool, which Tauri fetches) runs extracted: no FUSE needed to build.
export APPIMAGE_EXTRACT_AND_RUN=1
(cd "$root/src-tauri" && "${tauri[@]}" build "${configs[@]}")

# A release has none of the dev harness (harness/): neither its feature nor its page side.
program="$target/release/$binary"
if native node; then
  node scripts/check-no-harness.mjs --exe "$program" --dist dist
elif grep -q 'devharness-request' "$program"; then
  echo "$program has the dev harness in it" >&2; exit 1
fi

shopt -s nullglob
debs=("$bundle"/deb/*.deb)
rpms=("$bundle"/rpm/*.rpm)
images=("$bundle"/appimage/*.AppImage)
shopt -u nullglob
for found in "${#debs[@]}:deb" "${#rpms[@]}:rpm" "${#images[@]}:AppImage"; do
  [ "${found%%:*}" = 1 ] || { echo "The build made ${found%%:*} ${found#*:} files, not one" >&2; exit 1; }
done
image="${images[0]}"
[ -f "$image.sig" ] || { echo "The build made no $image.sig" >&2; exit 1; }

# The .deb's entry renamed to <program>.desktop (above), its checksum line with it. Repacked as root's
# files, with gzip as Tauri made it (build-flatpak.sh reads its data.tar.gz; Ubuntu's own default, zstd,
# older Debian's dpkg does not read).
apps=usr/share/applications
repack="$(mktemp -d)"
dpkg-deb -R "${debs[0]}" "$repack/root"
mv -- "$repack/root/$apps/$product.desktop" "$repack/root/$apps/$binary.desktop"
sed -i "s|  $apps/$product\.desktop\$|  $apps/$binary.desktop|" "$repack/root/DEBIAN/md5sums"
dpkg-deb --root-owner-group -Zgzip -b "$repack/root" "${debs[0]}" > /dev/null
rm -r -- "${repack:?}"
# Each package's visible entry is <program>.desktop, and the .rpm's product-named one is hidden.
deb_list="$(dpkg-deb -c "${debs[0]}")"
grep -q " \./$apps/$binary\.desktop\$" <<< "$deb_list" || { echo "The .deb has no $apps/$binary.desktop" >&2; exit 1; }
if grep -q " \./$apps/$product\.desktop\$" <<< "$deb_list"; then echo "The .deb still has $apps/$product.desktop" >&2; exit 1; fi
grep -q "  $apps/$binary\.desktop\$" <(dpkg-deb --ctrl-tarfile "${debs[0]}" | tar -xO ./md5sums) ||
  { echo "The .deb's md5sums do not name $apps/$binary.desktop" >&2; exit 1; }
if command -v rpm > /dev/null; then
  rpm -qlp "${rpms[0]}" 2> /dev/null | grep -qx "/$apps/$binary.desktop" || { echo "The .rpm has no /$apps/$binary.desktop" >&2; exit 1; }
fi
mkdir -p "$out_dir"
cp -f "${debs[0]}" "${rpms[0]}" "$image" "$image.sig" "$out_dir/"
signed=("$(basename "${debs[0]}")" "$(basename "${rpms[0]}")" "$(basename "$image")")
if [ "$appimage_sources" = 1 ]; then
  bash scripts/release/appimage-sources.sh --appimage "$out_dir/$(basename "$image")" --version "$version" --out-dir "$out_dir"
  signed+=("Termpaper_${version}_AppImage-sources.tar")
fi

if [ -n "$gpg_key" ]; then
  (
    cd "$out_dir"
    for file in "${signed[@]}"; do
      gpg_pass --yes \
        --local-user "$gpg_key" --armor --detach-sign --output "$file.asc" "$file"
    done
    sha256sum "${signed[@]/#/./}" > SHA256SUMS
    gpg_pass --yes \
      --local-user "$gpg_key" --armor --detach-sign --output SHA256SUMS.asc SHA256SUMS
  )
fi

# latest.json: the AppImage is what the updater installs on Linux.
name="$(basename "$image")"
latest="$out_dir/latest.json"
rm -f -- "$latest"
if native node; then
  if [ -n "$asset_base_url" ]; then
    where=(--url "${asset_base_url%/}/$(node -p 'encodeURIComponent(process.argv[1])' "$name")")
  else
    where=(--repo "$repo" --file "$name")
  fi
  node scripts/release/latest-json.mjs --out "$latest" --version "$version" --platform linux-x86_64 \
    --signature "$image.sig" "${where[@]}"
else
  echo "No Node here: latest.json not written (node scripts/release/latest-json.mjs --platform linux-x86_64 elsewhere)"
fi

echo
echo "Built $product $version for Linux in $out_dir"
ls -l "$out_dir"
