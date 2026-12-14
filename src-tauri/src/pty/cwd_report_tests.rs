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

/// The default WSL distribution's home folder, or None when WSL has no distribution to run. With
/// none, wsl.exe still prints (its "no installed distributions" help, in UTF-16) and fails, so only a
/// successful run that prints a Linux path counts.
pub(super) fn wsl_home() -> Option<String> {
    let out = crate::conpty_host::output_apart(std::process::Command::new("wsl.exe").args([
        "-e",
        "sh",
        "-c",
        "cd ~ && pwd",
    ]))
    .ok()?;
    let home = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && home.starts_with('/')).then_some(home)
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
        if !asked && (text.contains("\x1b]9;9;") || started.elapsed() > Duration::from_secs(10)) {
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
    let Some(home) = wsl_home() else {
        eprintln!("skipped: no WSL distribution");
        return;
    };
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
