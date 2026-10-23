# Runs every check a CI run would, on this machine: the frontend (types, tests, lint), Rust (format,
# clippy, tests, the generated contract), Python (ruff, pytest) and C (the client's vectors, the
# examples' builds and their parity with the Python ones). Each step runs even when one before it
# failed; a summary follows, and the exit status is 1 if any step failed.
#
#   powershell -File scripts\ci.ps1 [-NpmCi] [-Wsl] [-TargetDir <dir>]
#
# -NpmCi reinstalls node_modules first (npm ci). -Wsl also runs the Linux checks in WSL
# (scripts/ci-wsl.sh), after building the frontend here for it: WSL has no Node. macOS is not
# checked: its crates need Apple's SDK to build (reference/designs/sub-project-d-backlog.md).
# -TargetDir is CARGO_TARGET_DIR for the Rust steps (by default the one set, else src-tauri\target).
param(
  [switch]$NpmCi,
  [switch]$Wsl,
  [string]$TargetDir = $env:CARGO_TARGET_DIR
)
$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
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
  if ($NpmCi) { Step 'npm ci' { npm ci } }
  Step 'TypeScript: type check (src and tests)' { npx tsc --noEmit -p . }
  Step 'TypeScript: type check (src, as built)' { npx tsc --noEmit -p tsconfig.build.json }
  Step 'npm test' { npm test }
  Step 'npm run lint (ESLint, knip)' { npm run lint }

  Step 'cargo fmt --check' { cargo fmt --manifest-path $manifest --check }
  Step 'cargo clippy --all-targets -D warnings' { cargo clippy --manifest-path $manifest --all-targets -- -D warnings }
  Step 'cargo test' { cargo test --manifest-path $manifest }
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
  Step 'pytest (clients/python)' {
    Push-Location (Join-Path $repo 'clients\python')
    try { python -m pytest -q -p no:cacheprovider } finally { Pop-Location }
  }
  Step 'C client vectors (clients/c/tests)' { cmd /c (Join-Path $repo 'clients\c\tests\build.bat') }
  Step 'C examples: build and parity (examples/c)' { cmd /c (Join-Path $repo 'examples\c\build.bat') }

  if ($Wsl) {
    # WSL has no Node: the frontend it embeds (tauri::generate_context!, ../dist) is built here.
    Step 'frontend build for WSL (npm run build)' { npm run build }
    Step 'Linux checks in WSL (scripts/ci-wsl.sh)' {
      $wslRepo = (wsl -- wslpath -a ($repo -replace '\\', '/')).Trim()
      wsl -- bash "$wslRepo/scripts/ci-wsl.sh"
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
