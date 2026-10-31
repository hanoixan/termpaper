//! `termpaper -w` / `-W` end to end, off Windows: the real `termpaper` binary as the caller,
//! against a server of the test's own that runs each pane as the app does (`spawn::launch`, in a
//! pseudo terminal) but with no window. Checks the exit status, the caller's folder, environment
//! and shell, Ctrl+C and Ctrl+Z on the caller, and job control in the pane (Ctrl+Z, fg, bg), in bash
//! and, where it is installed, zsh. Each caller gets a scratch HOME, so no user's startup files run.
#![cfg(unix)]
// The callers are reaped with libc::waitpid (`exit_of`), which also sees them stop: never Child::wait.
#![allow(clippy::zombie_processes)]

use portable_pty::{native_pty_system, PtySize};
use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use termpaper_lib::spawn::channel::{self, Listener};
use termpaper_lib::spawn::launch::{self, PaneEnv, Scripts};
use termpaper_lib::spawn::protocol::Request;
use termpaper_lib::spawn::server::{serve, ExitNotice, Spawned, Spawner};

const EXE: &str = env!("CARGO_BIN_EXE_termpaper");

/// A pane the fake app runs: its input and what it has shown.
struct Pane {
    input: Mutex<Box<dyn Write + Send>>,
    output: Arc<Mutex<Vec<u8>>>,
}

impl Pane {
    fn type_keys(&self, keys: &[u8]) {
        let mut input = self.input.lock().unwrap();
        input.write_all(keys).unwrap();
        input.flush().unwrap();
    }

    fn shown(&self) -> String {
        String::from_utf8_lossy(&self.output.lock().unwrap()).into_owned()
    }
}

/// The fake app: each request's pane in a pseudo terminal of its own.
struct PtyApp {
    scripts: Scripts,
    panes: Mutex<Vec<Arc<Pane>>>,
    requests: Mutex<Vec<Request>>,
    /// Each pane's exit notice, until its process ends (`close_all` drops them: windows closed).
    notices: Arc<Mutex<Vec<Option<ExitNotice>>>>,
}

impl PtyApp {
    fn close_all(&self) {
        for n in self.notices.lock().unwrap().iter_mut() {
            drop(n.take());
        }
    }
}

impl Spawner for PtyApp {
    fn spawn(&self, request: Request, exit: ExitNotice) -> Result<Spawned, String> {
        self.requests.lock().unwrap().push(request.clone());
        let l = launch::launch(&request, "/bin/sh", Some(&self.scripts));
        let pane_env = PaneEnv {
            set: vec![("TERMPAPER_PANE_ID".into(), "test-pane".into())],
            removed: termpaper_lib::spawn::termenv::not_inherited,
        };
        let cmd = launch::command(&request, &l, &pane_env);
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let output = Arc::new(Mutex::new(Vec::new()));
        let pane = Arc::new(Pane {
            input: Mutex::new(writer),
            output: output.clone(),
        });
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                output.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        let master = pair.master;
        let slot = {
            let mut notices = self.notices.lock().unwrap();
            notices.push(Some(exit));
            notices.len() - 1
        };
        let notices = self.notices.clone();
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|s| i64::from(s.exit_code()));
            drop(master);
            let exit = notices.lock().unwrap()[slot].take();
            if let Some(exit) = exit {
                exit.send(code);
            }
        });
        self.panes.lock().unwrap().push(pane.clone());
        Ok(Spawned {
            window: "test-window".into(),
            interrupt: Box::new(move || pane.type_keys(b"\x03")),
            gone: Box::new(|| {}),
        })
    }
}

/// A fake app on a profile's channel of its own, and the folders a test's callers use.
struct Fixture {
    app: Arc<PtyApp>,
    profile: PathBuf,
    /// The callers' folder and HOME.
    dir: PathBuf,
    /// Everything the test made, removed at its end, with the channel's socket.
    base: PathBuf,
    /// The runtime folder its callers are told (`TERMPAPER_RUNTIME_DIR`): short, under /tmp, as a
    /// socket's path has a small limit (104 bytes on macOS, whose temporary folder is long).
    run: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        channel::channel_in(&self.run, Some(&self.profile)).remove();
        let _ = std::fs::remove_dir(&self.run);
        if self.base.is_dir() && self.base.starts_with(std::env::temp_dir()) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }
}

fn fixture(name: &str) -> Fixture {
    let base = std::env::temp_dir().join(format!(
        "termpaper-spawn-test-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&base);
    let dir = base.join("work");
    std::fs::create_dir_all(&dir).unwrap();
    // The callers' HOME: a zsh file there, so zsh's new-user wizard never takes a bare zsh pane.
    std::fs::write(dir.join(".zshenv"), "").unwrap();
    let profile = base.join("profile");
    let scripts = launch::install_scripts(&base.join("scripts")).unwrap();
    let app = Arc::new(PtyApp {
        scripts,
        panes: Mutex::default(),
        requests: Mutex::default(),
        notices: Arc::default(),
    });
    // A runtime folder of the test's own (its callers are told it): never the user's.
    static FIXTURES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = FIXTURES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let run = PathBuf::from(format!("/tmp/tpt-{}-{n}", std::process::id()));
    channel::private_dir(&run).unwrap();
    let listener = Listener::bind(&channel::channel_in(&run, Some(&profile))).unwrap();
    serve(listener, app.clone());
    Fixture {
        app,
        profile,
        dir,
        base,
        run,
    }
}

impl Fixture {
    /// `termpaper <flag> <command...>` from `shell`'s kind of caller, in the test's folder.
    fn caller(&self, shell: &str, flag: &str, command: &[&str]) -> Command {
        let mut cmd = Command::new(EXE);
        cmd.arg(flag).args(command);
        self.prepare(&mut cmd, shell);
        cmd
    }

    fn prepare(&self, cmd: &mut Command, shell: &str) {
        cmd.current_dir(&self.dir)
            .env("TERMPAPER_PROFILE", &self.profile)
            .env(channel::RUNTIME_DIR, &self.run)
            .env("SHELL", shell)
            .env("HOME", &self.dir)
            .env("TP_PROBE", "from-the-caller")
            // Never an app of its own, should the fake one not answer.
            .env("TERMPAPER_SPAWN_NO_START", "1")
            .env_remove("TERMPAPER_WINDOW")
            .env_remove("TERMPAPER_PANE_ID")
            .env_remove("ZDOTDIR")
            .env_remove("BASH_ENV")
            .env_remove("ENV")
            .env_remove("PROMPT_COMMAND")
            .stdin(Stdio::null())
            .process_group(0);
    }

    fn ready(&self) -> PathBuf {
        self.dir.join("ready")
    }

    fn wait_ready(&self) {
        until("the command to start", Duration::from_secs(20), || {
            self.ready().exists()
        });
    }

    fn pane(&self) -> Arc<Pane> {
        until("a pane", Duration::from_secs(10), || {
            !self.app.panes.lock().unwrap().is_empty()
        });
        self.app.panes.lock().unwrap().last().unwrap().clone()
    }
}

fn until(what: &str, limit: Duration, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Waits (up to `limit`) for process `pid` to exit; its exit status.
fn exit_of(pid: i32, limit: Duration) -> i32 {
    let deadline = Instant::now() + limit;
    loop {
        let mut status = 0;
        let r = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
        if r == pid {
            assert!(
                libc::WIFEXITED(status),
                "the caller was killed: status {status}"
            );
            return libc::WEXITSTATUS(status);
        }
        if Instant::now() > deadline {
            unsafe { libc::kill(pid, libc::SIGKILL) };
            panic!("the caller did not exit within {limit:?}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn run(cmd: &mut Command) -> i32 {
    let child = cmd.spawn().unwrap();
    exit_of(child.id() as i32, Duration::from_secs(30))
}

fn shells() -> Vec<&'static str> {
    ["/bin/bash", "/bin/zsh"]
        .into_iter()
        .filter(|s| Path::new(s).exists())
        .collect()
}

#[test]
fn the_caller_exits_with_the_commands_status() {
    for shell in shells() {
        let f = fixture(&format!("status-{}", shell.rsplit('/').next().unwrap()));
        assert_eq!(
            run(&mut f.caller(shell, "-w", &["sh -c 'exit 3'"])),
            3,
            "{shell}"
        );
        assert_eq!(run(&mut f.caller(shell, "-w", &["true"])), 0, "{shell}");
        assert_eq!(run(&mut f.caller(shell, "-w", &["false"])), 1, "{shell}");
    }
}

#[test]
fn the_command_runs_in_the_callers_folder_with_its_environment() {
    for shell in shells() {
        let f = fixture(&format!("env-{}", shell.rsplit('/').next().unwrap()));
        std::fs::write(f.dir.join("marker"), "").unwrap();
        let check = r#"test -f marker && test "$TP_PROBE" = from-the-caller && test -z "$TERMPAPER_RUN" && test "$TERMPAPER_PANE_ID" = test-pane"#;
        assert_eq!(run(&mut f.caller(shell, "-w", &[check])), 0, "{shell}");
    }
}

#[test]
fn several_words_reach_the_command_each_as_one() {
    for shell in shells() {
        let f = fixture(&format!("words-{}", shell.rsplit('/').next().unwrap()));
        assert_eq!(
            run(&mut f.caller(shell, "-w", &["test", "a b", "=", "a b"])),
            0,
            "{shell}"
        );
        assert_eq!(
            run(&mut f.caller(shell, "-w", &["test", "it's $HOME", "=", "it's $HOME"])),
            0,
            "{shell}"
        );
    }
}

#[test]
fn the_callers_own_shell_is_the_panes() {
    let f = fixture("parent");
    // Run from bash (not exec'd: the line has more after it), with SHELL naming another shell.
    let mut cmd = Command::new("/bin/bash");
    cmd.args(["-c", r#""$0" -w true; exit $?"#, EXE]);
    f.prepare(&mut cmd, "/bin/sh");
    assert_eq!(run(&mut cmd), 0);
    let shell = f.app.requests.lock().unwrap()[0].shell.clone().unwrap();
    assert!(shell.ends_with("/bash"), "{shell}");
}

#[test]
fn ctrl_c_in_the_caller_interrupts_the_command() {
    for shell in shells() {
        let f = fixture(&format!("sigint-{}", shell.rsplit('/').next().unwrap()));
        let child = f
            .caller(shell, "-w", &["touch ready; sleep 30"])
            .spawn()
            .unwrap();
        f.wait_ready();
        // The sleep is the pane's foreground job once the touch is done.
        std::thread::sleep(Duration::from_millis(300));
        unsafe { libc::kill(child.id() as i32, libc::SIGINT) };
        assert_eq!(
            exit_of(child.id() as i32, Duration::from_secs(10)),
            130,
            "{shell}"
        );
    }
}

#[test]
fn ctrl_c_ends_the_caller_promptly_even_when_the_command_ignores_it() {
    let f = fixture("sigint-ignored");
    let child = f
        .caller(
            "/bin/bash",
            "-w",
            &["sh -c 'trap \"\" INT; touch ready; sleep 30'"],
        )
        .spawn()
        .unwrap();
    f.wait_ready();
    std::thread::sleep(Duration::from_millis(300));
    let sent = Instant::now();
    unsafe { libc::kill(child.id() as i32, libc::SIGINT) };
    assert_eq!(exit_of(child.id() as i32, Duration::from_secs(10)), 130);
    assert!(
        sent.elapsed() < Duration::from_secs(5),
        "ended after {:?}",
        sent.elapsed()
    );
}

#[test]
fn a_second_ctrl_c_ends_the_caller_at_once() {
    let f = fixture("sigint-twice");
    let child = f
        .caller(
            "/bin/bash",
            "-w",
            &["sh -c 'trap \"\" INT; touch ready; sleep 30'"],
        )
        .spawn()
        .unwrap();
    f.wait_ready();
    std::thread::sleep(Duration::from_millis(300));
    let sent = Instant::now();
    unsafe { libc::kill(child.id() as i32, libc::SIGINT) };
    std::thread::sleep(Duration::from_millis(200));
    unsafe { libc::kill(child.id() as i32, libc::SIGINT) };
    assert_eq!(exit_of(child.id() as i32, Duration::from_secs(10)), 130);
    assert!(
        sent.elapsed() < termpaper_lib::spawn::client::INTERRUPT_GRACE,
        "ended after {:?}",
        sent.elapsed()
    );
}

#[test]
fn ctrl_z_stops_the_caller_while_the_command_goes_on_and_bg_resumes_the_wait() {
    for shell in shells() {
        let f = fixture(&format!("sigtstp-{}", shell.rsplit('/').next().unwrap()));
        let child = f
            .caller(shell, "-w", &["touch ready; sleep 2; exit 5"])
            .spawn()
            .unwrap();
        let pid = child.id() as i32;
        f.wait_ready();
        unsafe { libc::kill(pid, libc::SIGTSTP) };
        let mut status = 0;
        assert_eq!(
            unsafe { libc::waitpid(pid, &mut status, libc::WUNTRACED) },
            pid
        );
        assert!(libc::WIFSTOPPED(status), "{shell}: the caller stops");
        // The command finishes while the caller is stopped; its exit waits for the caller.
        std::thread::sleep(Duration::from_secs(3));
        unsafe { libc::kill(pid, libc::SIGCONT) };
        assert_eq!(exit_of(pid, Duration::from_secs(5)), 5, "{shell}");
    }
}

#[test]
fn a_command_stopped_in_its_pane_can_be_resumed_with_fg() {
    for shell in shells() {
        let f = fixture(&format!("fg-{}", shell.rsplit('/').next().unwrap()));
        let child = f
            .caller(shell, "-w", &["sh -c 'touch ready; sleep 2; exit 7'"])
            .spawn()
            .unwrap();
        f.wait_ready();
        let pane = f.pane();
        pane.type_keys(b"\x1a");
        until("the job to stop", Duration::from_secs(10), || {
            let shown = pane.shown().to_lowercase();
            shown.contains("stopped") || shown.contains("suspended")
        });
        pane.type_keys(b"fg\r");
        let code = exit_of(child.id() as i32, Duration::from_secs(15));
        assert_eq!(code, 7, "{shell}: {}", pane.shown());
    }
}

#[test]
fn a_command_stopped_in_its_pane_can_go_on_in_the_background() {
    for shell in shells() {
        let f = fixture(&format!("bg-{}", shell.rsplit('/').next().unwrap()));
        let child = f
            .caller(shell, "-w", &["sh -c 'touch ready; sleep 2; exit 6'"])
            .spawn()
            .unwrap();
        f.wait_ready();
        let pane = f.pane();
        pane.type_keys(b"\x1a");
        until("the job to stop", Duration::from_secs(10), || {
            let shown = pane.shown().to_lowercase();
            shown.contains("stopped") || shown.contains("suspended")
        });
        pane.type_keys(b"bg\r");
        // The shell stays while the job runs, and takes commands.
        pane.type_keys(b"echo STILL-HERE\r");
        until(
            "the shell to take a command",
            Duration::from_secs(10),
            || pane.shown().contains("STILL-HERE\r\n"),
        );
        // Once it has ended, the next prompt ends the shell, with the job's status.
        std::thread::sleep(Duration::from_secs(3));
        pane.type_keys(b"\r");
        let code = exit_of(child.id() as i32, Duration::from_secs(15));
        assert_eq!(code, 6, "{shell}: {}", pane.shown());
    }
}

#[test]
fn with_no_command_the_pane_is_the_shell_and_its_exit_the_status() {
    for shell in shells() {
        let f = fixture(&format!("bare-{}", shell.rsplit('/').next().unwrap()));
        let child = f.caller(shell, "-w", &[]).spawn().unwrap();
        let pane = f.pane();
        // Typed once the shell has drawn something (its prompt).
        until("a prompt", Duration::from_secs(10), || {
            !pane.shown().is_empty()
        });
        pane.type_keys(b"exit 4\r");
        assert_eq!(
            exit_of(child.id() as i32, Duration::from_secs(15)),
            4,
            "{shell}"
        );
    }
}

#[test]
fn dash_big_w_returns_at_once_while_the_command_runs() {
    let f = fixture("detach");
    let started = Instant::now();
    assert_eq!(
        run(&mut f.caller("/bin/bash", "-W", &["touch ready; sleep 5"])),
        0
    );
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "returned only after {:?}",
        started.elapsed()
    );
    f.wait_ready();
    assert!(!f.app.requests.lock().unwrap()[0].wait);
}

#[test]
fn the_users_startup_files_run_and_the_command_still_does() {
    for shell in shells() {
        let f = fixture(&format!("rc-{}", shell.rsplit('/').next().unwrap()));
        // Startup files that print, keep a PROMPT_COMMAND (string) and a CHLD trap, or define their
        // own zle-line-init and precmd, as frameworks do.
        std::fs::write(
            f.dir.join(".bashrc"),
            "echo BASHRC-RAN\nPROMPT_COMMAND='true'\ntrap 'true' CHLD\n",
        )
        .unwrap();
        std::fs::write(
            f.dir.join(".zshrc"),
            "echo ZSHRC-RAN\nzle-line-init() { : }\nzle -N zle-line-init\nprecmd() { : }\n",
        )
        .unwrap();
        let child = f.caller(shell, "-w", &["sh -c 'exit 9'"]).spawn().unwrap();
        let code = exit_of(child.id() as i32, Duration::from_secs(20));
        let shown = f.pane().shown();
        assert_eq!(code, 9, "{shell}: {shown}");
        assert!(
            shown.contains("RC-RAN"),
            "{shell}: the user's file ran: {shown}"
        );
    }
}

#[test]
fn dash_big_w_holds_none_of_the_callers_pipes() {
    // `x=$(termpaper -W ...)` returns at once: the waiter keeps no copy of the caller's stdout.
    let f = fixture("pipes");
    let mut child = f
        .caller("/bin/bash", "-W", &["touch ready; sleep 5"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        let _ = out.read_to_end(&mut all);
        let _ = tx.send(());
    });
    rx.recv_timeout(Duration::from_secs(4))
        .expect("the caller's stdout closed before the command ended");
    assert_eq!(exit_of(child.id() as i32, Duration::from_secs(5)), 0);
}

#[test]
fn the_window_closing_first_is_said_and_exits_1() {
    // A fake app that drops the pane's exit notice: the window closed before the command ended.
    let f = fixture("closed");
    let child = f
        .caller("/bin/bash", "-w", &["touch ready; sleep 30"])
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    f.wait_ready();
    f.app.close_all();
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("termpaper:"),
        "says why"
    );
}

#[test]
fn a_caller_with_no_app_and_told_to_start_none_says_so() {
    let f = fixture("none");
    let out = Command::new(EXE)
        .args(["-w", "true"])
        .env("TERMPAPER_PROFILE", f.profile.join("another"))
        .env(channel::RUNTIME_DIR, &f.run)
        .env("TERMPAPER_SPAWN_NO_START", "1")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(125));
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(said.contains("no Termpaper is running"), "{said}");
}

#[test]
fn a_mistake_before_dash_w_is_said_not_taken_for_a_launch() {
    let out = Command::new(EXE)
        .args(["--no-such-flag", "-w", "true"])
        .env("TERMPAPER_SPAWN_NO_START", "1")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&out.stderr).contains("--no-such-flag"));
}
