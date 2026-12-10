use base64::Engine;
#[cfg(not(windows))]
use portable_pty::native_pty_system;
use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::time::Duration;

use crate::echo_strip::EchoStripper;

/// Fields drop in order: `pending_reader` before `master`.
pub struct PtySession {
    pub writer: Box<dyn Write + Send>,
    /// PTY output reader, held until the frontend has registered the session
    /// and calls `start_session_output`; anything emitted earlier would be dropped.
    /// Declared before `master` so it drops first: on older Windows,
    /// ClosePseudoConsole waits for its output to be read, and an unread
    /// pipe whose read end is still open would hang it.
    pub pending_reader: Option<Box<dyn Read + Send>>,
    /// Its pseudo console's handles (conpty.rs), for a restart to hand over (Windows).
    #[cfg(windows)]
    pub console: Option<crate::conpty::Console>,
    /// Dropping it closes the pseudo console, which ends the reader.
    pub master: Box<dyn MasterPty + Send>,
    /// Ends the child; usable while the waiter thread holds the child itself.
    pub killer: Killer,
    /// The child, until output starts and the waiter thread takes it.
    pub child: Option<Box<dyn Child + Send + Sync>>,
    /// The window showing the session.
    pub owner: crate::session::Owner,
    /// The latest resize applied, by the window's count (see `SessionManager::resize`).
    pub resized: u64,
    /// The console host its pseudo console runs under (Windows), for the log.
    pub host: Option<crate::conpty_host::HostProcess>,
    /// Who waits for its exit (a `termpaper -w`/`-W` caller): told when the child exits, or, if
    /// the session ends with its output never started, told the exit is unknown.
    pub exit_notice: Option<crate::spawn::server::ExitNotice>,
    /// The token its shell's last-command reports carry (`HISTORY_TOKEN`); None for a shell given none.
    pub history_token: Option<String>,
    /// In the Flatpak: its shell on the host, which the sandbox cannot see itself (flatpak.rs).
    pub host_pane: Option<crate::flatpak::HostPane>,
}

impl PtySession {
    /// The pane's foreground process group as each read sees it, for the handshake scopes' lapse
    /// (RFC 6.6): its pseudo terminal's. None in the Flatpak, whose host groups the sandbox cannot read
    /// at the moment of a read: the host's watcher (flatpak.rs) sees a new program only within a fifth
    /// of a second, after the program's first output, whose scope would then lapse at once.
    #[cfg(unix)]
    pub fn foreground(&self) -> Option<i32> {
        match &self.host_pane {
            Some(_) => None,
            None => self.master.process_group_leader(),
        }
    }

    /// The pane's shell's process id, its child programs where they are known here already, and its
    /// foreground group where known (the Flatpak's host shell's, from the host's watcher); else the
    /// caller looks them up by the pid.
    pub fn shell(&self) -> (Option<u32>, Option<Vec<String>>, Option<i32>) {
        match self.host_pane.as_ref().map(|p| p.state()) {
            Some(Some(state)) => (
                Some(state.pid),
                Some(state.children),
                Some(state.foreground).filter(|g| *g > 0),
            ),
            // Not seen yet, or gone: no shell to ask about.
            Some(None) => (None, None, None),
            None => {
                #[cfg(unix)]
                let leader = self.master.process_group_leader();
                #[cfg(not(unix))]
                let leader = None;
                (self.killer.pid(), None, leader)
            }
        }
    }
}

/// PowerShell prompt wrapper that prefixes each prompt with OSC 9;9 and the
/// current filesystem path, and, when the history has a new entry, the pane's last
/// command (OSC 1339 with the pane's token, as `BASH_LAST_COMMAND`, the token taken out of the
/// environment first): the entry's line, its control characters made spaces, never one typed with
/// a leading space, never at the first prompt (whose entry is this script's own). It runs
/// after the profile, so it wraps whatever prompt the profile set, and does nothing
/// if the profile already did this.
///
/// The prompt marks (OSC 133, as bash's `BASH_MARKS_END`): `D;status` after a command ran, then `A`
/// before the prompt and `B` after it, unless the prompt has marks of its own (`]133;` in it: oh-my-posh,
/// Windows Terminal's or VS Code's integration); and `C` as a line is accepted, from PSReadLine's
/// AddToHistoryHandler, which runs before the line does (ahead of the profile's own handler, kept and
/// called, or PSReadLine's default). Without PSReadLine there is no C, so no command is taken. The handler
/// is also given the lines PSReadLine reads from the history file (all of it at the first prompt, and,
/// before it saves a line, those other sessions added): only the line being accepted, the one in the
/// editor's buffer, marks C, and once per prompt.
const POWERSHELL_CWD_REPORT: &str = r#"if (-not $global:__termpaperPrompt) {
  $global:__termpaperToken = $env:TERMPAPER_HISTORY_TOKEN
  Remove-Item Env:\TERMPAPER_HISTORY_TOKEN -ErrorAction SilentlyContinue
  $global:__termpaperPrompt = $function:prompt
  if (Get-Module PSReadLine) {
    $global:__termpaperAddToHistory = (Get-PSReadLineOption).AddToHistoryHandler
    Set-PSReadLineOption -AddToHistoryHandler {
      param([string]$line)
      $typed = $null; $at = 0
      [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$typed, [ref]$at)
      if (-not $global:__termpaperRan -and $line -ceq $typed) {
        $global:__termpaperRan = $true
        [Console]::Write("$([char]27)]133;C$([char]7)")
      }
      $prev = $global:__termpaperAddToHistory
      if ($prev -is [scriptblock]) { & $prev $line } elseif ($prev) { $prev.Invoke($line) } else { $true }
    }
  }
  function global:prompt {
    $ok = $global:?
    $code = if ($ok) { 0 } elseif ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 }
    $loc = $executionContext.SessionState.Path.CurrentLocation
    $osc = if ($loc.Provider.Name -eq 'FileSystem') { "$([char]27)]9;9;`"$($loc.ProviderPath)`"$([char]27)\" } else { '' }
    $h = Get-History -Count 1
    if ($null -eq $global:__termpaperHistoryId) {
      # The first prompt: where the history is (its entry is Termpaper's own setup), nothing reported.
      $global:__termpaperHistoryId = if ($h) { $h.Id } else { 0 }
    } elseif ($h -and $h.Id -ne $global:__termpaperHistoryId) {
      $global:__termpaperHistoryId = $h.Id
      $c = ($h.CommandLine -replace '\p{Cc}', ' ').Trim()
      if ($c -and -not $h.CommandLine.StartsWith(' ')) { $osc += "$([char]27)]1339;last-command;$($global:__termpaperToken);$c$([char]27)\" }
    }
    if ($global:__termpaperRan) {
      $global:__termpaperRan = $false
      $osc = "$([char]27)]133;D;$code$([char]7)" + $osc
    }
    $text = [string](& $global:__termpaperPrompt)
    if ($text.Contains(']133;')) { return $osc + $text }
    $osc + "$([char]27)]133;A$([char]7)" + $text + "$([char]27)]133;B$([char]7)"
  }
}"#;

/// bash `PROMPT_COMMAND` that reports the pane's last command when the history has a new entry, as
/// `ESC ] 1339 ; last-command ; <token> ; <line> ST` (src/last-command.ts reads it, and takes it only
/// with its pane's token, `HISTORY_TOKEN`): only what the shell took as a command, never what a program
/// it runs reads (vim's, less's, a REPL's). A new entry is told by the number `fc -l -1` gives the last
/// one (`HISTCMD` does not move in PROMPT_COMMAND under macOS's bash 3.2): a line typed with a leading
/// space under `HISTCONTROL=ignorespace`, or a repeat under `ignoredups`, adds none, so none is reported.
///
/// The first prompt sets it up and reports nothing (the history's last entry is an earlier session's):
/// it keeps the token in a shell variable and takes it out of the environment (no program the shell
/// runs sees it); it removes the scratch files of shells that died (theirs: their process is gone); and
/// it makes its own, `termpaper-history.<pid>.XXXXXX` in the user's runtime folder (else the temp
/// folder), the user's alone (`mktemp`, looked for in /usr/bin too: Git Bash's bash may start with only
/// Windows' PATH), removed as the shell exits (its `EXIT` trap, ahead of the one the user's startup files
/// set; one set later replaces it, and the file is then removed by the next shell's setup). The entry
/// goes through that file, never a subshell (`$(fc ...)`): Git Bash's subshell sees the history as the
/// shell started, and a subshell at every prompt is a process started (slow under Windows). bash before
/// 4 (macOS's /bin/bash, 3.2) adds a line to its history only once the next one is read, so it reports
/// none; it still takes the token out of the environment, at every bash, before the version is looked at.
const BASH_LAST_COMMAND: &str = r#"[ -z "${TERMPAPER_HISTORY_TOKEN+x}" ] || { __termpaper_tk=$TERMPAPER_HISTORY_TOKEN; unset TERMPAPER_HISTORY_TOKEN; }; [ "${BASH_VERSINFO-0}" -lt 4 ] || [ -n "${__termpaper_hf+x}" ] || { __termpaper_d=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}; for __termpaper_f in "$__termpaper_d"/termpaper-history.*.*; do __termpaper_p=${__termpaper_f##*/termpaper-history.}; __termpaper_p=${__termpaper_p%%.*}; [ -f "$__termpaper_f" ] && [ -O "$__termpaper_f" ] && ! builtin kill -0 "$__termpaper_p" 2>/dev/null && PATH=$PATH:/usr/bin command rm -f -- "$__termpaper_f"; done; __termpaper_hf=$(PATH=$PATH:/usr/bin mktemp "$__termpaper_d/termpaper-history.$$.XXXXXX" 2>/dev/null); if [ -n "$__termpaper_hf" ]; then __termpaper_old=$(builtin trap -p EXIT); __termpaper_old=${__termpaper_old#trap -- }; __termpaper_old=${__termpaper_old% EXIT}; eval "__termpaper_old=${__termpaper_old:-''}"; builtin trap -- "PATH=\$PATH:/usr/bin command rm -f -- \"\$__termpaper_hf\"${__termpaper_old:+; $__termpaper_old}" EXIT; fi; unset __termpaper_d __termpaper_f __termpaper_p __termpaper_old; }; if [ -n "${__termpaper_hf-}" ]; then __termpaper_h=; builtin fc -l -1 >| "$__termpaper_hf" 2>/dev/null && IFS= builtin read -r -d '' __termpaper_h < "$__termpaper_hf"; __termpaper_n=${__termpaper_h%%$'\t'*}; __termpaper_n=${__termpaper_n//[!0-9]/}; if [ -z "${__termpaper_hn+x}" ]; then __termpaper_hn=$__termpaper_n; elif [ -n "$__termpaper_n" ] && [ "$__termpaper_n" != "$__termpaper_hn" ]; then __termpaper_hn=$__termpaper_n; __termpaper_h=${__termpaper_h#*$'\t'}; __termpaper_h=${__termpaper_h//[[:cntrl:]]/ }; __termpaper_h=${__termpaper_h#"${__termpaper_h%%[![:space:]]*}"}; __termpaper_h=${__termpaper_h%"${__termpaper_h##*[![:space:]]}"}; [ -n "$__termpaper_h" ] && builtin printf '\e]1339;last-command;%s;%s\e\\' "$__termpaper_tk" "$__termpaper_h"; fi; unset __termpaper_h __termpaper_n; fi"#;

/// The variable a pane's shell is given its token in (`spawn_shell`): its hook sends it with each
/// last-command report, and src/last-command.ts takes a report only with its pane's token, so a program
/// in the pane cannot forge one. The hooks take it out of the environment at the first prompt; a shell
/// with no such hook is given none (`takes_history_token`).
pub const HISTORY_TOKEN: &str = "TERMPAPER_HISTORY_TOKEN";

/// Whether shell `shell` is given its pane's token (`HISTORY_TOKEN`): only a shell whose hook takes it
/// out of the environment, so no program it runs can read it and forge a report. PowerShell's (always
/// given), bash's (`BASH_LAST_COMMAND`, unless the inherited `PROMPT_COMMAND` reports the last command
/// already, when it is not added), and zsh's where Termpaper's startup files are given it
/// (`zsh_hooked`). Never cmd's (it has no last command), fish's, nu's or sh's (the final review's M1).
pub fn takes_history_token(shell: &str, zsh_hooked: bool) -> bool {
    takes_history_token_with(
        shell,
        zsh_hooked,
        std::env::var("PROMPT_COMMAND").ok().as_deref(),
    )
}

fn takes_history_token_with(shell: &str, zsh_hooked: bool, prompt_command: Option<&str>) -> bool {
    let stem = std::path::Path::new(shell)
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match stem.as_str() {
        "powershell" | "pwsh" => true,
        "bash" => !prompt_command.unwrap_or("").contains("]1339;"),
        "zsh" => zsh_hooked,
        _ => false,
    }
}

/// bash's hooks, around an `inherited` `PROMPT_COMMAND`: first the end of the last command
/// (`BASH_MARKS_END`, which must read its status before anything else runs), `cwd` (the folder
/// report) unless the inherited one reports the folder already (`has_cwd`), the last command unless
/// it reports that already (a Termpaper inside a Termpaper's pane), the inherited one, and last the
/// prompt's marks (`BASH_MARKS_PROMPT`, after anything that sets the prompt). The marks are left out
/// when the inherited one prints them already.
fn bash_hooks(cwd: &str, has_cwd: bool, inherited: &str) -> Option<String> {
    let marks = !inherited.contains("]133;");
    let mut parts: Vec<&str> = Vec::new();
    if marks {
        parts.push(BASH_MARKS_END);
    }
    if !has_cwd {
        parts.push(cwd);
    }
    if !inherited.contains("]1339;") {
        parts.push(BASH_LAST_COMMAND);
    }
    if parts.is_empty() {
        return None;
    }
    if !inherited.is_empty() {
        parts.push(inherited);
    }
    if marks {
        parts.push(BASH_MARKS_PROMPT);
    }
    Some(parts.join(";"))
}

/// The shell's prompt marks (OSC 133, as src/command-history.ts and src/startup-input.ts read them),
/// in bash: `D;status` at each prompt after the first (the last command's end, with its status: the
/// `PROMPT_COMMAND`'s first `$?`, or the one `BASH_START_DIR` kept before it changed it), then
/// (`BASH_MARKS_PROMPT`) `A` at the prompt's start and `B` at its end, added to `PS1`, and `C` where
/// a command starts to run, added to `PS0` (bash 4.4 and later). An older bash (the Mac's 3.2) has no
/// `PS0`: its C comes from a DEBUG trap, set once at the first prompt where no DEBUG trap is set
/// already (with one of the user's, there is no C, so no command is taken), which marks the first
/// command after each prompt, `__termpaper_ready` set last in the `PROMPT_COMMAND`. A command of the
/// `PROMPT_COMMAND`'s own (`__termpaper_in_pc`: one of the commands its `;`, newlines, `|`, `||` and
/// `&&` separate, as bash-preexec tells them) is no command, and leaves the trap armed: a hook put after
/// Termpaper's (a `.bashrc`'s `PROMPT_COMMAND="$PROMPT_COMMAND; history -a"`, a theme's) runs after
/// the trap is armed, and took the C, the command typed next getting none (so it was not kept). After
/// an empty line, `BASH_MARKS_END` disarms it, so no later command of the `PROMPT_COMMAND` (one in a
/// `{ }`, say, which `__termpaper_in_pc` does not tell) takes it. A command typed that is one of the
/// `PROMPT_COMMAND`'s (`history -a`) takes no C either. A prompt that has marks of its own (Starship, oh-my-posh, an
/// editor's integration: `]133;` in it) is left as it is, and so is one already given them, so they
/// are added once; the user's own `PS1` and `PS0` are kept, after A and before B, and before C. A
/// mark sent twice by two integrations is harmless: the history takes a command from the last B to
/// the first C after it, and a second C or D finds nothing to take.
const BASH_MARKS_END: &str = r#"__termpaper_st=${__termpaper_st-$?}; unset __termpaper_ready; [ -z "${__termpaper_marked-}" ] || builtin printf '\e]133;D;%s\a' "$__termpaper_st"; __termpaper_marked=1; unset __termpaper_st"#;

/// See `BASH_MARKS_END`.
const BASH_MARKS_PROMPT: &str = r#"case "${PS1-}" in *']133;'*) ;; *) PS1='\[\e]133;A\a\]'"${PS1-}"'\[\e]133;B\a\]' ;; esac; case "${PS0-}" in *']133;'*) ;; *) PS0='\e]133;C\a'"${PS0-}" ;; esac; [ -n "${__termpaper_dbg+x}" ] || { __termpaper_dbg=; if (( BASH_VERSINFO[0] < 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] < 4) )) && [ -z "$(builtin trap -p DEBUG)" ]; then __termpaper_in_pc() { local nl=$'\n' r p; r=${PROMPT_COMMAND//$nl/;}; r=${r//&&/;}; r=${r//|/;}; r="$r;"; while [ -n "$r" ]; do p=${r%%;*}; r=${r#*;}; while :; do case "$p" in [[:space:]]*|[{\(][[:space:]]*) p=${p#?} ;; *[[:space:]]) p=${p%?} ;; *) break ;; esac; done; [ "$p" != "$1" ] || return 0; done; return 1; }; builtin trap '[ -z "${__termpaper_ready-}" ] || __termpaper_in_pc "$BASH_COMMAND" || { unset __termpaper_ready; builtin printf "\e]133;C\a"; }' DEBUG; fi; }; __termpaper_ready=1"#;

/// bash `PROMPT_COMMAND` that reports the working directory as a Windows path
/// (OSC 9;9): `cygpath -w` under Git Bash, `wslpath -w` under WSL, run only when
/// the folder changed since the last prompt. bash runs `PROMPT_COMMAND` before
/// readline takes the terminal, so a key pressed meanwhile is echoed by the
/// terminal driver: with a program run at every prompt (wslpath takes tens of
/// milliseconds), Enter held down echoed a blank line under each prompt in WSL. A conversion that
/// failed is not kept: the next prompt tries again.
const BASH_CWD_REPORT: &str = r#"[ "$PWD" = "${__termpaper_pwd-}" ] || { __termpaper_winpwd=$( { PATH=$PATH:/usr/bin; command -v cygpath >/dev/null && cygpath -w "$PWD"; } || wslpath -w "$PWD") && __termpaper_pwd=$PWD; }; printf "\e]9;9;%s\e\\" "${__termpaper_winpwd-}""#;

/// bash `PROMPT_COMMAND` on Linux and macOS: the working directory as OSC 7
/// (`file://host/path`), `%` and spaces percent-encoded. There is no Windows
/// path to make, so neither cygpath nor wslpath (which exist only on Windows).
const BASH_CWD_REPORT_POSIX: &str = r#"__termpaper_cwd=${PWD//%/%25}; builtin printf "\e]7;file://%s%s\e\\" "${HOSTNAME:-}" "${__termpaper_cwd// /%20}"; unset __termpaper_cwd"#;

/// Arguments and environment variables that make cmd, PowerShell and bash
/// report their working directory (OSC 9;9) at every prompt, which none does
/// by default. `prompt_env` is the inherited `PROMPT` variable. bash gets
/// `PROMPT_COMMAND` (ahead of any inherited one) and `WSLENV` so it also
/// reaches WSL bash. zsh (Linux, macOS) gets its report from Termpaper's
/// startup files instead (`spawn::launch::ZSH_ENV`, given to `spawn_shell`);
/// zsh on Windows (MSYS) gets none. Other shells (fish) get nothing; they are
/// expected to send OSC 7 or prompt marks themselves.
pub fn cwd_report_setup(
    shell: &str,
    prompt_env: Option<&str>,
) -> (Vec<String>, Vec<(String, String)>) {
    cwd_report_setup_with(
        shell,
        prompt_env,
        std::env::var("PROMPT_COMMAND").ok().as_deref(),
        std::env::var("WSLENV").ok().as_deref(),
    )
}

pub fn cwd_report_setup_with(
    shell: &str,
    prompt_env: Option<&str>,
    prompt_command: Option<&str>,
    wslenv: Option<&str>,
) -> (Vec<String>, Vec<(String, String)>) {
    cwd_report_setup_on(cfg!(windows), shell, prompt_env, prompt_command, wslenv)
}

/// `cwd_report_setup_with` for a host that is (`windows`) or is not Windows: bash on
/// Windows (Git Bash, WSL) reports a Windows path, elsewhere OSC 7.
fn cwd_report_setup_on(
    windows: bool,
    shell: &str,
    prompt_env: Option<&str>,
    prompt_command: Option<&str>,
    wslenv: Option<&str>,
) -> (Vec<String>, Vec<(String, String)>) {
    let stem = std::path::Path::new(shell)
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match stem.as_str() {
        "cmd" => {
            let base = prompt_env.unwrap_or("$P$G");
            if base.contains("]9;9;") {
                return (Vec::new(), Vec::new());
            }
            (
                Vec::new(),
                vec![("PROMPT".to_string(), format!("$E]9;9;$P$E\\{base}"))],
            )
        }
        "powershell" | "pwsh" => {
            let utf16: Vec<u8> = POWERSHELL_CWD_REPORT
                .encode_utf16()
                .flat_map(|unit| unit.to_le_bytes())
                .collect();
            let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
            (
                vec![
                    "-NoExit".to_string(),
                    "-EncodedCommand".to_string(),
                    encoded,
                ],
                Vec::new(),
            )
        }
        "bash" if !windows => {
            let inherited = prompt_command.unwrap_or("");
            let has_cwd = inherited.contains("]7;") || inherited.contains("]9;9;");
            let Some(command) = bash_hooks(BASH_CWD_REPORT_POSIX, has_cwd, inherited) else {
                return (Vec::new(), Vec::new());
            };
            (Vec::new(), vec![("PROMPT_COMMAND".to_string(), command)])
        }
        "bash" => {
            let inherited = prompt_command.unwrap_or("");
            let Some(command) = bash_hooks(BASH_CWD_REPORT, inherited.contains("]9;9;"), inherited)
            else {
                return (Vec::new(), Vec::new());
            };
            // Into WSL too: the hooks, and the pane's token for its last-command report.
            let mut wslenv = wslenv.filter(|w| !w.is_empty()).unwrap_or("").to_string();
            for name in ["PROMPT_COMMAND", HISTORY_TOKEN] {
                if !wslenv.split(':').any(|e| e.split('/').next() == Some(name)) {
                    if !wslenv.is_empty() {
                        wslenv.push(':');
                    }
                    wslenv.push_str(name);
                }
            }
            (
                Vec::new(),
                vec![
                    ("PROMPT_COMMAND".to_string(), command),
                    ("WSLENV".to_string(), wslenv),
                ],
            )
        }
        _ => (Vec::new(), Vec::new()),
    }
}

/// bash's `PROMPT_COMMAND` prefix that enters `TERMPAPER_START_DIR` (`~` as bash's own home) once, at
/// the first prompt, and forgets it: before the first prompt, after the shell's startup files.
/// The last command's status is kept first (`__termpaper_st`), for the prompt marks' D
/// (`BASH_MARKS_END`), which this test would otherwise change.
const BASH_START_DIR: &str = r#"__termpaper_st=$?; [ -n "${TERMPAPER_START_DIR-}" ] && { cd -- "${TERMPAPER_START_DIR/#\~/$HOME}" 2>/dev/null; unset TERMPAPER_START_DIR; }"#;

/// Whether a pane's folder `dir` is one bash on a Windows host (`windows`; WSL's bash, Git Bash) must
/// enter itself: a POSIX path (`/home/me`, `/c/x`, `~`, `~/x`), which is no Windows folder for the
/// process to start in (it fell back to the app's folder). A Windows folder (`C:\x`, `\\wsl$\...`) is
/// the process's, which both map (`/mnt/c/x`, `/c/x`).
fn bash_enters_itself(windows: bool, shell: &str, dir: &str) -> bool {
    // The program's name after either separator: a Windows path's, on any host (its tests).
    let name = shell
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(shell)
        .to_lowercase();
    let stem = name.strip_suffix(".exe").unwrap_or(&name);
    let dir = dir.trim();
    windows && stem == "bash" && (dir.starts_with('/') || dir == "~" || dir.starts_with("~/"))
}

/// `env` (the shell's added variables) with what makes bash enter `dir` at its first prompt
/// (`BASH_START_DIR`): ahead of its `PROMPT_COMMAND` (the one set here, else `prompt_command`, the
/// inherited one), and passed into WSL (`WSLENV`, else `wslenv`).
fn with_bash_start_dir(
    mut env: Vec<(String, String)>,
    dir: &str,
    prompt_command: Option<&str>,
    wslenv: Option<&str>,
) -> Vec<(String, String)> {
    let take = |env: &mut Vec<(String, String)>, key: &str| {
        env.iter()
            .position(|(k, _)| k == key)
            .map(|i| env.remove(i).1)
    };
    let pc = take(&mut env, "PROMPT_COMMAND").or(prompt_command.map(str::to_string));
    let pc = match pc.filter(|p| !p.is_empty()) {
        Some(p) => format!("{BASH_START_DIR};{p}"),
        None => BASH_START_DIR.to_string(),
    };
    let mut list = take(&mut env, "WSLENV")
        .or(wslenv.map(str::to_string))
        .unwrap_or_default();
    for name in ["PROMPT_COMMAND", "TERMPAPER_START_DIR", HISTORY_TOKEN] {
        if !list.split(':').any(|e| e.split('/').next() == Some(name)) {
            if !list.is_empty() {
                list.push(':');
            }
            list.push_str(name);
        }
    }
    env.push(("PROMPT_COMMAND".to_string(), pc));
    env.push(("WSLENV".to_string(), list));
    env.push(("TERMPAPER_START_DIR".to_string(), dir.trim().to_string()));
    env
}

/// Runs `shell` for a pane, in `cwd` (see `start_dir`), reporting its folder at every prompt.
/// `zsh_dotdir` is the folder of Termpaper's zsh startup files (`spawn::launch::install_scripts`),
/// which zsh off Windows starts with for its report; without it zsh starts with no report.
/// The tests' form of `spawn_shell_with`: a shell with no arguments of its own.
#[cfg(test)]
pub fn spawn_shell(
    shell: &str,
    rows: u16,
    cols: u16,
    cwd: Option<&str>,
    extra_env: &[(String, String)],
    zsh_dotdir: Option<&std::path::Path>,
) -> Result<(PtySession, Box<dyn Read + Send>), Box<dyn std::error::Error>> {
    spawn_shell_with(shell, &[], rows, cols, cwd, extra_env, zsh_dotdir)
}

/// `spawn_shell` with `shell_args` from its shells file (shell_config.rs) before Termpaper's own
/// (PowerShell's `-NoExit -EncodedCommand`, which must come last).
pub fn spawn_shell_with(
    shell: &str,
    shell_args: &[String],
    rows: u16,
    cols: u16,
    cwd: Option<&str>,
    extra_env: &[(String, String)],
    zsh_dotdir: Option<&std::path::Path>,
) -> Result<(PtySession, Box<dyn Read + Send>), Box<dyn std::error::Error>> {
    use crate::spawn::launch;
    let mut cmd = CommandBuilder::new(shell);
    cmd.args(shell_args);
    let (args, mut env) = cwd_report_setup(shell, std::env::var("PROMPT").ok().as_deref());
    if let Some(dir) =
        zsh_dotdir.filter(|_| !cfg!(windows) && launch::kind_of(shell) == launch::ShellKind::Zsh)
    {
        env.extend(launch::zsh_startup(
            shell,
            dir,
            std::env::var("ZDOTDIR").ok().as_deref(),
        ));
    }
    // bash on Windows given a POSIX folder enters it itself; any other folder is the process's.
    let bash_dir = cwd.filter(|d| bash_enters_itself(cfg!(windows), shell, d));
    if let Some(dir) = bash_dir {
        env = with_bash_start_dir(
            env,
            dir,
            std::env::var("PROMPT_COMMAND").ok().as_deref(),
            std::env::var("WSLENV").ok().as_deref(),
        );
    }
    cmd.args(&args);
    // A run's own variables (its WebView2 data folder, the self-test's) are not the shell's.
    for (key, _) in std::env::vars_os() {
        match crate::self_test::shell_env_now(&key.to_string_lossy()) {
            crate::self_test::ShellEnv::Keep => {}
            crate::self_test::ShellEnv::Remove => cmd.env_remove(key),
            crate::self_test::ShellEnv::Set(value) => cmd.env(key, value),
        }
    }
    for (key, value) in env.iter().chain(extra_env) {
        cmd.env(key, value);
    }
    // A folder that no longer exists falls back to the default rather than failing the spawn.
    let process_dir = cwd.filter(|_| bash_dir.is_none());
    if let Some(dir) = process_dir.and_then(|d| start_dir(d, home_dir().as_deref(), |p| p.is_dir()))
    {
        cmd.cwd(dir);
    }
    spawn(cmd, rows, cols)
}

/// The user's home folder: `HOME`, else (Windows) `USERPROFILE`.
fn home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|h| !h.is_empty())
        .map(std::path::PathBuf::from)
}

/// The folder a shell starts in for a pane's folder `dir` (its starting folder, or the folder it was
/// last in): `~` and `~/...` (or `~\...`) in `home`; None when it is not a folder (`is_dir`), for the
/// default.
fn start_dir(
    dir: &str,
    home: Option<&std::path::Path>,
    is_dir: impl Fn(&std::path::Path) -> bool,
) -> Option<std::path::PathBuf> {
    let dir = dir.trim();
    let path = match dir.strip_prefix('~') {
        Some("") => home?.to_path_buf(),
        Some(rest) if rest.starts_with('/') || rest.starts_with('\\') => {
            home?.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => std::path::PathBuf::from(dir),
    };
    (!dir.is_empty() && is_dir(&path)).then_some(path)
}

/// Runs `cmd` in a new pseudo terminal of `rows` by `cols`.
pub fn spawn(
    cmd: CommandBuilder,
    rows: u16,
    cols: u16,
) -> Result<(PtySession, Box<dyn Read + Send>), Box<dyn std::error::Error>> {
    let size = PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    // Windows: Termpaper's own ConPTY layer (conpty.rs), whose handles a restart can hand over.
    // The pseudo console starts its host: found here, for the log, even with other spawns under way.
    #[cfg(windows)]
    let (console, host) = crate::conpty_host::with_new_host(|| crate::conpty::Console::open(size));
    #[cfg(windows)]
    let console = console?;
    #[cfg(not(windows))]
    let (pair, host) = crate::conpty_host::with_new_host(|| native_pty_system().openpty(size));
    #[cfg(not(windows))]
    let pair = pair?;

    // Children inherit our "ignore Ctrl+C" flag. If whatever launched us set it,
    // ConPTY's Ctrl+C would never interrupt programs run from the shell, so clear it.
    #[cfg(windows)]
    {
        extern "system" {
            fn SetConsoleCtrlHandler(handler: usize, add: i32) -> i32;
        }
        // SAFETY: a null handler with add = FALSE only clears this process's ignore-Ctrl+C flag.
        unsafe {
            SetConsoleCtrlHandler(0, 0);
        }
    }

    // An AppImage's run: the pane gets the environment as it was before the AppImage's own (appimage.rs),
    // except where the command sets a variable of its own (a -w caller's).
    #[cfg(target_os = "linux")]
    let mut cmd = cmd;
    #[cfg(target_os = "linux")]
    for (name, value) in crate::appimage::changes() {
        let inherited = cmd.get_env(name).map(|v| v.to_os_string()) == std::env::var_os(name);
        if inherited {
            match value {
                Some(value) => cmd.env(name, value),
                None => cmd.env_remove(name),
            }
        }
    }
    // In the Flatpak, the user's shells and commands are the host's (flatpak.rs).
    #[cfg(target_os = "linux")]
    let (cmd, host_pane) = if crate::flatpak::sandboxed() {
        let (cmd, pane) = crate::flatpak::host_command(&cmd)?;
        (cmd, Some(pane))
    } else {
        (cmd, None)
    };
    #[cfg(not(target_os = "linux"))]
    let host_pane: Option<crate::flatpak::HostPane> = None;
    #[cfg(windows)]
    let (child, master): (Box<dyn Child + Send + Sync>, Box<dyn MasterPty + Send>) = (
        Box::new(console.spawn(&cmd)?),
        Box::new(crate::conpty::Master(console.clone())),
    );
    #[cfg(not(windows))]
    let (child, master) = {
        let child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);
        (child, pair.master)
    };

    let reader = master.try_clone_reader()?;
    let writer = master.take_writer()?;

    Ok((
        PtySession {
            writer,
            #[cfg(windows)]
            console: Some(console),
            master,
            killer: Killer::new(child.clone_killer(), child.process_id()),
            child: Some(child),
            pending_reader: None,
            owner: Default::default(),
            resized: 0,
            host,
            exit_notice: None,
            history_token: None,
            host_pane,
        },
        reader,
    ))
}

/// Commands for tests, the same on every platform.
#[cfg(test)]
pub(crate) mod test_commands {
    use portable_pty::CommandBuilder;

    /// `text` run by cmd.exe (Windows) or sh.
    pub fn script(text: &str) -> CommandBuilder {
        let (shell, flag) = if cfg!(windows) {
            ("cmd.exe", "/c")
        } else {
            ("sh", "-c")
        };
        let mut cmd = CommandBuilder::new(shell);
        cmd.args([flag, text]);
        cmd
    }

    /// `windows` on Windows, `posix` elsewhere.
    pub fn either(windows: &str, posix: &str) -> CommandBuilder {
        script(if cfg!(windows) { windows } else { posix })
    }

    /// A child that runs for 30 s and never reads its input.
    pub fn long_running() -> CommandBuilder {
        either("ping -n 30 127.0.0.1 >nul", "sleep 30")
    }

    /// The same, started directly (no shell between): killing it ends it, so its console host goes.
    #[cfg_attr(not(windows), allow(dead_code))] // for a Windows test
    pub fn long_running_direct() -> CommandBuilder {
        let mut cmd = CommandBuilder::new(if cfg!(windows) { "ping.exe" } else { "sleep" });
        if cfg!(windows) {
            cmd.args(["-n", "30", "127.0.0.1"]);
        } else {
            cmd.arg("30");
        }
        cmd
    }
}

/// Reads from `reader` in a loop, calling `on_data` for each chunk and `on_exit` when done.
/// This is the testable core of the read loop — no Tokio runtime required.
pub fn read_loop(
    mut reader: Box<dyn Read + Send>,
    mut on_data: impl FnMut(&[u8]) + Send + 'static,
    on_exit: impl FnOnce() + Send + 'static,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = vec![0u8; crate::flow::READ_CHUNK];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => on_data(&buf[..n]),
                Err(_) => break,
            }
        }
        // Done with `on_data` first: whatever it does at the end (a session's transform gives back what
        // it held) happens before the exit.
        drop(on_data);
        on_exit();
    })
}

/// Ends a session's child; shared by the session and its waiter thread.
#[derive(Clone)]
pub struct Killer(std::sync::Arc<std::sync::Mutex<KillState>>);

struct KillState {
    #[cfg_attr(unix, allow(dead_code))]
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
    /// Set by the waiter as it reaps the child, under the lock signals are sent
    /// under, so a reaped (and possibly reused) pid is never signaled.
    reaped: bool,
}

/// How long a POSIX child gets to act on SIGHUP before SIGKILL (as
/// portable-pty's own `Child::kill`).
#[cfg(unix)]
const HANGUP_GRACE: Duration = Duration::from_millis(200);

impl Killer {
    pub fn new(killer: Box<dyn ChildKiller + Send + Sync>, pid: Option<u32>) -> Self {
        Self(std::sync::Arc::new(std::sync::Mutex::new(KillState {
            killer,
            pid,
            reaped: false,
        })))
    }

    /// The child's pid, unless it was reaped (and the pid may be another's).
    pub fn pid(&self) -> Option<u32> {
        let state = crate::session::lock(&self.0);
        state.pid.filter(|_| !state.reaped)
    }

    /// Ends the child, unless the waiter has already reaped it. On POSIX it
    /// gets SIGHUP, then SIGKILL if not reaped within `HANGUP_GRACE`; this
    /// blocks for up to that long.
    pub fn kill(&self) {
        #[cfg(windows)]
        {
            let mut state = crate::session::lock(&self.0);
            if !state.reaped {
                // Fails only for a process already ended (access denied once it has exited):
                // nothing to do then.
                let _ = state.killer.kill();
            }
        }
        #[cfg(unix)]
        {
            if !self.signal(libc::SIGHUP) {
                return;
            }
            let deadline = std::time::Instant::now() + HANGUP_GRACE;
            while std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
                if crate::session::lock(&self.0).reaped {
                    return;
                }
            }
            self.signal(libc::SIGKILL);
        }
    }

    /// Ends a child no waiter thread owns (its output never started), and reaps
    /// it: no zombie is left, and the grace ends as soon as it has gone.
    pub fn kill_unwatched(&self, mut child: Box<dyn Child + Send + Sync>) {
        #[cfg(windows)]
        {
            self.kill();
            let _ = child.wait();
            crate::session::lock(&self.0).reaped = true;
        }
        #[cfg(unix)]
        {
            // Reaped under the lock signals are sent under, as `reap` does.
            let gone = |child: &mut Box<dyn Child + Send + Sync>| {
                let mut state = crate::session::lock(&self.0);
                if !state.reaped && matches!(child.try_wait(), Ok(Some(_))) {
                    state.reaped = true;
                }
                state.reaped
            };
            if !self.signal(libc::SIGHUP) {
                return;
            }
            let deadline = std::time::Instant::now() + HANGUP_GRACE;
            while std::time::Instant::now() < deadline {
                if gone(&mut child) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            self.signal(libc::SIGKILL);
            let mut state = crate::session::lock(&self.0);
            let _ = child.wait();
            state.reaped = true;
        }
    }

    /// Sends `signal` to the child's process group (it leads one, from
    /// `setsid`), or to the child if that fails, unless the child was reaped:
    /// false then, or with no pid. The group, so a program the shell runs that
    /// also ignores SIGHUP goes too and stops holding the terminal open.
    #[cfg(unix)]
    fn signal(&self, signal: libc::c_int) -> bool {
        let state = crate::session::lock(&self.0);
        match state.pid {
            Some(pid) if !state.reaped => {
                let pid = pid as libc::pid_t;
                // SAFETY: kill(2) takes plain integers; the pid is not reaped (checked under the lock
                // the reap takes), so it is still the child's.
                unsafe {
                    if libc::kill(-pid, signal) != 0 {
                        libc::kill(pid, signal);
                    }
                }
                true
            }
            _ => false,
        }
    }

    /// Waits for the child to exit and reaps it; its exit code, None if unknown.
    /// On POSIX the exit is awaited without reaping (`WNOWAIT`), and the reap
    /// and `reaped` happen together under the lock, so `kill` never signals a
    /// pid that is free for reuse.
    pub fn reap(&self, child: &mut (dyn Child + Send + Sync)) -> Option<u32> {
        #[cfg(unix)]
        if let Some(pid) = child.process_id() {
            loop {
                // SAFETY: siginfo_t is plain C data, valid zeroed; waitid writes only into `info`.
                let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
                let r = unsafe {
                    libc::waitid(
                        libc::P_PID,
                        pid as libc::id_t,
                        &mut info,
                        libc::WEXITED | libc::WNOWAIT,
                    )
                };
                if r == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
                    break;
                }
            }
            let mut state = crate::session::lock(&self.0);
            let code = child.wait().ok().map(|status| status.exit_code());
            state.reaped = true;
            return code;
        }
        // Windows: the process handle keeps the pid from reuse until dropped.
        let code = child.wait().ok().map(|status| status.exit_code());
        crate::session::lock(&self.0).reaped = true;
        code
    }

    /// Whether the child has been reaped (so its terminal is the session's alone to close).
    #[cfg(unix)]
    pub fn reaped(&self) -> bool {
        crate::session::lock(&self.0).reaped
    }

    /// Records that the child was reaped elsewhere.
    #[cfg(all(test, unix))]
    pub fn mark_reaped(&self) {
        crate::session::lock(&self.0).reaped = true;
    }
}

/// How long the exit waits, after the pseudo console closed, for the rest of
/// the output to be read.
const DRAIN_LIMIT: Duration = Duration::from_secs(2);

/// Reads a session's output on one thread and waits for its child on another.
/// ConPTY gives the reader no end of file while the pseudo console is open, so
/// when the child exits the waiter calls `teardown`, which must drop the
/// session's master; it then waits for the reader to end (at most
/// `DRAIN_LIMIT`) so all output comes before `on_exit` gets the exit code,
/// None if it could not be read.
pub fn watch(
    mut child: Box<dyn Child + Send + Sync>,
    killer: Killer,
    reader: Box<dyn Read + Send>,
    on_data: impl FnMut(&[u8]) + Send + 'static,
    teardown: impl FnOnce() + Send + 'static,
    on_exit: impl FnOnce(Option<u32>) + Send + 'static,
) -> std::thread::JoinHandle<()> {
    let (done_tx, done) = std::sync::mpsc::channel::<()>();
    read_loop(reader, on_data, move || {
        let _ = done_tx.send(());
    });
    std::thread::spawn(move || {
        let code = killer.reap(child.as_mut());
        drop(child);
        teardown();
        let _ = done.recv_timeout(DRAIN_LIMIT);
        on_exit(code);
    })
}

/// What the window is sent for `out`, through its channel: output as raw
/// bytes (one copy, no JSON), the rest as small JSON objects the window tells
/// apart from them (`{"foreground": pgid, "shell": bool}`, `{"held": true}`, `{"checkpoint": true}`,
/// `{"exit": code}`).
pub fn channel_message(out: crate::session::Out) -> tauri::ipc::InvokeResponseBody {
    use crate::session::Out;
    use tauri::ipc::InvokeResponseBody::{Json, Raw};
    match out {
        Out::Data(data) => Raw(data),
        Out::Foreground(pgid, shell) => {
            Json(serde_json::json!({ "foreground": pgid, "shell": shell }).to_string())
        }
        Out::Held => Json(serde_json::json!({ "held": true }).to_string()),
        Out::Checkpoint => Json(serde_json::json!({ "checkpoint": true }).to_string()),
        Out::Exit(code) => Json(serde_json::json!({ "exit": code }).to_string()),
    }
}

/// Sends a session's output, its exit (with the exit code, null if unknown),
/// a new foreground group, and the end of its output before a move, through
/// the channel of the window showing it, in order.
pub fn channel_emitter(
    channel: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
) -> crate::session::Emit {
    std::sync::Arc::new(move |out| {
        // It never fails: on Windows the app's channel interceptor posts each message until it goes, and
        // elsewhere a post fails only once the event loop has closed (channel_post).
        let _ = channel.send(channel_message(out));
    })
}

/// Starts sending a session's output, and its exit when its child exits,
/// through `emit` (the window's channel, `epoch`); while it moves to another
/// window they are held, see `SessionManager::flush`. False if already started.
pub fn start_session(
    app_handle: tauri::AppHandle,
    manager: &crate::session::SessionManager,
    session_id: String,
    emit: crate::session::Emit,
    epoch: u64,
    cursor: Option<(u16, u16)>,
) -> Result<bool, crate::session::SessionError> {
    #[cfg(unix)]
    let (sid, ah) = (session_id.clone(), app_handle.clone());
    // ConPTY's questions at the start, answered at once with the pane's cursor (conpty_hello.rs).
    #[cfg(windows)]
    let mut hello = {
        let (row, col) = cursor.unwrap_or((1, 1));
        (
            crate::conpty_hello::Hello::new(row, col),
            manager.input_of(&session_id)?,
            session_id.clone(),
        )
    };
    #[cfg(not(windows))]
    let _ = cursor;
    #[cfg(not(unix))]
    let _ = app_handle;
    // ConPTY echoes what is written to stdin, input messages included: strip the
    // echoes of the frames this session was sent, and nothing else.
    let mut stripper = EchoStripper::with_log(manager.echo_log(&session_id)?);
    let mut last_pgid: Option<i32> = None;
    // The stripper may hold the start of an echo: idle ticks while it does show it once output is
    // quiet, and the end of the output shows it before the exit.
    let wanted = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let holding = wanted.clone();
    manager.start_with_ticks(
        &session_id,
        move |chunk| {
            use crate::session::Chunk;
            let data = match chunk {
                Chunk::Data(data) => data,
                Chunk::Idle | Chunk::End => {
                    let held = if matches!(chunk, Chunk::End) {
                        stripper.finish()
                    } else {
                        stripper.process(&[])
                    };
                    holding.store(stripper.holding(), std::sync::atomic::Ordering::SeqCst);
                    return read_outputs(None, &mut last_pgid, held);
                }
            };
            // A new foreground process group lapses the pane's handshake scopes (RFC 6.6).
            // Checked before this read's output is sent: a program's first output is
            // usually its sc, and the scope must open under the program's group, not the shell's.
            #[cfg(unix)]
            let pgid = {
                use tauri::Manager;
                // With whether it is the pane's own process's group (the shell's), which the window's
                // keyboard modes go back to the shell's with (src/keys/modes.ts).
                ah.state::<crate::session::SessionManager>()
                    .with_session(&sid, |s| {
                        // None for a Flatpak pane: its shell's group is the host's, not known here.
                        let shell = s.killer.pid();
                        s.foreground()
                            .map(|g| (g, shell.is_some_and(|p| p as i32 == g)))
                    })
                    .ok()
                    .flatten()
            };
            #[cfg(not(unix))]
            let pgid = None;
            #[cfg(windows)]
            let answered = {
                let (hello, input, id) = &mut hello;
                let (pass, answers) = hello.read(data);
                if !answers.is_empty() {
                    crate::pty_capture::input(id, &answers);
                    // Queued whole on the session's input; a failure (its input closed) is said.
                    if let Err(e) = input.write(&answers) {
                        crate::applog::warn(&format!(
                            "session {id}: ConPTY's questions were not answered: {e}"
                        ));
                    }
                }
                pass
            };
            #[cfg(windows)]
            let data: &[u8] = &answered;
            let outs = read_outputs(pgid, &mut last_pgid, stripper.process(data));
            holding.store(stripper.holding(), std::sync::atomic::Ordering::SeqCst);
            outs
        },
        Some(crate::session::Ticks {
            every: crate::echo_strip::IDLE_FLUSH,
            wanted,
        }),
        emit,
        epoch,
    )
}

/// What one read sends the window: the foreground process group first, if it
/// changed (`last` is the one sent before), with whether it is the shell's, then the output, if any.
pub fn read_outputs(
    pgid: Option<(i32, bool)>,
    last: &mut Option<i32>,
    clean: Vec<u8>,
) -> Vec<crate::session::Out> {
    use crate::session::Out;
    let mut outs = Vec::new();
    if let Some((p, shell)) = pgid.filter(|&(p, _)| Some(p) != *last) {
        *last = Some(p);
        outs.push(Out::Foreground(p, shell));
    }
    if !clean.is_empty() {
        outs.push(Out::Data(clean));
    }
    outs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Out;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    #[test]
    fn only_a_shell_whose_hook_takes_the_token_out_is_given_it() {
        for shell in ["powershell.exe", "/usr/bin/pwsh", "/bin/bash"] {
            assert!(takes_history_token_with(shell, false, None), "{shell}");
        }
        assert!(takes_history_token_with("/bin/zsh", true, None));
        // zsh without Termpaper's startup files, and shells with no hook at all.
        for shell in [
            "/bin/zsh",
            "cmd.exe",
            "/usr/bin/fish",
            "nu",
            "/bin/sh",
            "dash",
        ] {
            assert!(!takes_history_token_with(shell, false, None), "{shell}");
        }
        // bash whose inherited PROMPT_COMMAND reports the last command already: the hook is not added.
        assert!(!takes_history_token_with(
            "/bin/bash",
            false,
            Some("printf '\\e]1339;last-command;x;y\\e\\\\'")
        ));
        // bash before 4 takes the token out before its version is looked at.
        assert!(BASH_LAST_COMMAND.starts_with(
            r#"[ -z "${TERMPAPER_HISTORY_TOKEN+x}" ] || { __termpaper_tk=$TERMPAPER_HISTORY_TOKEN; unset TERMPAPER_HISTORY_TOKEN; }; [ "${BASH_VERSINFO-0}" -lt 4 ]"#
        ));
    }

    #[test]
    fn bash_on_windows_enters_a_posix_folder_itself() {
        for dir in ["/home/me", "/c/Users", "~", "~/code", " /tmp "] {
            assert!(
                bash_enters_itself(true, "C:\\Windows\\System32\\bash.exe", dir),
                "{dir}"
            );
            assert!(
                bash_enters_itself(true, "C:/Program Files/Git/bin/bash.exe", dir),
                "{dir}"
            );
            assert!(
                !bash_enters_itself(false, "/bin/bash", dir),
                "{dir} off Windows"
            );
            assert!(
                !bash_enters_itself(true, "pwsh.exe", dir),
                "{dir} in PowerShell"
            );
        }
        for dir in ["C:\\x", "D:/x", "\\\\wsl$\\Ubuntu\\home", "~other"] {
            assert!(!bash_enters_itself(true, "bash.exe", dir), "{dir}");
        }
        // Ahead of the cwd report, passed into WSL, with the folder.
        let (_, env) = cwd_report_setup_on(true, "bash.exe", None, None, None);
        let env = with_bash_start_dir(env, " ~/code ", None, None);
        let pc = env_of(&env, "PROMPT_COMMAND").unwrap();
        assert!(
            pc.starts_with(&format!(
                "{BASH_START_DIR};{BASH_MARKS_END};{BASH_CWD_REPORT}"
            )),
            "{pc}"
        );
        assert_eq!(
            env_of(&env, "WSLENV").as_deref(),
            Some("PROMPT_COMMAND:TERMPAPER_HISTORY_TOKEN:TERMPAPER_START_DIR")
        );
        assert_eq!(
            env_of(&env, "TERMPAPER_START_DIR").as_deref(),
            Some("~/code")
        );
        // No report of ours (the inherited one reports already): ahead of the inherited one.
        let env = with_bash_start_dir(Vec::new(), "/x", Some("mine"), Some("A/p"));
        assert_eq!(
            env_of(&env, "PROMPT_COMMAND"),
            Some(format!("{BASH_START_DIR};mine"))
        );
        assert_eq!(
            env_of(&env, "WSLENV").as_deref(),
            Some("A/p:PROMPT_COMMAND:TERMPAPER_START_DIR:TERMPAPER_HISTORY_TOKEN")
        );
    }

    /// The start prefix, run by a real bash: it enters the folder (`~` as bash's home) once, and a
    /// folder that does not exist leaves bash where it is.
    #[test]
    #[cfg(unix)]
    fn the_bash_start_prefix_enters_the_folder_once() {
        let run = |dir: &str| {
            let out = std::process::Command::new("bash")
                .arg("--norc")
                .arg("-c")
                .arg(format!(
                    "cd /; {BASH_START_DIR}; pwd; cd /; {BASH_START_DIR}; pwd; echo \"left=${{TERMPAPER_START_DIR-unset}}\""
                ))
                .env("TERMPAPER_START_DIR", dir)
                .env("HOME", "/tmp")
                .output()
                .expect("bash");
            String::from_utf8_lossy(&out.stdout).to_string()
        };
        assert_eq!(run("/etc"), "/etc\n/\nleft=unset\n");
        assert_eq!(run("~"), "/tmp\n/\nleft=unset\n");
        assert_eq!(run("/nonexistent/x"), "/\n/\nleft=unset\n");
    }

    #[test]
    fn a_pane_starts_in_its_folder_with_tilde_for_home_and_the_default_for_none() {
        let home = Path::new("/home/me");
        let any = |_: &Path| true;
        assert_eq!(
            start_dir("/srv/x", Some(home), any),
            Some(PathBuf::from("/srv/x"))
        );
        assert_eq!(start_dir("~", Some(home), any), Some(home.to_path_buf()));
        assert_eq!(
            start_dir("~/code", Some(home), any),
            Some(home.join("code"))
        );
        assert_eq!(
            start_dir("~\\code", Some(home), any),
            Some(home.join("code"))
        );
        assert_eq!(
            start_dir(" ~/code ", Some(home), any),
            Some(home.join("code"))
        );
        // `~user` is not expanded; no home, no folder; a folder that is not one gives the default.
        assert_eq!(
            start_dir("~other", Some(home), any),
            Some(PathBuf::from("~other"))
        );
        assert_eq!(start_dir("~/code", None, any), None);
        assert_eq!(start_dir("/gone", Some(home), |_| false), None);
        assert_eq!(start_dir("", Some(home), any), None);
    }

    #[test]
    fn a_new_foreground_group_goes_before_the_output_read_with_it() {
        let mut last = None;
        assert_eq!(
            read_outputs(Some((7, true)), &mut last, b"sc".to_vec()),
            vec![Out::Foreground(7, true), Out::Data(b"sc".to_vec())]
        );
        assert_eq!(
            read_outputs(Some((7, true)), &mut last, b"more".to_vec()),
            vec![Out::Data(b"more".to_vec())]
        );
        assert_eq!(
            read_outputs(Some((9, false)), &mut last, Vec::new()),
            vec![Out::Foreground(9, false)]
        );
        assert_eq!(
            read_outputs(None, &mut last, b"x".to_vec()),
            vec![Out::Data(b"x".to_vec())]
        );
        assert_eq!(read_outputs(None, &mut last, Vec::new()), vec![]);
    }

    #[test]
    #[cfg_attr(not(windows), ignore = "Windows paths, which are not paths elsewhere")]
    fn cmd_prompt_gets_cwd_report_prefix() {
        let (args, env) = cwd_report_setup("C:\\Windows\\System32\\CMD.EXE", None);
        assert!(args.is_empty());
        assert_eq!(
            env,
            vec![("PROMPT".to_string(), "$E]9;9;$P$E\\$P$G".to_string())]
        );
    }

    #[test]
    fn cmd_keeps_an_inherited_prompt() {
        let (_, env) = cwd_report_setup("cmd.exe", Some("[$T] $P$G"));
        assert_eq!(env[0].1, "$E]9;9;$P$E\\[$T] $P$G");
        let (_, env) = cwd_report_setup("cmd.exe", Some(&env[0].1.clone()));
        assert!(env.is_empty(), "already reporting, so left alone");
    }

    #[test]
    #[cfg_attr(not(windows), ignore = "Windows paths, which are not paths elsewhere")]
    fn powershell_gets_an_encoded_prompt_wrapper() {
        for shell in [
            "powershell.exe",
            "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
        ] {
            let (args, env) = cwd_report_setup(shell, None);
            assert!(env.is_empty());
            assert_eq!(&args[..2], &["-NoExit", "-EncodedCommand"]);
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&args[2])
                .unwrap();
            let units: Vec<u16> = bytes
                .chunks(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            assert_eq!(String::from_utf16(&units).unwrap(), POWERSHELL_CWD_REPORT);
        }
    }

    #[test]
    fn other_shells_are_left_alone() {
        assert_eq!(
            cwd_report_setup("/bin/zsh", Some("$P$G")),
            (Vec::new(), Vec::new())
        );
    }

    fn env_of(env: &[(String, String)], key: &str) -> Option<String> {
        env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }

    #[test]
    #[cfg_attr(not(windows), ignore = "Windows paths, which are not paths elsewhere")]
    fn bash_reports_cwd_on_windows() {
        let (args, env) = cwd_report_setup_on(true, "bash.exe", None, None, None);
        assert!(args.is_empty());
        let pc = env_of(&env, "PROMPT_COMMAND").expect("PROMPT_COMMAND");
        assert!(pc.contains("]9;9;"), "{pc}");
        assert!(pc.contains("cygpath -w"), "{pc}");
        assert!(pc.contains("wslpath -w"), "{pc}");
        assert!(!pc.ends_with(';'), "{pc}");
        assert_eq!(
            env_of(&env, "WSLENV").as_deref(),
            Some("PROMPT_COMMAND:TERMPAPER_HISTORY_TOKEN")
        );
        // Also picked by full path and for the Git Bash launcher name.
        let (_, env) = cwd_report_setup_on(
            true,
            r"C:\Program Files\Git\usr\bin\bash.exe",
            None,
            None,
            None,
        );
        assert!(env_of(&env, "PROMPT_COMMAND").is_some());
    }

    #[test]
    fn bash_reports_cwd_as_osc7_elsewhere_and_never_runs_wslpath() {
        let (args, env) = cwd_report_setup_on(false, "/bin/bash", None, None, Some("X"));
        assert!(args.is_empty());
        let pc = env_of(&env, "PROMPT_COMMAND").expect("PROMPT_COMMAND");
        assert!(pc.contains("]7;file://"), "{pc}");
        assert!(!pc.contains("wslpath") && !pc.contains("cygpath"), "{pc}");
        assert!(!pc.contains("]9;9;"), "{pc}");
        assert!(env_of(&env, "WSLENV").is_none(), "{env:?}");
        // An inherited one runs after it; one already reporting is left alone.
        let (_, env) = cwd_report_setup_on(false, "/bin/bash", None, Some("history -a"), None);
        assert!(env_of(&env, "PROMPT_COMMAND")
            .unwrap()
            .ends_with(&format!(";history -a;{BASH_MARKS_PROMPT}")));
        // One reporting the folder already gets the last command's report alone; one reporting both, nothing.
        let inherited = r#"printf "\e]7;file://h/x\e\\""#;
        let (_, env) = cwd_report_setup_on(false, "/bin/bash", None, Some(inherited), None);
        let pc = env_of(&env, "PROMPT_COMMAND").expect("PROMPT_COMMAND");
        assert_eq!(
            pc,
            format!("{BASH_MARKS_END};{BASH_LAST_COMMAND};{inherited};{BASH_MARKS_PROMPT}")
        );
        let both = format!("{inherited}; printf '\\e]1339;last-command;x\\e\\\\'");
        let (_, env) = cwd_report_setup_on(false, "/bin/bash", None, Some(&both), None);
        assert_eq!(
            env_of(&env, "PROMPT_COMMAND").unwrap(),
            format!("{BASH_MARKS_END};{both};{BASH_MARKS_PROMPT}")
        );
        // One reporting all three (a Termpaper in a Termpaper's pane): left alone.
        let all = format!("{both}; printf '\\e]133;A\\a'");
        let (_, env) = cwd_report_setup_on(false, "/bin/bash", None, Some(&all), None);
        assert!(env.is_empty());
    }

    /// The Windows report, run by a real bash (`wslpath` a function counting its calls):
    /// the path is made only when the folder changed, and every prompt reports it.
    #[test]
    #[cfg(unix)]
    fn the_windows_bash_report_converts_the_folder_only_when_it_changes() {
        let script = format!(
            "cygpath() {{ return 1; }}; wslpath() {{ echo call >&2; echo \"C:\\\\at$2\"; }}; \
             cd /; {BASH_CWD_REPORT}; {BASH_CWD_REPORT}; {BASH_CWD_REPORT}; cd /tmp; {BASH_CWD_REPORT}; {BASH_CWD_REPORT}"
        );
        let out = crate::conpty_host::output_apart(
            std::process::Command::new("bash")
                .arg("--norc")
                .arg("-c")
                .arg(script),
        )
        .expect("bash");
        let text = String::from_utf8_lossy(&out.stdout);
        let calls = String::from_utf8_lossy(&out.stderr).matches("call").count();
        assert_eq!(calls, 2, "wslpath ran {calls} times: {text:?}");
        assert_eq!(
            text.matches("\x1b]9;9;C:\\at/\x1b\\").count(),
            3,
            "{text:?}"
        );
        assert_eq!(
            text.matches("\x1b]9;9;C:\\at/tmp\x1b\\").count(),
            2,
            "{text:?}"
        );
    }

    /// A conversion that failed is tried again at the next prompt, not kept for the folder.
    #[test]
    #[cfg(unix)]
    fn the_windows_bash_report_tries_a_failed_conversion_again() {
        let flag = std::env::temp_dir().join(format!("tp-wslpath-{}", std::process::id()));
        let _ = std::fs::remove_file(&flag);
        let script = format!(
            "cygpath() {{ return 1; }}; wslpath() {{ echo call >&2; [ -e \"$F\" ] || {{ : > \"$F\"; return 1; }}; echo \"C:\\\\at$2\"; }}; \
             cd /; {BASH_CWD_REPORT}; {BASH_CWD_REPORT}; {BASH_CWD_REPORT}"
        );
        let out = crate::conpty_host::output_apart(
            std::process::Command::new("bash")
                .arg("--norc")
                .arg("-c")
                .arg(script)
                .env("F", &flag),
        )
        .expect("bash");
        let _ = std::fs::remove_file(&flag);
        let text = String::from_utf8_lossy(&out.stdout);
        let calls = String::from_utf8_lossy(&out.stderr).matches("call").count();
        assert_eq!(calls, 2, "wslpath ran {calls} times: {text:?}");
        assert_eq!(text.matches("\x1b]9;9;\x1b\\").count(), 1, "{text:?}");
        assert_eq!(
            text.matches("\x1b]9;9;C:\\at/\x1b\\").count(),
            2,
            "{text:?}"
        );
    }

    /// The POSIX report, run by a real bash, prints the OSC 7 the frontend reads,
    /// percent-encoding `%` and spaces, and leaves no variable behind.
    #[test]
    #[cfg(unix)]
    fn the_posix_bash_report_prints_osc7() {
        let dir = std::env::temp_dir().join(format!("tp cwd %{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = std::process::Command::new("bash")
            .arg("--norc")
            .arg("-c")
            .arg(format!(
                "{BASH_CWD_REPORT_POSIX}; echo; echo \"left=${{__termpaper_cwd-unset}}\""
            ))
            .current_dir(&dir)
            .env("HOSTNAME", "box")
            .output()
            .expect("bash");
        let text = String::from_utf8_lossy(&out.stdout);
        // bash's $PWD is the folder with its links resolved: on macOS the temp folder is under
        // /var, a link to /private/var.
        let encoded = dir
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .replace('%', "%25")
            .replace(' ', "%20");
        assert!(
            text.starts_with(&format!("\x1b]7;file://box{encoded}\x1b\\")),
            "{text:?}"
        );
        assert!(text.contains("left=unset"), "{text:?}");
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn bash_keeps_inherited_prompt_command_and_wslenv() {
        let (_, env) = cwd_report_setup_on(
            true,
            "bash.exe",
            None,
            Some("history -a"),
            Some("FOO/p:BAR"),
        );
        let pc = env_of(&env, "PROMPT_COMMAND").unwrap();
        assert!(
            pc.starts_with(&format!("{BASH_MARKS_END};{BASH_CWD_REPORT}")),
            "{pc}"
        );
        assert!(
            pc.ends_with(&format!(";history -a;{BASH_MARKS_PROMPT}")),
            "{pc}"
        );
        assert_eq!(
            env_of(&env, "WSLENV").as_deref(),
            Some("FOO/p:BAR:PROMPT_COMMAND:TERMPAPER_HISTORY_TOKEN")
        );
        // Already listed (with or without a flag): not duplicated.
        let (_, env) = cwd_report_setup_on(true, "bash.exe", None, None, Some("A:PROMPT_COMMAND"));
        assert_eq!(
            env_of(&env, "WSLENV").as_deref(),
            Some("A:PROMPT_COMMAND:TERMPAPER_HISTORY_TOKEN")
        );
        // Already reporting: left alone.
        let (_, env) =
            cwd_report_setup_on(true, "bash.exe", None, Some(&pc), Some("PROMPT_COMMAND"));
        assert!(env.is_empty());
    }

    #[test]
    fn bash_marks_its_prompts_once_around_the_users_own_hooks() {
        // The end mark reads the status first; the prompt's marks come after the inherited hook.
        let pc = bash_hooks(BASH_CWD_REPORT_POSIX, false, "starship_precmd").unwrap();
        assert!(pc.starts_with(BASH_MARKS_END), "{pc}");
        assert!(
            pc.ends_with(&format!(";starship_precmd;{BASH_MARKS_PROMPT}")),
            "{pc}"
        );
        // The status first; then the DEBUG trap disarmed (an empty line: no later command of the
        // PROMPT_COMMAND's takes the C).
        assert!(BASH_MARKS_END
            .starts_with(r#"__termpaper_st=${__termpaper_st-$?}; unset __termpaper_ready;"#));
        // D only after the first prompt, with the status kept.
        assert!(BASH_MARKS_END.contains(
            r#"[ -z "${__termpaper_marked-}" ] || builtin printf '\e]133;D;%s\a' "$__termpaper_st""#
        ));
        // The start-folder prefix keeps the status before its own test changes it.
        assert!(BASH_START_DIR.starts_with("__termpaper_st=$?;"));
        // A and B around the user's PS1, C ahead of the user's PS0, each only where no mark is yet.
        assert!(BASH_MARKS_PROMPT.contains(r#"case "${PS1-}" in *']133;'*) ;; *) PS1='\[\e]133;A\a\]'"${PS1-}"'\[\e]133;B\a\]' ;; esac"#));
        assert!(BASH_MARKS_PROMPT
            .contains(r#"case "${PS0-}" in *']133;'*) ;; *) PS0='\e]133;C\a'"${PS0-}" ;; esac"#));
        // Before 4.4, C from a DEBUG trap set once where none is, armed last at each prompt.
        assert!(BASH_MARKS_PROMPT
            .contains(r#"[ -z "$(builtin trap -p DEBUG)" ]; then __termpaper_in_pc() {"#));
        assert!(BASH_MARKS_PROMPT.ends_with("__termpaper_ready=1"));
        // A command of the PROMPT_COMMAND's own (a hook put after Termpaper's) takes no C.
        assert!(BASH_MARKS_PROMPT.contains(
            r#"builtin trap '[ -z "${__termpaper_ready-}" ] || __termpaper_in_pc "$BASH_COMMAND" || { unset __termpaper_ready; builtin printf"#
        ));
        // An inherited hook that marks already (a Termpaper in a Termpaper's pane): no second set.
        let marked = bash_hooks(BASH_CWD_REPORT_POSIX, false, "printf '\\e]133;A\\a'").unwrap();
        assert!(
            !marked.contains(BASH_MARKS_END) && !marked.contains(BASH_MARKS_PROMPT),
            "{marked}"
        );
    }

    #[test]
    fn powershell_marks_its_prompts_and_chains_the_history_handler() {
        let w = POWERSHELL_CWD_REPORT;
        // The status first, D only after a line ran, A and B around the prompt unless it has marks.
        assert!(w.contains("$ok = $global:?"), "{w}");
        assert!(
            w.contains(r#"$osc = "$([char]27)]133;D;$code$([char]7)" + $osc"#),
            "{w}"
        );
        assert!(
            w.contains("if ($text.Contains(']133;')) { return $osc + $text }"),
            "{w}"
        );
        assert!(
            w.contains(
                r#"$osc + "$([char]27)]133;A$([char]7)" + $text + "$([char]27)]133;B$([char]7)""#
            ),
            "{w}"
        );
        // C as a line is accepted, the profile's own handler (or PSReadLine's default) still asked.
        assert!(
            w.contains(
                "$global:__termpaperAddToHistory = (Get-PSReadLineOption).AddToHistoryHandler"
            ),
            "{w}"
        );
        assert!(
            w.contains(r#"[Console]::Write("$([char]27)]133;C$([char]7)")"#),
            "{w}"
        );
        assert!(w.contains("if ($prev -is [scriptblock]) { & $prev $line } elseif ($prev) { $prev.Invoke($line) } else { $true }"), "{w}");
    }

    #[test]
    fn cmd_gets_no_prompt_marks() {
        let (_, env) = cwd_report_setup_on(true, "cmd.exe", None, None, None);
        assert!(!format!("{env:?}").contains("133"), "{env:?}");
    }

    #[test]
    fn read_loop_works_without_tokio_runtime() {
        // This test verifies that the read loop runs on a plain std::thread.
        // The original bug used tokio::task::spawn_blocking, which panics
        // outside a Tokio runtime — exactly the context Tauri commands run in.
        let data = b"hello from pty";
        let reader: Box<dyn Read + Send> = Box::new(std::io::Cursor::new(data.to_vec()));

        let received = Arc::new(Mutex::new(Vec::new()));
        let received_clone = received.clone();
        let exited = Arc::new(Mutex::new(false));
        let exited_clone = exited.clone();

        let handle = read_loop(
            reader,
            move |chunk| {
                received_clone.lock().unwrap().extend_from_slice(chunk);
            },
            move || {
                *exited_clone.lock().unwrap() = true;
            },
        );

        handle.join().expect("read loop thread panicked");

        assert_eq!(&*received.lock().unwrap(), data);
        assert!(*exited.lock().unwrap());
    }
}

/// End-to-end: each Windows shell started through `spawn_shell` reports its
/// working directory with OSC 9;9 after a `cd`, with no profile changes
/// (cmd, PowerShell, Git Bash, WSL bash; the last two skip if not installed).
#[cfg(all(test, windows))]
mod cwd_report_tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    fn reports_cwd_after_cd(shell: &str, cd: &str) {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (mut session, mut reader) = spawn_shell(shell, 24, 80, None, &[], None).expect("spawn");
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let out_reader = out.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                out_reader.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });

        let want = "\x1b]9;9;";
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut answered_dsr = false;
        let mut sent_cd = false;
        let mut found = false;
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
            if !answered_dsr && text.contains("\x1b[6n") {
                session.writer.write_all(b"\x1b[1;1R").unwrap();
                session.writer.flush().unwrap();
                answered_dsr = true;
            }
            if !sent_cd && Instant::now() + Duration::from_secs(14) < deadline {
                continue;
            }
            if !sent_cd {
                session.writer.write_all(cd.as_bytes()).unwrap();
                session.writer.flush().unwrap();
                sent_cd = true;
            }
            if text.split(want).skip(1).any(|rest| {
                rest.trim_start_matches('"')
                    .to_lowercase()
                    .starts_with("c:\\windows")
            }) {
                found = true;
                break;
            }
        }
        session.killer.kill();
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        assert!(
            found,
            "{shell}: no OSC 9;9 for C:\\Windows in output: {text:?}"
        );
    }

    #[test]
    fn cmd_reports_cwd() {
        reports_cwd_after_cd("cmd.exe", "cd /d C:\\Windows\r");
    }

    #[test]
    fn powershell_reports_cwd() {
        reports_cwd_after_cd("powershell.exe", "Set-Location C:\\Windows\r");
    }

    /// Skips (returns early) when the shell is not installed on this machine.
    fn first_existing(paths: &[&str]) -> Option<String> {
        paths
            .iter()
            .find(|p| std::path::Path::new(p).is_file())
            .map(|p| p.to_string())
    }

    #[test]
    fn git_bash_reports_cwd() {
        let Some(shell) = first_existing(&[
            "C:/Program Files/Git/usr/bin/bash.exe",
            "C:/Program Files/Git/bin/bash.exe",
        ]) else {
            eprintln!("skipped: Git Bash is not installed");
            return;
        };
        reports_cwd_after_cd(&shell, "cd /c/Windows\r");
    }

    #[test]
    fn wsl_bash_reports_cwd() {
        let Some(shell) = first_existing(&["C:/Windows/System32/bash.exe"]) else {
            eprintln!("skipped: WSL is not installed");
            return;
        };
        // No distro installed means the launcher exits at once; skip then.
        let has_distro = crate::conpty_host::output_apart(
            std::process::Command::new("wsl.exe").args(["-e", "true"]),
        )
        .map(|o| o.status.success())
        .unwrap_or(false);
        if !has_distro {
            eprintln!("skipped: no WSL distribution");
            return;
        }
        reports_cwd_after_cd(&shell, "cd /mnt/c/Windows\r");
    }

    /// The folder `shell` started in `cwd` says it is in (`pwd`, after its first prompt), or why not.
    fn started_in(shell: &str, cwd: &str) -> String {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (mut session, mut reader) =
            spawn_shell(shell, 24, 200, Some(cwd), &[], None).expect("spawn");
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let out_reader = out.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                out_reader.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut answered_dsr = false;
        let mut asked = false;
        let mut found = None;
        let started = Instant::now();
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
            if !answered_dsr && text.contains("\x1b[6n") {
                session.writer.write_all(b"\x1b[1;1R").unwrap();
                session.writer.flush().unwrap();
                answered_dsr = true;
            }
            // Asked once the shell has reported a prompt (OSC 9;9), else after a while.
            if !asked && (text.contains("\x1b]9;9;") || started.elapsed() > Duration::from_secs(10))
            {
                session
                    .writer
                    .write_all(b"echo \"TP_AT=$(pwd)=\"\r")
                    .unwrap();
                session.writer.flush().unwrap();
                asked = true;
            }
            // The answer, not the line as typed: under load the line can be echoed twice (by the
            // terminal driver before the line editor takes the terminal, then by the line editor).
            if let Some(rest) = text
                .split("TP_AT=")
                .skip(1)
                .find(|rest| !rest.starts_with('$') && rest.contains('='))
            {
                found = rest.split('=').next().map(str::to_string);
                break;
            }
        }
        session.killer.kill();
        found.unwrap_or_else(|| {
            format!(
                "no answer: {:?}",
                String::from_utf8_lossy(&out.lock().unwrap())
            )
        })
    }

    #[test]
    fn wsl_bash_starts_in_its_folder() {
        let Some(shell) = first_existing(&["C:/Windows/System32/bash.exe"]) else {
            eprintln!("skipped: WSL is not installed");
            return;
        };
        let home = crate::conpty_host::output_apart(std::process::Command::new("wsl.exe").args([
            "-e",
            "sh",
            "-c",
            "cd ~ && pwd",
        ]))
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
        if home.is_empty() {
            eprintln!("skipped: no WSL distribution");
            return;
        }
        // A Windows folder is the process's; a Linux one (and `~`) the shell enters itself.
        for (cwd, want) in [
            ("C:\\Windows", "/mnt/c/Windows"),
            ("/etc/", "/etc"),
            ("/tmp", "/tmp"),
            ("~", home.as_str()),
        ] {
            assert_eq!(started_in(&shell, cwd), want, "{shell} in {cwd}");
        }
        // A folder that does not exist leaves the shell where it starts (no error).
        assert!(
            started_in(&shell, "/nonexistent/x").starts_with('/'),
            "{shell} in a missing folder"
        );
    }

    #[test]
    fn git_bash_starts_in_its_folder() {
        let Some(shell) = first_existing(&[
            "C:/Program Files/Git/usr/bin/bash.exe",
            "C:/Program Files/Git/bin/bash.exe",
        ]) else {
            eprintln!("skipped: Git Bash is not installed");
            return;
        };
        for cwd in ["C:\\Windows", "/c/Windows", "/c/Windows/"] {
            assert_eq!(started_in(&shell, cwd), "/c/Windows", "{shell} in {cwd}");
        }
    }
}

/// Panes spawned at once (a restored window) each log their own console host.
#[cfg(all(test, windows))]
mod spawn_tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn concurrent_spawns_each_find_their_own_console_host() {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let t0 = Instant::now();
        let spawns: Vec<_> = (0..6)
            .map(|_| {
                std::thread::spawn(|| {
                    spawn(test_commands::long_running_direct(), 24, 80)
                        .expect("spawn")
                        .0
                })
            })
            .collect();
        let sessions: Vec<PtySession> = spawns.into_iter().map(|s| s.join().unwrap()).collect();
        let took = t0.elapsed();
        let hosts: Vec<u32> = sessions
            .iter()
            .map(|s| s.host.as_ref().expect("no console host found").pid)
            .collect();
        let mut distinct = hosts.clone();
        distinct.sort();
        distinct.dedup();
        assert_eq!(
            distinct.len(),
            hosts.len(),
            "two spawns found the same host: {hosts:?}"
        );
        // Well within ConPTY's ~1 s wait for its first query to be answered.
        assert!(took < Duration::from_millis(800), "6 spawns took {took:?}");

        // Each found its own: the host goes when its session does, and the others stay.
        for (i, mut session) in sessions.into_iter().enumerate() {
            // Killed and reaped (the child itself, no shell between), before its host is looked for.
            if let Some(mut child) = session.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            session.killer.kill();
            drop(session);
            let deadline = Instant::now() + Duration::from_secs(20); // slow under a loaded test run
            while crate::conpty_host::child_hosts()
                .iter()
                .any(|h| h.pid == hosts[i])
            {
                assert!(
                    Instant::now() < deadline,
                    "host {} of session {i} stayed; hosts now: {:?}",
                    hosts[i],
                    crate::conpty_host::child_hosts()
                        .iter()
                        .map(|h| h.pid)
                        .collect::<Vec<_>>()
                );
                std::thread::sleep(Duration::from_millis(20));
            }
            let running: Vec<u32> = crate::conpty_host::child_hosts()
                .iter()
                .map(|h| h.pid)
                .collect();
            assert!(
                hosts[i + 1..].iter().all(|h| running.contains(h)),
                "another session's host went with session {i}"
            );
        }
    }
}

/// End-to-end, where zsh is installed (skipped where not): a pane's zsh reads the user's own
/// startup files through Termpaper's (`spawn::launch::ZSH_ENV`) and reports its folder with OSC 7
/// at every prompt, from its starting folder on.
#[cfg(all(test, unix))]
mod zsh_cwd_report_tests {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    fn zsh() -> Option<String> {
        [
            "/bin/zsh",
            "/usr/bin/zsh",
            "/usr/local/bin/zsh",
            "/opt/homebrew/bin/zsh",
        ]
        .iter()
        .find(|p| Path::new(p).is_file())
        .map(|p| p.to_string())
    }

    /// A scratch folder for one test: the startup files, a HOME with the user's files in
    /// `user_dir` under it (`.zshenv` and `.zshrc` exporting markers, an alias), and a starting
    /// folder with a space and a % in its name.
    struct Scratch {
        root: PathBuf,
        zdotdir: PathBuf,
        home: PathBuf,
        start: PathBuf,
    }

    impl Scratch {
        fn new(name: &str, user_dir: &str) -> Scratch {
            let root = std::env::temp_dir().join(format!("tp-zsh-{name}-{}", std::process::id()));
            if root.is_dir() {
                std::fs::remove_dir_all(&root).unwrap();
            }
            std::fs::create_dir_all(&root).unwrap();
            let zdotdir = crate::spawn::launch::install_scripts(&root.join("shell"))
                .unwrap()
                .zdotdir;
            let home = root.join("home");
            let user = home.join(user_dir);
            std::fs::create_dir_all(&user).unwrap();
            std::fs::write(user.join(".zshenv"), "export TP_ENV_RAN=yes\n").unwrap();
            std::fs::write(
                user.join(".zshrc"),
                "export TP_RC_RAN=yes\nalias tpalias='echo TP_ALIAS_OK'\n",
            )
            .unwrap();
            let start = root.join("a b%c");
            std::fs::create_dir_all(&start).unwrap();
            Scratch {
                root,
                zdotdir,
                home,
                start,
            }
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /// The OSC 7 zsh sends for `dir`: for its `$PWD`, the folder with its links resolved (on macOS
    /// the temp folder is under /var, a link to /private/var), or as given.
    fn reports(zsh: &str, dir: &Path) -> [String; 2] {
        let host = crate::conpty_host::output_apart(std::process::Command::new(zsh).args([
            "-f",
            "-c",
            "print -r -- $HOST",
        ]))
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
        let osc = |p: &Path| {
            let path = p.to_string_lossy().replace('%', "%25").replace(' ', "%20");
            format!("\x1b]7;file://{host}{path}\x1b\\")
        };
        [osc(&dir.canonicalize().unwrap()), osc(dir)]
    }

    /// The session's output, `line` typed once zsh has reported `first`, until the output has
    /// `done` in it (or 30 s have passed).
    fn drive(
        mut session: PtySession,
        mut reader: Box<dyn Read + Send>,
        first: &[String; 2],
        line: &str,
        done: &str,
    ) -> String {
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let out_reader = out.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                out_reader.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut typed = false;
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
            if !typed && first.iter().any(|r| text.contains(r.as_str())) {
                session.writer.write_all(line.as_bytes()).unwrap();
                session.writer.flush().unwrap();
                typed = true;
            }
            if typed && text.contains(done) {
                break;
            }
        }
        session.killer.kill();
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        text
    }

    /// Typed at the first prompt: a folder change, the user's alias, and what the shell has.
    const ASK: &str = "cd ..; tpalias; echo \"TP_AT=$TP_ENV_RAN,$TP_RC_RAN,${ZDOTDIR-unset},${TERMPAPER_ZDOTDIR-unset},$HISTFILE=\"\r";

    #[test]
    fn a_plain_panes_zsh_reads_the_users_files_and_reports_its_folder() {
        let Some(zsh) = zsh() else {
            eprintln!("skipped: zsh is not installed");
            return;
        };
        if std::env::var_os("ZDOTDIR").is_some() {
            eprintln!(
                "skipped: ZDOTDIR is set here, so the user's files are not the scratch HOME's"
            );
            return;
        }
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let s = Scratch::new("plain", "");
        let home = s.home.to_string_lossy().into_owned();
        let (session, reader) = spawn_shell(
            &zsh,
            24,
            200,
            Some(&s.start.to_string_lossy()),
            &[("HOME".into(), home.clone())],
            Some(&s.zdotdir),
        )
        .expect("spawn");
        let first = reports(&zsh, &s.start);
        let text = drive(session, reader, &first, ASK, "TP_AT=yes");
        assert!(
            first.iter().any(|r| text.contains(r.as_str())),
            "no OSC 7 for the starting folder: {text:?}"
        );
        assert!(
            reports(&zsh, &s.root)
                .iter()
                .any(|r| text.contains(r.as_str())),
            "no OSC 7 after cd: {text:?}"
        );
        assert!(text.contains("TP_ALIAS_OK"), "the user's alias: {text:?}");
        // The answer, not the line as typed.
        let answer = text
            .split("TP_AT=")
            .skip(1)
            .find(|rest| !rest.starts_with('$'))
            .and_then(|rest| rest.split('=').next())
            .unwrap_or_default()
            .to_string();
        let fields: Vec<&str> = answer.split(',').collect();
        // Both of the user's files ran; the user had no ZDOTDIR, and has none; history is not
        // kept in Termpaper's folder.
        assert_eq!(fields[..4], ["yes", "yes", "unset", "unset"], "{text:?}");
        assert!(
            fields[4].is_empty() || fields[4] == format!("{home}/.zsh_history"),
            "HISTFILE: {text:?}"
        );
        // A completion dump (Ubuntu's /etc/zsh/zshrc runs compinit) is the user's, not Termpaper's.
        assert!(!s.zdotdir.join(".zcompdump").exists());
    }

    /// The output of a pane's zsh started as `spawn_shell` starts it (`zsh_startup`), in `s.start`
    /// with HOME `s.home`, `probe` as the zsh asked for /etc/zshenv's ZDOTDIR and `user` as the
    /// user's ZDOTDIR, `ASK` typed at its first prompt.
    fn run_pane(zsh: &str, s: &Scratch, probe: &str, user: Option<&str>) -> String {
        let mut cmd = CommandBuilder::new(zsh);
        cmd.env("HOME", &s.home);
        cmd.env_remove("TERMPAPER_ZDOTDIR");
        for (key, value) in crate::spawn::launch::zsh_startup(probe, &s.zdotdir, user) {
            cmd.env(key, value);
        }
        cmd.cwd(&s.start);
        let (session, reader) = spawn(cmd, 24, 200).expect("spawn");
        drive(session, reader, &reports(zsh, &s.start), ASK, "TP_AT=yes")
    }

    /// Whether `text` has the alias's output, `answer` after `TP_AT=`, and OSC 7 after `cd ..`.
    fn assert_ran(zsh: &str, s: &Scratch, text: &str, answer: &str) {
        assert!(text.contains("TP_ALIAS_OK"), "the user's alias: {text:?}");
        assert!(text.contains(&format!("TP_AT={answer}")), "{text:?}");
        assert!(
            reports(zsh, &s.root)
                .iter()
                .any(|r| text.contains(r.as_str())),
            "no OSC 7 after cd: {text:?}"
        );
    }

    /// The user's own ZDOTDIR (passed on as `TERMPAPER_ZDOTDIR`) is where the user's files are read
    /// from, and is the shell's ZDOTDIR after.
    #[test]
    fn a_users_zdotdir_is_read_and_kept() {
        let Some(zsh) = zsh() else {
            eprintln!("skipped: zsh is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let s = Scratch::new("zdotdir", ".config/zsh");
        let user = s.home.join(".config/zsh").to_string_lossy().into_owned();
        let text = run_pane(&zsh, &s, &zsh, Some(&user));
        assert_ran(&zsh, &s, &text, &format!("yes,yes,{user},unset,"));
    }

    /// A ZDOTDIR the user's `~/.zshenv` sets (the usual XDG setup) is where the rest is read from.
    #[test]
    fn a_zdotdir_set_in_the_users_zshenv_is_where_the_rest_is_read() {
        let Some(zsh) = zsh() else {
            eprintln!("skipped: zsh is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let s = Scratch::new("xdg", ".config/zsh");
        std::fs::write(
            s.home.join(".zshenv"),
            "export TP_ENV_RAN=yes\nexport ZDOTDIR=$HOME/.config/zsh\n",
        )
        .unwrap();
        let user = s.home.join(".config/zsh").to_string_lossy().into_owned();
        let text = run_pane(&zsh, &s, &zsh, None);
        assert_ran(&zsh, &s, &text, &format!("yes,yes,{user},unset,"));
    }

    /// A ZDOTDIR given by the system's `/etc/zshenv` as a default (`${ZDOTDIR:-...}`), which did
    /// nothing in the pane's zsh (its ZDOTDIR was Termpaper's), is found and used. /etc/zshenv is
    /// not the test's to change, so the zsh asked for it (`TERMPAPER_ZSH`) is a stand-in that gives
    /// that default as /etc/zshenv would, after a line on stdout that is not the answer; the pane's
    /// own run of /etc/zshenv is the default doing nothing, as it would.
    #[test]
    fn a_zdotdir_from_etc_zshenv_is_where_the_users_files_are_read() {
        let Some(zsh) = zsh() else {
            eprintln!("skipped: zsh is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let s = Scratch::new("etc", ".config/zsh");
        let probe = s.root.join("etc-zshenv-zsh");
        std::fs::write(
            &probe,
            format!(
                "#!/bin/sh\n[ \"$1\" = -f ] && echo 'a notice from /etc/zshenv' && export ZDOTDIR=\"${{ZDOTDIR:-$HOME/.config/zsh}}\"\nexec '{zsh}' \"$@\"\n"
            ),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&probe, std::fs::Permissions::from_mode(0o755)).unwrap();
        let user = s.home.join(".config/zsh").to_string_lossy().into_owned();
        let text = run_pane(&zsh, &s, &probe.to_string_lossy(), None);
        assert_ran(&zsh, &s, &text, &format!("yes,yes,{user},unset,"));
    }

    /// A `.zshrc` that sets `precmd_functions` afresh drops the hook; it is added again at the
    /// first prompt.
    #[test]
    fn the_report_survives_a_zshrc_that_sets_precmd_functions_afresh() {
        let Some(zsh) = zsh() else {
            eprintln!("skipped: zsh is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let s = Scratch::new("precmd", "");
        std::fs::write(
            s.home.join(".zshrc"),
            "export TP_RC_RAN=yes\nalias tpalias='echo TP_ALIAS_OK'\nprecmd_functions=()\n",
        )
        .unwrap();
        let text = run_pane(&zsh, &s, &zsh, None);
        assert!(
            reports(&zsh, &s.start)
                .iter()
                .any(|r| text.contains(r.as_str())),
            "no OSC 7 at the first prompt: {text:?}"
        );
        assert_ran(&zsh, &s, &text, "yes,yes,unset,unset,");
    }
}

/// End-to-end, with each real shell installed here (skipped where not): a pane's shell reports its
/// last command from its own history (OSC 1339, `BASH_LAST_COMMAND`, the PowerShell prompt, zsh's
/// `ZSH_ENV`), and never a line a program it runs reads (cat's, a REPL's, vim's, less's), nor one typed
/// with a leading space, nor anything at its first prompt.
#[cfg(test)]
mod last_command_tests {
    use super::*;
    use std::path::Path;
    #[cfg(unix)]
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// A pane's shell, its output collected; ConPTY's cursor queries answered.
    struct Pane {
        session: PtySession,
        out: Arc<Mutex<Vec<u8>>>,
        answered: usize,
        seen: usize,
    }

    impl Pane {
        fn start(shell: &str, env: &[(String, String)], zsh_dotdir: Option<&Path>) -> Pane {
            // The pane's token, as create_session gives it (here a fixed one).
            let mut env = env.to_vec();
            env.push((HISTORY_TOKEN.to_string(), "tp-tok".to_string()));
            let (session, mut reader) =
                spawn_shell(shell, 24, 200, None, &env, zsh_dotdir).expect("spawn");
            let out = Arc::new(Mutex::new(Vec::<u8>::new()));
            let out_reader = out.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    out_reader.lock().unwrap().extend_from_slice(&buf[..n]);
                }
            });
            Pane {
                session,
                out,
                answered: 0,
                seen: 0,
            }
        }

        fn text(&self) -> String {
            String::from_utf8_lossy(&self.out.lock().unwrap()).into_owned()
        }

        /// Waits for `needle` in what came after the last wait, then types `keys`.
        fn then(&mut self, needle: &str, keys: &str) -> &mut Self {
            let deadline = Instant::now() + Duration::from_secs(30);
            loop {
                let text = self.text();
                let asked = text.matches("\x1b[6n").count();
                while self.answered < asked {
                    self.session.writer.write_all(b"\x1b[1;1R").unwrap();
                    self.answered += 1;
                }
                if let Some(at) = text[self.seen.min(text.len())..].find(needle) {
                    self.seen += at + needle.len();
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "no {needle:?} after {}: {text:?}",
                    self.seen
                );
                std::thread::sleep(Duration::from_millis(50));
            }
            // A moment for the line editor to take the terminal (bash runs PROMPT_COMMAND first).
            std::thread::sleep(Duration::from_millis(200));
            self.session.writer.write_all(keys.as_bytes()).unwrap();
            self.session.writer.flush().unwrap();
            self
        }

        /// Every last command reported, in order, each with the pane's token (one without fails).
        fn reported(&self) -> Vec<String> {
            let text = self.text();
            text.split("\x1b]1339;last-command;")
                .skip(1)
                .filter_map(|rest| rest.split("\x1b\\").next())
                .map(|report| {
                    report
                        .strip_prefix("tp-tok;")
                        .unwrap_or_else(|| panic!("a report without the token: {report:?}"))
                        .to_string()
                })
                .collect()
        }
    }

    impl Drop for Pane {
        fn drop(&mut self) {
            self.session.killer.kill();
        }
    }

    fn first_existing(paths: &[&str]) -> Option<String> {
        paths
            .iter()
            .find(|p| Path::new(p).is_file())
            .map(|p| p.to_string())
    }

    #[cfg(unix)]
    /// Whether `program` runs from the shell's PATH (`which` in a POSIX shell).
    fn has(program: &str) -> bool {
        crate::conpty_host::output_apart(
            std::process::Command::new("sh").args(["-c", &format!("command -v {program}")]),
        )
        .is_ok_and(|o| o.status.success())
    }

    #[cfg(unix)]
    /// A scratch HOME (with an empty .zshenv, so zsh's new-user wizard never starts) and its history.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tp-last-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".zshenv"), "").unwrap();
        dir
    }

    #[cfg(unix)]
    /// A POSIX shell's run: a command, one with a leading space, cat reading a line, then optional
    /// programs that read their own input (python's REPL, vim, less), each followed by a command.
    fn posix_run(pane: &mut Pane, first: &str) -> Vec<String> {
        pane.then(first, "echo tp-one\r")
            .then("last-command;tp-tok;echo tp-one", " echo tp-sec\"\"ret\r")
            .then("tp-secret", "cat\r")
            .then("cat", "tp-input\r\x04")
            .then("tp-input", "echo tp-a\"\"fter\r")
            .then("last-command;tp-tok;echo tp-a\"\"fter", "");
        let mut want = vec!["echo tp-one", "cat", "echo tp-a\"\"fter"];
        if has("python3") {
            pane.then("", "python3 -q\r")
                .then(">>> ", "print(6*7)\r")
                .then("42", "exit()\r")
                .then("last-command;tp-tok;python3 -q", "");
            want.push("python3 -q");
        }
        if has("vim") {
            pane.then("", "vim -u NONE -N -n\r")
                .then("~", ":echo 'tp'\r:q!\r")
                .then("last-command;tp-tok;vim -u NONE -N -n", "");
            want.push("vim -u NONE -N -n");
        }
        if has("less") {
            pane.then("", "echo tp-page | less\r")
                .then("tp-page", "q")
                .then("last-command;tp-tok;echo tp-page | less", "");
            want.push("echo tp-page | less");
        }
        // The token is the hook's alone: gone from the environment programs get.
        pane.then("", "echo \"tp-env=[${TERMPAPER_HISTORY_TOKEN-gone}]\"\r")
            .then("tp-env=[gone]", "")
            .then("last-command;tp-tok;echo \"tp-env", "");
        want.push("echo \"tp-env=[${TERMPAPER_HISTORY_TOKEN-gone}]\"");
        let got = pane.reported();
        assert_eq!(got, want, "{:?}", pane.text());
        got
    }

    #[test]
    #[cfg(unix)]
    fn bash_reports_its_last_command_from_its_history_and_nothing_a_program_reads() {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let home = scratch("bash");
        let env = vec![
            ("HOME".to_string(), home.to_string_lossy().into_owned()),
            ("HISTCONTROL".to_string(), "ignorespace".to_string()),
            (
                "HISTFILE".to_string(),
                home.join(".bash_history").to_string_lossy().into_owned(),
            ),
        ];
        // bash before 4 (macOS's /bin/bash) adds a line to its history only as it reads the next: no hook.
        let major = crate::conpty_host::output_apart(
            std::process::Command::new("bash").args(["-c", "echo ${BASH_VERSINFO[0]}"]),
        )
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<u32>()
                .unwrap_or(0)
        })
        .unwrap_or(0);
        // A dead shell's scratch file (no process 999999), and the test's own (alive): only the first goes.
        let stale = home.join("termpaper-history.999999.abcdef");
        let alive = home.join(format!("termpaper-history.{}.keep", std::process::id()));
        std::fs::write(&stale, "").unwrap();
        std::fs::write(&alive, "").unwrap();
        let mut env = env;
        env.push((
            "XDG_RUNTIME_DIR".to_string(),
            home.to_string_lossy().into_owned(),
        ));
        let mut pane = Pane::start("bash", &env, None);
        if major < 4 {
            pane.then("\x1b]7;", "echo tp-one\r")
                .then("tp-one\r\n", "echo tp-two\r")
                .then("tp-two\r\n", "");
            std::thread::sleep(Duration::from_millis(500));
            assert!(
                pane.reported().is_empty(),
                "bash {major}: {:?}",
                pane.text()
            );
            return;
        }
        posix_run(&mut pane, "\x1b]7;");
        assert!(!stale.exists(), "a dead shell's scratch file was left");
        assert!(alive.exists(), "a live process's scratch file was removed");
        let scratch = |home: &Path| {
            std::fs::read_dir(home)
                .unwrap()
                .filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.starts_with("termpaper-history.") && !n.ends_with(".keep"))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            scratch(&home).len(),
            1,
            "its own scratch file, in the runtime folder"
        );
        // As it exits, its scratch file goes (its EXIT trap).
        pane.then("", "exit\r");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !scratch(&home).is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(
            scratch(&home).is_empty(),
            "its scratch file was left at exit"
        );
        drop(pane);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    #[cfg(unix)]
    fn zsh_reports_its_last_command_from_its_history_and_nothing_a_program_reads() {
        let Some(zsh) = first_existing(&[
            "/bin/zsh",
            "/usr/bin/zsh",
            "/usr/local/bin/zsh",
            "/opt/homebrew/bin/zsh",
        ]) else {
            eprintln!("skipped: zsh is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let home = scratch("zsh");
        let zdotdir = crate::spawn::launch::install_scripts(&home.join("shell"))
            .unwrap()
            .zdotdir;
        let env = vec![("HOME".to_string(), home.to_string_lossy().into_owned())];
        let mut pane = Pane::start(&zsh, &env, Some(&zdotdir));
        posix_run(&mut pane, "\x1b]7;");
        drop(pane);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    #[cfg(windows)]
    fn git_bash_reports_its_last_command_from_its_history_and_nothing_a_program_reads() {
        let Some(shell) = first_existing(&[
            "C:/Program Files/Git/usr/bin/bash.exe",
            "C:/Program Files/Git/bin/bash.exe",
        ]) else {
            eprintln!("skipped: Git Bash is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        // Git's own programs (cat, less) on the PATH, as its login shell has them.
        let usr_bin = Path::new(&shell)
            .ancestors()
            .find(|a| a.join("usr").join("bin").join("cat.exe").is_file())
            .map(|git| git.join("usr").join("bin"))
            .expect("Git's usr/bin");
        let path = format!(
            "{};{}",
            usr_bin.to_string_lossy(),
            std::env::var("PATH").unwrap_or_default()
        );
        let mut pane = Pane::start(
            &shell,
            &[
                ("HISTCONTROL".to_string(), "ignorespace".to_string()),
                ("PATH".to_string(), path),
            ],
            None,
        );
        pane.then("\x1b]9;9;", "echo tp-one\r")
            .then("last-command;tp-tok;echo tp-one", " echo tp-sec\"\"ret\r")
            .then("tp-secret", "cat\r")
            .then("cat\r\n", "tp-input\r\x04")
            .then("tp-input", "echo tp-page | less\r")
            .then("tp-page", "q")
            .then(
                "last-command;tp-tok;echo tp-page | less",
                "echo tp-a\"\"fter\r",
            )
            .then("last-command;tp-tok;echo tp-a\"\"fter", "");
        assert_eq!(
            pane.reported(),
            [
                "echo tp-one",
                "cat",
                "echo tp-page | less",
                "echo tp-a\"\"fter"
            ],
            "{:?}",
            pane.text()
        );
    }

    #[test]
    #[cfg(windows)]
    fn wsl_bash_reports_its_last_command() {
        let Some(shell) = first_existing(&["C:/Windows/System32/bash.exe"]) else {
            eprintln!("skipped: WSL is not installed");
            return;
        };
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut pane = Pane::start(&shell, &[], None);
        pane.then("\x1b]9;9;", "echo tp-one\r")
            .then("last-command;tp-tok;echo tp-one", "cat\r")
            .then("cat\r\n", "tp-input\r\x04")
            .then("tp-input", "echo tp-a\"\"fter\r")
            .then("last-command;tp-tok;echo tp-a\"\"fter", "");
        assert_eq!(
            pane.reported(),
            ["echo tp-one", "cat", "echo tp-a\"\"fter"],
            "{:?}",
            pane.text()
        );
    }

    #[test]
    #[cfg(windows)]
    fn powershell_reports_its_last_command_from_its_history_and_nothing_a_program_reads() {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut pane = Pane::start("powershell.exe", &[], None);
        pane.then("\x1b]9;9;", "echo tp-one\r")
            .then("last-command;tp-tok;echo tp-one", " echo tp-sec\"\"ret\r")
            .then("tp-secret", "Read-Host tp-ask\r")
            .then("tp-ask: ", "tp-input\r")
            .then(
                "last-command;tp-tok;Read-Host tp-ask",
                "echo tp-a\"\"fter\r",
            )
            .then("last-command;tp-tok;echo tp-a\"\"fter", "");
        let mut want = vec!["echo tp-one", "Read-Host tp-ask", "echo tp-a\"\"fter"];
        if first_existing(&["C:/Python314/python.exe"]).is_some() || has_windows("python") {
            pane.then("", "python -q\r")
                .then(">>> ", "print(6*7)\r")
                .then("42", "exit()\r")
                .then("last-command;tp-tok;python -q", "");
            want.push("python -q");
        }
        assert_eq!(pane.reported(), want, "{:?}", pane.text());
    }

    /// Whether `program` is on Windows' PATH (`where`).
    #[cfg(windows)]
    fn has_windows(program: &str) -> bool {
        crate::conpty_host::output_apart(std::process::Command::new("where").arg(program))
            .is_ok_and(|o| o.status.success())
    }
}

/// End-to-end: a shell started through `spawn_shell` marks its prompts (OSC 133): B at the prompt's
/// end, C as a command starts, D with its status after it, and A and B again at the next prompt, with
/// no profile changes. PowerShell, Git Bash and WSL's bash on Windows (the last two skip if not
/// installed), bash on Linux, and the Mac's own bash (3.2: its C from the DEBUG trap).
#[cfg(all(test, any(windows, target_os = "linux", target_os = "macos")))]
mod prompt_mark_tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// `shell`'s output from a prompt's B, after `command` (ending in CR) was typed there: the marks
    /// seen, in order, the output, and where that prompt's B is in it. The first prompt's, or with
    /// `setup` (a line ending in CR) the one after it, `setup` typed at the first.
    fn marks_around(
        shell: &str,
        setup: Option<&str>,
        command: &str,
    ) -> (Vec<String>, String, usize) {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (mut session, mut reader) =
            spawn_shell(shell, 24, 120, None, &[], None).expect("spawn");
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let out_reader = out.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                out_reader.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        let text = || String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut answered_dsr = false;
        let mut lines: Vec<&str> = setup.into_iter().chain([command]).collect();
        lines.reverse();
        // Where the last line was typed: the B of the prompt it was typed at.
        let mut typed_at: Option<usize> = None;
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            let now = text();
            if !answered_dsr && now.contains("\x1b[6n") {
                session.writer.write_all(b"\x1b[1;1R").unwrap();
                session.writer.flush().unwrap();
                answered_dsr = true;
            }
            // The next prompt: the first, or the one after the line typed last ran (its D, then B).
            let prompt = match typed_at {
                None => now.find("\x1b]133;B"),
                Some(b) => now[b..]
                    .find("\x1b]133;D")
                    .and_then(|d| now[b + d..].find("\x1b]133;B").map(|n| b + d + n)),
            };
            let Some(b) = prompt else { continue };
            let Some(line) = lines.pop() else { break };
            // The prompt is drawn: a moment for the line editor, then the line.
            std::thread::sleep(Duration::from_millis(1500));
            session.writer.write_all(line.as_bytes()).unwrap();
            session.writer.flush().unwrap();
            typed_at = Some(b);
        }
        session.killer.kill();
        let now = text();
        let from = typed_at.unwrap_or(0);
        let marks = now[from..]
            .match_indices("\x1b]133;")
            .map(|(i, _)| {
                let rest = &now[from + i + 6..];
                rest[..rest.find(['\x07', '\x1b']).unwrap_or(rest.len())].to_string()
            })
            .collect();
        (marks, now, from)
    }

    fn check(shell: &str, command: &str) {
        check_after(shell, None, command);
    }

    fn check_after(shell: &str, setup: Option<&str>, command: &str) {
        let (mut marks, out, from) = marks_around(shell, setup, command);
        // A prompt the line editor draws again (the Mac's readline did) marks A and B again: after
        // the command, or before it was typed (the prompt after `setup`), where it is left out.
        while marks.len() >= 3 && marks[..3] == ["B", "A", "B"] {
            marks.drain(..2);
        }
        assert_eq!(
            marks.get(..5).unwrap_or(&marks),
            ["B", "C", "D;0", "A", "B"],
            "{shell}: the marks around one command; output {out:?}"
        );
        let c = from + out[from..].find("\x1b]133;C").unwrap();
        let d = from + out[from..].find("\x1b]133;D").unwrap();
        assert!(
            out[c..d].contains("marks-ok"),
            "{shell}: the command's output between C and D: {out:?}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn powershell_marks_its_prompts() {
        check("powershell.exe", "Write-Output marks-ok\r");
    }

    /// PSReadLine hands the AddToHistoryHandler each line it reads from the history file too (the
    /// file's lines at the first prompt; before it saves a line, those other sessions added): none is a
    /// command starting, so none marks C. Here a history file of its own, three lines in it, taken as
    /// the next line is saved.
    #[cfg(windows)]
    #[test]
    fn powershell_marks_no_command_for_history_file_lines() {
        let file =
            std::env::temp_dir().join(format!("tp-marks-history-{}.txt", std::process::id()));
        std::fs::write(
            &file,
            "echo tp-old-one\r\necho tp-old-two\r\necho tp-old-three\r\n",
        )
        .unwrap();
        let setup = format!(
            "Set-PSReadLineOption -HistorySavePath '{}'\r",
            file.display()
        );
        check_after("powershell.exe", Some(&setup), "Write-Output marks-ok\r");
        let _ = std::fs::remove_file(&file);
    }

    #[cfg(windows)]
    #[test]
    fn git_bash_marks_its_prompts() {
        let Some(shell) = [
            "C:/Program Files/Git/usr/bin/bash.exe",
            "C:/Program Files/Git/bin/bash.exe",
        ]
        .into_iter()
        .find(|p| std::path::Path::new(p).is_file()) else {
            eprintln!("skipped: Git Bash is not installed");
            return;
        };
        check(shell, "echo marks-ok\r");
    }

    #[cfg(windows)]
    #[test]
    fn wsl_bash_marks_its_prompts() {
        if !std::path::Path::new("C:/Windows/System32/bash.exe").is_file()
            || !crate::conpty_host::output_apart(
                std::process::Command::new("wsl.exe").args(["-e", "true"]),
            )
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            eprintln!("skipped: no WSL distribution");
            return;
        }
        check("C:/Windows/System32/bash.exe", "echo marks-ok\r");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn bash_marks_its_prompts() {
        check("bash", "echo marks-ok\r");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_macs_bash_marks_its_prompts() {
        check("/bin/bash", "echo marks-ok\r");
    }

    /// A hook put after Termpaper's (a `.bashrc` appending to `PROMPT_COMMAND`, as many do) runs after
    /// the DEBUG trap is armed: it takes no C, the command typed next does.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_macs_bash_marks_its_prompts_with_a_hook_after_termpapers() {
        check_after(
            "/bin/bash",
            Some("PROMPT_COMMAND=\"$PROMPT_COMMAND; history -a\"\r"),
            "echo marks-ok\r",
        );
    }
}
