#!/usr/bin/env bash
# The Linux checks, in WSL (or on Linux): the Rust crate's Linux build (clippy and its tests, which
# compile capture.rs's Linux module and pty.rs's foreground watch), with the dev-harness feature too,
# the dev harness's own crates (harness/), the Python client's tests, the C client's vectors and the C
# examples' builds and parity. Each step runs even when one before it failed; the exit status is 1 if any failed, 2 if something it needs is missing.
#
# The crate embeds the frontend (tauri::generate_context!, ../dist), and WSL has no Node: build it on
# Windows first (npm run build), which scripts/ci.ps1 -Wsl does.
#
# The GTK tests (tests/webkitgtk_*.rs) need a display (WSLg): TERMPAPER_REQUIRE_DISPLAY=1 makes them
# fail without one, rather than say SKIPPED and pass.
#
# Usage, from Windows: wsl bash scripts/ci-wsl.sh   (CARGO_TARGET_DIR: ~/termpaper-ci-target by default,
# off the Windows drive, where building is slow)
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
manifest="$repo/src-tauri/Cargo.toml"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/termpaper-ci-target}"
# `wsl bash script` starts no login shell: rustup's PATH is in its env file.
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi

missing=0
need() { if ! "$@" >/dev/null 2>&1; then echo "missing: $*" >&2; missing=1; fi; }
need command -v cargo
need cargo clippy --version
for pkg in webkit2gtk-4.1 gtk+-3.0 libsoup-3.0; do need pkg-config --exists "$pkg"; done
need command -v python3
need python3 -m pytest --version
need command -v "${CC:-cc}"
if [ ! -f "$repo/spec/vectors/wire.json" ]; then
  echo "missing: $repo/spec, the termpaper-rfc submodule (run git submodule update --init)" >&2
  missing=1
fi
if [ ! -f "$repo/dist/index.html" ]; then
  echo "missing: $repo/dist (build the frontend on Windows: npm run build)" >&2
  missing=1
fi
if [ ! -f "$repo/harness/dist/index.html" ]; then
  echo "missing: $repo/harness/dist (build the harness's page on Windows: npm run build:harness-ui)" >&2
  missing=1
fi
if [ "$missing" -ne 0 ]; then
  echo "install: rustup component add clippy; sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev python3-pytest build-essential" >&2
  exit 2
fi

passed=()
failed=()
step() {
  local name="$1"
  shift
  echo
  echo "== $name"
  if "$@"; then passed+=("$name"); echo "ok: $name"; else failed+=("$name"); echo "FAILED: $name"; fi
}

step 'cargo clippy --all-targets -D warnings (Linux)' cargo clippy --manifest-path "$manifest" --all-targets -- -D warnings
step 'cargo test (Linux)' env TERMPAPER_REQUIRE_DISPLAY=1 cargo test --manifest-path "$manifest"
step 'cargo clippy --features dev-harness -D warnings (Linux)' cargo clippy --manifest-path "$manifest" --all-targets --features dev-harness -- -D warnings
step 'harness: cargo clippy -D warnings (Linux)' cargo clippy --manifest-path "$repo/harness/Cargo.toml" --workspace --all-targets -- -D warnings
step 'harness: cargo test (Linux)' cargo test --manifest-path "$repo/harness/Cargo.toml" --workspace
# Every file has a license (REUSE 3.3: REUSE.toml and LICENSES/). reuse, pinned, in a venv of its own.
reuse_lint() {
  local venv="$repo/target/reuse-venv-linux"
  if [ ! -x "$venv/bin/reuse" ]; then
    python3 -m venv "$venv" && "$venv/bin/pip" install -q --disable-pip-version-check 'reuse==5.0.2' || return 1
  fi
  "$venv/bin/reuse" --root "$repo" lint --quiet
}
step 'reuse lint' reuse_lint
step 'C client vectors (clients/c/tests)' sh "$repo/clients/c/tests/build.sh"
step 'C examples: build and parity (examples/c)' sh "$repo/examples/c/build.sh"
# pytest after the C builds: its parity tests (test_examples_parity.py) run the C examples just built.
step 'pytest (clients/python)' bash -c "cd '$repo/clients/python' && python3 -m pytest -q -p no:cacheprovider"

echo
echo "== Summary (Linux)"
for name in "${passed[@]+"${passed[@]}"}"; do echo "  ok      $name"; done
for name in "${failed[@]+"${failed[@]}"}"; do echo "  FAILED  $name"; done
if [ "${#failed[@]}" -ne 0 ]; then
  echo "${#failed[@]} of $(( ${#passed[@]} + ${#failed[@]} )) steps failed"
  exit 1
fi
echo "all ${#passed[@]} steps passed"
