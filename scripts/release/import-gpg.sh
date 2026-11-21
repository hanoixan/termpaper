#!/usr/bin/env bash
# import-gpg.sh - CI: imports the Linux files' GPG key from LINUX_GPG_PRIVATE_KEY (an ASCII-armored secret
# key, a secret) into this runner's keyring, and names it in LINUX_GPG_KEY_ID for the later steps
# (build-linux.sh, build-flatpak.sh). Without the secret it does nothing: the files are not GPG signed.
set -euo pipefail
if [ -z "${LINUX_GPG_PRIVATE_KEY:-}" ]; then
  echo 'No GPG key: the Linux files are not GPG signed'
  exit 0
fi
printf '%s\n' "$LINUX_GPG_PRIVATE_KEY" | gpg --batch --import
id="$(gpg --list-secret-keys --with-colons | awk -F: '/^fpr:/ { print $10; exit }')"
[ -n "$id" ] || { echo 'LINUX_GPG_PRIVATE_KEY holds no secret key' >&2; exit 1; }
echo "LINUX_GPG_KEY_ID=$id" >> "$GITHUB_ENV"
echo "GPG key $id imported"
