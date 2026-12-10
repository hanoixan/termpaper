//! Termpaper's own ConPTY layer (Windows), in place of portable-pty's, which keeps a pseudo console's
//! handles to itself: a restart that keeps the shells (restart.rs) hands each pane's console to the
//! next app, and that needs every handle the console is.
//!
//! A pseudo console is the handles ConPTY makes for it (src/winconpty in microsoft/terminal: the
//! `PseudoConsole` an HPCON points to): the signal pipe (`hSignal`, the host's out-of-band channel),
//! the reference handle (`hPtyReference`: while one is open the host stays), and the host process
//! (`hConPtyProcess`, OpenConsole.exe); with the input and output pipes and the shell's process
//! handle. Once its shell has started, the console's handles are taken out of the HPCON (which then
//! goes, closing none of them), so a console made here and one taken over from another process are
//! the same thing: resized by writing ConPTY's resize message to the signal pipe (what
//! `ResizePseudoConsole` writes), closed by closing the signal pipe and the reference handle (what
//! `ClosePseudoConsole` does). ConPTY is Termpaper's own (src-tauri/conpty, a pinned version), so its
//! internal formats are pinned with it: `tests` checks both against the shipped files.
//!
//! The ConPTY files are run from a copy in the user's data folder (`files`), named by their content,
//! never from the install folder: a console host that outlives the app (a restart that keeps the
//! shells) must not hold the install folder's files, which an update replaces.
//!
//! The command line, environment block and folder of a shell are portable-pty's (its
//! cmdbuilder.rs, MIT, Wez Furlong), which it keeps to itself; copied here.

#![cfg(windows)]

use std::ffi::{c_void, OsStr, OsString};
use std::fs::File;
use std::io::{Error as IoError, Read, Result as IoResult, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use portable_pty::{Child, ChildKiller, CommandBuilder, ExitStatus, MasterPty, PtySize};

/// A Win32 handle, as the crate's other declarations of these functions have it.
type Handle = isize;

#[repr(C)]
#[derive(Clone, Copy)]
struct Coord {
    x: i16,
    y: i16,
}

#[repr(C)]
struct StartupInfoW {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    x: u32,
    y: u32,
    x_size: u32,
    y_size: u32,
    x_count_chars: u32,
    y_count_chars: u32,
    fill_attribute: u32,
    flags: u32,
    show_window: u16,
    reserved2_len: u16,
    reserved2: *mut u8,
    std_input: Handle,
    std_output: Handle,
    std_error: Handle,
}

#[repr(C)]
struct StartupInfoExW {
    startup: StartupInfoW,
    attributes: *mut c_void,
}

#[repr(C)]
struct ProcessInformation {
    process: Handle,
    thread: Handle,
    process_id: u32,
    thread_id: u32,
}

#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}

extern "system" {
    fn CreatePipe(
        read: *mut Handle,
        write: *mut Handle,
        attrs: *const SecurityAttributes,
        size: u32,
    ) -> i32;
    fn LoadLibraryExW(name: *const u16, file: Handle, flags: u32) -> Handle;
    fn GetModuleHandleW(name: *const u16) -> Handle;
    fn GetProcAddress(module: Handle, name: *const u8) -> *const c_void;
    fn WriteFile(
        file: Handle,
        buf: *const c_void,
        len: u32,
        written: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn CreateProcessW(
        app: *const u16,
        cmdline: *mut u16,
        process_attrs: *const c_void,
        thread_attrs: *const c_void,
        inherit: i32,
        flags: u32,
        env: *const c_void,
        cwd: *const u16,
        startup: *const StartupInfoW,
        info: *mut ProcessInformation,
    ) -> i32;
    fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *const c_void,
        size: usize,
        previous: *mut c_void,
        returned: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: *mut c_void);
    fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn TerminateProcess(process: Handle, code: u32) -> i32;
    fn GetProcessId(process: Handle) -> u32;
    fn GetHandleInformation(handle: Handle, flags: *mut u32) -> i32;
    fn GetFileType(file: Handle) -> u32;
}

const LOAD_WITH_ALTERED_SEARCH_PATH: u32 = 0x8;
const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
const STARTF_USESTDHANDLES: u32 = 0x100;
const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;
const STILL_ACTIVE: u32 = 259;
const INFINITE: u32 = 0xFFFF_FFFF;
const INVALID_HANDLE: Handle = -1;

/// portable-pty's flags: the shell starts where the pane's cursor is, sizes come as ConPTY expects
/// them from a terminal that reflows, and keys arrive in win32-input-mode.
const PSEUDOCONSOLE_INHERIT_CURSOR: u32 = 0x1;
const PSEUDOCONSOLE_RESIZE_QUIRK: u32 = 0x2;
const PSEUDOCONSOLE_WIN32_INPUT_MODE: u32 = 0x4;

/// ConPTY's resize message on the signal pipe (winconpty.h `PTY_SIGNAL_RESIZE_WINDOW`), followed by
/// the columns and rows, each an unsigned 16-bit number.
pub const PTY_SIGNAL_RESIZE_WINDOW: u16 = 8;

/// The resize message `ResizePseudoConsole` writes to the signal pipe for `cols` by `rows`.
pub fn resize_message(cols: u16, rows: u16) -> [u8; 6] {
    let mut m = [0u8; 6];
    m[..2].copy_from_slice(&PTY_SIGNAL_RESIZE_WINDOW.to_le_bytes());
    m[2..4].copy_from_slice(&cols.to_le_bytes());
    m[4..].copy_from_slice(&rows.to_le_bytes());
    m
}

type CreateFn = unsafe extern "system" fn(Coord, Handle, Handle, u32, *mut Handle) -> i32;
type CloseFn = unsafe extern "system" fn(Handle);

struct Functions {
    create: CreateFn,
    close: CloseFn,
    /// Where they came from, for the log.
    from: String,
}

// SAFETY: two function pointers into a module that is never unloaded, and a String: nothing tied to
// the thread that loaded them.
unsafe impl Send for Functions {}
// SAFETY: as for Send; nothing in it is ever mutated.
unsafe impl Sync for Functions {}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}

/// ConPTY's functions from `conpty.dll` in `dir` (its OpenConsole.exe beside it), else Windows' own.
fn load(dir: Option<&Path>) -> Result<Functions, IoError> {
    // SAFETY: every name passed is a NUL-terminated string alive for its call. The module loaded is
    // never freed, so the addresses stay valid for the process's life, and they are transmuted to
    // the signatures `CreatePseudoConsole` and `ClosePseudoConsole` are documented to have.
    unsafe {
        let mut module: Handle = 0;
        let mut from = String::from("kernel32");
        if let Some(dir) = dir {
            let path = dir.join("conpty.dll");
            if path.is_file() {
                module = LoadLibraryExW(
                    wide(path.as_os_str()).as_ptr(),
                    0,
                    LOAD_WITH_ALTERED_SEARCH_PATH,
                );
                if module != 0 {
                    from = path.display().to_string();
                }
            }
        }
        if module == 0 {
            module = GetModuleHandleW(wide(OsStr::new("kernel32.dll")).as_ptr());
        }
        let create = GetProcAddress(module, c"CreatePseudoConsole".as_ptr().cast());
        let close = GetProcAddress(module, c"ClosePseudoConsole".as_ptr().cast());
        if create.is_null() || close.is_null() {
            return Err(IoError::other(
                "this Windows has no ConPTY (Windows 10 1809 or later is needed)",
            ));
        }
        Ok(Functions {
            create: std::mem::transmute::<*const c_void, CreateFn>(create),
            close: std::mem::transmute::<*const c_void, CloseFn>(close),
            from,
        })
    }
}

fn functions() -> Result<&'static Functions, IoError> {
    static LOADED: OnceLock<Result<Functions, String>> = OnceLock::new();
    LOADED
        .get_or_init(|| {
            let dir = files::prepared();
            let loaded = load(dir.as_deref()).map_err(|e| e.to_string());
            match &loaded {
                Ok(f) => crate::applog::info(&format!("ConPTY: {}", f.from)),
                Err(e) => crate::applog::warn(&format!("ConPTY: {e}")),
            }
            loaded
        })
        .as_ref()
        .map_err(|e| IoError::other(e.clone()))
}

/// `handle` owned, if it is one: the caller gives up a handle that nothing else will close.
fn owned(handle: Handle) -> Option<OwnedHandle> {
    // SAFETY: neither null nor INVALID_HANDLE_VALUE, and the caller's to give (see above).
    (handle != 0 && handle != INVALID_HANDLE)
        .then(|| unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
}

fn pipe() -> IoResult<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write): (Handle, Handle) = (0, 0);
    // SAFETY: both out-pointers are to locals; null security attributes are allowed.
    if unsafe { CreatePipe(&mut read, &mut write, std::ptr::null(), 0) } == 0 {
        return Err(IoError::last_os_error());
    }
    // Both are set when CreatePipe succeeds; owned first, so neither leaks if one were not.
    match (owned(read), owned(write)) {
        (Some(read), Some(write)) => Ok((read, write)),
        _ => Err(IoError::other("CreatePipe gave no handles")),
    }
}

/// A pseudo console's own handles: what keeps it, and its host, alive.
pub struct ConsoleHandles {
    /// ConPTY's signal pipe (resizes go through it); closing it, with the reference, ends the host.
    pub signal: OwnedHandle,
    /// While open, the host stays (winconpty.h `hPtyReference`).
    pub reference: Option<OwnedHandle>,
    /// The host process (OpenConsole.exe, or Windows' conhost).
    pub host: OwnedHandle,
}

struct Inner {
    /// Until its shell has started: the HPCON, whose handles are then taken out (`take_handles`).
    hpcon: Option<Handle>,
    handles: Option<ConsoleHandles>,
    output: File,
    input: Option<File>,
    /// A copy of the input pipe once the writer is taken, for a hand-over (`raw_parts`).
    input_kept: Option<File>,
    size: PtySize,
    /// Its shell, once started.
    process: Option<Process>,
}

// SAFETY: the only field that is not Send is the HPCON, a raw pointer ConPTY allows any thread to
// use; it is reached only under the Console's mutex.
unsafe impl Send for Inner {}

/// A pseudo console: its handles, its pipes, its size. Dropped, it closes (the host ends).
#[derive(Clone)]
pub struct Console(Arc<Mutex<Inner>>);

impl Console {
    /// A new pseudo console of `size`.
    pub fn open(size: PtySize) -> anyhow::Result<Console> {
        let functions = functions()?;
        let (in_read, in_write) = pipe()?;
        let (out_read, out_write) = pipe()?;
        let mut hpcon: Handle = INVALID_HANDLE;
        // A COORD's fields are signed: a size past them would wrap negative.
        let dim = |n: u16| n.min(i16::MAX as u16) as i16;
        // SAFETY: `create` is CreatePseudoConsole (`load`); the pipe ends are open for the call and
        // `hpcon` is a local it writes.
        let hr = unsafe {
            (functions.create)(
                Coord {
                    x: dim(size.cols),
                    y: dim(size.rows),
                },
                in_read.as_raw_handle() as Handle,
                out_write.as_raw_handle() as Handle,
                PSEUDOCONSOLE_INHERIT_CURSOR
                    | PSEUDOCONSOLE_RESIZE_QUIRK
                    | PSEUDOCONSOLE_WIN32_INPUT_MODE,
                &mut hpcon,
            )
        };
        anyhow::ensure!(hr == 0, "CreatePseudoConsole failed: HRESULT {hr:#x}");
        // The host has its own copies of these ends now.
        drop(in_read);
        drop(out_write);
        Ok(Console(Arc::new(Mutex::new(Inner {
            hpcon: Some(hpcon),
            handles: None,
            output: File::from(out_read),
            input: Some(File::from(in_write)),
            input_kept: None,
            size,
            process: None,
        }))))
    }

    /// A console another process made (a restart: restart.rs), from its handles and pipes, `size` as
    /// it was there. Its shell's process handle comes as the child (`Process::adopt`).
    pub fn adopt(
        handles: ConsoleHandles,
        output: OwnedHandle,
        input: OwnedHandle,
        size: PtySize,
        process: Process,
    ) -> Console {
        Console(Arc::new(Mutex::new(Inner {
            hpcon: None,
            handles: Some(handles),
            output: File::from(output),
            input: Some(File::from(input)),
            input_kept: None,
            size,
            process: Some(process),
        })))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(crate::applog::recovered)
    }

    /// Starts `cmd` in the console, its one shell.
    pub fn spawn(&self, cmd: &CommandBuilder) -> anyhow::Result<Process> {
        let mut inner = self.lock();
        let hpcon = inner
            .hpcon
            .ok_or_else(|| anyhow::anyhow!("the console already runs its shell"))?;
        let process = spawn_in(hpcon, cmd)?;
        take_handles(&mut inner, functions()?);
        inner.process = Some(process.clone());
        Ok(process)
    }

    /// Writes ConPTY's resize message to the signal pipe.
    fn resize_to(&self, size: PtySize) -> anyhow::Result<()> {
        let mut inner = self.lock();
        let signal = inner
            .handles
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("the console has no shell yet"))?
            .signal
            .as_raw_handle() as Handle;
        let message = resize_message(size.cols, size.rows);
        let mut written = 0u32;
        // SAFETY: `signal` is open while `inner` is held; `message` and `written` outlive the
        // synchronous call.
        let ok = unsafe {
            WriteFile(
                signal,
                message.as_ptr() as *const c_void,
                message.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            )
        };
        anyhow::ensure!(
            ok != 0 && written == 6,
            "resizing the console failed: {}",
            IoError::last_os_error()
        );
        inner.size = size;
        Ok(())
    }

    /// The host process's id (OpenConsole.exe), for the log.
    pub fn host_pid(&self) -> Option<u32> {
        let inner = self.lock();
        let host = inner.handles.as_ref()?.host.as_raw_handle() as Handle;
        // SAFETY: `host` is open while `inner` is held.
        Some(unsafe { GetProcessId(host) }).filter(|p| *p != 0)
    }

    /// Everything the console is, for another process to take over (restart.rs): its handles and
    /// pipes, raw, for duplicating into it; and its size. The console here stays as it was until
    /// dropped, closing them: a hand-over duplicates them first.
    pub fn raw_parts(&self) -> Option<RawParts> {
        let inner = self.lock();
        let handles = inner.handles.as_ref()?;
        Some(RawParts {
            signal: handles.signal.as_raw_handle(),
            reference: handles.reference.as_ref().map(|r| r.as_raw_handle()),
            host: handles.host.as_raw_handle(),
            output: inner.output.as_raw_handle(),
            input: inner
                .input
                .as_ref()
                .or(inner.input_kept.as_ref())
                .map(|i| i.as_raw_handle()),
            process: inner.process.as_ref()?.raw_handle(),
            cols: inner.size.cols,
            rows: inner.size.rows,
        })
    }
}

/// A console's handles, raw (`Console::raw_parts`).
#[derive(Debug, Clone, Copy)]
pub struct RawParts {
    pub signal: RawHandle,
    pub reference: Option<RawHandle>,
    pub host: RawHandle,
    pub output: RawHandle,
    pub input: Option<RawHandle>,
    pub process: RawHandle,
    pub cols: u16,
    pub rows: u16,
}

/// Whether `handle` is open in this process.
fn is_open(handle: Handle) -> bool {
    let mut flags = 0u32;
    // SAFETY: GetHandleInformation fails on a value that is not a handle; `flags` is a local.
    handle != 0
        && handle != INVALID_HANDLE
        && unsafe { GetHandleInformation(handle, &mut flags) } != 0
}

/// Whether `fields`, read from an HPCON, look like winconpty.h's `{ hSignal, hPtyReference,
/// hConPtyProcess }`: an open pipe, nothing or an open handle, and an open process.
fn looks_like_hpcon([signal, reference, host]: [Handle; 3]) -> bool {
    const FILE_TYPE_PIPE: u32 = 3;
    // SAFETY: each call is made only once `is_open` has found the value an open handle.
    is_open(signal)
        && unsafe { GetFileType(signal) } == FILE_TYPE_PIPE
        && (reference == 0 || is_open(reference))
        && is_open(host)
        && unsafe { GetProcessId(host) } != 0
}

/// The console's handles taken out of its HPCON, and the HPCON gone without closing them: its fields
/// emptied first, so `ClosePseudoConsole` (which closes each that is set, then frees it) frees it only.
/// The HPCON's layout is ConPTY's own, undocumented: when its fields do not look like the handles
/// expected, nothing is written, the HPCON is kept (closed as usual on drop), and the console works
/// without the hand-over and resizes that need the taken handles.
fn take_handles(inner: &mut Inner, functions: &Functions) {
    let Some(hpcon) = inner.hpcon else {
        return;
    };
    if hpcon == 0 || hpcon == INVALID_HANDLE {
        crate::applog::warn("ConPTY: no pseudo console to take the handles from");
        return;
    }
    // SAFETY: `hpcon` is the live HPCON CreatePseudoConsole gave, pointing to ConPTY's
    // `PseudoConsole`, whose first three fields are handles (winconpty.h; checked against the shipped
    // DLL by `tests`). They are read, checked to be open handles of the kinds expected, and only then
    // owned here and zeroed there, so ClosePseudoConsole closes none of them.
    unsafe {
        let fields = hpcon as *mut [Handle; 3];
        let read = std::ptr::read(fields);
        if !looks_like_hpcon(read) {
            crate::applog::warn(&format!(
                "ConPTY ({}): the pseudo console's layout is not the one known; its handles are left in it",
                functions.from
            ));
            return;
        }
        let [signal, reference, host] = read;
        let (Some(signal), Some(host)) = (owned(signal), owned(host)) else {
            return;
        };
        inner.hpcon = None;
        std::ptr::write(fields, [0; 3]);
        inner.handles = Some(ConsoleHandles {
            signal,
            reference: owned(reference),
            host,
        });
        (functions.close)(hpcon);
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        if let Some(hpcon) = self.hpcon.take() {
            // Never given a shell: closed as ConPTY closes one.
            if let Ok(functions) = functions() {
                // SAFETY: an HPCON from CreatePseudoConsole, closed once (it was taken out above).
                unsafe { (functions.close)(hpcon) };
            }
        }
        // The signal pipe and the reference closed, the host ends (once its shell has); the output
        // pipe then breaks, which ends the reader.
        if let Some(handles) = self.handles.take() {
            drop(handles.signal);
            drop(handles.reference);
            drop(handles.host);
        }
    }
}

/// The master side, as portable-pty's code calls it (pty.rs).
pub struct Master(pub Console);

impl MasterPty for Master {
    fn resize(&self, size: PtySize) -> anyhow::Result<()> {
        self.0.resize_to(size)
    }

    fn get_size(&self) -> anyhow::Result<PtySize> {
        Ok(self.0.lock().size)
    }

    fn try_clone_reader(&self) -> anyhow::Result<Box<dyn Read + Send>> {
        Ok(Box::new(self.0.lock().output.try_clone()?))
    }

    fn take_writer(&self) -> anyhow::Result<Box<dyn Write + Send>> {
        let mut inner = self.0.lock();
        let input = inner
            .input
            .take()
            .ok_or_else(|| anyhow::anyhow!("writer already taken"))?;
        inner.input_kept = Some(input.try_clone()?);
        Ok(Box::new(input))
    }
}

fn spawn_in(hpcon: Handle, cmd: &CommandBuilder) -> anyhow::Result<Process> {
    // SAFETY: the attribute list is a buffer of the size Windows asked for, pointer-aligned, alive
    // (with `hpcon`) until after CreateProcessW, and deleted once by `Attrs`. Every string passed is
    // NUL-terminated and outlives the call; the structs are plain C data, zeroed as Windows expects.
    unsafe {
        let mut size = 0usize;
        // Fails by design (no buffer), giving the size needed.
        InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size);
        // usize-backed: the list holds pointers and must be aligned for them, which a Vec<u8> need not be.
        let mut list = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let attrs = list.as_mut_ptr() as *mut c_void;
        anyhow::ensure!(
            InitializeProcThreadAttributeList(attrs, 1, 0, &mut size) != 0,
            "InitializeProcThreadAttributeList: {}",
            IoError::last_os_error()
        );
        struct Attrs(*mut c_void);
        impl Drop for Attrs {
            fn drop(&mut self) {
                // SAFETY: a list initialized above, its buffer still alive, deleted once.
                unsafe { DeleteProcThreadAttributeList(self.0) };
            }
        }
        let _attrs = Attrs(attrs);
        anyhow::ensure!(
            UpdateProcThreadAttribute(
                attrs,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                hpcon as *const c_void,
                std::mem::size_of::<Handle>(),
                std::ptr::null_mut(),
                std::ptr::null_mut()
            ) != 0,
            "UpdateProcThreadAttribute: {}",
            IoError::last_os_error()
        );
        let mut si: StartupInfoExW = std::mem::zeroed();
        si.startup.cb = std::mem::size_of::<StartupInfoExW>() as u32;
        // Stdio explicitly none, so the shell does not take this process's own (portable-pty's reason).
        si.startup.flags = STARTF_USESTDHANDLES;
        si.startup.std_input = INVALID_HANDLE;
        si.startup.std_output = INVALID_HANDLE;
        si.startup.std_error = INVALID_HANDLE;
        si.attributes = attrs;
        let (exe, mut cmdline) = command::cmdline(cmd)?;
        let env = command::environment_block(cmd);
        let cwd = command::current_directory(cmd);
        let mut pi: ProcessInformation = std::mem::zeroed();
        let ok = CreateProcessW(
            exe.as_ptr(),
            cmdline.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr() as *const c_void,
            cwd.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
            &si.startup,
            &mut pi,
        );
        if ok == 0 {
            let err = IoError::last_os_error();
            anyhow::bail!(
                "CreateProcessW `{}` in `{}` failed: {err}",
                String::from_utf16_lossy(&cmdline[..cmdline.len().saturating_sub(1)]),
                cwd.map(|c| String::from_utf16_lossy(&c[..c.len().saturating_sub(1)]))
                    .unwrap_or_default()
            );
        }
        drop(owned(pi.thread));
        let process = owned(pi.process)
            .ok_or_else(|| anyhow::anyhow!("CreateProcessW gave no process handle"))?;
        Ok(Process(Arc::new(process)))
    }
}

/// A console's shell, by its process handle.
#[derive(Clone, Debug)]
pub struct Process(Arc<OwnedHandle>);

impl Process {
    /// A shell another process started (a restart: restart.rs), by its process handle.
    pub fn adopt(handle: OwnedHandle) -> Process {
        Process(Arc::new(handle))
    }

    fn raw(&self) -> Handle {
        self.0.as_raw_handle() as Handle
    }

    pub fn raw_handle(&self) -> RawHandle {
        self.0.as_raw_handle()
    }

    fn exit_code(&self) -> IoResult<Option<u32>> {
        let mut code = 0u32;
        // SAFETY (this and the other calls on `self.raw()`): the handle is owned by `self` and open.
        if unsafe { GetExitCodeProcess(self.raw(), &mut code) } == 0 {
            return Err(IoError::last_os_error());
        }
        Ok((code != STILL_ACTIVE).then_some(code))
    }
}

impl ChildKiller for Process {
    fn kill(&mut self) -> IoResult<()> {
        // SAFETY: the process handle is owned by `self` and open.
        if unsafe { TerminateProcess(self.raw(), 1) } == 0 {
            return Err(IoError::last_os_error());
        }
        Ok(())
    }

    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
        Box::new(self.clone())
    }
}

impl Child for Process {
    fn try_wait(&mut self) -> IoResult<Option<ExitStatus>> {
        Ok(self.exit_code()?.map(ExitStatus::with_exit_code))
    }

    fn wait(&mut self) -> IoResult<ExitStatus> {
        // SAFETY: the process handle is owned by `self` and open.
        if unsafe { WaitForSingleObject(self.raw(), INFINITE) } != 0 {
            return Err(IoError::last_os_error());
        }
        Ok(ExitStatus::with_exit_code(
            self.exit_code()?.unwrap_or(STILL_ACTIVE),
        ))
    }

    fn process_id(&self) -> Option<u32> {
        // SAFETY: the process handle is owned by `self` and open.
        Some(unsafe { GetProcessId(self.raw()) }).filter(|p| *p != 0)
    }

    fn as_raw_handle(&self) -> Option<RawHandle> {
        Some(self.0.as_raw_handle())
    }
}

/// portable-pty's Windows command line, environment block and folder for `CommandBuilder` (its
/// cmdbuilder.rs, which keeps them to itself), on its public getters.
mod command {
    use super::*;

    fn search_path(cmd: &CommandBuilder, exe: &OsStr) -> OsString {
        if let Some(path) = cmd.get_env("PATH") {
            let extensions = cmd.get_env("PATHEXT").unwrap_or(OsStr::new(".EXE"));
            for path in std::env::split_paths(&path) {
                let candidate = path.join(exe);
                if candidate.exists() {
                    return candidate.into_os_string();
                }
                for ext in std::env::split_paths(&extensions) {
                    let Some(ext) = ext.to_str() else { continue };
                    let path = path.join(exe).with_extension(ext.trim_start_matches('.'));
                    if path.exists() {
                        return path.into_os_string();
                    }
                }
            }
        }
        exe.to_owned()
    }

    pub fn current_directory(cmd: &CommandBuilder) -> Option<Vec<u16>> {
        let home = cmd.get_env("USERPROFILE").filter(|p| Path::new(p).is_dir());
        let cwd = cmd
            .get_cwd()
            .map(|c| c.as_os_str())
            .filter(|p| Path::new(p).is_dir());
        cwd.or(home).map(|dir| {
            let dir: PathBuf = if Path::new(dir).is_relative() {
                std::env::current_dir()
                    .map(|c| c.join(dir))
                    .unwrap_or_else(|_| dir.into())
            } else {
                dir.into()
            };
            super::wide(dir.as_os_str())
        })
    }

    pub fn environment_block(cmd: &CommandBuilder) -> Vec<u16> {
        let mut block = Vec::new();
        for (key, value) in cmd.iter_full_env_as_str() {
            block.extend(OsStr::new(key).encode_wide());
            block.push(b'=' as u16);
            block.extend(OsStr::new(value).encode_wide());
            block.push(0);
        }
        block.push(0);
        block
    }

    pub fn cmdline(cmd: &CommandBuilder) -> anyhow::Result<(Vec<u16>, Vec<u16>)> {
        let mut cmdline = Vec::<u16>::new();
        let exe: OsString = if cmd.is_default_prog() {
            cmd.get_env("ComSpec")
                .unwrap_or(OsStr::new("cmd.exe"))
                .into()
        } else {
            search_path(cmd, &cmd.get_argv()[0])
        };
        append_quoted(&exe, &mut cmdline);
        let exe = super::wide(&exe);
        for arg in cmd.get_argv().iter().skip(1) {
            cmdline.push(' ' as u16);
            anyhow::ensure!(
                !arg.encode_wide().any(|c| c == 0),
                "invalid encoding for command line argument {arg:?}"
            );
            append_quoted(arg, &mut cmdline);
        }
        cmdline.push(0);
        Ok((exe, cmdline))
    }

    /// ArgvQuote (as rust-subprocess and portable-pty have it).
    pub fn append_quoted(arg: &OsStr, cmdline: &mut Vec<u16>) {
        let plain = !arg.is_empty()
            && !arg.encode_wide().any(|c| {
                [' ', '\t', '\n', '\x0b', '"']
                    .iter()
                    .any(|q| c == *q as u16)
            });
        if plain {
            cmdline.extend(arg.encode_wide());
            return;
        }
        cmdline.push('"' as u16);
        let arg: Vec<u16> = arg.encode_wide().collect();
        let mut i = 0;
        while i < arg.len() {
            let mut backslashes = 0;
            while i < arg.len() && arg[i] == '\\' as u16 {
                i += 1;
                backslashes += 1;
            }
            if i == arg.len() {
                cmdline.extend(std::iter::repeat_n('\\' as u16, backslashes * 2));
                break;
            } else if arg[i] == '"' as u16 {
                cmdline.extend(std::iter::repeat_n('\\' as u16, backslashes * 2 + 1));
                cmdline.push(arg[i]);
            } else {
                cmdline.extend(std::iter::repeat_n('\\' as u16, backslashes));
                cmdline.push(arg[i]);
            }
            i += 1;
        }
        cmdline.push('"' as u16);
    }
}

/// The ConPTY files, run from a copy in the user's data folder named by their content
/// (`%LOCALAPPDATA%\<identifier>\conpty\<hash>`): never from the install folder, which an update
/// replaces while a host kept by a restart may still run. Copies no host runs from are removed.
pub mod files {
    use super::*;

    pub const NAMES: [&str; 2] = ["conpty.dll", "OpenConsole.exe"];

    /// FNV-1a, 64 bits: names a copy by its files' bytes (not a check against tampering: the folder
    /// is the user's own, as the install folder of a per-user install is).
    pub fn fnv(data: &[&[u8]]) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for part in data {
            for b in *part {
                h ^= u64::from(*b);
                h = h.wrapping_mul(0x0000_0100_0000_01b3);
            }
            h ^= 0xff;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        h
    }

    /// Where the shipped files are: beside the exe (or, for a test binary in `deps`, its parent).
    fn shipped() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?;
        let found = [Some(dir), dir.parent()]
            .into_iter()
            .flatten()
            .find(|d| NAMES.iter().all(|n| d.join(n).is_file()))
            .map(Path::to_path_buf);
        found
    }

    fn root() -> Option<PathBuf> {
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())?;
        Some(local.join(crate::IDENTIFIER).join("conpty"))
    }

    /// The copy for the shipped files (made now if missing), or the shipped folder itself if no copy
    /// can be made; None if there are no shipped files (Windows' own ConPTY then).
    pub fn prepared() -> Option<PathBuf> {
        let from = shipped()?;
        let Some(root) = root() else {
            return Some(from);
        };
        match copy_into(&from, &root) {
            Ok(dir) => {
                remove_unused(&root, &dir);
                Some(dir)
            }
            Err(e) => {
                crate::applog::warn(&format!(
                    "ConPTY: no copy in {} ({e}); run from {}",
                    root.display(),
                    from.display()
                ));
                Some(from)
            }
        }
    }

    /// The files of `from` copied into `root\<hash>` (kept if already there, the same bytes).
    pub fn copy_into(from: &Path, root: &Path) -> IoResult<PathBuf> {
        let bytes: Vec<Vec<u8>> = NAMES
            .iter()
            .map(|n| std::fs::read(from.join(n)))
            .collect::<IoResult<_>>()?;
        let parts: Vec<&[u8]> = bytes.iter().map(Vec::as_slice).collect();
        let dir = root.join(format!("{:016x}", fnv(&parts)));
        std::fs::create_dir_all(&dir)?;
        for (name, data) in NAMES.iter().zip(&bytes) {
            let target = dir.join(name);
            if std::fs::read(&target).is_ok_and(|have| have == *data) {
                continue;
            }
            let temp = dir.join(format!("{name}.{}.part", std::process::id()));
            std::fs::write(&temp, data)?;
            if let Err(e) = std::fs::rename(&temp, &target) {
                let _ = std::fs::remove_file(&temp);
                // Another start made it meanwhile, or a host runs from it (in use): fine if it is right.
                if !std::fs::read(&target).is_ok_and(|have| have == *data) {
                    return Err(e);
                }
            }
        }
        Ok(dir)
    }

    /// The other copies, each removed unless a file of it is in use (a host still runs from it).
    pub fn remove_unused(root: &Path, keep: &Path) {
        let Ok(entries) = std::fs::read_dir(root) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path == keep || !path.is_dir() {
                continue;
            }
            // A running exe cannot be deleted: its folder stays, for a later start.
            if NAMES.iter().all(|n| {
                let f = path.join(n);
                !f.exists() || std::fs::remove_file(&f).is_ok()
            }) {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_resize_message_is_conptys() {
        // winconpty.cpp _ResizePseudoConsole: { PTY_SIGNAL_RESIZE_WINDOW, size.X, size.Y } as
        // unsigned shorts, little-endian.
        assert_eq!(resize_message(120, 40), [8, 0, 120, 0, 40, 0]);
        assert_eq!(resize_message(300, 1), [8, 0, 0x2c, 1, 1, 0]);
    }

    /// The shipped ConPTY (a copy of src-tauri/conpty/x64) is what runs, and its internals are as
    /// this layer takes them: the handles read out of its HPCON keep the console going once the HPCON
    /// is gone, and a resize written to its signal pipe reaches the shell. A new conpty.dll whose
    /// `PseudoConsole` or resize message changed fails here.
    #[test]
    fn the_shipped_conpty_resizes_through_its_signal_pipe() {
        let _one = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let f = functions().expect("ConPTY");
        assert!(
            f.from.ends_with("conpty.dll"),
            "ConPTY came from {}, not the shipped conpty.dll",
            f.from
        );
        let console = Console::open(PtySize {
            rows: 25,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/c", "ping -n 3 127.0.0.1 >nul & mode con"]);
        let mut child = console.spawn(&cmd).unwrap();
        assert!(
            console.lock().hpcon.is_none(),
            "the handles were taken out of the HPCON"
        );
        let master = Master(console.clone());
        master
            .resize(PtySize {
                rows: 33,
                cols: 101,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut reader = master.try_clone_reader().unwrap();
        let _writer = master.take_writer().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut all = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                all.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&all).to_string();
                if text.contains("Lines:") && text.contains("Columns:") {
                    let _ = tx.send(text);
                    return;
                }
            }
        });
        let text = rx
            .recv_timeout(std::time::Duration::from_secs(30))
            .expect("mode con's report");
        assert!(child.wait().unwrap().success());
        let number = |label: &str| -> u32 {
            let after = &text[text.find(label).unwrap() + label.len()..];
            after
                .trim_start()
                .chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
                .parse()
                .unwrap()
        };
        assert_eq!(
            (number("Columns:"), number("Lines:")),
            (101, 33),
            "mode con said:\n{text}"
        );
    }

    #[test]
    fn arguments_are_quoted_as_windows_parses_them() {
        let mut cmd = CommandBuilder::new("C:\\no such\\thing.exe");
        cmd.args(["plain", "two words", "say \"hi\"", "end\\", ""]);
        let (_, line) = command::cmdline(&cmd).unwrap();
        let line = String::from_utf16_lossy(&line[..line.len() - 1]);
        assert_eq!(
            line,
            r#""C:\no such\thing.exe" plain "two words" "say \"hi\"" end\ """#
        );
    }

    #[test]
    fn a_copy_is_named_by_its_files_and_kept_while_the_same() {
        let tmp = std::env::temp_dir().join(format!("tp-conpty-files-{}", std::process::id()));
        let (from, root) = (tmp.join("from"), tmp.join("root"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join("conpty.dll"), b"dll v1").unwrap();
        std::fs::write(from.join("OpenConsole.exe"), b"exe v1").unwrap();
        let first = files::copy_into(&from, &root).unwrap();
        assert_eq!(std::fs::read(first.join("conpty.dll")).unwrap(), b"dll v1");
        assert_eq!(
            files::copy_into(&from, &root).unwrap(),
            first,
            "the same files, the same copy"
        );
        std::fs::write(from.join("OpenConsole.exe"), b"exe v2").unwrap();
        let second = files::copy_into(&from, &root).unwrap();
        assert_ne!(second, first, "other files, another copy");
        // A copy a host still runs from stays; one nothing uses goes.
        // As a running exe is held: open with no sharing of delete.
        let held = {
            use std::os::windows::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(first.join("OpenConsole.exe"))
                .unwrap()
        };
        files::remove_unused(&root, &second);
        assert!(second.is_dir());
        drop(held);
        files::remove_unused(&root, &second);
        assert!(!first.exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
