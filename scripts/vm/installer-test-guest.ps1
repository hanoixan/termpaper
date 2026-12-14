<#
  Runs inside the installer-test VM (scripts/vm/vm.ps1 copies it to C:\itest and runs it over PowerShell
  Direct, as the logged-on test user). Each stage prints PASS/FAIL lines.

    installer-test-guest.ps1 nsis-install   -Setup <setup.exe>      silent per-user install, then checks
    installer-test-guest.ps1 msi-install    -Msi <msi>              quiet per-machine install, then checks
    installer-test-guest.ps1 launch         -Exe <termpaper.exe>    starts it in the desktop; termpaper -W from a new shell
    installer-test-guest.ps1 dt-on          -Exe <termpaper.exe>    default terminal on; a console program opens in Termpaper
    installer-test-guest.ps1 dt-check                               the delegation still names Termpaper and works
    installer-test-guest.ps1 nsis-uninstall                         silent uninstall, then checks
    installer-test-guest.ps1 msi-uninstall  -Msi <msi>              quiet uninstall, then checks
#>
param(
    [Parameter(Mandatory, Position = 0)][string]$Stage,
    [string]$Setup, [string]$Msi, [string]$Exe,
    # The test identity's (build-windows.ps1 -TestIdentity): -Name 'Termpaper Install Test' -Id com.termpaper.installtest
    [string]$Name = 'Termpaper', [string]$Id = 'com.termpaper.app'
)
$ErrorActionPreference = 'Continue'
$script:fail = 0
function Pass($m) { Write-Output "PASS $m" }
function Fail($m) { Write-Output "FAIL $m"; $script:fail++ }
function Check($m, [scriptblock]$b) { try { if (& $b) { Pass $m } else { Fail $m } } catch { Fail "$m ($($_.Exception.Message))" } }
function WaitFor([int]$s, [scriptblock]$b) { $end = (Get-Date).AddSeconds($s); while ((Get-Date) -lt $end) { if (& $b) { return $true }; Start-Sleep -Milliseconds 500 }; $false }

$user = $env:USERNAME
$nsisDir = Join-Path $env:LOCALAPPDATA $Name
$msiDir = "C:\Program Files\$Name"
$log = Join-Path $env:LOCALAPPDATA "$Id\logs\termpaper.log"
function LogText { if (-not (Test-Path $log)) { return '' }; $fs = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite'); $r = New-Object IO.StreamReader($fs); $t = $r.ReadToEnd(); $r.Close(); $t }
$consoleKey = 'HKCU:\Console\%%Startup'

function UserPath { (Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames') }
function MachinePath { (Get-Item 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames') }
function OnPath($path, $dir) { @($path -split ';' | Where-Object { $_.TrimEnd('\') -ieq $dir.TrimEnd('\') }).Count }
# Absent values and the zero GUID both mean "Let Windows decide".
function Delegation {
    $k = Get-ItemProperty $consoleKey -ErrorAction SilentlyContinue
    $n = { param($v) if (-not $v -or $v -eq '{00000000-0000-0000-0000-000000000000}') { 'decide' } else { $v } }
    "$(& $n $k.DelegationConsole)|$(& $n $k.DelegationTerminal)"
}

# Runs a command line in the logged-on desktop (a one-off scheduled task, /IT), as a program started there would.
function InDesktop([string]$cmd) {
    $n = 'tp-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
    # The command in a .cmd file: schtasks /tr does not keep a quoted command line's quotes.
    $file = "C:\itest\$n.cmd"
    Set-Content -Encoding ASCII $file "@echo off`r`n$cmd"
    schtasks /create /tn $n /tr $file /sc once /st 23:59 /it /ru $user /f | Out-Null
    schtasks /run /tn $n | Out-Null
    Start-Sleep -Seconds 2
    schtasks /delete /tn $n /f | Out-Null
}
# Runs an installer as the user would, in the logged-on desktop (elevated with -Elevated, as UAC's Yes
# gives), waits for it and returns its exit code. The installers close only the Termpaper of their own
# session: one run over PowerShell Direct (another session) leaves the desktop's running.
function Install([string]$program, [string]$arguments, [switch]$Elevated) {
    $n = 'tp-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
    $done = "C:\itest\$n.exit"
    Set-Content -Encoding ASCII "C:\itest\$n.cmd" "@echo off`r`nstart `"`" /wait `"$program`" $arguments`r`n(echo %errorlevel%)> $done"
    $rl = if ($Elevated) { 'highest' } else { 'limited' }
    schtasks /create /tn $n /tr "C:\itest\$n.cmd" /sc once /st 23:59 /it /ru $user /rl $rl /f | Out-Null
    schtasks /run /tn $n | Out-Null
    $ok = WaitFor 600 { "$(Get-Content $done -ErrorAction SilentlyContinue)" -match '^\s*-?\d+' }
    schtasks /delete /tn $n /f | Out-Null
    if (-not $ok) { return -1 }
    [int]("$(Get-Content $done)".Trim())
}
function Apps($exe) { @(Get-CimInstance Win32_Process -Filter "Name='termpaper.exe'" | Where-Object { $_.ExecutablePath -ieq $exe }) }

switch ($Stage) {
    'baseline' {
        "delegation before: $(Delegation)"
        "windows terminal: $((Get-AppxPackage Microsoft.WindowsTerminal).Version)"
        "user path: $(UserPath)"
    }
    'nsis-install' {
        if (-not (Test-Path C:\itest\delegation-before.txt)) { Set-Content C:\itest\delegation-before.txt (Delegation) }
        $was = @(Get-Process termpaper -ErrorAction SilentlyContinue | ForEach-Object Id)
        $code = Install $Setup '/S'
        Check "setup /S exits 0 ($code)" { $code -eq 0 }
        Check 'termpaper.exe in %LOCALAPPDATA%\Termpaper' { Test-Path "$nsisDir\termpaper.exe" }
        Check 'termpaper-handoff.dll installed' { Test-Path "$nsisDir\termpaper-handoff.dll" }
        Check 'shells\shells.json installed' { (Get-Item "$nsisDir\shells\shells.json").Length -gt 0 }
        Check 'licenses installed' { Test-Path "$nsisDir\licenses\THIRD_PARTY_LICENSES.md" }
        Check 'Start menu shortcut' { @(Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter 'Termpaper*.lnk').Count -ge 1 }
        Check 'install folder on the user PATH, once' { (OnPath (UserPath) $nsisDir) -eq 1 }
        Check 'user PATH kept its type REG_EXPAND_SZ' { (Get-Item 'HKCU:\Environment').GetValueKind('Path') -eq 'ExpandString' }
        if ($was.Count) { Check 'the running Termpaper was closed and started again (a new process)' { WaitFor 60 { $now = @(Get-Process termpaper -ErrorAction SilentlyContinue | ForEach-Object Id); $now.Count -ge 1 -and -not ($now | Where-Object { $was -contains $_ }) } } }
    }
    'msi-install' {
        if (-not (Test-Path C:\itest\delegation-before.txt)) { Set-Content C:\itest\delegation-before.txt (Delegation) }
        $was = @(Get-Process termpaper -ErrorAction SilentlyContinue | ForEach-Object Id)
        $code = Install msiexec "/i `"$Msi`" /qn /l*v C:\itest\msi-install.log" -Elevated
        Check "msiexec /i /qn exits 0 ($code)" { $code -eq 0 }
        Check 'termpaper.exe in Program Files\Termpaper' { Test-Path "$msiDir\termpaper.exe" }
        Check 'termpaper-handoff.dll installed' { Test-Path "$msiDir\termpaper-handoff.dll" }
        Check 'shells\shells.json installed' { (Get-Item "$msiDir\shells\shells.json").Length -gt 0 }
        Check 'install folder on the system PATH, once' { (OnPath (MachinePath) $msiDir) -eq 1 }
        if ($was.Count) { Check 'the running Termpaper was closed and started again (a new process)' { WaitFor 60 { $now = @(Get-Process termpaper -ErrorAction SilentlyContinue | ForEach-Object Id); $now.Count -ge 1 -and -not ($now | Where-Object { $was -contains $_ }) } } }
        Check 'no in-use program moved aside (Config.Msi)' { -not (Select-String -Path C:\itest\msi-install.log -Pattern 'Config\.Msi\\[0-9a-f]+\.rbf. Must reboot' -Quiet) }
    }
    'launch' {
        $dir = Split-Path $Exe
        Get-ChildItem C:\itest\w-*.txt -ErrorAction SilentlyContinue | Remove-Item
        InDesktop "start `"`" `"$Exe`""
        Check 'Termpaper starts in the desktop' { WaitFor 60 { @(Apps $Exe).Count -ge 1 } }
        Start-Sleep -Seconds 10
        # A new shell, started as Explorer would (its PATH from the registry): `termpaper -W`.
        InDesktop 'termpaper -W "echo ok> C:\itest\w-1.txt"'
        Check 'termpaper -W from a new shell (found on PATH)' { WaitFor 60 { Test-Path C:\itest\w-1.txt } }
        Check 'one Termpaper once the -W waiter ends (the request went to it)' { WaitFor 30 { @(Apps $Exe).Count -eq 1 } }
    }
    'dt-on' {
        $out = & $Exe --default-terminal on 2>&1 | Out-String
        "default-terminal on: $($out.Trim())"
        Check 'delegation set to Termpaper' { (Delegation) -ne (Get-Content C:\itest\delegation-before.txt) }
        Check 'handoff DLL registered for the user' { Test-Path "HKCU:\Software\Classes\CLSID" }
        Set-Content C:\itest\delegation-on.txt (Delegation)
        $n = @(Apps $Exe).Count
        $from = (LogText).Length
        Remove-Item C:\itest\h-ok.txt -ErrorAction SilentlyContinue
        Get-Process WindowsTerminal -ErrorAction SilentlyContinue | Stop-Process -Force
        InDesktop 'start "" cmd.exe /k "echo handoff-test & echo ok> C:\itest\h-ok.txt"'
        $cmd = WaitFor 30 { @(Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -match 'handoff-test' }).Count -ge 1 }
        Start-Sleep -Seconds 8
        $t = LogText
        $failed = $t.Substring([Math]::Min($from, $t.Length)) -match 'a handoff failed'
        Check 'a console program started (cmd /k)' { $cmd }
        Check 'its console works (it ran its command)' { WaitFor 30 { Test-Path C:\itest\h-ok.txt } }
        Check 'it did not open in Windows Terminal' { -not (Get-Process WindowsTerminal -ErrorAction SilentlyContinue) }
        Check 'no handoff failure in the log' { -not $failed }
        Check 'Termpaper still runs' { @(Apps $Exe).Count -ge 1 }
        Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -match 'handoff-test' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    'dt-check' {
        Check 'delegation still Termpaper after the upgrade' { (Delegation) -eq (Get-Content C:\itest\delegation-on.txt) }
    }
    'nsis-uninstall' {
        $code = Install "$nsisDir\uninstall.exe" '/S'
        Check "uninstall /S exits 0 ($code)" { $code -eq 0 }
        Check 'the running Termpaper closed (a holder of its shells may wait a minute)' { WaitFor 30 { @(Get-Process termpaper -ErrorAction SilentlyContinue | Where-Object { $_.Path -notlike '*\holder\*' }).Count -eq 0 } }
        Check 'program removed' { WaitFor 60 { -not (Test-Path "$nsisDir\termpaper.exe") } }
        Check 'install folder off the user PATH' { WaitFor 60 { (OnPath (UserPath) $nsisDir) -eq 0 } }
        Check 'default terminal put back' { WaitFor 60 { (Delegation) -eq (Get-Content C:\itest\delegation-before.txt) } }
        Check 'settings kept' { Test-Path "$env:APPDATA\$Id" }
    }
    'msi-uninstall' {
        $code = Install msiexec "/x `"$Msi`" /qn /l*v C:\itest\msi-uninstall.log" -Elevated
        Check "msiexec /x /qn exits 0 ($code)" { $code -eq 0 }
        Check 'the running Termpaper closed (a holder of its shells may wait a minute)' { WaitFor 30 { @(Get-Process termpaper -ErrorAction SilentlyContinue | Where-Object { $_.Path -notlike '*\holder\*' }).Count -eq 0 } }
        Check 'program removed' { -not (Test-Path "$msiDir\termpaper.exe") }
        Check 'install folder off the system PATH' { (OnPath (MachinePath) $msiDir) -eq 0 }
        Check 'default terminal put back' { (Delegation) -eq (Get-Content C:\itest\delegation-before.txt) }
    }
    default { throw "unknown stage $Stage" }
}
"failed: $script:fail"
