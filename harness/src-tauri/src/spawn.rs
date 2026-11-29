//! The helper programs the harness starts (git for the regression schedule, PowerShell for the clipboard,
//! Python for the soak's programs, ...): on Windows, each with no console window. The harness is a windowed
//! app, so a console program it starts gets a console of its own, and Windows' default terminal then opens
//! it in a visible window (`OpenConsole.exe -Embedding`, Windows Terminal) that takes the focus from the
//! user's desktop. CREATE_NO_WINDOW gives the program its console without the window. Every helper is made
//! here (a test checks no other module makes one); Termpaper itself is started by termpaper.rs.

use std::ffi::OsStr;
use std::process::Command;

/// CREATE_NO_WINDOW: a console program's console, with no window.
#[cfg(windows)]
pub const NO_WINDOW: u32 = 0x0800_0000;

/// A helper program's command: on Windows, with no console window.
pub fn helper(program: impl AsRef<OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(NO_WINDOW);
    }
    command
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    use super::*;
    use std::path::Path;

    /// Every module's source, but this one's and termpaper.rs's (Termpaper, a windowed app, is not a helper).
    fn sources(dir: &Path, out: &mut Vec<(String, String)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                let name = path.file_name().unwrap().to_string_lossy().into_owned();
                if name != "spawn.rs" && name != "termpaper.rs" {
                    out.push((name, std::fs::read_to_string(&path).unwrap()));
                }
            }
        }
    }

    #[test]
    fn every_helper_is_made_here() {
        let mut files = Vec::new();
        sources(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        assert!(files.len() > 5);
        for (name, text) in files {
            for (n, line) in text.lines().enumerate() {
                assert!(
                    !line.contains("Command::new("),
                    "{name}:{}: a helper started with Command::new, not spawn::helper (a visible console on Windows)",
                    n + 1
                );
            }
        }
    }

    /// A helper has no console window: its console is one of its own, windowless (GetConsoleWindow is
    /// null in it). A child started plainly is not tried: from a process with no console it would open one.
    #[cfg(windows)]
    #[test]
    fn a_helper_has_no_console_window() {
        let script = "Add-Type -Namespace W -Name K -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern System.IntPtr GetConsoleWindow();'; [W.K]::GetConsoleWindow().ToInt64()";
        let run = |mut command: Command| {
            let out = command
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        assert_eq!(run(helper("powershell.exe")), "0");
    }
}
