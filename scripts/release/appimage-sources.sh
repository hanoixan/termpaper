#!/usr/bin/env bash
# appimage-sources.sh - The source of every library the AppImage bundles, as one tar for the release
# (THIRD_PARTY_NOTICES.md, "The AppImage's bundled libraries"; INSTALL.md).
#
#   bash scripts/release/appimage-sources.sh --appimage <Termpaper_<v>_amd64.AppImage> --version <v>
#        [--out-dir <folder>]
#
# Makes Termpaper_<v>_AppImage-sources.tar in --out-dir (the AppImage's folder by default): MANIFEST.tsv
# (each bundled library, the binary package it came from, that package's source package and version)
# and sources/<source>_<version without its epoch>/, the source package's files as Ubuntu publishes them (.dsc and its
# tarballs), fetched by apt-get source --download-only, or from Launchpad when the archive has moved on
# past the installed version. Run it on the machine that built the AppImage
# (Ubuntu 22.04: GitHub's runner, or WSL): the libraries are its installed packages' files, so dpkg names
# them. It fails if any library is in no installed package, or any source is not in Ubuntu's archive at
# the installed version.
#
# No root, and the system's apt setup is left alone: the deb-src lines (one for each of the system's deb
# sources) and the lists apt fetches for them are in a folder of the run's own.
set -euo pipefail

appimage=''
version=''
out_dir=''
while [ $# -gt 0 ]; do
  case "$1" in
    --appimage) appimage="$2"; shift 2 ;;
    --version) version="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    *) echo "appimage-sources: unknown argument $1" >&2; exit 2 ;;
  esac
done
[ -f "$appimage" ] || { echo "appimage-sources: --appimage <file> is required" >&2; exit 2; }
[ -n "$version" ] || { echo "appimage-sources: --version is required" >&2; exit 2; }
appimage="$(cd "$(dirname "$appimage")" && pwd)/$(basename "$appimage")"
out_dir="${out_dir:-$(dirname "$appimage")}"
mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
tar_name="Termpaper_${version}_AppImage-sources.tar"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# The libraries: every shared object in the AppImage, by its path under usr/lib.
(cd "$work" && "$appimage" --appimage-extract >/dev/null)
mapfile -t libraries < <(cd "$work/squashfs-root" && find . -type f -name '*.so*' | sed 's#^\./##' | grep '^usr/lib/' | sort)
[ "${#libraries[@]}" -gt 0 ] || { echo "appimage-sources: no libraries under usr/lib in $appimage" >&2; exit 1; }

# Each library's binary package, then that package's source package and version.
manifest="$work/out/MANIFEST.tsv"
mkdir -p "$work/out/sources"
printf 'library\tbinary package\tsource package\tversion\n' > "$manifest"
declare -A sources=()
missing=()
for library in "${libraries[@]}"; do
  under="${library#usr/lib/}"
  # dpkg records a file under /usr/lib or /lib (usrmerge): a pattern finds either.
  owner="$(dpkg -S "*/$under" 2>/dev/null | head -n 1 | cut -d: -f1 | cut -d, -f1)" || true
  if [ -z "$owner" ]; then missing+=("$library"); continue; fi
  read -r source source_version < <(dpkg-query -W -f '${source:Package} ${source:Version}\n' "$owner" | head -n 1)
  printf '%s\t%s\t%s\t%s\n' "$library" "$owner" "$source" "$source_version" >> "$manifest"
  sources["$source=$source_version"]=1
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "appimage-sources: in no installed package (build the AppImage on this machine first):" >&2
  printf '  %s\n' "${missing[@]}" >&2
  exit 1
fi

# apt of the run's own: a deb-src for each of the system's deb sources (the packages came from them),
# and their lists.
apt_dir="$work/apt"
mkdir -p "$apt_dir/lists/partial" "$apt_dir/cache/archives/partial" "$apt_dir/parts"
shopt -s nullglob
sed -n 's/^[[:space:]]*deb[[:space:]]/deb-src /p' /etc/apt/sources.list /etc/apt/sources.list.d/*.list \
  > "$apt_dir/sources.list"
for file in /etc/apt/sources.list.d/*.sources; do  # deb822: the same entries, as deb-src
  sed 's/^Types:.*/Types: deb-src/' "$file" > "$apt_dir/parts/$(basename "$file")"
done
shopt -u nullglob
apt_options=(-o "Dir::Etc::SourceList=$apt_dir/sources.list" -o "Dir::Etc::SourceParts=$apt_dir/parts"
  -o "Dir::State::Lists=$apt_dir/lists" -o "Dir::Cache=$apt_dir/cache" -o Debug::NoLocking=1
  -o APT::Sandbox::User="$(id -un)")
# A source with no source packages (many third-party ones) fails the update as a whole: the run goes on,
# and a source package it then cannot fetch is named below.
apt-get "${apt_options[@]}" -q update >/dev/null 2>"$work/update-errors" \
  || sed 's/^/appimage-sources: (apt update) /' "$work/update-errors" >&2

# A source package from Launchpad, which keeps every version Ubuntu published: the archive keeps only
# the newest in -updates and -security, so an installed package an update behind is no longer there. Its
# files are checked against the .dsc's SHA-256 sums.
from_launchpad() {
  local source="$1" source_version="$2" folder="$3"
  local base="https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/$source/$source_version"
  local dsc="${source}_${source_version#*:}.dsc"
  curl -fsSL --retry 3 -o "$folder/$dsc" "$base/$dsc" || return 1
  local sum size name
  while read -r sum size name; do
    curl -fsSL --retry 3 -o "$folder/$name" "$base/$name" || return 1
    echo "$sum  $folder/$name" | sha256sum --check --status || { echo "bad SHA-256: $name" >&2; return 1; }
  done < <(sed -n '/^Checksums-Sha256:/,/^[^ ]/{/^ /p}' "$folder/$dsc")
}

# The sources, each at the installed version: from the archive, else from Launchpad.
failed=()
for wanted in $(printf '%s\n' "${!sources[@]}" | sort); do
  source="${wanted%%=*}" source_version="${wanted#*=}"
  folder="$work/out/sources/${source}_${source_version#*:}"  # no epoch, as Debian's file names: no colon
  mkdir -p "$folder"
  if ! (cd "$folder" && apt-get "${apt_options[@]}" -q source --download-only "$wanted" >/dev/null 2>"$work/apt-error"); then
    rm -f "$folder"/*
    from_launchpad "$source" "$source_version" "$folder" 2>>"$work/apt-error" \
      || failed+=("$wanted: $(tail -n 1 "$work/apt-error")")
  fi
done
if [ "${#failed[@]}" -gt 0 ]; then
  echo "appimage-sources: not fetched at the installed version:" >&2
  printf '  %s\n' "${failed[@]}" >&2
  exit 1
fi

tar -C "$work/out" -cf "$out_dir/$tar_name" MANIFEST.tsv sources
echo "$out_dir/$tar_name: ${#libraries[@]} libraries from ${#sources[@]} source packages ($(du -h "$out_dir/$tar_name" | cut -f1))"
