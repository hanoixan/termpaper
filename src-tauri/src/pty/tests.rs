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
    let (_, env) = cwd_report_setup_on(true, "bash.exe", None, Some(&pc), Some("PROMPT_COMMAND"));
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
        w.contains("$global:__termpaperAddToHistory = (Get-PSReadLineOption).AddToHistoryHandler"),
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
