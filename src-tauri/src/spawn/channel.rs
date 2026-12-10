//! The local channel `termpaper -w`/`-W` reaches the running app through, the user's alone.
//!
//! Linux and macOS: a Unix domain socket in a folder of the user's own, made mode 0700 and refused
//! unless it is a real folder the user owns that no one else can enter (`$XDG_RUNTIME_DIR/termpaper`
//! on Linux, the user's temporary folder on macOS, else `/tmp/termpaper-<uid>`); the socket is mode
//! 0600, and each side checks the other's user id (`SO_PEERCRED`, `getpeereid`). Windows: a named
//! pipe whose name carries the user's SID, made with a DACL that lets in that user alone, refusing
//! remote clients, the first instance made with FILE_FLAG_FIRST_PIPE_INSTANCE (so a pipe someone
//! else made first is never served on), and each side checks the other process's user (the client
//! connects at the identification level only). An elevated app serves no `-w`/`-W` pipe: an
//! unelevated caller would run commands elevated through it.
//!
//! The app takes the channel as it starts (`instance::claim`): a later plain launch finds it there
//! and hands itself over. On Windows an elevated launch (Run as administrator) and an unelevated one
//! claim different channels (`launch_leaf`): the windows opened as Administrator share one elevated
//! app, the others one unelevated app, and neither ever hands a launch to the other. The elevated
//! channel's pipe carries a High mandatory label (no read or write up), so only an elevated process
//! can open it, and each side checks the other's elevation (`elevation_refusal`).
//!
//! No network, no ports, nothing a web page can reach. A run with a profile of its own (`--profile`,
//! every self-test run) has a channel of its own, named after the profile's folder, and never
//! touches the user's.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

/// Where an app with `profile` (None: the user's own app) listens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Channel {
    /// The socket's path (Linux, macOS) or the pipe's name (Windows).
    pub address: PathBuf,
    /// Windows: the elevated launch channel, which only an elevated app serves and only elevated
    /// launches reach (`launch_leaf`). Always false elsewhere, and for `-w`/`-W`'s channel.
    pub elevated: bool,
}

impl Channel {
    /// Removes the socket a listener left and its bind lock (Linux, macOS; a pipe goes with its
    /// handles): for a channel of a test's own, at its end.
    pub fn remove(&self) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileTypeExt;
            if std::fs::symlink_metadata(&self.address).is_ok_and(|m| m.file_type().is_socket()) {
                let _ = std::fs::remove_file(&self.address);
            }
            let mut lock = self.address.as_os_str().to_owned();
            lock.push(".lock");
            if std::fs::symlink_metadata(&lock).is_ok_and(|m| m.is_file()) {
                let _ = std::fs::remove_file(&lock);
            }
        }
    }
}

/// Names the runtime folder (Linux, macOS) outright, instead of the usual places: it must be a
/// private folder of the user's. Tests give a folder of their own, so they never touch the user's.
pub const RUNTIME_DIR: &str = "TERMPAPER_RUNTIME_DIR";

/// A short, fixed-length name for a profile folder (its absolute path, hashed: FNV-1a, 64 bits).
pub fn profile_key(profile: &Path) -> String {
    let absolute = std::path::absolute(profile).unwrap_or_else(|_| profile.to_path_buf());
    let mut text = absolute.to_string_lossy().into_owned();
    if cfg!(windows) {
        text = text.to_lowercase();
    }
    let text = text.trim_end_matches(['/', '\\']);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// The errors a listener's threads report (Windows), at most `cap` waiting to be taken at a time:
/// more are counted instead, and the count is said with the next one taken.
#[cfg(any(windows, test))]
pub(crate) struct Capped {
    waiting: std::sync::atomic::AtomicUsize,
    dropped: std::sync::atomic::AtomicUsize,
    cap: usize,
}

#[cfg(any(windows, test))]
impl Capped {
    pub(crate) fn new(cap: usize) -> Capped {
        Capped {
            waiting: Default::default(),
            dropped: Default::default(),
            cap,
        }
    }

    /// Whether one more error may wait (else it is counted, not queued).
    pub(crate) fn admit(&self) -> bool {
        use std::sync::atomic::Ordering::SeqCst;
        if self.waiting.fetch_add(1, SeqCst) < self.cap {
            return true;
        }
        self.waiting.fetch_sub(1, SeqCst);
        self.dropped.fetch_add(1, SeqCst);
        false
    }

    /// An error taken off the queue: saying how many were not queued since the last one.
    pub(crate) fn taken(&self, e: io::Error) -> io::Error {
        use std::sync::atomic::Ordering::SeqCst;
        self.waiting.fetch_sub(1, SeqCst);
        match self.dropped.swap(0, SeqCst) {
            0 => e,
            n => io::Error::new(
                e.kind(),
                format!("{e} (and {n} more like it, not reported)"),
            ),
        }
    }
}

/// The channel's file name (Unix) or the end of its pipe name (Windows).
fn leaf(profile: Option<&Path>) -> String {
    leaf_of(crate::IDENTIFIER, profile)
}

/// The identifier whose channels have the plain names: Termpaper's own (tauri.conf.json).
const OWN_IDENTIFIER: &str = "com.termpaper.app";

/// What an app of `identifier` adds to its channels' names: nothing for Termpaper's own, else the
/// identifier, so a build of another identity (the install tests' "Termpaper Install Test") is an
/// app of its own, never handing its launches to the user's Termpaper nor taking theirs.
fn identity_suffix(identifier: &str) -> String {
    if identifier == OWN_IDENTIFIER {
        return String::new();
    }
    // An identifier is letters, digits, `.` and `-` (Tauri's rule): kept to those all the same.
    let safe: String = identifier
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("-{safe}")
}

/// `leaf` for an app of `identifier`.
fn leaf_of(identifier: &str, profile: Option<&Path>) -> String {
    let id = identity_suffix(identifier);
    match profile {
        None => format!("spawn{id}"),
        Some(p) => format!("spawn{id}-{}", profile_key(p)),
    }
}

/// The end of the launch channel's pipe name (Windows; after `termpaper-<user SID>-`): per logon
/// session, and per elevation, so an elevated launch and an unelevated one never find each other's
/// app (the owner's ruling of 2026-12-06: windows opened as Administrator share one elevated app,
/// the others one unelevated app). Termpaper's own unelevated name is unchanged from before.
#[cfg_attr(not(windows), allow(dead_code))]
fn launch_leaf(session: u32, elevated: bool, identifier: &str) -> String {
    let elevation = if elevated { "-elevated" } else { "" };
    format!("{session}-launch{elevation}{}", identity_suffix(identifier))
}

#[cfg(unix)]
pub use unix::*;
#[cfg(windows)]
pub use windows::*;

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    use std::os::unix::io::AsRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};

    /// The user's runtime folder of Termpaper's: private (`private_dir`), made if missing. The
    /// first of `runtime_candidates` that is, else a fresh folder of an unpredictable name
    /// (`fresh_runtime_dir`), so another user who made `/tmp/termpaper-<uid>` first denies nothing.
    pub fn runtime_dir() -> io::Result<PathBuf> {
        // Named (tests use a folder of their own): that one, if private, or none.
        if let Some(dir) = std::env::var_os(RUNTIME_DIR)
            .map(PathBuf::from)
            .filter(|d| d.is_absolute())
        {
            private_dir(&dir)?;
            return Ok(dir);
        }
        // In the Flatpak: the folder its instances share, which the host's shells see too.
        if crate::flatpak::sandboxed() {
            if let Some(shared) = crate::flatpak::shared_runtime_dir(
                std::env::var_os("XDG_RUNTIME_DIR").as_deref(),
                std::env::var_os("FLATPAK_ID").as_deref(),
            )
            .filter(|d| is_private(d).is_ok())
            {
                let dir = shared.join("termpaper");
                if private_dir(&dir).is_ok() {
                    return Ok(dir);
                }
            }
        }
        let candidates = runtime_candidates(
            std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from),
            darwin_temp_dir(),
            // SAFETY: geteuid takes nothing and cannot fail.
            unsafe { libc::geteuid() },
            |p| is_private(p).is_ok(),
        );
        for dir in candidates {
            if private_dir(&dir).is_ok() {
                return Ok(dir);
            }
        }
        fresh_runtime_dir()
    }

    /// Where the runtime folder may be, in order: `$XDG_RUNTIME_DIR/termpaper` (Linux), the user's
    /// temporary folder (macOS), each only when that folder is itself private (`private`), then
    /// `/tmp/termpaper-<uid>`.
    pub fn runtime_candidates(
        xdg: Option<PathBuf>,
        darwin_temp: Option<PathBuf>,
        uid: u32,
        private: impl Fn(&Path) -> bool,
    ) -> Vec<PathBuf> {
        let mut out = Vec::new();
        if let Some(xdg) =
            xdg.filter(|p| p.is_absolute() && !cfg!(target_os = "macos") && private(p))
        {
            out.push(xdg.join("termpaper"));
        }
        if let Some(temp) = darwin_temp.filter(|p| p.is_absolute() && private(p)) {
            out.push(temp.join("termpaper"));
        }
        out.push(PathBuf::from(format!("/tmp/termpaper-{uid}")));
        out
    }

    /// The runtime folder when no candidate is usable: one under /tmp of a name no one can guess
    /// (mkdtemp), its path kept in `~/.cache/termpaper/runtime-dir` for this user's other
    /// processes, and taken from there (checked again) while it is private.
    fn fresh_runtime_dir() -> io::Result<PathBuf> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|h| h.is_absolute())
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, "no runtime folder, and no HOME")
            })?;
        let cache = home.join(".cache");
        let _ = std::fs::create_dir(&cache);
        let ours = cache.join("termpaper");
        private_dir(&ours)?;
        let pointer = ours.join("runtime-dir");
        if let Ok(text) = std::fs::read_to_string(&pointer) {
            let dir = PathBuf::from(text.trim());
            if dir.is_absolute() && is_private(&dir).is_ok() {
                return Ok(dir);
            }
        }
        // SAFETY: geteuid takes nothing and cannot fail.
        let uid = unsafe { libc::geteuid() };
        let mut template = format!("/tmp/termpaper-{uid}-XXXXXX\0").into_bytes();
        // SAFETY: `template` is writable, NUL-terminated and ends in XXXXXX, as mkdtemp requires.
        let made = unsafe { libc::mkdtemp(template.as_mut_ptr().cast()) };
        if made.is_null() {
            return Err(io::Error::last_os_error());
        }
        template.pop();
        use std::os::unix::ffi::OsStringExt;
        let dir = PathBuf::from(std::ffi::OsString::from_vec(template));
        is_private(&dir)?;
        std::fs::write(&pointer, dir.as_os_str().as_encoded_bytes())?;
        Ok(dir)
    }

    #[cfg(target_os = "macos")]
    fn darwin_temp_dir() -> Option<PathBuf> {
        let mut buf = vec![0u8; 1024];
        // SAFETY: `buf` is writable for the length passed.
        let n = unsafe {
            libc::confstr(
                libc::_CS_DARWIN_USER_TEMP_DIR,
                buf.as_mut_ptr() as *mut libc::c_char,
                buf.len(),
            )
        };
        if n == 0 || n > buf.len() {
            return None;
        }
        buf.truncate(n - 1);
        use std::os::unix::ffi::OsStringExt;
        Some(PathBuf::from(std::ffi::OsString::from_vec(buf)))
    }

    #[cfg(not(target_os = "macos"))]
    fn darwin_temp_dir() -> Option<PathBuf> {
        None
    }

    /// Makes `dir` (mode 0700) if missing; an error unless it is a folder (not a link to one) of
    /// this user's that no one else may enter.
    pub fn private_dir(dir: &Path) -> io::Result<()> {
        match std::fs::DirBuilder::new().mode(0o700).create(dir) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        is_private(dir)
    }

    /// An error unless `dir` is a folder (not a link to one) of this user's, mode 0700 or less,
    /// saying whose it is and how open.
    pub fn is_private(dir: &Path) -> io::Result<()> {
        let meta = std::fs::symlink_metadata(dir)?;
        // SAFETY: geteuid takes nothing and cannot fail.
        let uid = unsafe { libc::geteuid() };
        if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!(
                    "{} is not a private folder of this user's (a {} of user {}, mode {:o})",
                    dir.display(),
                    if meta.file_type().is_symlink() {
                        "link"
                    } else if meta.is_dir() {
                        "folder"
                    } else {
                        "file"
                    },
                    meta.uid(),
                    meta.mode() & 0o7777
                ),
            ));
        }
        Ok(())
    }

    /// The channel of the app with `profile` (None: the user's).
    pub fn channel(profile: Option<&Path>) -> io::Result<Channel> {
        Ok(channel_in(&runtime_dir()?, profile))
    }

    /// The channel of the app with `profile` in runtime folder `runtime`.
    pub fn channel_in(runtime: &Path, profile: Option<&Path>) -> Channel {
        Channel {
            address: runtime.join(format!("{}.sock", leaf(profile))),
            elevated: false,
        }
    }

    /// The channel a plain launch claims (`instance`): the user's own, the one `-w`/`-W` use.
    pub fn launch_channel() -> io::Result<Channel> {
        channel(None)
    }

    /// The user id of the process at the other end.
    fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
        let fd = stream.as_raw_fd();
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            // SAFETY: a ucred is plain data, valid zeroed; getsockopt writes at most `len` bytes into it, on a descriptor `stream` keeps open.
            let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
            let r = unsafe {
                libc::getsockopt(
                    fd,
                    libc::SOL_SOCKET,
                    libc::SO_PEERCRED,
                    &mut cred as *mut libc::ucred as *mut libc::c_void,
                    &mut len,
                )
            };
            if r != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(cred.uid)
        }
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        {
            let (mut uid, mut gid) = (0, 0);
            // SAFETY: `fd` is open for the call; the out-pointers are live.
            if unsafe { libc::getpeereid(fd, &mut uid, &mut gid) } != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(uid)
        }
    }

    fn same_user(stream: &UnixStream) -> io::Result<()> {
        let uid = peer_uid(stream)?;
        // SAFETY: geteuid takes nothing and cannot fail.
        if uid != unsafe { libc::geteuid() } {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("the other end is user {uid}, not this one"),
            ));
        }
        Ok(())
    }

    /// One end of a connection.
    pub struct Conn(UnixStream);

    impl Conn {
        pub fn try_clone(&self) -> io::Result<Conn> {
            Ok(Conn(self.0.try_clone()?))
        }

        /// Ends both directions: a reader on the other end sees its end.
        pub fn shutdown(&self) {
            let _ = self.0.shutdown(std::net::Shutdown::Both);
        }

        pub fn raw_fd(&self) -> std::os::unix::io::RawFd {
            self.0.as_raw_fd()
        }
    }

    impl Read for Conn {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for Conn {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }

    pub struct Listener(UnixListener);

    impl Listener {
        /// Listens on `channel`. A socket left by an app that is gone is replaced; one an app
        /// still listens on is not (`AddrInUse`). One bind at a time (a lock beside the socket),
        /// so of two that find the same socket left behind, the second never removes the first's.
        pub fn bind(channel: &Channel) -> io::Result<Listener> {
            let path = &channel.address;
            if let Some(dir) = path.parent() {
                private_dir(dir)?;
            }
            let _one_at_a_time = BindLock::take(path)?;
            if std::fs::symlink_metadata(path).is_ok() {
                // Left behind only when nobody listens there (refused): any other failure to connect
                // (interrupted, out of descriptors) says nothing of the app on it, whose socket stays.
                match connect_retrying(path) {
                    Ok(_) => {
                        return Err(io::Error::new(
                            io::ErrorKind::AddrInUse,
                            format!("another Termpaper listens on {}", path.display()),
                        ))
                    }
                    Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => {}
                    Err(e) => return Err(e),
                }
                std::fs::remove_file(path)?;
            }
            let listener = UnixListener::bind(path)?;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
            Ok(Listener(listener))
        }

        /// The next connection: one from this user only (another's is closed, and an error).
        pub fn accept(&self) -> io::Result<Conn> {
            let (stream, _) = self.0.accept()?;
            same_user(&stream)?;
            Ok(Conn(stream))
        }
    }

    #[cfg(test)]
    thread_local! {
        /// Tests': the next probes of a socket on this thread fail so (`connect_retrying`), as a full
        /// descriptor table or a signal would make them.
        pub(super) static PROBE_FAILS: std::cell::RefCell<Vec<io::ErrorKind>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }

    /// A connection to the socket at `path`, tried again while a signal interrupts it.
    fn connect_retrying(path: &Path) -> io::Result<UnixStream> {
        loop {
            #[cfg(test)]
            if let Some(kind) = PROBE_FAILS.with(|f| f.borrow_mut().pop()) {
                if kind == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(io::Error::new(kind, "a probe failed (test)"));
            }
            match UnixStream::connect(path) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                other => return other,
            }
        }
    }

    /// An exclusive lock on `<socket>.lock`, held while a listener binds; let go when dropped.
    struct BindLock(std::fs::File);

    impl BindLock {
        fn take(socket: &Path) -> io::Result<BindLock> {
            let mut name = socket.as_os_str().to_owned();
            name.push(".lock");
            use std::os::unix::fs::OpenOptionsExt;
            let file = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(PathBuf::from(name))?;
            loop {
                // SAFETY: `file` is open for the call.
                if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
                    return Ok(BindLock(file));
                }
                let e = io::Error::last_os_error();
                if e.kind() != io::ErrorKind::Interrupted {
                    return Err(e);
                }
            }
        }
    }

    impl Drop for BindLock {
        fn drop(&mut self) {
            // SAFETY: the descriptor is open until `self.0` drops, after this.
            unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_UN) };
        }
    }

    /// Whether a bind failed because an app listens on the channel (so a launch hands itself to it).
    pub fn taken(e: &io::Error) -> bool {
        e.kind() == io::ErrorKind::AddrInUse
    }

    /// Connects to `channel`, if an app of this user's listens there.
    pub fn connect(channel: &Channel) -> io::Result<Conn> {
        if let Some(dir) = channel.address.parent() {
            private_dir(dir)?;
        }
        let stream = connect_retrying(&channel.address)?;
        same_user(&stream)?;
        Ok(Conn(stream))
    }

    /// Whether a connect failed because no app listens (so one may be started).
    pub fn nobody_listens(e: &io::Error) -> bool {
        matches!(
            e.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
        )
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
    use std::sync::Mutex;

    type Handle = isize;
    const INVALID_HANDLE_VALUE: Handle = -1;

    #[repr(C)]
    struct SecurityAttributes {
        length: u32,
        descriptor: *mut std::ffi::c_void,
        inherit: i32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateNamedPipeW(
            name: *const u16,
            open_mode: u32,
            pipe_mode: u32,
            max_instances: u32,
            out_size: u32,
            in_size: u32,
            timeout: u32,
            security: *const SecurityAttributes,
        ) -> Handle;
        fn ConnectNamedPipe(pipe: Handle, overlapped: *mut std::ffi::c_void) -> i32;
        fn CreateFileW(
            name: *const u16,
            access: u32,
            share: u32,
            security: *const SecurityAttributes,
            disposition: u32,
            flags: u32,
            template: Handle,
        ) -> Handle;
        fn WaitNamedPipeW(name: *const u16, timeout: u32) -> i32;
        fn GetNamedPipeServerProcessId(pipe: Handle, pid: *mut u32) -> i32;
        fn GetNamedPipeClientProcessId(pipe: Handle, pid: *mut u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetCurrentProcess() -> Handle;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn LocalFree(mem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn GetLastError() -> u32;
        fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
        fn GetTokenInformation(
            token: Handle,
            class: u32,
            info: *mut std::ffi::c_void,
            length: u32,
            needed: *mut u32,
        ) -> i32;
        fn ConvertSidToStringSidW(sid: *mut std::ffi::c_void, out: *mut *mut u16) -> i32;
        fn GetSidSubAuthorityCount(sid: *mut std::ffi::c_void) -> *const u8;
        fn IsTokenRestricted(token: Handle) -> i32;
        fn GetSidSubAuthority(sid: *mut std::ffi::c_void, index: u32) -> *const u32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl: *const u16,
            revision: u32,
            descriptor: *mut *mut std::ffi::c_void,
            size: *mut u32,
        ) -> i32;
    }

    const PIPE_ACCESS_DUPLEX: u32 = 0x3;
    const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
    const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x8;
    const PIPE_UNLIMITED_INSTANCES: u32 = 255;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_EXISTING: u32 = 3;
    const SECURITY_SQOS_PRESENT: u32 = 0x0010_0000;
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    const ERROR_PIPE_BUSY: u32 = 231;
    const ERROR_PIPE_CONNECTED: u32 = 535;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER: u32 = 1;
    const TOKEN_ELEVATION: u32 = 20;
    const TOKEN_INTEGRITY_LEVEL: u32 = 25;
    const TOKEN_IS_APP_CONTAINER: u32 = 29;
    /// SECURITY_MANDATORY_MEDIUM_RID: a user's ordinary programs.
    const MEDIUM_INTEGRITY: u32 = 0x2000;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const BUFFER: u32 = 64 * 1024;

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain([0]).collect()
    }

    struct Owned(Handle);
    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: `Owned` holds the only copy of a handle it was given open; it is closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// A token's information of `class`, in u64s (so pointers inside are aligned; they point into it).
    fn token_info(token: Handle, class: u32) -> io::Result<Vec<u64>> {
        let mut needed = 0u32;
        // SAFETY: a null buffer of size 0 only asks for the size needed.
        unsafe { GetTokenInformation(token, class, std::ptr::null_mut(), 0, &mut needed) };
        if needed == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
        let size = (buf.len() * 8) as u32;
        // SAFETY: `buf` is writable for `size` bytes and u64-aligned for the structures written into it.
        if unsafe { GetTokenInformation(token, class, buf.as_mut_ptr().cast(), size, &mut needed) }
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(buf)
    }

    /// Whether `token` is elevated (TOKEN_ELEVATION: one u32, TokenIsElevated); unknown counts as
    /// not.
    fn token_elevated(token: Handle) -> bool {
        token_info(token, TOKEN_ELEVATION)
            .map(|info| info.first().is_some_and(|&w| w & 0xffff_ffff != 0))
            .unwrap_or(false)
    }

    fn token_of(process: Handle) -> io::Result<Owned> {
        let mut token = 0;
        // SAFETY: `token` is a live out-pointer; the handle is closed by `Owned`.
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Owned(token))
    }

    fn user_sid(process: Handle) -> io::Result<String> {
        let token = token_of(process)?;
        let info = token_info(token.0, TOKEN_USER)?;
        // TOKEN_USER starts with the SID's pointer, into `info`.
        let sid = info[0] as usize as *mut std::ffi::c_void;
        let mut out: *mut u16 = std::ptr::null_mut();
        // SAFETY: `sid` points into `info`, which outlives these calls; on success `out` is a NUL-terminated string LocalAlloc'd for us, read up to its NUL and freed once.
        if unsafe { ConvertSidToStringSidW(sid, &mut out) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let len = (0..).take_while(|&i| unsafe { *out.add(i) } != 0).count();
        let text = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(out, len) });
        unsafe { LocalFree(out.cast()) };
        drop(info);
        Ok(text)
    }

    /// A process's user, integrity level (its mandatory label's RID) and whether it runs in an
    /// AppContainer (or less privileged AppContainer): who it is, and how far it is sandboxed.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Peer {
        pub user: String,
        pub integrity: u32,
        pub app_container: bool,
        /// A restricted token (a sandbox's, with restricting SIDs).
        pub restricted: bool,
        /// An elevated token (Run as administrator).
        pub elevated: bool,
        /// The program it runs.
        pub image: PathBuf,
    }

    fn image_of(process: Handle) -> io::Result<PathBuf> {
        use std::os::windows::ffi::OsStringExt;
        let mut name = vec![0u16; 32768];
        let mut size = name.len() as u32;
        // SAFETY: `name` is writable for `size` units; `size` comes back as the length written.
        if unsafe { QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(PathBuf::from(std::ffi::OsString::from_wide(
            &name[..size as usize],
        )))
    }

    fn peer_of(process: Handle) -> io::Result<Peer> {
        let token = token_of(process)?;
        let label = token_info(token.0, TOKEN_INTEGRITY_LEVEL)?;
        // TOKEN_MANDATORY_LABEL starts with its SID's pointer; the level is the SID's last RID.
        let sid = label[0] as usize as *mut std::ffi::c_void;
        // SAFETY: `sid` points to the SID inside `label`, live here; the sub-authority read is below its count.
        let integrity = unsafe {
            let count = *GetSidSubAuthorityCount(sid);
            if count == 0 {
                0
            } else {
                *GetSidSubAuthority(sid, u32::from(count) - 1)
            }
        };
        let app_container = token_info(token.0, TOKEN_IS_APP_CONTAINER)
            .map(|info| info.first().is_some_and(|&w| w & 0xffff_ffff != 0))
            .unwrap_or(true);
        // SAFETY: `token` is open until it drops below.
        let restricted = unsafe { IsTokenRestricted(token.0) } != 0;
        let elevated = token_elevated(token.0);
        Ok(Peer {
            user: user_sid(process)?,
            integrity,
            app_container,
            restricted,
            elevated,
            image: image_of(process)?,
        })
    }

    fn process_peer(pid: u32) -> io::Result<Peer> {
        // SAFETY: the handle is checked and closed by `Owned`.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process == 0 {
            return Err(io::Error::last_os_error());
        }
        let process = Owned(process);
        peer_of(process.0)
    }

    /// This process, as `Peer`.
    pub fn this_process() -> io::Result<Peer> {
        // SAFETY: GetCurrentProcess takes nothing; its pseudo handle needs no closing.
        peer_of(unsafe { GetCurrentProcess() })
    }

    /// Why `peer` may not be at the other end of the channel, if it may not: another user, a
    /// process below medium integrity (a sandboxed one of the same user), or an AppContainer.
    pub fn refusal(peer: &Peer, user: &str) -> Option<String> {
        if peer.user != user {
            return Some(format!("it runs as {}, not as this user", peer.user));
        }
        if peer.integrity < MEDIUM_INTEGRITY {
            return Some(format!(
                "it runs at a low integrity level (0x{:x})",
                peer.integrity
            ));
        }
        if peer.app_container {
            return Some("it runs in an AppContainer".into());
        }
        if peer.restricted {
            return Some("it runs with a restricted token".into());
        }
        None
    }

    /// Why a peer elevated as `peer_elevated` may not be at the other end of a channel elevated as
    /// `channel_elevated`, if it may not: the server must be as elevated as the launch channel says
    /// (an elevated launch never hands itself to an unelevated app, nor the other way); a caller on
    /// the elevated channel must be elevated (the pipe's label already keeps others out). A caller
    /// on an unelevated channel may be elevated, as before (`refusal`).
    pub fn elevation_refusal(
        peer_elevated: bool,
        channel_elevated: bool,
        expect: Expect,
    ) -> Option<String> {
        match (expect, peer_elevated, channel_elevated) {
            (Expect::Server, true, false) => {
                Some("it runs elevated, and this launch does not".into())
            }
            (Expect::Server, false, true) | (Expect::Caller, false, true) => {
                Some("it does not run elevated, and this channel is the elevated one".into())
            }
            _ => None,
        }
    }

    /// Which program may be at the other end: the server must be this Termpaper (or the one
    /// `TERMPAPER_SPAWN_TRUST_SERVER` names, for a test's own server); a caller, a termpaper.exe.
    #[derive(Debug, Clone, Copy, PartialEq)]
    pub enum Expect {
        Server,
        Caller,
    }

    /// The test knob that names another server program a caller may trust: read by debug builds
    /// only (the integration tests'), never by a release Termpaper (`trusted_server`).
    pub const TRUST_SERVER: &str = "TERMPAPER_SPAWN_TRUST_SERVER";

    /// The other server program `TRUST_SERVER` names, in a debug build; in a release one, none.
    pub fn trusted_server(value: Option<std::ffi::OsString>) -> Option<PathBuf> {
        if cfg!(debug_assertions) {
            value.map(PathBuf::from)
        } else {
            None
        }
    }

    fn same_file(a: &Path, b: &Path) -> bool {
        let norm = |p: &Path| {
            std::fs::canonicalize(p)
                .unwrap_or_else(|_| p.to_path_buf())
                .to_string_lossy()
                .to_lowercase()
        };
        norm(a) == norm(b)
    }

    /// Why `image` may not be at the other end, `expect`ed as it is, if it may not.
    pub fn image_refusal(
        image: &Path,
        expect: Expect,
        own: &Path,
        trusted: Option<&Path>,
    ) -> Option<String> {
        let ok = match expect {
            Expect::Server => same_file(image, own) || trusted.is_some_and(|t| same_file(image, t)),
            Expect::Caller => {
                same_file(image, own)
                    || image
                        .file_name()
                        .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("termpaper.exe"))
            }
        };
        (!ok).then(|| format!("it runs {}, not Termpaper", image.display()))
    }

    /// This process's user, as a SID string.
    pub fn current_user() -> io::Result<String> {
        // SAFETY: GetCurrentProcess takes nothing; its pseudo handle needs no closing.
        user_sid(unsafe { GetCurrentProcess() })
    }

    /// Whether this process runs elevated.
    pub fn elevated() -> bool {
        // SAFETY: GetCurrentProcess takes nothing; its pseudo handle needs no closing.
        token_of(unsafe { GetCurrentProcess() }).is_ok_and(|token| token_elevated(token.0))
    }

    /// The user's runtime folder of Termpaper's (bash and zsh's startup files are not needed on
    /// Windows: no pane runs them there).
    pub fn private_dir(dir: &Path) -> io::Result<()> {
        std::fs::create_dir_all(dir)
    }

    /// This process's logon session (Remote Desktop, a second sign-in): each has its own app.
    pub fn current_session() -> io::Result<u32> {
        let mut session = 0;
        // SAFETY: `session` is a live out-pointer.
        if unsafe { ProcessIdToSessionId(std::process::id(), &mut session) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(session)
    }

    /// The channel `-w`/`-W` reach the app with `profile` (None: the user's) on: per user, in any
    /// session, so a caller in another one (OpenSSH's session 0, a scheduled task) opens its window
    /// on the user's desktop.
    pub fn channel(profile: Option<&Path>) -> io::Result<Channel> {
        Ok(Channel {
            address: PathBuf::from(format!(
                r"\\.\pipe\termpaper-{}-{}",
                current_user()?,
                leaf(profile)
            )),
            elevated: false,
        })
    }

    /// The channel a plain launch claims (`instance`): per user and per logon session, as the
    /// single-instance mutex was (`Local\`), so a launch in another session of the user's (Remote
    /// Desktop) gets an app of its own there, not a window in a session it cannot see; and per
    /// elevation (`launch_leaf`), so a launch run as administrator reaches only the elevated app.
    pub fn launch_channel() -> io::Result<Channel> {
        launch_channel_as(elevated())
    }

    /// `launch_channel` for a launch elevated as `elevated`.
    pub fn launch_channel_as(elevated: bool) -> io::Result<Channel> {
        Ok(Channel {
            address: PathBuf::from(format!(
                r"\\.\pipe\termpaper-{}-{}",
                current_user()?,
                launch_leaf(current_session()?, elevated, crate::IDENTIFIER)
            )),
            elevated,
        })
    }

    /// As `channel`: a pipe has no folder.
    pub fn channel_in(_runtime: &Path, profile: Option<&Path>) -> Channel {
        channel(profile).expect("this process's user")
    }

    /// Whether process `pid`, at the other end, may be (`refusal`): an error saying why not.
    fn trusted(pid: u32, what: &str, expect: Expect, elevated_channel: bool) -> io::Result<()> {
        let peer = process_peer(pid).map_err(|e| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("{what} (process {pid}) cannot be checked: {e}"),
            )
        })?;
        let own = std::env::current_exe()?;
        let trust = trusted_server(std::env::var_os(TRUST_SERVER));
        let why = refusal(&peer, &current_user()?)
            .or_else(|| elevation_refusal(peer.elevated, elevated_channel, expect))
            .or_else(|| image_refusal(&peer.image, expect, &own, trust.as_deref()));
        match why {
            None => Ok(()),
            Some(why) => Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("{what} (process {pid}) is not to be trusted: {why}"),
            )),
        }
    }

    /// One end of a connection. Its handle is synchronous: one thread reads it or writes it at a
    /// time (Windows runs I/O on such a handle one call after another).
    pub struct Conn {
        file: std::fs::File,
        /// The process at the other end.
        pub peer: u32,
    }

    impl Conn {
        pub fn try_clone(&self) -> io::Result<Conn> {
            Ok(Conn {
                file: self.file.try_clone()?,
                peer: self.peer,
            })
        }

        pub fn shutdown(&self) {}

        pub fn raw_handle(&self) -> RawHandle {
            self.file.as_raw_handle()
        }

        /// The end of a connection a process inherited (the waiter `-W` leaves).
        ///
        /// # Safety
        /// `handle` must be an open pipe handle this process owns and nothing else uses.
        pub unsafe fn from_inherited(handle: RawHandle) -> Conn {
            Conn {
                file: std::fs::File::from_raw_handle(handle),
                peer: 0,
            }
        }
    }

    impl Read for Conn {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            match self.file.read(buf) {
                // The other end closed the pipe: the end of the stream.
                Err(e) if e.raw_os_error() == Some(109) => Ok(0),
                r => r,
            }
        }
    }

    impl Write for Conn {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.file.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.file.flush()
        }
    }

    /// How many callers may connect at once, before the app takes them (its listener exists from
    /// the launch's start, its server from its setup, seconds later): each waits on an instance of
    /// its own, and more wait for one (ERROR_PIPE_BUSY).
    pub const WAITING_CALLERS: usize = 8;

    /// The pipe's name and DACL, which every instance is made with.
    struct Pipe {
        name: Vec<u16>,
        /// The elevated launch channel's (`Channel::elevated`): its callers must be elevated.
        elevated: bool,
        /// The DACL's descriptor (LocalFree'd on drop).
        descriptor: *mut std::ffi::c_void,
    }

    // SAFETY: the descriptor is only read (by CreateNamedPipeW) once made, and freed once, on drop.
    unsafe impl Send for Pipe {}
    unsafe impl Sync for Pipe {}

    impl Drop for Pipe {
        fn drop(&mut self) {
            // SAFETY: `descriptor` was LocalAlloc'd by ConvertStringSecurityDescriptorToSecurityDescriptorW and is freed only here.
            unsafe { LocalFree(self.descriptor) };
        }
    }

    impl Pipe {
        fn instance(&self, first: bool) -> io::Result<Handle> {
            let security = SecurityAttributes {
                length: std::mem::size_of::<SecurityAttributes>() as u32,
                descriptor: self.descriptor,
                inherit: 0,
            };
            let flags = PIPE_ACCESS_DUPLEX
                | if first {
                    FILE_FLAG_FIRST_PIPE_INSTANCE
                } else {
                    0
                };
            // SAFETY: `name` is NUL-terminated; `security` and its descriptor live through the call.
            let h = unsafe {
                CreateNamedPipeW(
                    self.name.as_ptr(),
                    flags,
                    PIPE_REJECT_REMOTE_CLIENTS,
                    PIPE_UNLIMITED_INSTANCES,
                    BUFFER,
                    BUFFER,
                    0,
                    &security,
                )
            };
            if h == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(h)
        }

        /// Waits for a caller on instance `pipe`: the instance (closed when dropped), and whether
        /// one came.
        fn wait(&self, pipe: Handle) -> (std::fs::File, io::Result<()>) {
            // SAFETY: `pipe` is an instance this listener made and still owns; ownership passes to the File below.
            let connected = if unsafe { ConnectNamedPipe(pipe, std::ptr::null_mut()) } != 0 {
                Ok(())
            } else {
                match unsafe { GetLastError() } {
                    ERROR_PIPE_CONNECTED => Ok(()),
                    code => Err(io::Error::from_raw_os_error(code as i32)),
                }
            };
            (
                unsafe { std::fs::File::from_raw_handle(pipe as RawHandle) },
                connected,
            )
        }

        /// The caller on `file`, checked: one of this user's (else the instance is closed).
        fn check(&self, file: std::fs::File) -> io::Result<Conn> {
            let mut peer = 0;
            // SAFETY: `file` keeps the handle open for the call; `peer` is a live out-pointer.
            if unsafe { GetNamedPipeClientProcessId(file.as_raw_handle() as Handle, &mut peer) }
                == 0
            {
                return Err(io::Error::last_os_error());
            }
            trusted(peer, "a caller", Expect::Caller, self.elevated)?;
            Ok(Conn { file, peer })
        }
    }

    /// The pipe's instances, `WAITING_CALLERS` of them, each taken by a thread of its own once the
    /// app accepts (a synchronous pipe's ConnectNamedPipe waits for its own instance only), which
    /// makes the next one as soon as a caller is in, before the caller is checked or anything is
    /// closed: the pipe always has an instance, so its name is never free for another to take.
    ///
    /// Dropped before its first accept, it closes its instances (the name is free again). After
    /// it, the threads (blocked waiting for callers) and their instances last as long as the
    /// process: dropping it does not free the name. The app never drops its listener.
    pub struct Listener {
        pipe: std::sync::Arc<Pipe>,
        /// The instances made at bind, until the first accept hands them to their threads.
        ready: Mutex<Vec<Handle>>,
        /// What the threads took, once they run.
        taken: Mutex<Option<std::sync::mpsc::Receiver<io::Result<Conn>>>>,
        /// The threads' errors waiting to be taken, at most a few.
        errors: std::sync::Arc<Capped>,
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            for h in crate::session::lock(&self.ready).drain(..) {
                // SAFETY: these instances were never handed to a thread; each is closed once.
                unsafe { CloseHandle(h) };
            }
        }
    }

    impl Listener {
        pub fn bind(channel: &Channel) -> io::Result<Listener> {
            match (elevated(), channel.elevated) {
                (true, false) => {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "an elevated Termpaper takes no requests from unelevated programs (it \
                         would run them elevated)",
                    ))
                }
                (false, true) => {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "only an elevated Termpaper serves the elevated launch channel",
                    ))
                }
                _ => {}
            }
            // The elevated channel's pipe: a High mandatory label, no read up and no write up, so
            // an unelevated process (medium integrity) cannot open it at all.
            let label = if channel.elevated {
                "S:(ML;;NWNR;;;HI)"
            } else {
                ""
            };
            let sddl = wide(std::ffi::OsStr::new(&format!(
                "D:P(A;;GA;;;{})(A;;GA;;;SY){label}",
                current_user()?
            )));
            let mut descriptor = std::ptr::null_mut();
            // SAFETY: `sddl` is NUL-terminated; `descriptor` receives a LocalAlloc'd descriptor, which `Pipe` owns from here.
            if unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    sddl.as_ptr(),
                    1,
                    &mut descriptor,
                    std::ptr::null_mut(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            let pipe = std::sync::Arc::new(Pipe {
                name: wide(channel.address.as_os_str()),
                elevated: channel.elevated,
                descriptor,
            });
            let listener = Listener {
                pipe: pipe.clone(),
                ready: Mutex::new(Vec::new()),
                taken: Mutex::new(None),
                errors: std::sync::Arc::new(Capped::new(WAITING_CALLERS)),
            };
            let first = pipe.instance(true)?;
            crate::session::lock(&listener.ready).push(first);
            for _ in 1..WAITING_CALLERS {
                let more = pipe.instance(false)?;
                crate::session::lock(&listener.ready).push(more);
            }
            Ok(listener)
        }

        /// The next connection: one from this user only (another's is closed, and an error).
        pub fn accept(&self) -> io::Result<Conn> {
            let mut taken = crate::session::lock(&self.taken);
            let taken = taken.get_or_insert_with(|| {
                let (tx, rx) = std::sync::mpsc::channel();
                for first in crate::session::lock(&self.ready).drain(..) {
                    let (pipe, tx, errors) = (self.pipe.clone(), tx.clone(), self.errors.clone());
                    std::thread::spawn(move || {
                        const BACKOFF: std::time::Duration = std::time::Duration::from_millis(50);
                        let (mut next, mut backoff) = (Ok(first), BACKOFF);
                        loop {
                            let got = match next {
                                Ok(h) => {
                                    let (instance, connected) = pipe.wait(h);
                                    // The next caller's instance, before this one is looked at
                                    // or closed.
                                    next = pipe.instance(false);
                                    match connected {
                                        Ok(()) => pipe.check(instance),
                                        Err(e) => Err(e),
                                    }
                                }
                                Err(e) => {
                                    // A failing pipe must not spin: longer each time, to 1 s.
                                    std::thread::sleep(backoff);
                                    backoff = (backoff * 2).min(std::time::Duration::from_secs(1));
                                    next = pipe.instance(false);
                                    Err(e)
                                }
                            };
                            if next.is_ok() {
                                backoff = BACKOFF;
                            }
                            let sent = match got {
                                Ok(conn) => tx.send(Ok(conn)),
                                Err(e) if errors.admit() => tx.send(Err(e)),
                                Err(_) => Ok(()),
                            };
                            if sent.is_err() {
                                if let Ok(h) = next {
                                    // SAFETY: the next instance was never handed out; it is closed once as the thread ends.
                                    unsafe { CloseHandle(h) };
                                }
                                return;
                            }
                        }
                    });
                }
                rx
            });
            match taken.recv() {
                Ok(Ok(conn)) => Ok(conn),
                Ok(Err(e)) => Err(self.errors.taken(e)),
                Err(_) => Err(io::Error::other("the channel's instances are gone")),
            }
        }
    }

    /// How long a caller waits on a pipe whose every instance is taken: as long as a started app
    /// has to start listening (`client::START_WAIT`), as an app still starting serves only from
    /// its setup.
    pub const BUSY_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

    /// Connects to `channel`, if an app of this user's listens there.
    pub fn connect(channel: &Channel) -> io::Result<Conn> {
        let name = wide(channel.address.as_os_str());
        let deadline = std::time::Instant::now() + BUSY_WAIT;
        loop {
            // SAFETY: `name` is NUL-terminated; the handle is checked and owned by `file` below.
            let h = unsafe {
                CreateFileW(
                    name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                    0,
                )
            };
            if h == INVALID_HANDLE_VALUE {
                let e = io::Error::last_os_error();
                if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) {
                    if std::time::Instant::now() >= deadline {
                        return Err(io::Error::new(
                            io::ErrorKind::TimedOut,
                            "the app's channel stayed busy",
                        ));
                    }
                    // SAFETY: `name` is NUL-terminated.
                    unsafe { WaitNamedPipeW(name.as_ptr(), 2000) };
                    continue;
                }
                return Err(e);
            }
            // SAFETY: `h` is a valid handle nothing else owns.
            let file = unsafe { std::fs::File::from_raw_handle(h as RawHandle) };
            let mut peer = 0;
            // SAFETY: `file` keeps `h` open; `peer` is a live out-pointer.
            if unsafe { GetNamedPipeServerProcessId(h, &mut peer) } == 0 {
                return Err(io::Error::last_os_error());
            }
            // Checked before anything is sent: another program of this user's, sandboxed, may
            // have made the pipe first, and the request carries the whole environment.
            trusted(
                peer,
                "another program holds Termpaper's channel: it",
                Expect::Server,
                channel.elevated,
            )?;
            return Ok(Conn { file, peer });
        }
    }

    pub fn nobody_listens(e: &io::Error) -> bool {
        e.kind() == io::ErrorKind::NotFound
    }

    /// Whether a bind failed because the pipe exists (an app listens, so a launch hands itself to
    /// it): FILE_FLAG_FIRST_PIPE_INSTANCE's ERROR_ACCESS_DENIED.
    pub fn taken(e: &io::Error) -> bool {
        e.raw_os_error() == Some(5)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};

    #[test]
    fn a_profile_gets_a_channel_of_its_own() {
        // By name only: the user's own channel is never touched by a test.
        let a = leaf(Some(Path::new("/profiles/a")));
        assert_ne!(leaf(None), a);
        assert_ne!(a, leaf(Some(Path::new("/profiles/b"))));
        assert_eq!(a, leaf(Some(Path::new("/profiles/a/"))));
        assert_eq!(profile_key(Path::new("/profiles/a")).len(), 16);
    }

    #[test]
    fn another_identity_gets_channels_of_its_own() {
        // Termpaper's own keeps the plain names; the install tests' identity never shares them.
        assert_eq!(leaf_of(OWN_IDENTIFIER, None), "spawn");
        assert_eq!(identity_suffix(OWN_IDENTIFIER), "");
        let test = "com.termpaper.installtest";
        assert_eq!(leaf_of(test, None), "spawn-com.termpaper.installtest");
        assert_ne!(
            leaf_of(test, Some(Path::new("/profiles/a"))),
            leaf_of(OWN_IDENTIFIER, Some(Path::new("/profiles/a")))
        );
        assert_eq!(identity_suffix("a/b c"), "-a_b_c");
    }

    #[test]
    #[cfg(windows)]
    fn only_this_users_unsandboxed_programs_are_trusted() {
        let me = this_process().unwrap();
        assert_eq!(refusal(&me, &me.user), None, "{me:?}");
        assert!(!me.restricted);
        assert!(me.image.is_absolute());
        let restricted = Peer {
            restricted: true,
            ..me.clone()
        };
        assert!(refusal(&restricted, &me.user)
            .unwrap()
            .contains("restricted"));
        let low = Peer {
            integrity: 0x1000,
            ..me.clone()
        };
        assert!(refusal(&low, &me.user).unwrap().contains("low integrity"));
        let boxed = Peer {
            app_container: true,
            ..me.clone()
        };
        assert!(refusal(&boxed, &me.user).unwrap().contains("AppContainer"));
        let other = Peer {
            user: "S-1-5-21-1-2-3-1001".into(),
            ..me.clone()
        };
        assert!(refusal(&other, &me.user)
            .unwrap()
            .contains("not as this user"));
        let high = Peer {
            integrity: 0x3000,
            ..me.clone()
        };
        assert_eq!(
            refusal(&high, &me.user),
            None,
            "an elevated caller is the user's"
        );
    }

    #[test]
    #[cfg(windows)]
    fn a_profiles_key_ignores_case_on_windows() {
        assert_eq!(
            profile_key(Path::new(r"C:\Temp\P")),
            profile_key(Path::new(r"c:\temp\p"))
        );
    }

    #[test]
    #[cfg(unix)]
    fn the_runtime_folder_is_only_a_private_ones() {
        let all = |_: &Path| true;
        let none = |_: &Path| false;
        let xdg = Some(PathBuf::from("/run/user/1000"));
        let darwin = Some(PathBuf::from("/var/folders/x/T/"));
        let tmp = PathBuf::from("/tmp/termpaper-501");
        let got = runtime_candidates(xdg.clone(), darwin.clone(), 501, all);
        assert_eq!(got.last(), Some(&tmp));
        assert!(got.contains(&PathBuf::from("/var/folders/x/T/termpaper")));
        if !cfg!(target_os = "macos") {
            assert_eq!(got[0], PathBuf::from("/run/user/1000/termpaper"));
        }
        // An XDG_RUNTIME_DIR or temporary folder others may enter (WSLg's is 0777) is passed over.
        assert_eq!(
            runtime_candidates(xdg, darwin, 501, none),
            vec![tmp.clone()]
        );
        assert_eq!(
            runtime_candidates(Some("relative".into()), None, 501, all),
            vec![tmp]
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_refused_folder_says_whose_it_is() {
        let e = is_private(Path::new("/")).unwrap_err();
        assert!(e.to_string().contains("of user 0"), "{e}");
    }

    #[test]
    #[cfg(unix)]
    fn a_folder_others_may_enter_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("termpaper-private-{}", std::process::id()));
        private_dir(&dir).unwrap();
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            private_dir(&dir).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        std::fs::remove_dir(&dir).unwrap();
        let link =
            std::env::temp_dir().join(format!("termpaper-private-link-{}", std::process::id()));
        std::os::unix::fs::symlink("/tmp", &link).unwrap();
        assert!(
            private_dir(&link).is_err(),
            "a link is not the folder itself"
        );
        std::fs::remove_file(&link).unwrap();
    }

    /// A channel of a test's own (a profile no app has).
    /// A runtime folder of the tests' own, never the user's.
    pub(crate) fn test_runtime() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("termpaper-run-test-{}", std::process::id()));
        private_dir(&dir).unwrap();
        dir
    }

    fn test_channel(name: &str) -> Gone {
        let profile =
            std::env::temp_dir().join(format!("termpaper-channel-{name}-{}", std::process::id()));
        Gone(channel_in(&test_runtime(), Some(&profile)))
    }

    /// A test's channel, its socket removed at the end.
    struct Gone(Channel);

    impl std::ops::Deref for Gone {
        type Target = Channel;
        fn deref(&self) -> &Channel {
            &self.0
        }
    }

    impl Drop for Gone {
        fn drop(&mut self) {
            self.0.remove();
        }
    }

    #[test]
    fn a_client_reaches_the_listener_and_both_talk() {
        let ch = test_channel("talk");
        let listener = Listener::bind(&ch).unwrap();
        let server = std::thread::spawn(move || {
            let conn = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut conn = conn;
            conn.write_all(format!("got {line}").as_bytes()).unwrap();
        });
        let mut conn = connect(&ch).unwrap();
        conn.write_all(b"hello\n").unwrap();
        let mut reply = String::new();
        BufReader::new(conn).read_line(&mut reply).unwrap();
        assert_eq!(reply, "got hello\n");
        server.join().unwrap();
    }

    #[test]
    fn with_no_listener_nobody_listens() {
        let e = connect(&test_channel("none")).err().unwrap();
        assert!(nobody_listens(&e), "{e}");
    }

    #[test]
    fn a_second_listener_on_a_live_channel_is_refused() {
        let ch = test_channel("twice");
        let _first = Listener::bind(&ch).unwrap();
        assert!(Listener::bind(&ch).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn a_socket_left_by_a_gone_app_is_replaced_and_kept_private() {
        use std::os::unix::fs::PermissionsExt;
        let ch = test_channel("stale");
        drop(Listener::bind(&ch).unwrap());
        assert!(
            ch.address.exists(),
            "the socket file stays after its listener"
        );
        let _again = Listener::bind(&ch).unwrap();
        let mode = std::fs::metadata(&ch.address).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let dir = std::fs::metadata(ch.address.parent().unwrap())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(dir & 0o777, 0o700);
        let _ = std::fs::remove_file(&ch.address);
    }

    #[test]
    #[cfg(unix)]
    fn a_probe_that_fails_unrefused_never_takes_a_live_socket() {
        use super::unix::PROBE_FAILS;
        let ch = test_channel("probe-fails");
        let live = Listener::bind(&ch).unwrap();
        // Out of descriptors (or anything but a refusal): the bind fails so, and the app's socket stays.
        PROBE_FAILS.with(|f| f.borrow_mut().push(io::ErrorKind::Other));
        let e = Listener::bind(&ch).err().expect("no second listener");
        assert_eq!(e.kind(), io::ErrorKind::Other, "{e}");
        assert!(ch.address.exists(), "the live socket is kept");
        // Interrupted: tried again, and the app is found.
        PROBE_FAILS.with(|f| f.borrow_mut().push(io::ErrorKind::Interrupted));
        assert!(taken(&Listener::bind(&ch).err().expect("found")));
        // The first listener still has its socket: a launch reaches it.
        let conn = connect(&ch).unwrap();
        drop(conn);
        live.accept().unwrap();
        // Refused (nobody listens any more): the socket left behind is replaced.
        drop(live);
        let _again = Listener::bind(&ch).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn only_a_debug_build_reads_the_trust_knob() {
        let named = trusted_server(Some(r"C:\test\server.exe".into()));
        if cfg!(debug_assertions) {
            assert_eq!(named, Some(PathBuf::from(r"C:\test\server.exe")));
        } else {
            assert_eq!(named, None, "a release Termpaper never reads it");
        }
        assert_eq!(trusted_server(None), None);
    }

    #[test]
    #[cfg(windows)]
    fn only_termpaper_is_at_the_other_end() {
        let own = std::env::current_exe().unwrap();
        let other = Path::new(r"C:\Windows\System32\notepad.exe");
        assert_eq!(image_refusal(&own, Expect::Server, &own, None), None);
        assert!(image_refusal(other, Expect::Server, &own, None).is_some());
        assert_eq!(
            image_refusal(other, Expect::Server, &own, Some(other)),
            None,
            "a test's own server"
        );
        let caller = Path::new(r"C:\Program Files\Termpaper\Termpaper.exe");
        assert_eq!(image_refusal(caller, Expect::Caller, &own, None), None);
        assert!(image_refusal(other, Expect::Caller, &own, None).is_some());
    }

    #[test]
    #[cfg(windows)]
    fn the_spawn_pipe_is_the_users_and_the_launch_pipe_the_sessions() {
        // -w/-W: per user, from any session.
        let spawn = channel(None)
            .unwrap()
            .address
            .to_string_lossy()
            .into_owned();
        assert!(spawn.starts_with(r"\\.\pipe\termpaper-S-1-"), "{spawn}");
        assert!(spawn.ends_with("-spawn"), "{spawn}");
        let user = current_user().unwrap();
        assert_eq!(spawn, format!(r"\\.\pipe\termpaper-{user}-spawn"));
        // A plain launch: per user and logon session (and elevation: its own test below).
        let launch = launch_channel_as(false)
            .unwrap()
            .address
            .to_string_lossy()
            .into_owned();
        let session = current_session().unwrap();
        assert_eq!(
            launch,
            format!(r"\\.\pipe\termpaper-{user}-{session}-launch")
        );
    }

    #[test]
    fn an_elevated_launch_names_a_launch_channel_of_its_own() {
        // Termpaper's own unelevated name is as it was; the elevated one differs only in the mark.
        assert_eq!(launch_leaf(1, false, OWN_IDENTIFIER), "1-launch");
        assert_eq!(launch_leaf(1, true, OWN_IDENTIFIER), "1-launch-elevated");
        let test = "com.termpaper.installtest";
        assert_eq!(
            launch_leaf(2, true, test),
            "2-launch-elevated-com.termpaper.installtest"
        );
        assert_ne!(launch_leaf(2, true, test), launch_leaf(2, false, test));
        // Never another session's.
        assert_ne!(
            launch_leaf(1, true, OWN_IDENTIFIER),
            launch_leaf(2, true, OWN_IDENTIFIER)
        );
    }

    #[test]
    #[cfg(windows)]
    fn the_elevated_and_unelevated_launch_pipes_differ() {
        let plain = launch_channel_as(false).unwrap();
        let admin = launch_channel_as(true).unwrap();
        assert!(!plain.elevated);
        assert!(admin.elevated);
        assert_ne!(plain.address, admin.address);
        let user = current_user().unwrap();
        let session = current_session().unwrap();
        assert_eq!(
            admin.address.to_string_lossy(),
            format!(r"\\.\pipe\termpaper-{user}-{session}-launch-elevated")
        );
        // This run's own is the one of its elevation.
        let own = launch_channel().unwrap();
        assert_eq!(own.elevated, elevated());
        assert_eq!(own, launch_channel_as(elevated()).unwrap());
        // -w/-W's channel is never the elevated one.
        assert!(!channel(None).unwrap().elevated);
    }

    #[test]
    #[cfg(windows)]
    fn a_launch_hands_itself_only_to_an_app_of_its_own_elevation() {
        use Expect::{Caller, Server};
        assert_eq!(elevation_refusal(false, false, Server), None);
        assert_eq!(elevation_refusal(true, true, Server), None);
        // An unelevated launch never reaches an elevated app, nor an elevated one an unelevated app.
        assert!(elevation_refusal(true, false, Server)
            .unwrap()
            .contains("runs elevated"));
        assert!(elevation_refusal(false, true, Server)
            .unwrap()
            .contains("does not run elevated"));
        // The elevated channel's callers are elevated; the unelevated one's may be, as before.
        assert!(elevation_refusal(false, true, Caller).is_some());
        assert_eq!(elevation_refusal(true, true, Caller), None);
        assert_eq!(elevation_refusal(true, false, Caller), None);
        assert_eq!(elevation_refusal(false, false, Caller), None);
        let me = this_process().unwrap();
        assert_eq!(me.elevated, elevated());
    }

    #[test]
    #[cfg(windows)]
    fn an_app_serves_only_the_launch_channel_of_its_own_elevation() {
        // Pipes of the test's own, never the user's.
        let name = |what: &str| {
            PathBuf::from(format!(
                r"\\.\pipe\termpaper-test-{what}-{}",
                std::process::id()
            ))
        };
        let wrong = Channel {
            address: name("other-elevation"),
            elevated: !elevated(),
        };
        let Err(e) = Listener::bind(&wrong) else {
            panic!("bound the other elevation's channel");
        };
        assert_eq!(e.kind(), io::ErrorKind::PermissionDenied, "{e}");
        assert!(!taken(&e), "not a channel some app holds: {e}");
        let right = Channel {
            address: name("own-elevation"),
            elevated: elevated(),
        };
        drop(Listener::bind(&right).unwrap());
    }

    #[test]
    fn a_listeners_errors_wait_a_few_at_a_time_and_the_rest_are_counted() {
        let errors = Capped::new(2);
        let e = || io::Error::other("no instance");
        assert!(errors.admit());
        assert!(errors.admit());
        assert!(!errors.admit());
        assert!(!errors.admit());
        let first = errors.taken(e()).to_string();
        assert!(first.contains("and 2 more like it"), "{first}");
        assert_eq!(errors.taken(e()).to_string(), "no instance");
        assert!(errors.admit(), "room again once taken");
    }

    #[test]
    fn callers_connect_at_once_before_the_app_takes_them() {
        // The app listens from its launch's start but serves from its setup: launches meanwhile wait
        // on the channel, none of them busy (a busy pipe gives up after 20 s).
        let ch = test_channel("waiting");
        let listener = Listener::bind(&ch).unwrap();
        let started = std::time::Instant::now();
        let mut callers: Vec<Conn> = (0..4).map(|_| connect(&ch).unwrap()).collect();
        assert!(
            started.elapsed() < std::time::Duration::from_secs(1),
            "took {:?}",
            started.elapsed()
        );
        for (i, c) in callers.iter_mut().enumerate() {
            c.write_all(format!("caller {i}\n").as_bytes()).unwrap();
        }
        let mut heard: Vec<String> = (0..4)
            .map(|_| {
                let conn = listener.accept().unwrap();
                let mut line = String::new();
                BufReader::new(conn).read_line(&mut line).unwrap();
                line
            })
            .collect();
        heard.sort();
        assert_eq!(
            heard,
            ["caller 0\n", "caller 1\n", "caller 2\n", "caller 3\n"]
        );
    }
}
