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
/// display.
#[cfg(debug_assertions)]
pub const TEST_NO_GUI: &str = "TERMPAPER_TEST_NO_GUI";

/// Set (debug builds only), an app never starts its GUI: where it would, it logs that it could not
/// start and exits 1. The end-to-end test sets it, so nothing it starts can open a window.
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
    return (0..3).any(|fd| unsafe { libc::isatty(fd) } == 1);
    #[cfg(not(unix))]
    return false;
}

/// The app a terminal's launch starts: this program with `args` (this launch's, the program
/// left out), detached as `-W` starts one, in the home folder, with a normal launch's environment
/// (`start::app_environment`) and `DETACHED`; on macOS through its bundle, if it has one
/// (LaunchServices then gives it no terminal, and the login environment). `exe` is the program's
/// real path (`start::own_exe`), so a link to it in `PATH` still finds the bundle.
pub fn app_launch(
    exe: &Path,
    args: Vec<OsString>,
    home: Option<std::path::PathBuf>,
    mut env: start::Env,
) -> start::AppLaunch {
    env.retain(|(k, _)| k != DETACHED);
    env.push((DETACHED.into(), "1".into()));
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

/// Why process `pid` did not start, from its last line in the log `text` (`COULD_NOT_START`, or a
/// panic the log took).
pub fn reason_in_log(text: &str, pid: u32) -> Option<String> {
    let mark = format!("[{pid}] ");
    let line = text.lines().rev().find(|l| l.contains(&mark))?;
    let said = &line[line.find(&mark)? + mark.len()..];
    Some(
        said.strip_prefix(COULD_NOT_START)
            .unwrap_or(said)
            .to_string(),
    )
}

/// What the app at the other end of `conn` said to `ToApp::Ready`, within `wait`.
enum Answer {
    Ready,
    Refused(String),
    /// It closed the connection, or said nothing in time.
    None,
}

fn ask_ready(conn: Conn, wait: Duration) -> Answer {
    let Ok(reader) = conn.try_clone() else {
        return Answer::None;
    };
    let mut writer = conn;
    let ready = ToApp::Ready {
        version: protocol::VERSION,
    };
    if protocol::write_message(&mut writer, &ready).is_err() {
        return Answer::None;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = std::io::BufReader::new(reader);
        let _ = tx.send(protocol::read_message::<_, ToCaller>(&mut reader));
    });
    match rx.recv_timeout(wait) {
        Ok(Ok(Some(ToCaller::Ready))) => Answer::Ready,
        Ok(Ok(Some(ToCaller::Refused { reason }))) => Answer::Refused(reason),
        _ => Answer::None,
    }
}

/// How long a started app that exited is still waited for (it may have handed its launch to
/// another app that is starting).
const AFTER_EXIT: Duration = Duration::from_secs(2);

/// A terminal's launch with no app on `channel` (`reachable`; else the channel cannot be had at
/// all): starts one, detached, and waits until the app on the channel says it is ready (its first
/// window is open, or it took a launch handed over), at most `client::START_WAIT`. With no channel
/// to ask, it only waits a moment for the app not to have exited. Err: the line to say
/// (`could_not_start`, pointing at `log`).
pub fn start_detached(
    channel: &Channel,
    args: Vec<OsString>,
    reachable: bool,
    log: Option<&Path>,
) -> Result<(), String> {
    let fail = |reason: &str| could_not_start(reason, log);
    let exe = start::own_exe().map_err(|e| fail(&e.to_string()))?;
    let env = start::app_environment(std::env::vars_os().collect(), start::session_environment());
    let app = app_launch(&exe, args, start::home(), env);
    let mut started = start::start_app(&app).map_err(|e| fail(&e.to_string()))?;
    let why_exited = |started: &start::Started| {
        started
            .pid()
            .zip(log.and_then(|l| std::fs::read_to_string(l).ok()))
            .and_then(|(pid, text)| reason_in_log(&text, pid))
            .unwrap_or_else(|| "it exited before its window opened".to_string())
    };
    if !reachable {
        let until = Instant::now() + AFTER_EXIT;
        while Instant::now() < until {
            if started.exited() {
                return Err(fail(&why_exited(&started)));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        return Ok(());
    }
    let deadline = Instant::now() + crate::spawn::client::START_WAIT;
    let mut exited_at: Option<Instant> = None;
    loop {
        if let Ok(conn) = channel::connect(channel) {
            match ask_ready(conn, deadline.saturating_duration_since(Instant::now())) {
                Answer::Ready => return Ok(()),
                Answer::Refused(reason) => return Err(fail(&reason)),
                Answer::None => {}
            }
        }
        if exited_at.is_none() && started.exited() {
            exited_at = Some(Instant::now());
        }
        if exited_at.is_some_and(|t| t.elapsed() >= AFTER_EXIT) {
            return Err(fail(&why_exited(&started)));
        }
        if Instant::now() >= deadline {
            return Err(fail("it did not open its window within 30 s"));
        }
        std::thread::sleep(Duration::from_millis(20));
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
                    2026-10-25 10:00:00.002Z [7] could not start: no display (neither DISPLAY nor WAYLAND_DISPLAY is set)\n";
        assert_eq!(
            reason_in_log(text, 7).as_deref(),
            Some("no display (neither DISPLAY nor WAYLAND_DISPLAY is set)")
        );
        let panicked = "2026-10-25 10:00:00.000Z [9] panicked at tao: Failed to initialize gtk\n";
        assert_eq!(
            reason_in_log(panicked, 9).as_deref(),
            Some("panicked at tao: Failed to initialize gtk")
        );
        assert_eq!(reason_in_log(text, 99), None);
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
        );
        assert_eq!(app.args, vec![OsString::from("--shell"), "/bin/zsh".into()]);
        assert_eq!(app.cwd, Some("/home/me".into()));
        let marks: Vec<_> = app.env.iter().filter(|(k, _)| k == DETACHED).collect();
        assert_eq!(
            marks,
            vec![&(OsString::from(DETACHED), OsString::from("1"))]
        );
        assert!(app.env.contains(&("PATH".into(), "/bin".into())));
        assert_eq!(app.bundle, None, "not in a bundle");
    }
}
