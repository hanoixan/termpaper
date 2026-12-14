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
    if super::cwd_report_tests::wsl_home().is_none() {
        eprintln!("skipped: no WSL distribution");
        return;
    }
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
