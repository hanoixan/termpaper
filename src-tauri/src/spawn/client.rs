//! `termpaper -w`/`-W`, the caller's side: it asks the running app (starting one if none runs) for a
//! window whose pane runs the command in this shell's kind of shell, folder and environment, and
//! waits for the pane's exit.
//!
//! `-w` (Linux, macOS) waits here and exits with the command's status. Its Ctrl+C is the pane's
//! (an interrupt sent over the channel, which the app types into the pane); before the pane exists,
//! Ctrl+C cancels the request instead (the app drops it, and this exits 130). Ctrl+Z stops it as any
//! program (the command goes on in its window), and `bg` / `fg` resume the wait; this process never
//! reads the terminal or changes its modes. `-W` returns at once, leaving the waiter in the
//! background: a fork of this process (Linux, macOS), or a copy of it that inherits the connection
//! and nothing else (Windows), each exiting with the command's status when it ends.

use crate::cli::{Args, Spawn, SpawnMode};
use crate::spawn::channel::{self, Channel, Conn};
use crate::spawn::protocol::{self, Request, ToApp, ToCaller};
use crate::spawn::start;
use std::ffi::OsString;
use std::io::{self, BufReader};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A Windows `-w`: there is none (see `WINDOWS_NO_WAIT`).
pub const EXIT_NO_WAIT: i32 = 2;
/// Termpaper could not run the command: unreachable, refused, or no app would start.
pub const EXIT_FAILED: i32 = 125;
/// The pane ended without a status (its window closed first, or the app went away).
pub const EXIT_UNKNOWN: i32 = 1;
/// Canceled with Ctrl+C before the pane ran: as a command stopped by it.
pub const EXIT_CANCELED: i32 = 130;

/// Set (to anything but empty), a caller that finds no Termpaper running starts none: it fails.
pub const NO_START: &str = "TERMPAPER_SPAWN_NO_START";

/// How long a started app has to start listening (and a starting app to answer a launch).
pub const START_WAIT: Duration = Duration::from_secs(30);

/// How long the channel is still tried after the started app exited (handing its launch over).
const HANDED_OVER: Duration = Duration::from_secs(10);

pub const WINDOWS_NO_WAIT: &str =
    "termpaper: -w (wait for the command) is not available on Windows: \
there, Termpaper is a windowed program that a console does not wait for. Use -W, which opens the \
window and returns at once.";

/// Runs `termpaper -w`/`-W`; the status to exit with.
pub fn run(args: &Args, spawn: Spawn) -> i32 {
    if cfg!(windows) && spawn.mode == SpawnMode::Wait {
        say(WINDOWS_NO_WAIT);
        return EXIT_NO_WAIT;
    }
    match try_run(args, &spawn) {
        Ok(code) => code,
        Err(e) => {
            say(&format!("termpaper: {e}"));
            EXIT_FAILED
        }
    }
}

/// The profile whose app is asked: `--profile`, else the one of the pane this runs in.
pub fn profile_of(args: &Args, pane_profile: Option<String>) -> Option<PathBuf> {
    args.profile
        .clone()
        .or(pane_profile)
        .filter(|p| !p.is_empty())
        .map(|p| std::path::absolute(&p).unwrap_or_else(|_| PathBuf::from(p)))
}

/// The folder the command runs in: this one, else (gone, or a name that is not UTF-8) `$PWD` if it
/// is a folder, else home, else the root; and, when it is not this one, why, for the pane to say.
pub fn caller_folder(
    current: io::Result<PathBuf>,
    pwd: Option<OsString>,
    home: Option<PathBuf>,
) -> (String, Option<String>) {
    let why = match current {
        Ok(dir) => match dir.to_str() {
            Some(s) => return (s.to_string(), None),
            None => format!("the folder's name ({}) is not UTF-8", dir.display()),
        },
        Err(_) => "the folder this ran in no longer exists".to_string(),
    };
    let usable = |p: &PathBuf| p.is_absolute() && p.is_dir() && p.to_str().is_some();
    let fallback = pwd
        .map(PathBuf::from)
        .filter(usable)
        .or(home.filter(usable))
        .and_then(|p| p.to_str().map(str::to_string))
        .unwrap_or_else(|| {
            if cfg!(windows) {
                r"C:\".into()
            } else {
                "/".into()
            }
        });
    let note = format!("termpaper: {why}: running in {fallback}");
    (fallback, Some(note))
}

/// What a terminal launcher asked of the window (xdg-terminal-exec's keys, x-terminal-emulator's `-T`):
/// its tab's `title`; the folder `dir` the command runs in (relative to the caller's), which, when it is not
/// a folder, the pane says before running in the caller's; and `hold`, the pane kept when the command ends.
pub fn launcher_options(request: &mut Request, title: Option<&str>, dir: Option<&str>, hold: bool) {
    request.title = title.filter(|t| !t.trim().is_empty()).map(str::to_string);
    request.hold = hold;
    if let Some(dir) = dir.filter(|d| !d.is_empty()) {
        let path = Path::new(&request.cwd).join(dir);
        match path.to_str() {
            Some(p) if path.is_dir() => {
                request.cwd = p.to_string();
                request.note = None;
            }
            _ => {
                request.note = Some(format!(
                    "termpaper: the folder {dir} is not there: running in {}",
                    request.cwd
                ));
            }
        }
    }
}

/// The request for `spawn`, from this process's folder, environment and caller; with the names of
/// the variables it could not carry (not UTF-8).
pub fn request(spawn: &Spawn) -> (Request, Vec<String>) {
    let (cwd, note) = caller_folder(
        std::env::current_dir(),
        std::env::var_os("PWD"),
        start::home(),
    );
    let mut dropped = Vec::new();
    let env = std::env::vars_os()
        .filter_map(|(k, v)| match (k.into_string(), v.into_string()) {
            (Ok(k), Ok(v)) => Some((k, v)),
            (Ok(k), Err(_)) => {
                dropped.push(k);
                None
            }
            (Err(k), _) => {
                dropped.push(k.to_string_lossy().into_owned());
                None
            }
        })
        .collect();
    let request = Request {
        cwd,
        env,
        shell: crate::spawn::caller::caller_shell(),
        command: spawn.command.clone(),
        window: std::env::var("TERMPAPER_WINDOW")
            .ok()
            .filter(|w| !w.is_empty()),
        wait: spawn.mode == SpawnMode::Wait,
        note,
        title: None,
        hold: false,
    };
    (request, dropped)
}

/// Set by Ctrl+C (SIGINT); once the request is out, Ctrl+C also goes over `INTERRUPTS`.
static CANCELED: AtomicBool = AtomicBool::new(false);
static INTERRUPTS: Mutex<Option<Conn>> = Mutex::new(None);

/// How long after a Ctrl+C this waits for the pane's exit before it ends anyway (a command that
/// ignores Ctrl+C, or an app that does not answer).
pub const INTERRUPT_GRACE: Duration = Duration::from_secs(2);

static PRESSES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// From now on, Ctrl+C is the request's: before the request is out it cancels (`CANCELED`);
/// after, it goes to the app, which cancels a pane not yet running or types it into one that is.
/// Either way this process ends promptly: with the pane's status if it comes within
/// `INTERRUPT_GRACE`, else 130; at once on a second Ctrl+C.
fn take_interrupts() {
    let _ = ctrlc::set_handler(|| {
        CANCELED.store(true, Ordering::SeqCst);
        if let Ok(mut out) = INTERRUPTS.try_lock() {
            if let Some(out) = out.as_mut() {
                let _ = protocol::write_message(out, &ToApp::Interrupt);
            }
        }
        if PRESSES.fetch_add(1, Ordering::SeqCst) > 0 {
            std::process::exit(EXIT_CANCELED);
        }
        std::thread::spawn(|| {
            std::thread::sleep(INTERRUPT_GRACE);
            std::process::exit(EXIT_CANCELED);
        });
    });
}

fn try_run(args: &Args, spawn: &Spawn) -> Result<i32, String> {
    let profile = profile_of(args, std::env::var("TERMPAPER_PROFILE").ok());
    let (mut request, dropped) = request(spawn);
    launcher_options(
        &mut request,
        args.title.as_deref(),
        args.working_directory.as_deref(),
        args.hold,
    );
    if let Some(note) = &request.note {
        say(note);
    }
    if !dropped.is_empty() {
        say(&format!(
            "termpaper: not passed on (not UTF-8): {}",
            dropped.join(", ")
        ));
    }
    // An elevated caller's token is closed to the user's (unelevated) app, which would refuse it.
    #[cfg(windows)]
    if channel::elevated() {
        return Err(
            "an elevated termpaper cannot ask Termpaper for a window (it runs \
            unelevated, and takes no requests from an elevated program): run this from an \
            unelevated prompt"
                .into(),
        );
    }
    let channel = channel::channel(profile.as_deref())
        .map_err(|e| format!("no channel to Termpaper: {e}"))?;
    take_interrupts();
    let Some(conn) = connect_or_start(&channel, profile.as_deref())? else {
        return Ok(EXIT_CANCELED);
    };
    // The window is the user's to see: this process may hand the app the foreground (Windows).
    #[cfg(windows)]
    allow_foreground(conn.peer);
    let (mut reader, writer) = ask(conn, request)?;
    if spawn.mode == SpawnMode::Wait || CANCELED.load(Ordering::SeqCst) {
        return Ok(wait_for_exit(&mut reader, true));
    }
    detach(reader, writer)
}

/// Sends the request; the connection, once the app has accepted it. Ctrl+C from the moment the
/// request is out goes to the app (`take_interrupts`).
pub fn ask(conn: Conn, request: Request) -> Result<(BufReader<Conn>, Conn), String> {
    let mut reader = BufReader::new(conn.try_clone().map_err(|e| e.to_string())?);
    let mut writer = conn;
    let spawn = ToApp::Spawn {
        version: protocol::VERSION,
        request,
    };
    protocol::write_message(&mut writer, &spawn)
        .map_err(|e| format!("cannot ask Termpaper: {e}"))?;
    if let Ok(mut out) = writer.try_clone() {
        // A Ctrl+C while the request went out: sent now.
        if CANCELED.load(Ordering::SeqCst) {
            let _ = protocol::write_message(&mut out, &ToApp::Interrupt);
        }
        *crate::session::lock(&INTERRUPTS) = Some(out);
    }
    match protocol::read_message::<_, ToCaller>(&mut reader) {
        Ok(Some(ToCaller::Accepted { .. })) => Ok((reader, writer)),
        Ok(Some(ToCaller::Refused { reason })) => {
            Err(format!("Termpaper did not run it: {reason}"))
        }
        Ok(_) => Err("Termpaper did not answer".into()),
        Err(e) => Err(format!("Termpaper's answer could not be read: {e}")),
    }
}

/// Waits for the pane's end; the status to exit with: its exit code, `EXIT_FAILED` if it could
/// not start, `EXIT_UNKNOWN` without either (saying why, if `tell`).
pub fn wait_for_exit(reader: &mut BufReader<Conn>, tell: bool) -> i32 {
    let said = |message: &str, code: i32| {
        if tell {
            say(message);
        }
        code
    };
    loop {
        match protocol::read_message::<_, ToCaller>(reader) {
            Ok(Some(ToCaller::Exit { code: Some(code) })) => return code as i32,
            Ok(Some(ToCaller::Exit { code: None })) => {
                return said(
                    "termpaper: the command ended with no status (its window closed first?)",
                    EXIT_UNKNOWN,
                );
            }
            Ok(Some(ToCaller::Failed { reason })) => {
                return said(
                    &format!("termpaper: the command could not start: {reason}"),
                    EXIT_FAILED,
                );
            }
            Ok(Some(_)) => continue,
            Ok(None) | Err(_) => {
                return said(
                    "termpaper: the window closed before the command ended",
                    EXIT_UNKNOWN,
                );
            }
        }
    }
}

/// The status to exit with for a pane's exit code.
pub fn status(code: Option<i64>) -> i32 {
    code.map_or(EXIT_UNKNOWN, |c| c as i32)
}

#[cfg(unix)]
fn detach(mut reader: BufReader<Conn>, writer: Conn) -> Result<i32, String> {
    // SAFETY: fork is sound to call; the child is single-threaded after it. It then allocates (`wait_for_exit`), which could hang were another thread inside the allocator at the fork: a known limit of this waiter.
    match unsafe { libc::fork() } {
        -1 => Err(format!(
            "cannot leave a waiter: {}",
            std::io::Error::last_os_error()
        )),
        0 => {
            // The waiter: in a session of its own, off the caller's terminal, holding nothing of
            // the caller's but its connection.
            // INTERRUPTS is left as it is: its lock may have been held by another thread at the fork.
            drop(writer);
            // SAFETY: plain calls on descriptor numbers; a failed one leaves the descriptor as it was.
            unsafe {
                libc::setsid();
                let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
                if null >= 0 {
                    for fd in 0..3 {
                        libc::dup2(null, fd);
                    }
                }
            }
            start::close_others(reader.get_ref().raw_fd());
            let code = wait_for_exit(&mut reader, false);
            std::process::exit(code);
        }
        _ => Ok(0),
    }
}

#[cfg(windows)]
fn detach(reader: BufReader<Conn>, writer: Conn) -> Result<i32, String> {
    // An exit already read with the answer: nothing is left to wait for.
    if !reader.buffer().is_empty() {
        return Ok(0);
    }
    crate::session::lock(&INTERRUPTS).take();
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    start::start_waiter(&exe, writer.raw_handle() as isize)
        .map_err(|e| format!("cannot leave a waiter: {e}"))?;
    drop(reader);
    Ok(0)
}

/// The waiter `-W` leaves on Windows (`--spawn-waiter <handle>`): waits on the connection it
/// inherited; the command's status.
#[cfg(windows)]
pub fn run_waiter(handle: &str) -> i32 {
    let Ok(handle) = handle.parse::<usize>() else {
        return EXIT_FAILED;
    };
    // SAFETY: the handle is the connection the caller made inheritable for this waiter alone (`start_waiter`); nothing else here uses it.
    let conn = unsafe { Conn::from_inherited(handle as std::os::windows::io::RawHandle) };
    wait_for_exit(&mut BufReader::new(conn), false)
}

/// Lets process `pid` (the app) take the foreground, which this process may give (Windows).
#[cfg(windows)]
pub(crate) fn allow_foreground(pid: u32) {
    extern "system" {
        fn AllowSetForegroundWindow(pid: u32) -> i32;
    }
    // SAFETY: takes a process id only.
    unsafe { AllowSetForegroundWindow(pid) };
}

/// Connects to the app on `channel`, starting it first when none listens there; None if Ctrl+C
/// canceled it meanwhile.
fn connect_or_start(channel: &Channel, profile: Option<&Path>) -> Result<Option<Conn>, String> {
    match channel::connect(channel) {
        Ok(conn) => return Ok(Some(conn)),
        Err(e) if channel::nobody_listens(&e) => {}
        Err(e) => return Err(format!("cannot reach Termpaper: {e}")),
    }
    if std::env::var_os(NO_START).is_some_and(|v| !v.is_empty()) {
        return Err(format!(
            "no Termpaper is running, and {NO_START} says to start none"
        ));
    }
    let exe = start::app_program().map_err(|e| e.to_string())?;
    let env = start::app_environment(
        start::without_appimage(std::env::vars_os().collect()),
        start::session_environment(),
    );
    let app = start::app_launch(&exe, profile, start::home(), env);
    let mut started = start::start_app(&app).map_err(|e| format!("cannot start Termpaper: {e}"))?;
    let deadline = Instant::now() + START_WAIT;
    // The started app exited: it may have handed this launch to another app that is still starting
    // (two callers at once, or the user's own launch), which is given `HANDED_OVER` to listen.
    let mut exited_at: Option<Instant> = None;
    loop {
        std::thread::sleep(Duration::from_millis(100));
        if CANCELED.load(Ordering::SeqCst) {
            // Nothing was asked of it yet.
            started.kill();
            return Ok(None);
        }
        match channel::connect(channel) {
            Ok(conn) => return Ok(Some(conn)),
            Err(e) if channel::nobody_listens(&e) => {
                if exited_at.is_none() && started.exited() {
                    exited_at = Some(Instant::now());
                }
                if exited_at.is_some_and(|t| t.elapsed() >= HANDED_OVER) {
                    return Err(
                        "Termpaper started, but exited at once, and nothing listens: another \
                        Termpaper (an older one, with no channel for termpaper -w?) may be running"
                            .into(),
                    );
                }
                if Instant::now() >= deadline {
                    return Err("Termpaper started, but did not listen within 30 s".into());
                }
            }
            Err(e) => return Err(format!("Termpaper started but cannot be reached: {e}")),
        }
    }
}

/// Writes `message` where the caller sees it: stderr, or on Windows, where a windowed program has
/// none, the console of the process that started this one.
pub fn say(message: &str) {
    #[cfg(windows)]
    {
        use crate::platform::win::{AttachConsole, GetStdHandle};
        const STD_ERROR_HANDLE: u32 = -12i32 as u32;
        const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
        // SAFETY: plain calls, no pointers.
        let err = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
        if err == 0 || err == -1 {
            unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
            if let Ok(mut console) = std::fs::OpenOptions::new().write(true).open("CONOUT$") {
                use std::io::Write;
                let _ = writeln!(console, "\r\n{message}");
                return;
            }
        }
    }
    eprintln!("{message}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_profile_is_the_flags_else_the_panes() {
        let args = Args {
            profile: Some("/given".into()),
            ..Args::default()
        };
        assert_eq!(
            profile_of(&args, Some("/pane".into())),
            Some(std::path::absolute("/given").unwrap())
        );
        let none = Args::default();
        let pane = profile_of(&none, Some("/pane".into())).unwrap();
        assert!(pane.ends_with("pane") && pane.is_absolute());
        assert_eq!(profile_of(&none, Some(String::new())), None);
        assert_eq!(profile_of(&none, None), None);
    }

    #[test]
    fn a_relative_profile_is_made_absolute_here() {
        let args = Args {
            profile: Some("rel".into()),
            ..Args::default()
        };
        let p = profile_of(&args, None).unwrap();
        assert!(p.is_absolute());
        assert_eq!(p, std::env::current_dir().unwrap().join("rel"));
    }

    #[test]
    fn the_request_carries_this_folder_environment_and_command() {
        let spawn = Spawn {
            mode: SpawnMode::Wait,
            command: vec!["top".into()],
        };
        let (r, _) = request(&spawn);
        assert_eq!(PathBuf::from(&r.cwd), std::env::current_dir().unwrap());
        assert_eq!(r.note, None);
        assert!(
            r.env.iter().any(|(k, _)| k == "CARGO"),
            "cargo's variables are this process's"
        );
        assert_eq!(r.command, vec!["top".to_string()]);
        assert!(r.wait);
        assert_eq!(protocol::invalid(&r), None);
    }

    #[test]
    fn a_launchers_title_folder_and_hold_go_with_the_request() {
        let temp = std::env::temp_dir();
        let base = || Request {
            cwd: temp.to_str().unwrap().into(),
            ..Request::default()
        };
        let mut r = base();
        launcher_options(&mut r, Some("Mail"), None, true);
        assert_eq!((r.title.as_deref(), r.hold), (Some("Mail"), true));
        let mut r = base();
        launcher_options(&mut r, Some("  "), None, false);
        assert_eq!((r.title, r.hold), (None, false));
        // Absolute, or relative to the caller's folder.
        let sub = temp.join(format!("tp-launch-{}", std::process::id()));
        std::fs::create_dir_all(&sub).unwrap();
        let mut r = base();
        launcher_options(&mut r, None, sub.to_str(), false);
        assert_eq!(PathBuf::from(&r.cwd), sub);
        let mut r = base();
        launcher_options(&mut r, None, sub.file_name().unwrap().to_str(), false);
        assert_eq!(PathBuf::from(&r.cwd), sub);
        std::fs::remove_dir(&sub).unwrap();
        // Not a folder: the caller's, saying so.
        let mut r = base();
        launcher_options(&mut r, None, Some("no-such-folder-here"), false);
        assert_eq!(r.cwd, base().cwd);
        assert!(r.note.unwrap().contains("no-such-folder-here is not there"));
    }

    #[test]
    fn a_folder_gone_falls_back_to_pwd_then_home_saying_so() {
        let temp = std::env::temp_dir();
        let gone = || Err(io::Error::from(io::ErrorKind::NotFound));
        let t = temp.to_str().unwrap().to_string();
        let (dir, note) = caller_folder(gone(), Some(temp.clone().into()), None);
        assert_eq!(dir, t);
        assert!(note.unwrap().contains("no longer exists"));
        let missing = temp.join("termpaper-no-such-folder");
        let (dir, note) = caller_folder(gone(), Some(missing.into()), Some(temp.clone()));
        assert_eq!(dir, t, "a $PWD that is no folder: home");
        assert!(note.unwrap().contains(&t));
        let (dir, _) = caller_folder(gone(), None, None);
        assert!(std::path::Path::new(&dir).has_root());
        let (dir, note) = caller_folder(Ok(temp.clone()), None, None);
        assert_eq!((dir, note), (t, None));
    }

    #[test]
    #[cfg(unix)]
    fn a_folder_whose_name_is_not_utf8_is_not_mangled() {
        use std::os::unix::ffi::OsStrExt;
        let odd = PathBuf::from(std::ffi::OsStr::from_bytes(b"/data/caf\xe9"));
        let (dir, note) = caller_folder(Ok(odd), None, Some(std::env::temp_dir()));
        assert_eq!(PathBuf::from(dir), std::env::temp_dir());
        assert!(note.unwrap().contains("not UTF-8"));
    }

    #[test]
    fn a_status_is_the_code_or_unknown() {
        assert_eq!(status(Some(0)), 0);
        assert_eq!(status(Some(130)), 130);
        assert_eq!(status(None), EXIT_UNKNOWN);
    }
}
