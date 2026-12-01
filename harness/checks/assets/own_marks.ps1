# command-history.json's self-marked step: a PowerShell whose prompt marks itself (OSC 133), as oh-my-posh's or
# Windows Terminal's shell integration does, started as Termpaper starts one: this file in the profile's
# place, then Termpaper's own prompt hook, the very one the pane's shell (this one's parent) was given
# (-EncodedCommand). Its marks carry `aid=own`, so a check tells them from Termpaper's bare ones: the prompt
# gives D (after a command), A and B; the Enter key gives C. Nothing is installed or changed outside this
# process.
$global:__ownFirst = $true
function global:prompt {
  $ok = $?
  $e = [char]27
  $b = [char]7
  $d = if ($global:__ownFirst) { '' } else { "$e]133;D;$(if ($ok) { 0 } else { 1 });aid=own$b" }
  $global:__ownFirst = $false
  "$d$e]133;A;aid=own${b}own> $e]133;B;aid=own$b"
}
Set-PSReadLineKeyHandler -Key Enter -ScriptBlock {
  [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
  [Console]::Write("$([char]27)]133;C;aid=own$([char]7)")
}
$parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
$line = (Get-CimInstance Win32_Process -Filter "ProcessId=$parent").CommandLine
if ($line -notmatch '-EncodedCommand\s+(\S+)') { throw "The pane's shell was given no prompt hook of Termpaper's: $line" }
Invoke-Expression ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1])))
