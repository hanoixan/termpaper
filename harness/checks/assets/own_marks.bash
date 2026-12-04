# command-history.json's self-marked step: sourced into a pane's bash, whose PROMPT_COMMAND already has
# Termpaper's own prompt hook, it makes the prompt mark itself (OSC 133) as fish 4 or a Starship-like theme
# does: D from a hook of its own put ahead of the PROMPT_COMMAND, A and B in PS1, C from PS0 (bash 4.4 and
# later) or, in the Mac's bash 3.2, a DEBUG trap of its own (in place of Termpaper's, as bash-preexec's
# would be). Its marks carry `aid=own`, so a check tells them from Termpaper's bare ones.
#
# bash 3.2 puts back the DEBUG trap there was (Termpaper's) when a sourced file or a function that set one
# ends, so the trap is set at the next prompt, by a command of the PROMPT_COMMAND's own (at its top level,
# in neither), as bash-preexec sets its own from the PROMPT_COMMAND.
__own_first=1
__own_precmd() {
  local s=$?
  [ -n "$__own_first" ] || builtin printf '\e]133;D;%s;aid=own\a' "$s"
  __own_first=
  return $s
}
PS1='\[\e]133;A;aid=own\a\]own> \[\e]133;B;aid=own\a\]'
if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
  PS0='\e]133;C;aid=own\a'
  PROMPT_COMMAND="__own_precmd${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
else
  __own_trap='[ -z "${__own_ready-}" ] || { __own_ready=; case "$BASH_COMMAND" in __own_precmd*) ;; *) builtin printf "\e]133;C;aid=own\a" ;; esac; }'
  PROMPT_COMMAND="__own_precmd;[ -z \"\${__own_trap-}\" ] || { builtin trap -- \"\$__own_trap\" DEBUG; __own_trap=; }${PROMPT_COMMAND:+;$PROMPT_COMMAND};__own_ready=1"
fi
