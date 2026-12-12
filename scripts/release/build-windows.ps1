# build-windows.ps1 - Builds Termpaper's Windows installers and the updater's files (INSTALL.md).
#
#   powershell -File scripts/release/build-windows.ps1 [-Version 0.2.0] [-OutDir release/windows]
#              [-KeyFile <updater private key>] [-TestIdentity] [-ExtraConfig <json>] [-AssetBaseUrl <url>]
#
# Makes, in -OutDir: the per-user NSIS installer (Termpaper_<v>_x64-setup.exe, the download, which the
# updater installs too), the MSI (Termpaper_<v>_x64_en-US.msi), each one's updater signature (.sig), and
# latest.json for the release (scripts/release/latest-json.mjs). The release's tag is v<version>.
#
# The updater's private key: -KeyFile (over the variables), else TAURI_SIGNING_PRIVATE_KEY (the key itself,
# as CI has it), else Termpaper-keys\termpaper-updater.key beside the repository's folder. Its password:
# the TAURI_SIGNING_PRIVATE_KEY_PASSWORD variable, else termpaper-updater.password beside the key file.
#
# Code signing (off unless set): WINDOWS_CERTIFICATE_THUMBPRINT names a code-signing certificate in the
# user's or machine's certificate store (CI imports it from its secrets first); WINDOWS_TIMESTAMP_URL is
# the timestamp server (default DigiCert's). Signed then: the program, both installers and the uninstaller.
#
# -TestIdentity builds the installers as "Termpaper Install Test" (identifier com.termpaper.installtest,
# another upgrade code): installed, it keeps its settings, window sets, log and install folder apart from
# Termpaper's, for the install tests (INSTALL.md).
#
# -ExtraConfig adds a configuration file of its own over the others (the updater test's endpoint and key:
# scripts/release/updater-e2e.ps1); -AssetBaseUrl is where latest.json says the installers are, instead of
# the GitHub release v<version>.
#
# The signing key and its password are put in this process's environment for the build and taken out again
# at its end, as they were.
param(
    [string]$Version = '',
    [string]$OutDir = '',
    [string]$KeyFile = '',
    [switch]$TestIdentity,
    [string]$ExtraConfig = '',
    [string]$AssetBaseUrl = ''
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path (Split-Path $PSScriptRoot)
$repo = 'hanoixan/termpaper'
Push-Location $root
$keyBefore = $env:TAURI_SIGNING_PRIVATE_KEY
$passwordBefore = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
try {
    $conf = Get-Content -Raw 'src-tauri/tauri.conf.json' | ConvertFrom-Json
    if (-not $Version) { $Version = $conf.version }
    if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Not a version: $Version" }
    if (-not $OutDir) { $OutDir = Join-Path $root "release/windows/$Version" }

    # The updater's private key: -KeyFile, given, over the variables (the updater test's own key).
    $keyGiven = [bool]$KeyFile
    if ($keyGiven -or -not $env:TAURI_SIGNING_PRIVATE_KEY) {
        if (-not $KeyFile) {
            # Beside the repository's folder (a worktree's too): <parent of the repository>\Termpaper-keys.
            $common = git rev-parse --path-format=absolute --git-common-dir 2>$null
            if ($LASTEXITCODE -ne 0 -or -not $common) { throw 'Not in a git checkout: give the updater key with -KeyFile or TAURI_SIGNING_PRIVATE_KEY' }
            $common = $common.Trim()
            $KeyFile = Join-Path (Split-Path (Split-Path $common)) 'Termpaper-keys\termpaper-updater.key'
        }
        if (-not (Test-Path -LiteralPath $KeyFile)) { throw "No updater private key: $KeyFile (INSTALL.md, Updater key)" }
        $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw -LiteralPath $KeyFile).Trim()
        if ($keyGiven -or -not $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null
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

    # The licenses of the crates and npm packages built in, made now so they are current (tauri.ship.conf.json).
    python (Join-Path $root 'scripts/release/notices.py')
    if ($LASTEXITCODE -ne 0) { throw "notices.py failed with exit code $LASTEXITCODE" }
    # The backgrounds the installers ship: backgrounds/ship.json's, as build.rs stages them (tauri.ship.conf.json).
    $configs = @('--config', $configFile, '--config', (Join-Path $root 'src-tauri/tauri.ship.conf.json'))
    if ($ExtraConfig) {
        if (-not (Test-Path -LiteralPath $ExtraConfig)) { throw "No such configuration: $ExtraConfig" }
        $configs += @('--config', (Resolve-Path -LiteralPath $ExtraConfig).Path)
    }
    npx tauri build @configs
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
    $where = if ($AssetBaseUrl) {
        @('--url', ($AssetBaseUrl.TrimEnd('/') + '/' + [Uri]::EscapeDataString((Split-Path -Leaf $nsis))))
    } else {
        @('--repo', $repo, '--file', (Split-Path -Leaf $nsis))
    }
    node scripts/release/latest-json.mjs --out $latest --version $Version --platform windows-x86_64 `
        --signature "$nsis.sig" @where
    if ($LASTEXITCODE -ne 0) { throw 'latest.json could not be written' }

    Write-Host "`nBuilt Termpaper $Version for Windows in $OutDir"
    Get-ChildItem -LiteralPath $OutDir | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length / 1MB, 1)) MB)" }
} finally {
    # The key and its password as they were before: never left in an interactive session's environment.
    $env:TAURI_SIGNING_PRIVATE_KEY = $keyBefore
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $passwordBefore
    Pop-Location
}
