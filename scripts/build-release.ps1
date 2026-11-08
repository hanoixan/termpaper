# build-release.ps1 — Build a release version of Termpaper
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Push-Location (Split-Path $PSScriptRoot)
try {
    npm run tauri build
    if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }
    # A release has none of the dev harness (harness/): neither its feature nor its page side.
    node scripts/check-no-harness.mjs --exe src-tauri/target/release/termpaper.exe --dist dist
    if ($LASTEXITCODE -ne 0) { throw 'The release build has the dev harness in it' }
    Write-Host "`nBuild complete. Binary: src-tauri/target/release/termpaper.exe"
} finally {
    Pop-Location
}
