use super::*;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// `shell`'s output from a prompt's B, after `command` (ending in CR) was typed there: the marks
/// seen, in order, the output, and where that prompt's B is in it. The first prompt's, or with
/// `setup` (a line ending in CR) the one after it, `setup` typed at the first.
fn marks_around(shell: &str, setup: Option<&str>, command: &str) -> (Vec<String>, String, usize) {
    let _serial = crate::session::SPAWN_SERIAL
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let (mut session, mut reader) = spawn_shell(shell, 24, 120, None, &[], None).expect("spawn");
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
    let file = std::env::temp_dir().join(format!("tp-marks-history-{}.txt", std::process::id()));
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
