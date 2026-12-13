# test-machines.ps1 - The test machines' SSH names, for the scripts that reach them (scripts\ci.ps1 -Mac,
# scripts\harness\remote.ps1). Dot-sourced: . (Join-Path $PSScriptRoot 'test-machines.ps1')
#
# Each setting is an environment variable, or else a line NAME=value in test-machines.local at the top of
# the repository (git-ignored: each developer's own), with # for a comment:
#
#   TERMPAPER_LINUX_HOST=user@linux-host   the Linux test machine (native Linux on a KDE or GNOME desktop)
#   TERMPAPER_MAC_HOST=user@mac-host       the Mac test machine (Apple silicon)
#   TERMPAPER_MAC_KEY=C:\path\to\key       the SSH key for the Mac (by default ssh's own choice)
#
# Each value as ssh takes it: user@host, or a Host entry of ~/.ssh/config.

function Get-TestMachine([string]$name) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if ($value) { return $value }
  $file = Join-Path (Split-Path -Parent $PSScriptRoot) 'test-machines.local'
  if (-not (Test-Path -LiteralPath $file)) { return '' }
  foreach ($line in [IO.File]::ReadAllLines($file)) {
    $line = $line.Trim()
    if (-not $line -or $line.StartsWith('#')) { continue }
    $at = $line.IndexOf('=')
    if ($at -gt 0 -and $line.Substring(0, $at).Trim() -eq $name) { return $line.Substring($at + 1).Trim() }
  }
  return ''
}
