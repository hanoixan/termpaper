//! Termpaper as the system's default terminal, turned on and off from Settings and the command line
//! (`termpaper --default-terminal on|off|status`): one switch, each platform's own way
//! (reference/designs/default-terminal.md): Windows' console handoff (win_default_terminal.rs), macOS's
//! Launch Services handlers (mac_default_terminal.rs), Linux's xdg-terminals.list
//! (linux_default_terminal.rs). Off unless the user turns it on.

/// The switch as Settings shows it.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// The platform has a way for Termpaper to be the default.
    pub supported: bool,
    /// It can be turned on here now; else `reason` says what is missing.
    pub available: bool,
    pub reason: Option<String>,
    /// Termpaper is the default.
    pub on: bool,
}

#[cfg(windows)]
fn exe() -> Result<std::path::PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("this program's path: {e}"))
}

/// Serves Windows' handoff in this run: each handed console opens in a window of its own.
#[cfg(windows)]
fn serve(app: &tauri::AppHandle) {
    let app = app.clone();
    crate::win_handoff_server::start(move |handed| {
        if let Err(e) = crate::spawn::app::open_handed(&app, handed) {
            crate::applog::warn(&format!("default terminal: no window for a handoff: {e}"));
        }
    });
}

/// The switch as it is.
pub fn state() -> State {
    #[cfg(windows)]
    {
        let terminal = crate::win_default_terminal::windows_terminal();
        State {
            supported: true,
            available: terminal.is_some(),
            reason: terminal
                .is_none()
                .then(|| crate::win_default_terminal::NEEDS_WINDOWS_TERMINAL.to_string()),
            on: crate::win_default_terminal::is_on(),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let available = crate::mac_default_terminal::available();
        State {
            supported: true,
            available,
            reason: (!available).then(|| crate::mac_default_terminal::NEEDS_THE_APP.to_string()),
            on: crate::mac_default_terminal::is_on(),
        }
    }
    #[cfg(target_os = "linux")]
    {
        let available = crate::linux_default_terminal::available();
        State {
            supported: true,
            available,
            reason: (!available).then(|| "No home folder to keep the setting in.".to_string()),
            on: crate::linux_default_terminal::is_on(),
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    State {
        supported: false,
        available: false,
        reason: Some("Not on this system yet.".into()),
        on: false,
    }
}

/// Turns it on or off; the state after. `app`, when the app runs (Settings), starts serving the
/// handoff at once (Windows).
pub fn set(on: bool, app: Option<&tauri::AppHandle>) -> Result<State, String> {
    #[cfg(windows)]
    {
        if on {
            crate::win_default_terminal::turn_on(&exe()?)?;
            if let Some(app) = app {
                serve(app);
            }
        } else {
            crate::win_default_terminal::turn_off()?;
        }
        Ok(state())
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if on {
            crate::mac_default_terminal::turn_on()?;
        } else {
            crate::mac_default_terminal::turn_off()?;
        }
        Ok(state())
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        if on {
            crate::linux_default_terminal::turn_on()?;
        } else {
            crate::linux_default_terminal::turn_off()?;
        }
        Ok(state())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (on, app);
        Err("Termpaper cannot be the default terminal on this system yet.".into())
    }
}

/// At start (not a self-test's): Windows serves the handoff when this copy is the one COM starts
/// for it and Windows Terminal is still there.
pub fn at_start(app: &tauri::AppHandle) {
    #[cfg(windows)]
    if let Ok(exe) = exe() {
        if crate::win_default_terminal::serves_here(&exe)
            && crate::win_default_terminal::refresh(&exe)
        {
            serve(app);
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// `termpaper --default-terminal WORD`: the exit status, after saying what happened.
pub fn cli(word: &str) -> i32 {
    let say = |s: &str| crate::spawn::client::say(&format!("termpaper: {s}"));
    let result = match word {
        "on" => set(true, None),
        "off" => set(false, None),
        "status" => Ok(state()),
        _ => {
            say("--default-terminal takes on, off or status");
            return 2;
        }
    };
    match result {
        Ok(s) => {
            let what = if s.on {
                "Termpaper is the default terminal"
            } else {
                "Termpaper is not the default terminal"
            };
            match (&s.reason, s.on) {
                (Some(reason), false) => say(&format!("{what}. {reason}")),
                _ => say(what),
            }
            0
        }
        Err(e) => {
            say(&e);
            1
        }
    }
}
