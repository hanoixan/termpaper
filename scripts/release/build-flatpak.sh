#!/usr/bin/env bash
# build-flatpak.sh - Builds Termpaper's Flatpak from its .deb (INSTALL.md).
#
#   bash scripts/release/build-flatpak.sh --deb <Termpaper_<v>_amd64.deb> [--version 0.2.0]
#        [--out-dir release/linux/<version>] [--test-identity] [--runtime 50] [--install-deps]
#
# Makes, in --out-dir, Termpaper_<v>_x86_64.flatpak: a single-file bundle of the app io.github.hanoixan.Termpaper
# (Flathub's ID rule: a domain or code host the project controls; the app's own identifier stays com.termpaper.app)
# (src-tauri/linux/flatpak: its manifest, desktop entry and metainfo), which names Flathub as where its
# runtime comes from, so `flatpak install` fetches the runtime with it. The program is the .deb's
# (scripts/release/build-linux.sh), repackaged: nothing is compiled in the sandbox.
#
# Needs flatpak and flatpak-builder, and the GNOME runtime and SDK of --runtime (org.gnome.Platform and
# org.gnome.Sdk), installed for the user or the system. --install-deps lets flatpak-builder install the
# runtime and SDK from Flathub for the user (CI); without it, a missing runtime stops the build.
#
# GPG (off unless set): LINUX_GPG_KEY_ID signs the bundle (flatpak build-bundle --gpg-sign), and gets a
# detached <bundle>.asc, as build-linux.sh does for the packages.
#
# --test-identity: "Termpaper Install Test", io.github.hanoixan.TermpaperInstallTest, from a .deb built with
# build-linux.sh --test-identity (program termpaper-installtest).
set -euo pipefail
# gpg with the passphrase on its standard input (never on a command line, which others can read).
gpg_pass() { gpg --batch --pinentry-mode loopback --passphrase-fd 0 "$@" <<< "${LINUX_GPG_PASSPHRASE:-}"; }

deb=''
version=''
out_dir=''
test_identity=0
runtime='50'
install_deps=0
while [ $# -gt 0 ]; do
  case "$1" in
    --deb) deb="$2"; shift 2 ;;
    --version) version="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    --test-identity) test_identity=1; shift ;;
    --runtime) runtime="$2"; shift 2 ;;
    --install-deps) install_deps=1; shift ;;
    *) echo "build-flatpak: unknown argument $1" >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$deb" ] || { echo "No .deb: give --deb <the .deb build-linux.sh made>" >&2; exit 2; }
deb="$(cd "$(dirname "$deb")" && pwd)/$(basename "$deb")"
if [ -z "$version" ]; then
  version="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['version'])" "$root/src-tauri/tauri.conf.json")"
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Not a version: $version" >&2; exit 2; }
[[ "$runtime" =~ ^[0-9]+$ ]] || { echo "Not a GNOME runtime version: $runtime" >&2; exit 2; }
[ -n "$out_dir" ] || out_dir="$root/release/linux/$version"
for tool in flatpak flatpak-builder ar; do
  command -v "$tool" >/dev/null || { echo "missing: $tool" >&2; exit 2; }
done

if [ "$test_identity" = 1 ]; then
  id='io.github.hanoixan.TermpaperInstallTest'; name='Termpaper Install Test'; binary='termpaper-installtest'; file='Termpaper Install Test'
else
  id='io.github.hanoixan.Termpaper'; name='Termpaper'; binary='termpaper'; file='Termpaper'
fi
# The .deb's program must be the one this identity names. The whole listing is read (grep without -q): one
# cut short would end tar with SIGPIPE, which pipefail takes for a failure.
ar p "$deb" data.tar.gz 2>/dev/null | tar -tzf - | grep -xE "(\./)?usr/bin/$binary" > /dev/null ||
  { echo "$deb has no usr/bin/$binary: build it with the same identity" >&2; exit 2; }

work="${FLATPAK_WORK_DIR:-$root/src-tauri/target/flatpak}"
mkdir -p "$work"
# This build's folders only (each made by this script).
for dir in build repo src; do
  if [ -d "$work/$dir" ]; then rm -r -- "${work:?}/$dir"; fi
done
mkdir -p "$work/src"
fill() { # fill <template> <out>
  sed -e "s|@ID@|$id|g" -e "s|@NAME@|$name|g" -e "s|@BINARY@|$binary|g" -e "s|@RUNTIME@|$runtime|g" \
    -e "s|@VERSION@|$version|g" -e "s|@DATE@|$(date -u +%Y-%m-%d)|g" "$1" > "$2"
}
here="$root/src-tauri/linux/flatpak"
fill "$here/manifest.yml" "$work/src/$id.yml"
fill "$here/app.desktop" "$work/src/app.desktop"
fill "$here/app.metainfo.xml" "$work/src/app.metainfo.xml"
cp "$deb" "$work/src/package.deb"

deps=()
if [ "$install_deps" = 1 ]; then
  flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
  deps=(--install-deps-from=flathub)
fi
gpg=()
if [ -n "${LINUX_GPG_KEY_ID:-}" ]; then
  gpg=(--gpg-sign="$LINUX_GPG_KEY_ID")
  # flatpak-builder and build-bundle sign through gpg's agent, which cannot ask for the passphrase in a
  # script: one signature made here with it (and thrown away) leaves it in the agent for theirs.
  probe="$work/gpg-probe"
  echo 'termpaper' > "$probe"
  gpg_pass --yes --local-user "$LINUX_GPG_KEY_ID" --detach-sign --output "$probe.sig" "$probe"
  rm -f -- "$probe" "$probe.sig"
fi
# Its cache in the work folder too, never the checkout's .flatpak-builder.
flatpak-builder --user --force-clean --disable-rofiles-fuse --state-dir="$work/state" "${deps[@]}" "${gpg[@]}" \
  --repo="$work/repo" "$work/build" "$work/src/$id.yml"
bundle="$out_dir/${file}_${version}_x86_64.flatpak"
mkdir -p "$out_dir"
flatpak build-bundle "${gpg[@]}" --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  "$work/repo" "$bundle" "$id"
if [ -n "${LINUX_GPG_KEY_ID:-}" ]; then
  gpg_pass --yes \
    --local-user "$LINUX_GPG_KEY_ID" --armor --detach-sign --output "$bundle.asc" "$bundle"
fi
echo
echo "Built $name $version as a Flatpak: $bundle"
ls -l "$bundle"
