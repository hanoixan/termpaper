# Builds the dev harness on Windows: Termpaper's development build with the harness's side in it (the
# dev-harness cargo feature, and its frontend in Vite's dev-harness mode, into dist-dev-harness), in a target
# folder of its own so it never replaces a release build's program; then the harness app. Never a release:
# the release scripts build neither (scripts/check-no-harness.mjs checks their output).
#
#   powershell -File scripts\harness\build.ps1 [-Target <folder>]
#
# The programs: src-tauri\target\dev-harness\release\termpaper.exe and harness\target\release\termpaper-harness.exe.
# -Target builds Termpaper into another folder of src-tauri\target (as src-tauri\target\dev-harness-check),
# leaving a dev-harness Termpaper that is running from the usual one alone (its program cannot be replaced
# while it runs). Anything else is refused.
param([string]$Target = 'src-tauri\target\dev-harness')
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^src-tauri[\\/]target[\\/][A-Za-z0-9._-]+$') { Write-Error "-Target '$Target': a folder in src-tauri\target, as src-tauri\target\dev-harness-check (a bare name would land at the repository's root)" }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Push-Location $repo
$saved = $env:CARGO_TARGET_DIR
try {
  if (-not (Test-Path (Join-Path $repo 'node_modules'))) { npm ci; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' } }
  $env:CARGO_TARGET_DIR = Join-Path $repo $Target
  # tauri.dev-harness.conf.json: the frontend from npm run build:dev-harness, in dist-dev-harness.
  npx tauri build --no-bundle --features dev-harness --config src-tauri/tauri.dev-harness.conf.json
  if ($LASTEXITCODE -ne 0) { throw "Termpaper's dev-harness build failed ($LASTEXITCODE)" }
  $termpaper = Join-Path $env:CARGO_TARGET_DIR 'release\termpaper.exe'
  # It has the harness: the marks the release check looks for are the ones it has.
  node scripts/check-no-harness.mjs --expect --exe $termpaper --dist dist-dev-harness
  if ($LASTEXITCODE -ne 0) { throw 'the dev-harness build lacks the harness' }
  if ($null -eq $saved) { Remove-Item Env:CARGO_TARGET_DIR } else { $env:CARGO_TARGET_DIR = $saved }
  Push-Location (Join-Path $repo 'harness')
  try {
    npx tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw "the harness's build failed ($LASTEXITCODE)" }
  } finally { Pop-Location }
  Write-Host "`nTermpaper (dev harness): $termpaper"
  Write-Host "Harness: $(Join-Path $repo 'harness\target\release\termpaper-harness.exe')"
} finally {
  if ($null -eq $saved) { Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue } else { $env:CARGO_TARGET_DIR = $saved }
  Pop-Location
}
