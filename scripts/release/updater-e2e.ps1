# updater-e2e.ps1 - The updater's end-to-end test, on this machine alone (INSTALL.md, "Updater test").
#
#   powershell -File scripts/release/updater-e2e.ps1 -Prepare    # builds; installs nothing
#   powershell -File scripts/release/updater-e2e.ps1 -Serve      # serves the update until Ctrl+C
#
# -Prepare makes, in release\updater-e2e\: a signing key of the test's own (never the real updater key),
# and the test identity's installers ("Termpaper Install Test") at -From and -To, both built with an updater
# that trusts that key and reads http://127.0.0.1:<Port>/latest.json (plain HTTP, allowed for these builds
# alone). -To's folder holds its latest.json, whose installer URL is on the same server.
#
# -Serve serves -To's folder there (scripts/release/serve-updates.mjs). Installed from -From's installer,
# the test build then finds -To at its start (or Settings > Updates > Check now), and "Install and restart"
# installs it through the updater, as a release's update would be.
param(
    [switch]$Prepare,
    [switch]$Serve,
    [string]$From = '0.1.1',
    [string]$To = '0.1.2',
    [int]$Port = 17633
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path (Split-Path $PSScriptRoot)
$work = Join-Path $root 'release\updater-e2e'
$base = "http://127.0.0.1:$Port"

if ($Prepare) {
    New-Item -ItemType Directory -Force $work | Out-Null
    $key = Join-Path $work 'test-updater.key'
    $passwordFile = Join-Path $work 'test-updater.password'
    if (-not (Test-Path -LiteralPath $key)) {
        $password = [Convert]::ToBase64String((1..24 | ForEach-Object { Get-Random -Maximum 256 }))
        [IO.File]::WriteAllText($passwordFile, $password)
        Push-Location $root
        try {
            npx tauri signer generate --ci -p $password -w $key | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'The test key could not be made' }
        } finally { Pop-Location }
    }
    $pubkey = (Get-Content -Raw -LiteralPath "$key.pub").Trim()
    $extra = Join-Path $work 'updater-e2e.conf.json'
    $config = [ordered]@{
        plugins = [ordered]@{
            updater = [ordered]@{
                pubkey = $pubkey
                endpoints = @("$base/latest.json")
                dangerousInsecureTransportProtocol = $true
            }
        }
    }
    [IO.File]::WriteAllText($extra, ($config | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding $false))
    foreach ($version in $From, $To) {
        & (Join-Path $PSScriptRoot 'build-windows.ps1') -Version $version -OutDir (Join-Path $work $version) `
            -KeyFile $key -TestIdentity -ExtraConfig $extra -AssetBaseUrl $base
    }
    Write-Host "`nReady: install $(Join-Path $work $From) 's setup, then run -Serve."
}

if ($Serve) {
    $dir = Join-Path $work $To
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'latest.json'))) { throw "Nothing to serve: run -Prepare first ($dir)" }
    node (Join-Path $PSScriptRoot 'serve-updates.mjs') --dir $dir --port $Port
}

if (-not $Prepare -and -not $Serve) { Write-Host 'Give -Prepare or -Serve (see the top of this script).' }
