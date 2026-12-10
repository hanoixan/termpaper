//! The caller's shell: the process that ran `termpaper -w`/`-W`, when it is a shell (Linux
//! `/proc/<ppid>/exe`, macOS `proc_pidpath`, Windows the Toolhelp snapshot's parent); else, off
//! Windows, `$SHELL`; else None (the app's default shell).

/// The shells a caller's parent process is taken for. sh and dash are not: they run scripts (a
/// wrapper script's among them), where `$SHELL` says better what the user's shell is.
const SHELLS: &[&str] = &[
    "bash",
    "zsh",
    "fish",
    "ksh",
    "mksh",
    "oksh",
    "yash",
    "tcsh",
    "csh",
    "nu",
    "elvish",
    "xonsh",
    "pwsh",
    "powershell",
    "cmd",
];

/// Whether `path` is a shell a caller runs `termpaper` from (`SHELLS`). Not Windows' own bash.exe
/// (System32's, the WSL launcher), whose bash runs in WSL, far from the caller's folder.
pub fn is_shell(path: &str) -> bool {
    let lower = path.to_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or(&lower);
    let name = name.strip_suffix(".exe").unwrap_or(name);
    if name == "bash"
        && (lower.contains(r"\windows\system32\") || lower.contains(r"\windows\sysnative\"))
    {
        return false;
    }
    SHELLS.contains(&name)
}

/// The caller's shell, from its parent process's executable and its `SHELL` variable.
pub fn choose(parent: Option<String>, shell_var: Option<String>) -> Option<String> {
    parent
        .filter(|p| is_shell(p))
        .or_else(|| shell_var.filter(|s| !s.is_empty() && !cfg!(windows)))
}

/// The caller's shell, as `choose` finds it for this process.
pub fn caller_shell() -> Option<String> {
    choose(parent_exe(), std::env::var("SHELL").ok())
}

/// This process's parent's executable.
#[cfg(target_os = "linux")]
pub fn parent_exe() -> Option<String> {
    let ppid = std::os::unix::process::parent_id();
    std::fs::read_link(format!("/proc/{ppid}/exe"))
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

#[cfg(target_os = "macos")]
pub fn parent_exe() -> Option<String> {
    let ppid = std::os::unix::process::parent_id();
    let mut buf = vec![0u8; 4096];
    // SAFETY: `buf` is writable for the length passed.
    let n = unsafe {
        libc::proc_pidpath(
            ppid as libc::c_int,
            buf.as_mut_ptr().cast(),
            buf.len() as u32,
        )
    };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    String::from_utf8(buf).ok()
}

#[cfg(windows)]
pub fn parent_exe() -> Option<String> {
    windows::parent_exe()
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub fn parent_exe() -> Option<String> {
    None
}

#[cfg(windows)]
mod windows {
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

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FileTime {
        low: u32,
        high: u32,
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
        fn GetProcessTimes(
            process: Handle,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn GetCurrentProcess() -> Handle;
        fn GetCurrentProcessId() -> u32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    fn created(process: Handle) -> Option<u64> {
        let (mut c, mut e, mut k, mut u) = Default::default();
        // SAFETY: `process` is open for the call; the four out-pointers are live FILETIMEs.
        if unsafe { GetProcessTimes(process, &mut c, &mut e, &mut k, &mut u) } == 0 {
            return None;
        }
        let c: FileTime = c;
        Some((u64::from(c.high) << 32) | u64::from(c.low))
    }

    fn parent_pid() -> Option<u32> {
        // SAFETY: the snapshot is checked, walked with a live entry whose size field is set, and closed once.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == -1 {
            return None;
        }
        let me = unsafe { GetCurrentProcessId() };
        let mut entry: ProcessEntry = unsafe { std::mem::zeroed() };
        entry.size = std::mem::size_of::<ProcessEntry>() as u32;
        let mut found = None;
        let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
        while more {
            if entry.pid == me {
                found = Some(entry.parent);
                break;
            }
            more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
        }
        unsafe { CloseHandle(snapshot) };
        found
    }

    pub fn parent_exe() -> Option<String> {
        let ppid = parent_pid()?;
        // SAFETY: the handle is checked and closed once below; `name` is writable for `size` units, and `size` comes back as the length written.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, ppid) };
        if process == 0 {
            return None;
        }
        // A parent that has gone may have had its id reused: a process younger than this one is not it.
        let ours = created(unsafe { GetCurrentProcess() });
        let theirs = created(process);
        let mut name = vec![0u16; 1024];
        let mut size = name.len() as u32;
        let ok =
            unsafe { QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size) } != 0;
        unsafe { CloseHandle(process) };
        match (ours, theirs) {
            (Some(o), Some(t)) if t <= o => {}
            _ => return None,
        }
        ok.then(|| String::from_utf16_lossy(&name[..size as usize]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shells_are_known_by_name_in_either_form() {
        for shell in [
            "/bin/bash",
            "/usr/bin/zsh",
            "/opt/homebrew/bin/fish",
            r"C:\Windows\System32\cmd.exe",
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            r"C:\Program Files\Git\usr\bin\bash.exe",
        ] {
            assert!(is_shell(shell), "{shell}");
        }
    }

    #[test]
    fn scripts_and_other_programs_are_not_shells() {
        for program in [
            "/bin/sh",
            "/usr/bin/dash",
            "/usr/bin/sudo",
            "/usr/bin/env",
            "/usr/bin/python3",
            r"C:\Windows\explorer.exe",
            r"C:\Windows\System32\bash.exe",
            "",
        ] {
            assert!(!is_shell(program), "{program}");
        }
    }

    #[test]
    fn the_parent_shell_comes_first_then_the_shell_variable() {
        let some = |s: &str| Some(s.to_string());
        assert_eq!(
            choose(some("/bin/zsh"), some("/bin/bash")),
            some("/bin/zsh")
        );
        let fallback = if cfg!(windows) {
            None
        } else {
            some("/bin/bash")
        };
        assert_eq!(choose(some("/usr/bin/sudo"), some("/bin/bash")), fallback);
        assert_eq!(choose(None, some("/bin/bash")), fallback);
        assert_eq!(choose(None, some("")), None);
        assert_eq!(choose(None, None), None);
    }

    #[test]
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    fn this_process_has_a_parent_to_name() {
        // The test runner's parent (cargo): not a shell, but a path.
        let parent = parent_exe().expect("a parent executable");
        assert!(std::path::Path::new(&parent).is_absolute(), "{parent}");
    }
}
