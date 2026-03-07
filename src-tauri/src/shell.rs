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
        for &(name, exe) in candidates {
            if which::which(exe).is_ok() {
                shells.push((name.to_string(), exe.to_string()));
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
        for &(name, path) in candidates {
            if std::path::Path::new(path).exists() {
                shells.push((name.to_string(), path.to_string()));
            }
        }
    }

    shells
}

pub fn detect_shell() -> String {
    #[cfg(unix)]
    {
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
