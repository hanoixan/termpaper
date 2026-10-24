//! `termpaper -w`/`-W`, the caller's side: it asks the running app (starting one if none runs) for a
//! window whose pane runs the command in this shell's kind of shell, folder and environment, and
//! waits for the pane's exit.
//!
//! `-w` (Linux, macOS) waits here and exits with the command's status. Its Ctrl+C is the pane's
//! (an interrupt sent over the channel, which the app types into the pane). Ctrl+Z stops it as any
//! program (the command goes on in its window), and `bg` / `fg` resume the wait; this process never
//! reads the terminal or changes its modes. `-W` returns at once, leaving the waiter in the
//! background: a fork of this process (Linux, macOS), or a copy of it that inherits the connection
//! (Windows), each exiting with the command's status when it ends.

use crate::cli::{Args, Spawn, SpawnMode};
use crate::spawn::channel::{self, Channel, Conn};
use crate::spawn::protocol::{self, Request, ToApp, ToCaller};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A Windows `-w`: there is none (see `WINDOWS_NO_WAIT`).
pub const EXIT_NO_WAIT: i32 = 2;
/// Termpaper could not run the command: unreachable, refused, or no app would start.
pub const EXIT_FAILED: i32 = 125;
/// The pane ended without a status (its window closed first, or the app went away).
pub const EXIT_UNKNOWN: i32 = 1;

/// Set (to anything but empty), a caller that finds no Termpaper running starts none: it fails.
pub const NO_START: &str = "TERMPAPER_SPAWN_NO_START";

/// How long a started app has to start listening.
const START_WAIT: Duration = Duration::from_secs(30);

pub const WINDOWS_NO_WAIT: &str =
    "termpaper: -w (wait for the command) is not available on Windows: \
there, Termpaper is a windowed program that a console does not wait for. Use -W, which opens the \
window and returns at once.";

/// The variables of the pane this runs in, which an app it starts is not to take for its own.
const PANE_VARIABLES: &[&str] = &[
    "TERMPAPER_PANE_ID",
    "TERMPAPER_WINDOW",
    "TERMPAPER_PROFILE",
    "TERMPAPER_RUN",
    "TERMPAPER_ZDOTDIR",
];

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

/// The request for `spawn`, from this process's folder, environment and caller.
pub fn request(spawn: &Spawn) -> Result<Request, String> {
    let cwd = std::env::current_dir().map_err(|e| format!("no current folder: {e}"))?;
    Ok(Request {
        cwd: cwd.to_string_lossy().into_owned(),
        env: std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .collect(),
        shell: crate::spawn::caller::caller_shell(),
        command: spawn.command.clone(),
        window: std::env::var("TERMPAPER_WINDOW")
            .ok()
            .filter(|w| !w.is_empty()),
        wait: spawn.mode == SpawnMode::Wait,
    })
}

fn try_run(args: &Args, spawn: &Spawn) -> Result<i32, String> {
    let profile = profile_of(args, std::env::var("TERMPAPER_PROFILE").ok());
    let request = request(spawn)?;
    let channel = channel::channel(profile.as_deref())
        .map_err(|e| format!("no channel to Termpaper: {e}"))?;
    let conn = connect_or_start(&channel, profile.as_deref())?;
    // The window is the user's to see: this process may hand the app the foreground (Windows).
    #[cfg(windows)]
    allow_foreground(conn.peer);
    let (mut reader, writer) = ask(conn, request)?;
    match spawn.mode {
        SpawnMode::Wait => {
            forward_interrupts(writer);
            Ok(wait_for_exit(&mut reader, true))
        }
        SpawnMode::Detach => detach(reader, writer),
    }
}

/// Sends the request; the connection, once the app has accepted it.
pub fn ask(conn: Conn, request: Request) -> Result<(BufReader<Conn>, Conn), String> {
    let mut reader = BufReader::new(conn.try_clone().map_err(|e| e.to_string())?);
    let mut writer = conn;
    let spawn = ToApp::Spawn {
        version: protocol::VERSION,
        request,
    };
    protocol::write_message(&mut writer, &spawn)
        .map_err(|e| format!("cannot ask Termpaper: {e}"))?;
    match protocol::read_message::<_, ToCaller>(&mut reader) {
        Ok(Some(ToCaller::Accepted { .. })) => Ok((reader, writer)),
        Ok(Some(ToCaller::Refused { reason })) => {
            Err(format!("Termpaper did not run it: {reason}"))
        }
        Ok(_) => Err("Termpaper did not answer".into()),
        Err(e) => Err(format!("Termpaper's answer could not be read: {e}")),
    }
}

/// Waits for the pane's exit; its status (`EXIT_UNKNOWN` without one, saying so if `tell`).
pub fn wait_for_exit(reader: &mut BufReader<Conn>, tell: bool) -> i32 {
    loop {
        match protocol::read_message::<_, ToCaller>(reader) {
            Ok(Some(ToCaller::Exit { code })) => return status(code),
            Ok(Some(_)) => continue,
            Ok(None) | Err(_) => {
                if tell {
                    say("termpaper: the window closed before the command ended");
                }
                return EXIT_UNKNOWN;
            }
        }
    }
}

/// The status to exit with for a pane's exit code.
pub fn status(code: Option<i64>) -> i32 {
    code.map_or(EXIT_UNKNOWN, |c| c as i32)
}

/// Every Ctrl+C (SIGINT) from now on goes to the pane, not to this process.
fn forward_interrupts(mut writer: Conn) {
    let _ = ctrlc::set_handler(move || {
        let _ = protocol::write_message(&mut writer, &ToApp::Interrupt);
    });
}

#[cfg(unix)]
fn detach(mut reader: BufReader<Conn>, writer: Conn) -> Result<i32, String> {
    match unsafe { libc::fork() } {
        -1 => Err(format!(
            "cannot leave a waiter: {}",
            std::io::Error::last_os_error()
        )),
        0 => {
            // The waiter: in a session of its own, off the caller's terminal.
            unsafe {
                libc::setsid();
                let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
                if null >= 0 {
                    for fd in 0..3 {
                        libc::dup2(null, fd);
                    }
                }
            }
            let code = wait_for_exit(&mut reader, false);
            drop(writer);
            std::process::exit(code);
        }
        _ => Ok(0),
    }
}

#[cfg(windows)]
fn detach(reader: BufReader<Conn>, writer: Conn) -> Result<i32, String> {
    use std::os::windows::process::CommandExt;
    // An exit already read with the answer: nothing is left to wait for.
    if !reader.buffer().is_empty() {
        return Ok(0);
    }
    extern "system" {
        fn SetHandleInformation(handle: isize, mask: u32, flags: u32) -> i32;
    }
    const HANDLE_FLAG_INHERIT: u32 = 1;
    let handle = writer.raw_handle() as isize;
    if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
        return Err(format!(
            "cannot leave a waiter: {}",
            std::io::Error::last_os_error()
        ));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    std::process::Command::new(exe)
        .args(["--spawn-waiter", &handle.to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map_err(|e| format!("cannot leave a waiter: {e}"))?;
    drop(reader);
    Ok(0)
}

#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// The waiter `-W` leaves on Windows (`--spawn-waiter <handle>`): waits on the connection it
/// inherited; the command's status.
#[cfg(windows)]
pub fn run_waiter(handle: &str) -> i32 {
    let Ok(handle) = handle.parse::<usize>() else {
        return EXIT_FAILED;
    };
    let conn = unsafe { Conn::from_inherited(handle as std::os::windows::io::RawHandle) };
    wait_for_exit(&mut BufReader::new(conn), false)
}

#[cfg(windows)]
fn allow_foreground(pid: u32) {
    extern "system" {
        fn AllowSetForegroundWindow(pid: u32) -> i32;
    }
    unsafe { AllowSetForegroundWindow(pid) };
}

/// Connects to the app on `channel`, starting it first when none listens there.
fn connect_or_start(channel: &Channel, profile: Option<&Path>) -> Result<Conn, String> {
    match channel::connect(channel) {
        Ok(conn) => return Ok(conn),
        Err(e) if channel::nobody_listens(&e) => {}
        Err(e) => return Err(format!("cannot reach Termpaper: {e}")),
    }
    if std::env::var_os(NO_START).is_some_and(|v| !v.is_empty()) {
        return Err(format!(
            "no Termpaper is running, and {NO_START} says to start none"
        ));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    app_command(&exe, profile)
        .spawn()
        .map_err(|e| format!("cannot start Termpaper: {e}"))?;
    let deadline = Instant::now() + START_WAIT;
    loop {
        std::thread::sleep(Duration::from_millis(100));
        match channel::connect(channel) {
            Ok(conn) => return Ok(conn),
            Err(e) if channel::nobody_listens(&e) && Instant::now() < deadline => {}
            Err(e) => return Err(format!("Termpaper started but cannot be reached: {e}")),
        }
    }
}

/// The app this starts when none runs: opening only the window asked for, in its own session (off
/// this terminal), with none of this pane's own variables.
pub fn app_command(exe: &Path, profile: Option<&Path>) -> std::process::Command {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("--spawn-server");
    if let Some(p) = profile {
        cmd.arg("--profile").arg(p);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    for v in PANE_VARIABLES {
        cmd.env_remove(v);
    }
    #[cfg(unix)]
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    cmd
}

/// Writes `message` where the caller sees it: stderr, or on Windows, where a windowed program has
/// none, the console of the process that started this one.
pub fn say(message: &str) {
    #[cfg(windows)]
    {
        extern "system" {
            fn GetStdHandle(which: u32) -> isize;
            fn AttachConsole(pid: u32) -> i32;
        }
        const STD_ERROR_HANDLE: u32 = -12i32 as u32;
        const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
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
        let r = request(&spawn).unwrap();
        assert_eq!(PathBuf::from(&r.cwd), std::env::current_dir().unwrap());
        assert!(
            r.env.iter().any(|(k, _)| k == "CARGO"),
            "cargo's variables are this process's"
        );
        assert_eq!(r.command, vec!["top".to_string()]);
        assert!(r.wait);
        assert_eq!(protocol::invalid(&r), None);
    }

    #[test]
    fn a_status_is_the_code_or_unknown() {
        assert_eq!(status(Some(0)), 0);
        assert_eq!(status(Some(130)), 130);
        assert_eq!(status(None), EXIT_UNKNOWN);
    }

    #[test]
    fn a_started_app_opens_only_the_window_asked_for() {
        let cmd = app_command(Path::new("/opt/termpaper"), Some(Path::new("/p")));
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args, vec!["--spawn-server", "--profile", "/p"]);
        let removed: Vec<_> = cmd
            .get_envs()
            .filter(|(_, v)| v.is_none())
            .map(|(k, _)| k.to_string_lossy().into_owned())
            .collect();
        for v in PANE_VARIABLES {
            assert!(removed.iter().any(|r| r == v), "{v}");
        }
        let plain = app_command(Path::new("/opt/termpaper"), None);
        assert_eq!(plain.get_args().count(), 1);
    }
}
