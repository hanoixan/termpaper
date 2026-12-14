//! Starting the processes a caller leaves behind it: the app (`--spawn-server`, when none runs) and,
//! on Windows, the `-W` waiter. Each gets no handle of the caller's but what it needs (its stdio
//! goes nowhere), none of another terminal's variables or Termpaper's pane ones
//! (`termenv::not_inherited`), and, for the app, the user's home as its folder (never the caller's,
//! which it would keep from being unmounted).
//!
//! The app gets the environment a normal launch would have given it, as far as the platform allows,
//! not the caller's (whose environment only the request's pane gets, from the request): on macOS it
//! is started through LaunchServices (`open -a` on its bundle), as the Dock starts it; on Windows
//! with the user's default environment (`CreateEnvironmentBlock`); on Linux with the systemd user
//! manager's (`systemctl --user show-environment`), plus the caller's display and session
//! variables it lacks. Linux without a systemd user manager has no such environment to ask for:
//! the app then keeps the caller's, less `termenv::not_inherited`.

use crate::spawn::termenv;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

/// An environment: names and values, in order.
pub type Env = Vec<(OsString, OsString)>;

/// The app a caller starts: its program, arguments, folder and whole environment, or the bundle
/// LaunchServices starts (macOS), which then gives it the login environment itself.
#[derive(Debug, Clone, PartialEq)]
pub struct AppLaunch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: Option<PathBuf>,
    pub env: Env,
    pub bundle: Option<PathBuf>,
}

/// Variables the started app takes from the caller whatever its environment: where the caller
/// looks for the app's channel (so both find the same one).
const CHANNEL_VARIABLES: &[&str] = &["HOME", "XDG_RUNTIME_DIR", "TERMPAPER_RUNTIME_DIR"];

/// Variables a GUI app needs on Linux that a systemd user environment may lack: taken from the
/// caller when it does.
const DISPLAY_VARIABLES: &[&str] = &[
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_SESSION_TYPE",
    "XDG_CURRENT_DESKTOP",
    "WSL_DISTRO_NAME",
    "WSL_INTEROP",
    "WSLENV",
    "PULSE_SERVER",
    "USER",
    "LOGNAME",
];

/// The started app's environment: `session` (a normal launch's) when there is one, with the
/// caller's channel variables and the display ones it lacks; else the caller's. Never another
/// terminal's variables or Termpaper's pane ones.
pub fn app_environment(caller: Env, session: Option<Env>) -> Env {
    let same = |a: &OsString, b: &str| {
        if cfg!(windows) {
            a.to_string_lossy().eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };
    let of = |env: &Env, name: &str| env.iter().find(|(k, _)| same(k, name)).cloned();
    let mut env = match session {
        None => caller.clone(),
        Some(mut base) => {
            for name in CHANNEL_VARIABLES {
                base.retain(|(k, _)| !same(k, name));
                base.extend(of(&caller, name));
            }
            for name in DISPLAY_VARIABLES {
                if of(&base, name).is_none() {
                    base.extend(of(&caller, name));
                }
            }
            // A test's knobs reach the app it starts whatever the session's environment (debug
            // builds only: `detach::TEST_FORBID_GUI` and the rest).
            #[cfg(debug_assertions)]
            for (k, v) in &caller {
                if k.to_string_lossy().starts_with("TERMPAPER_TEST_") {
                    base.retain(|(b, _)| b != k);
                    base.push((k.clone(), v.clone()));
                }
            }
            base
        }
    };
    env.retain(|(k, _)| !termenv::not_inherited(&k.to_string_lossy()));
    env
}

/// The app this starts when none runs: opening only the window asked for (`--spawn-server`), in
/// the user's home, with `env` (`app_environment`); on macOS through its bundle, if it has one.
pub fn app_launch(
    exe: &Path,
    profile: Option<&Path>,
    home: Option<PathBuf>,
    env: Env,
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
        env,
        bundle: if cfg!(target_os = "macos") {
            bundle_of(exe)
        } else {
            None
        },
    }
}

/// This program's real path: links followed (a `termpaper` in `PATH` linked to the one in a
/// bundle is that one, so `bundle_of` finds the bundle).
pub fn own_exe() -> io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    Ok(std::fs::canonicalize(&exe).unwrap_or(exe))
}

/// The program that starts the app when none runs: this one, or in an AppImage's run the AppImage file
/// (`updates::program_of`). Its own program is in a mount made for this run alone, which goes when this
/// process ends, and runs only with the environment the AppImage's start scripts give it.
pub fn app_program() -> io::Result<PathBuf> {
    Ok(crate::updates::program_of(
        &own_exe()?,
        crate::updates::appimage().as_deref(),
    ))
}

/// The caller's `env` without what an AppImage's run put in it (`appimage::changes`: the mount's folders
/// in the lists, its own variables), as a launcher would start the app; unchanged outside an AppImage's run.
pub fn without_appimage(mut env: Env) -> Env {
    for (name, value) in crate::appimage::changes() {
        env.retain(|(k, _)| k != name.as_str());
        if let Some(value) = value {
            env.push((OsString::from(name), OsString::from(value)));
        }
    }
    env
}

/// The `.app` bundle `exe` runs from (`X.app/Contents/MacOS/x`), if any.
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let ok = macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension()? == "app";
    ok.then(|| bundle.to_path_buf())
}

/// The environment a normal launch of the app would have had, where the platform tells (see the
/// module's comment); None where it does not (macOS: LaunchServices gives it).
pub fn session_environment() -> Option<Env> {
    #[cfg(windows)]
    return windows::default_environment();
    #[cfg(target_os = "linux")]
    return systemd_environment();
    #[cfg(not(any(windows, target_os = "linux")))]
    return None;
}

/// The systemd user manager's environment (`systemctl --user show-environment`), if there is one.
#[cfg(target_os = "linux")]
fn systemd_environment() -> Option<Env> {
    let out = std::process::Command::new("systemctl")
        .args(["--user", "show-environment"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let env = parse_systemd_environment(&String::from_utf8_lossy(&out.stdout));
    (!env.is_empty()).then_some(env)
}

/// `systemctl show-environment`'s lines (`NAME=value`); a value it escaped (`$'...'`) is left out.
pub fn parse_systemd_environment(text: &str) -> Env {
    text.lines()
        .filter_map(|line| line.split_once('='))
        .filter(|(k, v)| !k.is_empty() && !v.starts_with("$'"))
        .map(|(k, v)| (OsString::from(k), OsString::from(v)))
        .collect()
}

/// The user's home folder.
pub fn home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from)
}

/// A process this started: whether it has exited, and stopping it. One LaunchServices started is
/// not this one's child (`open` exits at once): it is never taken to have exited.
pub struct Started(Inner, bool);

#[cfg(unix)]
type Inner = std::process::Child;
#[cfg(windows)]
type Inner = windows::Process;

impl Started {
    /// The started process's id (None for one LaunchServices started).
    pub fn pid(&self) -> Option<u32> {
        #[cfg(unix)]
        return (!self.1).then(|| self.0.id());
        #[cfg(windows)]
        return None;
    }

    /// How the started process ended, once it has (None while it runs, and for one LaunchServices
    /// started).
    pub fn status(&mut self) -> Option<std::process::ExitStatus> {
        #[cfg(unix)]
        return if self.1 {
            None
        } else {
            self.0.try_wait().ok().flatten()
        };
        #[cfg(windows)]
        return None;
    }

    pub fn exited(&mut self) -> bool {
        if self.1 {
            return false;
        }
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
    if let Some(bundle) = &app.bundle {
        // As the Dock starts it: the login environment, not this terminal's. A new instance
        // (`-n`) even when the bundle runs already off the user's channel (a profile run): the
        // channel decides which one is the app. `open` returns once LaunchServices has it, and
        // says why it could not.
        let mut open = std::process::Command::new("/usr/bin/open");
        open.args(open_args(bundle, &app.args, &carried_to_bundle(&app.env)))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());
        let mut child = open.spawn()?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err(io::Error::other(
                    "LaunchServices did not answer (open -n -a)",
                ));
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        if !status.success() {
            let mut said = String::new();
            if let Some(mut err) = child.stderr.take() {
                let _ = std::io::Read::read_to_string(&mut err, &mut said);
            }
            return Err(io::Error::other(format!(
                "open could not start {}: {}",
                bundle.display(),
                said.trim()
            )));
        }
        return Ok(Started(child, true));
    }
    let mut cmd = std::process::Command::new(&app.program);
    cmd.args(&app.args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .env_clear()
        .envs(app.env.iter().map(|(k, v)| (k, v)));
    if let Some(dir) = &app.cwd {
        cmd.current_dir(dir);
    }
    let limit = descriptor_limit();
    // SAFETY: the closure makes only async-signal-safe calls (setsid, fcntl), as the child of a fork must.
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
    cmd.spawn().map(|c| Started(c, false))
}

/// The variables of `env` LaunchServices must give a bundle's app, which gets the login environment,
/// not the one prepared for it: the mark of the terminal's launch that started it (`DETACHED`), by
/// which it says that launch is up. Without it the app never did, and the launch gave up after 30 s
/// ("it could not open its window") with the window open.
#[cfg(unix)]
pub fn carried_to_bundle(env: &Env) -> Env {
    env.iter()
        .filter(|(k, _)| k == crate::spawn::detach::DETACHED)
        .cloned()
        .collect()
}

/// `open`'s arguments for starting `bundle` with `args`: a new instance of it, given the variables
/// `env` (`--env`, macOS 13 and later) on top of the login environment.
#[cfg(unix)]
pub fn open_args(bundle: &Path, args: &[OsString], env: &Env) -> Vec<OsString> {
    let mut out: Vec<OsString> = vec!["-n".into(), "-a".into(), bundle.as_os_str().to_owned()];
    for (k, v) in env {
        let mut var = k.clone();
        var.push("=");
        var.push(v);
        out.push("--env".into());
        out.push(var);
    }
    out.push("--args".into());
    out.extend(args.iter().cloned());
    out
}

/// How many descriptors to go through (the soft limit, at most 65536).
#[cfg(unix)]
pub fn descriptor_limit() -> libc::c_int {
    // SAFETY: an rlimit is plain data, valid zeroed; getrlimit writes one into the live `limit`.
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
            // SAFETY: closing a descriptor number: the waiter, single-threaded, owns every descriptor it closes.
            unsafe { libc::close(fd) };
        }
    }
}

#[cfg(windows)]
pub use windows::{environment_block, quote_arg, start_app, start_waiter};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::ffi::OsStrExt;

    use crate::platform::win::{
        CloseHandle, GetCurrentProcess, Handle, OpenProcessToken, Owned, TerminateProcess,
        WaitForSingleObject,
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

    use crate::platform::win::{
        DeleteProcThreadAttributeList, InitializeProcThreadAttributeList, UpdateProcThreadAttribute,
    };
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
        fn SetHandleInformation(handle: Handle, mask: u32, flags: u32) -> i32;
    }

    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
    const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
    const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
    const HANDLE_FLAG_INHERIT: u32 = 1;

    pub struct Process(Owned);

    impl Process {
        pub fn exited(&self) -> bool {
            // SAFETY: `self.0` is a process handle owned until drop.
            unsafe { WaitForSingleObject(self.0.raw(), 0) == 0 }
        }
        pub fn kill(&self) {
            unsafe { TerminateProcess(self.0.raw(), 1) };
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

    /// `env` as CreateProcessW takes one: sorted by name, case-insensitively, as it expects (the
    /// per-drive `=C:` entries first).
    pub fn environment_block(env: &Env) -> Vec<u16> {
        let mut env = env.clone();
        env.sort_by_key(|(k, _)| k.to_string_lossy().to_uppercase());
        let mut block = Vec::new();
        for (k, v) in env {
            block.extend(k.encode_wide());
            block.push(b'=' as u16);
            block.extend(v.encode_wide());
            block.push(0);
        }
        // Ended by an empty string: an empty block is two NULs, as CreateProcessW needs.
        if block.is_empty() {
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
        env: &Env,
        inherit: &[Handle],
    ) -> io::Result<Process> {
        let mut line = command_line(program, args);
        let env = environment_block(env);
        let cwd = cwd.map(wide);
        let mut info = StartupInfoEx {
            // SAFETY: STARTUPINFOW is plain data; zeroed is its documented initial state.
            info: unsafe { std::mem::zeroed() },
            attributes: std::ptr::null_mut(),
        };
        info.info.cb = std::mem::size_of::<StartupInfoEx>() as u32;
        // Null stdio: never the caller's pipes.
        info.info.flags = STARTF_USESTDHANDLES;
        // In usizes: the attribute list holds pointers, so it must be pointer-aligned.
        let mut list = Vec::<usize>::new();
        if !inherit.is_empty() {
            let mut size = 0usize;
            // SAFETY: a null list with size 0 only asks for the size needed; then `list` is writable for `size` bytes.
            unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size) };
            list = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
            if unsafe {
                InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), 1, 0, &mut size)
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            info.attributes = list.as_mut_ptr().cast();
            // SAFETY: `inherit` outlives the list's use by CreateProcessW below.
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
                // SAFETY: the list was initialized above; it is deleted once.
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
        // SAFETY: `line` is a writable NUL-terminated command line, `env` a double-NUL-terminated UTF-16 block, `cwd` NUL-terminated; `info` and `process` live through the call.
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
            // SAFETY: the list was initialized above; it is deleted once.
            unsafe { DeleteProcThreadAttributeList(info.attributes) };
        }
        if ok == 0 {
            return Err(error);
        }
        // SAFETY: CreateProcessW handed over this thread handle; it is closed once.
        unsafe { CloseHandle(process.thread) };
        // SAFETY: CreateProcessW gave this process handle, closed nowhere else.
        Ok(Process(unsafe { Owned::from_raw(process.process) }))
    }

    pub fn start_app(app: &AppLaunch) -> io::Result<Started> {
        start(&app.program, &app.args, app.cwd.as_deref(), &app.env, &[]).map(|p| Started(p, false))
    }

    #[link(name = "userenv")]
    extern "system" {
        fn CreateEnvironmentBlock(env: *mut *mut u16, token: Handle, inherit: i32) -> i32;
        fn DestroyEnvironmentBlock(env: *mut u16) -> i32;
    }

    /// The user's default environment, as Explorer starts programs with (none of this process's).
    pub fn default_environment() -> Option<Env> {
        use std::os::windows::ffi::OsStringExt;
        const TOKEN_QUERY: u32 = 0x0008;
        const TOKEN_DUPLICATE: u32 = 0x0002;
        const TOKEN_IMPERSONATE: u32 = 0x0004;
        let mut token = 0;
        let access = TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_IMPERSONATE;
        // SAFETY: `token` is a live out-pointer; the token is closed once below.
        if unsafe { OpenProcessToken(GetCurrentProcess(), access, &mut token) } == 0 {
            return None;
        }
        let mut block: *mut u16 = std::ptr::null_mut();
        let ok = unsafe { CreateEnvironmentBlock(&mut block, token, 0) } != 0;
        unsafe { CloseHandle(token) };
        if !ok || block.is_null() {
            return None;
        }
        let mut env = Env::new();
        let mut at = 0usize;
        loop {
            let len = (0..)
                // SAFETY: CreateEnvironmentBlock's block is NUL-terminated strings ended by an empty one; reads stay inside it, and it is destroyed once.
                .take_while(|&i| unsafe { *block.add(at + i) } != 0)
                .count();
            if len == 0 {
                break;
            }
            let entry = unsafe { std::slice::from_raw_parts(block.add(at), len) };
            // A name may start with '=' (=C:): the first '=' after its first character splits it.
            if let Some(eq) = entry.iter().skip(1).position(|&c| c == b'=' as u16) {
                let eq = eq + 1;
                env.push((
                    OsString::from_wide(&entry[..eq]),
                    OsString::from_wide(&entry[eq + 1..]),
                ));
            }
            at += len + 1;
        }
        unsafe { DestroyEnvironmentBlock(block) };
        Some(env)
    }

    /// Starts the `-W` waiter (`exe --spawn-waiter <handle>`), inheriting `pipe` and nothing else.
    pub fn start_waiter(exe: &Path, pipe: Handle) -> io::Result<()> {
        // SAFETY: `pipe` is a handle this process holds open.
        if unsafe { SetHandleInformation(pipe, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let args = [
            OsString::from("--spawn-waiter"),
            OsString::from(pipe.to_string()),
        ];
        let env: Env = std::env::vars_os()
            .filter(|(k, _)| !termenv::not_inherited(&k.to_string_lossy()))
            .collect();
        let started = start(exe, &args, super::home().as_deref(), &env, &[pipe]);
        // SAFETY: `pipe` is a handle this process holds open.
        unsafe { SetHandleInformation(pipe, HANDLE_FLAG_INHERIT, 0) };
        started.map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn a_link_to_the_bundles_program_finds_the_bundle() {
        let dir = std::env::temp_dir().join(format!("termpaper-bundle-{}", std::process::id()));
        let macos = dir.join("Termpaper.app/Contents/MacOS");
        std::fs::create_dir_all(&macos).unwrap();
        let exe = macos.join("termpaper");
        std::fs::write(&exe, b"").unwrap();
        let link = dir.join("termpaper");
        std::os::unix::fs::symlink(&exe, &link).unwrap();
        assert_eq!(
            bundle_of(&link),
            None,
            "the link's own path is in no bundle"
        );
        let real = std::fs::canonicalize(&link).unwrap();
        assert_eq!(
            bundle_of(&real),
            Some(std::fs::canonicalize(dir.join("Termpaper.app")).unwrap())
        );
        assert!(own_exe().unwrap().is_absolute());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn a_bundle_starts_as_a_new_instance_with_its_arguments() {
        let got = open_args(
            Path::new("/Applications/Termpaper.app"),
            &["--shell".into(), "zsh".into()],
            &Vec::new(),
        );
        let want: Vec<OsString> = [
            "-n",
            "-a",
            "/Applications/Termpaper.app",
            "--args",
            "--shell",
            "zsh",
        ]
        .iter()
        .map(OsString::from)
        .collect();
        assert_eq!(got, want);
    }

    /// A terminal's launch started through the bundle: the app is given its mark, so it says that
    /// launch is up (`ToApp::Ready`), as one started bare is (its environment).
    #[test]
    #[cfg(unix)]
    fn a_bundles_app_is_given_the_mark_of_the_launch_that_started_it() {
        let mut app = crate::spawn::detach::app_launch(
            Path::new("/Applications/Termpaper.app/Contents/MacOS/termpaper"),
            vec!["--shell".into(), "zsh".into()],
            None,
            vec![("PATH".into(), "/bin".into()), ("HOME".into(), "/h".into())],
            "abc123",
        );
        app.bundle = Some(PathBuf::from("/Applications/Termpaper.app"));
        let carried = carried_to_bundle(&app.env);
        assert_eq!(
            carried,
            vec![(
                OsString::from(crate::spawn::detach::DETACHED),
                OsString::from("abc123")
            )]
        );
        let got = open_args(app.bundle.as_deref().unwrap(), &app.args, &carried);
        let want: Vec<OsString> = [
            "-n",
            "-a",
            "/Applications/Termpaper.app",
            "--env",
            "TERMPAPER_DETACHED=abc123",
            "--args",
            "--shell",
            "zsh",
        ]
        .iter()
        .map(OsString::from)
        .collect();
        assert_eq!(got, want);
    }

    #[test]
    fn a_tests_knobs_reach_the_app_whatever_the_sessions_environment() {
        let caller = env(&[("TERMPAPER_TEST_FORBID_GUI", "1"), ("PATH", "/caller")]);
        let session = env(&[("PATH", "/session")]);
        let got = app_environment(caller, Some(session));
        let has = |k: &str| got.iter().any(|(n, _)| n == k);
        assert_eq!(has("TERMPAPER_TEST_FORBID_GUI"), cfg!(debug_assertions));
        assert!(got.contains(&("PATH".into(), "/session".into())));
    }

    fn env(pairs: &[(&str, &str)]) -> Env {
        pairs
            .iter()
            .map(|(k, v)| (OsString::from(k), OsString::from(v)))
            .collect()
    }

    #[test]
    fn a_started_app_opens_only_the_window_asked_for_in_the_users_home() {
        let home = PathBuf::from(if cfg!(windows) {
            r"C:\Users\u"
        } else {
            "/home/u"
        });
        let app = app_launch(
            Path::new("/opt/termpaper"),
            Some(Path::new("/p")),
            Some(home),
            env(&[("PATH", "/bin")]),
        );
        assert_eq!(
            app.args,
            ["--spawn-server", "--profile", "/p"].map(OsString::from)
        );
        assert!(app.cwd.is_some());
        assert_eq!(app.bundle, None, "a bare binary is started as it is");
        let plain = app_launch(
            Path::new("/opt/termpaper"),
            None,
            Some("relative".into()),
            Env::new(),
        );
        assert_eq!(plain.args.len(), 1);
        assert_eq!(plain.cwd, None, "a relative home is none");
    }

    #[test]
    fn a_bundles_binary_is_known() {
        assert_eq!(
            bundle_of(Path::new(
                "/Applications/Termpaper.app/Contents/MacOS/termpaper"
            )),
            Some(PathBuf::from("/Applications/Termpaper.app"))
        );
        assert_eq!(bundle_of(Path::new("/repo/target/release/termpaper")), None);
    }

    #[test]
    fn the_app_gets_a_normal_launchs_environment_not_the_callers() {
        let caller = env(&[
            ("PATH", "/venv/bin:/bin"),
            ("AWS_SECRET_ACCESS_KEY", "secret"),
            ("HOME", "/home/u"),
            ("XDG_RUNTIME_DIR", "/run/user/1000"),
            ("DISPLAY", ":0"),
            ("TMUX", "/tmp/tmux"),
        ]);
        let session = env(&[
            ("PATH", "/usr/bin:/bin"),
            ("LANG", "C.UTF-8"),
            ("XDG_RUNTIME_DIR", "/elsewhere"),
        ]);
        let got = app_environment(caller.clone(), Some(session));
        let get = |k: &str| {
            got.iter()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v.to_string_lossy().into_owned())
        };
        assert_eq!(get("PATH").as_deref(), Some("/usr/bin:/bin"));
        assert_eq!(
            get("AWS_SECRET_ACCESS_KEY"),
            None,
            "the caller's secrets stay with its pane"
        );
        assert_eq!(
            get("XDG_RUNTIME_DIR").as_deref(),
            Some("/run/user/1000"),
            "the caller's channel"
        );
        assert_eq!(
            get("DISPLAY").as_deref(),
            Some(":0"),
            "a display the session lacks"
        );
        assert_eq!(get("LANG").as_deref(), Some("C.UTF-8"));
        // With no session environment to ask for, the caller's, less another terminal's.
        let kept = app_environment(caller, None);
        assert!(kept.iter().any(|(k, _)| k == "AWS_SECRET_ACCESS_KEY"));
        assert!(!kept.iter().any(|(k, _)| k == "TMUX"));
    }

    #[test]
    fn systemds_environment_is_read_and_its_escaped_values_left_out() {
        let got = parse_systemd_environment("PATH=/usr/bin\nLANG=C\nODD=$'a\\nb'\n=x\n");
        assert_eq!(got, env(&[("PATH", "/usr/bin"), ("LANG", "C")]));
    }

    #[test]
    #[cfg(windows)]
    fn the_users_default_environment_is_not_this_processs() {
        let default = session_environment().expect("a default environment");
        assert!(default
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("USERPROFILE")));
        // Cargo's own variables are this process's, never the user's default.
        assert!(!default.iter().any(|(k, _)| k == "CARGO_PKG_NAME"));
    }

    #[test]
    #[cfg(windows)]
    fn the_windows_environment_block_is_sorted_without_case() {
        let block = environment_block(&env(&[
            ("b", "1"),
            ("=C:", "C:\\"),
            ("A", "2"),
            ("Path", "p"),
        ]));
        let text = String::from_utf16_lossy(&block);
        let names: Vec<&str> = text.split('\0').filter(|e| !e.is_empty()).collect();
        assert_eq!(names, ["=C:=C:\\", "A=2", "b=1", "Path=p"]);
        assert!(block.ends_with(&[0, 0]));
        // An empty environment is still a block: two NULs.
        assert_eq!(environment_block(&env(&[])), [0, 0]);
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
