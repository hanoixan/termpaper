#!/bin/sh
# The open-with check's script (harness/checks/open-with.json): opened with Termpaper as Finder's Open With
# opens it, it runs in a window of its own, in the home folder, by its own path (it is executable).
if [ "$PWD" = "$HOME" ]; then where=home; else where="$PWD"; fi
echo "open-with-script in $where as $(basename "$0")"
sleep 30
