# build-windows.ps1 - Builds Termpaper's Windows installers and the updater's files (INSTALL.md).
#
#   powershell -File scripts/release/build-windows.ps1 [-Version 0.2.0] [-OutDir release/windows]
#              [-KeyFile <updater private key>] [-TestIdentity]
#
# Makes, in -OutDir: the per-user NSIS installer (Termpaper_<v>_x64-setup.exe, the download, which the
# updater installs too), the MSI (Termpaper_<v>_x64_en-US.msi), each one's updater signature (.sig), and
# latest.json for the release (scripts/release/latest-json.mjs). The release's tag is v<version>.
#
# The updater's private key: -KeyFile, else TAURI_SIGNING_PRIVATE_KEY (the key itself, as CI has it), else
# Termpaper-keys\termpaper-updater.key beside the repository's folder. Its password: the
# TAURI_SIGNING_PRIVATE_KEY_PASSWORD variable, else termpaper-updater.password beside the key file.
#
# Code signing (off unless set): WINDOWS_CERTIFICATE_THUMBPRINT names a code-signing certificate in the
# user's or machine's certificate store (CI imports it from its secrets first); WINDOWS_TIMESTAMP_URL is
# the timestamp server (default DigiCert's). Signed then: the program, both installers and the uninstaller.
#
# -TestIdentity builds the installers as "Termpaper Install Test" (identifier com.termpaper.installtest,
# another upgrade code): installed, it keeps its settings, window sets, log and install folder apart from
# Termpaper's, for the install tests (INSTALL.md).
param(
    [string]$Version = '',
    [string]$OutDir = '',
    [string]$KeyFile = '',
    [switch]$TestIdentity
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path (Split-Path $PSScriptRoot)
$repo = 'hanoixan/Termpaper'
Push-Location $root
try {
    $conf = Get-Content -Raw 'src-tauri/tauri.conf.json' | ConvertFrom-Json
    if (-not $Version) { $Version = $conf.version }
    if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Not a version: $Version" }
    if (-not $OutDir) { $OutDir = Join-Path $root "release/windows/$Version" }

    # The updater's private key.
    if (-not $env:TAURI_SIGNING_PRIVATE_KEY) {
        if (-not $KeyFile) {
            # Beside the repository's folder (a worktree's too): <parent of the repository>\Termpaper-keys.
            $common = (git rev-parse --path-format=absolute --git-common-dir).Trim()
            $KeyFile = Join-Path (Split-Path (Split-Path $common)) 'Termpaper-keys\termpaper-updater.key'
        }
        if (-not (Test-Path -LiteralPath $KeyFile)) { throw "No updater private key: $KeyFile (INSTALL.md, Updater key)" }
        $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw -LiteralPath $KeyFile).Trim()
        if (-not $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
            $passwordFile = [IO.Path]::ChangeExtension($KeyFile, '.password')
            if (Test-Path -LiteralPath $passwordFile) {
                $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -Raw -LiteralPath $passwordFile).Trim()
            }
        }
    }

    # What this build changes of tauri.conf.json: the release's own (signed updater bundles), the version,
    # the test identity, code signing.
    $release = Get-Content -Raw 'src-tauri/tauri.release.conf.json' | ConvertFrom-Json
    $config = [ordered]@{
        version = $Version
        bundle  = [ordered]@{ active = $release.bundle.active; createUpdaterArtifacts = $release.bundle.createUpdaterArtifacts; windows = [ordered]@{} }
    }
    if ($TestIdentity) {
        $config.productName = 'Termpaper Install Test'
        $config.identifier = 'com.termpaper.installtest'
        $config.bundle.windows.wix = [ordered]@{ upgradeCode = '59b13a53-c8d8-498f-bfb0-e11f786926fd' }
    }
    if ($env:WINDOWS_CERTIFICATE_THUMBPRINT) {
        $config.bundle.windows.certificateThumbprint = $env:WINDOWS_CERTIFICATE_THUMBPRINT
        $config.bundle.windows.digestAlgorithm = 'sha256'
        $config.bundle.windows.timestampUrl = if ($env:WINDOWS_TIMESTAMP_URL) { $env:WINDOWS_TIMESTAMP_URL } else { 'http://timestamp.digicert.com' }
        Write-Host 'Code signing with certificate' $env:WINDOWS_CERTIFICATE_THUMBPRINT
    } else {
        Write-Host 'Not code signed (no WINDOWS_CERTIFICATE_THUMBPRINT)'
    }
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'src-tauri/target' }
    New-Item -ItemType Directory -Force $target | Out-Null
    $configFile = Join-Path $target 'release-windows.conf.json'
    # UTF-8 without a byte order mark: the Tauri CLI reads it as JSON.
    [IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding $false))

    $bundle = Join-Path $target 'release/bundle'
    # This build's installers only: an earlier build's would be taken for them.
    foreach ($dir in 'nsis', 'msi') {
        $old = Join-Path $bundle $dir
        if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
    }

    npx tauri build --config $configFile
    if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }
    # A release has none of the dev harness (harness/): neither its feature nor its page side.
    node scripts/check-no-harness.mjs --exe (Join-Path $target 'release/termpaper.exe') --dist dist
    if ($LASTEXITCODE -ne 0) { throw 'The release build has the dev harness in it' }

    $product = if ($TestIdentity) { 'Termpaper Install Test' } else { 'Termpaper' }
    $nsis = Join-Path $bundle "nsis/${product}_${Version}_x64-setup.exe"
    $msi = Join-Path $bundle "msi/${product}_${Version}_x64_en-US.msi"
    foreach ($file in $nsis, "$nsis.sig", $msi, "$msi.sig") {
        if (-not (Test-Path -LiteralPath $file)) { throw "The build made no $file" }
    }
    New-Item -ItemType Directory -Force $OutDir | Out-Null
    foreach ($file in $nsis, "$nsis.sig", $msi, "$msi.sig") { Copy-Item -LiteralPath $file -Destination $OutDir -Force }

    # latest.json: the NSIS installer is what the updater installs on Windows.
    $latest = Join-Path $OutDir 'latest.json'
    if (Test-Path -LiteralPath $latest) { Remove-Item -LiteralPath $latest }
    node scripts/release/latest-json.mjs --out $latest --version $Version --platform windows-x86_64 `
        --signature "$nsis.sig" --repo $repo --file (Split-Path -Leaf $nsis)
    if ($LASTEXITCODE -ne 0) { throw 'latest.json could not be written' }

    Write-Host "`nBuilt Termpaper $Version for Windows in $OutDir"
    Get-ChildItem -LiteralPath $OutDir | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length / 1MB, 1)) MB)" }
} finally {
    Pop-Location
}
