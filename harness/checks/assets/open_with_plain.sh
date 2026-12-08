# The open-with check's script that is not executable (harness/checks/open-with.json): opened with Termpaper,
# it runs by /bin/sh, in a window of its own, in the home folder.
if [ "$PWD" = "$HOME" ]; then where=home; else where="$PWD"; fi
echo "open-with-plain in $where"
sleep 30
