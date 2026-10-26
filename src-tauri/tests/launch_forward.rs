//! A second plain launch, end to end, off Windows: the real `termpaper` binary, started while an app
//! (a server of the test's own, on a channel in a runtime folder of the test's, `TERMPAPER_RUNTIME_DIR`)
//! listens on the user's channel, hands that app its arguments and folder and exits at once; one
//! that `-w`/`-W` started (`--spawn-server`) just exits. (Windows names its pipe for the user, so a
//! test there would reach the user's own Termpaper.)
//!
//! Should a launch ever not find the test's app, it becomes an app itself: so it gets no display
//! (on Linux GTK then fails at once, opening no window) and HOME and every XDG folder in the test's
//! own folder, never the user's settings or sessions. macOS has no display variable to take away:
//! there such a launch would open a window (of a scratch HOME) until the test stops it.
#![cfg(unix)]

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use termpaper_lib::spawn::channel::{self, Listener};
use termpaper_lib::spawn::protocol::Request;
use termpaper_lib::spawn::server::{serve, ExitNotice, Spawned, Spawner};

const EXE: &str = env!("CARGO_BIN_EXE_termpaper");

#[derive(Default)]
struct App(Mutex<Vec<(Vec<String>, String)>>);

impl Spawner for App {
    fn spawn(&self, _: Request, _: ExitNotice) -> Result<Spawned, String> {
        Err("no -w here".into())
    }
    fn launch(&self, args: Vec<String>, cwd: String) {
        self.0.lock().unwrap().push((args, cwd));
    }
}

/// An app listening on the user's channel in a runtime folder of the test's own.
struct Running {
    runtime: PathBuf,
    app: Arc<App>,
}

impl Running {
    fn start(name: &str) -> Running {
        let runtime =
            std::env::temp_dir().join(format!("termpaper-launch-{name}-{}", std::process::id()));
        channel::private_dir(&runtime).unwrap();
        let app = Arc::new(App::default());
        let listener = Listener::bind(&channel::channel_in(&runtime, None)).unwrap();
        serve(listener, app.clone());
        Running { runtime, app }
    }

    /// The binary with `args`, started from `cwd` against this app; its exit status, and how long it took.
    fn launch(&self, args: &[&str], cwd: &std::path::Path) -> (Option<i32>, Duration) {
        let started = Instant::now();
        let mut child = Command::new(EXE)
            .args(args)
            .current_dir(cwd)
            .env(channel::RUNTIME_DIR, &self.runtime)
            .env("HOME", &self.runtime)
            .env("XDG_CONFIG_HOME", self.runtime.join("config"))
            .env("XDG_DATA_HOME", self.runtime.join("data"))
            .env("XDG_CACHE_HOME", self.runtime.join("cache"))
            .env("XDG_STATE_HOME", self.runtime.join("state"))
            .env("XDG_RUNTIME_DIR", self.runtime.join("xdg"))
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .env_remove("DBUS_SESSION_BUS_ADDRESS")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return (status.code(), started.elapsed());
            }
            if started.elapsed() > Duration::from_secs(20) {
                let _ = child.kill();
                let _ = child.wait();
                panic!("the launch did not exit");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn launches(&self, n: usize) -> Vec<(Vec<String>, String)> {
        let deadline = Instant::now() + Duration::from_secs(5);
        while self.app.0.lock().unwrap().len() < n && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        self.app.0.lock().unwrap().clone()
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        channel::channel_in(&self.runtime, None).remove();
        if self.runtime.starts_with(std::env::temp_dir()) {
            let _ = std::fs::remove_dir_all(&self.runtime);
        }
    }
}

#[test]
fn a_second_launch_hands_its_arguments_and_folder_to_the_app_and_exits_at_once() {
    let running = Running::start("plain");
    let cwd = std::env::temp_dir().canonicalize().unwrap();
    let (code, took) = running.launch(&["--shell", "/bin/sh"], &cwd);
    assert_eq!(code, Some(0));
    assert!(took < Duration::from_secs(3), "took {took:?}");
    let got = running.launches(1);
    assert_eq!(got.len(), 1, "{got:?}");
    let (args, folder) = &got[0];
    assert_eq!(&args[1..], ["--shell", "/bin/sh"]);
    assert_eq!(PathBuf::from(folder).canonicalize().unwrap(), cwd);
}

#[test]
fn a_run_dash_w_started_finds_the_app_and_just_goes() {
    let running = Running::start("server");
    let (code, _) = running.launch(&["--spawn-server"], &std::env::temp_dir());
    assert_eq!(code, Some(0));
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        running.app.0.lock().unwrap().is_empty(),
        "nothing handed over"
    );
}
