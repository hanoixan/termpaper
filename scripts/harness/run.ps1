# Starts the dev harness on this Windows desktop with a check list, for the user at it: the harness's
# window in the lower right of the primary screen, and Termpaper (its dev-harness build, from a scratch
# profile) to its left. Both take the focus, as any app the user starts: the user is at them. Builds both
# first unless -NoBuild.
#
#   powershell -File scripts\harness\run.ps1 [-Check smoke] [-NoBuild] [-Platform windows] [-Results <folder>] [-Target <folder>] [-Release] [-AutoOnly | -Manual <id,id>]
#   powershell -File scripts\harness\run.ps1 -Check ui-design -ListManual
#
# -Release runs the steps kept for the release tests too (a step's "release": the file dialog's, for now),
# which are skipped otherwise.
#
# -AutoOnly runs the automatic steps alone (the harness's --auto-only): the manual ones are not run, the
# harness finishes by itself after the last, and neither window takes the focus.
#
# -Manual a,b asks only those manual steps (the harness's --manual), to recheck a fix: every automatic step
# runs, and the other manual steps are "not rechecked" in the summary, neither passed nor failed. An id that
# is not one of the check's manual steps is refused before anything starts, naming them; not with -AutoOnly.
# -ListManual prints the check's manual steps (id: title) and starts nothing; it builds nothing either, so
# it reads the check with the harness already built.
#
# -Target is where Termpaper's dev-harness build goes and runs from: a folder of src-tauri\target
# (build.ps1's -Target), for a run beside a dev-harness Termpaper already running from the usual one.
#
# The run's results: <Results>\<Platform>\<Check>\<stamp>\ (harness-results in the repository by default).
# The harness's own test, unfocused with a scripted user, is scripts\harness\self-test.ps1.
param(
  [string]$Check = 'smoke',
  [switch]$NoBuild,
  [string]$Platform = 'windows',
  [string]$Results = '',
  [string]$Target = 'src-tauri\target\dev-harness',
  [switch]$Release,
  [switch]$AutoOnly,
  [string[]]$Manual = @(),
  [switch]$ListManual
)
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^src-tauri[\\/]target[\\/][A-Za-z0-9._-]+$') { Write-Error "-Target '$Target': a folder in src-tauri\target, as src-tauri\target\dev-harness-check (a bare name would land at the repository's root)" }
if ($Check -notmatch '^[a-z0-9][a-z0-9-]*$') { Write-Error "-Check '$Check': a check list's name is lower-case letters, digits and -" }
# -Manual a,b arrives as two names, or as one with a comma from powershell -File: ids, nothing else.
$Manual = @($Manual | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($id in $Manual) { if ($id -notmatch '^[a-z0-9][a-z0-9-]*$') { Write-Error "-Manual '$id': a step's id is lower-case letters, digits and -" } }
if ($Manual.Count -gt 0 -and $AutoOnly) { Write-Error '-Manual asks some manual steps, -AutoOnly none: give one of them' }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$harness = Join-Path $repo 'harness\target\release\termpaper-harness.exe'
$checkFile = Join-Path $repo "harness\checks\$Check.json"
# The check's manual steps (id: title), with a -Manual filter checked first: the harness's --list-manual,
# which opens no window. It says what it refuses itself.
function Get-ManualSteps([string[]]$filter) {
  foreach ($f in @($harness, $checkFile)) { if (-not (Test-Path $f)) { Write-Error "missing: $f (build with scripts\harness\build.ps1)" } }
  $list = @('--check', $checkFile, '--list-manual')
  if ($filter.Count -gt 0) { $list += @('--manual', ($filter -join ',')) }
  $out = & $harness @list | Out-String
  if ($LASTEXITCODE -ne 0) { Write-Error "the harness refused -Manual $($filter -join ',') for $Check ($LASTEXITCODE)" }
  $out
}
if ($ListManual) {
  Write-Host -NoNewline (Get-ManualSteps $Manual)
  exit 0
}
if (-not $Results) { $Results = Join-Path $repo 'harness-results' }
if (-not $NoBuild) {
  & (Join-Path $PSScriptRoot 'build.ps1') -Target $Target
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$termpaper = Join-Path $repo (Join-Path $Target 'release\termpaper.exe')
foreach ($f in @($harness, $termpaper, $checkFile)) { if (-not (Test-Path $f)) { Write-Error "missing: $f (build with scripts\harness\build.ps1)" } }
# A -Manual filter's mistakes, said here: the harness started below has no console to say them in.
if ($Manual.Count -gt 0) { Get-ManualSteps $Manual | Out-Null }
New-Item -ItemType Directory -Force $Results | Out-Null
$argList = @('--check', "`"$checkFile`"", '--termpaper', "`"$termpaper`"", '--results', "`"$Results`"", '--platform', $Platform)
if ($Release) { $argList += '--release' }
if ($AutoOnly) { $argList += '--auto-only' }
if ($Manual.Count -gt 0) { $argList += @('--manual', ($Manual -join ',')) }
$proc = Start-Process -FilePath $harness -ArgumentList $argList -WorkingDirectory $repo -PassThru
Write-Host "harness started (pid $($proc.Id)) with $checkFile"
if ($Manual.Count -gt 0) { Write-Host "manual steps asked: $($Manual -join ', ') (the others: not rechecked)" }
Write-Host "results: $(Join-Path $Results "$Platform\$Check")\<stamp>\"
