//! Win32 bindings shared across modules: the kernel32, advapi32 and user32 functions that more than
//! one module declares, their constants, and `Owned`, the one owned handle type.
//!
//! Handles are `isize` (`Handle`) throughout, as the hand declarations have always taken them.
//! Modules keep their own declarations for functions only they use; the `windows` crate's typed
//! bindings remain in the modules that call COM or other typed APIs.

use std::ffi::c_void;

/// A Win32 handle (HANDLE, HWND and the like), as an integer.
pub type Handle = isize;

/// INVALID_HANDLE_VALUE.
pub const INVALID_HANDLE: Handle = -1;
pub const INFINITE: u32 = u32::MAX;
pub const WAIT_OBJECT_0: u32 = 0;
pub const STILL_ACTIVE: u32 = 259;
pub const DUPLICATE_SAME_ACCESS: u32 = 2;
pub const TH32CS_SNAPPROCESS: u32 = 0x2;
pub const PROCESS_TERMINATE: u32 = 0x0001;
pub const PROCESS_DUP_HANDLE: u32 = 0x0040;
pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
pub const SYNCHRONIZE: u32 = 0x0010_0000;
pub const EVENT_MODIFY_STATE: u32 = 0x0002;

/// PROCESSENTRY32W, with readable field names.
#[repr(C)]
pub struct ProcessEntry {
    pub size: u32,
    pub usage: u32,
    pub pid: u32,
    pub heap: usize,
    pub module: u32,
    pub threads: u32,
    pub parent: u32,
    pub priority: i32,
    pub flags: u32,
    pub exe: [u16; 260],
}

#[link(name = "kernel32")]
extern "system" {
    pub fn CloseHandle(handle: Handle) -> i32;
    pub fn GetCurrentProcess() -> Handle;
    pub fn GetCurrentProcessId() -> u32;
    pub fn GetCurrentThread() -> Handle;
    pub fn DuplicateHandle(
        source_process: Handle,
        handle: Handle,
        target_process: Handle,
        out: *mut Handle,
        access: u32,
        inherit: i32,
        options: u32,
    ) -> i32;
    pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    pub fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        name: *mut u16,
        size: *mut u32,
    ) -> i32;
    pub fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    pub fn TerminateProcess(process: Handle, code: u32) -> i32;
    pub fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
    pub fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
    pub fn CreateEventW(
        attributes: *const c_void,
        manual: i32,
        initial: i32,
        name: *const u16,
    ) -> Handle;
    pub fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> Handle;
    pub fn SetEvent(event: Handle) -> i32;
    pub fn CancelSynchronousIo(thread: Handle) -> i32;
    pub fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
    pub fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
    pub fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry) -> i32;
    pub fn LocalFree(memory: *mut c_void) -> *mut c_void;
    pub fn GetModuleHandleW(name: *const u16) -> Handle;
    pub fn GetCurrentThreadId() -> u32;
    pub fn AttachConsole(pid: u32) -> i32;
    pub fn GetStdHandle(which: u32) -> Handle;
    pub fn SetConsoleCtrlHandler(handler: usize, add: i32) -> i32;
    pub fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    pub fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *const c_void,
        size: usize,
        previous: *mut c_void,
        returned: *mut usize,
    ) -> i32;
    pub fn DeleteProcThreadAttributeList(list: *mut c_void);
}

#[link(name = "advapi32")]
extern "system" {
    pub fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    pub fn GetTokenInformation(
        token: Handle,
        class: u32,
        info: *mut c_void,
        length: u32,
        needed: *mut u32,
    ) -> i32;
    pub fn ConvertSidToStringSidW(sid: *mut c_void, out: *mut *mut u16) -> i32;
    pub fn RegGetValueW(
        key: isize,
        subkey: *const u16,
        value: *const u16,
        flags: u32,
        kind: *mut u32,
        data: *mut c_void,
        size: *mut u32,
    ) -> u32;
}

#[link(name = "user32")]
extern "system" {
    pub fn GetWindowThreadProcessId(window: Handle, pid: *mut u32) -> u32;
    pub fn GetForegroundWindow() -> Handle;
    pub fn ShowWindow(window: Handle, cmd: i32) -> i32;
    pub fn IsIconic(window: Handle) -> i32;
    pub fn SetWindowPos(
        window: Handle,
        after: Handle,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
    pub fn GetWindowLongPtrW(window: Handle, index: i32) -> isize;
    pub fn SetWindowLongPtrW(window: Handle, index: i32, value: isize) -> isize;
    pub fn PostMessageW(window: Handle, msg: u32, wparam: usize, lparam: isize) -> i32;
    pub fn GetClassNameW(window: Handle, name: *mut u16, len: i32) -> i32;
    pub fn GetSysColor(index: i32) -> u32;
    pub fn GetSystemMetricsForDpi(index: i32, dpi: u32) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    pub fn DwmSetWindowAttribute(window: Handle, attr: u32, value: *const u32, size: u32) -> i32;
}

/// A handle owned here and closed once, on drop.
#[derive(Debug)]
pub struct Owned(Handle);

impl Owned {
    /// Takes ownership of `handle`, whatever its value: dropping it closes it.
    ///
    /// # Safety
    /// `handle` must be open and owned by the caller, and closed nowhere else.
    pub unsafe fn from_raw(handle: Handle) -> Owned {
        Owned(handle)
    }

    /// The handle, still owned here.
    pub fn raw(&self) -> Handle {
        self.0
    }

    /// The handle, no longer owned here: the caller closes it.
    #[allow(dead_code)] // the counterpart of `from_raw`, for a handle handed on
    pub fn into_raw(self) -> Handle {
        let handle = self.0;
        std::mem::forget(self);
        handle
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: `Owned` holds a handle it owns, and closes it once.
        unsafe { CloseHandle(self.0) };
    }
}

// SAFETY: a kernel handle is a plain identifier, usable from any thread.
unsafe impl Send for Owned {}
// SAFETY: as above; `Owned` only reads the handle through `&self`.
unsafe impl Sync for Owned {}
