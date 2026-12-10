# The dev harness's own test, on Windows: the harness and a dev-harness Termpaper, both unfocused in the
# lower right of the screen, with a scratch profile, while a scripted user (harness/checks/<check>.fake.json)
# works through the check list. It proves the loop end to end: Termpaper connects back, the auto steps run,
# its windows are captured, and the results folder is written.
#
# A foreground watch polls the foreground window every 100 ms, as scripts/self-test.ps1's does: if a window
# of the harness, of its Termpaper or of a process they started ever becomes the foreground window, it says
# so and stops the harness (by its PID; nothing else is ever stopped). The user's own termpaper.exe, any
# whose path is not this run's, is never touched. Afterwards the results folder is checked.
#
#   powershell -File scripts\harness\self-test.ps1 [-Check smoke] [-NoBuild] [-Target <folder>]
#
# -Target is where Termpaper's dev-harness build goes and runs from: a folder of src-tauri\target
# (build.ps1's -Target).
#
# The scripted user ends with Finish, which must close the harness by itself, leave nothing running and
# remove the profile it made for Termpaper. Each run is a new one (--no-resume): a run the watch stopped is
# not taken up by the next.
#
# Exit status: 0 the loop holds, 1 a check of the results failed, 3 the watch stopped the run, 4 a timeout.
param(
  [string]$Check = 'smoke',
  [switch]$NoBuild,
  # Where the run's results go (a folder under tmp\ by default, apart from the user's own runs).
  [string]$Results = '',
  [int]$TimeoutSec = 600,
  [string]$Target = 'src-tauri\target\dev-harness'
)
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^src-tauri[\\/]target[\\/][A-Za-z0-9._-]+$') { Write-Error "-Target '$Target': a folder in src-tauri\target, as src-tauri\target\dev-harness-check (a bare name would land at the repository's root)" }
if ($Check -notmatch '^[a-z0-9][a-z0-9-]*$') { Write-Error "-Check '$Check': a check list's name is lower-case letters, digits and -" }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $Results) { $Results = Join-Path $repo 'tmp\harness-selftest' }
if (-not $NoBuild) {
  & (Join-Path $PSScriptRoot 'build.ps1') -Target $Target
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$harness = Join-Path $repo 'harness\target\release\termpaper-harness.exe'
$termpaper = Join-Path $repo (Join-Path $Target 'release\termpaper.exe')
$checkFile = Join-Path $repo "harness\checks\$Check.json"
$fake = Join-Path $repo "harness\checks\$Check.fake.json"
foreach ($f in @($harness, $termpaper, $checkFile, $fake)) { if (-not (Test-Path $f)) { Write-Error "missing: $f" } }
New-Item -ItemType Directory -Force $Results | Out-Null
$watchLog = Join-Path $Results ("foreground-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.txt')

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class HarnessFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
'@

$script:last = ''
$script:alerts = 0
$script:runPids = @()
function Write-Watch([string]$line) { "$(Get-Date -Format HH:mm:ss.fff) $line" | Out-File -Append -Encoding utf8 $watchLog }
function Poll {
  $h = [HarnessFg]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 256
  [void][HarnessFg]::GetWindowText($h, $sb, 256)
  $p = [uint32]0
  [void][HarnessFg]::GetWindowThreadProcessId($h, [ref]$p)
  $key = "$h/$p"
  if ($key -ne $script:last) { Write-Watch "foreground hwnd=$h pid=$p title=$($sb.ToString())"; $script:last = $key }
  if ($script:runPids -contains [int]$p) {
    $script:alerts++
    Write-Watch "ALERT a window of the run is the foreground window: hwnd=$h pid=$p title=$($sb.ToString())"
    return $true
  }
  return $false
}
function Descendants([int]$id) {
  # Started after the launch: a process whose parent id merely matches a reused one is not the run's.
  foreach ($c in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" -ErrorAction SilentlyContinue | Where-Object { $_.CreationDate -ge $launchedAt })) { $c; Descendants $c.ProcessId }
}

$ours = (Resolve-Path $termpaper).Path
$userApps = @(Get-Process termpaper -ErrorAction SilentlyContinue | Where-Object { $_.Path -ne $ours } | ForEach-Object { $_.Id })
"start $(Get-Date -Format o) check=$Check harness=$harness termpaper=$termpaper results=$Results userTermpaper=$($userApps -join ',')" | Out-File -Encoding utf8 $watchLog
for ($i = 0; $i -lt 20; $i++) { [void](Poll); Start-Sleep -Milliseconds 100 }

$argList = @('--check', "`"$checkFile`"", '--termpaper', "`"$termpaper`"", '--results', "`"$Results`"", '--platform', 'windows',
  '--unfocused', '--fake-user', "`"$fake`"", '--no-resume')
$launchedAt = Get-Date
$proc = Start-Process -FilePath $harness -ArgumentList $argList -WorkingDirectory $repo -PassThru
$script:runPids = @($proc.Id)
Write-Watch "launched harness pid=$($proc.Id)"
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$stopped = ''
$polled = 0
while (-not $proc.HasExited) {
  # Every 2 s: the processes the run has started (Termpaper, WebView2's, the shells).
  if ($polled++ % 20 -eq 0) { $script:runPids = @($proc.Id) + @(Descendants $proc.Id | ForEach-Object { [int]$_.ProcessId }) }
  if (Poll) { Stop-Process -Id $proc.Id -Force; $stopped = 'foreground'; break }
  if ((Get-Date) -gt $deadline) { Stop-Process -Id $proc.Id -Force; $stopped = 'timeout'; break }
  Start-Sleep -Milliseconds 100
}
$proc.WaitForExit(10000) | Out-Null
Write-Watch "harness exited code=$($proc.ExitCode) stopped=$stopped"
for ($i = 0; $i -lt 30; $i++) { [void](Poll); Start-Sleep -Milliseconds 100 }
# What the run started and left (its Termpaper, shells), stopped by PID.
$left = @(Descendants $proc.Id)
foreach ($p in $left) { Write-Watch "LEFT pid=$($p.ProcessId) $($p.Name): stopped"; Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
$stillUser = @($userApps | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
Write-Watch "end alerts=$($script:alerts) leftover=$($left.Count) userTermpaperBefore=$($userApps.Count) userTermpaperAfter=$($stillUser.Count)"

# The results: the newest run of this check, every step answered, every auto step's checks passed,
# a capture for each step that asks for one, Termpaper's log copied, and the summary written.
$failures = New-Object System.Collections.Generic.List[string]
$events = @()
$runs = Join-Path $Results "windows\$Check"
$run = Get-ChildItem $runs -Directory -ErrorAction SilentlyContinue | Where-Object { $_.CreationTime -ge $launchedAt.AddSeconds(-5) } | Sort-Object Name | Select-Object -Last 1
if (-not $run) {
  $failures.Add("no run folder under $runs")
} elseif (-not (Test-Path (Join-Path $run.FullName 'log.jsonl'))) {
  $failures.Add("no log.jsonl in $($run.FullName)")
} else {
  $events = @(Get-Content (Join-Path $run.FullName 'log.jsonl') | ForEach-Object { $_ | ConvertFrom-Json })
  $list = Get-Content -Raw $checkFile | ConvertFrom-Json
  foreach ($type in @('run.start', 'termpaper.start', 'termpaper.hello', 'termpaper.window.ready', 'termpaper.log', 'run.end')) {
    if (-not ($events | Where-Object { $_.type -eq $type })) { $failures.Add("log.jsonl has no $type") }
  }
  # A step kept to other platforms is not this run's, and a step for the release tests only is skipped
  # in a run without --release (this is one).
  foreach ($step in @($list.steps | Where-Object { (-not $_.platforms -or $_.platforms -contains 'windows') -and -not $_.release })) {
    if (-not ($events | Where-Object { $_.type -eq 'answer' -and $_.step -eq $step.id })) { $failures.Add("step $($step.id) has no answer") }
    if ($step.kind -eq 'auto') {
      $ran = $events | Where-Object { $_.type -eq 'step.ran' -and $_.step -eq $step.id } | Select-Object -Last 1
      if (-not $ran) { $failures.Add("auto step $($step.id) did not run") }
      elseif (-not $ran.ok) { $failures.Add("auto step $($step.id): $($ran.failures -join '; ')") }
    }
    if ($step.shots -and -not ($events | Where-Object { $_.type -eq 'shot' -and $_.step -eq $step.id })) {
      # A manual step the scripted user skips is not captured.
      $answer = $events | Where-Object { $_.type -eq 'answer' -and $_.step -eq $step.id } | Select-Object -Last 1
      if (-not ($step.kind -eq 'manual' -and $answer.answer.verdict -eq 'skip')) { $failures.Add("step $($step.id) has no capture") }
    }
  }
  foreach ($shot in @($events | Where-Object { $_.type -eq 'shot' })) {
    $file = Join-Path $run.FullName $shot.path
    if (-not (Test-Path $file) -or (Get-Item $file).Length -lt 1000) { $failures.Add("capture $($shot.path) is missing or empty") }
  }
  foreach ($f in @('summary.md', 'termpaper.log')) { if (-not (Test-Path (Join-Path $run.FullName $f))) { $failures.Add("no $f") } }
}
if ($stillUser.Count -ne $userApps.Count) { $failures.Add("a Termpaper of the user's is gone") }
# Finish leaves nothing of the run behind: no process, and not the profile the harness made.
if ($left.Count -gt 0) { $failures.Add("the run left $($left.Count) process(es) running") }
if ($run -and $events) {
  $end = $events | Where-Object { $_.type -eq 'run.end' } | Select-Object -Last 1
  if ($end -and $end.profile -notlike 'removed:*') { $failures.Add("the profile was not removed: $($end.profile)") }
}

Get-Content $watchLog | Select-Object -Last 8
if ($run) {
  "run: $($run.FullName)"
  Get-Content (Join-Path $run.FullName 'summary.md') -ErrorAction SilentlyContinue | Select-Object -First 12
}
foreach ($f in $failures) { Write-Host "FAILED: $f" -ForegroundColor Red }
if ($stopped -eq 'foreground') { exit 3 }
if ($stopped -eq 'timeout') { exit 4 }
if ($failures.Count -gt 0) { exit 1 }
Write-Host 'ok: the harness loop holds' -ForegroundColor Green
exit 0
