//! The environment variables that describe a terminal, not a shell: what another terminal (tmux,
//! screen, kitty, iTerm, VS Code, Windows Terminal, Emacs...) set for its own sessions, and
//! Termpaper's own pane variables. A pane never inherits them, from a `-w` caller or from the app's
//! own environment; it gets Termpaper's (`own`). The one list, used by `-w` panes, ordinary panes
//! (`self_test::shell_env`) and the app a caller starts (`client::app_command`). Next to it, the
//! variables the app set in its own environment for itself at start (`keep_from_panes`), which an
//! ordinary pane does not inherit from it either.

use std::sync::OnceLock;

/// Variables of another terminal's, by name.
const NAMES: &[&str] = &[
    "TERM",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "TERM_SESSION_ID",
    "COLORTERM",
    "TMUX",
    "TMUX_PANE",
    "STY",
    "WINDOW",
    "WINDOWID",
    "WT_SESSION",
    "WT_PROFILE_ID",
    "VTE_VERSION",
    "TERMINAL_EMULATOR",
    "INSIDE_EMACS",
    "COLUMNS",
    "LINES",
];

/// Variables of another terminal's, by prefix.
const PREFIXES: &[&str] = &[
    "KITTY_",
    "VSCODE_",
    "ITERM_",
    "ALACRITTY_",
    "WEZTERM_",
    "KONSOLE_",
    "GNOME_TERMINAL_",
    "LC_TERMINAL",
];

/// Termpaper's own variables in a pane, which each pane sets for itself.
pub const PANE_VARIABLES: &[&str] = &[
    "TERMPAPER_PANE_ID",
    "TERMPAPER_WINDOW",
    "TERMPAPER_PROFILE",
    "TERMPAPER_RUN",
    "TERMPAPER_ZDOTDIR",
    "TERMPAPER_ZSH",
    "TERMPAPER_DETACHED",
];

/// The app's own switches, read at its start (`window_platform`): a Termpaper started from a pane does not
/// get them (the split pane wheel-up repro would run there too).
pub const APP_VARIABLES: &[&str] = &[
    "TERMPAPER_TRACE_FRAMES",
    "TERMPAPER_NO_MINI_SPLIT",
    "TERMPAPER_REPRO_SPLIT_WHEEL",
];

/// Whether a pane must not inherit variable `name` (another terminal's, or a pane variable or a switch
/// of Termpaper's). Case-insensitive on Windows, as its environment is.
pub fn not_inherited(name: &str) -> bool {
    let upper;
    let name = if cfg!(windows) {
        upper = name.to_uppercase();
        upper.as_str()
    } else {
        name
    };
    NAMES.contains(&name)
        || PREFIXES.iter().any(|p| name.starts_with(p))
        || PANE_VARIABLES.contains(&name)
        || APP_VARIABLES.contains(&name)
}

/// The variables the app set for itself at start (`sessionbus::prepare`: no session bus).
static KEPT_FROM_PANES: OnceLock<Vec<String>> = OnceLock::new();

/// Names the variables the app set in its own environment for itself (once, at start, before any
/// pane): an ordinary pane's shell does not inherit them from the app.
#[cfg(target_os = "linux")]
pub fn keep_from_panes(names: Vec<String>) {
    let _ = KEPT_FROM_PANES.set(names);
}

/// The variables `keep_from_panes` named (none if it was not called).
pub fn kept_from_panes() -> &'static [String] {
    KEPT_FROM_PANES.get().map_or(&[], Vec::as_slice)
}

/// What every pane says of its terminal: 24-bit colour, Termpaper, and off Windows xterm.js's
/// `TERM`. Windows sets none (as Windows Terminal does): native programs there take a set `TERM`
/// for an MSYS or Cygwin terminal.
pub fn own() -> Vec<(String, String)> {
    let mut own = vec![
        ("COLORTERM", "truecolor"),
        ("TERM_PROGRAM", "Termpaper"),
        ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION")),
    ];
    if !cfg!(windows) {
        own.insert(0, ("TERM", "xterm-256color"));
    }
    own.iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_terminals_variables_are_not_inherited() {
        for name in [
            "TERM",
            "TERM_PROGRAM",
            "TERM_SESSION_ID",
            "COLORTERM",
            "TMUX",
            "TMUX_PANE",
            "STY",
            "KITTY_WINDOW_ID",
            "KITTY_LISTEN_ON",
            "WT_SESSION",
            "WT_PROFILE_ID",
            "VSCODE_INJECTION",
            "ITERM_SESSION_ID",
            "ALACRITTY_WINDOW_ID",
            "WEZTERM_PANE",
            "KONSOLE_VERSION",
            "VTE_VERSION",
            "TERMINAL_EMULATOR",
            "LC_TERMINAL",
            "LC_TERMINAL_VERSION",
            "INSIDE_EMACS",
        ] {
            assert!(not_inherited(name), "{name}");
        }
    }

    #[test]
    fn nor_termpapers_pane_variables() {
        for name in PANE_VARIABLES {
            assert!(not_inherited(name), "{name}");
        }
    }

    #[test]
    fn nor_the_apps_switches() {
        for name in APP_VARIABLES {
            assert!(not_inherited(name), "{name}");
        }
    }

    #[test]
    fn the_shells_own_variables_are() {
        for name in [
            "PATH",
            "HOME",
            "SHELL",
            "LANG",
            "LC_ALL",
            "TERMINFO",
            "TERMPAPER",
            "EDITOR",
            "PWD",
        ] {
            assert!(!not_inherited(name), "{name}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn on_windows_any_case_counts() {
        assert!(not_inherited("wt_session"));
        assert!(not_inherited("Term"));
    }

    #[test]
    fn a_pane_says_it_is_termpaper() {
        let own = own();
        let term = own
            .iter()
            .find(|(k, _)| k == "TERM")
            .map(|(_, v)| v.as_str());
        assert_eq!(
            term,
            if cfg!(windows) {
                None
            } else {
                Some("xterm-256color")
            }
        );
        assert!(own.contains(&("COLORTERM".into(), "truecolor".into())));
        assert!(own.contains(&("TERM_PROGRAM".into(), "Termpaper".into())));
        assert!(
            own.iter().all(|(k, _)| not_inherited(k)),
            "each replaces an inherited one"
        );
    }
}
