//! The local channel `termpaper -w`/`-W` reaches the running app through, the user's alone.
//!
//! Linux and macOS: a Unix domain socket in a folder of the user's own, made mode 0700 and refused
//! unless it is a real folder the user owns that no one else can enter (`$XDG_RUNTIME_DIR/termpaper`
//! on Linux, the user's temporary folder on macOS, else `/tmp/termpaper-<uid>`); the socket is mode
//! 0600, and each side checks the other's user id (`SO_PEERCRED`, `getpeereid`). Windows: a named
//! pipe whose name carries the user's SID, made with a DACL that lets in that user alone, refusing
//! remote clients, the first instance made with FILE_FLAG_FIRST_PIPE_INSTANCE (so a pipe someone
//! else made first is never served on), and each side checks the other process's user (the client
//! connects at the identification level only). An elevated app listens on no pipe: an unelevated
//! caller would run commands elevated through it.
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
}

impl Channel {
    /// Removes the socket a listener left (Linux, macOS; a pipe goes with its handles): for a
    /// channel of a test's own, at its end.
    pub fn remove(&self) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileTypeExt;
            if std::fs::symlink_metadata(&self.address).is_ok_and(|m| m.file_type().is_socket()) {
                let _ = std::fs::remove_file(&self.address);
            }
        }
    }
}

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

/// The channel's file name (Unix) or the end of its pipe name (Windows).
fn leaf(profile: Option<&Path>) -> String {
    match profile {
        None => "spawn".to_string(),
        Some(p) => format!("spawn-{}", profile_key(p)),
    }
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

    /// The user's runtime folder of Termpaper's: private (`private_dir`), made if missing.
    pub fn runtime_dir() -> io::Result<PathBuf> {
        let dir = runtime_dir_from(
            std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from),
            darwin_temp_dir(),
            unsafe { libc::geteuid() },
        );
        private_dir(&dir)?;
        Ok(dir)
    }

    /// `$XDG_RUNTIME_DIR/termpaper` when it is set (Linux), else the user's temporary folder
    /// (macOS), else `/tmp/termpaper-<uid>`.
    pub fn runtime_dir_from(
        xdg: Option<PathBuf>,
        darwin_temp: Option<PathBuf>,
        uid: u32,
    ) -> PathBuf {
        if let Some(xdg) = xdg.filter(|p| p.is_absolute() && !cfg!(target_os = "macos")) {
            return xdg.join("termpaper");
        }
        if let Some(temp) = darwin_temp.filter(|p| p.is_absolute()) {
            return temp.join("termpaper");
        }
        PathBuf::from(format!("/tmp/termpaper-{uid}"))
    }

    #[cfg(target_os = "macos")]
    fn darwin_temp_dir() -> Option<PathBuf> {
        let mut buf = vec![0u8; 1024];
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
        let meta = std::fs::symlink_metadata(dir)?;
        let uid = unsafe { libc::geteuid() };
        if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("{} is not a private folder of this user's", dir.display()),
            ));
        }
        Ok(())
    }

    /// The channel of the app with `profile` (None: the user's).
    pub fn channel(profile: Option<&Path>) -> io::Result<Channel> {
        Ok(Channel {
            address: runtime_dir()?.join(format!("{}.sock", leaf(profile))),
        })
    }

    /// The user id of the process at the other end.
    fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
        let fd = stream.as_raw_fd();
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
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
            if unsafe { libc::getpeereid(fd, &mut uid, &mut gid) } != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(uid)
        }
    }

    fn same_user(stream: &UnixStream) -> io::Result<()> {
        let uid = peer_uid(stream)?;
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
        /// still listens on is not (`AddrInUse`).
        pub fn bind(channel: &Channel) -> io::Result<Listener> {
            let path = &channel.address;
            if let Some(dir) = path.parent() {
                private_dir(dir)?;
            }
            if std::fs::symlink_metadata(path).is_ok() {
                if UnixStream::connect(path).is_ok() {
                    return Err(io::Error::new(
                        io::ErrorKind::AddrInUse,
                        format!("another Termpaper listens on {}", path.display()),
                    ));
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

    /// Connects to `channel`, if an app of this user's listens there.
    pub fn connect(channel: &Channel) -> io::Result<Conn> {
        if let Some(dir) = channel.address.parent() {
            private_dir(dir)?;
        }
        let stream = UnixStream::connect(&channel.address)?;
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
        fn GetLastError() -> u32;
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
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const BUFFER: u32 = 64 * 1024;

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain([0]).collect()
    }

    struct Owned(Handle);
    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// A token's information of `class`, in u64s (so pointers inside are aligned; they point into it).
    fn token_info(token: Handle, class: u32) -> io::Result<Vec<u64>> {
        let mut needed = 0u32;
        unsafe { GetTokenInformation(token, class, std::ptr::null_mut(), 0, &mut needed) };
        if needed == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
        let size = (buf.len() * 8) as u32;
        if unsafe { GetTokenInformation(token, class, buf.as_mut_ptr().cast(), size, &mut needed) }
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(buf)
    }

    fn token_of(process: Handle) -> io::Result<Owned> {
        let mut token = 0;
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
        if unsafe { ConvertSidToStringSidW(sid, &mut out) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let len = (0..).take_while(|&i| unsafe { *out.add(i) } != 0).count();
        let text = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(out, len) });
        unsafe { LocalFree(out.cast()) };
        drop(info);
        Ok(text)
    }

    fn process_user(pid: u32) -> io::Result<String> {
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process == 0 {
            return Err(io::Error::last_os_error());
        }
        let process = Owned(process);
        user_sid(process.0)
    }

    /// This process's user, as a SID string.
    pub fn current_user() -> io::Result<String> {
        user_sid(unsafe { GetCurrentProcess() })
    }

    /// Whether this process runs elevated.
    pub fn elevated() -> bool {
        let Ok(token) = token_of(unsafe { GetCurrentProcess() }) else {
            return false;
        };
        // TOKEN_ELEVATION: one u32, TokenIsElevated.
        token_info(token.0, TOKEN_ELEVATION)
            .map(|info| info.first().is_some_and(|&w| w & 0xffff_ffff != 0))
            .unwrap_or(false)
    }

    /// The user's runtime folder of Termpaper's (bash and zsh's startup files are not needed on
    /// Windows: no pane runs them there).
    pub fn private_dir(dir: &Path) -> io::Result<()> {
        std::fs::create_dir_all(dir)
    }

    pub fn channel(profile: Option<&Path>) -> io::Result<Channel> {
        Ok(Channel {
            address: PathBuf::from(format!(
                r"\\.\pipe\termpaper-{}-{}",
                current_user()?,
                leaf(profile)
            )),
        })
    }

    fn same_user(pid: u32) -> io::Result<()> {
        let theirs = process_user(pid)?;
        if theirs != current_user()? {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("the other end is user {theirs}, not this one"),
            ));
        }
        Ok(())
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

    pub struct Listener {
        name: Vec<u16>,
        /// The DACL's descriptor (LocalFree'd on drop).
        descriptor: *mut std::ffi::c_void,
        /// The instance the next client connects to.
        next: Mutex<Option<Handle>>,
    }

    // The descriptor is only read, by CreateNamedPipeW.
    unsafe impl Send for Listener {}
    unsafe impl Sync for Listener {}

    impl Drop for Listener {
        fn drop(&mut self) {
            if let Some(h) = crate::session::lock(&self.next).take() {
                unsafe { CloseHandle(h) };
            }
            unsafe { LocalFree(self.descriptor) };
        }
    }

    impl Listener {
        pub fn bind(channel: &Channel) -> io::Result<Listener> {
            if elevated() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "an elevated Termpaper takes no requests (it would run them elevated)",
                ));
            }
            let sddl = wide(std::ffi::OsStr::new(&format!(
                "D:P(A;;GA;;;{})",
                current_user()?
            )));
            let mut descriptor = std::ptr::null_mut();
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
            let listener = Listener {
                name: wide(channel.address.as_os_str()),
                descriptor,
                next: Mutex::new(None),
            };
            let first = listener.instance(true)?;
            *crate::session::lock(&listener.next) = Some(first);
            Ok(listener)
        }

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

        /// The next connection: one from this user only (another's is closed, and an error).
        pub fn accept(&self) -> io::Result<Conn> {
            let pipe = match crate::session::lock(&self.next).take() {
                Some(h) => h,
                None => self.instance(false)?,
            };
            let connected = unsafe { ConnectNamedPipe(pipe, std::ptr::null_mut()) } != 0
                || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
            // The next client's instance, before this one is looked at.
            if let Ok(next) = self.instance(false) {
                *crate::session::lock(&self.next) = Some(next);
            }
            let file = unsafe { std::fs::File::from_raw_handle(pipe as RawHandle) };
            if !connected {
                return Err(io::Error::last_os_error());
            }
            let mut peer = 0;
            if unsafe { GetNamedPipeClientProcessId(pipe, &mut peer) } == 0 {
                return Err(io::Error::last_os_error());
            }
            same_user(peer)?;
            Ok(Conn { file, peer })
        }
    }

    /// Connects to `channel`, if an app of this user's listens there.
    pub fn connect(channel: &Channel) -> io::Result<Conn> {
        let name = wide(channel.address.as_os_str());
        for _ in 0..10 {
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
                    unsafe { WaitNamedPipeW(name.as_ptr(), 2000) };
                    continue;
                }
                return Err(e);
            }
            let file = unsafe { std::fs::File::from_raw_handle(h as RawHandle) };
            let mut peer = 0;
            if unsafe { GetNamedPipeServerProcessId(h, &mut peer) } == 0 {
                return Err(io::Error::last_os_error());
            }
            same_user(peer)?;
            return Ok(Conn { file, peer });
        }
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "the app's channel stayed busy",
        ))
    }

    pub fn nobody_listens(e: &io::Error) -> bool {
        e.kind() == io::ErrorKind::NotFound
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};

    #[test]
    fn a_profile_gets_a_channel_of_its_own() {
        let user = channel(None).unwrap();
        let a = channel(Some(Path::new("/profiles/a"))).unwrap();
        let b = channel(Some(Path::new("/profiles/b"))).unwrap();
        assert_ne!(user, a);
        assert_ne!(a, b);
        assert_eq!(a, channel(Some(Path::new("/profiles/a/"))).unwrap());
        assert_eq!(profile_key(Path::new("/profiles/a")).len(), 16);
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
    fn the_runtime_folder_is_the_users_own() {
        let uid = 501;
        assert_eq!(
            runtime_dir_from(None, None, uid),
            PathBuf::from("/tmp/termpaper-501")
        );
        assert_eq!(
            runtime_dir_from(None, Some(PathBuf::from("/var/folders/x/T/")), uid),
            PathBuf::from("/var/folders/x/T/termpaper")
        );
        if !cfg!(target_os = "macos") {
            assert_eq!(
                runtime_dir_from(Some(PathBuf::from("/run/user/1000")), None, uid),
                PathBuf::from("/run/user/1000/termpaper")
            );
        }
        assert_eq!(
            runtime_dir_from(Some(PathBuf::from("relative")), None, uid),
            PathBuf::from("/tmp/termpaper-501")
        );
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
    fn test_channel(name: &str) -> Gone {
        let profile =
            std::env::temp_dir().join(format!("termpaper-channel-{name}-{}", std::process::id()));
        Gone(channel(Some(&profile)).unwrap())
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
    #[cfg(windows)]
    fn the_pipe_is_named_for_the_user() {
        let ch = channel(None).unwrap();
        let name = ch.address.to_string_lossy().into_owned();
        assert!(name.starts_with(r"\\.\pipe\termpaper-S-1-"), "{name}");
        assert!(name.ends_with("-spawn"));
    }
}
