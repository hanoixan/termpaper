# Runs a Termpaper self-test suite (--self-test canvas | render | app) under a foreground-window watch.
#
# The run gets a new scratch profile (settings, sessions, the log and the WebView2 data), so it never
# reads or writes the user's own. The watch polls the foreground window every 100 ms, from 2 s before
# the launch to 3 s after the exit: if a window of the run's process ever becomes the foreground window,
# it says so and stops that process (by its PID; nothing else is ever stopped). After the run it reports
# any file under the user's own Termpaper folders that changed meanwhile, and any process the run left.
#
#   powershell -File scripts\self-test.ps1 -Suite app -Exe <termpaper.exe>
#
# Exit status: the run's (0 passed, 1 failed, 2 no report), or 3 when the watch stopped it, or 4 on a timeout.
param(
  [ValidateSet('canvas', 'render', 'app')][string]$Suite = 'app',
  [Parameter(Mandatory = $true)][string]$Exe,
  # The scratch folder: the profile, report and watch log go under it. A new one under %TEMP% by default.
  [string]$Scratch = (Join-Path $env:TEMP ("termpaper-selftest-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))),
  [int]$TimeoutSec = 1200,
  [string]$Shell = 'C:\Windows\System32\cmd.exe',
  # The scenes to run, comma-separated (all by default); a name with a leading minus is left out
  # ("-audioUnlock,-edgeSplit" runs all but those two).
  [string]$Scenes = '',
  # The app suite's screenshot folder (uiSnapshots): baseline\ is compared against, current\ and diff\
  # get the run's. None by default: the scene is skipped.
  [string]$Snapshots = '',
  # Take the baselines missing from -Snapshots (a missing one fails the scene otherwise).
  [switch]$UpdateSnapshots,
  # The run's window frame (Settings > Window frame), written to the profile's settings before the start,
  # where the app reads it: the system's for the scenes that check it (windowFrame, uiSnapshots with
  # system-* baselines, noBrowserSurface); every other scene runs in Termpaper's, this script's default (the
  # app's own is the system's, so it is written either way).
  [ValidateSet('termpaper', 'system')][string]$WindowFrame = 'termpaper',
  # Keep the scratch profile after a run that passed too (its termpaper.log, for a look).
  [switch]$KeepProfile
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force $Scratch | Out-Null
$profileDir = Join-Path $Scratch 'profile'
$report = Join-Path $Scratch "report-$Suite.json"
$watchLog = Join-Path $Scratch "foreground-$Suite.txt"

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TermpaperFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
'@

$script:last = ''
$script:polls = 0
$script:alerts = 0
$script:runPids = @()
function Write-Watch([string]$line) { "$(Get-Date -Format HH:mm:ss.fff) $line" | Out-File -Append -Encoding utf8 $watchLog }
function Poll([int]$runPid) {
  $h = [TermpaperFg]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 256
  [void][TermpaperFg]::GetWindowText($h, $sb, 256)
  $p = [uint32]0
  [void][TermpaperFg]::GetWindowThreadProcessId($h, [ref]$p)
  $script:polls++
  $key = "$h/$p"
  if ($key -ne $script:last) {
    Write-Watch "foreground hwnd=$h pid=$p title=$($sb.ToString())"
    $script:last = $key
  }
  # The run's own windows, and those of the processes it started (WebView2's, its shells').
  if ($runPid -and ($p -eq $runPid -or $script:runPids -contains [int]$p)) {
    $script:alerts++
    Write-Watch "ALERT a window of the run is the foreground window: hwnd=$h pid=$p title=$($sb.ToString())"
    return $true
  }
  return $false
}

# The user's own Termpaper folders, to show the run changed nothing there.
$userDirs = @("$env:APPDATA\com.termpaper.app", "$env:LOCALAPPDATA\com.termpaper.app") | Where-Object { Test-Path $_ }
function Snapshot { $userDirs | ForEach-Object { Get-ChildItem $_ -Recurse -File -Force -ErrorAction SilentlyContinue } | ForEach-Object { "$($_.FullName)|$($_.LastWriteTimeUtc.Ticks)|$($_.Length)" } }
$before = @(Snapshot)
$userApps = @(Get-Process termpaper -ErrorAction SilentlyContinue | Where-Object { $_.Path -ne (Resolve-Path $Exe).Path } | ForEach-Object { $_.Id })

"start $(Get-Date -Format o) suite=$Suite exe=$Exe profile=$profileDir" | Out-File -Encoding utf8 $watchLog
for ($i = 0; $i -lt 20; $i++) { [void](Poll 0); Start-Sleep -Milliseconds 100 }

# The run's frame, set either way in the profile's settings (a -Scratch kept from a run in the other frame
# keeps its settings): the rest of a settings.json already there is kept.
$dataDir = Join-Path $profileDir 'data'
$settingsFile = Join-Path $dataDir 'settings.json'
$settings = [ordered]@{}
if (Test-Path $settingsFile) {
  try {
    $read = Get-Content -Raw $settingsFile | ConvertFrom-Json
    foreach ($p in $read.PSObject.Properties) { $settings[$p.Name] = $p.Value }
  } catch {
    Write-Warning "the profile's settings.json is not JSON: it is replaced"
  }
}
$settings['windowFrame'] = $WindowFrame
# Scenes wait on info lines (a page reloaded after its crash), which a release build writes only when asked:
# Settings' detailed log, read from the profile's settings.json at the start (applog.rs).
$settings['detailedLog'] = $true
New-Item -ItemType Directory -Force $dataDir | Out-Null
[IO.File]::WriteAllText($settingsFile, ($settings | ConvertTo-Json -Depth 20))
$env:TERMPAPER_SELFTEST_WINDOW_FRAME = $WindowFrame
$env:PYTHONPATH = Join-Path $repo 'clients\python\src'
# The app suite's shells find the examples here (they start in the home folder).
$env:TERMPAPER_SELFTEST_ROOT = $repo
# The app suite's spawnW scene runs this exe as `termpaper -W` from a pane.
$env:TERMPAPER_SELFTEST_EXE = (Resolve-Path $Exe).Path
$env:TERMPAPER_SELFTEST_SCENES = $Scenes
# A relative folder is PowerShell's location's (not the process's current directory, which Set-Location leaves).
$env:TERMPAPER_SELFTEST_SNAPSHOTS = if ($Snapshots) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Snapshots) } else { '' }
$env:TERMPAPER_SELFTEST_SNAPSHOTS_WRITE = if ($UpdateSnapshots) { '1' } else { '' }
$argList = @('--self-test', $Suite, '--profile', "`"$profileDir`"", '--report', "`"$report`"", '--shell', "`"$Shell`"")
function Descendants([int]$id) {
  # Started after the launch: a process whose parent id merely matches a reused one is not the run's.
  foreach ($c in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" -ErrorAction SilentlyContinue | Where-Object { $_.CreationDate -ge $launchedAt })) { $c; Descendants $c.ProcessId }
}
$launchedAt = Get-Date
$proc = Start-Process -FilePath $Exe -ArgumentList $argList -WorkingDirectory $repo -PassThru
Write-Watch "launched pid=$($proc.Id)"
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$stopped = ''
$polled = 0
while (-not $proc.HasExited) {
  # Every 2 s: the processes the run has started (WebView2's browser and renderers, shells, programs).
  if ($polled++ % 20 -eq 0) { $script:runPids = @(Descendants $proc.Id | ForEach-Object { [int]$_.ProcessId }) }
  if (Poll $proc.Id) { Stop-Process -Id $proc.Id -Force; $stopped = 'foreground'; break }
  if ((Get-Date) -gt $deadline) { Stop-Process -Id $proc.Id -Force; $stopped = 'timeout'; break }
  Start-Sleep -Milliseconds 100
}
$proc.WaitForExit(10000) | Out-Null
$code = $proc.ExitCode
Write-Watch "exited code=$code stopped=$stopped"
for ($i = 0; $i -lt 30; $i++) { [void](Poll 0); Start-Sleep -Milliseconds 100 }

# Processes the run started that outlived it (its shells and their programs), stopped by PID.
$left = @(Descendants $proc.Id)
foreach ($p in $left) {
  Write-Watch "LEFT pid=$($p.ProcessId) $($p.Name): stopped"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
$changed = @(Compare-Object $before @(Snapshot) | Where-Object { $_.SideIndicator -eq '=>' } | ForEach-Object { ($_.InputObject -split '\|')[0] })
Write-Watch "end polls=$($script:polls) alerts=$($script:alerts) leftover=$($left.Count) userFilesChanged=$($changed.Count) userTermpaperRunning=$($userApps.Count)"
foreach ($f in $changed) { Write-Watch "USER FILE CHANGED $f" }
# The scratch profile goes after a run that passed (its WebView2 processes may hold files a moment); it
# stays, for a look, after one that did not.
$passed = ($code -eq 0) -and -not $stopped -and ($script:alerts -eq 0)
$resolvedProfile = if (Test-Path $profileDir) { (Resolve-Path $profileDir).Path } else { '' }
$resolvedScratch = (Resolve-Path $Scratch).Path
if ($passed -and -not $KeepProfile -and $resolvedProfile -and $resolvedProfile.StartsWith($resolvedScratch) -and $resolvedProfile -ne $resolvedScratch) {
  for ($i = 0; $i -lt 20 -and (Test-Path $resolvedProfile); $i++) {
    Remove-Item -LiteralPath $resolvedProfile -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $resolvedProfile) { Start-Sleep -Milliseconds 500 }
  }
  Write-Watch "profile removed: $(-not (Test-Path $resolvedProfile))"
} elseif ($resolvedProfile) {
  Write-Watch "profile kept: $resolvedProfile"
}
Get-Content $watchLog | Select-Object -Last 12
if (Test-Path $report) { "report: $report" }
if (-not $passed -and $resolvedProfile) { "profile kept: $resolvedProfile" }
if ($stopped -eq 'foreground') { exit 3 }
if ($stopped -eq 'timeout') { exit 4 }
exit $code
