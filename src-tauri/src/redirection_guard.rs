//! Windows' Redirection Guard ("redirection trust"): a process with it enforced refuses to follow a
//! junction or mount point a non-administrator made, so `cd` into a user's junction fails in every
//! pane. Termpaper never turns it on, but it is a flag on the process's token, copied to every process
//! it starts: an app started by a process that had it (Windows Installer's msiexec, an installer's
//! "start Termpaper", a shell that inherited it) has it too, and so does every pane's shell.
//!
//! A process cannot take the flag off its own token, nor start a child without it (the creation
//! policy's "always off" does not clear an inherited flag; another token needs a privilege a user does
//! not hold). So an app run that has it starts itself again through the desktop shell (Explorer, which
//! does not have it: `IShellDispatch2::ShellExecute` on the desktop's folder view, the process then
//! Explorer's child, with Explorer's token) and exits, before it claims anything. The run started again
//! sees the guard off and goes on.
//!
//! Not started again, the guard left on (said in the log): a debug build (a console program: started
//! again it would open a console window, and tests start it from shells that may have the guard); a
//! self-test run; a run with
//! `TERMPAPER_KEEP_REDIRECTION_GUARD` set (the dev harness, which follows the process it started); no
//! desktop shell of this user in this session; a desktop shell that has the guard on too (a start
//! again would only start again); a start through it that fails.
//!
//! The dev harness (harness/src-tauri) includes this file too: a harness that has the guard starts
//! itself again the same way, so the Termpaper it starts, and its panes, start without it. Nothing here
//! names the crate it is in.

/// The variable that keeps a run as it was started, the guard on or not.
pub const KEEP: &str = "TERMPAPER_KEEP_REDIRECTION_GUARD";

/// What a run's start found and did, for the log (written once the log is open).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The guard is off: junctions are followed.
    Off,
    /// The guard is on and stays on: why.
    Kept(String),
    /// The state could not be read: why.
    Unknown(String),
}

impl Outcome {
    pub fn log_line(&self) -> String {
        match self {
            Outcome::Off => "redirection guard: off (junctions are followed)".to_string(),
            Outcome::Kept(why) => format!(
                "redirection guard: on, inherited from what started Termpaper; kept ({why}): \
                 a junction a user made is not followed, here or in a pane"
            ),
            Outcome::Unknown(why) => format!("redirection guard: not known ({why})"),
        }
    }
}

/// Whether a run with the guard on (`guarded`) starts itself again, and if not, why: a self-test run
/// or one told to keep it never does, nor one whose desktop shell is missing or has the guard too.
pub fn decide(
    guarded: bool,
    debug: bool,
    self_test: bool,
    keep: bool,
    shell: Result<bool, String>,
) -> Result<(), String> {
    if !guarded {
        return Err(String::new());
    }
    if debug {
        return Err("a debug build".into());
    }
    if self_test {
        return Err("a self-test run".into());
    }
    if keep {
        return Err(format!("{KEEP} is set"));
    }
    match shell {
        Ok(false) => Ok(()),
        Ok(true) => Err("the desktop shell has it too".into()),
        Err(e) => Err(e),
    }
}

#[cfg(windows)]
mod win {
    use std::path::Path;
    use windows::core::{Interface, BSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, IServiceProvider,
        CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetProcessMitigationPolicy, OpenProcess,
        ProcessRedirectionTrustPolicy, PROCESS_QUERY_INFORMATION,
    };
    use windows::Win32::System::Variant::{VariantClear, VARIANT, VT_BSTR, VT_I4};
    use windows::Win32::UI::Shell::{
        IShellBrowser, IShellDispatch2, IShellFolderViewDual, IShellWindows, SID_STopLevelBrowser,
        ShellWindows, CSIDL_DESKTOP, SVGIO_BACKGROUND, SWC_DESKTOP, SWFO_NEEDDISPATCH,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetShellWindow, GetWindowThreadProcessId, SW_SHOWNORMAL,
    };

    /// Whether `process` has the guard enforced (its policy's first bit).
    fn enforced(process: HANDLE) -> Result<bool, String> {
        let mut flags: u32 = 0;
        // SAFETY: the redirection-trust policy is one DWORD of flags; `flags` is a live u32 and the size
        // given is its own.
        unsafe {
            GetProcessMitigationPolicy(
                process,
                ProcessRedirectionTrustPolicy,
                &mut flags as *mut u32 as *mut _,
                std::mem::size_of::<u32>(),
            )
        }
        .map_err(|e| format!("its policy unread: {e}"))?;
        Ok(flags & 1 != 0)
    }

    /// Whether this process has the guard enforced.
    pub fn guarded() -> Result<bool, String> {
        // SAFETY: a pseudo handle for this process; it needs no closing.
        enforced(unsafe { GetCurrentProcess() })
    }

    /// Whether the process `pid` has the guard enforced.
    pub fn guarded_pid(pid: u32) -> Result<bool, String> {
        // SAFETY: opening a process by id takes no pointers; the handle is closed below.
        let process = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION, false, pid) }
            .map_err(|e| format!("process {pid} not opened: {e}"))?;
        let guarded = enforced(process);
        // SAFETY: the handle opened above, closed once. Its failure leaves nothing to do.
        let _ = unsafe { CloseHandle(process) };
        guarded
    }

    fn session_of(pid: u32) -> Option<u32> {
        let mut session = 0;
        // SAFETY: `session` is a live u32 for the call to write.
        unsafe { ProcessIdToSessionId(pid, &mut session) }
            .ok()
            .map(|_| session)
    }

    /// Whether the desktop shell of this session has the guard: an error if there is none here.
    pub fn shell_guarded() -> Result<bool, String> {
        // SAFETY: takes no arguments.
        let shell = unsafe { GetShellWindow() };
        if shell.is_invalid() {
            return Err("no desktop shell".into());
        }
        let mut pid = 0;
        // SAFETY: `pid` is a live u32 for the call to write; GetCurrentProcessId takes no arguments.
        unsafe { GetWindowThreadProcessId(shell, Some(&mut pid)) };
        if pid == 0 || session_of(pid) != session_of(unsafe { GetCurrentProcessId() }) {
            return Err("no desktop shell in this session".into());
        }
        guarded_pid(pid).map_err(|e| format!("the desktop shell: {e}"))
    }

    fn variant_i4(value: i32) -> VARIANT {
        let mut v = VARIANT::default();
        // SAFETY: the tag and the union member written agree (VT_I4 with lVal).
        unsafe {
            let inner = &mut *v.Anonymous.Anonymous;
            inner.vt = VT_I4;
            inner.Anonymous.lVal = value;
        }
        v
    }

    /// A VARIANT holding `text`, its string owned by it: freed with `VariantClear` once used.
    fn variant_text(text: &str) -> VARIANT {
        let mut v = VARIANT::default();
        // SAFETY: the tag and the union member written agree (VT_BSTR with an owned BSTR, which the
        // VARIANT, having no Drop, owns until `VariantClear` frees it).
        unsafe {
            let inner = &mut *v.Anonymous.Anonymous;
            inner.vt = VT_BSTR;
            inner.Anonymous.bstrVal = std::mem::ManuallyDrop::new(BSTR::from(text));
        }
        v
    }

    /// Starts `exe` with the command line `args` in `dir` through the desktop's folder view: Explorer
    /// starts it, as its own child, with its own token.
    pub fn start_through_shell(exe: &Path, args: &str, dir: &Path) -> Result<(), String> {
        // SAFETY: COM is initialized on this thread for the calls and uninitialized only if this
        // call initialized it; every interface is an owned reference dropped inside the closure,
        // before CoUninitialize; the VARIANTs and BSTR outlive the call they are passed to.
        unsafe {
            let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let result = (|| -> windows::core::Result<()> {
                let windows: IShellWindows =
                    CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
                let location = variant_i4(CSIDL_DESKTOP as i32);
                let root = VARIANT::default();
                let mut hwnd = 0i32;
                let desktop: IDispatch = windows.FindWindowSW(
                    &location,
                    &root,
                    SWC_DESKTOP,
                    &mut hwnd,
                    SWFO_NEEDDISPATCH,
                )?;
                let provider: IServiceProvider = desktop.cast()?;
                let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
                let view = browser.QueryActiveShellView()?;
                let background: IDispatch = view.GetItemObject(SVGIO_BACKGROUND)?;
                let folder: IShellFolderViewDual = background.cast()?;
                let shell: IShellDispatch2 = folder.Application()?.cast()?;
                let mut texts = [
                    variant_text(args),
                    variant_text(&dir.to_string_lossy()),
                    variant_text("open"),
                ];
                let started = shell.ShellExecute(
                    &BSTR::from(exe.as_os_str().to_string_lossy().as_ref()),
                    &texts[0],
                    &texts[1],
                    &texts[2],
                    &variant_i4(SW_SHOWNORMAL.0),
                );
                // The BSTRs freed, now the call that read them has returned. A
                // failed clear only leaks a few bytes, and this file is shared
                // with the harness, which has no applog, so it goes unreported.
                for v in &mut texts {
                    let _ = VariantClear(v);
                }
                started
            })();
            if init.is_ok() {
                CoUninitialize();
            }
            result.map_err(|e| format!("not started through the desktop shell: {e}"))
        }
    }
}

/// Read by the dev harness's `app.redirectionGuard` alone.
#[cfg(windows)]
#[allow(unused_imports)]
pub use win::guarded_pid;

/// `arg` quoted for a Windows command line as the C runtime splits one (as installer.rs's `quote_arg`).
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

/// At an app run's start, before it claims anything: with the guard on, starts this run again through
/// the desktop shell and exits; otherwise returns what it found, for the log.
#[cfg(windows)]
pub fn start_again_without_it(self_test: bool) -> Outcome {
    let guarded = match win::guarded() {
        Ok(g) => g,
        Err(e) => return Outcome::Unknown(e),
    };
    let keep = std::env::var_os(KEEP).is_some();
    // The shell is asked only when it matters.
    let debug = cfg!(debug_assertions);
    let shell = if guarded && !debug && !self_test && !keep {
        win::shell_guarded()
    } else {
        Ok(false)
    };
    match decide(guarded, debug, self_test, keep, shell) {
        Err(why) if why.is_empty() => Outcome::Off,
        Err(why) => Outcome::Kept(why),
        Ok(()) => {
            let exe = match std::env::current_exe() {
                Ok(exe) => exe,
                Err(e) => return Outcome::Kept(format!("its own program not found: {e}")),
            };
            let args: Vec<String> = std::env::args_os()
                .skip(1)
                .map(|a| quote_arg(&a.to_string_lossy()))
                .collect();
            let dir = std::env::current_dir().unwrap_or_else(|_| std::env::temp_dir());
            match win::start_through_shell(&exe, &args.join(" "), &dir) {
                Ok(()) => std::process::exit(0),
                Err(e) => Outcome::Kept(e),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_is_never_started_again() {
        assert_eq!(
            decide(false, false, false, false, Ok(false)),
            Err(String::new())
        );
        assert_eq!(
            decide(false, true, true, true, Ok(true)),
            Err(String::new())
        );
    }

    #[test]
    fn on_with_a_clean_shell_is_started_again() {
        assert_eq!(decide(true, false, false, false, Ok(false)), Ok(()));
    }

    #[test]
    fn on_is_kept_for_a_debug_build_a_self_test_a_keep_or_a_guarded_or_missing_shell() {
        assert!(decide(true, true, false, false, Ok(false))
            .unwrap_err()
            .contains("debug"));
        assert!(decide(true, false, true, false, Ok(false))
            .unwrap_err()
            .contains("self-test"));
        assert!(decide(true, false, false, true, Ok(false))
            .unwrap_err()
            .contains(KEEP));
        assert!(decide(true, false, false, false, Ok(true))
            .unwrap_err()
            .contains("has it too"));
        assert_eq!(
            decide(true, false, false, false, Err("no desktop shell".into())),
            Err("no desktop shell".into())
        );
    }

    #[test]
    fn arguments_keep_their_spaces_quotes_and_slashes() {
        assert_eq!(quote_arg("--unfocused"), "--unfocused");
        assert_eq!(quote_arg(r"C:\my profile\"), r#""C:\my profile\\""#);
        assert_eq!(quote_arg(r#"say "hi""#), r#""say \"hi\"""#);
        assert_eq!(quote_arg(""), r#""""#);
    }

    #[test]
    fn the_log_says_what_a_kept_guard_costs() {
        let line = Outcome::Kept("a self-test run".into()).log_line();
        assert!(line.contains("on") && line.contains("junction") && line.contains("self-test"));
        assert!(Outcome::Off.log_line().contains("off"));
    }

    /// This process's own state is readable (the test runner may have it either way).
    #[cfg(windows)]
    #[test]
    fn the_guard_of_this_process_is_readable() {
        assert!(win::guarded().is_ok());
    }
}
