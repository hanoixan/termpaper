#!/usr/bin/env bash
# The macOS checks, run on a Mac in a checkout of the repo: the frontend (types, tests, lint), the
# Rust crate's macOS build (format, clippy, tests, which compile capture.rs's macOS module and
# pty.rs's foreground watch), with the dev-harness feature too, the dev harness's own crates
# (harness/), a release frontend with none of the harness, the published advisories (cargo-deny, npm
# audit), the Python client's tests, the C client's vectors and the C examples' builds and parity. It launches no window. Each step runs even when one before it failed, with a
# time limit past which it is killed with everything it started (ci-step-limit.pl); the exit status
# is 1 if any failed, 2 if something it needs is missing.
#
# scripts/ci.ps1 -Mac pushes a commit to a clone on the Mac kept for CI and runs this there over SSH
# (see ci.ps1 for what it overwrites). npm ci reinstalls that clone's node_modules. pytest comes from a
# virtual environment of its own (TERMPAPER_CI_VENV, /tmp/termpaper-ci-venv by default), made on
# first use, so nothing is installed into the system's Python.
set -uo pipefail
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
repo="$(cd "$(dirname "$0")/.." && pwd)"
manifest="$repo/src-tauri/Cargo.toml"
venv="${TERMPAPER_CI_VENV:-/tmp/termpaper-ci-venv}"
# A step taking longer than this (seconds) is stopped and fails: a hang never stalls the run.
limit="${TERMPAPER_CI_STEP_LIMIT:-900}"

missing=0
need() { if ! "$@" >/dev/null 2>&1; then echo "missing: $*" >&2; missing=1; fi; }
need command -v node
need command -v npm
need command -v cargo
need cargo clippy --version
need cargo fmt --version
need command -v python3
need command -v "${CC:-cc}"
need command -v perl
if [ ! -f "$repo/spec/vectors/wire.json" ]; then
  echo "missing: $repo/spec, the termpaper-rfc submodule (run git submodule update --init)" >&2
  missing=1
fi
if [ "$missing" -ne 0 ]; then
  echo "install: Node, Rust (rustup component add clippy rustfmt), Python 3, Xcode's command line tools" >&2
  exit 2
fi
if [ ! -x "$venv/bin/python" ] || ! "$venv/bin/python" -m pytest --version >/dev/null 2>&1; then
  python3 -m venv "$venv" && "$venv/bin/python" -m pip install -q pytest || { echo "missing: pytest in $venv" >&2; exit 2; }
fi

passed=()
failed=()
step() {
  local name="$1"
  shift
  echo
  echo "== $name"
  # Past $limit seconds the step, and everything it started, is killed (ci-step-limit.pl).
  if (cd "$repo" && perl "$repo/scripts/ci-step-limit.pl" "$limit" "$@"); then
    passed+=("$name"); echo "ok: $name"
  else
    failed+=("$name"); echo "FAILED: $name"
  fi
}

step 'npm ci' npm ci --no-audit --no-fund
step 'TypeScript: type check (src and tests)' npx tsc --noEmit -p .
step 'TypeScript: type check (src, as built)' npx tsc --noEmit -p tsconfig.build.json
step 'npm test' npm test
step 'npm run lint (ESLint, knip)' npm run lint
# The crate embeds the built frontend (tauri::generate_context!, ../dist).
step 'frontend build (npm run build)' npm run build
step 'release frontend has no dev harness' node scripts/check-no-harness.mjs --dist dist
step 'cargo fmt --check' cargo fmt --manifest-path "$manifest" --check
step 'cargo clippy --all-targets -D warnings (macOS)' cargo clippy --manifest-path "$manifest" --all-targets -- -D warnings
step 'cargo test (macOS)' cargo test --manifest-path "$manifest"
step 'cargo clippy --features dev-harness -D warnings (macOS)' cargo clippy --manifest-path "$manifest" --all-targets --features dev-harness -- -D warnings
step 'harness: page build (npm run build:harness-ui)' npm run build:harness-ui
step 'harness: cargo clippy -D warnings (macOS)' cargo clippy --manifest-path "$repo/harness/Cargo.toml" --workspace --all-targets -- -D warnings
step 'harness: cargo test (macOS)' cargo test --manifest-path "$repo/harness/Cargo.toml" --workspace
# Published advisories: deny.toml lists the accepted ones, with why; npm's: none accepted.
step 'cargo deny advisories (src-tauri, harness)' bash scripts/cargo-deny.sh
step 'npm audit' npm audit
step 'C client vectors (clients/c/tests)' sh clients/c/tests/build.sh
step 'C examples: build and parity (examples/c)' sh examples/c/build.sh
# pytest after the C builds: its parity tests (test_examples_parity.py) run the C examples just built.
step 'pytest (clients/python)' sh -c "cd clients/python && '$venv/bin/python' -m pytest -q -p no:cacheprovider"

echo
echo "== Summary (macOS)"
for name in "${passed[@]+"${passed[@]}"}"; do echo "  ok      $name"; done
for name in "${failed[@]+"${failed[@]}"}"; do echo "  FAILED  $name"; done
if [ "${#failed[@]}" -ne 0 ]; then
  echo "${#failed[@]} of $(( ${#passed[@]} + ${#failed[@]} )) steps failed"
  exit 1
fi
echo "all ${#passed[@]} steps passed"
