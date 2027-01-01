//! Termpaper's side of the dev harness (harness/, README.md "Dev harness"), compiled only with the
//! `dev-harness` feature, which no release build enables (scripts/check-no-harness.mjs checks one).
//! Without it every function here is an empty stub.
//!
//! The harness starts Termpaper with its address and a token in the environment
//! (termpaper_harness_protocol's ENV_URL and ENV_TOKEN), and a profile of its own (`--profile`). The
//! variables are read once, at start, and taken out of the process, so nothing it starts inherits them.
//! At setup the app connects back over a WebSocket on 127.0.0.1, only when it was given an explicit
//! profile that is not the user's own folders, and only to a listener that proves it holds the token
//! (the token itself is never sent); otherwise it says so once in the log and runs as a normal dev
//! build. Connected, it answers the harness's JSON-RPC requests: what the app and its windows
//! are, a window's contents as a PNG (its web view's own snapshot), the log, closing windows and
//! quitting. What a window's page knows (its tabs, panes, their text and input) is asked of that
//! page (src/dev-harness/bridge.ts) through an event, and its answer comes back through another.
//! The app tells the harness of each log line, each window ready and each window gone. Should the
//! harness go away without asking it to quit, it quits too.

/// At start, before any other thread: the harness's variables, read and taken out of the environment.
pub fn take_environment() {
    #[cfg(feature = "dev-harness")]
    live::take_environment();
}

/// The harness's variables as they were at start (`take_environment` took them out), for a restart in
/// place (restart.rs `exec`) and for the holder that starts the next run on Windows (holder.rs): the next
/// run connects to the same harness. None in every other build.
pub fn environment() -> Vec<(String, String)> {
    #[cfg(feature = "dev-harness")]
    return live::environment();
    #[cfg(not(feature = "dev-harness"))]
    Vec::new()
}

/// Whether the harness asked for windows that never take the focus (its own test, ENV_UNFOCUSED).
pub fn unfocused() -> bool {
    #[cfg(feature = "dev-harness")]
    return live::allowed().is_some_and(|c| c.unfocused);
    #[cfg(not(feature = "dev-harness"))]
    false
}

/// Whether the harness's variables ask for windows that never take the focus, read before setup decides
/// whether the run may connect: only for what must be settled before the app starts (macOS's activation
/// policy, which grants nothing).
#[cfg(target_os = "macos")]
pub fn asks_unfocused() -> bool {
    #[cfg(feature = "dev-harness")]
    return live::asks_unfocused();
    #[cfg(not(feature = "dev-harness"))]
    false
}

/// The windows' browser arguments with WebView2's DevTools port added, when the harness asked for one
/// (`ENV_DEVTOOLS_PORT`, its heap checks on Windows); None otherwise, and in every other build.
pub fn browser_args() -> Option<String> {
    #[cfg(all(feature = "dev-harness", windows))]
    return live::devtools_port().map(|port| {
        format!(
            "{} --remote-debugging-port={port}",
            crate::audio::BROWSER_ARGS
        )
    });
    #[cfg(not(all(feature = "dev-harness", windows)))]
    None
}

/// Where the harness asked the main window to open (ENV_BOUNDS): logical x, y, width, height.
pub fn main_bounds() -> Option<(f64, f64, f64, f64)> {
    #[cfg(feature = "dev-harness")]
    return live::allowed()
        .and_then(|c| c.bounds)
        .map(|b| (b.x, b.y, b.width, b.height));
    #[cfg(not(feature = "dev-harness"))]
    None
}

/// Why a run given the harness's variables does not connect, if it does not: it needs `--profile`
/// (`given`), a folder neither inside nor holding any of the user's own (`defaults`).
#[cfg(any(test, feature = "dev-harness"))]
pub fn refusal(given: Option<&std::path::Path>, defaults: &[std::path::PathBuf]) -> Option<String> {
    let Some(given) = given else {
        return Some("the run has no --profile".into());
    };
    // Compared as text, case aside on Windows and macOS, whose file systems mostly ignore it.
    let text = |p: &std::path::Path| {
        let t = std::path::absolute(p)
            .unwrap_or_else(|_| p.to_path_buf())
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_string();
        if cfg!(any(windows, target_os = "macos")) {
            t.to_lowercase()
        } else {
            t
        }
    };
    let profile = text(given);
    for default in defaults {
        let own = text(default);
        let inside = |a: &str, b: &str| a == b || a.starts_with(&format!("{b}/"));
        if inside(&profile, &own) || inside(&own, &profile) {
            return Some(format!(
                "its profile {} is the user's own folders ({})",
                given.display(),
                default.display()
            ));
        }
    }
    None
}

/// Whether `name` is one of the harness's variables, which a pane's shell does not get.
pub fn is_variable(name: &str) -> bool {
    #[cfg(feature = "dev-harness")]
    return wire::ENV_ALL.contains(&name);
    #[cfg(not(feature = "dev-harness"))]
    {
        let _ = name;
        false
    }
}

/// At setup: connects to the harness, when one started this run.
pub fn start(app: &tauri::AppHandle) {
    #[cfg(feature = "dev-harness")]
    live::start(app);
    #[cfg(not(feature = "dev-harness"))]
    let _ = app;
}

/// A line written to termpaper.log, told to the harness.
#[inline]
pub fn log_line(line: &str) {
    #[cfg(feature = "dev-harness")]
    live::notify("log", serde_json::json!({ "line": line }));
    #[cfg(not(feature = "dev-harness"))]
    let _ = line;
}

/// Window `label` is gone.
pub fn window_destroyed(label: &str) {
    #[cfg(feature = "dev-harness")]
    live::window_destroyed(label);
    #[cfg(not(feature = "dev-harness"))]
    let _ = label;
}

/// Window `label`'s page is about to be ended (a recycle): the harness's page requests wait for the page
/// that comes back, as after `window.crashPage`.
pub fn page_going(label: &str) {
    #[cfg(feature = "dev-harness")]
    live::page_going(label);
    #[cfg(not(feature = "dev-harness"))]
    let _ = label;
}

/// The file the harness chose for the next file dialog (`dialog.answer`), taken once: the dialog is not
/// shown, and the code gets the file as if the user had picked it. None in every other build.
pub fn take_dialog_answer() -> Option<std::path::PathBuf> {
    #[cfg(feature = "dev-harness")]
    return live::take_dialog_answer();
    #[cfg(not(feature = "dev-harness"))]
    None
}

/// The pointer `tab.dropOnWindow` stands in for, over window `label` or not, where no window knows its
/// place on the screen (Wayland, where a check cannot move the pointer): for a few seconds after it asked,
/// what `drop_pointer` reads in place of GDK's. None in every other build, and when none was asked.
pub fn drop_pointer(label: &str) -> Option<crate::tear_off::DropPointer> {
    #[cfg(feature = "dev-harness")]
    return live::drop_pointer(label);
    #[cfg(not(feature = "dev-harness"))]
    {
        let _ = label;
        None
    }
}

/// A link the app would hand the system's handler (links.rs), taken by the harness instead: true when it
/// was (a run the harness started, unless it let links through for a hand step with `app.links`), so no
/// browser opens for a check. False in every other build.
pub fn take_link(url: &str) -> bool {
    #[cfg(feature = "dev-harness")]
    return live::take_link(url);
    #[cfg(not(feature = "dev-harness"))]
    {
        let _ = url;
        false
    }
}

#[cfg(feature = "dev-harness")]
use termpaper_harness_protocol as wire;

#[cfg(feature = "dev-harness")]
mod live;

#[cfg(test)]
mod refusal_tests;

#[cfg(all(test, feature = "dev-harness"))]
mod tests;
