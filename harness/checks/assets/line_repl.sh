# command-history.json's program-input steps: a program that reads lines of its own, as a REPL does. What is
# typed to it is its input, never a command of the shell's. `quit` ends it.
while printf 'repl> ' && IFS= read -r l && [ "$l" != quit ]; do
  printf 'got:%s\n' "$l"
done
