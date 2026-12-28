#!/bin/sh
# ssh_live.sh start DATA RUN [AUTHKEYS] | stop DATA: a real ssh server for the ssh-hosts check, as this user
# alone (no root, nothing of the user's own ~/.ssh read or written): sshd on 127.0.0.1:22977 with its own
# host key, letting in one key made here. start also writes DATA/ssh_config, the config Termpaper reads
# under TERMPAPER_SSH_CONFIG: a closed host (nothing answers its port) and the live one.
# stop also ends the tmux sessions the check's tmux step listed in /tmp/termpaper-ssh-live-sessions.
# AUTHKEYS (Windows, through WSL): the authorized key file to use instead, the config written there.
set -e
cmd=$1; data=$2
dir=$data/sshd
port=22977
if [ "$cmd" = stop ]; then
  [ -f "$dir/pid" ] && kill "$(cat "$dir/pid")" 2>/dev/null || true
  rm -f "$dir/pid"
  # The tmux sessions the check made (its tmux step lists them), wherever it left them.
  if [ -f /tmp/termpaper-ssh-live-sessions ]; then
    while read -r s; do tmux kill-session -t "=$s" 2>/dev/null || true; done < /tmp/termpaper-ssh-live-sessions
    rm -f /tmp/termpaper-ssh-live-sessions
  fi
  echo stopped-ssh
  exit 0
fi
run=$3; keys=${4:-}
mkdir -p "$dir"
[ -f "$dir/pid" ] && kill "$(cat "$dir/pid")" 2>/dev/null || true
[ -f "$dir/host" ] || ssh-keygen -q -t ed25519 -N '' -f "$dir/host"
if [ -z "$keys" ]; then
  [ -f "$dir/client" ] || ssh-keygen -q -t ed25519 -N '' -f "$dir/client"
  keys=$dir/client.pub
fi
cat > "$dir/sshd_config" <<C
Port $port
ListenAddress 127.0.0.1
HostKey $dir/host
PidFile $dir/pid
AuthorizedKeysFile $keys
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
C
/usr/sbin/sshd -f "$dir/sshd_config" -E "$dir/log"
if [ -z "${4:-}" ]; then
  cat > "$data/ssh_config" <<C
# test
Host tp-closed-$run *.wild
  HostName 127.0.0.1
  Port 1
  ConnectTimeout 5
Host tp-live-$run
  HostName 127.0.0.1
  Port $port
  User $(id -un)
  IdentityFile $dir/client
  IdentitiesOnly yes
  BatchMode yes
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
  LogLevel ERROR
C
fi
echo "written-$run"
