//! A plain launch from a terminal (Linux, macOS): the window opens and the shell's prompt comes
//! back at once, with nothing printed, whether or not the app runs. The launch never runs the app
//! itself: with an app on the channel it hands itself over (`instance`); with none, it starts the
//! app detached, as `-W` starts one (a session of its own, no stdio, none of this process's
//! descriptors, the home folder, a normal launch's environment), with this launch's arguments, and
//! returns once the app is on the channel. That app (marked `DETACHED`) runs in place, claiming the
//! channel as any launch does, so of two launches at once one app is left, and both windows open.
//!
//! The rule (`how_to_start`): a launch detaches when it is a plain one (no `-w`/`-W`, no profile or
//! self-test, not started by `-w`/`-W`), off Windows, from a terminal (stdin, stdout or stderr is
//! one), not itself a detached app, and from a release build. Every other launch runs the app in
//! place, as before: Finder, the Dock and LaunchServices, a desktop launcher (no terminal), the
//! detached app itself, a debug build (`tauri dev`, whose tooling needs the process), Windows (a
//! GUI program, which a console never waits for). Either way the app's log goes to
//! `termpaper.log` only; the launch says only its own failures (stderr, a nonzero exit).

use crate::cli::Args;
use crate::spawn::channel::{self, Channel, Conn};
use crate::spawn::protocol::{self, ToApp, ToCaller};
use crate::spawn::start;
use std::ffi::OsString;
use std::path::Path;
use std::time::{Duration, Instant};

/// Set in the environment of the app a terminal's launch starts: it runs in place. Taken out of
/// that app's environment at once (its panes never see it).
pub const DETACHED: &str = "TERMPAPER_DETACHED";

/// Set (debug builds only), a debug build decides as a release build does, detaching: for the
/// end-to-end test.
#[cfg(debug_assertions)]
pub const TEST_DETACH: &str = "TERMPAPER_TEST_DETACH";

/// Set (debug builds only) to a file's path, an app that holds the channel builds no window at
/// all: it writes `start <pid> <arguments>` and `cwd <folder>` there, then `launch <arguments>`
/// for each launch handed to it, and serves until stopped. For the end-to-end test, which has no
/// display. With `TERMPAPER_TEST_READY_AFTER_MS`, it says a launch is up only that long after
/// asked, as a slow first window would.
#[cfg(debug_assertions)]
pub const TEST_NO_GUI: &str = "TERMPAPER_TEST_NO_GUI";

/// Set (debug builds only), an app never starts its GUI: where it would, it logs that it could not
/// start and exits 1; set to `exit:<code>`, it exits so, logging nothing (an app that dies saying
/// nothing). The end-to-end test sets it, so nothing it starts can open a window.
#[cfg(debug_assertions)]
pub const TEST_FORBID_GUI: &str = "TERMPAPER_TEST_FORBID_GUI";

/// How an app that could not start says so in its log: the launch that started it reads the
/// reason back (`reason_in_log`).
pub const COULD_NOT_START: &str = "could not start: ";

/// What decides how a launch starts.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Launch {
    /// No `-w`/`-W`, profile, self-test, `--spawn-server` or waiter.
    pub plain: bool,
    /// Started by a terminal's launch (`DETACHED`).
    pub detached: bool,
    /// stdin, stdout or stderr is a terminal.
    pub terminal: bool,
    /// A debug build (`debug_assertions`), not told to decide as a release one (`TEST_DETACH`).
    pub debug: bool,
    pub windows: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Start {
    /// Run the app in this process.
    InPlace,
    /// Start the app detached (or hand over to the one running), and return at once.
    Detach,
}

/// See the module's comment.
pub fn how_to_start(l: &Launch) -> Start {
    if l.plain && !l.windows && l.terminal && !l.detached && !l.debug {
        Start::Detach
    } else {
        Start::InPlace
    }
}

/// Whether `args` make a plain launch.
pub fn plain(args: &Args) -> bool {
    args.spawn().is_none()
        && !args.spawn_server
        && args.self_test.is_none()
        && args.profile.is_none()
        && args.spawn_waiter.is_none()
}

/// This process's launch, from its arguments and environment.
pub fn this_launch(args: &Args) -> Launch {
    #[cfg(debug_assertions)]
    let debug = std::env::var_os(TEST_DETACH).is_none();
    #[cfg(not(debug_assertions))]
    let debug = false;
    Launch {
        plain: plain(args),
        detached: std::env::var_os(DETACHED).is_some(),
        terminal: on_a_terminal(),
        debug,
        windows: cfg!(windows),
    }
}

/// Whether stdin, stdout or stderr is a terminal.
pub fn on_a_terminal() -> bool {
    #[cfg(unix)]
    // SAFETY: isatty takes any descriptor number.
    return (0..3).any(|fd| unsafe { libc::isatty(fd) } == 1);
    #[cfg(not(unix))]
    return false;
}

/// The app a terminal's launch starts: this program with `args` (this launch's, the program
/// left out), detached as `-W` starts one, in the home folder, with a normal launch's environment
/// (`start::app_environment`) and `DETACHED` (the launch's `id`); on macOS through its bundle, if it has one
/// (LaunchServices then gives it no terminal, and the login environment). `exe` is the program's
/// real path (`start::own_exe`), so a link to it in `PATH` still finds the bundle.
pub fn app_launch(
    exe: &Path,
    args: Vec<OsString>,
    home: Option<std::path::PathBuf>,
    mut env: start::Env,
    id: &str,
) -> start::AppLaunch {
    env.retain(|(k, _)| k != DETACHED);
    env.push((DETACHED.into(), id.into()));
    start::AppLaunch {
        program: exe.to_path_buf(),
        args,
        cwd: home.filter(|h| h.is_absolute()),
        env,
        bundle: if cfg!(target_os = "macos") {
            start::bundle_of(exe)
        } else {
            None
        },
    }
}

/// The one line a launch says when the app it started did not come up.
pub fn could_not_start(reason: &str, log: Option<&Path>) -> String {
    match log {
        Some(log) => format!(
            "Termpaper could not start: {reason} (see {})",
            log.display()
        ),
        None => format!("Termpaper could not start: {reason}"),
    }
}

/// How the log takes a panic (`lib::open_log_early`'s hook): a start that panics says so there.
pub const PANICKED: &str = "panicked: ";

/// Why the app did not start, from what it logged on purpose in `text`: its last line saying it
/// could not start (`COULD_NOT_START`), or that it panicked (`PANICKED`); of process `pid` if
/// known, else any's. Never another line: what else it logged says nothing of why.
pub fn reason_in_log(text: &str, pid: Option<u32>) -> Option<String> {
    text.lines().rev().find_map(|line| {
        let start = line.find("] ")? + 2;
        if let Some(pid) = pid {
            if !line[..start].ends_with(&format!("[{pid}] ")) {
                return None;
            }
        }
        // After the level's word (applog.rs); a log written before levels has none.
        let said = ["error ", "warn ", "info "]
            .iter()
            .find_map(|level| line[start..].strip_prefix(level))
            .unwrap_or(&line[start..]);
        if let Some(reason) = said.strip_prefix(COULD_NOT_START) {
            Some(reason.to_string())
        } else {
            said.starts_with(PANICKED).then(|| said.to_string())
        }
    })
}

/// A started app's end, as a reason it did not start.
pub fn status_reason(status: std::process::ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return format!("it was killed by signal {signal} before its window opened");
        }
    }
    match status.code() {
        Some(code) => format!("it exited with code {code} before its window opened"),
        None => "it exited before its window opened".to_string(),
    }
}

/// Whether GTK has a display to open: an X11 `DISPLAY`, a Wayland socket handed over
/// (`WAYLAND_SOCKET`), or a live Wayland socket (`is_socket`) where libwayland looks:
/// `WAYLAND_DISPLAY` (absolute, or in `XDG_RUNTIME_DIR`), else `$XDG_RUNTIME_DIR/wayland-0`.
pub fn has_display(
    var: impl Fn(&str) -> Option<OsString>,
    is_socket: impl Fn(&Path) -> bool,
) -> bool {
    let set = |name: &str| var(name).filter(|v| !v.is_empty());
    if set("DISPLAY").is_some() || set("WAYLAND_SOCKET").is_some() {
        return true;
    }
    let name = set("WAYLAND_DISPLAY").unwrap_or_else(|| "wayland-0".into());
    let socket = if Path::new(&name).is_absolute() {
        std::path::PathBuf::from(&name)
    } else {
        match set("XDG_RUNTIME_DIR") {
            Some(dir) => Path::new(&dir).join(&name),
            None => return false,
        }
    };
    is_socket(&socket)
}

/// The mark this app was started with (`DETACHED`: its launch's id), if a terminal's launch
/// started it.
static OWN_MARK: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Takes this process's mark out of its environment (before any thread), keeping it for
/// `own_mark`.
pub fn take_own_mark() {
    if let Some(mark) = std::env::var(DETACHED).ok().filter(|m| !m.is_empty()) {
        let _ = OWN_MARK.set(mark);
    }
    std::env::remove_var(DETACHED);
}

/// The id of the terminal's launch that started this app, if one did.
pub fn own_mark() -> Option<&'static str> {
    OWN_MARK.get().map(String::as_str)
}

/// What the app on the channel said of launch `id` (`ToApp::Ready`).
enum Probe {
    Ready,
    Refused(String),
    /// The channel exists but cannot be reached.
    Unreachable(String),
}

/// Asks the app at the other end of `conn` whether launch `id` is up, waiting up to `wait`; None
/// if it closed the connection or said nothing in time.
fn ask_ready(conn: Conn, id: &str, wait: Duration) -> Option<Probe> {
    let reader = conn.try_clone().ok()?;
    let mut writer = conn;
    let ready = ToApp::Ready {
        version: protocol::VERSION,
        id: id.to_string(),
    };
    protocol::write_message(&mut writer, &ready).ok()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = std::io::BufReader::new(reader);
        let _ = tx.send(protocol::read_message::<_, ToCaller>(&mut reader));
    });
    match rx.recv_timeout(wait) {
        Ok(Ok(Some(ToCaller::Ready))) => Some(Probe::Ready),
        Ok(Ok(Some(ToCaller::Refused { reason }))) => Some(Probe::Refused(reason)),
        _ => None,
    }
}

/// Asks the app on `channel`, until `deadline`, whether launch `id` is up; tells `tx` its answer,
/// or that the channel cannot be reached.
fn probe(channel: Channel, id: String, deadline: Instant, tx: std::sync::mpsc::Sender<Probe>) {
    while Instant::now() < deadline {
        match channel::connect(&channel) {
            Ok(conn) => {
                if let Some(answer) = ask_ready(
                    conn,
                    &id,
                    deadline.saturating_duration_since(Instant::now()),
                ) {
                    let _ = tx.send(answer);
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) if channel::nobody_listens(&e) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => {
                let _ = tx.send(Probe::Unreachable(e.to_string()));
                return;
            }
        }
    }
}

/// How long a start with no channel to ask is watched for having exited.
const NO_CHANNEL_WATCH: Duration = Duration::from_secs(2);

/// A terminal's launch with no app on `channel` (`reachable`; else the channel cannot be had at
/// all): starts one, detached, marked with a launch id of its own, and waits until the app on the
/// channel says that launch is up (`ToApp::Ready`): the started app's first window is open, or the
/// app it handed itself to took it. All of it within `client::START_WAIT` (LaunchServices' `open`
/// included). A started app that exits 0 has handed itself over: its launch is still waited for.
/// One that exits otherwise, or never comes up, is said: the reason it logged on purpose
/// (`reason_in_log`, since this launch began), else how it ended. With no channel to ask, it only
/// watches a moment for the app not to have failed. Err: the line to say (`could_not_start`,
/// pointing at `log`).
pub fn start_detached(
    channel: &Channel,
    args: Vec<OsString>,
    reachable: bool,
    log: Option<&Path>,
) -> Result<(), String> {
    let deadline = Instant::now() + crate::spawn::client::START_WAIT;
    let fail = |reason: &str| could_not_start(reason, log);
    // The log as it was: what the started app says is after it.
    let log_from = log
        .and_then(|l| std::fs::metadata(l).ok())
        .map_or(0, |m| m.len());
    let logged = |pid: Option<u32>| {
        let text = std::fs::read(log?).ok()?;
        let tail = text.get(log_from as usize..).unwrap_or(&text);
        reason_in_log(&String::from_utf8_lossy(tail), pid)
    };
    let id = uuid::Uuid::new_v4().simple().to_string();
    let exe = start::app_program().map_err(|e| fail(&e.to_string()))?;
    let env = start::app_environment(
        start::without_appimage(std::env::vars_os().collect()),
        start::session_environment(),
    );
    let app = app_launch(&exe, args, start::home(), env, &id);
    let mut started = start::start_app(&app).map_err(|e| fail(&e.to_string()))?;
    let failed = |started: &mut start::Started| {
        let status = started.status().filter(|s| !s.success())?;
        Some(logged(started.pid()).unwrap_or_else(|| status_reason(status)))
    };
    if !reachable {
        let until = Instant::now() + NO_CHANNEL_WATCH;
        while Instant::now() < until {
            if let Some(reason) = failed(&mut started) {
                return Err(fail(&reason));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        return Ok(());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    {
        let (channel, id) = (channel.clone(), id.clone());
        std::thread::spawn(move || probe(channel, id, deadline, tx));
    }
    loop {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(Probe::Ready) => return Ok(()),
            Ok(Probe::Refused(reason)) => return Err(fail(&reason)),
            Ok(Probe::Unreachable(e)) => return Err(fail(&format!("it cannot be reached: {e}"))),
            Err(_) => {}
        }
        if let Some(reason) = failed(&mut started) {
            return Err(fail(&reason));
        }
        // Started by LaunchServices, its end unseen: what it logged on purpose, as it comes.
        if started.pid().is_none() {
            if let Some(reason) = logged(None) {
                return Err(fail(&reason));
            }
        }
        if Instant::now() >= deadline {
            let reason = logged(started.pid());
            return Err(fail(
                reason
                    .as_deref()
                    .unwrap_or("it did not open its window within 30 s"),
            ));
        }
    }
}

/// The app `TEST_NO_GUI` asks for: no window, its launches written to `record`.
#[cfg(debug_assertions)]
pub fn serve_headless(listener: channel::Listener, record: std::path::PathBuf) -> ! {
    struct Recorder(std::path::PathBuf);
    impl Recorder {
        fn write(&self, line: String) {
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.0)
            {
                let _ = writeln!(f, "{line}");
            }
        }
    }
    impl crate::spawn::server::Spawner for Recorder {
        fn spawn(
            &self,
            _: crate::spawn::protocol::Request,
            _: crate::spawn::server::ExitNotice,
        ) -> Result<crate::spawn::server::Spawned, String> {
            Err("no windows here".into())
        }
        fn launch(&self, args: Vec<String>, _cwd: String) {
            self.write(format!(
                "launch {}",
                args.get(1..).unwrap_or_default().join(" ")
            ));
        }
        fn ready(&self, _id: &str) -> Result<(), String> {
            // As a slow first window: `TERMPAPER_TEST_READY_AFTER_MS`.
            if let Some(ms) = std::env::var("TERMPAPER_TEST_READY_AFTER_MS")
                .ok()
                .and_then(|v| v.parse().ok())
            {
                std::thread::sleep(Duration::from_millis(ms));
            }
            Ok(())
        }
    }
    let recorder = Recorder(record);
    let args: Vec<String> = std::env::args().skip(1).collect();
    recorder.write(format!("start {} {}", std::process::id(), args.join(" ")));
    if let Ok(dir) = std::env::current_dir() {
        recorder.write(format!("cwd {}", dir.display()));
    }
    crate::spawn::server::serve(listener, std::sync::Arc::new(recorder));
    loop {
        std::thread::park();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A release build's plain launch from a terminal, on Linux or macOS.
    fn from_a_terminal() -> Launch {
        Launch {
            plain: true,
            terminal: true,
            ..Launch::default()
        }
    }

    #[test]
    fn a_plain_launch_from_a_terminal_detaches() {
        assert_eq!(how_to_start(&from_a_terminal()), Start::Detach);
    }

    #[test]
    fn every_other_launch_runs_in_place() {
        let cases = [
            (
                "no terminal: Finder, the Dock, a launcher",
                Launch {
                    terminal: false,
                    ..from_a_terminal()
                },
            ),
            (
                "the detached app itself",
                Launch {
                    detached: true,
                    ..from_a_terminal()
                },
            ),
            (
                "a debug build",
                Launch {
                    debug: true,
                    ..from_a_terminal()
                },
            ),
            (
                "Windows",
                Launch {
                    windows: true,
                    ..from_a_terminal()
                },
            ),
            (
                "not plain: -w, a profile, a self-test",
                Launch {
                    plain: false,
                    ..from_a_terminal()
                },
            ),
        ];
        for (what, launch) in cases {
            assert_eq!(how_to_start(&launch), Start::InPlace, "{what}");
        }
    }

    #[test]
    fn only_profile_free_self_test_free_plain_launches_are_plain() {
        let parse = |line: &[&str]| Args::parse_line(line).unwrap();
        assert!(plain(&parse(&["termpaper"])));
        assert!(plain(&parse(&["termpaper", "--shell", "/bin/zsh"])));
        for line in [
            &["termpaper", "-w", "top"][..],
            &["termpaper", "-W"],
            &["termpaper", "--profile", "/p"],
            &["termpaper", "--self-test", "app"],
            &["termpaper", "--spawn-server"],
        ] {
            assert!(!plain(&parse(line)), "{line:?}");
        }
    }

    #[test]
    fn a_failed_start_says_why_in_one_line_pointing_at_the_log() {
        let log =
            std::path::Path::new("/home/me/.local/share/com.termpaper.app/logs/termpaper.log");
        assert_eq!(
            could_not_start("no display", Some(log)),
            format!(
                "Termpaper could not start: no display (see {})",
                log.display()
            )
        );
        let text = "2026-10-25 10:00:00.000Z [7] Termpaper 0.1.0 started; log x\n\
                    2026-10-25 10:00:00.001Z [8] could not start: someone else\n\
                    2026-10-25 10:00:00.002Z [7] could not start: no display (neither DISPLAY nor WAYLAND_DISPLAY is set)\n\
                    2026-10-25 10:00:00.003Z [7] spawn: listening on /run/x\n";
        assert_eq!(
            reason_in_log(text, Some(7)).as_deref(),
            Some("no display (neither DISPLAY nor WAYLAND_DISPLAY is set)"),
            "the line it logged on purpose, not its last"
        );
        let panicked = "2026-10-25 10:00:00.000Z [9] panicked: at tao: Failed to initialize gtk\n";
        assert_eq!(
            reason_in_log(panicked, Some(9)).as_deref(),
            Some("panicked: at tao: Failed to initialize gtk")
        );
        assert_eq!(reason_in_log(text, Some(99)), None);
        let unmarked = "2026-10-25 10:00:00.000Z [5] Termpaper 0.1.0 started; log x\n\
                        2026-10-25 10:00:00.001Z [5] spawn: listening on /run/x\n";
        assert_eq!(
            reason_in_log(unmarked, Some(5)),
            None,
            "nothing said on purpose"
        );
        assert_eq!(
            reason_in_log(text, None).as_deref(),
            Some("no display (neither DISPLAY nor WAYLAND_DISPLAY is set)"),
            "any process's, where the pid is not known (LaunchServices)"
        );
        // A log with levels (applog.rs): the level's word comes first.
        let leveled = "2026-11-19 10:00:00.000Z [4] info Termpaper 0.1.0 started; log x
                        2026-11-19 10:00:00.001Z [4] error could not start: no display
                        2026-11-19 10:00:00.002Z [4] info spawn: listening on /run/x
";
        assert_eq!(
            reason_in_log(leveled, Some(4)).as_deref(),
            Some("no display")
        );
        let panicked = "2026-11-19 10:00:00.000Z [6] error panicked: at tao: no gtk
";
        assert_eq!(
            reason_in_log(panicked, Some(6)).as_deref(),
            Some("panicked: at tao: no gtk")
        );
    }

    #[test]
    #[cfg(unix)]
    fn an_app_that_said_nothing_is_told_by_how_it_ended() {
        use std::os::unix::process::ExitStatusExt;
        let code = std::process::ExitStatus::from_raw(3 << 8);
        assert_eq!(
            status_reason(code),
            "it exited with code 3 before its window opened"
        );
        let killed = std::process::ExitStatus::from_raw(9);
        assert_eq!(
            status_reason(killed),
            "it was killed by signal 9 before its window opened"
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_display_is_a_variable_or_a_live_wayland_socket() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == name)
                    .map(|(_, v)| OsString::from(v))
            }
        };
        let none = |_: &Path| false;
        let wayland0 = |p: &Path| p == Path::new("/run/user/1000/wayland-0");
        assert!(has_display(env(&[("DISPLAY", ":0")]), none));
        assert!(has_display(env(&[("WAYLAND_SOCKET", "5")]), none));
        assert!(
            !has_display(env(&[("DISPLAY", "")]), none),
            "empty is unset"
        );
        // libwayland's default, with no variable at all (sway not exporting its environment).
        assert!(has_display(
            env(&[("XDG_RUNTIME_DIR", "/run/user/1000")]),
            wayland0
        ));
        assert!(!has_display(
            env(&[("XDG_RUNTIME_DIR", "/run/user/1000")]),
            none
        ));
        // WAYLAND_DISPLAY's socket, relative to the runtime folder or absolute: live, or no display.
        let one = |p: &Path| p == Path::new("/run/user/1000/wayland-1");
        let named = env(&[
            ("XDG_RUNTIME_DIR", "/run/user/1000"),
            ("WAYLAND_DISPLAY", "wayland-1"),
        ]);
        assert!(has_display(named, one));
        let named = env(&[
            ("XDG_RUNTIME_DIR", "/run/user/1000"),
            ("WAYLAND_DISPLAY", "wayland-1"),
        ]);
        assert!(!has_display(named, wayland0));
        let abs = |p: &Path| p == Path::new("/tmp/w");
        assert!(has_display(env(&[("WAYLAND_DISPLAY", "/tmp/w")]), abs));
        assert!(!has_display(env(&[]), |_: &Path| true), "nowhere to look");
    }

    #[test]
    #[cfg(unix)]
    fn the_detached_app_has_this_launchs_arguments_the_marker_and_the_home_folder() {
        let env = vec![
            ("PATH".into(), "/bin".into()),
            (DETACHED.into(), "old".into()),
        ];
        let app = app_launch(
            std::path::Path::new("/opt/termpaper/termpaper"),
            vec!["--shell".into(), "/bin/zsh".into()],
            Some("/home/me".into()),
            env,
            "l1",
        );
        assert_eq!(app.args, vec![OsString::from("--shell"), "/bin/zsh".into()]);
        assert_eq!(app.cwd, Some("/home/me".into()));
        let marks: Vec<_> = app.env.iter().filter(|(k, _)| k == DETACHED).collect();
        assert_eq!(
            marks,
            vec![&(OsString::from(DETACHED), OsString::from("l1"))]
        );
        assert!(app.env.contains(&("PATH".into(), "/bin".into())));
        assert_eq!(app.bundle, None, "not in a bundle");
    }
}
