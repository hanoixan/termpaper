#!/usr/bin/env bash
# The Linux checks, on Linux (or in WSL): with Node here, every check scripts/ci.ps1 runs on Windows, so a
# Linux machine alone is enough: the frontend (types, tests, lint, its build, a release frontend with none
# of the harness), the Rust crate's Linux build (format, clippy and its tests, which compile capture.rs's
# Linux module and pty.rs's foreground watch), with the dev-harness feature too, the dev harness's own
# crates (harness/), the generated contract, Python (ruff, pytest), REUSE, the published advisories
# (cargo-deny, npm audit), the C client's vectors and the C examples' builds and parity. Each step runs
# even when one before it failed; the exit status is 1 if any failed, 2 if something it needs is missing.
#
#   bash scripts/ci-linux.sh
#
# Without Node of this system's own (WSL, whose PATH reaches Windows' Node, which cannot run here), the
# frontend steps are left to Windows: scripts/ci.ps1 -Wsl runs them there, builds dist and harness/dist,
# then this, which takes those pages as built.
#
# The GTK tests (tests/webkitgtk_*.rs) need a display (WSLg, or a desktop session):
# TERMPAPER_REQUIRE_DISPLAY=1 makes them fail without one, rather than say SKIPPED and pass.
#
# CARGO_TARGET_DIR: ~/termpaper-ci-target by default (under WSL the checkout is on the Windows drive,
# where building is slow). Python's tools (reuse, ruff, pytest) are in a virtual environment of their own
# (target/py-tools-linux), made on first use, so nothing is installed into the system's Python.
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
manifest="$repo/src-tauri/Cargo.toml"
harness_manifest="$repo/harness/Cargo.toml"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/termpaper-ci-target}"
# `wsl bash script` and ssh start no login shell: rustup's PATH is in its env file.
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
cd "$repo"

# Node of this system's own: under WSL, PATH also reaches Windows' (/mnt/c/...).
native() { case "$(command -v "$1" 2>/dev/null)" in "" | /mnt/*) return 1 ;; esac; }
if native node && native npm; then frontend=1; else frontend=0; fi

missing=0
need() { if ! "$@" >/dev/null 2>&1; then echo "missing: $*" >&2; missing=1; fi; }
need command -v cargo
need cargo clippy --version
need cargo fmt --version
for pkg in webkit2gtk-4.1 gtk+-3.0 libsoup-3.0; do need pkg-config --exists "$pkg"; done
need command -v python3
# A venv with pip in it needs ensurepip, which Debian and Ubuntu package apart (python3-venv).
need python3 -c 'import ensurepip, venv'
need command -v "${CC:-cc}"
if [ ! -f "$repo/spec/vectors/wire.json" ]; then
  echo "missing: $repo/spec, the termpaper-rfc submodule (run git submodule update --init)" >&2
  missing=1
fi
# The frontend's tests need Node 24, as Windows and the release workflows have (Node 20 has no global navigator).
if [ "$frontend" -eq 1 ] && [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  echo "missing: Node 24 or later (this is $(node --version))" >&2
  missing=1
fi
if [ "$frontend" -eq 0 ]; then
  for page in dist/index.html harness/dist/index.html; do
    if [ ! -f "$repo/$page" ]; then
      echo "missing: $repo/$page (install Node here, or build it on Windows: scripts/ci.ps1 -Wsl)" >&2
      missing=1
    fi
  done
fi
if [ "$missing" -ne 0 ]; then
  echo "install: Node 24 or later, rustup component add clippy rustfmt; sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev python3-venv build-essential" >&2
  exit 2
fi
# Python's tools in a venv of their own: reuse (every file has a license: REUSE 3.3, REUSE.toml and
# LICENSES/) and ruff, pinned, and pytest.
venv="$repo/target/py-tools-linux"
if [ ! -x "$venv/bin/reuse" ] || [ ! -x "$venv/bin/ruff" ] || [ ! -x "$venv/bin/pytest" ]; then
  python3 -m venv "$venv" && "$venv/bin/pip" install -q --disable-pip-version-check 'reuse==5.0.2' 'ruff==0.15.4' pytest \
    || { echo "missing: reuse, ruff and pytest in $venv" >&2; exit 2; }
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

if [ "$frontend" -eq 1 ]; then
  step 'npm ci' npm ci --no-audit --no-fund
  # The type checks read vendor/xterm/out (vitest's aliases); only npm test's pretest builds it otherwise.
  step 'npm run build:xterm' npm run build:xterm
  step 'TypeScript: type check (src and tests)' npx tsc --noEmit -p .
  step 'TypeScript: type check (src, as built)' npx tsc --noEmit -p tsconfig.build.json
  step 'TypeScript: type check (the page runtime)' npx tsc --noEmit -p src/protocol/runtime
  step 'npm test' npm test
  step 'npm run lint (ESLint, knip)' npm run lint
  # The crates embed the built pages (tauri::generate_context!: ../dist, and the harness's).
  step 'frontend build (npm run build)' npm run build
  step 'release frontend has no dev harness' node scripts/check-no-harness.mjs --dist dist
  step 'harness: page build (npm run build:harness-ui)' npm run build:harness-ui
  step 'cargo fmt --check' cargo fmt --manifest-path "$manifest" --check
  step 'harness: cargo fmt --check' cargo fmt --manifest-path "$harness_manifest" --all --check
fi
step 'cargo clippy --all-targets -D warnings (Linux)' cargo clippy --manifest-path "$manifest" --all-targets -- -D warnings
step 'cargo test (Linux)' env TERMPAPER_REQUIRE_DISPLAY=1 cargo test --manifest-path "$manifest"
step 'cargo clippy --features dev-harness -D warnings (Linux)' cargo clippy --manifest-path "$manifest" --all-targets --features dev-harness -- -D warnings
step 'harness: cargo clippy -D warnings (Linux)' cargo clippy --manifest-path "$harness_manifest" --workspace --all-targets -- -D warnings
step 'harness: cargo test (Linux)' cargo test --manifest-path "$harness_manifest" --workspace
if [ "$frontend" -eq 1 ]; then
  # build.rs rewrote src/generated from src-tauri/contract.json during the cargo steps: it must be as committed.
  generated_current() {
    git diff --exit-code --stat -- src/generated || return 1
    local untracked
    untracked="$(git ls-files --others --exclude-standard -- src/generated)"
    if [ -n "$untracked" ]; then echo "not committed: $untracked"; return 1; fi
  }
  step 'src/generated is up to date with src-tauri/contract.json' generated_current
fi
step 'reuse lint' "$venv/bin/reuse" --root "$repo" lint --quiet
step 'release.sh (scripts/release/release-test.sh)' bash "$repo/scripts/release/release-test.sh"
if [ "$frontend" -eq 1 ]; then
  step 'ruff check' "$venv/bin/ruff" check .
fi
# Published advisories: deny.toml lists the accepted ones, with why; npm's: none accepted.
step 'cargo deny advisories (src-tauri, harness)' bash "$repo/scripts/cargo-deny.sh"
if [ "$frontend" -eq 1 ]; then
  step 'npm audit' npm audit --prefix "$repo"
fi
step 'C client vectors (clients/c/tests)' sh "$repo/clients/c/tests/build.sh"
step 'C examples: build and parity (examples/c)' sh "$repo/examples/c/build.sh"
# pytest after the C builds: its parity tests (test_examples_parity.py) run the C examples just built.
step 'pytest (clients/python)' bash -c "cd '$repo/clients/python' && '$venv/bin/python' -m pytest -q -p no:cacheprovider"

echo
echo "== Summary (Linux)"
for name in "${passed[@]+"${passed[@]}"}"; do echo "  ok      $name"; done
for name in "${failed[@]+"${failed[@]}"}"; do echo "  FAILED  $name"; done
if [ "${#failed[@]}" -ne 0 ]; then
  echo "${#failed[@]} of $(( ${#passed[@]} + ${#failed[@]} )) steps failed"
  exit 1
fi
echo "all ${#passed[@]} steps passed"
