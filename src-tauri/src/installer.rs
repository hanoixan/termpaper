//! The installers' side of an install, upgrade or uninstall (Windows): `termpaper --installer ACTION DIR`,
//! run by the NSIS installer and uninstaller (src-tauri/windows/hooks.nsh) and the MSI
//! (src-tauri/windows/fragments.wxs). It never builds a Tauri app.
//!
//! Only the processes of this session whose program is DIR\termpaper.exe, Termpaper in the install folder
//! (`is_app`: that path, or the same file reached another way), are asked to quit or ended: never a
//! Termpaper by its name, so the owner's other copies (a dev build, a release build from another folder, all
//! named termpaper.exe) go on running; and nothing else in the folder, such as its uninstaller, which runs
//! from there (`_?=`) while an upgrade closes the app.
//!
//! - `list DIR`: exit 0 if none runs, 1 if some do.
//! - `close DIR`: asks each of them to save and quit (`updates::listen`: a named event per process,
//!   `event_name`) and waits up to `CLOSE_WAIT` for them to end, then up to `CHILD_WAIT` for the processes
//!   in the folder they started (their panes' OpenConsole.exe), which are only waited for, never ended. It
//!   notes the apps it closed (`Closed`), for `relaunch`. Exit 0 once the apps are gone, 1 if some still run.
//! - `kill DIR`: ends the apps outright (after a `close` that left some, once the user agreed or in silent
//!   mode).
//! - `relaunch DIR`: starts again each app the last `close` of DIR ended, as it was started (its profile,
//!   unfocused), from the record it left (`Record`); then removes the records and the note. Never as SYSTEM,
//!   in session 0 or elevated: an elevated installer starts it with the desktop shell's token, as the user
//!   runs it (`start_as`). Run after an install, and after one that failed or was canceled once a close had
//!   ended the app, so it is not left closed.
//! - `forget DIR`: removes the note and the folder's records without starting anything (an uninstall, or the
//!   installer's finish page starts it).
//! - `path-add DIR`, `path-remove DIR`: DIR put on, or taken off, the user's PATH (`user_path`), so
//!   `termpaper` runs from any shell: the NSIS installer's, which installs for the user alone (the MSI has
//!   Windows Installer's `Environment` table). Exit 0 when done or nothing was to do, 1 if it failed.
//!
//! The records and the note are kept in the user's own folder (`records_dir`:
//! `%LOCALAPPDATA%\<identifier>\update-quit`), never a shared one, and a record is taken only when the
//! user owns its file.

// Its steps are Windows' alone; the paths and records it shares with updates.rs are used everywhere.
#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Duration;

/// The first argument of an installer's call.
pub const ARG: &str = "--installer";

/// How long `close` waits for the apps to save and end.
pub const CLOSE_WAIT: Duration = Duration::from_secs(30);

/// How long `close` then waits for the processes in the folder the apps started (OpenConsole.exe).
pub const CHILD_WAIT: Duration = Duration::from_secs(10);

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
    PathAdd,
    PathRemove,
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
        Some("path-add") => Action::PathAdd,
        Some("path-remove") => Action::PathRemove,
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
    if !cfg!(windows) {
        return comparable_text(&path.to_string_lossy());
    }
    // Forward slashes are separators on Windows.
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

/// `comparable` off Windows (the tests' hosts, where `\` separates nothing and a drive is no prefix): the
/// same rules, read from the text.
fn comparable_text(text: &str) -> Option<String> {
    let text = text.replace('/', "\\");
    let text = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text
    };
    let (mut out, rest) = if let Some(unc) = text.strip_prefix(r"\\") {
        let mut parts = unc.splitn(3, '\\');
        let (server, share) = (parts.next()?, parts.next()?);
        if server.is_empty() || share.is_empty() {
            return None;
        }
        (
            format!(r"\\{}\{}", server.to_lowercase(), share.to_lowercase()),
            parts.next().unwrap_or("").to_string(),
        )
    } else {
        let drive = text.get(..2).filter(|d| is_drive(d))?;
        (drive.to_ascii_lowercase(), text[2..].to_string())
    };
    let mut parts: Vec<String> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part.to_lowercase()),
        }
    }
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

/// The user's own folder the records and the note are kept in: `%LOCALAPPDATA%\<identifier>\update-quit`.
pub fn records_dir() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())?;
    Some(local.join(crate::IDENTIFIER).join("update-quit"))
}

/// The file process `pid`'s record is in, in `records`.
pub fn record_path(records: &Path, pid: u32) -> PathBuf {
    records.join(format!("{pid}.json"))
}

/// The process id a record file's `name` is for, if it is a record's.
pub fn record_pid(name: &str) -> Option<u32> {
    name.strip_suffix(".json")
        .filter(|pid| !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|pid| pid.parse().ok())
}

/// The apps the last `close` of an install folder ended, for its `relaunch`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Closed {
    pub pids: Vec<u32>,
    /// When, ms since 1970.
    pub at: u64,
}

/// The note in `records`: each install folder's `Closed`, by its `comparable` form.
const NOTE: &str = "closed.json";

type Notes = std::collections::BTreeMap<String, Closed>;

fn read_notes(records: &Path) -> Notes {
    std::fs::read_to_string(records.join(NOTE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_notes(records: &Path, notes: &Notes) -> std::io::Result<()> {
    if notes.is_empty() {
        return match std::fs::remove_file(records.join(NOTE)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    std::fs::create_dir_all(records)?;
    crate::config::write_atomic(
        &records.join(NOTE),
        &serde_json::to_string(notes).unwrap_or_default(),
    )
}

/// Notes that `close` of folder `dir` ended apps `pids` at `now` (in place of an earlier close's note).
pub fn note_closed(records: &Path, dir: &Path, pids: &[u32], now: u64) -> std::io::Result<()> {
    let Some(key) = comparable(dir) else {
        return Ok(());
    };
    let mut notes = read_notes(records);
    notes.insert(
        key,
        Closed {
            pids: pids.to_vec(),
            at: now,
        },
    );
    write_notes(records, &notes)
}

/// The note of folder `dir`'s last close, taken out (once).
pub fn take_closed(records: &Path, dir: &Path) -> Option<Closed> {
    let key = comparable(dir)?;
    let mut notes = read_notes(records);
    let closed = notes.remove(&key)?;
    if let Err(e) = write_notes(records, &notes) {
        crate::applog::warn(&format!(
            "installer: the close notes could not be written: {e}"
        ));
    }
    Some(closed)
}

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

/// `args` from a record, if they are what `relaunch_args` makes: nothing else is ever passed on.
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

/// What `relaunch` of folder `dir` does with a record.
#[derive(Debug, PartialEq)]
pub enum Found {
    /// Started again: its program, the folder's termpaper.exe, and its arguments.
    Start(PathBuf, Vec<String>),
    /// Not started: too old, of another folder, or not a record (unreadable, arguments not ours).
    Skip,
}

/// What a record file's `text` is to a `relaunch` of folder `dir` at `now` (ms since 1970).
pub fn judge(text: &str, dir: &Path, now: u64) -> Found {
    let Ok(record) = serde_json::from_str::<Record>(text) else {
        return Found::Skip;
    };
    if !is_app(dir, &record.exe) || !fresh(record.at, now) {
        return Found::Skip;
    }
    match checked_args(&record.args) {
        Some(args) => Found::Start(record.exe, args),
        None => Found::Skip,
    }
}

/// Whether something written at `at` is recent enough at `now` (`RECORD_FRESH`), and not from the future.
fn fresh(at: u64, now: u64) -> bool {
    now.saturating_sub(at) <= RECORD_FRESH.as_millis() as u64 && at <= now + 60_000
}

/// How `relaunch` may start an app, run as it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartAs {
    /// With this process's own token: an ordinary, unelevated user's.
    Plain,
    /// With the desktop shell's token (an elevated or SYSTEM installer in the user's session): as the user.
    ShellToken,
    /// Not at all: session 0 has no desktop and no user to start it for.
    Skip,
}

/// How to start an app from a process in `session`, running as SYSTEM (`system`) or elevated (`elevated`).
pub fn start_as(session: u32, system: bool, elevated: bool) -> StartAs {
    if session == 0 {
        StartAs::Skip
    } else if system || elevated {
        StartAs::ShellToken
    } else {
        StartAs::Plain
    }
}

/// `arg` quoted for a Windows command line as the C runtime splits one (`CommandLineToArgvW`).
pub fn quote_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut slashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => slashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
                continue;
            }
            _ => {}
        }
        if c != '\\' {
            out.push_str(&"\\".repeat(slashes));
            slashes = 0;
            out.push(c);
        }
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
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
        Action::PathAdd | Action::PathRemove => {
            let (change, did) = if action == Action::PathAdd {
                (crate::user_path::add(dir), "added to")
            } else {
                (crate::user_path::remove(dir), "taken off")
            };
            match change {
                Ok(changed) => {
                    applog::info(&format!(
                        "installer: {} {} the user's PATH{}",
                        crate::user_path::entry(dir),
                        did,
                        if changed { "" } else { " (nothing to do)" }
                    ));
                    0
                }
                Err(e) => {
                    applog::error(&format!("installer: PATH: {e}"));
                    1
                }
            }
        }
        Action::List => i32::from(!win::scan(dir).apps.is_empty()),
        Action::Close => {
            let scan = win::scan(dir);
            if scan.apps.is_empty() {
                return 0;
            }
            let asked: Vec<u32> = scan
                .apps
                .iter()
                .filter(|p| win::ask_to_quit(p.pid))
                .map(|p| p.pid)
                .collect();
            if let Some(records) = records_dir() {
                if let Err(e) = note_closed(&records, dir, &asked, now_ms()) {
                    applog::warn(&format!(
                        "installer: the closed apps could not be noted: {e}"
                    ));
                }
            }
            applog::info(&format!(
                "installer: {} Termpaper(s) run from {}; {} asked to save and quit",
                scan.apps.len(),
                dir.display(),
                asked.len()
            ));
            let left = win::wait_all(scan.apps, CLOSE_WAIT);
            if !left.is_empty() {
                applog::warn(&format!(
                    "installer: {} Termpaper(s) in {} still run after {}s",
                    left.len(),
                    dir.display(),
                    CLOSE_WAIT.as_secs()
                ));
                return 1;
            }
            // What they started from the folder (their panes' ConPTY) holds its files a moment longer.
            let lingering = win::wait_all(scan.children, CHILD_WAIT);
            if !lingering.is_empty() {
                applog::warn(&format!(
                    "installer: {} process(es) the closed Termpaper started from {} still run after {}s",
                    lingering.len(),
                    dir.display(),
                    CHILD_WAIT.as_secs()
                ));
            }
            0
        }
        Action::Kill => {
            let apps = win::scan(dir).apps;
            for p in &apps {
                applog::warn(&format!(
                    "installer: ending {} ({})",
                    p.image.display(),
                    p.pid
                ));
                win::terminate(p);
            }
            i32::from(!win::wait_all(apps, Duration::from_secs(5)).is_empty())
        }
        Action::Relaunch => {
            let Some(records) = records_dir() else {
                return 0;
            };
            let now = now_ms();
            let Some(closed) = take_closed(&records, dir) else {
                return 0;
            };
            let how = win::start_as_now();
            // Every record read and taken first: an app started removes the records of its own program as
            // it starts, so none may start before the others are read.
            let mut starts = Vec::new();
            for pid in closed.pids {
                let path = record_path(&records, pid);
                let Ok(text) = std::fs::read_to_string(&path) else {
                    continue;
                };
                let owned = win::owned_by_user(&path);
                let _ = std::fs::remove_file(&path);
                if !owned {
                    applog::warn(&format!(
                        "installer: {} is not the user's own: not started",
                        path.display()
                    ));
                    continue;
                }
                if !fresh(closed.at, now) {
                    continue;
                }
                if let Found::Start(exe, args) = judge(&text, dir, now) {
                    starts.push((exe, args));
                }
            }
            for (exe, args) in starts {
                win::start(&exe, &args, how);
            }
            0
        }
        Action::Forget => {
            let Some(records) = records_dir() else {
                return 0;
            };
            take_closed(&records, dir);
            for (path, text) in record_files(&records) {
                let exe = serde_json::from_str::<Record>(&text).map(|r| r.exe);
                if exe.is_ok_and(|exe| is_app(dir, &exe)) {
                    if let Err(e) = std::fs::remove_file(&path) {
                        applog::warn(&format!(
                            "installer: {} could not be removed: {e}",
                            path.display()
                        ));
                    }
                }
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

/// The record files in `records`, with their text.
pub fn record_files(records: &Path) -> Vec<(PathBuf, String)> {
    let Ok(entries) = std::fs::read_dir(records) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| record_pid(&e.file_name().to_string_lossy()).is_some())
        .filter_map(|e| {
            let text = std::fs::read_to_string(e.path()).ok()?;
            Some((e.path(), text))
        })
        .collect()
}

#[cfg(windows)]
pub(crate) mod win {
    use super::{inside, is_app, quote_arg, StartAs, BINARY};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    use crate::platform::win::{
        CloseHandle, ConvertSidToStringSidW, CreateToolhelp32Snapshot, GetCurrentProcess,
        GetCurrentProcessId, GetTokenInformation, GetWindowThreadProcessId, Handle, LocalFree,
        OpenEventW, OpenProcess, OpenProcessToken, Owned, Process32FirstW, Process32NextW,
        ProcessEntry, ProcessIdToSessionId, QueryFullProcessImageNameW, SetEvent, TerminateProcess,
        WaitForSingleObject, EVENT_MODIFY_STATE, INVALID_HANDLE, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_TERMINATE, SYNCHRONIZE, TH32CS_SNAPPROCESS, WAIT_OBJECT_0,
    };

    #[repr(C)]
    struct StartupInfo {
        cb: u32,
        reserved: *mut u16,
        desktop: *mut u16,
        title: *mut u16,
        x: u32,
        y: u32,
        x_size: u32,
        y_size: u32,
        x_chars: u32,
        y_chars: u32,
        fill: u32,
        flags: u32,
        show: u16,
        reserved2_len: u16,
        reserved2: *mut u8,
        stdin: Handle,
        stdout: Handle,
        stderr: Handle,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ProcessInformation {
        process: Handle,
        thread: Handle,
        pid: u32,
        tid: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetFinalPathNameByHandleW(file: Handle, path: *mut u16, len: u32, flags: u32) -> u32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn DuplicateTokenEx(
            token: Handle,
            access: u32,
            attributes: *const u8,
            level: u32,
            kind: u32,
            new: *mut Handle,
        ) -> i32;
        fn CreateProcessWithTokenW(
            token: Handle,
            logon: u32,
            app: *const u16,
            command: *mut u16,
            flags: u32,
            environment: *const u8,
            directory: *const u16,
            startup: *const StartupInfo,
            info: *mut ProcessInformation,
        ) -> i32;
        fn GetNamedSecurityInfoW(
            name: *const u16,
            kind: u32,
            what: u32,
            owner: *mut *mut std::ffi::c_void,
            group: *mut *mut std::ffi::c_void,
            dacl: *mut *mut std::ffi::c_void,
            sacl: *mut *mut std::ffi::c_void,
            descriptor: *mut *mut std::ffi::c_void,
        ) -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetShellWindow() -> Handle;
    }

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_DUPLICATE: u32 = 0x0002;
    const TOKEN_ASSIGN_PRIMARY: u32 = 0x0001;
    const TOKEN_ADJUST_DEFAULT: u32 = 0x0080;
    const TOKEN_ADJUST_SESSIONID: u32 = 0x0100;
    const TOKEN_USER: u32 = 1;
    const TOKEN_ELEVATION: u32 = 20;
    const SECURITY_IMPERSONATION: u32 = 2;
    const TOKEN_PRIMARY: u32 = 1;
    const SE_FILE_OBJECT: u32 = 1;
    const OWNER_SECURITY_INFORMATION: u32 = 1;
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_SHARE_ALL: u32 = 0x7;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    /// CreateProcessWithTokenW's flags: only those it documents (no DETACHED_PROCESS, which it refuses with
    /// ERROR_INVALID_PARAMETER). termpaper.exe is a GUI program in a release build: no console to detach from.
    pub(super) const TOKEN_START_FLAGS: u32 = CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT;
    /// The creation flags CreateProcessWithTokenW documents: CREATE_DEFAULT_ERROR_MODE, CREATE_NEW_CONSOLE,
    /// CREATE_NEW_PROCESS_GROUP, CREATE_SEPARATE_WOW_VDM, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT.
    #[cfg(test)]
    pub(super) const TOKEN_ACCEPTED_FLAGS: u32 =
        0x0400_0000 | 0x0000_0010 | 0x0000_0200 | 0x0000_0800 | 0x0000_0004 | 0x0000_0400;
    const SYSTEM_SID: &str = "S-1-5-18";

    /// A process found in the install folder, held open (its id cannot be reused while it is).
    pub struct Process {
        pub pid: u32,
        pub image: PathBuf,
        handle: Owned,
    }

    /// What runs from the install folder: the apps, and the other processes there the apps started.
    pub struct Scan {
        pub apps: Vec<Process>,
        pub children: Vec<Process>,
    }

    fn session_of(pid: u32) -> Option<u32> {
        let mut session = 0;
        // SAFETY: `session` is a valid out pointer; any pid is accepted.
        (unsafe { ProcessIdToSessionId(pid, &mut session) } != 0).then_some(session)
    }

    fn image_of(process: Handle) -> Option<PathBuf> {
        let mut name = vec![0u16; 32768];
        let mut size = name.len() as u32;
        // SAFETY: `process` is a live handle; `size` is the length of `name`.
        if unsafe { QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size) } == 0 {
            return None;
        }
        Some(PathBuf::from(std::ffi::OsString::from_wide(
            &name[..size as usize],
        )))
    }

    fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
        text.encode_wide().chain(Some(0)).collect()
    }

    /// The path a file opened at `path` really has, as `comparable` spells it: the same for a junction, a
    /// `subst` drive or a short name on the way, but each hard link's own (a link to termpaper.exe from
    /// outside the folder is outside the folder).
    pub fn final_path(path: &Path) -> Option<String> {
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::io::AsRawHandle;
        let file = std::fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_ALL)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
            .ok()?;
        let mut name = vec![0u16; 32768];
        // SAFETY: the file is open for the call; the buffer length passed is `name`'s.
        let len = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle() as Handle,
                name.as_mut_ptr(),
                name.len() as u32,
                0,
            )
        } as usize;
        if len == 0 || len >= name.len() {
            return None;
        }
        super::comparable(&PathBuf::from(std::ffi::OsString::from_wide(&name[..len])))
    }

    /// Whether `image` is the folder's termpaper.exe: by its path, or by the final path of the folder's
    /// termpaper.exe (`app_final`), reached another way.
    pub fn is_the_app(dir: &Path, image: &Path, app_final: Option<&str>) -> bool {
        is_app(dir, image) || app_final.is_some_and(|app| final_path(image).as_deref() == Some(app))
    }

    /// The processes of this session, other than this one, run from `dir`: its termpaper.exe, and the
    /// processes in the folder those started.
    pub fn scan(dir: &Path) -> Scan {
        let mut found = Scan {
            apps: Vec::new(),
            children: Vec::new(),
        };
        // SAFETY: no preconditions.
        let own = unsafe { GetCurrentProcessId() };
        let Some(session) = session_of(own) else {
            return found;
        };
        // SAFETY: no pointer arguments; the result is checked.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE {
            crate::applog::warn("installer: the processes could not be listed");
            return found;
        }
        // SAFETY: the handle was opened here and is closed nowhere else.
        let snapshot = unsafe { Owned::from_raw(snapshot) };
        let app_final = final_path(&dir.join(BINARY));
        // SAFETY: PROCESSENTRY32W is plain data, valid when zeroed.
        let mut entry: ProcessEntry = unsafe { std::mem::zeroed() };
        entry.size = std::mem::size_of::<ProcessEntry>() as u32;
        // Every other process of the folder, with its parent: the apps' own are kept below.
        let mut others: Vec<(u32, Process)> = Vec::new();
        // SAFETY: `snapshot` is live and `entry.size` is set.
        let mut more = unsafe { Process32FirstW(snapshot.raw(), &mut entry) } != 0;
        while more {
            let (pid, parent) = (entry.pid, entry.parent);
            if pid != own && pid != 0 && session_of(pid) == Some(session) {
                let access = PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | PROCESS_TERMINATE;
                // SAFETY: no pointer arguments; a null result is checked.
                let mut handle = unsafe { OpenProcess(access, 0, pid) };
                if handle == 0 {
                    // Not ours to end (another user's, or protected): it can still be read and waited for.
                    // SAFETY: no pointer arguments; a null result is checked.
                    handle = unsafe {
                        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid)
                    };
                }
                if handle != 0 {
                    // SAFETY: the handle was opened here and is closed nowhere else.
                    let handle = unsafe { Owned::from_raw(handle) };
                    if let Some(image) = image_of(handle.raw()) {
                        if is_the_app(dir, &image, app_final.as_deref()) {
                            found.apps.push(Process { pid, image, handle });
                        } else if inside(dir, &image) {
                            others.push((parent, Process { pid, image, handle }));
                        }
                    }
                }
            }
            // SAFETY: `snapshot` is live and `entry.size` is set.
            more = unsafe { Process32NextW(snapshot.raw(), &mut entry) } != 0;
        }
        let apps: Vec<u32> = found.apps.iter().map(|p| p.pid).collect();
        found.children = others
            .into_iter()
            .filter(|(parent, _)| apps.contains(parent))
            .map(|(_, p)| p)
            .collect();
        found
    }

    /// Asks app `pid` to save and quit (`updates::listen`); false if it has no such event (an older build,
    /// or not started yet).
    pub fn ask_to_quit(pid: u32) -> bool {
        let name = wide(super::event_name(pid).as_ref());
        // SAFETY: `name` is NUL-terminated; a null result is checked.
        let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if event == 0 {
            return false;
        }
        // SAFETY: the handle was opened here and is closed nowhere else.
        let event = unsafe { Owned::from_raw(event) };
        // SAFETY: the event handle is live (held by `Owned`).
        unsafe { SetEvent(event.raw()) != 0 }
    }

    /// Waits up to `wait` in all for each process to end: those still running.
    pub fn wait_all(processes: Vec<Process>, wait: Duration) -> Vec<Process> {
        let deadline = Instant::now() + wait;
        processes
            .into_iter()
            .filter(|p| {
                let left = deadline.saturating_duration_since(Instant::now());
                // SAFETY: the process handle is live while `p` is held.
                unsafe {
                    WaitForSingleObject(p.handle.raw(), left.as_millis() as u32) != WAIT_OBJECT_0
                }
            })
            .collect()
    }

    pub fn terminate(process: &Process) {
        // SAFETY: the process handle is live while `process` is held.
        if unsafe { TerminateProcess(process.handle.raw(), 1) } == 0 {
            crate::applog::warn(&format!(
                "installer: {} ({}) could not be ended: {}",
                process.image.display(),
                process.pid,
                std::io::Error::last_os_error()
            ));
        }
    }

    fn token_of(process: Handle, access: u32) -> Option<Owned> {
        let mut token = 0;
        // SAFETY: `process` is a live handle and `token` a valid out pointer.
        (unsafe { OpenProcessToken(process, access, &mut token) } != 0) // SAFETY: the token was opened here and is closed nowhere else.
            .then(|| unsafe { Owned::from_raw(token) })
    }

    fn sid_text(sid: *mut std::ffi::c_void) -> Option<String> {
        let mut text: *mut u16 = std::ptr::null_mut();
        // SAFETY: `sid` points to a valid SID; `text` is a valid out pointer.
        if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
            return None;
        }
        // SAFETY: `text` is the NUL-terminated string ConvertSidToStringSidW returned.
        let len = (0..).take_while(|&i| unsafe { *text.add(i) } != 0).count();
        // SAFETY: `text` holds `len` UTF-16 units before its NUL.
        let out = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) });
        // SAFETY: the pointer was allocated by the system with LocalAlloc and is freed once.
        unsafe { LocalFree(text.cast()) };
        Some(out)
    }

    /// The SID of the user a token runs as.
    fn user_of(token: Handle) -> Option<String> {
        let mut buffer = vec![0u64; 64];
        let mut needed = 0;
        // SAFETY: `buffer` is 8-byte aligned and its byte length is passed; `token` is live.
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_USER,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                &mut needed,
            )
        };
        // TOKEN_USER starts with its SID's pointer.
        // SAFETY: on success the buffer starts with TOKEN_USER, whose first field is the SID's
        // pointer; the u64 buffer is aligned for a pointer on every target.
        let sid = unsafe { buffer.as_ptr().cast::<*mut std::ffi::c_void>().read() };
        (ok != 0).then(|| sid_text(sid))?
    }

    fn elevated(token: Handle) -> bool {
        let mut value = 0u32;
        let mut needed = 0;
        // SAFETY: `value` is a 4-byte TOKEN_ELEVATION; `token` is live.
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_ELEVATION,
                (&mut value as *mut u32).cast(),
                4,
                &mut needed,
            )
        };
        ok != 0 && value != 0
    }

    /// Whether this process runs elevated (tests: an elevated administrator's new files are owned by
    /// the Administrators group, not the user).
    #[cfg(test)]
    pub fn process_elevated() -> bool {
        // SAFETY: returns a pseudo-handle; no preconditions.
        token_of(unsafe { GetCurrentProcess() }, TOKEN_QUERY).is_some_and(|t| elevated(t.raw()))
    }

    /// This process's user's SID.
    pub fn current_user() -> Option<String> {
        // SAFETY: returns a pseudo-handle; no preconditions.
        let token = token_of(unsafe { GetCurrentProcess() }, TOKEN_QUERY)?;
        user_of(token.raw())
    }

    /// How this process may start an app (`super::start_as`): its session, whether it runs as SYSTEM or
    /// elevated. Unknown counts as the strictest.
    pub fn start_as_now() -> StartAs {
        // SAFETY: no preconditions.
        let session = session_of(unsafe { GetCurrentProcessId() }).unwrap_or(0);
        // SAFETY: returns a pseudo-handle; no preconditions.
        let Some(token) = token_of(unsafe { GetCurrentProcess() }, TOKEN_QUERY) else {
            return StartAs::Skip;
        };
        let system = user_of(token.raw()).is_none_or(|u| u == SYSTEM_SID);
        super::start_as(session, system, elevated(token.raw()))
    }

    /// Whether the file at `path` is owned by this process's user.
    pub fn owned_by_user(path: &Path) -> bool {
        let name = wide(path.as_os_str());
        let mut owner: *mut std::ffi::c_void = std::ptr::null_mut();
        let mut descriptor: *mut std::ffi::c_void = std::ptr::null_mut();
        // SAFETY: `name` is NUL-terminated and every out pointer is valid or null as allowed.
        let status = unsafe {
            GetNamedSecurityInfoW(
                name.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut descriptor,
            )
        };
        if status != 0 {
            return false;
        }
        let owner = sid_text(owner);
        // SAFETY: the pointer was allocated by the system with LocalAlloc and is freed once.
        unsafe { LocalFree(descriptor) };
        owner.is_some() && owner == current_user()
    }

    /// The desktop shell's token, as a primary token to start a process with, when the shell runs in this
    /// session as this process's user: the user's own, unelevated token.
    fn shell_token() -> Option<Owned> {
        // SAFETY: no preconditions.
        let shell = unsafe { GetShellWindow() };
        if shell == 0 {
            return None;
        }
        let mut pid = 0;
        // SAFETY: `pid` is a valid out pointer; a stale window yields 0.
        unsafe { GetWindowThreadProcessId(shell, &mut pid) };
        // SAFETY: no preconditions.
        if pid == 0 || session_of(pid) != session_of(unsafe { GetCurrentProcessId() }) {
            return None;
        }
        // SAFETY: no pointer arguments; a null result is checked.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process == 0 {
            return None;
        }
        // SAFETY: the handle was opened here and is closed nowhere else.
        let process = unsafe { Owned::from_raw(process) };
        let token = token_of(process.raw(), TOKEN_DUPLICATE | TOKEN_QUERY)?;
        let user = user_of(token.raw())?;
        if Some(&user) != current_user().as_ref() || user == SYSTEM_SID || elevated(token.raw()) {
            return None;
        }
        let mut primary = 0;
        let access = TOKEN_QUERY
            | TOKEN_DUPLICATE
            | TOKEN_ASSIGN_PRIMARY
            | TOKEN_ADJUST_DEFAULT
            | TOKEN_ADJUST_SESSIONID;
        // SAFETY: `token` is live and `primary` a valid out pointer.
        let ok = unsafe {
            DuplicateTokenEx(
                token.raw(),
                access,
                std::ptr::null(),
                SECURITY_IMPERSONATION,
                TOKEN_PRIMARY,
                &mut primary,
            )
        };
        // SAFETY: the duplicated token is new here and closed nowhere else.
        (ok != 0).then(|| unsafe { Owned::from_raw(primary) })
    }

    fn home() -> Option<std::ffi::OsString> {
        std::env::var_os("USERPROFILE").filter(|h| Path::new(h).is_dir())
    }

    /// Starts `exe` with `args` on its own, in the user's home folder, and leaves it: as `how` says.
    pub fn start(exe: &Path, args: &[String], how: StartAs) {
        let started = match how {
            StartAs::Skip => {
                crate::applog::warn(&format!(
                    "installer: {} not started again: no user's desktop here (session 0)",
                    exe.display()
                ));
                return;
            }
            StartAs::Plain => {
                use std::os::windows::process::CommandExt;
                let mut command = std::process::Command::new(exe);
                command
                    .args(args)
                    .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
                if let Some(home) = home() {
                    command.current_dir(home);
                }
                command.spawn().map(|child| child.id())
            }
            StartAs::ShellToken => start_with_shell_token(exe, args),
        };
        match started {
            Ok(pid) => crate::applog::info(&format!(
                "installer: started {} again ({pid}{})",
                exe.display(),
                if how == StartAs::ShellToken {
                    ", as the desktop's user"
                } else {
                    ""
                }
            )),
            Err(e) => crate::applog::warn(&format!(
                "installer: {} could not be started again: {e}",
                exe.display()
            )),
        }
    }

    /// Starts `exe` with the desktop shell's token: never elevated, never SYSTEM.
    fn start_with_shell_token(exe: &Path, args: &[String]) -> std::io::Result<u32> {
        let token = shell_token().ok_or_else(|| {
            std::io::Error::other(
                "no desktop shell of this user in this session: not started elevated",
            )
        })?;
        let mut line = quote_arg(&exe.to_string_lossy());
        for arg in args {
            line.push(' ');
            line.push_str(&quote_arg(arg));
        }
        let mut line: Vec<u16> = line.encode_utf16().chain(Some(0)).collect();
        let app = wide(exe.as_os_str());
        let home = home().map(|h| wide(&h));
        let startup = StartupInfo {
            cb: std::mem::size_of::<StartupInfo>() as u32,
            reserved: std::ptr::null_mut(),
            desktop: std::ptr::null_mut(),
            title: std::ptr::null_mut(),
            x: 0,
            y: 0,
            x_size: 0,
            y_size: 0,
            x_chars: 0,
            y_chars: 0,
            fill: 0,
            flags: 0,
            show: 0,
            reserved2_len: 0,
            reserved2: std::ptr::null_mut(),
            stdin: 0,
            stdout: 0,
            stderr: 0,
        };
        let mut info = ProcessInformation::default();
        // SAFETY: the strings are NUL-terminated and live; `line` is mutable as the API requires.
        let ok = unsafe {
            CreateProcessWithTokenW(
                token.raw(),
                0,
                app.as_ptr(),
                line.as_mut_ptr(),
                TOKEN_START_FLAGS,
                std::ptr::null(),
                home.as_ref().map_or(std::ptr::null(), |h| h.as_ptr()),
                &startup,
                &mut info,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: CreateProcessWithTokenW succeeded, so both handles are ours, each closed once.
        unsafe {
            CloseHandle(info.thread);
            CloseHandle(info.process);
        }
        Ok(info.pid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An elevated installer starts Termpaper again with the desktop shell's token: with a flag
    /// CreateProcessWithTokenW does not take, every relaunch failed (os error 87).
    #[cfg(windows)]
    #[test]
    fn a_relaunch_as_the_user_uses_only_flags_create_process_with_token_takes() {
        assert_eq!(win::TOKEN_START_FLAGS & !win::TOKEN_ACCEPTED_FLAGS, 0);
    }

    /// Absolute folders in this host's own form (a Windows path is relative elsewhere).
    const APPS: &str = if cfg!(windows) {
        r"C:\Apps\Termpaper"
    } else {
        "/opt/Termpaper"
    };
    const A_DIR: &str = if cfg!(windows) { r"C:\A" } else { "/a" };
    const SCRATCH: &str = if cfg!(windows) {
        r"C:\scratch\p"
    } else {
        "/tmp/scratch/p"
    };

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
            parse(&os(&["termpaper", "--installer", "close", APPS])),
            Some(Ok((Action::Close, PathBuf::from(APPS))))
        );
        for (word, action) in [
            ("list", Action::List),
            ("kill", Action::Kill),
            ("relaunch", Action::Relaunch),
            ("forget", Action::Forget),
            ("path-add", Action::PathAdd),
            ("path-remove", Action::PathRemove),
        ] {
            assert_eq!(
                parse(&os(&["t", "--installer", word, A_DIR])),
                Some(Ok((action, PathBuf::from(A_DIR))))
            );
        }
        assert!(matches!(
            parse(&os(&["t", "--installer", "stop", A_DIR])),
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
            parse(&os(&["t", "--installer", "close", A_DIR, "more"])),
            Some(Err(_))
        ));
    }

    #[test]
    fn a_start_again_keeps_the_profile_and_the_focus_rule_and_nothing_else() {
        assert!(relaunch_args(None, false).is_empty());
        let args = relaunch_args(Some(Path::new(SCRATCH)), true);
        assert_eq!(args, ["--profile", SCRATCH, "--unfocused"]);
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
            Found::Skip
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
            Found::Skip
        );
        assert_eq!(
            judge(
                &record(r"C:\Apps\Termpaper\termpaper.exe", &["--shell", "x"], now),
                dir,
                now
            ),
            Found::Skip
        );
        assert_eq!(judge("not json", dir, now), Found::Skip);
        assert_eq!(record_pid("1234.json"), Some(1234));
        assert_eq!(record_pid(".json"), None);
        assert_eq!(record_pid("12x.json"), None);
        assert_eq!(record_pid("closed.json"), None);
        assert_eq!(
            record_path(Path::new(r"C:\T"), 7).file_name().unwrap(),
            "7.json"
        );
    }

    #[test]
    fn each_app_has_its_own_event() {
        assert_eq!(event_name(42), r"Local\Termpaper.UpdateQuit.42");
    }

    #[test]
    fn a_relaunch_takes_the_last_close_of_its_folder_once() {
        let records =
            std::env::temp_dir().join(format!("termpaper-installer-notes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&records);
        let a = Path::new(r"C:\Apps\Termpaper");
        let b = Path::new(r"C:\Apps\Other");
        note_closed(&records, a, &[1, 2], 5).unwrap();
        note_closed(&records, b, &[3], 6).unwrap();
        // A later close of the same folder replaces its note; the spelling of the folder does not matter.
        note_closed(&records, Path::new(r"c:\apps\termpaper\"), &[4], 7).unwrap();
        assert_eq!(
            take_closed(&records, a),
            Some(Closed {
                pids: vec![4],
                at: 7
            })
        );
        assert_eq!(take_closed(&records, a), None);
        assert_eq!(
            take_closed(&records, b),
            Some(Closed {
                pids: vec![3],
                at: 6
            })
        );
        // The last one taken, the note goes.
        assert!(!records.join(NOTE).exists());
        let _ = std::fs::remove_dir_all(&records);
    }

    #[test]
    fn an_app_is_never_started_in_session_0_nor_with_an_elevated_or_system_token() {
        assert_eq!(start_as(1, false, false), StartAs::Plain);
        assert_eq!(start_as(1, false, true), StartAs::ShellToken);
        assert_eq!(start_as(1, true, false), StartAs::ShellToken);
        assert_eq!(start_as(0, false, false), StartAs::Skip);
        assert_eq!(start_as(0, true, true), StartAs::Skip);
    }

    #[test]
    fn a_start_again_quotes_its_command_line_as_windows_splits_it() {
        assert_eq!(quote_arg("--unfocused"), "--unfocused");
        assert_eq!(
            quote_arg(r"C:\Program Files\Termpaper\termpaper.exe"),
            r#""C:\Program Files\Termpaper\termpaper.exe""#
        );
        assert_eq!(quote_arg(r"C:\a b\"), r#""C:\a b\\""#);
        assert_eq!(quote_arg(r#"a"b"#), r#""a\"b""#);
        assert_eq!(quote_arg(""), r#""""#);
    }

    #[cfg(windows)]
    #[test]
    fn a_record_counts_only_when_the_user_owns_its_file() {
        let user = win::current_user().unwrap();
        assert!(user.starts_with("S-1-5-"), "{user}");
        let file = std::env::temp_dir().join(format!(
            "termpaper-installer-owner-{}.json",
            std::process::id()
        ));
        std::fs::write(&file, "{}").unwrap();
        // Elevated (a CI runner), the new file is the Administrators group's: rightly not the user's.
        if !win::process_elevated() {
            assert!(win::owned_by_user(&file));
        }
        std::fs::remove_file(&file).unwrap();
        // A system file is TrustedInstaller's; a missing one is no one's.
        let system = std::path::PathBuf::from(std::env::var("SystemRoot").unwrap())
            .join(r"System32\kernel32.dll");
        assert!(!win::owned_by_user(&system));
        assert!(!win::owned_by_user(&file));
    }

    /// The decoys: a small program copied as termpaper.exe into `<tmp>\Termpaper` and `<tmp>\Termpaper2`,
    /// both running. `list` and `kill` of the first see and end only its own; the other runs on.
    #[cfg(windows)]
    #[test]
    fn list_and_kill_touch_only_the_folders_own_termpaper_exe() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let root =
            std::env::temp_dir().join(format!("termpaper-installer-decoys-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let ping = std::path::PathBuf::from(std::env::var("SystemRoot").unwrap())
            .join(r"System32\PING.EXE");
        let start = |dir: &str| {
            let dir = root.join(dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::copy(&ping, dir.join(BINARY)).unwrap();
            // Its uninstaller beside it, running too: never the app.
            std::fs::copy(&ping, dir.join("uninstall.exe")).unwrap();
            let spawn = |exe: &str| {
                std::process::Command::new(dir.join(exe))
                    .args(["-n", "60", "127.0.0.1"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdout(std::process::Stdio::null())
                    .spawn()
                    .unwrap()
            };
            (dir.clone(), spawn(BINARY), spawn("uninstall.exe"))
        };
        let (inside_dir, mut app, mut uninstaller) = start("Termpaper");
        let (other_dir, mut other, mut other_uninstaller) = start("Termpaper2");
        std::thread::sleep(Duration::from_millis(300));
        let apps = |dir: &Path| {
            win::scan(dir)
                .apps
                .iter()
                .map(|p| p.pid)
                .collect::<Vec<_>>()
        };
        assert_eq!(apps(&inside_dir), vec![app.id()]);
        assert_eq!(apps(&other_dir), vec![other.id()]);
        assert_eq!(act(Action::List, &inside_dir), 1);
        assert_eq!(act(Action::Kill, &inside_dir), 0);
        assert!(
            app.try_wait().unwrap().is_some(),
            "the folder's termpaper.exe ended"
        );
        assert!(
            uninstaller.try_wait().unwrap().is_none(),
            "its uninstaller runs on"
        );
        assert!(
            other.try_wait().unwrap().is_none(),
            "another folder's termpaper.exe runs on"
        );
        assert_eq!(act(Action::List, &inside_dir), 0);
        for child in [&mut uninstaller, &mut other, &mut other_uninstaller] {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The folder's termpaper.exe reached through a junction is it; a hard link to it from outside the folder
    /// is not (a hard link is the same file, but another path).
    #[cfg(windows)]
    #[test]
    fn a_hard_link_from_outside_the_folder_is_never_the_app() {
        let root =
            std::env::temp_dir().join(format!("termpaper-installer-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("Termpaper");
        std::fs::create_dir_all(&dir).unwrap();
        let app = dir.join(BINARY);
        std::fs::write(&app, b"not a program").unwrap();
        let app_final = win::final_path(&app);
        assert!(app_final.is_some());
        let outside = root.join("elsewhere");
        std::fs::create_dir_all(&outside).unwrap();
        let link = outside.join(BINARY);
        std::fs::hard_link(&app, &link).unwrap();
        assert!(!win::is_the_app(&dir, &link, app_final.as_deref()));
        // A junction to the folder: the same folder by another path.
        let junction = root.join("Junction");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&dir)
            .stdout(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        // Windows' redirection guard can refuse to follow a junction a user made ("an untrusted mount
        // point"); then there is no other path to the folder to test.
        let followed = made && std::fs::metadata(junction.join(BINARY)).is_ok();
        if made && !followed {
            std::fs::remove_dir(&junction).unwrap();
        }
        if followed {
            assert!(win::is_the_app(
                &dir,
                &junction.join(BINARY),
                app_final.as_deref()
            ));
            std::fs::remove_dir(&junction).unwrap();
        }
        assert!(win::is_the_app(&dir, &app, app_final.as_deref()));
        let _ = std::fs::remove_dir_all(&root);
    }
}
