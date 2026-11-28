# build-release.ps1 — Build a release version of Termpaper
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Push-Location (Split-Path $PSScriptRoot)
try {
    # The backgrounds the installers ship: backgrounds/ship.json's (tauri.ship.conf.json).
    npm run tauri build -- --config src-tauri/tauri.ship.conf.json
    if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }
    # A release has none of the dev harness (harness/): neither its feature nor its page side.
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'src-tauri/target' }
    node scripts/check-no-harness.mjs --exe (Join-Path $target 'release/termpaper.exe') --dist dist
    if ($LASTEXITCODE -ne 0) { throw 'The release build has the dev harness in it' }
    Write-Host "`nBuild complete. Binary: src-tauri/target/release/termpaper.exe"
} finally {
    Pop-Location
}
