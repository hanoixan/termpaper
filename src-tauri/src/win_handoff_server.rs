//! Windows: the default-terminal handoff's COM server. Windows Terminal's OpenConsole, the console host
//! a console program was handed to (`win_default_terminal.rs`), calls `ITerminalHandoff3` on Termpaper's
//! class: Termpaper makes the program's input and output pipes, keeps the console's signal pipe, its
//! reference, the host and the program, and opens a window whose pane is that console (as a restart
//! adopts one, `holder.rs`). Declared from Windows Terminal's `src/host/proxy/ITerminalHandoff.idl`.
//!
//! The class is registered in the multithreaded apartment, on a thread of its own: calls come on COM's
//! threads, and the window opens on another, so the host is answered at once.

#![allow(non_snake_case)]
// The interface's method has the IDL's eight parameters.
#![allow(clippy::too_many_arguments)]

use std::os::windows::io::{FromRawHandle, IntoRawHandle, OwnedHandle, RawHandle};
use std::sync::OnceLock;
use windows::core::{
    implement, interface, IUnknown, IUnknown_Vtbl, Interface, Ref, BOOL, GUID, HRESULT,
};
use windows::Win32::Foundation::{
    DuplicateHandle, CLASS_E_NOAGGREGATION, DUPLICATE_SAME_ACCESS, E_INVALIDARG, E_UNEXPECTED,
    HANDLE, S_OK,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoRegisterClassObject, IClassFactory, IClassFactory_Impl, CLSCTX_LOCAL_SERVER,
    COINIT_MULTITHREADED, REGCLS_MULTIPLEUSE,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
};

/// `TERMINAL_STARTUP_INFO`: what the program was started with. Its strings are BSTRs the stub owns.
#[repr(C)]
pub struct TerminalStartupInfo {
    pub title: *const u16,
    pub icon_path: *const u16,
    pub icon_index: i32,
    pub x: u32,
    pub y: u32,
    pub x_size: u32,
    pub y_size: u32,
    pub x_count_chars: u32,
    pub y_count_chars: u32,
    pub fill_attribute: u32,
    pub flags: u32,
    pub show_window: u16,
}

#[interface("6F23DA90-15C5-4203-9DB0-64E73F1B1B00")]
unsafe trait ITerminalHandoff3: IUnknown {
    fn EstablishPtyHandoff(
        &self,
        input: *mut HANDLE,
        output: *mut HANDLE,
        signal: HANDLE,
        reference: HANDLE,
        server: HANDLE,
        client: HANDLE,
        startup: *const TerminalStartupInfo,
    ) -> HRESULT;
}

/// Termpaper's handoff class (`win_handoff::TERMPAPER_HANDOFF`).
const CLASS: GUID = GUID::from_u128(0x2FCC7C7A_49F2_4140_BAF5_A760C5F88812);

/// What opens a handed console's window (the app's `spawn::app::open_handed`), given at `start`: kept
/// apart so this module links no window code of its own.
type Open = Box<dyn Fn(Handed) + Send + Sync>;
static OPEN: OnceLock<Open> = OnceLock::new();

#[implement(ITerminalHandoff3)]
struct Handoff;

impl ITerminalHandoff3_Impl for Handoff_Impl {
    unsafe fn EstablishPtyHandoff(
        &self,
        input: *mut HANDLE,
        output: *mut HANDLE,
        signal: HANDLE,
        reference: HANDLE,
        server: HANDLE,
        client: HANDLE,
        startup: *const TerminalStartupInfo,
    ) -> HRESULT {
        if input.is_null() || output.is_null() {
            return E_INVALIDARG;
        }
        let Some(open) = OPEN.get() else {
            return E_UNEXPECTED;
        };
        // SAFETY: the stub hands valid handles and a startup info that live for the call.
        match unsafe { take(signal, reference, server, client, startup) } {
            Ok((handed, host_input, host_output)) => {
                // SAFETY: both pointers were checked; the stub takes these handles and closes ours.
                unsafe {
                    *input = HANDLE(host_input.into_raw_handle());
                    *output = HANDLE(host_output.into_raw_handle());
                }
                // The host is answered at once; the window opens meanwhile.
                std::thread::spawn(move || open(handed));
                S_OK
            }
            Err(e) => {
                crate::applog::warn(&format!("default terminal: a handoff failed: {e}"));
                E_UNEXPECTED
            }
        }
    }
}

/// What a handoff gave: the console, and the window's title.
pub struct Handed {
    pub session: crate::pty::PtySession,
    pub reader: Box<dyn std::io::Read + Send>,
    pub title: String,
}

/// A copy of `handle`, this process's own (the stub closes the one it passed when the call returns).
fn duplicate(handle: HANDLE) -> std::io::Result<OwnedHandle> {
    let mut copy = HANDLE::default();
    // SAFETY: `handle` is open for the call; `copy` is a local the call writes.
    unsafe {
        let me = GetCurrentProcess();
        DuplicateHandle(me, handle, me, &mut copy, 0, false, DUPLICATE_SAME_ACCESS)?;
        Ok(OwnedHandle::from_raw_handle(copy.0 as RawHandle))
    }
}

/// The program's file name, for the tab's title when it gave none.
fn program_name(process: &OwnedHandle) -> Option<String> {
    use std::os::windows::io::AsRawHandle;
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    // SAFETY: `buf` holds `len` characters, as the call is told; the handle is open.
    unsafe {
        QueryFullProcessImageNameW(
            HANDLE(process.as_raw_handle()),
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .ok()?;
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    std::path::Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
}

/// The tab's title from the one the program was started with: conhost gives a program's full path when
/// it was started with none of its own, of which the file name is enough.
fn title_of(given: &str) -> String {
    let path = std::path::Path::new(given);
    match path.file_name() {
        Some(name) if path.is_absolute() => name.to_string_lossy().into_owned(),
        _ => given.to_string(),
    }
}

/// A BSTR's text (None for none, or empty).
///
/// # Safety
/// `s` is null or a BSTR live for the call.
unsafe fn bstr(s: *const u16) -> Option<String> {
    if s.is_null() {
        return None;
    }
    // SAFETY: a BSTR's length, in bytes, is the u32 before its first character.
    let bytes = unsafe { *(s as *const u32).sub(1) } as usize;
    // SAFETY: as long as that length says.
    let text = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(s, bytes / 2) });
    (!text.is_empty()).then_some(text)
}

/// The console's handles kept, its pipes made: the session, and the ends the host takes (its input's
/// read end, its output's write end).
///
/// # Safety
/// The handles are open and `startup` is null or valid, for the call.
unsafe fn take(
    signal: HANDLE,
    reference: HANDLE,
    server: HANDLE,
    client: HANDLE,
    startup: *const TerminalStartupInfo,
) -> anyhow::Result<(Handed, OwnedHandle, OwnedHandle)> {
    use portable_pty::{ChildKiller, MasterPty, PtySize};
    let signal = duplicate(signal)?;
    let reference = if reference.is_invalid() || reference.0.is_null() {
        None
    } else {
        Some(duplicate(reference)?)
    };
    let host = duplicate(server)?;
    let program = duplicate(client)?;
    // As a pane's own console: both end with Termpaper if it crashes (conpty.rs `job`).
    {
        use std::os::windows::io::AsRawHandle;
        crate::conpty::job::assign(host.as_raw_handle(), "handed-off console host");
        crate::conpty::job::assign(program.as_raw_handle(), "handed-off program");
    }
    let (host_input, input) = crate::conpty::pipe()?;
    let (output, host_output) = crate::conpty::pipe()?;
    // SAFETY: null or valid for the call (the caller's promise).
    let info = unsafe { startup.as_ref() };
    let (cols, rows) = info
        .map(|i| (i.x_count_chars, i.y_count_chars))
        .filter(|&(c, r)| c > 0 && r > 0)
        .unwrap_or((80, 24));
    // SAFETY: as above.
    let given = info.and_then(|i| unsafe { bstr(i.title) });
    let title = given
        .map(|t| title_of(&t))
        .or_else(|| program_name(&program))
        .unwrap_or_else(|| "Console".into());
    let size = PtySize {
        rows: rows.min(u16::MAX as u32) as u16,
        cols: cols.min(u16::MAX as u32) as u16,
        pixel_width: 0,
        pixel_height: 0,
    };
    let process = crate::conpty::Process::adopt(program);
    let console = crate::conpty::Console::adopt(
        crate::conpty::ConsoleHandles {
            signal,
            reference,
            host,
        },
        output,
        input,
        size,
        process.clone(),
    );
    let master = crate::conpty::Master(console.clone());
    let reader = master.try_clone_reader()?;
    let writer = master.take_writer()?;
    let pid = portable_pty::Child::process_id(&process);
    let session = crate::pty::PtySession {
        writer,
        pending_reader: None,
        console: Some(console),
        master: Box::new(master),
        killer: crate::pty::Killer::new(process.clone_killer(), pid),
        child: Some(Box::new(process)),
        owner: crate::session::Owner::default(),
        resized: 0,
        host: None,
        exit_notice: None,
        history_token: None,
        host_pane: None,
    };
    crate::applog::info(&format!(
        "default terminal: a handoff of {title} ({cols}x{rows}), process {}",
        pid.unwrap_or(0)
    ));
    Ok((
        Handed {
            session,
            reader,
            title,
        },
        host_input,
        host_output,
    ))
}

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        iid: *const GUID,
        object: *mut *mut core::ffi::c_void,
    ) -> windows::core::Result<()> {
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let handoff: IUnknown = Handoff.into();
        // SAFETY: COM's own arguments, passed on as given.
        let made = unsafe { handoff.query(iid, object).ok() };
        // SAFETY: COM's own pointer to the interface asked for.
        let asked = unsafe { iid.as_ref() }
            .map(|g| format!("{g:?}"))
            .unwrap_or_default();
        crate::applog::info(&format!(
            "default terminal: the handoff class was asked for {asked}: {}",
            match &made {
                Ok(()) => "made".to_string(),
                Err(e) => e.to_string(),
            }
        ));
        made
    }

    fn LockServer(&self, _lock: BOOL) -> windows::core::Result<()> {
        Ok(())
    }
}

/// Registers Termpaper's handoff class for this run, once, on a thread kept for it; each handoff's
/// console goes to `open`.
pub fn start(open: impl Fn(Handed) + Send + Sync + 'static) {
    if OPEN.set(Box::new(open)).is_err() {
        return;
    }
    std::thread::Builder::new()
        .name("handoff-server".into())
        .spawn(|| {
            // SAFETY: this thread's own apartment, entered once.
            let registered = unsafe {
                CoInitializeEx(None, COINIT_MULTITHREADED)
                    .ok()
                    .and_then(|()| {
                        let factory: IUnknown = Factory.into();
                        CoRegisterClassObject(
                            &CLASS,
                            &factory,
                            CLSCTX_LOCAL_SERVER,
                            REGCLS_MULTIPLEUSE,
                        )
                    })
            };
            match registered {
                Ok(_) => {
                    crate::applog::info("default terminal: the handoff class is registered");
                    // The apartment, and the class with it, lasts as long as this thread.
                    loop {
                        std::thread::park();
                    }
                }
                Err(e) => crate::applog::warn(&format!(
                    "default terminal: the handoff class was not registered: {e}"
                )),
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The proxy/stub DLL build.rs links (termpaper-handoff.dll) serves the class the registry names
    /// for it, and its class object makes stubs.
    #[test]
    fn the_handoff_proxy_dll_serves_its_class() {
        use windows::core::HSTRING;
        use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
        let dll = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/handoff/build/termpaper-handoff.dll"
        );
        let class = GUID::from_u128(0xC129A863_5AD0_461D_BF87_B7AF5B4D5736);
        assert_eq!(format!("{{{class:?}}}"), crate::win_handoff::HANDOFF_PROXY);
        unsafe {
            let module = LoadLibraryW(&HSTRING::from(dll)).unwrap();
            let get = GetProcAddress(module, windows::core::s!("DllGetClassObject")).unwrap();
            let get: unsafe extern "system" fn(
                *const GUID,
                *const GUID,
                *mut *mut core::ffi::c_void,
            ) -> HRESULT = std::mem::transmute(get);
            let mut factory = std::ptr::null_mut();
            get(&class, &IUnknown::IID, &mut factory).ok().unwrap();
            assert!(!factory.is_null());
            drop(IUnknown::from_raw(factory));
        }
    }

    #[test]
    fn a_title_that_is_the_programs_path_is_its_file_name() {
        assert_eq!(title_of(r"C:\WINDOWS\SYSTEM32\cmd.exe"), "cmd.exe");
        assert_eq!(title_of("Build log"), "Build log");
        assert_eq!(title_of(r"logs	oday"), r"logs	oday");
    }

    #[test]
    fn the_class_registered_is_the_one_the_registry_names() {
        assert_eq!(
            format!("{{{CLASS:?}}}"),
            crate::win_handoff::TERMPAPER_HANDOFF
        );
        assert_eq!(
            format!("{{{:?}}}", ITerminalHandoff3::IID),
            crate::win_handoff::ITERMINAL_HANDOFF3
        );
    }
}
