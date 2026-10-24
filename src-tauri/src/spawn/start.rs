//! Starting the processes a caller leaves behind it: the app (`--spawn-server`, when none runs) and,
//! on Windows, the `-W` waiter. Each gets no handle of the caller's but what it needs (its stdio
//! goes nowhere), none of another terminal's variables or Termpaper's pane ones
//! (`termenv::not_inherited`), and, for the app, the user's home as its folder (never the caller's,
//! which it would keep from being unmounted).

use crate::spawn::termenv;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

/// The app a caller starts: its program, arguments, folder, and the variables it does not get.
#[derive(Debug, Clone, PartialEq)]
pub struct AppLaunch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: Option<PathBuf>,
    pub removed: Vec<OsString>,
}

/// The app this starts when none runs: opening only the window asked for (`--spawn-server`), in
/// the user's home, without the variables of `env` that are not inherited.
pub fn app_launch(
    exe: &Path,
    profile: Option<&Path>,
    home: Option<PathBuf>,
    env: impl Iterator<Item = OsString>,
) -> AppLaunch {
    let mut args = vec![OsString::from("--spawn-server")];
    if let Some(p) = profile {
        args.push("--profile".into());
        args.push(p.as_os_str().to_owned());
    }
    AppLaunch {
        program: exe.to_path_buf(),
        args,
        cwd: home.filter(|h| h.is_absolute()),
        removed: env
            .filter(|k| termenv::not_inherited(&k.to_string_lossy()))
            .collect(),
    }
}

/// The user's home folder.
pub fn home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from)
}

/// A process this started: whether it has exited, and stopping it.
pub struct Started(Inner);

#[cfg(unix)]
type Inner = std::process::Child;
#[cfg(windows)]
type Inner = windows::Process;

impl Started {
    pub fn exited(&mut self) -> bool {
        #[cfg(unix)]
        return matches!(self.0.try_wait(), Ok(Some(_)));
        #[cfg(windows)]
        return self.0.exited();
    }

    pub fn kill(&mut self) {
        #[cfg(unix)]
        {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
        #[cfg(windows)]
        self.0.kill();
    }
}

/// Starts the app, detached: a session of its own off this terminal (Unix), no console (Windows).
#[cfg(unix)]
pub fn start_app(app: &AppLaunch) -> io::Result<Started> {
    use std::os::unix::process::CommandExt;
    let mut cmd = std::process::Command::new(&app.program);
    cmd.args(&app.args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    for k in &app.removed {
        cmd.env_remove(k);
    }
    if let Some(dir) = &app.cwd {
        cmd.current_dir(dir);
    }
    let limit = descriptor_limit();
    unsafe {
        cmd.pre_exec(move || {
            libc::setsid();
            // None of the caller's other descriptors (a make jobserver, a harness's pipe): they
            // close at the exec. Only async-signal-safe calls here.
            for fd in 3..limit {
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            }
            Ok(())
        });
    }
    cmd.spawn().map(Started)
}

/// How many descriptors to go through (the soft limit, at most 65536).
#[cfg(unix)]
pub fn descriptor_limit() -> libc::c_int {
    let mut limit: libc::rlimit = unsafe { std::mem::zeroed() };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return 1024;
    }
    limit.rlim_cur.min(65536) as libc::c_int
}

/// Closes every descriptor above 2 but `keep` (the `-W` waiter, a fork of the caller, keeps only
/// its connection).
#[cfg(unix)]
pub fn close_others(keep: libc::c_int) {
    for fd in 3..descriptor_limit() {
        if fd != keep {
            unsafe { libc::close(fd) };
        }
    }
}

#[cfg(windows)]
pub use windows::{quote_arg, start_app, start_waiter};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::ffi::OsStrExt;

    type Handle = isize;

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
        show_window: u16,
        reserved2_size: u16,
        reserved2: *mut u8,
        std_input: Handle,
        std_output: Handle,
        std_error: Handle,
    }

    #[repr(C)]
    struct StartupInfoEx {
        info: StartupInfo,
        attributes: *mut std::ffi::c_void,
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
        fn CreateProcessW(
            application: *const u16,
            command_line: *mut u16,
            process_attributes: *const std::ffi::c_void,
            thread_attributes: *const std::ffi::c_void,
            inherit: i32,
            flags: u32,
            environment: *const std::ffi::c_void,
            cwd: *const u16,
            startup: *const StartupInfo,
            info: *mut ProcessInformation,
        ) -> i32;
        fn InitializeProcThreadAttributeList(
            list: *mut std::ffi::c_void,
            count: u32,
            flags: u32,
            size: *mut usize,
        ) -> i32;
        fn UpdateProcThreadAttribute(
            list: *mut std::ffi::c_void,
            flags: u32,
            attribute: usize,
            value: *const std::ffi::c_void,
            size: usize,
            previous: *mut std::ffi::c_void,
            returned: *mut usize,
        ) -> i32;
        fn DeleteProcThreadAttributeList(list: *mut std::ffi::c_void);
        fn SetHandleInformation(handle: Handle, mask: u32, flags: u32) -> i32;
        fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
        fn TerminateProcess(handle: Handle, code: u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
    const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
    const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
    const HANDLE_FLAG_INHERIT: u32 = 1;

    pub struct Process(Handle);

    impl Process {
        pub fn exited(&self) -> bool {
            unsafe { WaitForSingleObject(self.0, 0) == 0 }
        }
        pub fn kill(&self) {
            unsafe { TerminateProcess(self.0, 1) };
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// `arg` as the C runtime's argument parsing reads it back as one argument.
    pub fn quote_arg(arg: &std::ffi::OsStr) -> Vec<u16> {
        let units: Vec<u16> = arg.encode_wide().collect();
        let special = |c: u16| c == b' ' as u16 || c == b'\t' as u16 || c == b'"' as u16;
        if !units.is_empty() && !units.iter().any(|&c| special(c)) {
            return units;
        }
        let mut out = vec![b'"' as u16];
        let mut backslashes = 0;
        for &c in &units {
            if c == b'\\' as u16 {
                backslashes += 1;
                continue;
            }
            let n = if c == b'"' as u16 {
                backslashes * 2 + 1
            } else {
                backslashes
            };
            out.extend(std::iter::repeat_n(b'\\' as u16, n));
            backslashes = 0;
            out.push(c);
        }
        out.extend(std::iter::repeat_n(b'\\' as u16, backslashes * 2));
        out.push(b'"' as u16);
        out
    }

    fn command_line(program: &Path, args: &[OsString]) -> Vec<u16> {
        let mut line = quote_arg(program.as_os_str());
        for a in args {
            line.push(b' ' as u16);
            line.extend(quote_arg(a));
        }
        line.push(0);
        line
    }

    /// This process's environment less `removed`, as CreateProcessW takes one.
    fn environment(removed: &[OsString]) -> Vec<u16> {
        let gone = |k: &OsString| removed.iter().any(|r| r.eq_ignore_ascii_case(k));
        let mut block = Vec::new();
        for (k, v) in std::env::vars_os() {
            if gone(&k) {
                continue;
            }
            block.extend(k.encode_wide());
            block.push(b'=' as u16);
            block.extend(v.encode_wide());
            block.push(0);
        }
        block.push(0);
        block
    }

    fn wide(p: &Path) -> Vec<u16> {
        p.as_os_str().encode_wide().chain([0]).collect()
    }

    /// Starts `program` detached, inheriting the handles of `inherit` only (none at all when
    /// empty), its stdio none.
    fn start(
        program: &Path,
        args: &[OsString],
        cwd: Option<&Path>,
        removed: &[OsString],
        inherit: &[Handle],
    ) -> io::Result<Process> {
        let mut line = command_line(program, args);
        let env = environment(removed);
        let cwd = cwd.map(wide);
        let mut info = StartupInfoEx {
            info: unsafe { std::mem::zeroed() },
            attributes: std::ptr::null_mut(),
        };
        info.info.cb = std::mem::size_of::<StartupInfoEx>() as u32;
        // Null stdio: never the caller's pipes.
        info.info.flags = STARTF_USESTDHANDLES;
        let mut list = Vec::<u8>::new();
        if !inherit.is_empty() {
            let mut size = 0usize;
            unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size) };
            list = vec![0u8; size];
            if unsafe {
                InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), 1, 0, &mut size)
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            info.attributes = list.as_mut_ptr().cast();
            if unsafe {
                UpdateProcThreadAttribute(
                    info.attributes,
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                    inherit.as_ptr().cast(),
                    std::mem::size_of_val(inherit),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            } == 0
            {
                let e = io::Error::last_os_error();
                unsafe { DeleteProcThreadAttributeList(info.attributes) };
                return Err(e);
            }
        }
        let mut process = ProcessInformation::default();
        let flags = DETACHED_PROCESS
            | CREATE_NEW_PROCESS_GROUP
            | CREATE_UNICODE_ENVIRONMENT
            | if inherit.is_empty() {
                0
            } else {
                EXTENDED_STARTUPINFO_PRESENT
            };
        let ok = unsafe {
            CreateProcessW(
                std::ptr::null(),
                line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                i32::from(!inherit.is_empty()),
                flags,
                env.as_ptr().cast(),
                cwd.as_ref().map_or(std::ptr::null(), |c| c.as_ptr()),
                &info.info,
                &mut process,
            )
        };
        let error = io::Error::last_os_error();
        if !list.is_empty() {
            unsafe { DeleteProcThreadAttributeList(info.attributes) };
        }
        if ok == 0 {
            return Err(error);
        }
        unsafe { CloseHandle(process.thread) };
        Ok(Process(process.process))
    }

    pub fn start_app(app: &AppLaunch) -> io::Result<Started> {
        start(
            &app.program,
            &app.args,
            app.cwd.as_deref(),
            &app.removed,
            &[],
        )
        .map(Started)
    }

    /// Starts the `-W` waiter (`exe --spawn-waiter <handle>`), inheriting `pipe` and nothing else.
    pub fn start_waiter(exe: &Path, pipe: Handle) -> io::Result<()> {
        if unsafe { SetHandleInformation(pipe, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let args = [
            OsString::from("--spawn-waiter"),
            OsString::from(pipe.to_string()),
        ];
        let removed: Vec<OsString> = std::env::vars_os()
            .map(|(k, _)| k)
            .filter(|k| termenv::not_inherited(&k.to_string_lossy()))
            .collect();
        let started = start(exe, &args, super::home().as_deref(), &removed, &[pipe]);
        unsafe { SetHandleInformation(pipe, HANDLE_FLAG_INHERIT, 0) };
        started.map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_started_app_opens_only_the_window_asked_for_in_the_users_home() {
        let env = ["PATH", "TERM", "TMUX", "TERMPAPER_PANE_ID", "HOME"].map(OsString::from);
        let app = app_launch(
            Path::new("/opt/termpaper"),
            Some(Path::new("/p")),
            Some(PathBuf::from(if cfg!(windows) {
                r"C:\Users\u"
            } else {
                "/home/u"
            })),
            env.into_iter(),
        );
        assert_eq!(
            app.args,
            ["--spawn-server", "--profile", "/p"].map(OsString::from)
        );
        assert_eq!(
            app.removed,
            ["TERM", "TMUX", "TERMPAPER_PANE_ID"].map(OsString::from)
        );
        assert!(app.cwd.is_some());
        let plain = app_launch(
            Path::new("/opt/termpaper"),
            None,
            Some("relative".into()),
            std::iter::empty(),
        );
        assert_eq!(plain.args.len(), 1);
        assert_eq!(plain.cwd, None, "a relative home is none");
    }

    #[test]
    #[cfg(windows)]
    fn arguments_are_quoted_as_the_c_runtime_reads_them() {
        let q = |s: &str| String::from_utf16(&quote_arg(std::ffi::OsStr::new(s))).unwrap();
        assert_eq!(q("plain"), "plain");
        assert_eq!(q(r"C:\a b\"), r#""C:\a b\\""#);
        assert_eq!(q(r#"say "hi""#), r#""say \"hi\"""#);
        assert_eq!(q(""), r#""""#);
    }

    #[test]
    #[cfg(unix)]
    fn there_is_a_descriptor_limit() {
        assert!(descriptor_limit() >= 3);
    }
}
