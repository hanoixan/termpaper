//! The installers' side of an install, upgrade or uninstall (Windows): `termpaper --installer ACTION DIR`,
//! run by the NSIS installer and uninstaller (src-tauri/windows/hooks.nsh) and the MSI
//! (src-tauri/windows/fragments.wxs). It never builds a Tauri app.
//!
//! Only the processes of this session whose program is exactly DIR\termpaper.exe, Termpaper in the install
//! folder (`is_app`), are touched: never a Termpaper by its name, so the owner's other copies (a dev build,
//! a release build from another folder, all named termpaper.exe) go on running; and nothing else in the
//! folder, such as its uninstaller, which runs from there (`_?=`) while an upgrade closes the app.
//!
//! - `list DIR`: exit 0 if none runs, 1 if some do.
//! - `close DIR`: asks each of them to save and quit (`updates::listen`: a named event per process,
//!   `event_name`), then waits for them to end (their panes' OpenConsole.exe go with them); exit 0 once
//!   all are gone, 1 if some still run after `CLOSE_WAIT`.
//! - `kill DIR`: ends them outright (after a `close` that left some, once the user agreed or in silent mode).
//! - `relaunch DIR`: starts again each app a `close` ended, as it was started (its profile, unfocused), from
//!   the record it left (`Record`), and removes the records.
//! - `forget DIR`: removes those records without starting anything (the installer's finish page starts it).

use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Duration;

/// The first argument of an installer's call.
pub const ARG: &str = "--installer";

/// How long `close` waits for the apps to save and every process in the folder to end.
pub const CLOSE_WAIT: Duration = Duration::from_secs(30);

/// A record older than this is not started again (an install that never finished): it is removed.
pub const RECORD_FRESH: Duration = Duration::from_secs(60 * 60);

/// What an installer asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    List,
    Close,
    Kill,
    Relaunch,
    Forget,
}

/// The installer's call, if this is one (`--installer` first): its action and folder, or why it is wrong.
pub fn parse(args: &[OsString]) -> Option<Result<(Action, PathBuf), String>> {
    if args.get(1).map(|a| a.as_os_str()) != Some(ARG.as_ref()) {
        return None;
    }
    let action = match args.get(2).and_then(|a| a.to_str()) {
        Some("list") => Action::List,
        Some("close") => Action::Close,
        Some("kill") => Action::Kill,
        Some("relaunch") => Action::Relaunch,
        Some("forget") => Action::Forget,
        other => return Some(Err(format!("unknown installer action {other:?}"))),
    };
    let Some(dir) = args.get(3).filter(|d| !d.is_empty()) else {
        return Some(Err("no install folder".into()));
    };
    if args.len() > 4 {
        return Some(Err("too many arguments".into()));
    }
    let dir = PathBuf::from(dir);
    if !dir.is_absolute() {
        return Some(Err(format!("{} is not an absolute folder", dir.display())));
    }
    Some(Ok((action, dir)))
}

/// `path` as compared: its plain components, lower case, `\`-joined, with `.` and `..` resolved, a drive
/// letter or UNC share first; the `\\?\` and `\\?\UNC\` forms are the same paths. None for a relative path.
pub fn comparable(path: &Path) -> Option<String> {
    // Forward slashes are separators on Windows; elsewhere (the tests' hosts) they are made so too.
    let text = path.to_string_lossy().replace('/', "\\");
    let path = PathBuf::from(text);
    let mut root: Option<String> = None;
    let mut parts: Vec<String> = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => {
                root = Some(match prefix.kind() {
                    Prefix::Disk(d) | Prefix::VerbatimDisk(d) => {
                        format!("{}:", (d as char).to_ascii_lowercase())
                    }
                    Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => format!(
                        "\\\\{}\\{}",
                        server.to_string_lossy().to_lowercase(),
                        share.to_string_lossy().to_lowercase()
                    ),
                    _ => prefix.as_os_str().to_string_lossy().to_lowercase(),
                });
            }
            Component::RootDir => {}
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(part) => parts.push(part.to_string_lossy().to_lowercase()),
        }
    }
    // Off Windows (the tests' hosts) a path has no prefix: `C:` is its first component.
    let root = match root {
        Some(root) => root,
        None if !parts.is_empty() && is_drive(&parts[0]) => parts.remove(0),
        None => return None,
    };
    let mut out = root;
    for part in parts {
        out.push('\\');
        out.push_str(&part);
    }
    Some(out)
}

fn is_drive(part: &str) -> bool {
    let b = part.as_bytes();
    b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Whether `image`, a process's program, is inside folder `dir` (in it or below it): never a program
/// beside it, nor one in a folder whose name only starts with the same letters (`Termpaper2`).
pub fn inside(dir: &Path, image: &Path) -> bool {
    match (comparable(dir), comparable(image)) {
        (Some(dir), Some(image)) => {
            image.len() > dir.len() + 1
                && image.starts_with(&dir)
                && image.as_bytes()[dir.len()] == b'\\'
        }
        _ => false,
    }
}

/// Termpaper's own program in the install folder (tauri.conf.json `mainBinaryName`).
pub const BINARY: &str = "termpaper.exe";

/// Whether `image`, a process's program, is Termpaper's own program in folder `dir`: exactly
/// `dir\termpaper.exe`, in any case. Nothing else in the folder is: its uninstaller (which runs from there
/// while an upgrade closes the app), an installer downloaded into it, OpenConsole.exe (it ends with the app).
pub fn is_app(dir: &Path, image: &Path) -> bool {
    inside(dir, image) && comparable(image) == comparable(&dir.join(BINARY))
}

/// The named event an app listens on to save and quit for an update (`updates::listen`), by process id:
/// the session's own namespace.
pub fn event_name(pid: u32) -> String {
    format!("Local\\Termpaper.UpdateQuit.{pid}")
}

/// What an app left as it quit for an update, so the installer starts it again as it was.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Record {
    /// Its program.
    pub exe: PathBuf,
    /// Its arguments, of those `relaunch_args` keeps.
    pub args: Vec<String>,
    /// When it quit, ms since 1970.
    pub at: u64,
}

/// The file process `pid`'s record is in, in the temporary folder.
pub fn record_path(temp: &Path, pid: u32) -> PathBuf {
    temp.join(format!("{RECORD_PREFIX}{pid}.json"))
}

const RECORD_PREFIX: &str = "termpaper-update-quit-";

/// The arguments a run is started again with: its profile, and its windows' never taking the focus.
/// Nothing else (its shell, a -w command) belongs to a start again.
pub fn relaunch_args(profile: Option<&Path>, unfocused: bool) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(profile) = profile {
        args.push("--profile".to_string());
        args.push(profile.to_string_lossy().into_owned());
    }
    if unfocused {
        args.push("--unfocused".to_string());
    }
    args
}

/// `args` from a record, if they are what `relaunch_args` makes (a record is a file anyone of the user's
/// could have written: nothing else is ever passed on).
pub fn checked_args(args: &[String]) -> Option<Vec<String>> {
    let mut out = Vec::new();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--profile" => {
                let profile = rest.next()?;
                if !Path::new(profile).is_absolute() || out.iter().any(|a| a == "--profile") {
                    return None;
                }
                out.push(arg.clone());
                out.push(profile.clone());
            }
            "--unfocused" if !out.iter().any(|a| a == "--unfocused") => out.push(arg.clone()),
            _ => return None,
        }
    }
    Some(out)
}

/// What to do with each record file found in the temporary folder, for folder `dir` at `now`.
#[derive(Debug, PartialEq)]
pub enum Found {
    /// Started again (`relaunch`): its program, inside `dir`, and its arguments.
    Start(PathBuf, Vec<String>),
    /// Removed: too old, or not a record (unreadable, arguments not ours).
    Remove,
    /// Another folder's: left alone.
    Other,
}

/// What a record file's `text` is to a `relaunch` of folder `dir` at `now` (ms since 1970).
pub fn judge(text: &str, dir: &Path, now: u64) -> Found {
    let Ok(record) = serde_json::from_str::<Record>(text) else {
        return Found::Remove;
    };
    if !is_app(dir, &record.exe) {
        return Found::Other;
    }
    let age = now.saturating_sub(record.at);
    if age > RECORD_FRESH.as_millis() as u64 || record.at > now + 60_000 {
        return Found::Remove;
    }
    match checked_args(&record.args) {
        Some(args) => Found::Start(record.exe, args),
        None => Found::Remove,
    }
}

/// Whether `name` is a record file's name.
pub fn is_record_name(name: &str) -> bool {
    name.strip_prefix(RECORD_PREFIX)
        .and_then(|rest| rest.strip_suffix(".json"))
        .is_some_and(|pid| !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Runs the installer's call, if this is one: its exit status.
pub fn run(args: &[OsString]) -> Option<i32> {
    let call = parse(args)?;
    // Its lines go to the user's termpaper.log (never moved aside: an app may be writing to it).
    if let Some(dir) = crate::log_dir_early() {
        let _ = crate::applog::join(&dir);
    }
    Some(match call {
        Err(why) => {
            crate::applog::error(&format!("installer: {why}"));
            2
        }
        Ok((action, dir)) => act(action, &dir),
    })
}

#[cfg(windows)]
fn act(action: Action, dir: &Path) -> i32 {
    use crate::applog;
    match action {
        Action::List => i32::from(!win::running(dir).is_empty()),
        Action::Close => {
            let processes = win::running(dir);
            if processes.is_empty() {
                return 0;
            }
            let asked = processes.iter().filter(|p| win::ask_to_quit(p.pid)).count();
            applog::info(&format!(
                "installer: {} process(es) run from {}; {asked} asked to save and quit",
                processes.len(),
                dir.display()
            ));
            let left = win::wait_all(processes, CLOSE_WAIT);
            if left.is_empty() {
                0
            } else {
                applog::warn(&format!(
                    "installer: {} process(es) in {} still run after {}s",
                    left.len(),
                    dir.display(),
                    CLOSE_WAIT.as_secs()
                ));
                1
            }
        }
        Action::Kill => {
            let processes = win::running(dir);
            for p in &processes {
                applog::warn(&format!(
                    "installer: ending {} ({})",
                    p.image.display(),
                    p.pid
                ));
                win::terminate(p);
            }
            i32::from(!win::wait_all(processes, Duration::from_secs(5)).is_empty())
        }
        Action::Relaunch | Action::Forget => {
            let temp = std::env::temp_dir();
            let now = now_ms();
            let Ok(entries) = std::fs::read_dir(&temp) else {
                return 0;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                if !is_record_name(&name.to_string_lossy()) {
                    continue;
                }
                let path = entry.path();
                let text = std::fs::read_to_string(&path).unwrap_or_default();
                match judge(&text, dir, now) {
                    Found::Other => continue,
                    Found::Remove => {}
                    Found::Start(exe, args) if action == Action::Relaunch => {
                        win::start(&exe, &args)
                    }
                    Found::Start(..) => {}
                }
                let _ = std::fs::remove_file(&path);
            }
            0
        }
    }
}

#[cfg(not(windows))]
fn act(_action: Action, _dir: &Path) -> i32 {
    crate::applog::error("installer: the installer's calls are Windows' alone");
    2
}

#[cfg(windows)]
mod win {
    use super::is_app;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    type Handle = isize;

    #[repr(C)]
    struct ProcessEntry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        parent: u32,
        priority: i32,
        flags: u32,
        exe: [u16; 260],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
        fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
        fn GetCurrentProcessId() -> u32;
        fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> Handle;
        fn SetEvent(event: Handle) -> i32;
        fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
        fn TerminateProcess(process: Handle, code: u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const INVALID_HANDLE: Handle = -1;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const EVENT_MODIFY_STATE: u32 = 0x0002;
    const WAIT_OBJECT_0: u32 = 0;

    struct Owned(Handle);
    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// A process run from the install folder, held open (its id cannot be reused while it is).
    pub struct Process {
        pub pid: u32,
        pub image: PathBuf,
        handle: Owned,
    }

    fn session_of(pid: u32) -> Option<u32> {
        let mut session = 0;
        (unsafe { ProcessIdToSessionId(pid, &mut session) } != 0).then_some(session)
    }

    fn image_of(process: Handle) -> Option<PathBuf> {
        let mut name = vec![0u16; 32768];
        let mut size = name.len() as u32;
        if unsafe { QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size) } == 0 {
            return None;
        }
        Some(PathBuf::from(std::ffi::OsString::from_wide(
            &name[..size as usize],
        )))
    }

    /// The processes of this session, other than this one, whose program is inside `dir`.
    pub fn running(dir: &Path) -> Vec<Process> {
        let own = unsafe { GetCurrentProcessId() };
        let Some(session) = session_of(own) else {
            return Vec::new();
        };
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE {
            crate::applog::warn("installer: the processes could not be listed");
            return Vec::new();
        }
        let snapshot = Owned(snapshot);
        let mut entry: ProcessEntry = unsafe { std::mem::zeroed() };
        entry.size = std::mem::size_of::<ProcessEntry>() as u32;
        let mut found = Vec::new();
        let mut more = unsafe { Process32FirstW(snapshot.0, &mut entry) } != 0;
        while more {
            let pid = entry.pid;
            if pid != own && pid != 0 && session_of(pid) == Some(session) {
                let access = PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | PROCESS_TERMINATE;
                let mut handle = unsafe { OpenProcess(access, 0, pid) };
                if handle == 0 {
                    // Not ours to end (another user's, or protected): it can still be read and waited for.
                    handle = unsafe {
                        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid)
                    };
                }
                if handle != 0 {
                    let handle = Owned(handle);
                    if let Some(image) = image_of(handle.0).filter(|image| is_app(dir, image)) {
                        found.push(Process { pid, image, handle });
                    }
                }
            }
            more = unsafe { Process32NextW(snapshot.0, &mut entry) } != 0;
        }
        found
    }

    fn wide(text: &str) -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(Some(0))
            .collect()
    }

    /// Asks app `pid` to save and quit (`updates::listen`); false if it has no such event (not an app: its
    /// panes' OpenConsole.exe, a waiter).
    pub fn ask_to_quit(pid: u32) -> bool {
        let name = wide(&super::event_name(pid));
        let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if event == 0 {
            return false;
        }
        let event = Owned(event);
        unsafe { SetEvent(event.0) != 0 }
    }

    /// Waits up to `wait` in all for each process to end: those still running.
    pub fn wait_all(processes: Vec<Process>, wait: Duration) -> Vec<Process> {
        let deadline = Instant::now() + wait;
        processes
            .into_iter()
            .filter(|p| {
                let left = deadline.saturating_duration_since(Instant::now());
                unsafe { WaitForSingleObject(p.handle.0, left.as_millis() as u32) != WAIT_OBJECT_0 }
            })
            .collect()
    }

    pub fn terminate(process: &Process) {
        if unsafe { TerminateProcess(process.handle.0, 1) } == 0 {
            crate::applog::warn(&format!(
                "installer: {} ({}) could not be ended: {}",
                process.image.display(),
                process.pid,
                std::io::Error::last_os_error()
            ));
        }
    }

    /// Starts `exe` with `args` on its own, in the user's home folder, and leaves it.
    pub fn start(exe: &Path, args: &[String]) {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        let mut command = std::process::Command::new(exe);
        command
            .args(args)
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
        if let Some(home) = std::env::var_os("USERPROFILE").filter(|h| Path::new(h).is_dir()) {
            command.current_dir(home);
        }
        match command.spawn() {
            Ok(child) => crate::applog::info(&format!(
                "installer: started {} again ({})",
                exe.display(),
                child.id()
            )),
            Err(e) => crate::applog::warn(&format!(
                "installer: {} could not be started again: {e}",
                exe.display()
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    #[test]
    fn a_program_inside_the_install_folder_is_matched_by_its_path() {
        let dir = Path::new(r"C:\Users\Sean\AppData\Local\Termpaper");
        assert!(inside(
            dir,
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper\termpaper.exe")
        ));
        assert!(inside(
            dir,
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper\OpenConsole.exe")
        ));
        // Below it, and in any case, separators and long-path form.
        assert!(inside(
            dir,
            Path::new(r"c:\users\sean\appdata\local\TERMPAPER\sub\x.exe")
        ));
        assert!(inside(
            dir,
            Path::new("C:/Users/Sean/AppData/Local/Termpaper/termpaper.exe")
        ));
        assert!(inside(
            dir,
            Path::new(r"\\?\C:\Users\Sean\AppData\Local\Termpaper\termpaper.exe")
        ));
        assert!(inside(
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper\"),
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper\termpaper.exe")
        ));
        assert!(inside(
            Path::new(r"\\server\share\Apps\Termpaper"),
            Path::new(r"\\?\UNC\server\share\apps\termpaper\termpaper.exe")
        ));
    }

    #[test]
    fn a_termpaper_elsewhere_is_never_matched_by_its_name() {
        let dir = Path::new(r"C:\Users\Sean\AppData\Local\Termpaper");
        // The owner's dev and release builds: the same name, another folder.
        assert!(!inside(
            dir,
            Path::new(r"D:\Projects\GitHub\Termpaper\src-tauri\target\release\termpaper.exe")
        ));
        assert!(!inside(
            dir,
            Path::new(r"D:\Projects\GitHub\Termpaper\src-tauri\target\debug\termpaper.exe")
        ));
        // A folder whose name starts with the install folder's, its parent, the folder itself.
        assert!(!inside(
            dir,
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper2\termpaper.exe")
        ));
        assert!(!inside(
            dir,
            Path::new(r"C:\Users\Sean\AppData\Local\termpaper.exe")
        ));
        assert!(!inside(
            dir,
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper")
        ));
        // Out of it through `..`; another drive; relative paths.
        assert!(!inside(
            dir,
            Path::new(r"C:\Users\Sean\AppData\Local\Termpaper\..\Other\termpaper.exe")
        ));
        assert!(!inside(
            dir,
            Path::new(r"D:\Users\Sean\AppData\Local\Termpaper\termpaper.exe")
        ));
        assert!(!inside(
            Path::new(r"Termpaper"),
            Path::new(r"Termpaper\termpaper.exe")
        ));
        assert!(!inside(dir, Path::new(r"termpaper.exe")));
    }

    #[test]
    fn only_termpapers_own_program_in_the_folder_is_the_app() {
        let dir = Path::new(r"C:\Users\Sean\AppData\Local\Termpaper Install Test");
        let app = |p: &str| is_app(dir, Path::new(p));
        assert!(app(
            r"C:\Users\Sean\AppData\Local\Termpaper Install Test\termpaper.exe"
        ));
        assert!(app(
            r"\\?\c:\users\sean\appdata\local\termpaper install test\TERMPAPER.EXE"
        ));
        // The uninstaller runs from the folder (`_?=`) while it closes the app: never the app.
        assert!(!app(
            r"C:\Users\Sean\AppData\Local\Termpaper Install Test\uninstall.exe"
        ));
        // Nor an installer downloaded into it (the updater's), the panes' ConPTY, a termpaper.exe below it.
        assert!(!app(
            r"C:\Users\Sean\AppData\Local\Termpaper Install Test\Termpaper_0.2.0_x64-setup.exe"
        ));
        assert!(!app(
            r"C:\Users\Sean\AppData\Local\Termpaper Install Test\termpaper-setup.exe"
        ));
        assert!(!app(
            r"C:\Users\Sean\AppData\Local\Termpaper Install Test\OpenConsole.exe"
        ));
        assert!(!app(
            r"C:\Users\Sean\AppData\Local\Termpaper Install Test\sub\termpaper.exe"
        ));
        assert!(!app(
            r"D:\Projects\GitHub\Termpaper\src-tauri\target\release\termpaper.exe"
        ));
    }

    #[test]
    fn the_installers_call_is_read_only_when_it_comes_first() {
        assert_eq!(parse(&os(&["termpaper"])), None);
        assert_eq!(parse(&os(&["termpaper", "--profile", "x"])), None);
        assert_eq!(
            parse(&os(&[
                "termpaper",
                "--installer",
                "close",
                r"C:\Apps\Termpaper"
            ])),
            Some(Ok((Action::Close, PathBuf::from(r"C:\Apps\Termpaper"))))
        );
        for (word, action) in [
            ("list", Action::List),
            ("kill", Action::Kill),
            ("relaunch", Action::Relaunch),
            ("forget", Action::Forget),
        ] {
            assert_eq!(
                parse(&os(&["t", "--installer", word, r"C:\A"])),
                Some(Ok((action, PathBuf::from(r"C:\A"))))
            );
        }
        assert!(matches!(
            parse(&os(&["t", "--installer", "stop", r"C:\A"])),
            Some(Err(_))
        ));
        assert!(matches!(
            parse(&os(&["t", "--installer", "close"])),
            Some(Err(_))
        ));
        assert!(matches!(
            parse(&os(&["t", "--installer", "close", ""])),
            Some(Err(_))
        ));
        assert!(matches!(
            parse(&os(&["t", "--installer", "close", "relative"])),
            Some(Err(_))
        ));
        assert!(matches!(
            parse(&os(&["t", "--installer", "close", r"C:\A", "more"])),
            Some(Err(_))
        ));
    }

    #[test]
    fn a_start_again_keeps_the_profile_and_the_focus_rule_and_nothing_else() {
        assert!(relaunch_args(None, false).is_empty());
        let args = relaunch_args(Some(Path::new(r"C:\scratch\p")), true);
        assert_eq!(args, ["--profile", r"C:\scratch\p", "--unfocused"]);
        assert_eq!(checked_args(&args), Some(args.clone()));
        let bad = |a: &[&str]| checked_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(bad(&["--shell", "cmd.exe"]), None);
        assert_eq!(bad(&["--profile"]), None);
        assert_eq!(bad(&["--profile", "relative"]), None);
        assert_eq!(bad(&["--profile", r"C:\a", "--profile", r"C:\b"]), None);
        assert_eq!(bad(&["--unfocused", "-w", "calc"]), None);
    }

    #[test]
    fn a_record_is_started_again_only_for_its_folder_while_fresh() {
        let dir = Path::new(r"C:\Apps\Termpaper");
        let now = 10_000_000_000;
        let record = |exe: &str, args: &[&str], at: u64| {
            serde_json::to_string(&Record {
                exe: exe.into(),
                args: args.iter().map(|s| s.to_string()).collect(),
                at,
            })
            .unwrap()
        };
        assert_eq!(
            judge(
                &record(
                    r"C:\Apps\Termpaper\termpaper.exe",
                    &["--unfocused"],
                    now - 1000
                ),
                dir,
                now
            ),
            Found::Start(
                r"C:\Apps\Termpaper\termpaper.exe".into(),
                vec!["--unfocused".into()]
            )
        );
        assert_eq!(
            judge(&record(r"D:\dev\termpaper.exe", &[], now), dir, now),
            Found::Other
        );
        assert_eq!(
            judge(
                &record(
                    r"C:\Apps\Termpaper\termpaper.exe",
                    &[],
                    now - 2 * 60 * 60 * 1000
                ),
                dir,
                now
            ),
            Found::Remove
        );
        assert_eq!(
            judge(
                &record(r"C:\Apps\Termpaper\termpaper.exe", &["--shell", "x"], now),
                dir,
                now
            ),
            Found::Remove
        );
        assert_eq!(judge("not json", dir, now), Found::Remove);
        assert!(is_record_name("termpaper-update-quit-1234.json"));
        assert!(!is_record_name("termpaper-update-quit-.json"));
        assert!(!is_record_name("termpaper-update-quit-12x.json"));
        assert_eq!(
            record_path(Path::new(r"C:\T"), 7).file_name().unwrap(),
            "termpaper-update-quit-7.json"
        );
    }

    #[test]
    fn each_app_has_its_own_event() {
        assert_eq!(event_name(42), r"Local\Termpaper.UpdateQuit.42");
    }
}
