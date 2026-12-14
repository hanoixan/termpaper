<#
.SYNOPSIS
  The installer-test virtual machine: a fresh Windows 11 in Hyper-V, made unattended, kept at a clean
  checkpoint, and driven from the host without ever showing a window (no Virtual Machine Connection).

.DESCRIPTION
  Needs Hyper-V on and the user in "Hyper-V Administrators" (no elevation otherwise). The VM has no network
  adapter: what it runs is copied in through PowerShell Direct.

    vm.ps1 create  -Iso C:\...\Windows11.iso    makes the VM, installs Windows, takes the 'clean' checkpoint
    vm.ps1 restore                               back to 'clean', running (its desktop logged on)
    vm.ps1 copy    -Path a.exe,b.msi             copies files into C:\itest in the VM
    vm.ps1 exec    -Command '<PowerShell>'       runs PowerShell in the VM (as the test user, elevated), prints its output
    vm.ps1 desktop -Command '<command line>'     starts a program in the VM's logged-on desktop (scheduled task, /IT)
    vm.ps1 shot    -Out shot.png                 saves a picture of the VM's screen
    vm.ps1 stop | remove

  The account is a throwaway local administrator of a VM with no network: its name and password are fixed
  here, not secrets. scripts/vm/autounattend.xml is the answer file.
#>
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('create', 'restore', 'copy', 'exec', 'desktop', 'shot', 'stop', 'remove')]
    [string]$Action,
    [string]$Name = 'TermpaperInstallTest',
    [string]$Root = 'D:\Hyper-V\TermpaperInstallTest',
    [string]$Iso,
    [int]$ImageIndex = 6,
    [string[]]$Path,
    [string]$Command,
    [string]$Out,
    [int]$TimeoutMinutes = 90
)
$ErrorActionPreference = 'Stop'

$User = 'tp'
$Password = 'termpaper-itest'
$Checkpoint = 'clean'

function Get-Cred {
    New-Object System.Management.Automation.PSCredential("$User", (ConvertTo-SecureString $Password -AsPlainText -Force))
}

function Wait-Guest([int]$Minutes) {
    $deadline = (Get-Date).AddMinutes($Minutes)
    while ((Get-Date) -lt $deadline) {
        try {
            $ok = Invoke-Command -VMName $Name -Credential (Get-Cred) -ErrorAction Stop -ScriptBlock {
                Test-Path 'C:\Users\Public\tp-ready.txt'
            }
            if ($ok) { return }
        } catch { }
        Start-Sleep -Seconds 20
    }
    throw "the VM was not ready within $Minutes minutes"
}

# An ISO holding one file at its root (the answer file), made with Windows' own IMAPI2 (no ADK, no elevation).
function New-AnswerIso([string]$File, [string]$IsoPath) {
    if (-not ('TpIsoWriter' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class TpIsoWriter {
    public static void Write(object stream, string path) {
        IStream s = (IStream)stream;
        using (FileStream f = File.Create(path)) {
            byte[] buf = new byte[65536];
            IntPtr read = Marshal.AllocHGlobal(4);
            try {
                while (true) {
                    s.Read(buf, buf.Length, read);
                    int n = Marshal.ReadInt32(read);
                    if (n <= 0) break;
                    f.Write(buf, 0, n);
                }
            } finally { Marshal.FreeHGlobal(read); }
        }
    }
}
'@
    }
    $fs = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
    $fs.FileSystemsToCreate = 3   # ISO 9660 + Joliet
    $fs.VolumeName = 'ANSWER'
    $fs.Root.AddTree((Split-Path $File), $false)
    [TpIsoWriter]::Write($fs.CreateResultImage().ImageStream, $IsoPath)
}

# Presses Enter in the VM a while (the DVD's "Press any key to boot from CD or DVD"), through its keyboard.
function Send-BootKeys {
    $vm = Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_ComputerSystem -Filter "ElementName='$Name'"
    $kb = Get-CimAssociatedInstance -InputObject $vm -ResultClassName Msvm_Keyboard
    for ($i = 0; $i -lt 10; $i++) {
        Invoke-CimMethod -InputObject $kb -MethodName TypeKey -Arguments @{ keyCode = [uint32]0x0D } | Out-Null
        Start-Sleep -Milliseconds 500
    }
}

switch ($Action) {
    'create' {
        if (-not $Iso -or -not (Test-Path $Iso)) { throw 'give -Iso, the Windows 11 ISO' }
        if (Get-VM -Name $Name -ErrorAction SilentlyContinue) { throw "a VM named $Name exists: vm.ps1 remove first" }
        New-Item -ItemType Directory -Force (Join-Path $Root 'answer') | Out-Null
        $answer = Join-Path $Root 'answer\autounattend.xml'
        (Get-Content -Raw (Join-Path $PSScriptRoot 'autounattend.xml')).
            Replace('@USER@', $User).Replace('@PASSWORD@', $Password).Replace('@IMAGE_INDEX@', "$ImageIndex") |
            Set-Content -Encoding UTF8 $answer
        $answerIso = Join-Path $Root 'answer.iso'
        New-AnswerIso $answer $answerIso

        $vm = New-VM -Name $Name -Generation 2 -MemoryStartupBytes 4GB -Path $Root `
            -NewVHDPath (Join-Path $Root "$Name.vhdx") -NewVHDSizeBytes 64GB
        Set-VM -VM $vm -ProcessorCount 2 -StaticMemory -CheckpointType Standard -AutomaticCheckpointsEnabled $false `
            -AutomaticStartAction Nothing -AutomaticStopAction ShutDown
        Get-VMNetworkAdapter -VM $vm | Remove-VMNetworkAdapter
        Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows
        Set-VMKeyProtector -VM $vm -NewLocalKeyProtector
        Enable-VMTPM -VM $vm
        Enable-VMIntegrationService -VM $vm -Name 'Guest Service Interface'
        $dvd = Add-VMDvdDrive -VM $vm -Path $Iso -Passthru
        Add-VMDvdDrive -VM $vm -Path $answerIso
        Set-VMFirmware -VM $vm -FirstBootDevice $dvd

        Start-VM -VM $vm
        Send-BootKeys
        Write-Host "Installing Windows in $Name (up to $TimeoutMinutes minutes)..."
        Wait-Guest $TimeoutMinutes
        Get-VMDvdDrive -VM $vm | Remove-VMDvdDrive
        Invoke-Command -VMName $Name -Credential (Get-Cred) -ScriptBlock {
            New-Item -ItemType Directory -Force C:\itest | Out-Null
            [Environment]::OSVersion.Version.ToString()
        } | ForEach-Object { Write-Host "Windows $_ installed" }
        Checkpoint-VM -VM $vm -SnapshotName $Checkpoint
        Write-Host "Checkpoint '$Checkpoint' taken"
    }
    'restore' {
        Restore-VMSnapshot -VMName $Name -Name $Checkpoint -Confirm:$false
        if ((Get-VM -Name $Name).State -ne 'Running') { Start-VM -Name $Name }
        Wait-Guest 10
    }
    'copy' {
        $s = New-PSSession -VMName $Name -Credential (Get-Cred)
        try {
            Invoke-Command -Session $s { New-Item -ItemType Directory -Force C:\itest | Out-Null }
            foreach ($p in $Path) { Copy-Item -ToSession $s -Path $p -Destination C:\itest\ -Force }
        } finally { Remove-PSSession $s }
    }
    'exec' {
        $block = [scriptblock]::Create("Set-ExecutionPolicy -Scope Process Bypass -Force`n" + $Command)
        Invoke-Command -VMName $Name -Credential (Get-Cred) -ScriptBlock $block
    }
    'desktop' {
        # A task that runs once, now, in the logged-on desktop (/IT), as the test user.
        $script = {
            param($cmd, $user)
            $n = 'tp-desktop-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
            schtasks /create /tn $n /tr $cmd /sc once /st 23:59 /it /ru $user /rl highest /f | Out-Null
            schtasks /run /tn $n | Out-Null
            Start-Sleep -Seconds 2
            schtasks /delete /tn $n /f | Out-Null
        }
        Invoke-Command -VMName $Name -Credential (Get-Cred) -ScriptBlock $script -ArgumentList $Command, $User
    }
    'shot' {
        if (-not $Out) { throw 'give -Out, the picture to write' }
        $vm = Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_ComputerSystem -Filter "ElementName='$Name'"
        $svc = Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_VirtualSystemManagementService
        $head = Get-CimAssociatedInstance -InputObject $vm -ResultClassName Msvm_VideoHead | Select-Object -First 1
        $w = [int]$head.CurrentHorizontalResolution; $h = [int]$head.CurrentVerticalResolution
        if ($w -le 0 -or $h -le 0) { $w = 1024; $h = 768 }
        $settings = Get-CimAssociatedInstance -InputObject $vm -ResultClassName Msvm_VirtualSystemSettingData |
            Where-Object { $_.VirtualSystemType -eq 'Microsoft:Hyper-V:System:Realized' }
        $r = Invoke-CimMethod -InputObject $svc -MethodName GetVirtualSystemThumbnailImage `
            -Arguments @{ TargetSystem = $settings; WidthPixels = [uint16]$w; HeightPixels = [uint16]$h }
        Add-Type -AssemblyName System.Drawing
        $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format16bppRgb565)
        $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
        $data = $bmp.LockBits($rect, 'WriteOnly', $bmp.PixelFormat)
        # Row by row: the bitmap's rows may be padded (Stride); the image's are w * 2 bytes.
        $bytes = [byte[]]$r.ImageData
        $row = $w * 2
        $rows = [Math]::Min($h, [Math]::Floor($bytes.Length / $row))
        for ($y = 0; $y -lt $rows; $y++) {
            [System.Runtime.InteropServices.Marshal]::Copy($bytes, $y * $row,
                [IntPtr]($data.Scan0.ToInt64() + $y * $data.Stride), $row)
        }
        $bmp.UnlockBits($data)
        $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
    }
    'stop' { Stop-VM -Name $Name -Force }
    'remove' {
        if (Get-VM -Name $Name -ErrorAction SilentlyContinue) {
            Stop-VM -Name $Name -TurnOff -Force -ErrorAction SilentlyContinue
            Remove-VM -Name $Name -Force
        }
        if ((Test-Path $Root) -and (Get-ChildItem $Root -Force | Select-Object -First 1)) {
            Remove-Item -Recurse -Force $Root
        }
    }
}
