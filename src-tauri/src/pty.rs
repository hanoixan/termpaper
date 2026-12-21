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
    # PSReadLine drops a line equal to the last one (HistoryNoDuplicates) before the handler runs: its C
    # comes as the line is returned.
    if (Test-Path Function:\PSConsoleHostReadLine) {
      $global:__termpaperReadLine = $function:PSConsoleHostReadLine
      function global:PSConsoleHostReadLine {
        $line = & $global:__termpaperReadLine
        if (-not $global:__termpaperRan -and -not [string]::IsNullOrWhiteSpace($line)) {
          $global:__termpaperRan = $true
          [Console]::Write("$([char]27)]133;C$([char]7)")
        }
        $line
      }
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

/// The prompt marks alone, as an SSH host's remote bash takes them (ssh_hosts.rs): no folder report (the
/// remote's folder is not one this machine can open) and no last command (its token is this machine's).
pub fn remote_bash_hook() -> String {
    format!("{BASH_MARKS_END};{BASH_MARKS_PROMPT}")
}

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
        use crate::platform::win::SetConsoleCtrlHandler;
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
mod tests;

/// End-to-end: each Windows shell started through `spawn_shell` reports its
/// working directory with OSC 9;9 after a `cd`, with no profile changes
/// (cmd, PowerShell, Git Bash, WSL bash; the last two skip if not installed).
#[cfg(all(test, windows))]
mod cwd_report_tests;

/// Panes spawned at once (a restored window) each log their own console host.
#[cfg(all(test, windows))]
mod spawn_tests;

/// End-to-end, where zsh is installed (skipped where not): a pane's zsh reads the user's own
/// startup files through Termpaper's (`spawn::launch::ZSH_ENV`) and reports its folder with OSC 7
/// at every prompt, from its starting folder on.
#[cfg(all(test, unix))]
mod zsh_cwd_report_tests;

/// End-to-end, with each real shell installed here (skipped where not): a pane's shell reports its
/// last command from its own history (OSC 1339, `BASH_LAST_COMMAND`, the PowerShell prompt, zsh's
/// `ZSH_ENV`), and never a line a program it runs reads (cat's, a REPL's, vim's, less's), nor one typed
/// with a leading space, nor anything at its first prompt.
#[cfg(test)]
mod last_command_tests;

/// End-to-end: a shell started through `spawn_shell` marks its prompts (OSC 133): B at the prompt's
/// end, C as a command starts, D with its status after it, and A and B again at the next prompt, with
/// no profile changes. PowerShell, Git Bash and WSL's bash on Windows (the last two skip if not
/// installed), bash on Linux, and the Mac's own bash (3.2: its C from the DEBUG trap).
#[cfg(all(test, any(windows, target_os = "linux", target_os = "macos")))]
mod prompt_mark_tests;
