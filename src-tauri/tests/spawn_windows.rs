//! `termpaper -W` on Windows, without a window: `-w` is refused (exit 2, saying why), `-W` asks the
//! app and returns at once, and a pane's command runs in cmd.exe and PowerShell as typed there,
//! exiting with its status (the pane run as the app runs it, in a pseudo console of the test's).
#![cfg(windows)]

use portable_pty::{native_pty_system, PtySize};
use std::process::Command;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use termpaper_lib::spawn::channel::{self, Listener};
use termpaper_lib::spawn::launch::{self, PaneEnv};
use termpaper_lib::spawn::protocol::Request;
use termpaper_lib::spawn::server::{serve, ExitNotice, Spawned, Spawner};

const EXE: &str = env!("CARGO_BIN_EXE_termpaper");

#[test]
fn dash_w_is_refused_saying_why() {
    let out = Command::new(EXE)
        .args(["-w", "dir"])
        .env("TERMPAPER_SPAWN_NO_START", "1")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(
        said.contains("not available on Windows") && said.contains("-W"),
        "{said}"
    );
}

#[test]
fn a_mistake_before_dash_big_w_is_said_not_taken_for_a_launch() {
    let out = Command::new(EXE)
        .args(["--no-such-flag", "-W", "dir"])
        .env("TERMPAPER_SPAWN_NO_START", "1")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&out.stderr).contains("--no-such-flag"));
}

/// Runs `request`'s pane as the app would, in a pseudo console; its exit code and what it showed.
fn run_pane(request: &Request) -> (Option<u32>, String) {
    let l = launch::launch(request, "cmd.exe", None);
    let env = PaneEnv {
        set: Vec::new(),
        removed: |_| false,
    };
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut child = pair
        .slave
        .spawn_command(launch::command(request, &l, &env))
        .unwrap();
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().unwrap();
    let output = Arc::new(Mutex::new(Vec::new()));
    let out = output.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = std::io::Read::read(&mut reader, &mut buf) {
            if n == 0 {
                break;
            }
            out.lock().unwrap().extend_from_slice(&buf[..n]);
        }
    });
    let code = child.wait().ok().map(|s| s.exit_code());
    std::thread::sleep(Duration::from_millis(300));
    drop(pair.master);
    let shown = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
    (code, shown)
}

fn request(shell: &str, command: &[&str]) -> Request {
    Request {
        cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        env: std::env::vars()
            .chain([("TP_PROBE".to_string(), "from-the-caller".to_string())])
            .collect(),
        shell: Some(shell.into()),
        command: command.iter().map(|s| s.to_string()).collect(),
        window: None,
        wait: false,
        note: None,
        title: None,
        hold: false,
    }
}

#[test]
fn cmd_runs_the_line_as_typed_and_exits_with_its_status() {
    let (code, shown) = run_pane(&request("cmd.exe", &["echo [%TP_PROBE%] & exit 3"]));
    assert_eq!(code, Some(3), "{shown}");
    assert!(shown.contains("[from-the-caller]"), "{shown}");
    let (code, shown) = run_pane(&request("cmd.exe", &[r#"echo "a  b" & exit 4"#]));
    assert_eq!(code, Some(4), "{shown}");
    assert!(shown.contains("\"a  b\""), "{shown}");
    let (code, shown) = run_pane(&request("cmd.exe", &["cd"]));
    assert_eq!(code, Some(0));
    let temp = std::env::temp_dir()
        .to_string_lossy()
        .trim_end_matches('\\')
        .to_lowercase();
    assert!(
        shown.to_lowercase().contains(&temp),
        "the caller's folder: {shown}"
    );
}

#[test]
fn cmd_gets_several_words_each_as_one() {
    let (code, shown) = run_pane(&request("cmd.exe", &["echo", "a&b", "c d"]));
    assert_eq!(code, Some(0));
    assert!(shown.contains(r#""a&b" "c d""#), "{shown}");
}

#[test]
fn powershell_exits_with_the_status_of_what_it_ran() {
    let ps = "powershell.exe";
    assert_eq!(run_pane(&request(ps, &["exit 5"])).0, Some(5));
    assert_eq!(run_pane(&request(ps, &["cmd /c exit 4"])).0, Some(4));
    assert_eq!(
        run_pane(&request(ps, &["Get-Item C:\\no\\such\\thing"])).0,
        Some(1)
    );
    let (code, shown) = run_pane(&request(ps, &["Write-Output $env:TP_PROBE"]));
    assert_eq!(code, Some(0));
    assert!(shown.contains("from-the-caller"), "{shown}");
}

/// A fake app that only records requests and keeps their exits for the test.
struct Recorder(Mutex<mpsc::Sender<(Request, ExitNotice)>>);

impl Spawner for Recorder {
    fn spawn(&self, request: Request, exit: ExitNotice) -> Result<Spawned, String> {
        self.0.lock().unwrap().send((request, exit)).unwrap();
        Ok(Spawned {
            window: "w".into(),
            interrupt: Box::new(|| {}),
            gone: Box::new(|| {}),
        })
    }
}

#[test]
fn a_server_that_is_not_termpaper_gets_nothing() {
    // The test's own server, untrusted: the caller refuses it before sending its request.
    let profile = std::env::temp_dir().join(format!(
        "termpaper-spawn-win-untrusted-{}",
        std::process::id()
    ));
    let (tx, rx) = mpsc::channel();
    serve(
        Listener::bind(&channel::channel(Some(&profile)).unwrap()).unwrap(),
        Arc::new(Recorder(Mutex::new(tx))),
    );
    let out = Command::new(EXE)
        .args(["-W", "dir"])
        .env("TERMPAPER_PROFILE", &profile)
        .env("TERMPAPER_SPAWN_NO_START", "1")
        .env_remove("TERMPAPER_SPAWN_TRUST_SERVER")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(125));
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("another program holds"),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        rx.recv_timeout(Duration::from_millis(500)).is_err(),
        "no request reached it"
    );
}

#[test]
fn dash_big_w_holds_none_of_the_callers_pipes() {
    // `for /f %a in ('termpaper -W ...')` returns at once: the waiter inherits no handle but its pipe.
    let profile =
        std::env::temp_dir().join(format!("termpaper-spawn-win-pipes-{}", std::process::id()));
    let (tx, rx) = mpsc::channel();
    serve(
        Listener::bind(&channel::channel(Some(&profile)).unwrap()).unwrap(),
        Arc::new(Recorder(Mutex::new(tx))),
    );
    let mut child = Command::new(EXE)
        .args(["-W", "ping", "-n", "30", "127.0.0.1"])
        .env("TERMPAPER_PROFILE", &profile)
        .env("TERMPAPER_SPAWN_NO_START", "1")
        // The test's own server is not Termpaper: trusted by name.
        .env(
            "TERMPAPER_SPAWN_TRUST_SERVER",
            std::env::current_exe().unwrap(),
        )
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = child.stdout.take().unwrap();
    let (done_tx, done) = mpsc::channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        let _ = std::io::Read::read_to_end(&mut out, &mut all);
        let _ = done_tx.send(());
    });
    let (_request, exit) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    done.recv_timeout(Duration::from_secs(10))
        .expect("the caller's stdout closed while the command still runs");
    assert_eq!(child.wait().unwrap().code(), Some(0));
    exit.send(Some(0));
}

#[test]
fn dash_big_w_asks_the_app_and_returns_at_once() {
    let profile = std::env::temp_dir().join(format!("termpaper-spawn-win-{}", std::process::id()));
    let (tx, rx) = mpsc::channel();
    serve(
        Listener::bind(&channel::channel(Some(&profile)).unwrap()).unwrap(),
        Arc::new(Recorder(Mutex::new(tx))),
    );
    let started = Instant::now();
    let status = Command::new(EXE)
        .args(["-W", "ping", "-n", "30", "127.0.0.1"])
        .current_dir(std::env::temp_dir())
        .env("TERMPAPER_PROFILE", &profile)
        .env("TERMPAPER_SPAWN_NO_START", "1")
        .env(
            "TERMPAPER_SPAWN_TRUST_SERVER",
            std::env::current_exe().unwrap(),
        )
        .env("TP_PROBE", "from-the-caller")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(0));
    let (request, exit) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(!request.wait);
    assert_eq!(request.command, ["ping", "-n", "30", "127.0.0.1"]);
    assert!(request
        .env
        .iter()
        .any(|(k, v)| k == "TP_PROBE" && v == "from-the-caller"));
    // The caller has gone; its waiter, in the background, takes the exit.
    exit.send(Some(0));
}
