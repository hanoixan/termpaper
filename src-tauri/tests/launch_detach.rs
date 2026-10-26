//! A plain launch from a terminal, end to end, off Windows: the real `termpaper` binary in a pseudo
//! terminal, deciding as a release build (`TERMPAPER_TEST_DETACH`). With no app running it starts
//! one detached (a session of its own, in the home folder, holding nothing of the launch's) and
//! exits 0 once that app says it is up, printing nothing; a second launch hands itself to that app
//! and exits as fast, as quiet; two at once leave one app; a launch with no terminal runs in place;
//! an app that cannot start is said, in one line pointing at the log, with a nonzero exit.
//!
//! Isolated by construction: no display, no bus, HOME, every XDG folder and the channel's folder
//! the test's own, and `TERMPAPER_TEST_FORBID_GUI` (debug builds only), with which no process the
//! test starts can start a GUI at all (it logs that it could not start, and exits). The apps that
//! serve build no window (`TERMPAPER_TEST_NO_GUI`) and write what they were asked to a file; the
//! test stops every app it started (and, on Linux, any process naming its channel folder).
#![cfg(unix)]

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const EXE: &str = env!("CARGO_BIN_EXE_termpaper");

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir =
            std::env::temp_dir().join(format!("termpaper-detach-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("run")).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir.join("run"), std::fs::Permissions::from_mode(0o700)).unwrap();
        Scratch(std::fs::canonicalize(dir).unwrap())
    }

    fn record(&self) -> PathBuf {
        self.0.join("record")
    }

    fn log(&self) -> PathBuf {
        let data = self.0.join("data");
        if cfg!(target_os = "macos") {
            self.0.join("Library/Logs/com.termpaper.app/termpaper.log")
        } else {
            data.join("com.termpaper.app/logs/termpaper.log")
        }
    }

    fn lines(&self) -> Vec<String> {
        std::fs::read_to_string(self.record())
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn lines_of(&self, what: &str) -> Vec<String> {
        self.lines()
            .into_iter()
            .filter(|l| l.starts_with(what))
            .collect()
    }

    /// Waits for `n` lines starting with `what`.
    fn wait_for(&self, what: &str, n: usize) -> Vec<String> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let got = self.lines_of(what);
            if got.len() >= n || Instant::now() > deadline {
                return got;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The apps started (their pids, from the record).
    fn apps(&self) -> Vec<i32> {
        self.lines_of("start ")
            .iter()
            .filter_map(|l| l.strip_prefix("start ")?.split(' ').next()?.parse().ok())
            .collect()
    }

    /// The test's environment for `termpaper`: its own folders, no display or bus, no GUI (set,
    /// and removed).
    fn vars(&self, headless: bool) -> (Vec<(&'static str, std::ffi::OsString)>, [&'static str; 4]) {
        let dir = &self.0;
        let mut set: Vec<(&'static str, std::ffi::OsString)> = vec![
            ("HOME", dir.clone().into()),
            ("XDG_CONFIG_HOME", dir.join("config").into()),
            ("XDG_DATA_HOME", dir.join("data").into()),
            ("XDG_CACHE_HOME", dir.join("cache").into()),
            ("XDG_STATE_HOME", dir.join("state").into()),
            ("XDG_RUNTIME_DIR", dir.join("xdg").into()),
            ("TERMPAPER_RUNTIME_DIR", dir.join("run").into()),
            ("TERMPAPER_TEST_DETACH", "1".into()),
            ("TERMPAPER_TEST_FORBID_GUI", "1".into()),
        ];
        if headless {
            set.push(("TERMPAPER_TEST_NO_GUI", self.record().into()));
        }
        let removed = [
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "WAYLAND_SOCKET",
            "DBUS_SESSION_BUS_ADDRESS",
        ];
        (set, removed)
    }

    fn command(&self, args: &[&str], headless: bool) -> CommandBuilder {
        let mut cmd = CommandBuilder::new(EXE);
        cmd.args(args);
        cmd.cwd(&self.0);
        let (set, removed) = self.vars(headless);
        for (k, v) in set {
            cmd.env(k, v);
        }
        for k in removed {
            cmd.env_remove(k);
        }
        cmd
    }

    /// `termpaper args` as a std command with the test's environment.
    fn std_command(&self, args: &[&str], headless: bool) -> std::process::Command {
        let mut cmd = std::process::Command::new(EXE);
        cmd.args(args).current_dir(&self.0);
        let (set, removed) = self.vars(headless);
        for (k, v) in set {
            cmd.env(k, v);
        }
        for k in removed {
            cmd.env_remove(k);
        }
        cmd
    }

    /// `termpaper args` in a pseudo terminal: its exit status, what it printed, how long it took.
    fn launch(&self, args: &[&str]) -> (u32, String, Duration) {
        self.launch_with(args, true)
    }

    fn launch_with(&self, args: &[&str], headless: bool) -> (u32, String, Duration) {
        self.launch_env(args, headless, &[], &[])
    }

    /// As `launch_with`, with `set` set and `removed` taken out of the test's environment.
    fn launch_env(
        &self,
        args: &[&str],
        headless: bool,
        set: &[(&str, &str)],
        removed: &[&str],
    ) -> (u32, String, Duration) {
        let mut cmd = self.command(args, headless);
        for (k, v) in set {
            cmd.env(k, v);
        }
        for k in removed {
            cmd.env_remove(k);
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let started = Instant::now();
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let shown = Arc::new(Mutex::new(Vec::new()));
        let out = shown.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = std::io::Read::read(&mut reader, &mut buf) {
                if n == 0 {
                    break;
                }
                out.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        let code = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status.exit_code();
            }
            if started.elapsed() > Duration::from_secs(40) {
                let _ = child.kill();
                panic!("the launch did not exit");
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        let took = started.elapsed();
        std::thread::sleep(Duration::from_millis(200));
        drop(pair.master);
        let text = String::from_utf8_lossy(&shown.lock().unwrap()).into_owned();
        (code, text, took)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        for pid in self.apps() {
            unsafe { libc::kill(pid, libc::SIGTERM) };
        }
        // Anything else that names this folder's channel (Linux: its environment).
        #[cfg(target_os = "linux")]
        {
            let mark = format!("TERMPAPER_RUNTIME_DIR={}", self.0.join("run").display());
            for entry in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
                let Ok(pid) = entry.file_name().to_string_lossy().parse::<i32>() else {
                    continue;
                };
                let environ = std::fs::read(entry.path().join("environ")).unwrap_or_default();
                if environ.split(|&b| b == 0).any(|v| v == mark.as_bytes()) {
                    unsafe { libc::kill(pid, libc::SIGTERM) };
                }
            }
        }
        if self
            .0
            .starts_with(std::fs::canonicalize(std::env::temp_dir()).unwrap())
        {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

fn alive(pid: i32) -> bool {
    unsafe { libc::kill(pid, 0) == 0 }
}

#[test]
fn a_terminals_launch_leaves_the_app_detached_and_returns_at_once_saying_nothing() {
    let s = Scratch::new("first");
    let (code, shown, took) = s.launch(&["--shell", "/bin/sh"]);
    assert_eq!(code, 0, "{shown}");
    assert_eq!(shown, "", "nothing printed");
    assert!(took < Duration::from_secs(5), "took {took:?}");
    let started = s.wait_for("start ", 1);
    assert_eq!(started.len(), 1, "{started:?}");
    assert!(started[0].ends_with(" --shell /bin/sh"), "{started:?}");
    let app = s.apps()[0];
    assert!(alive(app), "the app is left running");
    let session = unsafe { libc::getsid(app) };
    assert_eq!(session, app, "in a session of its own");
    assert_ne!(session, unsafe { libc::getsid(0) });
    // In the home folder, holding nothing of the launch's (its terminal, its other descriptors).
    assert_eq!(
        s.wait_for("cwd ", 1),
        vec![format!("cwd {}", s.0.display())]
    );
    #[cfg(target_os = "linux")]
    {
        let fds = std::fs::read_dir(format!("/proc/{app}/fd")).unwrap();
        for fd in fds.flatten() {
            let n: i32 = fd.file_name().to_string_lossy().parse().unwrap();
            let to = std::fs::read_link(fd.path()).unwrap_or_default();
            let to = to.to_string_lossy();
            if n < 3 {
                assert_eq!(to, "/dev/null", "fd {n}");
            }
            assert!(
                !to.contains("/dev/pts") && !to.contains("ptmx"),
                "fd {n}: {to}"
            );
        }
    }

    // A second launch, the app running: handed over, as fast, as quiet.
    let (code, shown, took) = s.launch(&["--shell", "/bin/bash"]);
    assert_eq!((code, shown.as_str()), (0, ""));
    assert!(took < Duration::from_secs(3), "took {took:?}");
    assert_eq!(s.wait_for("launch ", 1), vec!["launch --shell /bin/bash"]);
    assert_eq!(s.apps(), vec![app], "still one app");
}

#[test]
fn two_launches_at_once_from_terminals_leave_one_app_and_one_hand_over() {
    let s = Arc::new(Scratch::new("twice"));
    let both: Vec<_> = (0..2)
        .map(|_| {
            let s = s.clone();
            // A first window that takes 3 s: the one handed over is still waited for, not failed.
            std::thread::spawn(move || {
                s.launch_env(&[], true, &[("TERMPAPER_TEST_READY_AFTER_MS", "3000")], &[])
            })
        })
        .collect();
    for t in both {
        let (code, shown, _) = t.join().unwrap();
        assert_eq!((code, shown.as_str()), (0, ""));
    }
    s.wait_for("launch", 1);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(s.lines_of("start ").len(), 1, "{:?}", s.lines());
    assert_eq!(s.lines_of("launch").len(), 1, "{:?}", s.lines());
}

#[test]
fn a_launch_with_no_terminal_runs_in_place() {
    let s = Scratch::new("in-place");
    let mut cmd = s.std_command(&["--shell", "/bin/sh"], true);
    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let started = s.wait_for("start ", 1);
    let own = child.id() as i32;
    assert_eq!(s.apps(), vec![own], "this process is the app: {started:?}");
    assert!(child.try_wait().unwrap().is_none(), "and runs on");
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn an_app_that_cannot_start_is_said_in_one_line_with_a_nonzero_exit() {
    let s = Scratch::new("cannot");
    // No headless app: the started one comes to its GUI, which the test forbids.
    let (code, shown, took) = s.launch_with(&[], false);
    assert_ne!(code, 0, "{shown}");
    assert!(took < Duration::from_secs(10), "took {took:?}");
    let line = shown.trim_end();
    assert_eq!(line.lines().count(), 1, "{shown:?}");
    assert!(
        line.starts_with("Termpaper could not start: a test forbids a window"),
        "{line}"
    );
    let log = s.log();
    assert!(
        line.ends_with(&format!("(see {})", log.display())),
        "{line}"
    );
    assert!(std::fs::read_to_string(&log)
        .unwrap()
        .contains("could not start: a test forbids a window"));
}

#[test]
fn a_mistake_from_a_terminal_is_said_and_help_is_output() {
    let s = Scratch::new("mistake");
    let (code, shown, _) = s.launch(&["--no-such-flag"]);
    assert_eq!(code, 2);
    assert!(shown.contains("--no-such-flag"), "{shown}");
    assert!(s.apps().is_empty());
    // --help and --version from a terminal (stdin one), stdout a pipe: on stdout, exit 0.
    for (flag, said) in [("--help", "Usage:"), ("--version", "termpaper ")] {
        let (mut master, mut slave) = (0, 0);
        let r = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        assert_eq!(r, 0);
        use std::os::fd::FromRawFd;
        let tty = unsafe { std::fs::File::from_raw_fd(slave) };
        let out = s
            .std_command(&[flag], true)
            .stdin(tty)
            .stderr(std::process::Stdio::piped())
            .output()
            .unwrap();
        unsafe { libc::close(master) };
        assert_eq!(out.status.code(), Some(0), "{flag}");
        assert!(
            String::from_utf8_lossy(&out.stdout).contains(said),
            "{flag}"
        );
        assert!(out.stderr.is_empty(), "{flag}");
    }
}

#[test]
fn an_app_that_dies_saying_nothing_is_told_by_how_it_ended() {
    let s = Scratch::new("silent");
    let (code, shown, _) =
        s.launch_env(&[], false, &[("TERMPAPER_TEST_FORBID_GUI", "exit:3")], &[]);
    assert_ne!(code, 0, "{shown}");
    let line = shown.trim_end();
    assert_eq!(line.lines().count(), 1, "{shown:?}");
    assert!(
        line.starts_with(
            "Termpaper could not start: it exited with code 3 before its window opened (see "
        ),
        "not some line it logged: {line}"
    );
}

#[test]
fn a_run_in_place_that_cannot_start_says_why_on_its_terminal() {
    // A debug build runs in place (as `tauri dev`): with its stderr a terminal, it says why.
    let s = Scratch::new("in-place-fails");
    let (code, shown, _) = s.launch_env(&[], false, &[], &["TERMPAPER_TEST_DETACH"]);
    assert_eq!(code, 1, "{shown}");
    let line = shown.trim_end();
    assert!(
        line.starts_with("Termpaper could not start: a test forbids a window"),
        "{line}"
    );
    assert!(
        line.ends_with(&format!("(see {})", s.log().display())),
        "{line}"
    );
}
