# Starts the dev harness on this Windows desktop with a check list, for the user at it: the harness's
# window in the lower right of the primary screen, and Termpaper (its dev-harness build, from a scratch
# profile) to its left. Both take the focus, as any app the user starts: the user is at them. Builds both
# first unless -NoBuild.
#
#   powershell -File scripts\harness\run.ps1 [-Check smoke] [-NoBuild] [-Platform windows] [-Results <folder>] [-Target <folder>] [-Release] [-AllowFocus] [-AutoOnly | -Manual <id,id>] [-All]
#   powershell -File scripts\harness\run.ps1 -Check ui-design -ListManual
#   powershell -File scripts\harness\run.ps1 -Check ui-design|all -Plan [-Release] [-All]
#
# -AllowFocus runs the steps that take the focus from the desktop too (a step's "takesFocus": macOS's real
# full screen, for now); without it they are not run, neither passed nor failed.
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
# The regression schedule (docs/development.md, "Dev harness"): a run takes the steps that are active
# (new, not yet stable, failed of late, or what they cover changed since their last pass, each with its reason) and the
# stable ones that are due (a week since their last pass here, or -Release); a stable manual step that is
# not due is not asked ("regression: not due"). Before it starts, the run prints that plan; a check with
# nothing to run is not started. -All runs every step. -Plan prints the plan alone, for the check or, with
# -Check all, every one, and starts and builds nothing (it reads the check with the harness already built).
#
# -Target is where Termpaper's dev-harness build goes and runs from: a folder of src-tauri\target
# (build.ps1's -Target), for a run beside a dev-harness Termpaper already running from the usual one.
#
# The harness must be a build whose helpers start with no window (568cb05, its --features says
# no-window-helpers): an older one opened a visible terminal window for each git it ran. It is asked first,
# hidden, before anything else of it runs, -NoBuild or not; an older build is refused.
#
# The run's results: <Results>\<Platform>\<Check>\<stamp>\ (harness-results in the repository by default).
# A run cut short (the harness killed or crashed) is taken up when this starts the same check with the same
# options, in its results folder: its answers kept, its automatic steps run again (docs/development.md,
# "Dev harness").
# The harness's own test, unfocused with a scripted user, is scripts\harness\self-test.ps1.
param(
  [string]$Check = 'smoke',
  [switch]$NoBuild,
  [string]$Platform = 'windows',
  [string]$Results = '',
  [string]$Target = 'src-tauri\target\dev-harness',
  [switch]$Release,
  [switch]$AllowFocus,
  [switch]$AutoOnly,
  [string[]]$Manual = @(),
  [switch]$ListManual,
  [switch]$All,
  [switch]$Plan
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
# The harness's build has the no-window helpers (--features), asked with no window of its own: started
# hidden, its output to a file. An older build does not know --features, or does not list it: refused.
$script:harnessChecked = $false
function Assert-Harness {
  if ($script:harnessChecked) { return }
  if (-not (Test-Path $harness)) { Write-Error "missing: $harness (build with scripts\harness\build.ps1)" }
  $out = Join-Path ([IO.Path]::GetTempPath()) "termpaper-harness-features-$PID.txt"
  $err = "$out.err"
  $ok = $false
  try {
    $p = Start-Process -FilePath $harness -ArgumentList '--features' -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    $features = @(if (Test-Path $out) { Get-Content $out })
    $ok = ($p.ExitCode -eq 0) -and ($features -contains 'no-window-helpers')
  } finally { Remove-Item -LiteralPath $out, $err -ErrorAction SilentlyContinue }
  if (-not $ok) {
    [Console]::Error.WriteLine('this harness was built without the no-window fix (568cb05): rebuild it from this checkout (run without -NoBuild)')
    exit 1
  }
  $script:harnessChecked = $true
}
# The check's manual steps (id: title), with a -Manual filter checked first: the harness's --list-manual,
# which opens no window. It says what it refuses itself.
function Get-ManualSteps([string[]]$filter) {
  Assert-Harness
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
# The regression schedule's plan, printed: the harness's --plan, which opens no window. Its exit code: 0,
# or 3 when the check has nothing to run.
function Show-Plan {
  Assert-Harness
  $target = if ($Check -eq 'all') { Join-Path $repo 'harness\checks' } else { $checkFile }
  foreach ($f in @($harness, $target)) { if (-not (Test-Path $f)) { Write-Error "missing: $f (build with scripts\harness\build.ps1)" } }
  New-Item -ItemType Directory -Force $Results | Out-Null
  $list = @('--check', $target, '--plan', '--results', $Results, '--platform', $Platform)
  if ($Release) { $list += '--release' }
  if ($AllowFocus) { $list += '--allow-focus' }
  if ($All) { $list += '--all' }
  Write-Host -NoNewline (& $harness @list | Out-String)
  $LASTEXITCODE
}
if ($Plan) {
  $code = Show-Plan
  exit $(if ($code -eq 3) { 0 } else { $code })
}
if (-not $NoBuild) {
  & (Join-Path $PSScriptRoot 'build.ps1') -Target $Target
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Assert-Harness
$termpaper = Join-Path $repo (Join-Path $Target 'release\termpaper.exe')
foreach ($f in @($harness, $termpaper, $checkFile)) { if (-not (Test-Path $f)) { Write-Error "missing: $f (build with scripts\harness\build.ps1)" } }
# A -Manual filter's mistakes, said here: the harness started below has no console to say them in.
if ($Manual.Count -gt 0) { Get-ManualSteps $Manual | Out-Null }
$code = Show-Plan
if ($code -eq 3) {
  Write-Host "nothing to run: every step of $Check is stable and not due on $Platform (-All runs it)"
  exit 0
}
if ($code -ne 0) { Write-Error "the harness could not plan the run ($code)" }
New-Item -ItemType Directory -Force $Results | Out-Null
$argList = @('--check', "`"$checkFile`"", '--termpaper', "`"$termpaper`"", '--results', "`"$Results`"", '--platform', $Platform)
if ($Release) { $argList += '--release' }
if ($AllowFocus) { $argList += '--allow-focus' }
if ($AutoOnly) { $argList += '--auto-only' }
if ($Manual.Count -gt 0) { $argList += @('--manual', ($Manual -join ',')) }
if ($All) { $argList += '--all' }
$proc = Start-Process -FilePath $harness -ArgumentList $argList -WorkingDirectory $repo -PassThru
Write-Host "harness started (pid $($proc.Id)) with $checkFile"
if ($Manual.Count -gt 0) { Write-Host "manual steps asked: $($Manual -join ', ') (the others: not rechecked)" }
Write-Host "results: $(Join-Path $Results "$Platform\$Check")\<stamp>\"
