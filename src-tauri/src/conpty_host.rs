//! Which console host a pane's pty runs under, for the log.
//!
//! Termpaper ships Microsoft's ConPTY (`conpty.dll` + `OpenConsole.exe`, see
//! `src-tauri/conpty/README.md`) next to the exe. portable-pty prefers that
//! `conpty.dll` to the kernel32 functions, and `conpty.dll` starts
//! `OpenConsole.exe` from its own folder. Either file missing means a silent
//! fallback to the inbox ConPTY, whose host is `conhost.exe` and which
//! repaints on resize and reorders OSC sequences; logging the host makes that
//! fallback visible.

#[cfg(any(windows, test))]
use std::path::Path;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostProcess {
    pub pid: u32,
    /// Executable file name, as the process snapshot reports it.
    pub name: String,
    /// Full image path, when the process could be queried.
    pub path: Option<PathBuf>,
}

/// True for the executable names a pseudoconsole host runs as.
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub fn is_console_host(name: &str) -> bool {
    name.eq_ignore_ascii_case("OpenConsole.exe") || name.eq_ignore_ascii_case("conhost.exe")
}

/// The host in `after` that was not running in `before`: the one a spawn
/// between the two snapshots created (with no other spawn under way).
#[cfg(test)]
pub fn new_host(before: &[HostProcess], after: Vec<HostProcess>) -> Option<HostProcess> {
    after
        .into_iter()
        .find(|h| !before.iter().any(|b| b.pid == h.pid))
}

/// The console hosts running as of the last `with_new_host`: the next one's
/// new host is the one not among them. The lock is what keeps spawns from
/// taking each other's host.
static KNOWN_HOSTS: std::sync::Mutex<Option<Vec<u32>>> = std::sync::Mutex::new(None);

/// Runs `open` (which creates one pseudo console, starting its host) and
/// finds the host it started. Pseudo consoles are created one at a time
/// here, so spawns on several threads at once each find their own; the rest
/// of a spawn (the shell) runs outside.
pub fn with_new_host<T>(open: impl FnOnce() -> T) -> (T, Option<HostProcess>) {
    let mut known = KNOWN_HOSTS.lock().unwrap_or_else(crate::applog::recovered);
    let before = known
        .take()
        .unwrap_or_else(|| child_hosts().into_iter().map(|h| h.pid).collect());
    let out = open();
    let after = child_hosts();
    *known = Some(after.iter().map(|h| h.pid).collect());
    (out, after.into_iter().find(|h| !before.contains(&h.pid)))
}

/// A program run to its end, its output read (as `Command::output`), started while no pseudo console is
/// being made: Windows' ConPTY makes its host's pipe handles inheritable while it starts the host, and a
/// process std starts then (std always inherits) took them. A `wsl.exe` run by a test so kept a test pane's
/// host alive, with no parent and no children, for days after the tests (an `OpenConsole.exe` from
/// target\debug, found 2026-11-15). The wait for its end is outside the lock.
#[cfg(test)]
pub fn output_apart(cmd: &mut std::process::Command) -> std::io::Result<std::process::Output> {
    use std::process::Stdio;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let child = {
        let _known = KNOWN_HOSTS.lock().unwrap_or_else(crate::applog::recovered);
        cmd.spawn()?
    };
    child.wait_with_output()
}

/// Startup line: whether the bundled ConPTY files sit beside the exe (logged on Windows only).
#[cfg(any(windows, test))]
pub fn startup_report(exe_dir: &Path) -> String {
    let dll = exe_dir.join("conpty.dll");
    let host = exe_dir.join("OpenConsole.exe");
    match (dll.is_file(), host.is_file()) {
        (true, true) => format!(
            "ConPTY: bundled conpty.dll and OpenConsole.exe found in {}",
            exe_dir.display()
        ),
        (true, false) => format!(
            "ConPTY: conpty.dll found in {} but OpenConsole.exe is missing; panes will fall back to the inbox conhost",
            exe_dir.display()
        ),
        (false, _) => format!(
            "ConPTY: conpty.dll not found in {}; panes will use the inbox ConPTY (conhost)",
            exe_dir.display()
        ),
    }
}

/// Per-pane line naming the console host and where conpty.dll came from (logged on Windows only).
#[cfg(any(windows, test))]
pub fn pane_report(session_id: &str, host: Option<&HostProcess>, dll: Option<&Path>) -> String {
    let dll = match dll {
        Some(path) => format!("conpty.dll loaded from {}", path.display()),
        None => "conpty.dll not loaded (kernel32 ConPTY)".to_string(),
    };
    match host {
        Some(h) => {
            let path = h
                .path
                .as_ref()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| "path unknown".into());
            let kind = if h.name.eq_ignore_ascii_case("OpenConsole.exe") {
                "bundled ConPTY"
            } else {
                "inbox ConPTY, not the bundled one"
            };
            format!(
                "pane {session_id}: console host {} pid {} ({path}), {kind}; {dll}",
                h.name, h.pid
            )
        }
        None => format!("pane {session_id}: console host not found; {dll}"),
    }
}

#[cfg(windows)]
mod sys {
    use super::HostProcess;
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::PathBuf;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct PROCESSENTRY32W {
        dwSize: u32,
        cntUsage: u32,
        th32ProcessID: u32,
        th32DefaultHeapID: usize,
        th32ModuleID: u32,
        cntThreads: u32,
        th32ParentProcessID: u32,
        pcPriClassBase: i32,
        dwFlags: u32,
        szExeFile: [u16; 260],
    }

    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const INVALID_HANDLE_VALUE: isize = -1;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        fn Process32FirstW(snapshot: isize, entry: *mut PROCESSENTRY32W) -> i32;
        fn Process32NextW(snapshot: isize, entry: *mut PROCESSENTRY32W) -> i32;
        fn CloseHandle(handle: isize) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn QueryFullProcessImageNameW(
            process: isize,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn GetModuleHandleW(name: *const u16) -> isize;
        fn GetModuleFileNameW(module: isize, name: *mut u16, size: u32) -> u32;
        fn SetDllDirectoryW(path: *const u16) -> i32;
    }

    /// Takes the current directory out of the DLL search order. portable-pty
    /// loads `conpty.dll` by bare name: if the bundled one is missing, the
    /// search must not reach whatever directory Termpaper was started in.
    /// Call before any pty is created.
    pub fn harden_dll_search() -> Result<(), super::DllSearchError> {
        let empty: [u16; 1] = [0];
        // An empty string (not null, which restores the default) removes it.
        if unsafe { SetDllDirectoryW(empty.as_ptr()) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    fn wide_to_string(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    fn image_path(pid: u32) -> Option<PathBuf> {
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process == 0 {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(process);
            (ok != 0).then(|| PathBuf::from(OsString::from_wide(&buf[..size as usize])))
        }
    }

    /// Console hosts whose parent is this process.
    pub fn child_hosts() -> Vec<HostProcess> {
        let me = std::process::id();
        let mut hosts = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return hosts;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                let name = wide_to_string(&entry.szExeFile);
                if entry.th32ParentProcessID == me && super::is_console_host(&name) {
                    hosts.push(HostProcess {
                        pid: entry.th32ProcessID,
                        path: image_path(entry.th32ProcessID),
                        name,
                    });
                }
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
        hosts
    }

    /// Every process now: its pid, its parent's and its image's name.
    pub fn processes() -> Vec<(u32, u32, String)> {
        let mut all = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return all;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                all.push((
                    entry.th32ProcessID,
                    entry.th32ParentProcessID,
                    wide_to_string(&entry.szExeFile),
                ));
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
        all
    }

    /// Where the loaded `conpty.dll` came from, or None if none is loaded.
    pub fn loaded_conpty_dll() -> Option<PathBuf> {
        let name: Vec<u16> = std::ffi::OsStr::new("conpty.dll")
            .encode_wide()
            .chain([0])
            .collect();
        unsafe {
            let module = GetModuleHandleW(name.as_ptr());
            if module == 0 {
                return None;
            }
            let mut buf = [0u16; 1024];
            let len = GetModuleFileNameW(module, buf.as_mut_ptr(), buf.len() as u32);
            (len > 0).then(|| PathBuf::from(OsString::from_wide(&buf[..len as usize])))
        }
    }
}

#[cfg(windows)]
pub use sys::{child_hosts, harden_dll_search, loaded_conpty_dll, processes};

/// The current directory could not be taken out of the DLL search order.
#[derive(Debug, thiserror::Error)]
#[error("SetDllDirectoryW failed: {0}")]
pub struct DllSearchError(#[from] std::io::Error);

/// Takes the current directory out of the DLL search order (a no-op off Windows).
#[cfg(not(windows))]
pub fn harden_dll_search() -> Result<(), DllSearchError> {
    Ok(())
}

#[cfg(not(windows))]
pub fn child_hosts() -> Vec<HostProcess> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(pid: u32, name: &str) -> HostProcess {
        HostProcess {
            pid,
            name: name.into(),
            path: None,
        }
    }

    #[test]
    fn recognises_both_hosts() {
        assert!(is_console_host("OpenConsole.exe"));
        assert!(is_console_host("openconsole.EXE"));
        assert!(is_console_host("conhost.exe"));
        assert!(!is_console_host("cmd.exe"));
    }

    #[test]
    fn new_host_is_the_one_not_running_before() {
        let before = vec![host(10, "OpenConsole.exe")];
        let after = vec![host(10, "OpenConsole.exe"), host(20, "OpenConsole.exe")];
        assert_eq!(new_host(&before, after), Some(host(20, "OpenConsole.exe")));
        assert_eq!(new_host(&before, vec![host(10, "OpenConsole.exe")]), None);
    }

    #[test]
    fn startup_report_says_which_files_are_beside_the_exe() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-conpty-host-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(startup_report(&dir).contains("conpty.dll not found"));
        std::fs::write(dir.join("conpty.dll"), b"").unwrap();
        assert!(startup_report(&dir).contains("OpenConsole.exe is missing"));
        std::fs::write(dir.join("OpenConsole.exe"), b"").unwrap();
        assert!(startup_report(&dir).contains("bundled conpty.dll and OpenConsole.exe found"));
        let _ = std::fs::remove_file(dir.join("conpty.dll"));
        let _ = std::fs::remove_file(dir.join("OpenConsole.exe"));
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn pane_report_flags_the_inbox_host() {
        let open = HostProcess {
            pid: 7,
            name: "OpenConsole.exe".into(),
            path: Some("C:\\T\\OpenConsole.exe".into()),
        };
        let line = pane_report("s1", Some(&open), Some(Path::new("C:\\T\\conpty.dll")));
        assert!(line.contains("OpenConsole.exe pid 7"), "{line}");
        assert!(line.contains("bundled ConPTY"), "{line}");
        assert!(
            line.contains("conpty.dll loaded from C:\\T\\conpty.dll"),
            "{line}"
        );

        let line = pane_report("s2", Some(&host(8, "conhost.exe")), None);
        assert!(line.contains("inbox ConPTY, not the bundled one"), "{line}");
        assert!(line.contains("conpty.dll not loaded"), "{line}");

        assert!(pane_report("s3", None, None).contains("console host not found"));
    }

    /// A real spawn shows up as a console host child of this process.
    #[cfg(windows)]
    #[test]
    fn a_spawned_shell_has_a_console_host_child() {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let before = child_hosts();
        let (session, _reader) =
            crate::pty::spawn_shell("cmd.exe", 24, 80, None, &[], None).expect("spawn");
        let found = new_host(&before, child_hosts());
        session.killer.kill();
        let found = found.expect("no new console host child after spawn");
        assert!(is_console_host(&found.name));
        assert!(found.path.is_some(), "image path of {found:?}");
    }
}
