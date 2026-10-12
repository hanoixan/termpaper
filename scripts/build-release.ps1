# build-release.ps1 — Build a release version of Termpaper
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Push-Location (Split-Path $PSScriptRoot)
try {
    npm run tauri build
    if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }
    Write-Host "`nBuild complete. Binary: src-tauri/target/release/termpaper.exe"
} finally {
    Pop-Location
}
