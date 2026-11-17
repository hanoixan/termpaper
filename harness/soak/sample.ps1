# The soak test's sampler on Windows (harness/src-tauri/src/soak/, reference/designs/soak-test.md): one
# sample of the system and of a Termpaper run's processes, as one line of JSON on standard output. Built on
# scripts/repro/sample-procs.ps1: the run is the termpaper.exe of id -RootPid and every process it started
# (WebView2's, OpenConsole, its shells and what they run), found by parent id, each started after its parent
# (an id reused by a later process is not the run's). It only reads: it stops nothing.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File harness\soak\sample.ps1 -RootPid <id> [-Span 10] [-RootStarted <unix s>]
#
# Each process: its name, id, parent, cumulative CPU seconds, CPU over -Span (percent of one core; null
# without one), working set and private bytes (MB), handles and threads. The system: memory (MB) and CPU
# over -Span (percent of all cores: every process's CPU time but the idle one's), and the logical CPUs.
# Without the root process (a crash), `root` is false and the list holds what it started that is left.
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [double]$Span = 0,
  # When the harness started Termpaper (Unix seconds): after a crash, only processes started since are its.
  [long]$RootStarted = 0
)
$ErrorActionPreference = 'Stop'
$props = 'ProcessId', 'ParentProcessId', 'Name', 'CreationDate', 'HandleCount', 'ThreadCount', 'WorkingSetSize', 'PrivatePageCount', 'KernelModeTime', 'UserModeTime', 'CommandLine'

# What a WebView2 process is (its --type: renderer, gpu-process, utility...; none for the browser process),
# so a series names it: the GPU process's memory goes up and down with the windows' textures.
function WebViewKind($p) {
  if ($p.Name -ne 'msedgewebview2.exe') { return $null }
  $line = [string]$p.CommandLine
  if ($line -match '--type=([a-z-]+)') { return $Matches[1] }
  'browser'
}

function Snapshot {
  $at = Get-Date
  $all = @(Get-CimInstance Win32_Process -Property $props)
  @{ at = $at; all = $all }
}

# The run's processes in a snapshot: the root, then each child started after its parent, depth first.
function Run($snap) {
  $byParent = @{}
  foreach ($p in $snap.all) {
    $k = [int]$p.ParentProcessId
    if (-not $byParent.ContainsKey($k)) { $byParent[$k] = New-Object System.Collections.Generic.List[object] }
    $byParent[$k].Add($p)
  }
  $root = $snap.all | Where-Object { [int]$_.ProcessId -eq $RootPid } | Select-Object -First 1
  $out = New-Object System.Collections.Generic.List[object]
  $todo = New-Object System.Collections.Generic.Stack[object]
  if ($root) {
    $todo.Push($root)
  } elseif ($byParent.ContainsKey($RootPid)) {
    # Gone (a crash): what it started is still named by its id as their parent's, and was started since
    # it was (a process left by a long-gone one of the same id is not its).
    $since = [DateTimeOffset]::FromUnixTimeSeconds($RootStarted).UtcDateTime
    foreach ($c in $byParent[$RootPid]) { if ($c.CreationDate.ToUniversalTime() -ge $since) { $todo.Push($c) } }
  }
  $seen = @{}
  while ($todo.Count -gt 0) {
    $p = $todo.Pop()
    $id = [int]$p.ProcessId
    if ($seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    $out.Add($p)
    if ($byParent.ContainsKey($id) -and $id -ne 0) {
      foreach ($c in $byParent[$id]) { if ($c.CreationDate -ge $p.CreationDate) { $todo.Push($c) } }
    }
  }
  $out
}

function CpuSeconds($p) { ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 1e7 }

$first = Snapshot
$second = $null
if ($Span -gt 0) {
  Start-Sleep -Milliseconds ([int]($Span * 1000))
  $second = Snapshot
}
$now = if ($second) { $second } else { $first }
$procs = @(Run $now)
$before = @{}
foreach ($p in $first.all) { $before["$([int]$p.ProcessId)/$($p.CreationDate.Ticks)"] = CpuSeconds $p }
$elapsed = if ($second) { ($second.at - $first.at).TotalSeconds } else { 0 }
$cores = [int](Get-CimInstance Win32_ComputerSystem -Property NumberOfLogicalProcessors).NumberOfLogicalProcessors

$list = foreach ($p in $procs) {
  $cpu = CpuSeconds $p
  $key = "$([int]$p.ProcessId)/$($p.CreationDate.Ticks)"
  $pct = $null
  if ($second -and $before.ContainsKey($key) -and $elapsed -gt 0) { $pct = [math]::Round(($cpu - $before[$key]) / $elapsed * 100, 2) }
  [ordered]@{
    pid = [int]$p.ProcessId
    ppid = [int]$p.ParentProcessId
    name = [string]$p.Name
    cpuS = [math]::Round($cpu, 3)
    cpuPct = $pct
    rssMb = [math]::Round([double]$p.WorkingSetSize / 1MB, 2)
    privateMb = [math]::Round([double]$p.PrivatePageCount / 1MB, 2)
    handles = [int]$p.HandleCount
    threads = [int]$p.ThreadCount
    kind = WebViewKind $p
  }
}

# The system's CPU over the span: what every process but the idle one (id 0) spent, of all the cores' time.
$systemCpu = $null
if ($second -and $elapsed -gt 0 -and $cores -gt 0) {
  $spent = 0.0
  foreach ($p in $second.all) {
    if ([int]$p.ProcessId -eq 0) { continue }
    $key = "$([int]$p.ProcessId)/$($p.CreationDate.Ticks)"
    if ($before.ContainsKey($key)) { $spent += (CpuSeconds $p) - $before[$key] }
  }
  $systemCpu = [math]::Round([math]::Min(100, [math]::Max(0, $spent / ($elapsed * $cores) * 100)), 2)
}
$os = Get-CimInstance Win32_OperatingSystem -Property TotalVisibleMemorySize, FreePhysicalMemory
$sample = [ordered]@{
  sampler = 'windows'
  root = [bool]($now.all | Where-Object { [int]$_.ProcessId -eq $RootPid })
  span = [math]::Round($elapsed, 2)
  system = [ordered]@{
    cores = $cores
    cpuPct = $systemCpu
    memTotalMb = [math]::Round([double]$os.TotalVisibleMemorySize / 1024, 1)
    memAvailableMb = [math]::Round([double]$os.FreePhysicalMemory / 1024, 1)
  }
  procs = @($list)
}
[Console]::Out.WriteLine(($sample | ConvertTo-Json -Compress -Depth 5))
