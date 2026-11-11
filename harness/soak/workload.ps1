# The soak test's workload in Windows PowerShell (reference/designs/soak-test.md), the same mix as
# workload.sh: -Lines lines with colours (16, 256 and 24-bit), wide characters (CJK, Hangul, an emoji) and
# every tenth one long enough to wrap; a file of 300 lines for the full-screen program (-File); then a
# question the harness answers by typing. Each step says so with a marker naming -Tag, which the harness
# waits for.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File harness\soak\workload.ps1 -Tag w1-c3 -Lines 2000 -File <path>
param(
  [Parameter(Mandatory = $true)][string]$Tag,
  [int]$Lines = 2000,
  [Parameter(Mandatory = $true)][string]$File
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$e = [char]27
$wide = [string]::Concat([char]0x6F22, [char]0x5B57, ' ', [char]0x304B, [char]0x306A, ' ', [char]0xD55C, [char]0xAE00, ' ', [char]0xD83D, [char]0xDE42, ' ', [char]0x2713)
$long = ('wrap-' * 90)
[Console]::Out.WriteLine("soak-start-$Tag")
$sb = New-Object System.Text.StringBuilder
for ($i = 1; $i -le $Lines; $i++) {
  $colour = switch ($i % 3) { 0 { "$e[3$($i % 7 + 1)m" } 1 { "$e[38;5;$($i % 256)m" } default { "$e[38;2;$($i % 256);$((3 * $i) % 256);$((7 * $i) % 256)m" } }
  $style = if ($i % 4 -eq 0) { "$e[1m" } elseif ($i % 4 -eq 1) { "$e[4m" } else { '' }
  [void]$sb.Append("$colour$style" + "soak $Tag line $i $wide$e[0m")
  if ($i % 10 -eq 0) { [void]$sb.Append(" $long$i") }
  [void]$sb.Append("`n")
  if ($i % 200 -eq 0) { [Console]::Out.Write($sb.ToString()); [void]$sb.Clear() }
}
[Console]::Out.Write($sb.ToString())
$text = New-Object System.Text.StringBuilder
for ($i = 1; $i -le 300; $i++) { [void]$text.Append("soak-file-$Tag line $i $wide`n") }
[void]$text.Append("soak-file-end-$Tag`n")
[IO.File]::WriteAllText($File, $text.ToString(), [Text.UTF8Encoding]::new($false))
$typed = Read-Host "soak-type-$Tag"
[Console]::Out.WriteLine("soak-done-$Tag typed=$typed")
