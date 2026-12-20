# ssh_live.ps1 start DATA RUN | stop DATA: ssh_live.sh for Windows. The server is WSL's (the remote end of an
# ssh host is bash), started as the WSL user alone; the client key and the config Termpaper reads are here.
param([string]$Cmd, [string]$Data, [string]$Run = '')
$ErrorActionPreference = 'Stop'
$script = (wsl -e wslpath -a (Join-Path $PSScriptRoot 'ssh_live.sh').Replace('\', '/')).Trim()
$wslData = '/tmp/termpaper-ssh-live'
if ($Cmd -eq 'stop') { wsl -e sh $script stop $wslData; exit 0 }
$dir = Join-Path $Data 'sshd'
New-Item -ItemType Directory -Force $dir | Out-Null
$key = Join-Path $dir 'client'
if (-not (Test-Path $key)) { ssh-keygen -q -t ed25519 -N '""' -f $key }
$pub = (wsl -e wslpath -a ($key + '.pub').Replace('\', '/')).Trim()
wsl -e sh $script start $wslData $Run $pub | Out-Null
$user = (wsl -e id -un).Trim()
$config = "# test`nHost tp-closed-$Run *.wild`n  HostName 127.0.0.1`n  Port 1`n  ConnectTimeout 5`n" +
  "Host tp-live-$Run`n  HostName 127.0.0.1`n  Port 22977`n  User $user`n  IdentityFile $key`n  IdentitiesOnly yes`n" +
  "  BatchMode yes`n  StrictHostKeyChecking no`n  UserKnownHostsFile NUL`n  LogLevel ERROR`n"
[IO.File]::WriteAllText((Join-Path $Data 'ssh_config'), $config)
"written-$Run"
