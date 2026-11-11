# The dev harness on another machine, from Windows over SSH: perfbox (Linux, KDE) or the Mac.
#
#   powershell -File scripts\harness\remote.ps1 -Target perfbox|mac -Action push|build|start|collect [-Check smoke] [-AutoOnly]
#
#   push     HEAD's commit to a clone kept for the harness alone (~/termpaper-harness, made on the first
#            push), checked out there by force (detached; untracked files such as target folders are kept).
#            Everything the harness writes there stays in that clone: its builds (target-harness) and results.
#            perfbox has no Node: the pages built here (dist-dev-harness, harness/dist; scripts\harness\build.ps1
#            builds them) are copied with it.
#   build    scripts/harness/build.sh there. It opens no window.
#   start    scripts/harness/run.sh --no-build --detach there: the harness and Termpaper open on that machine's
#            desktop. Only once its user has said they are ready. -AutoOnly: run.sh --auto-only, the automatic
#            steps alone, finished by the harness itself, and neither window takes the focus.
#   collect  that machine's harness-results, copied into this repository's harness-results.
#
# Settings, as parameters or environment variables (as scripts\ci.ps1 -Mac takes them):
#   -MacHost  TERMPAPER_MAC_HOST  the Mac, as ssh takes it (user@host)
#   -MacKey   TERMPAPER_MAC_KEY   the SSH key to use for it
#   -PerfboxHost                  perfbox, as ssh takes it (perfbox: its entry in ~/.ssh/config)
param(
  [Parameter(Mandatory = $true)][ValidateSet('perfbox', 'mac')][string]$Target,
  [Parameter(Mandatory = $true)][ValidateSet('push', 'build', 'start', 'collect')][string]$Action,
  [string]$Check = 'smoke',
  [string]$MacHost = $env:TERMPAPER_MAC_HOST,
  [string]$MacKey = $env:TERMPAPER_MAC_KEY,
  [string]$PerfboxHost = 'perfbox',
  [switch]$AutoOnly
)
$ErrorActionPreference = 'Stop'
# It goes into a command line run on the other machine: a name, nothing else.
if ($Check -notmatch '^[a-z0-9][a-z0-9-]*$') { throw "-Check '$Check': a check list's name is lower-case letters, digits and -" }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$dir = 'termpaper-harness'
# Git for Windows' ssh, as git push uses (scripts\ci.ps1 says why).
$gitSsh = Join-Path (Split-Path (Split-Path (Split-Path (git --exec-path)))) 'usr\bin\ssh.exe'
$sshExe = if (Test-Path $gitSsh) { $gitSsh } else { 'ssh' }
$sshOptions = @('-o', 'BatchMode=yes')
if ($Target -eq 'mac') {
  if (-not $MacHost) { throw 'no Mac: give -MacHost user@host, or set TERMPAPER_MAC_HOST' }
  $remote = $MacHost
  if ($MacKey) { $sshOptions = @('-i', ($MacKey -replace '\\', '/'), '-o', 'IdentitiesOnly=yes') + $sshOptions }
} else {
  $remote = $PerfboxHost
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
    if ($Target -eq 'perfbox') {
      foreach ($page in @('dist-dev-harness\index.html', 'harness\dist\index.html')) {
        if (-not (Test-Path (Join-Path $repo $page))) { throw "missing: $page (build with scripts\harness\build.ps1)" }
      }
      cmd /c "tar -C `"$repo`" -cf - dist-dev-harness harness/dist | $sshLine `"tar -C $dir -xf -`""
      if ($LASTEXITCODE -ne 0) { throw 'copying the pages failed' }
    }
    Write-Host "pushed $($sha.Substring(0, 12)) to ${remote}:~/$dir"
  }
  'build' { Remote "bash '$dir/scripts/harness/build.sh'" }
  'start' {
    $platform = if ($Target -eq 'mac') { 'mac' } else { 'perfbox' }
    $autoOnlyArg = if ($AutoOnly) { ' --auto-only' } else { '' }
    Remote "bash '$dir/scripts/harness/run.sh' --no-build --detach --check '$Check' --platform $platform$autoOnlyArg"
  }
  'collect' {
    New-Item -ItemType Directory -Force (Join-Path $repo 'harness-results') | Out-Null
    cmd /c "$sshLine `"tar -C $dir -cf - harness-results`" | tar -C `"$repo`" -xf -"
    if ($LASTEXITCODE -ne 0) { throw 'copying the results failed' }
    Write-Host "collected into $(Join-Path $repo 'harness-results')"
  }
}
