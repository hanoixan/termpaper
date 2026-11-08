# Starts the dev harness on this Windows desktop with a check list, for the user at it: the harness's
# window in the lower right of the primary screen, and Termpaper (its dev-harness build, from a scratch
# profile) to its left. Both take the focus, as any app the user starts: the user is at them. Builds both
# first unless -NoBuild.
#
#   powershell -File scripts\harness\run.ps1 [-Check smoke] [-NoBuild] [-Platform windows] [-Results <folder>]
#
# The run's results: <Results>\<Platform>\<Check>\<stamp>\ (harness-results in the repository by default).
# The harness's own test, unfocused with a scripted user, is scripts\harness\self-test.ps1.
param(
  [string]$Check = 'smoke',
  [switch]$NoBuild,
  [string]$Platform = 'windows',
  [string]$Results = ''
)
$ErrorActionPreference = 'Stop'
if ($Check -notmatch '^[a-z0-9][a-z0-9-]*$') { Write-Error "-Check '$Check': a check list's name is lower-case letters, digits and -" }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $Results) { $Results = Join-Path $repo 'harness-results' }
if (-not $NoBuild) {
  & (Join-Path $PSScriptRoot 'build.ps1')
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$harness = Join-Path $repo 'harness\target\release\termpaper-harness.exe'
$termpaper = Join-Path $repo 'src-tauri\target\dev-harness\release\termpaper.exe'
$checkFile = Join-Path $repo "harness\checks\$Check.json"
foreach ($f in @($harness, $termpaper, $checkFile)) { if (-not (Test-Path $f)) { Write-Error "missing: $f (build with scripts\harness\build.ps1)" } }
New-Item -ItemType Directory -Force $Results | Out-Null
$argList = @('--check', "`"$checkFile`"", '--termpaper', "`"$termpaper`"", '--results', "`"$Results`"", '--platform', $Platform)
$proc = Start-Process -FilePath $harness -ArgumentList $argList -WorkingDirectory $repo -PassThru
Write-Host "harness started (pid $($proc.Id)) with $checkFile"
Write-Host "results: $(Join-Path $Results "$Platform\$Check")\<stamp>\"
