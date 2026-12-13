# Runs every check a CI run would, on this machine: the frontend (types, tests, lint), Rust (format,
# clippy, tests, the generated contract), the dev harness (harness/, and Termpaper's dev-harness
# feature), a release build with none of the harness in it, Python (ruff, pytest) and C (the client's
# vectors, the examples' builds and their parity with the Python ones). Each step runs even when one
# before it failed; a summary follows, and the exit status is 1 if any step failed.
#
#   powershell -File scripts\ci.ps1 [-NpmCi] [-Wsl] [-Mac] [-TargetDir <dir>]
#
# -NpmCi reinstalls node_modules first (npm ci). -Wsl also runs the Linux checks in WSL
# (scripts/ci-linux.sh), after building the frontend here for it: WSL has no Node.
#
# -Mac runs the macOS checks (scripts/ci-mac.sh) on a Mac over SSH, in a clone kept for CI alone
# (made on the first run), never a checkout someone works in. It tests HEAD's commit: what is
# committed, not the working tree. It force-pushes that commit to the clone's `ci` branch, checks it
# out there by force (detached; tracked files are overwritten, untracked ones such as node_modules
# and target are kept), and launches no window there. Settings, as parameters, else environment
# variables or test-machines.local (scripts\test-machines.ps1):
#   -MacHost  TERMPAPER_MAC_HOST  the Mac test machine, as ssh takes it (user@host); required
#   -MacKey   TERMPAPER_MAC_KEY   the SSH key to use (by default ssh's own choice)
#   -MacDir   TERMPAPER_MAC_DIR   the CI clone, relative to the Mac's home folder (termpaper-ci)
# -TargetDir is CARGO_TARGET_DIR for the Rust steps (by default the one set, else src-tauri\target).
param(
  [switch]$NpmCi,
  [switch]$Wsl,
  [switch]$Mac,
  [string]$MacHost = '',
  [string]$MacKey = '',
  [string]$MacDir = $(if ($env:TERMPAPER_MAC_DIR) { $env:TERMPAPER_MAC_DIR } else { 'termpaper-ci' }),
  [string]$TargetDir = $env:CARGO_TARGET_DIR
)
$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'test-machines.ps1')
if (-not $MacHost) { $MacHost = Get-TestMachine 'TERMPAPER_MAC_HOST' }
if (-not $MacKey) { $MacKey = Get-TestMachine 'TERMPAPER_MAC_KEY' }
$manifest = Join-Path $repo 'src-tauri\Cargo.toml'
if ($TargetDir) { $env:CARGO_TARGET_DIR = $TargetDir }

$results = New-Object System.Collections.Generic.List[object]
# A step fails when its block throws or leaves $LASTEXITCODE non-zero: a block that runs more than
# one native command sets it from all of them at its end (the drift check does).
function Step([string]$name, [scriptblock]$run) {
  Write-Host "`n== $name" -ForegroundColor Cyan
  $started = Get-Date
  $global:LASTEXITCODE = 0
  $ok = $true
  try {
    & $run
    if ($LASTEXITCODE -ne 0) { $ok = $false }
  } catch {
    Write-Host $_ -ForegroundColor Red
    $ok = $false
  }
  $seconds = [int]((Get-Date) - $started).TotalSeconds
  $results.Add([pscustomobject]@{ Step = $name; Passed = $ok; Seconds = $seconds })
  if ($ok) { Write-Host "ok: $name (${seconds}s)" -ForegroundColor Green } else { Write-Host "FAILED: $name (${seconds}s)" -ForegroundColor Red }
}

Push-Location $repo
try {
  # The protocol tests read the RFC and its vectors from the spec/ submodule (termpaper-rfc).
  if (-not (Test-Path (Join-Path $repo 'spec/vectors/wire.json'))) {
    throw 'spec/ (the termpaper-rfc submodule) is not checked out: run git submodule update --init'
  }
  if ($NpmCi) { Step 'npm ci' { npm ci } }
  # The type checks read vendor/xterm/out (vitest's aliases); only npm test's pretest builds it otherwise.
  Step 'npm run build:xterm' { npm run build:xterm }
  Step 'TypeScript: type check (src and tests)' { npx tsc --noEmit -p . }
  Step 'TypeScript: type check (src, as built)' { npx tsc --noEmit -p tsconfig.build.json }
  Step 'TypeScript: type check (the page runtime)' { npx tsc --noEmit -p src/protocol/runtime }
  Step 'npm test' { npm test }
  Step 'npm run lint (ESLint, knip)' { npm run lint }

  Step 'cargo fmt --check' { cargo fmt --manifest-path $manifest --check }
  Step 'cargo clippy --all-targets -D warnings' { cargo clippy --manifest-path $manifest --all-targets -- -D warnings }
  Step 'cargo test' { cargo test --manifest-path $manifest }
  # The dev harness's side in Termpaper (src-tauri/src/dev_harness.rs), which only the dev-harness feature builds.
  Step 'cargo clippy --features dev-harness -D warnings' { cargo clippy --manifest-path $manifest --all-targets --features dev-harness -- -D warnings }
  Step 'cargo test --features dev-harness (dev_harness)' { cargo test --manifest-path $manifest --features dev-harness --lib dev_harness }
  # The harness app and its wire (harness/), its page first (tauri::generate_context! embeds harness/dist).
  $harnessManifest = Join-Path $repo 'harness\Cargo.toml'
  Step 'harness: page build (npm run build:harness-ui)' { npm run build:harness-ui }
  Step 'harness: cargo fmt --check' { cargo fmt --manifest-path $harnessManifest --all --check }
  Step 'harness: cargo clippy -D warnings' { cargo clippy --manifest-path $harnessManifest --workspace --all-targets -- -D warnings }
  Step 'harness: cargo test' { cargo test --manifest-path $harnessManifest --workspace }
  # build.rs rewrote src/generated from src-tauri/contract.json during the cargo steps: it must be as committed.
  Step 'src/generated is up to date with src-tauri/contract.json' {
    git diff --exit-code --stat -- src/generated
    $changed = $LASTEXITCODE -ne 0
    $untracked = git ls-files --others --exclude-standard -- src/generated
    if ($untracked) { Write-Host "not committed: $untracked" }
    # Step reads the last native command's status: this step's is both checks'.
    $global:LASTEXITCODE = [int]($changed -or [bool]$untracked)
  }

  Step 'ruff check' { python -m ruff check . }
  # Every file has a license (REUSE 3.3: REUSE.toml and LICENSES/). reuse, pinned, in a venv of its own.
  Step 'reuse lint' {
    $venv = Join-Path $repo 'target\reuse-venv'
    if (-not (Test-Path (Join-Path $venv 'Scripts\reuse.exe'))) {
      python -m venv $venv
      & (Join-Path $venv 'Scripts\python.exe') -m pip install -q --disable-pip-version-check 'reuse==5.0.2'
    }
    & (Join-Path $venv 'Scripts\reuse.exe') --root $repo lint --quiet
  }
  # Published advisories (deny.toml lists the accepted ones, with why). cargo-deny, pinned, in target\tools.
  Step 'cargo deny advisories (src-tauri, harness)' {
    $tools = Join-Path $repo 'target\tools'
    $deny = Join-Path $tools 'bin\cargo-deny.exe'
    if (-not (Test-Path $deny)) { cargo install -q --locked --root $tools cargo-deny --version 0.21.0 }
    $failed = $false
    foreach ($dir in 'src-tauri', 'harness') {
      Push-Location (Join-Path $repo $dir)
      & $deny deny --config (Join-Path $repo 'deny.toml') check advisories
      if ($LASTEXITCODE -ne 0) { $failed = $true }
      Pop-Location
    }
    $global:LASTEXITCODE = [int]$failed
  }
  # npm's advisories: none accepted, what ships or not.
  Step 'npm audit' { npm audit --prefix $repo }
  Step 'C client vectors (clients/c/tests)' { cmd /c (Join-Path $repo 'clients\c\tests\build.bat') }
  Step 'C examples: build and parity (examples/c)' { cmd /c (Join-Path $repo 'examples\c\build.bat') }
  # pytest after the C builds: its parity tests (test_examples_parity.py) run the C examples just built.
  Step 'pytest (clients/python)' {
    Push-Location (Join-Path $repo 'clients\python')
    try { python -m pytest -q -p no:cacheprovider } finally { Pop-Location }
  }
  # A release build, as scripts/build-release.ps1 makes it, has none of the dev harness: not in the program,
  # nor in the frontend it embeds.
  Step 'release build has no dev harness' {
    npx tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) { return }
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $repo 'src-tauri\target' }
    node scripts/check-no-harness.mjs --exe (Join-Path $target 'release\termpaper.exe') --dist dist
  }

  if ($Wsl) {
    # WSL has no Node: the frontends it embeds (tauri::generate_context!: ../dist, and the harness's) are built here.
    Step 'frontend build for WSL (npm run build, build:harness-ui)' { npm run build; if ($LASTEXITCODE -eq 0) { npm run build:harness-ui } }
    Step 'Linux checks in WSL (scripts/ci-linux.sh)' {
      $wslRepo = (wsl -- wslpath -a ($repo -replace '\\', '/')).Trim()
      wsl -- bash "$wslRepo/scripts/ci-linux.sh"
    }
  }

  if ($Mac) {
    # Git for Windows' ssh, as git push uses: Windows' own refuses a key file whose ACL another
    # account can read, where Git's takes it as git does.
    $gitSsh = Join-Path (Split-Path (Split-Path (Split-Path (git --exec-path)))) 'usr\bin\ssh.exe'
    $sshExe = if (Test-Path $gitSsh) { $gitSsh } else { 'ssh' }
    $sshOptions = @('-o', 'BatchMode=yes')
    if ($MacKey) { $sshOptions = @('-i', ($MacKey -replace '\\', '/'), '-o', 'IdentitiesOnly=yes') + $sshOptions }
    $sha = (git rev-parse HEAD).Trim()
    Step "push $($sha.Substring(0, 12)) to the Mac's CI clone" {
      if (-not $MacHost) { throw 'no Mac: give -MacHost user@host, or set TERMPAPER_MAC_HOST (and -MacKey / TERMPAPER_MAC_KEY for a key of its own)' }
      if ($MacDir -notmatch '^[A-Za-z0-9._/-]+$' -or $MacDir -match '(^|/)\.\.(/|$)') { throw "-MacDir '$MacDir': a folder under the Mac's home, in letters, digits, . _ - and /" }
      # The clone, made on the first run: a repository the push fills.
      & $sshExe @sshOptions $MacHost "test -d '$MacDir/.git' || git init -q '$MacDir'"
      if ($LASTEXITCODE -ne 0) { return }
      $saved = $env:GIT_SSH_COMMAND
      $env:GIT_SSH_COMMAND = (@("`"$($sshExe -replace '\\', '/')`"") + ($sshOptions | ForEach-Object { "`"$_`"" })) -join ' '
      try { git push --force "${MacHost}:$MacDir" "${sha}:refs/heads/ci" }
      finally { if ($null -eq $saved) { Remove-Item Env:GIT_SSH_COMMAND } else { $env:GIT_SSH_COMMAND = $saved } }
    }
    if ($results[$results.Count - 1].Passed) {
      Step 'macOS checks on the Mac (scripts/ci-mac.sh)' {
        & $sshExe @sshOptions $MacHost "cd '$MacDir' && git checkout -f -q --detach $sha && git submodule update --init -q && test `"`$(git rev-parse HEAD)`" = $sha && bash scripts/ci-mac.sh"
      }
    } else {
      Write-Host 'macOS checks skipped: the commit did not reach the Mac' -ForegroundColor Red
      $results.Add([pscustomobject]@{ Step = 'macOS checks on the Mac (skipped: not pushed)'; Passed = $false; Seconds = 0 })
    }
  }
} finally {
  Pop-Location
}

Write-Host "`n== Summary" -ForegroundColor Cyan
$results | Format-Table -AutoSize | Out-String | Write-Host
$failed = @($results | Where-Object { -not $_.Passed })
if ($failed.Count -gt 0) {
  Write-Host "$($failed.Count) of $($results.Count) steps failed" -ForegroundColor Red
  exit 1
}
Write-Host "all $($results.Count) steps passed" -ForegroundColor Green
exit 0
