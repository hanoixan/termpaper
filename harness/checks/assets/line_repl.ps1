# command-history.json's program-input steps: a program that reads lines of its own, as a REPL does. What is
# typed to it is its input, never a command of the shell's. `quit` ends it.
while ($true) {
  [Console]::Write('repl> ')
  $l = [Console]::ReadLine()
  if ($null -eq $l -or $l -eq 'quit') { break }
  [Console]::WriteLine("got:$l")
}
