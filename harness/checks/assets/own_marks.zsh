# command-history.json's self-marked-zsh step: sourced into a pane's zsh, which Termpaper's startup files
# gave its own prompt hook, it makes the prompt mark itself (OSC 133) as a theme does: D from a precmd of
# its own, A and B in PS1, C from a preexec. Its marks carry `aid=own`, so a check tells them from
# Termpaper's bare ones.
typeset -g __own_first=1
__own_precmd() {
  local s=$?
  [[ -n $__own_first ]] || builtin printf '\e]133;D;%s;aid=own\a' "$s"
  __own_first=
  return $s
}
__own_preexec() {
  builtin printf '\e]133;C;aid=own\a'
}
precmd_functions=(__own_precmd $precmd_functions)
preexec_functions+=(__own_preexec)
PS1=$'%{\e]133;A;aid=own\a%}own> %{\e]133;B;aid=own\a%}'
