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
        eprintln!("skipped: ZDOTDIR is set here, so the user's files are not the scratch HOME's");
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
