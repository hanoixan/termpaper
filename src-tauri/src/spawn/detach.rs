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
use crate::spawn::channel::{self, Channel};
use crate::spawn::start;
use std::ffi::OsString;
use std::time::{Duration, Instant};

/// Set in the environment of the app a terminal's launch starts: it runs in place. Taken out of
/// that app's environment at once (its panes never see it).
pub const DETACHED: &str = "TERMPAPER_DETACHED";

/// Set (debug builds only), a debug build decides as a release build does, detaching: for the
/// end-to-end test.
pub const TEST_DETACH: &str = "TERMPAPER_TEST_DETACH";

/// Set (debug builds only) to a file's path, an app that holds the channel builds no window at
/// all: it writes `start <pid> <arguments>` there, then `launch <arguments>` for each launch handed
/// to it, and serves until stopped. For the end-to-end test, which has no display.
pub const TEST_NO_GUI: &str = "TERMPAPER_TEST_NO_GUI";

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
    let debug = cfg!(debug_assertions) && std::env::var_os(TEST_DETACH).is_none();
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
/// (LaunchServices then gives it no terminal, and the login environment).
pub fn app_launch(
    exe: &std::path::Path,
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

/// A terminal's launch with no app on `channel`: starts one, detached, and waits until it is on
/// the channel (it listens, or handed itself to another app that does). Err: why it is not.
pub fn start_detached(channel: &Channel, args: Vec<OsString>) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("cannot start Termpaper: {e}"))?;
    let env = start::app_environment(std::env::vars_os().collect(), start::session_environment());
    let app = app_launch(&exe, args, start::home(), env);
    let mut started = start::start_app(&app).map_err(|e| format!("cannot start Termpaper: {e}"))?;
    let deadline = Instant::now() + crate::spawn::client::START_WAIT;
    let mut exited_at: Option<Instant> = None;
    loop {
        // Only looks: the app takes a connection that says nothing as no request.
        match channel::connect(channel) {
            Ok(_) => return Ok(()),
            Err(e) if channel::nobody_listens(&e) => {}
            Err(e) => return Err(format!("Termpaper started but cannot be reached: {e}")),
        }
        if exited_at.is_none() && started.exited() {
            exited_at = Some(Instant::now());
        }
        if exited_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(2)) {
            return Err("Termpaper started, but exited at once".into());
        }
        if Instant::now() >= deadline {
            return Err("Termpaper started, but did not come up within 30 s".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The app `TEST_NO_GUI` asks for: no window, its launches written to `record`.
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
            self.write(format!("launch {}", args[1..].join(" ")));
        }
    }
    let recorder = Recorder(record);
    let args: Vec<String> = std::env::args().skip(1).collect();
    recorder.write(format!("start {} {}", std::process::id(), args.join(" ")));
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
