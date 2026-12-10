# The load and soak test on this Windows desktop (reference/designs/soak-test.md): the dev harness with
# harness\soak\soak.json. Termpaper starts from a scratch profile with three windows, none of which takes the
# focus (activation refused, as in a self-test), each looping as fast as it can; a sample every
# -SampleMinutes; a report at -FirstReportMinutes, then every -ReportMinutes, and at the end. Builds first
# unless -NoBuild.
#
#   powershell -File scripts\soak.ps1 [-Minutes 1440] [-SampleMinutes 5] [-FirstReportMinutes 60] [-ReportMinutes 60]
#                                     [-WarmupMinutes 60] [-NoBuild] [-Wait] [-Platform windows] [-Results <folder>] [-Target <folder>]
#   powershell -File scripts\soak.ps1 -Stop [-Platform windows] [-Results <folder>]
#   powershell -File scripts\soak.ps1 -Report <run folder>
#
# Without -Wait it returns once the harness has started; the run ends by itself. With -Wait it waits for the
# run's end under the self-test's foreground watch (should a window of the run ever become the foreground
# window, it says so and stops the harness, by its id: nothing else is ever stopped), prints the report's
# head, and its exit status is the run's: 0 passed, 1 failed, 3 the watch stopped it.
#
# -Stop ends the newest run early: it writes its report from what it has collected (the run's STOP file).
# Ctrl+C in a -Wait run, and Finish in the harness's window, do the same. -Report reads a run's folder again and writes its report.
#
# The results: <Results>\<Platform>\soak\<stamp>\report.md (harness-results in the repository by default),
# with samples.jsonl, log.jsonl, soak-run.json, analysis.json and termpaper.log.
param(
  [double]$Minutes = 1440,
  [double]$SampleMinutes = 5,
  [double]$FirstReportMinutes = 60,
  [double]$ReportMinutes = 60,
  [double]$WarmupMinutes = 60,
  [switch]$NoBuild,
  [switch]$Wait,
  [switch]$Stop,
  [string]$Report = '',
  [string]$Platform = 'windows',
  [string]$Results = '',
  [string]$Target = 'src-tauri\target\dev-harness'
)
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^src-tauri[\\/]target[\\/][A-Za-z0-9._-]+$') { Write-Error "-Target '$Target': a folder in src-tauri\target" }
if ($Platform -notmatch '^[A-Za-z0-9_-]+$') { Write-Error "-Platform '$Platform': letters, digits, - and _" }
$repo = Split-Path -Parent $PSScriptRoot
if (-not $Results) { $Results = Join-Path $repo 'harness-results' }
$harness = Join-Path $repo 'harness\target\release\termpaper-harness.exe'

if ($Report) {
  if (-not (Test-Path $harness)) { Write-Error "missing: $harness (build with scripts\harnessuild.ps1)" }
  & $harness --soak-report $Report | Out-Host
  exit $LASTEXITCODE
}
if ($Stop) {
  $runs = Join-Path $Results "$Platform\soak"
  $newest = Get-ChildItem $runs -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path (Join-Path $_.FullName 'log.jsonl') } | Sort-Object Name | Select-Object -Last 1
  if (-not $newest) { Write-Error "no soak run in $runs" }
  New-Item -ItemType File -Force (Join-Path $newest.FullName 'STOP') | Out-Null
  Write-Host "asked $($newest.FullName) to stop: its report follows within a few minutes"
  exit 0
}

if (-not $NoBuild) {
  & (Join-Path $PSScriptRoot 'harness\build.ps1') -Target $Target
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$termpaper = Join-Path $repo (Join-Path $Target 'release\termpaper.exe')
$plan = Join-Path $repo 'harness\soak\soak.json'
foreach ($f in @($harness, $termpaper, $plan)) { if (-not (Test-Path $f)) { Write-Error "missing: $f (build with scripts\harness\build.ps1)" } }
New-Item -ItemType Directory -Force $Results | Out-Null
$inv = [Globalization.CultureInfo]::InvariantCulture
$argList = @('--soak', "`"$plan`"", '--termpaper', "`"$termpaper`"", '--results', "`"$Results`"", '--platform', $Platform,
  '--soak-minutes', $Minutes.ToString($inv), '--sample-minutes', $SampleMinutes.ToString($inv),
  '--first-report-minutes', $FirstReportMinutes.ToString($inv), '--report-minutes', $ReportMinutes.ToString($inv),
  '--warmup-minutes', $WarmupMinutes.ToString($inv))
$launchedAt = Get-Date
$proc = Start-Process -FilePath $harness -ArgumentList $argList -WorkingDirectory $repo -PassThru
# Its handle held from the start, so its exit code can be read at its end.
$null = $proc.Handle
Write-Host "soak started (harness pid $($proc.Id)): $Minutes min, a sample every $SampleMinutes min"
Write-Host "results: $(Join-Path $Results "$Platform\soak")\<stamp>\report.md"
if (-not $Wait) { exit 0 }

# The foreground watch (scripts/harness/self-test.ps1's): no window of the run may become the foreground one.
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SoakFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
'@
New-Item -ItemType Directory -Force (Join-Path $repo 'tmp') | Out-Null
$watchLog = Join-Path $repo ("tmp\soak-foreground-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.txt')
function Write-Watch([string]$line) { "$(Get-Date -Format HH:mm:ss.fff) $line" | Out-File -Append -Encoding utf8 $watchLog }
function Descendants([int]$id) {
  foreach ($c in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" -ErrorAction SilentlyContinue | Where-Object { $_.CreationDate -ge $launchedAt })) { $c; Descendants $c.ProcessId }
}
$runPids = @($proc.Id)
$last = ''
$alert = $false
$polled = 0
Write-Watch "start harness pid=$($proc.Id)"
# Ctrl+C here ends the run as Finish does: its STOP file, then its early-stop report (the finally block,
# which Ctrl+C does not cut short). A second Ctrl+C, while it ends, is not heard: close the window to leave.
try {
  while (-not $proc.HasExited) {
    if ($polled++ % 50 -eq 0) { $runPids = @($proc.Id) + @(Descendants $proc.Id | ForEach-Object { [int]$_.ProcessId }) }
    $h = [SoakFg]::GetForegroundWindow()
    $p = [uint32]0
    [void][SoakFg]::GetWindowThreadProcessId($h, [ref]$p)
    if ("$h/$p" -ne $last) {
      $sb = New-Object System.Text.StringBuilder 256
      [void][SoakFg]::GetWindowText($h, $sb, 256)
      Write-Watch "foreground hwnd=$h pid=$p title=$($sb.ToString())"
      $last = "$h/$p"
    }
    if ($runPids -contains [int]$p) {
      Write-Watch "ALERT a window of the run is the foreground window: pid=$p"
      $alert = $true
      # The run's harness, by its id; its Termpaper goes with it (its job object).
      Stop-Process -Id $proc.Id -Force
      break
    }
    Start-Sleep -Milliseconds 200
  }
} finally {
  if (-not $proc.HasExited -and -not $alert) {
    $run = Get-ChildItem (Join-Path $Results "$Platform\soak") -Directory -ErrorAction SilentlyContinue | Where-Object { $_.CreationTime -ge $launchedAt.AddSeconds(-5) } | Sort-Object Name | Select-Object -Last 1
    if ($run) {
      New-Item -ItemType File -Force (Join-Path $run.FullName 'STOP') | Out-Null
      Write-Host "stopping: $($run.FullName) writes its report from what it collected (a few minutes)"
      Write-Watch 'Ctrl+C: the STOP file written'
    }
    $proc.WaitForExit()
  }
}
$proc.WaitForExit()
Write-Watch "harness exited code=$($proc.ExitCode) alert=$alert"
$run = Get-ChildItem (Join-Path $Results "$Platform\soak") -Directory -ErrorAction SilentlyContinue | Where-Object { $_.CreationTime -ge $launchedAt.AddSeconds(-5) } | Sort-Object Name | Select-Object -Last 1
if ($run -and (Test-Path (Join-Path $run.FullName 'report.md'))) {
  Get-Content (Join-Path $run.FullName 'report.md') -Encoding utf8 | Select-Object -First 30 | Out-Host
  Write-Host "report: $(Join-Path $run.FullName 'report.md')"
}
Write-Host "foreground watch: $watchLog"
if ($alert) { Write-Host 'FAILED: a window of the run took the focus' -ForegroundColor Red; exit 3 }
exit $proc.ExitCode
