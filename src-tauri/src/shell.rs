pub fn list_available_shells() -> Vec<(String, String)> {
    let mut shells = Vec::new();

    #[cfg(windows)]
    {
        let candidates: &[(&str, &str)] = &[
            ("PowerShell", "pwsh.exe"),
            ("Windows PowerShell", "powershell.exe"),
            ("Command Prompt", "cmd.exe"),
            ("Bash", "bash.exe"),
        ];
        let path_var = std::env::var_os("PATH").unwrap_or_default();
        for &(name, exe) in candidates {
            if which::which(exe).is_ok() {
                // Bash is offered by its full path: System32's is the WSL launcher, the
                // others Git Bash, and collapsing tells them apart by it (src/collapse.ts).
                let path = if exe == "bash.exe" {
                    resolve_on_path(exe, &path_var, |p| p.is_file())
                } else {
                    exe.to_string()
                };
                shells.push((name.to_string(), path));
            }
        }
    }

    #[cfg(unix)]
    {
        let candidates: &[(&str, &str)] = &[
            ("Bash", "/bin/bash"),
            ("Zsh", "/bin/zsh"),
            ("Fish", "/usr/bin/fish"),
        ];
        // In the Flatpak the shells are the host's (flatpak.rs), not the runtime's.
        let exists = |path: &str| {
            if crate::flatpak::sandboxed() {
                crate::flatpak::host_has(std::path::Path::new(path))
            } else {
                std::path::Path::new(path).exists()
            }
        };
        for &(name, path) in candidates {
            if exists(path) {
                shells.push((name.to_string(), path.to_string()));
            }
        }
    }

    shells
}

/// `name`'s first match in the folders of `path_var` (a PATH value), as a full
/// path, or `name` itself when no folder has it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn resolve_on_path(
    name: &str,
    path_var: &std::ffi::OsStr,
    exists: impl Fn(&std::path::Path) -> bool,
) -> String {
    std::env::split_paths(path_var)
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(name))
        .find(|candidate| exists(candidate))
        .map(|found| found.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string())
}

pub fn detect_shell() -> String {
    #[cfg(unix)]
    {
        // In the Flatpak, SHELL is the sandbox's /bin/sh: the user's own is the host's login shell.
        if crate::flatpak::sandboxed() {
            if let Some(shell) = crate::flatpak::host_login_shell() {
                return shell;
            }
        }
        std::env::var("SHELL").unwrap_or_else(|_| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".to_string()
            } else {
                "/bin/bash".to_string()
            }
        })
    }

    #[cfg(windows)]
    {
        for candidate in &["pwsh.exe", "powershell.exe", "cmd.exe"] {
            if which::which(candidate).is_ok() {
                return candidate.to_string();
            }
        }
        "cmd.exe".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::resolve_on_path;
    use std::path::{Path, PathBuf};

    fn path_var(dirs: &[&str]) -> std::ffi::OsString {
        std::env::join_paths(dirs).unwrap()
    }

    fn full(dir: &str, name: &str) -> String {
        Path::new(dir).join(name).to_string_lossy().into_owned()
    }

    // Two folders in this platform's own form: off Windows, join_paths refuses
    // a drive path (':' separates PATH entries there).
    #[cfg(windows)]
    const SYSTEM32: &str = r"C:\Windows\System32";
    #[cfg(windows)]
    const GIT_BIN: &str = r"C:\Program Files\Git\bin";
    #[cfg(not(windows))]
    const SYSTEM32: &str = "/usr/bin";
    #[cfg(not(windows))]
    const GIT_BIN: &str = "/opt/git/bin";

    #[test]
    fn resolves_to_the_first_match_on_path() {
        let present = [
            PathBuf::from(full(SYSTEM32, "bash.exe")),
            PathBuf::from(full(GIT_BIN, "bash.exe")),
        ];
        let exists = |p: &Path| present.iter().any(|q| q == p);
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[SYSTEM32, GIT_BIN]), exists),
            full(SYSTEM32, "bash.exe")
        );
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[GIT_BIN, SYSTEM32]), exists),
            full(GIT_BIN, "bash.exe")
        );
    }

    #[test]
    fn skips_folders_without_it() {
        let present = [PathBuf::from(full(GIT_BIN, "bash.exe"))];
        let exists = |p: &Path| present.iter().any(|q| q == p);
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[SYSTEM32, GIT_BIN]), exists),
            full(GIT_BIN, "bash.exe")
        );
    }

    #[test]
    fn keeps_the_bare_name_when_nothing_matches() {
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[SYSTEM32, GIT_BIN]), |_| false),
            "bash.exe"
        );
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[]), |_| true),
            "bash.exe"
        );
    }
}
