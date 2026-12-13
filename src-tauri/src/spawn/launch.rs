//! How a `-w`/`-W` pane runs its command: in the caller's kind of shell, in the caller's folder and
//! environment, as if typed at that shell's prompt, the shell then ending with the command's status.
//!
//! bash and zsh (Linux, macOS) start interactive, reading the user's own startup files, with a hook
//! of Termpaper's (`BASH_RC`, `ZSH_ENV` and `ZSH_RC`, written to the channel's private folder): at
//! the first prompt the command runs as if typed there, under the shell's job control, so Ctrl+C,
//! Ctrl+Z, `fg`, `bg` and `jobs` work as they do at that prompt. When the command ends the shell
//! exits with its status; stopped (Ctrl+Z), the shell stays, and exits at the first prompt after
//! that job has ended, with the job's status. bash runs the command from `PROMPT_COMMAND`; zsh,
//! which would suspend a whole hook function with the job, types it into its line editor at the
//! first prompt (`zle-line-init`) and accepts it. The command is given in `TERMPAPER_RUN`, never on
//! a command line, and unset before it runs. Every pane's zsh, a plain one's too, starts with
//! `ZSH_ENV` (`zsh_startup`), which gives it its folder report.
//!
//! cmd.exe runs it with `/s /c` as typed, `%VARIABLES%` and all; a line with a `"` in it comes from
//! `TERMPAPER_RUN` (`/c %TERMPAPER_RUN%`), as the pseudo console's quoting of arguments would turn
//! its quotes into `\"`, which cmd does not read back (its own variables, then, are not expanded
//! again: the caller's shell has done that). PowerShell
//! with `-EncodedCommand` (its profile loaded), and any other shell with `-c`: those panes have no
//! job control of the shell's, the command being the shell's whole run. With no command, the pane
//! is the shell alone, as any pane's.

use crate::spawn::protocol::Request;
use portable_pty::CommandBuilder;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellKind {
    Bash,
    Zsh,
    Fish,
    /// sh, dash, ksh and the rest: `-c`, and POSIX quoting.
    Posix,
    Cmd,
    PowerShell,
}

/// A shell's kind, by its file name (a path in either platform's form).
pub fn kind_of(shell: &str) -> ShellKind {
    let name = shell
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(shell)
        .to_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    match name {
        "bash" => ShellKind::Bash,
        "zsh" => ShellKind::Zsh,
        "fish" => ShellKind::Fish,
        "cmd" => ShellKind::Cmd,
        "powershell" | "pwsh" => ShellKind::PowerShell,
        _ => ShellKind::Posix,
    }
}

/// `word` as `kind` reads it back as one word: as it is when it has nothing the shell would take
/// apart (so an alias in first place still works), quoted otherwise.
pub fn quote_word(kind: ShellKind, word: &str) -> String {
    let plain = |extra: &str| {
        !word.is_empty()
            && word
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_-./:@%+=".contains(c) || extra.contains(c))
    };
    match kind {
        ShellKind::Bash | ShellKind::Zsh | ShellKind::Posix => {
            // A leading = is zsh's EQUALS expansion, a leading % a job.
            if plain(",") && !word.starts_with(['=', '%']) {
                word.to_string()
            } else {
                format!("'{}'", word.replace('\'', r"'\''"))
            }
        }
        ShellKind::Fish => {
            if plain(",") {
                word.to_string()
            } else {
                format!("'{}'", word.replace('\\', r"\\").replace('\'', r"\'"))
            }
        }
        ShellKind::Cmd => {
            if !word.is_empty() && !word.chars().any(|c| " \t&|<>^\"()%!,;=".contains(c)) {
                word.to_string()
            } else {
                format!("\"{}\"", word.replace('"', "\"\""))
            }
        }
        ShellKind::PowerShell => {
            if plain("\\") && !word.starts_with(['-', '@', '%']) {
                word.to_string()
            } else {
                format!("'{}'", word.replace('\'', "''"))
            }
        }
    }
}

/// The command line `words` make for `kind`: one word is a command line already, taken as it is
/// (`termpaper -w 'make | less'`); several are each quoted (`termpaper -w ls "a b"`). None for none.
pub fn command_line(kind: ShellKind, words: &[String]) -> Option<String> {
    match words {
        [] => None,
        [line] => Some(line.clone()),
        _ => {
            let mut quoted: Vec<String> = words.iter().map(|w| quote_word(kind, w)).collect();
            // A quoted first word is a string to PowerShell, not a command: & runs it.
            if kind == ShellKind::PowerShell && quoted[0].starts_with('\'') {
                quoted.insert(0, "&".into());
            }
            Some(quoted.join(" "))
        }
    }
}

/// bash's startup file for a `-w`/`-W` pane (see the module's comment).
pub const BASH_RC: &str = r#"# Termpaper: the shell of a `termpaper -w` / `-W` pane. It starts as an interactive bash does
# (~/.bashrc), runs the command at its first prompt as if typed there, and exits with its status once
# it has ended. Stopped (Ctrl+Z), the shell stays, the command a job like any other (fg, bg); it exits
# at the first prompt after that job has ended, with the job's status.
# The system's bashrc first, as bash reads it for an interactive shell (Debian's compiled-in one;
# macOS's, which its bash reads through /etc/profile).
if [ -f /etc/bash.bashrc ]; then
  . /etc/bash.bashrc
else
  case $OSTYPE in darwin*) if [ -f /etc/bashrc ]; then . /etc/bashrc; fi ;; esac
fi
if [ -f ~/.bashrc ]; then . ~/.bashrc; fi
__termpaper_run=$TERMPAPER_RUN
__termpaper_state=pending
__termpaper_pid=
__termpaper_status=
unset TERMPAPER_RUN
# The stopped job's status once it has ended, taken before bash forgets it (wait knows a background
# job only until bash has reported it): on every SIGCHLD, and at the prompt.
__termpaper_reap() {
  if [ -n "$__termpaper_pid" ] && [ -z "$__termpaper_status" ]; then
    case " $(jobs -rp) $(jobs -sp) " in
      *" $__termpaper_pid "*) ;;
      *) wait "$__termpaper_pid" 2>/dev/null; __termpaper_status=$? ;;
    esac
  fi
}
__termpaper_prompt() {
  local s=$?
  case $__termpaper_state in
    pending)
      __termpaper_state=running
      history -s "$__termpaper_run"
      eval "$__termpaper_run"
      s=$?
      ;;
    running)
      # Interrupted in the shell itself (Ctrl+C in a loop): it has ended.
      ;;
    stopped)
      __termpaper_reap
      [ -n "$__termpaper_status" ] || return $s
      # 127: no such job any more, fg having waited for it: its status is fg's.
      [ "$__termpaper_status" = 127 ] || s=$__termpaper_status
      exit $s 2>/dev/null
      return $s
      ;;
    *)
      return $s
      ;;
  esac
  __termpaper_pid=$(jobs -sp)
  if [ -z "$__termpaper_pid" ]; then
    exit $s 2>/dev/null
    return $s
  fi
  set -- $__termpaper_pid
  __termpaper_pid=$1
  __termpaper_state=stopped
  trap __termpaper_reap CHLD
  return $s
}
PROMPT_COMMAND="__termpaper_prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
"#;

/// zsh's `.zshenv` for every pane's zsh (Linux, macOS): ZDOTDIR points at Termpaper's folder, so zsh
/// reads this file, which reads the user's own from the user's ZDOTDIR and adds the folder report
/// (OSC 7 at every prompt, as bash's `PROMPT_COMMAND` in `pty`). The user's ZDOTDIR is
/// `TERMPAPER_ZDOTDIR`, else the one the system's `/etc/zshenv` gives (which ran with Termpaper's
/// ZDOTDIR, so a default it sets did nothing; asked of `TERMPAPER_ZSH`, the pane's zsh, reading no
/// other file), else home. A plain pane's zsh is then left with the user's ZDOTDIR, so the
/// system's and the user's other files (history, `.zcompdump`) are as they would have been, and
/// zsh's new-user check is made again there, before the user's `.zshenv` as zsh makes it; a
/// `-w`/`-W` pane's command (in `TERMPAPER_RUN`) goes on to `ZSH_RC` here. The hook is added again
/// at the first prompt (`sched`) if the user's `.zshrc` set `precmd_functions` afresh. What
/// `/etc/zshenv` prints is not the answer (it follows a mark). The probe's limits: it runs
/// `/etc/zshenv` a second time, side effects and all; one that leaves stdout open in a background
/// process holds the pane at startup; an answer `/etc/zshenv` gives only to an interactive zsh or a
/// terminal, or that a guard it exported stops, is empty (home, as before the probe); variables it
/// derives from ZDOTDIR keep Termpaper's folder; the ZDOTDIR found stays exported; and a relative
/// `TERMPAPER_ZSH` is looked up in the pane's PATH. A probe made by Rust, with a timeout and cached
/// per shell, would close these (backlog).
pub const ZSH_ENV: &str = r#"# Termpaper: the shell of a pane. It reads the user's .zshenv and reports its folder at every prompt
# (OSC 7). A plain pane's zsh then reads the user's other files; a `termpaper -w` / `-W` pane's reads
# the .zshrc here (which reads the user's).
__termpaper_zdotdir=$ZDOTDIR
if [[ -n ${TERMPAPER_ZDOTDIR+x} ]]; then
  ZDOTDIR="$TERMPAPER_ZDOTDIR"
else
  # /etc/zshenv ran with ZDOTDIR here: the one it gives is asked of a zsh that reads no other file. The
  # answer follows a mark, so what /etc/zshenv itself prints is not taken for it.
  __termpaper_q=$(unset ZDOTDIR; command "${TERMPAPER_ZSH:-zsh}" -f -c 'print -rn -- "termpaper-zdotdir:${ZDOTDIR-}"' </dev/null 2>/dev/null)
  if [[ $__termpaper_q == *'termpaper-zdotdir:'* ]]; then ZDOTDIR=${__termpaper_q##*'termpaper-zdotdir:'}; else ZDOTDIR=; fi
  unset __termpaper_q
  if [[ -z $ZDOTDIR ]]; then
    if [[ -n ${TERMPAPER_RUN+x} ]]; then ZDOTDIR="$HOME"; else unset ZDOTDIR; fi
  fi
fi
unset TERMPAPER_ZSH
# zsh's new-user check (zsh-newuser-install) found this folder's files: a plain pane's is made again in the
# user's, where zsh makes it, before the user's .zshenv.
if [[ -z ${TERMPAPER_RUN+x} ]] && [[ -o interactive ]] && (( EUID )); then
  zmodload zsh/newuser 2>/dev/null && zmodload -u zsh/newuser 2>/dev/null
fi
[[ -f "${ZDOTDIR:-$HOME}/.zshenv" ]] && . "${ZDOTDIR:-$HOME}/.zshenv"
if [[ -o interactive ]]; then
  # The folder as file://host/path, % and spaces percent-encoded; the status is left as it was.
  __termpaper_cwd() {
    local s=$?
    emulate -L zsh
    builtin printf '\e]7;file://%s%s\e\\' "$HOST" "${${PWD//\%/%25}// /%20}"
    return $s
  }
  precmd_functions+=(__termpaper_cwd)
  # The last command (OSC 1339, as src-tauri/src/pty.rs BASH_LAST_COMMAND): the line the line editor adds to
  # the history (never one with a leading space, never a program's input), reported at the next prompt,
  # its control characters made spaces, with the pane's token, which no program the shell runs sees.
  typeset -g __termpaper_tk=${TERMPAPER_HISTORY_TOKEN-}
  unset TERMPAPER_HISTORY_TOKEN
  __termpaper_addhistory() {
    emulate -L zsh
    [[ $1 == [[:space:]]* ]] || typeset -g __termpaper_line=$1
    return 0
  }
  __termpaper_last() {
    local s=$? h
    emulate -L zsh
    setopt extendedglob
    if [[ -n ${__termpaper_line+x} ]]; then
      h=${__termpaper_line//[[:cntrl:]]/ }
      unset __termpaper_line
      h=${${h##[[:space:]]#}%%[[:space:]]#}
      [[ -n $h ]] && builtin printf '\e]1339;last-command;%s;%s\e\\' "$__termpaper_tk" "$h"
    fi
    return $s
  }
  zshaddhistory_functions+=(__termpaper_addhistory)
  precmd_functions+=(__termpaper_last)
  # The prompt marks (OSC 133, as bash's in src-tauri/src/pty.rs BASH_MARKS_END): D;status after a command
  # ran, A before the prompt and B at its end (added to PS1), C as a command starts (preexec). A prompt with
  # marks of its own (a theme's: `]133;` in a PS1 that is not the one given them here) gets neither A nor B.
  # The marks' precmd goes last again before each command, after any that sets PS1 afresh (a theme's).
  __termpaper_marks() {
    local s=$?
    emulate -L zsh
    if [[ -n ${__termpaper_ran-} ]]; then
      builtin printf '\e]133;D;%s\a' "$s"
      unset __termpaper_ran
    fi
    if [[ $PS1 != "${__termpaper_ps1-}" ]]; then
      [[ $PS1 == *']133;'* ]] && return $s
      PS1+=$'%{\e]133;B\a%}'
      typeset -g __termpaper_ps1=$PS1
    fi
    builtin printf '\e]133;A\a'
    return $s
  }
  __termpaper_preexec() {
    emulate -L zsh
    typeset -g __termpaper_ran=1
    builtin printf '\e]133;C\a'
    precmd_functions=(${precmd_functions:#__termpaper_marks} __termpaper_marks)
  }
  precmd_functions+=(__termpaper_marks)
  preexec_functions+=(__termpaper_preexec)
  # At the first prompt, after the user's .zshrc: the hooks again if that set their lists afresh.
  __termpaper_rehook() {
    emulate -L zsh
    (( ${zshaddhistory_functions[(Ie)__termpaper_addhistory]} )) || zshaddhistory_functions+=(__termpaper_addhistory)
    (( ${precmd_functions[(Ie)__termpaper_last]} )) || precmd_functions+=(__termpaper_last)
    (( ${preexec_functions[(Ie)__termpaper_preexec]} )) || preexec_functions+=(__termpaper_preexec)
    precmd_functions=(${precmd_functions:#__termpaper_marks} __termpaper_marks)
    (( ${precmd_functions[(Ie)__termpaper_cwd]} )) && return
    precmd_functions+=(__termpaper_cwd)
    __termpaper_cwd
  }
  zmodload zsh/sched 2>/dev/null && sched +0 __termpaper_rehook
fi
if [[ -n ${TERMPAPER_RUN+x} ]]; then
  __termpaper_user_zdotdir="$ZDOTDIR"
  ZDOTDIR="$__termpaper_zdotdir"
else
  unset TERMPAPER_ZDOTDIR __termpaper_zdotdir
fi
"#;

/// zsh's `.zshrc` for a `-w`/`-W` pane (see the module's comment).
pub const ZSH_RC: &str = r#"# Termpaper: the shell of a `termpaper -w` / `-W` pane. It starts as an interactive zsh does (the
# user's .zshrc), types the command at its first prompt and runs it, and exits with its status once it
# has ended. Stopped (Ctrl+Z), the shell stays, the command a job like any other (fg, bg); it exits at
# the first prompt after that job has ended, with the job's status.
# /etc/zshrc ran with ZDOTDIR here: the history goes where it would have.
[[ "$HISTFILE" == "$ZDOTDIR/.zsh_history" ]] && HISTFILE="$__termpaper_user_zdotdir/.zsh_history"
ZDOTDIR="$__termpaper_user_zdotdir"
[[ -f "$ZDOTDIR/.zshrc" ]] && . "$ZDOTDIR/.zshrc"
[[ -z ${TERMPAPER_ZDOTDIR+x} && "$ZDOTDIR" == "$HOME" ]] && unset ZDOTDIR
unset TERMPAPER_ZDOTDIR __termpaper_zdotdir __termpaper_user_zdotdir
zmodload zsh/parameter 2>/dev/null
__termpaper_run=$TERMPAPER_RUN
__termpaper_state=pending
__termpaper_pid=
unset TERMPAPER_RUN
__termpaper_line_init() {
  [[ $__termpaper_state == pending ]] || return 0
  __termpaper_state=running
  BUFFER=$__termpaper_run
  zle accept-line
}
zle -N __termpaper_line_init
if ! { autoload -Uz add-zle-hook-widget && add-zle-hook-widget line-init __termpaper_line_init; } 2>/dev/null; then
  zle -N zle-line-init __termpaper_line_init
fi
# The stopped command's status as it ends, from the job table: zsh 5.9's `wait` answers 255 for a job
# that was stopped and went on in the background (bg), whatever its status. With NOTIFY off the ended
# job is still in the table when TRAPCHLD runs (with it on, zsh reports and drops it first): `done`
# for 0, else `exit <n>`, which for such a job is the raw wait status (6 is 1536). A TRAPCHLD of the
# user's runs after.
__termpaper_status=
__termpaper_chld() {
  local j v
  for j in ${(k)jobstates}; do
    v=${jobstates[$j]}
    [[ $v == done:*:$__termpaper_pid=* ]] || continue
    v=${v##*:$__termpaper_pid=}
    case $v in
      done) __termpaper_status=0 ;;
      exit\ <->) v=${v#exit }; (( v > 255 )) && v=$(( v >> 8 )); __termpaper_status=$v ;;
    esac
  done
}
__termpaper_watch() {
  setopt no_notify  # an ended job is reported at the next prompt, where the shell exits
  (( $+functions[TRAPCHLD] )) && functions[__termpaper_user_chld]=$functions[TRAPCHLD]
  TRAPCHLD() {
    __termpaper_chld
    (( $+functions[__termpaper_user_chld] )) && __termpaper_user_chld "$@"
    return 0
  }
}
__termpaper_precmd() {
  local s=$? j w
  case $__termpaper_state in
    running)
      for j in ${(k)jobstates}; do
        [[ ${jobstates[$j]} == suspended:* ]] && __termpaper_pid=${${jobstates[$j]#*:*:}%%=*}
      done
      [[ -n $__termpaper_pid ]] || exit $s
      __termpaper_state=stopped
      __termpaper_watch
      ;;
    stopped)
      for j in ${(k)jobstates}; do
        [[ ${jobstates[$j]} == *:$__termpaper_pid=* ]] && return $s
      done
      # 127: no such job any more, fg having waited for it: its status is fg's. Else it ended in the
      # background: its status as TRAPCHLD saw it, or what wait says.
      wait $__termpaper_pid 2>/dev/null
      w=$?
      if (( w != 127 )); then
        [[ -n $__termpaper_status ]] && s=$__termpaper_status || s=$w
      fi
      exit $s
      ;;
  esac
  return $s
}
precmd_functions=(__termpaper_precmd $precmd_functions)
"#;

/// The variables that start a pane's zsh, `program`, with Termpaper's startup files in `zdotdir`
/// (`ZSH_ENV`), the user's own ZDOTDIR (`user_zdotdir`, if set) passed on in `TERMPAPER_ZDOTDIR`.
pub fn zsh_startup(
    program: &str,
    zdotdir: &Path,
    user_zdotdir: Option<&str>,
) -> Vec<(String, String)> {
    let mut env = vec![
        (
            "ZDOTDIR".to_string(),
            zdotdir.to_string_lossy().into_owned(),
        ),
        ("TERMPAPER_ZSH".to_string(), program.to_string()),
    ];
    if let Some(user) = user_zdotdir {
        env.push(("TERMPAPER_ZDOTDIR".into(), user.to_string()));
    }
    env
}

/// Where the startup files are, once written (`install_scripts`).
pub struct Scripts {
    pub bash_rc: PathBuf,
    pub zdotdir: PathBuf,
}

/// Writes the startup files into `dir` (made if missing, private to the user off Windows), each
/// only when it differs from what is there.
pub fn install_scripts(dir: &Path) -> io::Result<Scripts> {
    let zdotdir = dir.join("zsh");
    for d in [dir, &zdotdir] {
        crate::spawn::channel::private_dir(d)?;
    }
    let scripts = Scripts {
        bash_rc: dir.join("bash-rc.sh"),
        zdotdir,
    };
    for (path, text) in [
        (scripts.bash_rc.clone(), BASH_RC),
        (scripts.zdotdir.join(".zshenv"), ZSH_ENV),
        (scripts.zdotdir.join(".zshrc"), ZSH_RC),
    ] {
        // There, this user's, and as written: else written again.
        let current = || {
            std::fs::read(&path).ok().as_deref() == Some(text.as_bytes())
                && owned_by_this_user(&path)
        };
        if !current() {
            // A name of this write's own: another writing the same file at once never shares it.
            static WRITES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let n = WRITES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let partial = path.with_extension(format!("tmp{}-{n}", std::process::id()));
            std::fs::write(&partial, text)?;
            if let Err(e) = std::fs::rename(&partial, &path) {
                let _ = std::fs::remove_file(&partial);
                // Another write won, with the same text: as good.
                if !current() {
                    return Err(e);
                }
            }
        }
    }
    Ok(scripts)
}

/// Whether `path` (not a link) belongs to this process's user.
fn owned_by_this_user(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        std::fs::symlink_metadata(path)
            // SAFETY: geteuid takes nothing and cannot fail.
            .is_ok_and(|m| m.file_type().is_file() && m.uid() == unsafe { libc::geteuid() })
    }
    #[cfg(not(unix))]
    {
        std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())
    }
}

/// What a `-w`/`-W` pane's process is: the program, its arguments, the environment variables set
/// on top of the caller's, and its folder.
#[derive(Debug, Clone, PartialEq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub cwd: Option<String>,
}

/// The shell a request runs in: the caller's, else (off Windows) its SHELL, else `default_shell`.
pub fn shell_for(request: &Request, default_shell: &str) -> String {
    let from_env = || {
        request
            .env
            .iter()
            .find(|(k, _)| k == "SHELL")
            .map(|(_, v)| v.clone())
            .filter(|v| !v.is_empty() && !cfg!(windows))
    };
    request
        .shell
        .clone()
        .filter(|s| !s.is_empty())
        .or_else(from_env)
        .unwrap_or_else(|| default_shell.to_string())
}

/// How `request`'s pane starts (see the module's comment). `scripts` are bash's and zsh's startup
/// files, needed off Windows when the command runs in one of those.
pub fn launch(request: &Request, default_shell: &str, scripts: Option<&Scripts>) -> Launch {
    let program = shell_for(request, default_shell);
    let kind = kind_of(&program);
    let var = |name: &str| {
        request
            .env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name) && (cfg!(windows) || k == name))
            .map(|(_, v)| v.as_str())
    };
    let cwd = Some(request.cwd.clone());
    let Some(line) = command_line(kind, &request.command) else {
        // The shell alone, as any pane's: with the folder report the pane's shells get.
        let (args, mut env) = crate::pty::cwd_report_setup_with(
            &program,
            var("PROMPT"),
            var("PROMPT_COMMAND"),
            var("WSLENV"),
        );
        if let Some(s) = scripts.filter(|_| kind == ShellKind::Zsh && !cfg!(windows)) {
            env.extend(zsh_startup(&program, &s.zdotdir, var("ZDOTDIR")));
        }
        return Launch {
            program,
            args,
            env,
            cwd,
        };
    };
    let run = ("TERMPAPER_RUN".to_string(), line.clone());
    let (args, env) = match (kind, scripts) {
        (ShellKind::Bash, Some(s)) if !cfg!(windows) => (
            vec![
                "--rcfile".into(),
                s.bash_rc.to_string_lossy().into_owned(),
                "-i".into(),
            ],
            vec![run],
        ),
        (ShellKind::Zsh, Some(s)) if !cfg!(windows) => {
            let mut env = vec![run];
            env.extend(zsh_startup(&program, &s.zdotdir, var("ZDOTDIR")));
            (vec!["-i".into()], env)
        }
        (ShellKind::Cmd, _) if line.contains('"') => {
            (vec!["/c".into(), "%TERMPAPER_RUN%".into()], vec![run])
        }
        (ShellKind::Cmd, _) => (vec!["/s".into(), "/c".into(), line], Vec::new()),
        (ShellKind::PowerShell, _) => (
            vec![
                "-NoLogo".into(),
                "-EncodedCommand".into(),
                powershell_encoded(&powershell_script(&line)),
            ],
            Vec::new(),
        ),
        _ => (vec!["-c".into(), line], Vec::new()),
    };
    Launch {
        program,
        args,
        env,
        cwd,
    }
}

/// The script PowerShell runs for `line`: the line, then an exit with its status (a native
/// program's exit code, else 1 if the line failed).
pub fn powershell_script(line: &str) -> String {
    format!(
        "{line}\n$__termpaperOk = $?\nif ($LASTEXITCODE) {{ exit $LASTEXITCODE }}\nif (-not $__termpaperOk) {{ exit 1 }}\nexit 0\n"
    )
}

fn powershell_encoded(script: &str) -> String {
    use base64::Engine;
    let utf16: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

/// The variables a pane's process gets on top of the caller's: `set`, and those `removed`
/// (Termpaper's own, of the pane the caller ran in).
pub struct PaneEnv {
    pub set: Vec<(String, String)>,
    /// Which of the caller's variables the pane does not get (`termenv::not_inherited`).
    pub removed: fn(&str) -> bool,
}

/// `launch` as a command to start in a pseudo terminal: the caller's environment only (none of the
/// app's), then the launch's variables and `pane`'s.
pub fn command(request: &Request, launch: &Launch, pane: &PaneEnv) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(&launch.program);
    cmd.args(&launch.args);
    cmd.env_clear();
    for (key, value) in &request.env {
        if !(pane.removed)(key) {
            cmd.env(key, value);
        }
    }
    for (key, value) in launch.env.iter().chain(&pane.set) {
        cmd.env(key, value);
    }
    if let Some(dir) = launch.cwd.as_deref().filter(|d| Path::new(d).is_dir()) {
        cmd.cwd(dir);
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(w: &[&str]) -> Vec<String> {
        w.iter().map(|s| s.to_string()).collect()
    }

    fn request(shell: &str, command: &[&str]) -> Request {
        Request {
            cwd: if cfg!(windows) {
                r"C:\work".into()
            } else {
                "/work".into()
            },
            env: vec![
                ("PATH".into(), "/bin".into()),
                ("SHELL".into(), "/bin/zsh".into()),
            ],
            shell: Some(shell.into()),
            command: words(command),
            window: None,
            wait: true,
            note: None,
            title: None,
            hold: false,
        }
    }

    fn scripts() -> Scripts {
        Scripts {
            bash_rc: PathBuf::from("/run/tp/bash-rc.sh"),
            zdotdir: PathBuf::from("/run/tp/zsh"),
        }
    }

    #[test]
    fn shells_are_known_by_their_file_name() {
        assert_eq!(kind_of("/bin/bash"), ShellKind::Bash);
        assert_eq!(kind_of("/usr/local/bin/zsh"), ShellKind::Zsh);
        assert_eq!(kind_of("/opt/homebrew/bin/fish"), ShellKind::Fish);
        assert_eq!(kind_of("/bin/dash"), ShellKind::Posix);
        assert_eq!(kind_of(r"C:\Windows\System32\CMD.EXE"), ShellKind::Cmd);
        assert_eq!(kind_of("pwsh.exe"), ShellKind::PowerShell);
        assert_eq!(
            kind_of(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
            ShellKind::PowerShell
        );
        assert_eq!(
            kind_of(r"C:\Program Files\Git\usr\bin\bash.exe"),
            ShellKind::Bash
        );
    }

    #[test]
    fn one_word_is_a_command_line_as_it_is() {
        for kind in [
            ShellKind::Bash,
            ShellKind::Cmd,
            ShellKind::PowerShell,
            ShellKind::Fish,
        ] {
            assert_eq!(
                command_line(kind, &words(&["make | less"])).as_deref(),
                Some("make | less")
            );
        }
        assert_eq!(command_line(ShellKind::Bash, &[]), None);
    }

    #[test]
    fn several_words_are_each_quoted_for_the_shell() {
        let w = words(&["ls", "-la", "a b", "it's", "$HOME", ""]);
        assert_eq!(
            command_line(ShellKind::Bash, &w).unwrap(),
            r#"ls -la 'a b' 'it'\''s' '$HOME' ''"#
        );
        assert_eq!(
            command_line(ShellKind::Fish, &words(&["echo", r"a\b", "it's"])).unwrap(),
            r#"echo 'a\\b' 'it\'s'"#
        );
        assert_eq!(
            command_line(
                ShellKind::Cmd,
                &words(&["dir", r"C:\Program Files", "a\"b", "x&y"])
            )
            .unwrap(),
            r#"dir "C:\Program Files" "a""b" "x&y""#
        );
        assert_eq!(
            command_line(
                ShellKind::PowerShell,
                &words(&["Get-ChildItem", r"C:\a b", "it's", "-Force"])
            )
            .unwrap(),
            r#"Get-ChildItem 'C:\a b' 'it''s' '-Force'"#
        );
    }

    #[test]
    fn a_plain_first_word_stays_bare_so_aliases_work() {
        assert_eq!(
            command_line(ShellKind::Zsh, &words(&["ll", "/tmp"])).unwrap(),
            "ll /tmp"
        );
        assert_eq!(
            command_line(ShellKind::Bash, &words(&["my prog", "x"])).unwrap(),
            "'my prog' x"
        );
    }

    #[test]
    fn a_quoted_first_word_is_run_by_powershell() {
        assert_eq!(
            command_line(ShellKind::PowerShell, &words(&[r"C:\a b\x.exe", "y"])).unwrap(),
            r#"& 'C:\a b\x.exe' y"#
        );
    }

    #[test]
    fn the_shell_is_the_callers_else_its_shell_variable_else_the_default() {
        assert_eq!(
            shell_for(&request("/bin/bash", &[]), "/bin/sh"),
            "/bin/bash"
        );
        let mut r = request("", &[]);
        r.shell = None;
        let expected = if cfg!(windows) { "/bin/sh" } else { "/bin/zsh" };
        assert_eq!(shell_for(&r, "/bin/sh"), expected);
        r.env.clear();
        assert_eq!(shell_for(&r, "/bin/sh"), "/bin/sh");
    }

    #[test]
    #[cfg_attr(windows, ignore = "bash and zsh run commands with -c on Windows")]
    fn bash_runs_it_from_its_startup_file() {
        let l = launch(&request("/bin/bash", &["top"]), "/bin/sh", Some(&scripts()));
        assert_eq!(l.program, "/bin/bash");
        assert_eq!(l.args, words(&["--rcfile", "/run/tp/bash-rc.sh", "-i"]));
        assert_eq!(
            l.env,
            vec![("TERMPAPER_RUN".to_string(), "top".to_string())]
        );
        assert_eq!(l.cwd.as_deref(), Some("/work"));
    }

    #[test]
    #[cfg_attr(windows, ignore = "bash and zsh run commands with -c on Windows")]
    fn zsh_reads_termpapers_folder_first_and_the_users_after() {
        let mut r = request("/bin/zsh", &["vim", "a b"]);
        let l = launch(&r, "/bin/sh", Some(&scripts()));
        assert_eq!(l.args, words(&["-i"]));
        assert_eq!(
            l.env,
            vec![
                ("TERMPAPER_RUN".to_string(), "vim 'a b'".to_string()),
                ("ZDOTDIR".to_string(), "/run/tp/zsh".to_string()),
                ("TERMPAPER_ZSH".to_string(), "/bin/zsh".to_string()),
            ]
        );
        r.env.push(("ZDOTDIR".into(), "/home/u/.config/zsh".into()));
        let l = launch(&r, "/bin/sh", Some(&scripts()));
        assert!(l.env.contains(&(
            "TERMPAPER_ZDOTDIR".to_string(),
            "/home/u/.config/zsh".to_string()
        )));
    }

    #[test]
    fn zsh_starts_with_termpapers_folder_and_the_users_passed_on() {
        assert_eq!(
            zsh_startup("/bin/zsh", Path::new("/run/tp/zsh"), None),
            vec![
                ("ZDOTDIR".to_string(), "/run/tp/zsh".to_string()),
                ("TERMPAPER_ZSH".to_string(), "/bin/zsh".to_string()),
            ]
        );
        assert_eq!(
            zsh_startup("zsh", Path::new("/run/tp/zsh"), Some("/home/u/.config/zsh")),
            vec![
                ("ZDOTDIR".to_string(), "/run/tp/zsh".to_string()),
                ("TERMPAPER_ZSH".to_string(), "zsh".to_string()),
                (
                    "TERMPAPER_ZDOTDIR".to_string(),
                    "/home/u/.config/zsh".to_string()
                ),
            ]
        );
    }

    #[test]
    fn every_zshs_env_file_adds_the_folder_report_after_the_users() {
        let users = ZSH_ENV.find(r#". "${ZDOTDIR:-$HOME}/.zshenv""#).unwrap();
        let hook = ZSH_ENV.find("precmd_functions+=(__termpaper_cwd)").unwrap();
        assert!(users < hook, "{ZSH_ENV}");
        assert!(ZSH_ENV.contains(r#"builtin printf '\e]7;file://%s%s\e\\' "$HOST""#));
        // The user's ZDOTDIR: theirs, else /etc/zshenv's (asked of the pane's zsh with no user
        // file read), before the user's .zshenv.
        let asked = ZSH_ENV
            .find(r#"command "${TERMPAPER_ZSH:-zsh}" -f -c"#)
            .unwrap();
        assert!(asked < users, "{ZSH_ENV}");
        assert!(ZSH_ENV.contains(r#""termpaper-zdotdir:${ZDOTDIR-}""#));
        // zsh's new-user check, as zsh makes it: before the user's .zshenv.
        assert!(
            ZSH_ENV.find("zmodload zsh/newuser").unwrap() < users,
            "{ZSH_ENV}"
        );
        // A plain pane's zsh is left with the user's ZDOTDIR; a -w pane's goes on to the .zshrc here.
        assert!(ZSH_ENV.contains("unset ZDOTDIR"));
        assert!(ZSH_ENV.contains(r#"ZDOTDIR="$__termpaper_zdotdir""#));
        // The hook again at the first prompt, if the user's .zshrc set precmd_functions afresh.
        assert!(ZSH_ENV.contains("sched +0 __termpaper_rehook"));
        // The prompt marks: their precmd and preexec, kept last and listed again at the first prompt.
        assert!(ZSH_ENV.contains("precmd_functions+=(__termpaper_marks)"));
        assert!(ZSH_ENV.contains("preexec_functions+=(__termpaper_preexec)"));
        assert!(ZSH_ENV.contains(
            "precmd_functions=(${precmd_functions:#__termpaper_marks} __termpaper_marks)"
        ));
    }

    /// The marks' functions, run by a real zsh (where there is one): A before the prompt and B added to its
    /// end once, C as a command starts, D with its status after it; none of A and B for a prompt with
    /// marks of its own.
    #[test]
    #[cfg(unix)]
    fn zshs_prompt_marks_run_in_order_once() {
        let start = ZSH_ENV.find("  __termpaper_marks() {").unwrap();
        let end = ZSH_ENV
            .find("  precmd_functions+=(__termpaper_marks)")
            .unwrap();
        let functions = &ZSH_ENV[start..end];
        let script = format!(
            "{functions}\nPS1='x> '\n__termpaper_marks; __termpaper_marks; print -rn -- \"[$PS1]\"\n\
             __termpaper_preexec; false; __termpaper_marks\n\
             PS1=$'\\e]133;A\\a%# '; __termpaper_marks; print -rn -- \"[$PS1]\"\n"
        );
        let Ok(out) = crate::conpty_host::output_apart(
            std::process::Command::new("zsh").args(["-f", "-c", &script]),
        ) else {
            eprintln!("skipped: no zsh");
            return;
        };
        let text = String::from_utf8_lossy(&out.stdout)
            .replace('\x1b', "\\e")
            .replace('\x07', "\\a");
        assert_eq!(
            text,
            "\\e]133;A\\a\\e]133;A\\a[x> %{\\e]133;B\\a%}]\\e]133;C\\a\\e]133;D;1\\a\\e]133;A\\a[\\e]133;A\\a%# ]",
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn other_shells_take_it_with_dash_c() {
        let l = launch(
            &request("/usr/bin/fish", &["top"]),
            "/bin/sh",
            Some(&scripts()),
        );
        assert_eq!(l.args, words(&["-c", "top"]));
        assert!(l.env.is_empty());
        let l = launch(&request("/bin/dash", &["a", "b c"]), "/bin/sh", None);
        assert_eq!(l.args, words(&["-c", "a 'b c'"]));
    }

    #[test]
    fn cmd_takes_a_line_as_typed() {
        let l = launch(
            &request("cmd.exe", &["echo %TP_PROBE% & exit 3"]),
            "cmd.exe",
            None,
        );
        assert_eq!(l.args, words(&["/s", "/c", "echo %TP_PROBE% & exit 3"]));
        assert!(l.env.is_empty());
    }

    #[test]
    fn cmd_takes_it_from_a_variable_so_its_quotes_arrive_as_typed() {
        let l = launch(
            &request(
                r"C:\Windows\System32\cmd.exe",
                &[r#"dir "C:\a b" & echo done"#],
            ),
            "cmd.exe",
            None,
        );
        assert_eq!(l.args, words(&["/c", "%TERMPAPER_RUN%"]));
        assert_eq!(
            l.env,
            vec![(
                "TERMPAPER_RUN".to_string(),
                r#"dir "C:\a b" & echo done"#.to_string()
            )]
        );
    }

    #[test]
    fn powershell_runs_it_encoded_and_exits_with_its_status() {
        let l = launch(&request("pwsh.exe", &["Get-Date"]), "cmd.exe", None);
        assert_eq!(l.args[..2], words(&["-NoLogo", "-EncodedCommand"]));
        assert_eq!(
            l.args[2],
            powershell_encoded(&powershell_script("Get-Date"))
        );
        let script = powershell_script("Get-Date");
        assert!(script.starts_with("Get-Date\n"));
        assert!(script.contains("exit $LASTEXITCODE"));
    }

    #[test]
    fn with_no_command_the_pane_is_the_shell_as_any_panes() {
        let l = launch(&request("/bin/zsh", &[]), "/bin/sh", Some(&scripts()));
        assert_eq!((l.program.as_str(), l.args.len()), ("/bin/zsh", 0));
        // zsh starts with Termpaper's .zshenv, for its folder report, as a plain pane's does.
        let expected = if cfg!(windows) {
            Vec::new()
        } else {
            vec![
                ("ZDOTDIR".to_string(), "/run/tp/zsh".to_string()),
                ("TERMPAPER_ZSH".to_string(), "/bin/zsh".to_string()),
            ]
        };
        assert_eq!(l.env, expected);
        let l = launch(&request("cmd.exe", &[]), "cmd.exe", None);
        assert_eq!(
            l.env[0].0, "PROMPT",
            "cmd reports its folder, as in any pane"
        );
    }

    #[test]
    fn the_pane_gets_the_callers_environment_not_the_apps() {
        let mut r = request("/bin/sh", &["true"]);
        r.env
            .push(("TERMPAPER_PANE_ID".into(), "the-callers-pane".into()));
        r.env.push(("TP_PROBE".into(), "yes".into()));
        let l = launch(&r, "/bin/sh", None);
        let pane = PaneEnv {
            set: vec![("TERMPAPER_PANE_ID".into(), "new".into())],
            removed: crate::spawn::termenv::not_inherited,
        };
        let cmd = command(&r, &l, &pane);
        assert_eq!(
            cmd.get_env("TP_PROBE").and_then(|v| v.to_str()),
            Some("yes")
        );
        assert_eq!(
            cmd.get_env("TERMPAPER_PANE_ID").and_then(|v| v.to_str()),
            Some("new")
        );
        // The test process's own variables are not passed on.
        std::env::var("CARGO").expect("cargo sets CARGO for tests");
        assert!(cmd.get_env("CARGO").is_none());
    }

    #[test]
    fn another_terminals_variables_give_way_to_termpapers() {
        let mut r = request("/bin/sh", &["true"]);
        for (k, v) in [
            ("TERM", "tmux-256color"),
            ("TMUX", "/tmp/tmux-1000/default,1,0"),
            ("TMUX_PANE", "%3"),
            ("KITTY_WINDOW_ID", "1"),
            ("TERM_PROGRAM", "Apple_Terminal"),
            ("TERM_SESSION_ID", "x"),
            ("WT_SESSION", "y"),
        ] {
            r.env.push((k.into(), v.into()));
        }
        let l = launch(&r, "/bin/sh", None);
        let pane = PaneEnv {
            set: crate::spawn::termenv::own(),
            removed: crate::spawn::termenv::not_inherited,
        };
        let cmd = command(&r, &l, &pane);
        let get = |k: &str| cmd.get_env(k).and_then(|v| v.to_str()).map(str::to_string);
        let term = if cfg!(windows) {
            None
        } else {
            Some("xterm-256color")
        };
        assert_eq!(get("TERM").as_deref(), term, "the caller's TERM never");
        assert_eq!(get("TERM_PROGRAM").as_deref(), Some("Termpaper"));
        for gone in [
            "TMUX",
            "TMUX_PANE",
            "KITTY_WINDOW_ID",
            "TERM_SESSION_ID",
            "WT_SESSION",
        ] {
            assert_eq!(get(gone), None, "{gone}");
        }
        assert_eq!(get("PATH").as_deref(), Some("/bin"));
    }

    #[test]
    fn scripts_removed_or_changed_are_written_again() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-scripts-again-{}", std::process::id()));
        let s = install_scripts(&dir).unwrap();
        std::fs::remove_file(s.zdotdir.join(".zshrc")).unwrap();
        std::fs::write(&s.bash_rc, "tampered").unwrap();
        install_scripts(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(&s.bash_rc).unwrap(), BASH_RC);
        assert_eq!(
            std::fs::read_to_string(s.zdotdir.join(".zshrc")).unwrap(),
            ZSH_RC
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn two_panes_writing_the_scripts_at_once_both_get_them() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-scripts-race-{}", std::process::id()));
        let writers: Vec<_> = (0..8)
            .map(|_| {
                let dir = dir.clone();
                std::thread::spawn(move || install_scripts(&dir).map(|_| ()))
            })
            .collect();
        for w in writers {
            w.join().unwrap().unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(dir.join("bash-rc.sh")).unwrap(),
            BASH_RC
        );
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("tmp"))
            .collect();
        assert!(left.is_empty(), "no temporary file left");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_a_shell_would_expand_are_quoted() {
        // zsh's EQUALS (=ls is the path of ls) and a job spec (%1).
        assert_eq!(
            command_line(ShellKind::Zsh, &words(&["echo", "=ls", "%1"])).unwrap(),
            "echo '=ls' '%1'"
        );
        assert_eq!(
            command_line(ShellKind::Bash, &words(&["git", "a,b", "x=1"])).unwrap(),
            "git a,b x=1"
        );
        // PowerShell's comma makes an array.
        assert_eq!(
            command_line(
                ShellKind::PowerShell,
                &words(&["git", "log", "--format=a,b"])
            )
            .unwrap(),
            "git log '--format=a,b'"
        );
        assert_eq!(
            command_line(ShellKind::PowerShell, &words(&["echo", "a,b"])).unwrap(),
            "echo 'a,b'"
        );
    }

    #[test]
    fn scripts_are_written_once_and_kept() {
        let dir = std::env::temp_dir().join(format!("termpaper-scripts-{}", std::process::id()));
        let s = install_scripts(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(&s.bash_rc).unwrap(), BASH_RC);
        assert_eq!(
            std::fs::read_to_string(s.zdotdir.join(".zshrc")).unwrap(),
            ZSH_RC
        );
        assert_eq!(
            std::fs::read_to_string(s.zdotdir.join(".zshenv")).unwrap(),
            ZSH_ENV
        );
        let again = install_scripts(&dir).unwrap();
        assert_eq!(again.bash_rc, s.bash_rc);
        assert!(dir.is_dir());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
