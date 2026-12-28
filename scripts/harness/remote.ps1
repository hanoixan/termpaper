# The dev harness on another machine, from Windows over SSH: the Linux test machine (native Linux, KDE) or
# the Mac test machine.
#
#   powershell -File scripts\harness\remote.ps1 -Target linux|mac -Action push|build|start|stop|collect [-Check smoke] [-AutoOnly | -Manual <id,id>] [-All] [-AllowFocus] [-Release]
#   powershell -File scripts\harness\remote.ps1 -Target linux|mac -Action start -Plan [-Check smoke|all] [-All]
#   powershell -File scripts\harness\remote.ps1 -Target linux|mac -Action start -Soak [-SoakMinutes 1440] [-SampleMinutes 5]
#                                              [-FirstReportMinutes 60] [-ReportMinutes 60] [-WarmupMinutes 60]
#
#   push     HEAD's commit to a clone kept for the harness alone (~/termpaper-harness, made on the first
#            push), checked out there by force (detached; untracked files such as target folders are kept).
#            Everything the harness writes there stays in that clone: its builds (target-harness) and results.
#            The Linux test machine needs no Node: the pages built here (dist-dev-harness, harness/dist; scripts\harness\build.ps1
#            builds them) are copied with it.
#   build    scripts/harness/build.sh there. It opens no window.
#   start    (refused when the harness built there lacks the no-window fix: its --features)
#            scripts/harness/run.sh --no-build --detach there: the harness and Termpaper open on that machine's
#            desktop. Only once its user has said they are ready. -AutoOnly: run.sh --auto-only, the automatic
#            steps alone, finished by the harness itself, and neither window takes the focus.
#            -AllowFocus: run.sh --allow-focus, the steps marked takesFocus run too (they take the focus from
#            that machine's desktop; otherwise they are not run, neither passed nor failed).
#            -Release: run.sh --release, the steps kept for the release tests run too (restore's dialog-glance).
#            -Manual a,b: run.sh --manual a,b, only those manual steps asked (every automatic one runs, the
#            other manual ones are "not rechecked"); run.sh refuses an id the check has no manual step by,
#            naming them, before anything starts there. run.ps1 -Check <name> -ListManual lists them here.
#            The run takes the regression schedule's steps (run.sh prints its plan, and starts nothing if the
#            check has nothing to run there); -All: run.sh --all, every step. -Plan: run.sh --plan, the
#            regression schedule's plan there (for -Check all, every check list), printed here; no window opens.
#            -Soak: the load and soak test instead (scripts/soak.sh --no-build --detach), with its minutes.
#            A run cut short there (the Mac's Quit & Reopen after the screen recording permission, which opens
#            the harness again with no arguments) is taken up by the harness itself, in the same results folder
#            (docs/development.md, "Dev harness"); start with the same -Check and options takes it up too.
#            The harness is the same program throughout, so a wait for its process still sees the run going.
#   stop     the soak test running there ends early, writing its report (scripts/soak.sh --stop).
#   collect  that machine's harness-results, copied into this repository's harness-results, with each harness
#            clone's reflog there (harness-results\<platform>\reflogs\), which gives the regression schedule
#            the commit of a run whose log does not say it.
#
# Settings, as parameters, else environment variables or test-machines.local (scripts\test-machines.ps1):
#   -LinuxHost  TERMPAPER_LINUX_HOST  the Linux test machine, as ssh takes it (user@host, or a Host entry)
#   -MacHost    TERMPAPER_MAC_HOST    the Mac test machine, as ssh takes it
#   -MacKey     TERMPAPER_MAC_KEY     the SSH key to use for the Mac
#   -Dir                          the clone there, in the home folder (termpaper-harness): another keeps a run
#                                 from one branch clear of another's, as two agents' at once
param(
  [Parameter(Mandatory = $true)][ValidateSet('linux', 'mac')][string]$Target,
  [Parameter(Mandatory = $true)][ValidateSet('push', 'build', 'start', 'stop', 'collect')][string]$Action,
  [string]$Check = 'smoke',
  [string]$LinuxHost = '',
  [string]$MacHost = '',
  [string]$MacKey = '',
  [string]$Dir = 'termpaper-harness',
  [switch]$AutoOnly,
  [string[]]$Manual = @(),
  [switch]$All,
  [switch]$AllowFocus,
  [switch]$Release,
  [switch]$Plan,
  [switch]$Soak,
  [double]$SoakMinutes = 1440,
  [double]$SampleMinutes = 5,
  [double]$FirstReportMinutes = 60,
  [double]$ReportMinutes = 60,
  [double]$WarmupMinutes = 60
)
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'test-machines.ps1')
if (-not $LinuxHost) { $LinuxHost = Get-TestMachine 'TERMPAPER_LINUX_HOST' }
if (-not $MacHost) { $MacHost = Get-TestMachine 'TERMPAPER_MAC_HOST' }
if (-not $MacKey) { $MacKey = Get-TestMachine 'TERMPAPER_MAC_KEY' }
# It goes into a command line run on the other machine: a name, nothing else.
if ($Check -notmatch '^[a-z0-9][a-z0-9-]*$') { throw "-Check '$Check': a check list's name is lower-case letters, digits and -" }
# -Manual a,b arrives as two names, or as one with a comma from powershell -File; ids go into a command
# line run on the other machine: lower-case letters, digits and -, nothing else.
$Manual = @($Manual | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($id in $Manual) { if ($id -notmatch '^[a-z0-9][a-z0-9-]*$') { throw "-Manual '$id': a step's id is lower-case letters, digits and -" } }
if ($Manual.Count -gt 0 -and $AutoOnly) { throw '-Manual asks some manual steps, -AutoOnly none: give one of them' }
if ($Manual.Count -gt 0 -and $Soak) { throw "-Manual is for a check list's run, not -Soak" }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
# It goes into command lines run on the other machine: a plain name in the home folder.
if ($Dir -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "-Dir '$Dir': a folder name in the home folder (letters, digits, . _ -)" }
$dir = $Dir
# Git for Windows' ssh, as git push uses (scripts\ci.ps1 says why).
$gitSsh = Join-Path (Split-Path (Split-Path (Split-Path (git --exec-path)))) 'usr\bin\ssh.exe'
$sshExe = if (Test-Path $gitSsh) { $gitSsh } else { 'ssh' }
$sshOptions = @('-o', 'BatchMode=yes')
if ($Target -eq 'mac') {
  if (-not $MacHost) { throw 'no Mac: give -MacHost user@host, or set TERMPAPER_MAC_HOST (scripts\test-machines.ps1)' }
  $remote = $MacHost
  if ($MacKey) { $sshOptions = @('-i', ($MacKey -replace '\\', '/'), '-o', 'IdentitiesOnly=yes') + $sshOptions }
} else {
  if (-not $LinuxHost) { throw 'no Linux test machine: give -LinuxHost user@host, or set TERMPAPER_LINUX_HOST (scripts\test-machines.ps1)' }
  $remote = $LinuxHost
}
function Remote([string]$command) {
  & $sshExe @sshOptions $remote $command
  if ($LASTEXITCODE -ne 0) { throw "on ${remote}: $command failed ($LASTEXITCODE)" }
}
# A byte stream between two programs: through cmd, as Windows PowerShell's pipe carries text.
$sshLine = (@("`"$sshExe`"") + ($sshOptions | ForEach-Object { "`"$_`"" }) + @($remote)) -join ' '

switch ($Action) {
  'push' {
    $sha = (git -C $repo rev-parse HEAD).Trim()
    Remote "test -d '$dir/.git' || git init -q '$dir'"
    $saved = $env:GIT_SSH_COMMAND
    $env:GIT_SSH_COMMAND = (@("`"$($sshExe -replace '\\', '/')`"") + ($sshOptions | ForEach-Object { "`"$_`"" })) -join ' '
    try {
      git -C $repo push --force "${remote}:$dir" "${sha}:refs/heads/harness"
      if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
    } finally { if ($null -eq $saved) { Remove-Item Env:GIT_SSH_COMMAND } else { $env:GIT_SSH_COMMAND = $saved } }
    Remote "cd '$dir' && git checkout -f -q --detach $sha && test `"`$(git rev-parse HEAD)`" = $sha"
    if ($Target -eq 'linux') {
      foreach ($page in @('dist-dev-harness\index.html', 'harness\dist\index.html')) {
        if (-not (Test-Path (Join-Path $repo $page))) { throw "missing: $page (build with scripts\harness\build.ps1)" }
      }
      cmd /c "tar -C `"$repo`" -cf - dist-dev-harness harness/dist | $sshLine `"tar -C $dir -xf -`""
      if ($LASTEXITCODE -ne 0) { throw 'copying the pages failed' }
    }
    Write-Host "pushed $($sha.Substring(0, 12)) to ${remote}:~/$dir"
  }
  'build' { Remote "bash '$dir/scripts/harness/build.sh'" }
  'stop' {
    $platform = $Target
    Remote "bash '$dir/scripts/soak.sh' --stop --platform $platform"
  }
  'start' {
    $platform = $Target
    # The harness built there has the no-window helpers (its --features; run.sh asks again), else refused.
    $features = (& $sshExe @sshOptions $remote "$dir/target-harness/harness/release/termpaper-harness --features 2>/dev/null </dev/null | grep -qx no-window-helpers && echo ok || echo old" | Out-String).Trim()
    if ($features -ne 'ok') {
      [Console]::Error.WriteLine('this harness was built without the no-window fix (568cb05): push this checkout and rebuild it there (-Action push, then -Action build)')
      exit 1
    }
    # A locked Mac's WebKit draws no frames: the harness's own page and Termpaper's wait on them, and the run
    # hangs (a check's first frame-timed command, then the harness's step loop). Refused rather than left.
    if ($Target -eq 'mac' -and -not $Plan) {
      $locked = (& $sshExe @sshOptions $remote "ioreg -n Root -d1 | grep -q 'CGSSessionScreenIsLocked.=Yes' && echo locked || echo open" | Out-String).Trim()
      if ($locked -eq 'locked') {
        [Console]::Error.WriteLine("${remote}'s screen is locked: a locked Mac draws no frames and the run would hang. Unlock it (Screen Sharing or at the desk), then start again")
        exit 1
      }
    }
    if ($Soak) {
      # Numbers only go into the command line run there.
      $inv = [Globalization.CultureInfo]::InvariantCulture
      $m = @($SoakMinutes, $SampleMinutes, $FirstReportMinutes, $ReportMinutes, $WarmupMinutes) | ForEach-Object { $_.ToString($inv) }
      Remote "bash '$dir/scripts/soak.sh' --no-build --detach --platform $platform --minutes $($m[0]) --sample-minutes $($m[1]) --first-report-minutes $($m[2]) --report-minutes $($m[3]) --warmup-minutes $($m[4])"
      return
    }
    $autoOnlyArg = if ($AutoOnly) { ' --auto-only' } else { '' }
    $manualArg = if ($Manual.Count -gt 0) { " --manual '$($Manual -join ',')'" } else { '' }
    $allArg = if ($All) { ' --all' } else { '' }
    $focusArg = if ($AllowFocus) { ' --allow-focus' } else { '' }
    $releaseArg = if ($Release) { ' --release' } else { '' }
    if ($Plan) {
      Remote "bash '$dir/scripts/harness/run.sh' --no-build --plan --check '$Check' --platform $platform$allArg$focusArg$releaseArg"
      return
    }
    Remote "bash '$dir/scripts/harness/run.sh' --no-build --detach --check '$Check' --platform $platform$autoOnlyArg$manualArg$allArg$focusArg$releaseArg"
  }
  'collect' {
    New-Item -ItemType Directory -Force (Join-Path $repo 'harness-results') | Out-Null
    cmd /c "$sshLine `"tar -C $dir -cf - harness-results`" | tar -C `"$repo`" -xf -"
    if ($LASTEXITCODE -ne 0) { throw 'copying the results failed' }
    # Each harness clone's HEAD over time (its reflog), so the regression schedule knows the commit of a run
    # whose log does not say it: <results>\<platform>\reflogs\<clone>.txt.
    $platform = $Target
    $reflogs = Join-Path $repo "harness-results\$platform\reflogs"
    New-Item -ItemType Directory -Force $reflogs | Out-Null
    # No double quotes in it: Windows PowerShell drops them from a native program's arguments.
    $lines = & $sshExe @sshOptions $remote 'for d in termpaper-harness*; do if [ -d $d/.git ]; then echo clone: $d; git -C $d reflog --date=unix --format=%H%x20%gd; fi; done; true'
    if ($LASTEXITCODE -ne 0) { throw 'reading the clones'' reflogs failed' }
    $name = $null; $text = @{}
    foreach ($line in $lines) {
      if ($line -match '^clone: ([A-Za-z0-9._-]+)$') { $name = $Matches[1]; $text[$name] = New-Object System.Collections.Generic.List[string] }
      elseif ($name) { $text[$name].Add($line) }
    }
    foreach ($n in $text.Keys) { [IO.File]::WriteAllLines((Join-Path $reflogs "$n.txt"), $text[$n]) }
    Write-Host "collected into $(Join-Path $repo 'harness-results') (and $($text.Count) clones' reflogs)"
  }
}
