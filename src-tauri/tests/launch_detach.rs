//! A plain launch from a terminal, end to end, off Windows: the real `termpaper` binary in a pseudo
//! terminal, deciding as a release build (`TERMPAPER_TEST_DETACH`). With no app running it starts
//! one detached (a session of its own) and exits 0 at once, printing nothing; a second launch
//! hands itself to that app and exits as fast, as quiet; two at once leave one app.
//!
//! The app has no display here: it builds no window (`TERMPAPER_TEST_NO_GUI`, debug builds only),
//! and writes what it was asked to a file. HOME, every XDG folder and the channel's folder are the
//! test's own; the test stops the app it started.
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
        Scratch(dir)
    }

    fn record(&self) -> PathBuf {
        self.0.join("record")
    }

    fn lines(&self) -> Vec<String> {
        std::fs::read_to_string(self.record())
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// Waits for `n` lines starting with `what`.
    fn wait_for(&self, what: &str, n: usize) -> Vec<String> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let got: Vec<String> = self
                .lines()
                .into_iter()
                .filter(|l| l.starts_with(what))
                .collect();
            if got.len() >= n || Instant::now() > deadline {
                return got;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The apps started (their pids, from the record).
    fn apps(&self) -> Vec<i32> {
        self.lines()
            .iter()
            .filter_map(|l| l.strip_prefix("start "))
            .filter_map(|l| l.split(' ').next()?.parse().ok())
            .collect()
    }

    /// `termpaper args` in a pseudo terminal: its exit status, what it printed, how long it took.
    fn launch(&self, args: &[&str]) -> (u32, String, Duration) {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut cmd = CommandBuilder::new(EXE);
        cmd.args(args);
        cmd.cwd(&self.0);
        let dir = &self.0;
        for (k, v) in [
            ("HOME", dir.clone()),
            ("XDG_CONFIG_HOME", dir.join("config")),
            ("XDG_DATA_HOME", dir.join("data")),
            ("XDG_CACHE_HOME", dir.join("cache")),
            ("XDG_STATE_HOME", dir.join("state")),
            ("XDG_RUNTIME_DIR", dir.join("xdg")),
            ("TERMPAPER_RUNTIME_DIR", dir.join("run")),
            ("TERMPAPER_TEST_NO_GUI", self.record()),
        ] {
            cmd.env(k, v);
        }
        cmd.env("TERMPAPER_TEST_DETACH", "1");
        for k in ["DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"] {
            cmd.env_remove(k);
        }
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
            if started.elapsed() > Duration::from_secs(20) {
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
        if self.0.starts_with(std::env::temp_dir()) {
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

    // A second launch, the app running: handed over, as fast, as quiet.
    let (code, shown, took) = s.launch(&["--shell", "/bin/bash"]);
    assert_eq!((code, shown.as_str()), (0, ""));
    assert!(took < Duration::from_secs(3), "took {took:?}");
    assert_eq!(s.wait_for("launch ", 1), vec!["launch --shell /bin/bash"]);
    assert_eq!(s.apps(), vec![app], "still one app");
}

#[test]
fn two_launches_at_once_from_terminals_leave_one_app() {
    let s = Arc::new(Scratch::new("twice"));
    let both: Vec<_> = (0..2)
        .map(|_| {
            let s = s.clone();
            std::thread::spawn(move || s.launch(&[]))
        })
        .collect();
    for t in both {
        let (code, shown, _) = t.join().unwrap();
        assert_eq!((code, shown.as_str()), (0, ""));
    }
    assert_eq!(s.wait_for("launch", 1).len(), 1, "{:?}", s.lines());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(s.apps().len(), 1, "{:?}", s.lines());
}

#[test]
fn a_mistake_from_a_terminal_is_said() {
    let s = Scratch::new("mistake");
    let (code, shown, _) = s.launch(&["--no-such-flag"]);
    assert_eq!(code, 2);
    assert!(shown.contains("--no-such-flag"), "{shown}");
    assert!(s.apps().is_empty());
}
