//! `termpaper --silent -- COMMAND [ARGS...]`: runs the command with no window at all (no webview,
//! no console window on Windows), its standard input, output and error passed through, and exits
//! with its exit code. For scripts.
//!
//! The command runs directly (no shell): `sh -c '...'` or `cmd /c ...` for a shell's syntax.
//!
//! Windows: termpaper.exe is a windowed (GUI subsystem) program, so it has no console of its own.
//! It takes the console of the process that started it, if that has one (a script run in a
//! console), so a console command writes there and opens nothing; with no console to take (Task
//! Scheduler, a launcher), the command is started with `CREATE_NO_WINDOW`, whose console has no
//! window. Standard handles the caller redirected (a pipe, a file) are kept, either way.

use std::io;
use std::process::{Command, ExitStatus};

/// The command could not be found (as a shell says it).
pub const EXIT_NOT_FOUND: i32 = 127;
/// The command was found but could not be started (as a shell says it).
pub const EXIT_CANNOT_RUN: i32 = 126;

/// `CREATE_NO_WINDOW`: a console program started so has a console with no window.
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The status a silent run exits with for a command that ended with exit `code`, or (Unix) was
/// ended by `signal`: the code, else 128 + the signal (as a shell says it), else 1.
pub fn exit_code(code: Option<i32>, signal: Option<i32>) -> i32 {
    match (code, signal) {
        (Some(code), _) => code,
        (None, Some(signal)) => 128 + signal,
        (None, None) => 1,
    }
}

/// The status for a command that could not be started.
pub fn start_failure_code(kind: io::ErrorKind) -> i32 {
    match kind {
        io::ErrorKind::NotFound => EXIT_NOT_FOUND,
        _ => EXIT_CANNOT_RUN,
    }
}

/// The process creation flags for the command (Windows): none when it shares the console this run
/// took from its caller; else `CREATE_NO_WINDOW`, so a console command opens no window.
pub fn creation_flags(shares_a_console: bool) -> u32 {
    if shares_a_console {
        0
    } else {
        CREATE_NO_WINDOW
    }
}

fn status_code(status: ExitStatus) -> i32 {
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
    #[cfg(not(unix))]
    let signal = None;
    exit_code(status.code(), signal)
}

/// Runs `command` (program first, not empty); the status to exit with.
pub fn run(command: &[String]) -> i32 {
    run_as(command, true)
}

/// `run`, taking the caller's console and its Ctrl+C only when `whole_process` (a test's run takes
/// neither from the test process).
fn run_as(command: &[String], whole_process: bool) -> i32 {
    let Some((program, args)) = command.split_first() else {
        eprintln!("termpaper: {}", crate::cli::SILENT_USAGE);
        return 2;
    };
    let mut cmd = Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let shares = !whole_process || windows::take_callers_console();
        cmd.creation_flags(creation_flags(shares));
        // Ctrl+C in the shared console is the command's: this run waits for its exit code.
        if whole_process {
            windows::ignore_ctrl_c();
        }
    }
    #[cfg(unix)]
    if whole_process {
        unix::ignore_interrupts_while_it_runs(&mut cmd);
    }
    match cmd.status() {
        Ok(status) => status_code(status),
        Err(e) => {
            eprintln!("termpaper: cannot run {program}: {e}");
            start_failure_code(e.kind())
        }
    }
}

#[cfg(unix)]
mod unix {
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    /// As `system()`: Ctrl+C and Ctrl+\ are the command's (it has them as it would have them
    /// alone); this run, ignoring them, waits for its exit code.
    pub fn ignore_interrupts_while_it_runs(cmd: &mut Command) {
        // SAFETY: setting a signal's disposition to SIG_IGN or SIG_DFL installs no handler code; the
        // pre_exec closure runs in the forked child and calls only signal(), which is
        // async-signal-safe, and allocates nothing.
        unsafe {
            libc::signal(libc::SIGINT, libc::SIG_IGN);
            libc::signal(libc::SIGQUIT, libc::SIG_IGN);
            // Ignored signals are inherited across exec: the command's are set back (both calls
            // are async-signal-safe).
            cmd.pre_exec(|| {
                libc::signal(libc::SIGINT, libc::SIG_DFL);
                libc::signal(libc::SIGQUIT, libc::SIG_DFL);
                Ok(())
            });
        }
    }
}

#[cfg(windows)]
mod windows {
    type Handle = isize;
    const STD_HANDLES: [u32; 3] = [-10i32 as u32, -11i32 as u32, -12i32 as u32];
    const ATTACH_PARENT_PROCESS: u32 = u32::MAX;

    extern "system" {
        fn GetConsoleWindow() -> isize;
        fn AttachConsole(pid: u32) -> i32;
        fn GetStdHandle(which: u32) -> Handle;
        fn SetStdHandle(which: u32, handle: Handle) -> i32;
        fn SetConsoleCtrlHandler(handler: usize, add: i32) -> i32;
    }

    fn usable(handle: Handle) -> bool {
        handle != 0 && handle != -1
    }

    /// Whether this run now shares a console with its caller: its own (a debug build's, a console
    /// program's), else its caller's, taken. The handles the caller gave (redirected) are kept.
    pub fn take_callers_console() -> bool {
        // SAFETY (the console calls below): plain Win32 calls with no pointers; the handles set back
        // are the ones GetStdHandle answered, checked usable.
        if unsafe { GetConsoleWindow() } != 0 {
            return true;
        }
        let given: Vec<Handle> = STD_HANDLES
            .iter()
            .map(|&w| unsafe { GetStdHandle(w) })
            .collect();
        if unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } == 0 {
            return false;
        }
        for (&which, &handle) in STD_HANDLES.iter().zip(&given) {
            if usable(handle) {
                unsafe { SetStdHandle(which, handle) };
            }
        }
        true
    }

    pub fn ignore_ctrl_c() {
        // SAFETY: a null handler with TRUE makes this process ignore Ctrl+C; no pointer is passed.
        unsafe { SetConsoleCtrlHandler(0, 1) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_commands_exit_code_is_the_runs() {
        assert_eq!(exit_code(Some(0), None), 0);
        assert_eq!(exit_code(Some(3), None), 3);
        assert_eq!(exit_code(Some(-1073741510), None), -1073741510);
        assert_eq!(exit_code(None, Some(2)), 130, "Ctrl+C, as a shell says it");
        assert_eq!(exit_code(None, Some(9)), 137);
        assert_eq!(exit_code(None, None), 1);
    }

    #[test]
    fn a_command_that_cannot_start_is_said_as_a_shell_says_it() {
        assert_eq!(start_failure_code(io::ErrorKind::NotFound), 127);
        assert_eq!(start_failure_code(io::ErrorKind::PermissionDenied), 126);
    }

    #[test]
    fn a_command_with_no_console_to_share_opens_no_window() {
        assert_eq!(creation_flags(false), 0x0800_0000);
        assert_eq!(creation_flags(true), 0);
    }

    fn line(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    #[test]
    fn a_real_command_passes_its_exit_code_through() {
        let (ok, three) = if cfg!(windows) {
            (
                line(&["cmd", "/d", "/c", "exit 0"]),
                line(&["cmd", "/d", "/c", "exit 3"]),
            )
        } else {
            (line(&["sh", "-c", "exit 0"]), line(&["sh", "-c", "exit 3"]))
        };
        assert_eq!(run_as(&ok, false), 0);
        assert_eq!(run_as(&three, false), 3);
        assert_eq!(
            run_as(&line(&["termpaper-no-such-command-xyz"]), false),
            127
        );
        assert_eq!(run_as(&[], false), 2);
    }
}
