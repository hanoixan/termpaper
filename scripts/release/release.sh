#!/usr/bin/env bash
# SPDX-License-Identifier: MIT OR Apache-2.0
# The checks and names the release workflows share (INSTALL.md, "Releasing"); run from the repository
# root, with the tags fetched. A candidate is tagged v<version>-rc.<n>, the release v<version>.
#   check-version <version>  MAJOR.MINOR.PATCH, the one in src-tauri/tauri.conf.json, src-tauri/Cargo.toml
#                            and package.json, and not released yet
#   next-rc <version>        the next candidate's number for <version>, 1 for the first
#   rc-of <tag>              the version of candidate <tag> (v<version>-rc.<n>)
#   previous-release         the newest release tag, or nothing before the first release
set -euo pipefail

die() { echo "release.sh: $*" >&2; exit 1; }

released() { git rev-parse -q --verify "refs/tags/v$1" >/dev/null; }

# The first "version" of a JSON file's top level, as the files write it (one key a line).
json_version() { sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$1" | head -n 1; }

case "${1:-}" in
    check-version)
        version=${2:?usage: release.sh check-version VERSION}
        [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "the version must be MAJOR.MINOR.PATCH, such as 1.2.0 (got '$version')"
        for file in src-tauri/tauri.conf.json package.json src-tauri/Cargo.toml; do
            case "$file" in
                *.json) found=$(json_version "$file") ;;
                *) found=$(sed -n 's/^version = "\([^"]*\)".*/\1/p' "$file" | head -n 1) ;;
            esac
            [[ "$found" == "$version" ]] || die "$file says ${found:-no version}; bump it on develop first, or use ${found:-its version}"
        done
        ! released "$version" || die "v$version is already released"
        ;;
    next-rc)
        version=${2:?usage: release.sh next-rc VERSION}
        ! released "$version" || die "v$version is already released"
        last=0
        while read -r tag; do
            n=${tag##*-rc.}
            [[ "$n" =~ ^[0-9]+$ ]] && (( n > last )) && last=$n
        done < <(git tag -l "v$version-rc.*")
        echo $((last + 1))
        ;;
    rc-of)
        tag=${2:?usage: release.sh rc-of TAG}
        [[ "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)-rc\.[0-9]+$ ]] || die "'$tag' is not a release candidate's tag (v1.2.0-rc.1)"
        echo "${BASH_REMATCH[1]}"
        ;;
    previous-release)
        git tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true
        ;;
    *)
        die "usage: release.sh check-version VERSION | next-rc VERSION | rc-of TAG | previous-release"
        ;;
esac
