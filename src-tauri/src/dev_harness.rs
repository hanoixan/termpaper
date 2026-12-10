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
/// place (restart.rs `exec`): the next image connects to the same harness. None in every other build.
#[cfg_attr(windows, allow(dead_code))]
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
mod live {
    use super::wire::{self, Handler, Peer, RpcError};
    use serde_json::{json, Value};
    use std::collections::{HashMap, HashSet};
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::{self, Sender};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{Emitter, Listener, Manager};

    /// The event a page gets a request on (src/dev-harness/bridge.ts REQUEST_EVENT).
    const REQUEST_EVENT: &str = "devharness-request";
    /// The event a page answers on (REPLY_EVENT there).
    const REPLY_EVENT: &str = "devharness-reply";
    /// The event a page says it listens on (READY_EVENT there).
    const READY_EVENT: &str = "devharness-ready";

    /// The methods a window's page answers (the cases of bridge.ts `answer`).
    const PAGE_METHODS: [&str; 89] = [
        "pane.textBox",
        "pane.pageBox",
        "background.state",
        "background.stats",
        "background.points",
        "background.screen",
        "background.trace",
        "ui.state",
        "ui.query",
        "ui.waitFor",
        "ui.click",
        "ui.scrollTo",
        "ui.dblclick",
        "ui.key",
        "ui.type",
        "ui.set",
        "pane.text",
        "pane.send",
        "pane.run",
        "pane.waitFor",
        "pane.edgeHandles",
        "pane.backgroundFill",
        "pane.miniSplitDrag",
        "titlebar.metrics",
        "pane.glyph",
        "pane.headerText",
        "pane.commandHistory",
        "ui.textOffset",
        "tab.new",
        "tab.close",
        "tab.select",
        "window.new",
        "settings.get",
        "settings.set",
        "pane.split",
        "pane.close",
        "app.shells",
        "app.shellIcon",
        "renderer.health",
        "pane.key",
        "pane.pointer",
        "pane.wheel",
        "pane.input",
        "pane.rightClick",
        "pane.gear",
        "pane.menuItem",
        "pane.select",
        "pane.drag",
        "ui.select",
        "app.checkClipboard",
        "app.editSelectAll",
        "pane.menuMuted",
        "pane.colors",
        "pane.colorState",
        "pane.record",
        "pane.cells",
        "ui.askPermission",
        "pane.link",
        "ui.design",
        "ui.theme",
        "ui.themeOsSwitch",
        "tab.hover",
        "settings.search",
        "settings.toc",
        "pane.cursor",
        "pane.pageContent",
        "pane.placement",
        "ui.keyWalk",
        "keys.capture",
        "keys.press",
        "keys.settingsNav",
        "ui.focusStandIn",
        "ui.fieldMenu",
        "pane.settingsClose",
        "tab.keySelect",
        "tab.drag",
        "ui.hover",
        "ui.appMenu",
        "ui.systemFullScreen",
        "ui.systemMenuBar",
        "ui.barAccessory",
        "ui.barMarker",
        "ui.popupMenu",
        "ui.choosePopup",
        "tab.dropPoint",
        "tab.tearTo",
        "pane.dragTo",
        "pane.dropPoint",
        "pane.layout",
    ];

    /// How long a page has to answer, beyond the wait a request asks for (timeoutMs).
    const PAGE_GRACE: Duration = Duration::from_secs(10);
    /// How long a request waits for its window's page to be listening.
    const READY_WAIT: Duration = Duration::from_secs(20);
    /// How long the app waits for the harness when it starts.
    const CONNECT_WAIT: Duration = Duration::from_secs(10);

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    static PEER: Mutex<Option<Peer>> = Mutex::new(None);
    /// Where a page's answer goes.
    type Answer = Sender<Result<Value, RpcError>>;
    /// Requests sent to a page, waiting for its answer, by id.
    static WAITING: Mutex<Option<HashMap<u64, Answer>>> = Mutex::new(None);
    static NEXT: AtomicU64 = AtomicU64::new(1);
    /// The windows whose page listens (READY_EVENT), by label.
    static READY: Mutex<Option<HashSet<String>>> = Mutex::new(None);

    fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        crate::session::lock(mutex)
    }

    /// What the harness gave this run (its variables, read once at start).
    pub struct Config {
        url: String,
        token: String,
        pub unfocused: bool,
        pub bounds: Option<wire::Bounds>,
        #[cfg_attr(not(windows), allow(dead_code))]
        devtools_port: Option<u16>,
    }

    static CONFIG: OnceLock<Option<Config>> = OnceLock::new();
    /// Whether the run may connect: decided at setup (`start`), where the user's own folders are known.
    static ALLOWED: AtomicBool = AtomicBool::new(false);
    /// The harness asked this run to quit (so a closed connection is no surprise).
    static QUIT_ASKED: AtomicBool = AtomicBool::new(false);
    /// The next file dialog's answer (`dialog.answer`).
    static DIALOG_ANSWER: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);

    pub fn take_dialog_answer() -> Option<std::path::PathBuf> {
        allowed()?;
        lock(&DIALOG_ANSWER).take()
    }

    /// The pointer `tab.dropOnWindow` stands in for (`drop_pointer`): the window it is over, the point
    /// (the page's CSS px, and the page's width, so it scales by 1), and until when it holds.
    #[allow(clippy::type_complexity)]
    static DROP_POINTER: Mutex<Option<(String, f64, f64, f64, Instant)>> = Mutex::new(None);
    /// How long a stand-in pointer holds: the drop's tear-off and its announcement come well within it.
    const DROP_POINTER_HOLDS: Duration = Duration::from_secs(15);

    pub fn drop_pointer(label: &str) -> Option<crate::tear_off::DropPointer> {
        allowed()?;
        let held = lock(&DROP_POINTER);
        let (over, x, y, width, until) = held.as_ref()?;
        (Instant::now() < *until).then(|| crate::tear_off::DropPointer {
            over: over == label,
            x: *x,
            y: *y,
            width: *width,
        })
    }

    /// The links the app was asked to open, in order (`take_link`), and whether they go to the system
    /// as well (`app.links` with `real`: a hand step's).
    static LINKS: Mutex<Vec<String>> = Mutex::new(Vec::new());
    static LINKS_REAL: AtomicBool = AtomicBool::new(false);

    pub fn take_link(url: &str) -> bool {
        if allowed().is_none() {
            return false;
        }
        lock(&LINKS).push(url.to_string());
        !LINKS_REAL.load(Ordering::SeqCst)
    }

    /// `app.links`: the links asked for so far (`opened`), and whether they reach the system (`real`);
    /// `real` sets that, `clear` forgets those asked for.
    fn links(params: &Value) -> Value {
        if let Some(real) = params["real"].as_bool() {
            LINKS_REAL.store(real, Ordering::SeqCst);
        }
        let mut links = lock(&LINKS);
        let opened = json!(*links);
        if params["clear"].as_bool() == Some(true) {
            links.clear();
        }
        json!({ "opened": opened, "real": LINKS_REAL.load(Ordering::SeqCst) })
    }

    pub fn take_environment() {
        let read = |name: &str| {
            std::env::var(name)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let config = match (read(wire::ENV_URL), read(wire::ENV_TOKEN)) {
            (Some(url), Some(token)) => Some(Config {
                url,
                token,
                unfocused: read(wire::ENV_UNFOCUSED).as_deref() == Some("1"),
                bounds: read(wire::ENV_BOUNDS).and_then(|b| wire::Bounds::parse(&b)),
                devtools_port: read(wire::ENV_DEVTOOLS_PORT).and_then(|p| p.parse().ok()),
            }),
            _ => None,
        };
        // Before any thread is started: nothing this process starts inherits them.
        for name in wire::ENV_ALL {
            std::env::remove_var(name);
        }
        let _ = CONFIG.set(config);
    }

    #[cfg_attr(windows, allow(dead_code))]
    pub fn environment() -> Vec<(String, String)> {
        let Some(Some(c)) = CONFIG.get() else {
            return Vec::new();
        };
        let mut env = vec![
            (wire::ENV_URL.to_string(), c.url.clone()),
            (wire::ENV_TOKEN.to_string(), c.token.clone()),
        ];
        if c.unfocused {
            env.push((wire::ENV_UNFOCUSED.to_string(), "1".into()));
        }
        if let Some(b) = c.bounds {
            env.push((wire::ENV_BOUNDS.to_string(), b.to_env()));
        }
        if let Some(p) = c.devtools_port {
            env.push((wire::ENV_DEVTOOLS_PORT.to_string(), p.to_string()));
        }
        env
    }

    #[cfg(target_os = "macos")]
    pub fn asks_unfocused() -> bool {
        CONFIG
            .get()
            .and_then(Option::as_ref)
            .is_some_and(|c| c.unfocused)
    }

    /// The DevTools port the harness asked for: a number only, from a run given a scratch profile.
    #[cfg(windows)]
    pub fn devtools_port() -> Option<u16> {
        CONFIG
            .get()
            .and_then(Option::as_ref)
            .and_then(|c| c.devtools_port)
    }

    /// The harness's settings, once the run is allowed to connect.
    pub fn allowed() -> Option<&'static Config> {
        if !ALLOWED.load(Ordering::SeqCst) {
            return None;
        }
        CONFIG.get().and_then(Option::as_ref)
    }

    pub fn notify(method: &str, params: Value) {
        if let Some(peer) = lock(&PEER).as_ref() {
            peer.notify(method, params);
        }
    }

    pub fn page_going(label: &str) {
        if let Some(ready) = lock(&READY).as_mut() {
            ready.remove(label);
        }
    }

    pub fn window_destroyed(label: &str) {
        if let Some(ready) = lock(&READY).as_mut() {
            ready.remove(label);
        }
        notify("window.closed", json!({ "label": label }));
    }

    pub fn start(app: &tauri::AppHandle) {
        let Some(config) = CONFIG.get().and_then(Option::as_ref) else {
            return;
        };
        let paths = app.path();
        let defaults: Vec<_> = [
            paths.app_data_dir(),
            paths.app_local_data_dir(),
            paths.app_config_dir(),
            paths.app_cache_dir(),
            paths.app_log_dir(),
        ]
        .into_iter()
        .flatten()
        .collect();
        let given = app.state::<crate::LaunchArgs>().0.profile.clone();
        let profile = given.as_ref().and(crate::self_test::profile());
        if let Some(why) = super::refusal(profile, &defaults) {
            crate::applog::info(&format!(
                "dev harness: not connecting: {why}; this is a normal dev build"
            ));
            return;
        }
        ALLOWED.store(true, Ordering::SeqCst);
        let (url, token) = (config.url.clone(), config.token.clone());
        let _ = APP.set(app.clone());
        app.listen_any(REPLY_EVENT, |event| answered(event.payload()));
        app.listen_any(READY_EVENT, |event| {
            let label = serde_json::from_str::<Value>(event.payload())
                .ok()
                .and_then(|v| v["label"].as_str().map(str::to_string));
            if let Some(label) = label {
                lock(&READY)
                    .get_or_insert_with(HashSet::new)
                    .insert(label.clone());
                notify("window.ready", json!({ "label": label }));
            }
        });
        std::thread::spawn(move || {
            let started = Instant::now();
            let socket = loop {
                match wire::connect(&url, &token) {
                    Ok(socket) => break socket,
                    // A listener that cannot prove it holds the token is not asked again.
                    Err(e)
                        if started.elapsed() > CONNECT_WAIT
                            || e.contains(wire::NOT_THE_HARNESS) =>
                    {
                        ALLOWED.store(false, Ordering::SeqCst);
                        crate::applog::info(&format!(
                            "dev harness: not connected to {url}: {e}; this is a normal dev build"
                        ));
                        return;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(250)),
                }
            };
            let peer = match Peer::start(socket, Arc::new(Answers)) {
                Ok(peer) => peer,
                Err(e) => {
                    crate::applog::warn(&format!("dev harness: the connection did not start: {e}"));
                    return;
                }
            };
            *lock(&PEER) = Some(peer.clone());
            crate::applog::info(&format!("dev harness: connected to {url}"));
            if let Err(e) = peer.request("hello", info(), Duration::from_secs(10)) {
                crate::applog::warn(&format!(
                    "dev harness: the harness did not answer hello: {e}"
                ));
            }
        });
    }

    /// The app, as hello and app.info tell it.
    fn info() -> Value {
        json!({
            "version": env!("CARGO_PKG_VERSION"),
            "pid": std::process::id(),
            "platform": std::env::consts::OS,
            "exe": std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()),
            "profile": crate::self_test::profile().map(|p| p.to_string_lossy().into_owned()),
            "frame": if crate::frame::system() { "system" } else { "termpaper" },
            // Whether a window's place can be set and read back: not on Wayland, where the compositor
            // places windows and tells no app where they are, unless it is KWin (asked: kwin.rs).
            "positions": !wayland() || kwin_here(),
            // KDE on Wayland: KWin places the windows and reads their places (and the pointer's) back.
            "kwin": kwin_here(),
            "unfocused": super::unfocused(),
        })
    }

    /// Whether the app's windows are Wayland ones (screen_space.rs's test, which reads a GDK_BACKEND
    /// list such as `x11,wayland` by its first entry, as GDK does).
    fn wayland() -> bool {
        crate::screen_space::wayland()
    }

    /// KDE on Wayland: KWin places windows and reads their places back (kwin.rs).
    fn kwin_here() -> bool {
        #[cfg(target_os = "linux")]
        return crate::kwin::here();
        #[cfg(not(target_os = "linux"))]
        false
    }

    /// Where KWin has `window`, logical px (KDE on Wayland only).
    #[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
    fn kwin_place(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
        #[cfg(target_os = "linux")]
        return tauri::async_runtime::block_on(crate::kwin::geometry(window)).map(|p| (p.x, p.y));
        #[cfg(not(target_os = "linux"))]
        None
    }

    struct Answers;

    impl Handler for Answers {
        fn request(&self, method: &str, params: Value) -> Result<Value, RpcError> {
            let app = APP.get().ok_or("the app is not up")?;
            match method {
                "app.info" => {
                    let mut info = info();
                    info["windows"] = windows(app);
                    Ok(info)
                }
                "window.list" => Ok(windows(app)),
                "window.capture" => capture(app, &params),
                "window.close" => {
                    window_of(app, &params)?
                        .close()
                        .map_err(|e| RpcError::failed(e.to_string()))?;
                    Ok(Value::Null)
                }
                "window.crashPage" => crash_page(app, &params),
                "window.trimMemory" => trim_memory(app, &params),
                "window.jsHeap" => js_heap(app, &params),
                "app.heap" => Ok(json!({ "heapMb": malloc_heap_mb() })),
                // The permission requests the engine was refused, so no prompt showed (engine.rs).
                "app.permissions" => Ok(json!({ "refused": crate::engine::refused_permissions() })),
                // Whether a read of another program's clipboard would raise macOS's paste alert
                // (clipboard.rs). AppKit's: on the main thread.
                "app.clipboardAccess" => {
                    let (tx, rx) = std::sync::mpsc::channel();
                    app.run_on_main_thread(move || {
                        let _ = tx.send(crate::clipboard::access());
                    })
                    .map_err(|e| RpcError::failed(e.to_string()))?;
                    let access = rx
                        .recv_timeout(Duration::from_secs(5))
                        .map_err(|_| RpcError::failed("the main thread did not answer"))?;
                    Ok(json!({ "access": access }))
                }
                "window.move" => move_window(app, &params),
                "window.near" => window_near(app, &params),
                "app.which" => which(&params),
                // Keys and the mouse through the system's input path to the web view, no focus taken
                // (os_input.rs).
                "os.key" => os_key(app, &params),
                "os.type" => os_type(app, &params),
                "os.mouse" => os_mouse(app, &params),
                "window.under" => windows_under(app, &params),
                "background.render" => background_render(app, params),
                "background.truth" => background_truth(app, params),
                "background.drag" => background_drag(app, params),
                "background.match" => background_match(app, params),
                "background.sound" => Ok(crate::system_sound::harness(app, &params)),
                "background.compare" => background_compare(app, &params),
                "window.maximizeQuietly" => maximize_quietly(app, &params),
                // macOS's menu bar over the window's top as the app reads it (menu_bar.rs).
                "window.menuBar" => Ok(crate::menu_bar::describe(&window_of(app, &params)?)),
                // What covers the bar in macOS's full screen title bar window, and the pixels that prove it
                // (bar_cover.rs); macOS's full screen entered or left for real.
                "window.barCover" => Ok(crate::bar_cover::bar_cover(
                    &window_of(app, &params)?,
                    &params,
                )),
                "window.nativeFullScreen" => Ok(crate::bar_cover::native_full_screen(
                    &window_of(app, &params)?,
                    &params,
                )),
                "window.captionPresses" => caption_presses(app, &params),
                "window.captionClick" => caption_click(app, &params),
                "window.showQuietly" => show_quietly(app, &params),
                "window.minimizeQuietly" => minimize_quietly(app, &params),
                "window.captionPaint" => caption_paint(app, &params),
                // The Mac's menu bar as made (edit_menu.rs), and one of its items chosen as a click would.
                "app.menu" => Ok(crate::edit_menu::describe(app)),
                "app.menuChoose" => {
                    let id = params["id"].as_str().ok_or("app.menuChoose needs an id")?;
                    Ok(json!({ "chosen": crate::edit_menu::choose(app, id) }))
                }
                // Windows' Redirection Guard in Termpaper and in each pane's shell (redirection_guard.rs).
                "app.redirectionGuard" => Ok(redirection_guard(app)),
                "dialog.answer" => dialog_answer(app, &params),
                "tab.dropOnWindow" => drop_on_window(app, &params),
                "tab.tearOff" => tear_off(app, &params),
                "pane.dropOnWindow" => pane_drop_on_window(app, &params),
                "windowSet.place" => window_set_place(app, &params),
                // The links the app was asked to open, taken instead of opened (links.rs).
                "app.links" => Ok(links(&params)),
                // macOS: URLs the system opened with Termpaper, given to the handler RunEvent::Opened calls.
                "app.opened" => opened(app, &params),
                "log.read" => log_read(&params),
                // With `update`, as for an update: every window saved to come back, then closed (updates.rs).
                "app.quit" if params["update"] == json!(true) => quit_for_update(app),
                "app.quit" => quit(app),
                m if PAGE_METHODS.contains(&m) => ask_page(app, m, params),
                other => Err(RpcError::method_not_found(other)),
            }
        }

        fn closed(&self, why: &str) {
            *lock(&PEER) = None;
            if QUIT_ASKED.load(Ordering::SeqCst) {
                crate::applog::info(&format!("dev harness: the connection closed ({why})"));
            } else if let Some(app) = APP.get() {
                // The harness went away (it crashed, or was stopped): its Termpaper goes with it.
                crate::applog::warn(&format!(
                    "dev harness: the harness went away ({why}): quitting"
                ));
                let _ = quit(app);
            }
        }
    }

    /// `app.opened`: `urls` handed to open_with.rs's handler, as macOS's RunEvent::Opened hands them (Finder's
    /// Open With, `open -a`, a terminal URL): each one's command, or why it runs nothing (`runs`), and on macOS,
    /// unless `dry`, a window opened for each that runs something (`opened`). The handler is macOS's alone.
    fn opened(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let texts = params["urls"]
            .as_array()
            .ok_or("app.opened needs urls")?
            .iter()
            .map(|u| {
                u.as_str()
                    .map(str::to_string)
                    .ok_or("app.opened's urls are strings")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let urls = texts
            .iter()
            .map(|t| {
                tauri::Url::parse(t).map_err(|e| RpcError::failed(format!("not a URL: {t}: {e}")))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let executable = |p: &std::path::Path| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::metadata(p)
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            {
                let _ = p;
                false
            }
        };
        let runs: Vec<Value> = urls
            .iter()
            .map(|u| match crate::open_with::run_for(u, executable) {
                Ok(run) => json!({ "command": run.command }),
                Err(why) => json!({ "refused": why }),
            })
            .collect();
        let dry = params["dry"] == json!(true);
        #[cfg(target_os = "macos")]
        if !dry {
            crate::open_with::open(app, &urls);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = app;
        Ok(json!({ "opened": cfg!(target_os = "macos") && !dry, "runs": runs }))
    }

    /// Whether Termpaper and each pane's shell have Windows' Redirection Guard on (null where it cannot
    /// be read; elsewhere than Windows there is none: `supported` false).
    fn redirection_guard(app: &tauri::AppHandle) -> Value {
        #[cfg(windows)]
        {
            let read = |r: Result<bool, String>| match r {
                Ok(on) => json!(on),
                Err(e) => json!({ "error": e }),
            };
            let sessions = app.state::<crate::session::SessionManager>();
            let panes: Vec<Value> = sessions
                .ids()
                .into_iter()
                .map(|id| {
                    let pid = sessions
                        .with_session(&id, |s| s.killer.pid())
                        .ok()
                        .flatten();
                    let guard = match pid {
                        Some(pid) => read(crate::redirection_guard::guarded_pid(pid)),
                        None => json!({ "error": "no shell process" }),
                    };
                    json!({ "id": id, "pid": pid, "guard": guard })
                })
                .collect();
            json!({
                "supported": true,
                "app": read(crate::redirection_guard::guarded_pid(std::process::id())),
                "panes": panes,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = app;
            json!({ "supported": false, "panes": [] })
        }
    }

    fn label_of(params: &Value) -> &str {
        params["window"].as_str().unwrap_or("main")
    }

    fn window_of(app: &tauri::AppHandle, params: &Value) -> Result<tauri::WebviewWindow, RpcError> {
        let label = label_of(params);
        app.get_webview_window(label)
            .ok_or_else(|| RpcError::failed(format!("no window {label}")))
    }

    /// Every window: its label, title, place and size (logical), and state.
    fn windows(app: &tauri::AppHandle) -> Value {
        let mut all: Vec<_> = app.webview_windows().into_values().collect();
        all.sort_by(|a, b| a.label().cmp(b.label()));
        let ready = lock(&READY).clone().unwrap_or_default();
        Value::Array(
            all.iter()
                .map(|w| {
                    let scale = w.scale_factor().unwrap_or(1.0);
                    // Under KWin its place is KWin's to tell (Wayland reads 0, 0).
                    let position = if kwin_here() {
                        kwin_place(w).map(|(x, y)| tauri::LogicalPosition::new(x, y))
                    } else {
                        w.outer_position().ok().map(|p| p.to_logical::<f64>(scale))
                    };
                    let size = w.inner_size().ok().map(|s| s.to_logical::<f64>(scale));
                    json!({
                        "label": w.label(),
                        "title": w.title().ok(),
                        "x": position.map(|p| p.x),
                        "y": position.map(|p| p.y),
                        "width": size.map(|s| s.width),
                        "height": size.map(|s| s.height),
                        "scale": scale,
                        "focused": w.is_focused().ok(),
                        "visible": w.is_visible().ok(),
                        "minimized": w.is_minimized().ok(),
                        "maximized": w.is_maximized().ok(),
                        "ready": ready.contains(w.label()),
                    })
                })
                .collect(),
        )
    }

    fn number(params: &Value, key: &str) -> Result<f64, RpcError> {
        params[key]
            .as_f64()
            .ok_or_else(|| RpcError::failed(format!("{key} is not a number")))
    }

    /// Moves and sizes a window (logical px, its outer place and its inner size, as a saved window is
    /// put back), never activating it; then every window, as window.list has them.
    fn move_window(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let (x, y) = (number(params, "x")?, number(params, "y")?);
        let (width, height) = (number(params, "width")?, number(params, "height")?);
        crate::frame::set_inner_size(&window, width, height)
            .map_err(|e| RpcError::failed(e.to_string()))?;
        if kwin_here() {
            // Wayland: KWin moves it, as a restore asks it to.
            #[cfg(target_os = "linux")]
            if !tauri::async_runtime::block_on(crate::kwin::window_place(
                window.clone(),
                x,
                y,
                width,
                height,
            )) {
                return Err(RpcError::failed("KWin did not place the window"));
            }
        } else {
            window
                .set_position(tauri::LogicalPosition::new(x, y))
                .map_err(|e| RpcError::failed(e.to_string()))?;
        }
        std::thread::sleep(Duration::from_millis(300));
        Ok(windows(app))
    }

    /// Whether `window`'s place on the screen is unknown to it (Wayland), as `drop_pointer` finds: there a
    /// drop is found by the pointer over a window, not by the drop's screen point. GDK's, on the main thread.
    fn places_unknown(window: &tauri::WebviewWindow) -> Result<bool, RpcError> {
        #[cfg(target_os = "linux")]
        {
            let (tx, rx) = std::sync::mpsc::channel();
            let w = window.clone();
            window
                .run_on_main_thread(move || {
                    let _ = tx.send(crate::tear_off::linux::drop_pointer(&w).is_some());
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            rx.recv_timeout(Duration::from_secs(5))
                .map_err(|_| RpcError::failed("the main thread did not answer"))
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = window;
            Ok(false)
        }
    }

    /// `tab.dropOnWindow`: tab `from` of window `window` (main) dragged by the page's own mouse events onto
    /// window `target`'s strip, over its tab `before` (0; past its last tab for more than it has), and let go;
    /// then waited for (up to 15 s) until `target` has a tab more. Where the windows' places are known the
    /// drag's screen point is that spot's (the target's place plus the spot in its page); where they are not
    /// (Wayland), the pointer is stood in for over that spot of the target (`drop_pointer`), as GDK reads
    /// it after a real drop there. The windows before and after, the target's tabs before and after, which
    /// of its tabs is the dropped one (the active one), and whether the pointer was stood in for.
    fn drop_on_window(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let source = label_of(params).to_string();
        let target = params["target"]
            .as_str()
            .ok_or("tab.dropOnWindow needs a target window")?
            .to_string();
        if target == source {
            return Err(RpcError::failed(
                "the target is the window the tab is dragged from",
            ));
        }
        let target_window = app
            .get_webview_window(&target)
            .ok_or_else(|| RpcError::failed(format!("no window {target}")))?;
        let from = params["from"].as_u64().unwrap_or(0);
        let before = params["before"].as_u64().unwrap_or(0);
        let windows_before: Vec<String> = app.webview_windows().into_keys().collect();
        let point = ask_page(
            app,
            "tab.dropPoint",
            json!({ "window": target, "before": before }),
        )?;
        let (x, y, inner_width) = (
            point["x"].as_f64().ok_or("tab.dropPoint gave no x")?,
            point["y"].as_f64().ok_or("tab.dropPoint gave no y")?,
            point["innerWidth"].as_f64().unwrap_or(0.0),
        );
        let tabs_before = point["tabs"].as_u64().unwrap_or(0);
        let stood_in = places_unknown(&target_window)?;
        let (screen_x, screen_y) = if stood_in {
            *lock(&DROP_POINTER) = Some((
                target.clone(),
                x,
                y,
                inner_width,
                Instant::now() + DROP_POINTER_HOLDS,
            ));
            (x, y)
        } else {
            let scale = target_window.scale_factor().unwrap_or(1.0);
            let place = target_window
                .outer_position()
                .map_err(|e| RpcError::failed(e.to_string()))?
                .to_logical::<f64>(scale);
            (place.x + x, place.y + y)
        };
        let dragged = ask_page(
            app,
            "tab.tearTo",
            json!({ "window": source, "from": from, "screenX": screen_x, "screenY": screen_y }),
        );
        let state = || ask_page(app, "ui.state", json!({ "window": target }));
        let count = |state: &Value| state["tabs"].as_array().map_or(0, |t| t.len() as u64);
        let asked = Instant::now();
        let waited = (|| {
            let mut after = state()?;
            while dragged.is_ok()
                && count(&after) <= tabs_before
                && asked.elapsed() < Duration::from_secs(15)
            {
                std::thread::sleep(Duration::from_millis(100));
                after = state()?;
            }
            Ok::<_, RpcError>(after)
        })();
        // Whatever came of it (a failed read too), a later drop reads GDK again.
        *lock(&DROP_POINTER) = None;
        let after = waited?;
        dragged?;
        // A window opened for the tab instead would show up a moment after.
        std::thread::sleep(Duration::from_millis(500));
        let windows_after: Vec<String> = app.webview_windows().into_keys().collect();
        let tabs = after["tabs"].as_array().cloned().unwrap_or_default();
        let active = tabs.iter().position(|t| t["active"] == json!(true));
        Ok(json!({
            "standIn": stood_in,
            "tabsBefore": tabs_before,
            "tabs": tabs.len(),
            "dropped": active,
            "windowsBefore": windows_before.len(),
            "windows": windows_after.len(),
            "newWindows": windows_after.iter().filter(|w| !windows_before.contains(w)).collect::<Vec<_>>(),
        }))
    }

    /// `pane.dropOnWindow`: what `drag` names in window `window` (main) — `{ "tab": i }`, a tab of its strip, or
    /// `{ "pane": i }`, a pane of its shown tab by its bar — dragged by the page's own mouse events onto window
    /// `target` at `to` (`{ "pane": j, "edge": "right" }`, that slice of pane j of its shown tab, `"center"`
    /// its middle; `{ "before": k }`, its strip over tab k) and let go (src/dev-harness/pane-drag.ts). Where the
    /// windows' places are known the drag's screen point is that spot's; where they are not (Wayland) the
    /// pointer is stood in for over it (`drop_pointer`), as `tab.dropOnWindow` does. Then waited for (up to
    /// `waitMs`, 15 s) until `target` has a pane more; a drop it refuses (a pane's middle) waits `waitMs`
    /// (3 s by default for it). What the page dragged from showed before the release (`shown`), what the
    /// target showed of the drag as it passed over it (`targetShown`: the edge of the pane's half it showed
    /// last, and whether its strip's marker showed), the target's panes and tabs before and after, the
    /// windows opened, and whether the pointer was stood in for.
    fn pane_drop_on_window(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let source = label_of(params).to_string();
        let target = params["target"]
            .as_str()
            .ok_or("pane.dropOnWindow needs a target window")?
            .to_string();
        if target == source {
            return Err(RpcError::failed(
                "the target is the window dragged from (pane.dragTo drags within a window)",
            ));
        }
        let target_window = app
            .get_webview_window(&target)
            .ok_or_else(|| RpcError::failed(format!("no window {target}")))?;
        let windows_before: Vec<String> = app.webview_windows().into_keys().collect();
        // What the target shows of the drag is watched from here (`seen`, read back with its counts).
        let point = ask_page(
            app,
            "pane.dropPoint",
            json!({ "window": target, "to": params["to"], "watch": true }),
        )?;
        let (x, y, inner_width) = (
            point["x"].as_f64().ok_or("pane.dropPoint gave no x")?,
            point["y"].as_f64().ok_or("pane.dropPoint gave no y")?,
            point["innerWidth"].as_f64().unwrap_or(0.0),
        );
        let panes_before = point["panes"].as_u64().unwrap_or(0);
        let tabs_before = point["tabs"].as_u64().unwrap_or(0);
        let stood_in = places_unknown(&target_window)?;
        let (screen_x, screen_y) = if stood_in {
            *lock(&DROP_POINTER) = Some((
                target.clone(),
                x,
                y,
                inner_width,
                Instant::now() + DROP_POINTER_HOLDS,
            ));
            (x, y)
        } else {
            let scale = target_window.scale_factor().unwrap_or(1.0);
            let place = target_window
                .inner_position()
                .map_err(|e| RpcError::failed(e.to_string()))?
                .to_logical::<f64>(scale);
            (place.x + x, place.y + y)
        };
        let mut drag = json!({ "window": source, "drag": params["drag"], "screenX": screen_x, "screenY": screen_y });
        // Where no window knows its place but KWin can read it (KDE on Wayland), the moves off the page are
        // where a real pointer over that spot of the target is in the page dragged from (both pages unzoomed:
        // a CSS px a logical px), and the target finds it by the pages' places (src/drag-screen.ts); a rest
        // long enough for both places to be read first.
        if let Some((cx, cy)) = stood_in
            .then(|| source_point_by_kwin(app, &source, &target_window, x, y))
            .flatten()
        {
            drag["clientX"] = json!(cx);
            drag["clientY"] = json!(cy);
            drag["restMs"] = json!(1500);
        }
        let dragged = ask_page(app, "pane.dragTo", drag);
        let refused = params["to"]["edge"] == json!("center");
        let wait = Duration::from_millis(params["waitMs"].as_u64().unwrap_or(if refused {
            3000
        } else {
            15000
        }));
        let mut seen = Value::Null;
        let mut counts = || -> Result<(u64, u64), RpcError> {
            let p = ask_page(
                app,
                "pane.dropPoint",
                json!({ "window": target, "to": params["to"] }),
            )
            .or_else(|_| {
                ask_page(
                    app,
                    "pane.dropPoint",
                    json!({ "window": target, "to": { "before": 0 } }),
                )
            })?;
            seen = p["seen"].clone();
            Ok((
                p["panes"].as_u64().unwrap_or(0),
                p["tabs"].as_u64().unwrap_or(0),
            ))
        };
        let asked = Instant::now();
        let waited = (|| {
            let mut after = counts()?;
            while dragged.is_ok() && after.0 <= panes_before && asked.elapsed() < wait {
                std::thread::sleep(Duration::from_millis(100));
                after = counts()?;
            }
            Ok::<_, RpcError>(after)
        })();
        // Whatever came of it (a failed read too), a later drop reads GDK again.
        *lock(&DROP_POINTER) = None;
        let after = waited?;
        let dragged = dragged?;
        // A window opened for it instead would show up a moment after.
        std::thread::sleep(Duration::from_millis(500));
        let windows_after: Vec<String> = app.webview_windows().into_keys().collect();
        Ok(json!({
            "standIn": stood_in,
            "shown": dragged["shown"],
            "targetShown": seen,
            "panesBefore": panes_before,
            "panes": after.0,
            "tabsBefore": tabs_before,
            "tabs": after.1,
            "newWindows": windows_after.iter().filter(|w| !windows_before.contains(w)).collect::<Vec<_>>(),
        }))
    }

    /// Where a pointer over (`x`, `y`) of `target`'s page is in window `source`'s page, by KWin's reading of
    /// both pages' places (`kwin::client_place`), logical px taken for CSS px; None where KWin is not asked
    /// or did not answer.
    #[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
    fn source_point_by_kwin(
        app: &tauri::AppHandle,
        source: &str,
        target: &tauri::WebviewWindow,
        x: f64,
        y: f64,
    ) -> Option<(f64, f64)> {
        #[cfg(target_os = "linux")]
        {
            if !crate::kwin::here() {
                return None;
            }
            let source = app.get_webview_window(source)?;
            let from = tauri::async_runtime::block_on(crate::kwin::client_place(&source))?;
            let to = tauri::async_runtime::block_on(crate::kwin::client_place(target))?;
            Some((to.x + x - from.x, to.y + y - from.y))
        }
        #[cfg(not(target_os = "linux"))]
        None
    }

    /// Where `window` is on the screen and how big, logical px: under KWin, KWin's reading (Wayland reads
    /// 0, 0); elsewhere the system's (outer place, inner size). None where it cannot be read.
    fn window_rect(window: &tauri::WebviewWindow) -> Option<[f64; 4]> {
        let scale = window.scale_factor().unwrap_or(1.0);
        let (x, y) = if kwin_here() {
            kwin_place(window)?
        } else {
            let p = window.outer_position().ok()?.to_logical::<f64>(scale);
            (p.x, p.y)
        };
        let size = window.inner_size().ok()?.to_logical::<f64>(scale);
        Some([x, y, size.width, size.height])
    }

    /// A screen point in window `source` that no other window covers: where a tab let go there lands in
    /// no window (the source never takes its own drop), and a new window opens for it. Its middle, else
    /// the first point of a grid over it.
    fn clear_point(app: &tauri::AppHandle, source: &str) -> Result<(f64, f64), RpcError> {
        let mut source_rect = None;
        let mut others = Vec::new();
        for w in app.webview_windows().into_values() {
            let Some(rect) = window_rect(&w) else {
                continue;
            };
            if w.label() == source {
                source_rect = Some(rect);
            } else {
                others.push(rect);
            }
        }
        let [x, y, width, height] = source_rect.ok_or_else(|| {
            RpcError::failed(format!("window {source}'s place could not be read"))
        })?;
        let inside = |r: &[f64; 4], px: f64, py: f64| {
            px >= r[0] - 8.0
                && px <= r[0] + r[2] + 8.0
                && py >= r[1] - 8.0
                && py <= r[1] + r[3] + 8.0
        };
        let mut points = vec![(x + width / 2.0, y + height / 2.0)];
        for i in 1..8 {
            for j in 1..8 {
                points.push((x + width * i as f64 / 8.0, y + height * j as f64 / 8.0));
            }
        }
        // Else beside every window: right of the rightmost, then below the lowest (the new window opens
        // there, maybe partly off the screen; a check moves it where it wants it).
        let right = others.iter().fold(x + width, |m, r| m.max(r[0] + r[2]));
        let bottom = others.iter().fold(y + height, |m, r| m.max(r[1] + r[3]));
        points.push((right + 60.0, y + 40.0));
        points.push((x + 40.0, bottom + 60.0));
        points
            .into_iter()
            .find(|&(px, py)| !others.iter().any(|r| inside(r, px, py)))
            .ok_or_else(|| {
                RpcError::failed(format!(
                    "every spot of window {source} is under another window: no drop there lands in none"
                ))
            })
    }

    /// Where KWin has the pointer (logical px, kwin.rs `kwin_cursor`); None where KWin is not asked.
    fn kwin_pointer() -> Option<(f64, f64)> {
        let at = tauri::async_runtime::block_on(crate::kwin::kwin_cursor())?;
        Some((at["x"].as_f64()?, at["y"].as_f64()?))
    }

    /// Whether an offset (dx, dy) is within `tolerance` px both ways.
    fn within(offset: Option<(f64, f64)>, tolerance: f64) -> bool {
        offset.is_some_and(|(dx, dy)| dx.abs() <= tolerance && dy.abs() <= tolerance)
    }

    /// `tab.tearOff`: tab `from` of window `window` (main) dragged off its strip by the page's own mouse
    /// events and let go over no window, so a window of its own opens for it (tab-manager.ts `tearOffTab`);
    /// then waited for (up to 15 s) until that window is there and its page listens. Where the windows'
    /// places are known the drop's screen point is a spot of the source window no other covers (the source
    /// never takes its own drop), else one beside every window; where they are not (Wayland) the pointer GDK reads after the drop is stood
    /// in for over no window. The new window (`newWindow`), the grab point its tab was dragged by (`anchor`),
    /// the windows before and after.
    ///
    /// With `place`, also where the new window opened against where the pointer put it (its top left is the
    /// pointer less the grab point): under KWin the pointer is KWin's (`kwin_cursor`, read before the drag and
    /// again after, the app reading it between: the nearer counts), elsewhere the drop's screen point; read for
    /// up to 8 s (KWin's placing takes a second or so) until it is within `tolerance` (3 px). `placed` says
    /// whether it was (null where no place can be read: Wayland without KWin), with the pointer, the window's
    /// place and the offset.
    fn tear_off(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let source = label_of(params).to_string();
        let source_window = window_of(app, params)?;
        let from = params["from"].as_u64().unwrap_or(0);
        let place = params["place"] == json!(true);
        let tolerance = params["tolerance"].as_f64().unwrap_or(3.0);
        let windows_before: Vec<String> = app.webview_windows().into_keys().collect();
        let kwin = kwin_here();
        let stood_in = places_unknown(&source_window)?;
        let (screen_x, screen_y) = if stood_in {
            // Wayland: the drop's screen point is the dragging window's own and says nothing (the stand-in
            // pointer below decides; under KWin the new window goes where KWin's pointer is).
            (200.0, 200.0)
        } else {
            clear_point(app, &source)?
        };
        if stood_in {
            // Over no window: every other window hears the drop as not over it.
            *lock(&DROP_POINTER) = Some((
                String::new(),
                0.0,
                0.0,
                0.0,
                Instant::now() + DROP_POINTER_HOLDS,
            ));
        }
        let pointer_before = if place && kwin { kwin_pointer() } else { None };
        // With `pane`, that pane of the shown tab dragged by its bar instead (src/dev-harness/pane-drag.ts).
        let dragged = match params["pane"].as_u64() {
            Some(pane) => ask_page(
                app,
                "pane.dragTo",
                json!({ "window": source, "drag": { "pane": pane }, "screenX": screen_x, "screenY": screen_y }),
            ),
            None => ask_page(
                app,
                "tab.tearTo",
                json!({ "window": source, "from": from, "screenX": screen_x, "screenY": screen_y }),
            ),
        };
        let asked = Instant::now();
        let mut opened: Option<String> = None;
        while dragged.is_ok() && asked.elapsed() < Duration::from_secs(15) {
            opened = app
                .webview_windows()
                .into_keys()
                .find(|w| !windows_before.contains(w));
            if opened.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        // The other windows have heard the drop (the new window opens only once none took it).
        *lock(&DROP_POINTER) = None;
        let dragged = dragged?;
        let label = opened
            .ok_or_else(|| RpcError::failed("no window opened for the torn-off tab in 15 s"))?;
        while !lock(&READY).as_ref().is_some_and(|r| r.contains(&label)) {
            if asked.elapsed() > Duration::from_secs(15) + READY_WAIT {
                return Err(RpcError::failed(format!(
                    "the torn-off tab's window {label}'s page is not listening"
                )));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let windows_after: Vec<String> = app.webview_windows().into_keys().collect();
        let anchor = dragged["anchor"].clone();
        let mut out = json!({
            "newWindow": label,
            "anchor": anchor,
            "standIn": stood_in,
            "kwin": kwin,
            "windowsBefore": windows_before.len(),
            "windows": windows_after.len(),
        });
        if !place {
            return Ok(out);
        }
        let (ax, ay) = (
            anchor["x"].as_f64().ok_or("tab.tearTo gave no anchor")?,
            anchor["y"].as_f64().ok_or("tab.tearTo gave no anchor")?,
        );
        let pointers: Vec<(f64, f64)> = if kwin {
            pointer_before.into_iter().chain(kwin_pointer()).collect()
        } else if stood_in {
            Vec::new()
        } else {
            vec![(screen_x, screen_y)]
        };
        if pointers.is_empty() {
            out["placed"] = Value::Null;
            out["why"] = json!(if kwin {
                "KWin did not say where the pointer is"
            } else {
                "no window's place can be read here"
            });
            return Ok(out);
        }
        let window = app
            .get_webview_window(&label)
            .ok_or_else(|| RpcError::failed(format!("window {label} went")))?;
        // The window's top left plus the grab point against the nearest of the pointer's readings.
        let offset_of = |rect: &[f64; 4]| {
            pointers
                .iter()
                .map(|&(px, py)| (rect[0] + ax - px, rect[1] + ay - py))
                .min_by(|a, b| {
                    a.0.abs()
                        .max(a.1.abs())
                        .total_cmp(&b.0.abs().max(b.1.abs()))
                })
                .unwrap_or((f64::NAN, f64::NAN))
        };
        let placed_from = Instant::now();
        let (rect, offset) = loop {
            let rect = window_rect(&window);
            let offset = rect.as_ref().map(offset_of);
            if within(offset, tolerance) || placed_from.elapsed() > Duration::from_secs(8) {
                break (rect, offset);
            }
            std::thread::sleep(Duration::from_millis(250));
        };
        out["placed"] = json!(within(offset, tolerance));
        out["pointer"] = json!(pointers
            .iter()
            .map(|(x, y)| json!({ "x": x, "y": y }))
            .collect::<Vec<_>>());
        out["at"] = json!(rect.map(|r| json!({ "x": r[0], "y": r[1] })));
        out["offset"] = json!(offset.map(|(dx, dy)| json!({ "dx": dx, "dy": dy })));
        Ok(out)
    }

    /// `windowSet.place`: where window `window` (main) is in its window set's file (its entry's
    /// `layout.bounds`, as Auto-update or Update last wrote it) against where it is now (under KWin, KWin's
    /// reading); read again for up to `waitMs` (8 s) until they are within `tolerance` (2 px). The set and
    /// the window's id there, both places, and whether they `match`. An error where the window is in no set.
    fn window_set_place(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let label = window.label().to_string();
        let wait = Duration::from_millis(params["waitMs"].as_u64().unwrap_or(8000));
        let tolerance = params["tolerance"].as_f64().unwrap_or(2.0);
        let asked = Instant::now();
        // Its set, as the window gave it to the app's register (a set just made: in a moment).
        let set = loop {
            let labels: Vec<String> = app.webview_windows().into_keys().collect();
            let set = app
                .state::<crate::window_sets::Members>()
                .open(&labels, Instant::now())
                .into_iter()
                .find(|w| w.label == label)
                .and_then(|w| w.set);
            match set {
                Some(set) => break set,
                None if asked.elapsed() > Duration::from_secs(3) => {
                    return Err(RpcError::failed(format!(
                        "window {label} is in no window set"
                    )))
                }
                None => std::thread::sleep(Duration::from_millis(100)),
            }
        };
        let file = crate::config::data_dir(app)
            .map_err(RpcError::failed)?
            .join(crate::window_sets::DIR)
            .join(format!("{}.json", set.name));
        // The window's entry's place in the set's file now.
        let in_set = || -> Option<(f64, f64)> {
            let text = std::fs::read_to_string(&file).ok()?;
            let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
            let entry = value["windows"]
                .as_array()?
                .iter()
                .find(|w| w["member"].as_str() == Some(set.member.as_str()))?;
            let bounds = &entry["layout"]["bounds"];
            Some((bounds["x"].as_f64()?, bounds["y"].as_f64()?))
        };
        let offset = |saved: Option<(f64, f64)>, now: Option<(f64, f64)>| {
            saved.zip(now).map(|(a, b)| (a.0 - b.0, a.1 - b.1))
        };
        let (saved, now) = loop {
            let saved = in_set();
            let now = window_rect(&window).map(|r| (r[0], r[1]));
            if within(offset(saved, now), tolerance) || asked.elapsed() > wait {
                break (saved, now);
            }
            std::thread::sleep(Duration::from_millis(500));
        };
        Ok(json!({
            "set": set.name,
            "member": set.member,
            "inSet": saved.map(|(x, y)| json!({ "x": x, "y": y })),
            "now": now.map(|(x, y)| json!({ "x": x, "y": y })),
            "ms": asked.elapsed().as_millis() as u64,
            "matches": within(offset(saved, now), tolerance),
        }))
    }

    /// Ends the page process of `window` as a crash would (crash.rs then reloads its page): WebView2's
    /// renderer by DevTools' Page.crash, WebKitGTK's web process by terminate_web_process, WebKit's
    /// web content process by its private _killWebContentProcess.
    fn crash_page(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        // Its page's requests wait for the page that comes back (its ready event).
        if let Some(ready) = lock(&READY).as_mut() {
            ready.remove(window.label());
        }
        crate::recycle::end_page(&window).map_err(RpcError::failed)?;
        Ok(Value::Null)
    }

    /// The window's engine lets go of what it keeps only to be quick (the soak reads memory after this,
    /// so a cache is not taken for a leak): WebView2 is told of critical memory pressure (Chromium purges
    /// its caches; a soak renderer went from 223 to 122 MB) and collects its JS heap; WebKit drops its
    /// memory cache (WebKitGTK, WKWebView: neither has a public pressure call) and the Mac's collects its
    /// JS heap. `{"done": what}`; it does not wait for the engine to finish.
    fn trim_memory(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let (tx, rx) = mpsc::channel::<Result<&'static str, String>>();
        window
            .with_webview(move |webview| {
                // SAFETY (the WebView2 calls here and in `win_heap`): COM methods through the
                // `webview2_com` wrappers, on the main thread where `with_webview` runs, each object
                // and string owned for the call.
                #[cfg(windows)]
                let done = (|| -> Result<&'static str, String> {
                    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                    use windows::core::w;
                    let core = unsafe { webview.controller().CoreWebView2() }
                        .map_err(|e| e.to_string())?;
                    let pressure =
                        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                    unsafe {
                        core.CallDevToolsProtocolMethod(
                            w!("Memory.simulatePressureNotification"),
                            w!("{\"level\":\"critical\"}"),
                            &pressure,
                        )
                    }
                    .map_err(|e| e.to_string())?;
                    let gc =
                        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                    unsafe {
                        core.CallDevToolsProtocolMethod(w!("HeapProfiler.collectGarbage"), w!("{}"), &gc)
                    }
                    .map_err(|e| e.to_string())?;
                    Ok("memory pressure, garbage collected")
                })();
                #[cfg(target_os = "linux")]
                let done = {
                    use webkit2gtk::{WebViewExt, WebsiteDataManagerExtManual, WebsiteDataTypes};
                    match webview.inner().website_data_manager() {
                        Some(data) => {
                            data.clear(
                                WebsiteDataTypes::MEMORY_CACHE,
                                gtk::glib::TimeSpan(0),
                                None::<&gio::Cancellable>,
                                |_| {},
                            );
                            Ok("memory cache cleared")
                        }
                        None => Err("no website data manager".to_string()),
                    }
                };
                #[cfg(target_os = "macos")]
                let done = {
                    use objc2::runtime::AnyObject;
                    use objc2::{msg_send, sel};
                    // SAFETY: `inner()` is wry's live WKWebView, messaged on the main thread
                    // (`with_webview`); each selector is WebKit's with the types it declares, and the
                    // private one is sent only where the pool responds to it.
                    let wk = unsafe { &*(webview.inner() as *const AnyObject) };
                    unsafe {
                        let config: *mut AnyObject = msg_send![wk, configuration];
                        let store: *mut AnyObject = msg_send![config, websiteDataStore];
                        let types: *mut AnyObject = msg_send![objc2::class!(NSSet), setWithObject: &*objc2_foundation::NSString::from_str("WKWebsiteDataTypeMemoryCache")];
                        let since: *mut AnyObject = msg_send![objc2::class!(NSDate), distantPast];
                        let block = block2::RcBlock::new(|| {});
                        let _: () = msg_send![store, removeDataOfTypes: types, modifiedSince: since, completionHandler: &*block];
                        let pool: *mut AnyObject = msg_send![config, processPool];
                        let gc: bool = msg_send![pool, respondsToSelector: sel!(_garbageCollectJavaScriptObjectsForTesting)];
                        if gc {
                            let _: () = msg_send![pool, _garbageCollectJavaScriptObjectsForTesting];
                        }
                    }
                    Ok("memory cache cleared")
                };
                #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
                let done = {
                    let _ = webview;
                    Err("nothing to trim on this platform".to_string())
                };
                let _ = tx.send(done);
            })
            .map_err(|e| RpcError::failed(e.to_string()))?;
        let done = rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| RpcError::failed("the engine did not answer"))?
            .map_err(RpcError::failed)?;
        Ok(json!({ "done": done }))
    }

    /// What this process's malloc holds in use, in MB: glibc's (mallinfo2: its arenas' and its mmap'd
    /// chunks' bytes in use) on Linux, every malloc zone's on macOS; None elsewhere. The soak judges it
    /// apart from the process's private memory, which on Linux also holds the GL driver's mappings.
    fn malloc_heap_mb() -> Option<f64> {
        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        {
            // SAFETY: mallinfo2 takes nothing and returns a plain struct.
            let info = unsafe { libc::mallinfo2() };
            Some((info.uordblks + info.hblkhd) as f64 / 1048576.0)
        }
        #[cfg(target_os = "macos")]
        {
            // SAFETY: a plain C struct, zero a valid value, filled in for every zone (null zone).
            let mut stats: libc::malloc_statistics_t = unsafe { std::mem::zeroed() };
            unsafe { libc::malloc_zone_statistics(std::ptr::null_mut(), &mut stats) };
            Some(stats.size_in_use as f64 / 1048576.0)
        }
        #[cfg(not(any(all(target_os = "linux", target_env = "gnu"), target_os = "macos")))]
        {
            None
        }
    }

    /// The window's JS heap, collected, counted by class (`{"nodes", "classes": {class: [count, bytes]},
    /// "holders": {class: [[holder class.edge, count]...]}}` for the classes with the most objects).
    /// macOS: through the WKWebView's own Web Inspector, connected without a window (developer extras on,
    /// `_inspector`'s `connect`), its Heap domain's snapshot taken in the frontend (js_heap.js), and the
    /// inspector closed again. Windows: through CDP (`win_heap`). Linux: an error (WebKitGTK's heap is
    /// read through its own remote inspector).
    fn js_heap(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        #[cfg(target_os = "macos")]
        {
            mac_heap::snapshot(&window_of(app, params)?)
        }
        #[cfg(windows)]
        {
            win_heap::read(&window_of(app, params)?)
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = (app, params);
            Err(RpcError::failed(
                "window.jsHeap is the Mac's and Windows' (WebKitGTK: its inspector server)",
            ))
        }
    }

    /// Windows: the page's JS heap after a collection, and its DOM's counts (CDP's HeapProfiler.collectGarbage,
    /// Runtime.getHeapUsage and Memory.getDOMCounters): `{"usedMb", "totalMb", "documents", "nodes",
    /// "listeners"}`.
    #[cfg(windows)]
    mod win_heap {
        use super::RpcError;
        use serde_json::{json, Value};
        use std::sync::mpsc;
        use std::time::Duration;

        fn cdp(window: &tauri::WebviewWindow, method: &'static str) -> Result<Value, RpcError> {
            let (tx, rx) = mpsc::channel::<Result<String, String>>();
            window
                .with_webview(move |webview| {
                    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                    let sent = (|| -> Result<(), String> {
                        let core = unsafe { webview.controller().CoreWebView2() }
                            .map_err(|e| e.to_string())?;
                        let tx2 = tx.clone();
                        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                            move |result, json| {
                                let _ = tx2.send(result.map(|_| json).map_err(|e| e.to_string()));
                                Ok(())
                            },
                        ));
                        let name = windows::core::HSTRING::from(method);
                        unsafe {
                            core.CallDevToolsProtocolMethod(
                                &name,
                                windows::core::w!("{}"),
                                &handler,
                            )
                        }
                        .map_err(|e| e.to_string())
                    })();
                    if let Err(e) = sent {
                        let _ = tx.send(Err(e));
                    }
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            let text = rx
                .recv_timeout(Duration::from_secs(30))
                .map_err(|_| RpcError::failed(format!("{method}: no answer")))?
                .map_err(RpcError::failed)?;
            serde_json::from_str(&text).map_err(|e| RpcError::failed(e.to_string()))
        }

        pub fn read(window: &tauri::WebviewWindow) -> Result<Value, RpcError> {
            cdp(window, "HeapProfiler.collectGarbage")?;
            let heap = cdp(window, "Runtime.getHeapUsage")?;
            let dom = cdp(window, "Memory.getDOMCounters")?;
            let mb = |k: &str| {
                heap[k]
                    .as_f64()
                    .map(|b| (b / 1048576.0 * 10.0).round() / 10.0)
            };
            Ok(json!({
                "usedMb": mb("usedSize"),
                "totalMb": mb("totalSize"),
                "documents": dom["documents"],
                "nodes": dom["nodes"],
                "listeners": dom["jsEventListeners"],
            }))
        }
    }

    #[cfg(target_os = "macos")]
    mod mac_heap {
        use super::RpcError;
        use objc2::runtime::{AnyObject, Bool};
        use objc2::{msg_send, sel};
        use objc2_foundation::NSString;
        use serde_json::Value;
        use std::sync::mpsc;
        use std::time::{Duration, Instant};

        const ANALYZE: &str = include_str!("js_heap.js");

        /// Runs `f` on the window's WKWebView, on the main thread, and gives back its answer.
        fn on_view<T: Send + 'static>(
            window: &tauri::WebviewWindow,
            f: impl FnOnce(&AnyObject) -> T + Send + 'static,
        ) -> Result<T, RpcError> {
            let (tx, rx) = mpsc::channel();
            window
                .with_webview(move |webview| {
                    // SAFETY: wry's WKWebView, alive for the call, on the main thread. Every
                    // `msg_send` of this module is sent to it (or to its inspector, checked non-null
                    // and for the selector first) on that thread, with WebKit's declared types.
                    let view = unsafe { &*(webview.inner() as *const AnyObject) };
                    let _ = tx.send(f(view));
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            rx.recv_timeout(Duration::from_secs(10))
                .map_err(|_| RpcError::failed("the window did not answer"))
        }

        /// The inspector's frontend view evaluates `script`: its string answer, or None while there is no
        /// frontend yet.
        fn in_frontend(
            window: &tauri::WebviewWindow,
            script: String,
        ) -> Result<Option<String>, RpcError> {
            let (tx, rx) = mpsc::channel::<Option<String>>();
            let started = on_view(window, move |view| unsafe {
                let inspector: *mut AnyObject = msg_send![view, _inspector];
                if inspector.is_null() {
                    return false;
                }
                let has: Bool = msg_send![inspector, respondsToSelector: sel!(inspectorWebView)];
                if !has.as_bool() {
                    return false;
                }
                let front: *mut AnyObject = msg_send![inspector, inspectorWebView];
                if front.is_null() {
                    return false;
                }
                let tx = std::sync::Mutex::new(Some(tx));
                let block =
                    block2::RcBlock::new(move |result: *mut AnyObject, _error: *mut AnyObject| {
                        let text = if result.is_null() {
                            None
                        } else {
                            let is_string: Bool =
                                msg_send![result, isKindOfClass: objc2::class!(NSString)];
                            is_string
                                .as_bool()
                                .then(|| (*(result as *const NSString)).to_string())
                        };
                        if let Some(tx) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
                            let _ = tx.send(text);
                        }
                    });
                let js = NSString::from_str(&script);
                let _: () = msg_send![front, evaluateJavaScript: &*js, completionHandler: &*block];
                true
            })?;
            if !started {
                return Ok(None);
            }
            rx.recv_timeout(Duration::from_secs(10))
                .map_err(|_| RpcError::failed("the inspector did not answer"))
        }

        pub fn snapshot(window: &tauri::WebviewWindow) -> Result<Value, RpcError> {
            on_view(window, |view| unsafe {
                let config: *mut AnyObject = msg_send![view, configuration];
                let prefs: *mut AnyObject = msg_send![config, preferences];
                let yes: *mut AnyObject = msg_send![objc2::class!(NSNumber), numberWithBool: true];
                let key = NSString::from_str("developerExtrasEnabled");
                let _: () = msg_send![prefs, setValue: yes, forKey: &*key];
                let inspector: *mut AnyObject = msg_send![view, _inspector];
                if !inspector.is_null() {
                    let _: () = msg_send![inspector, connect];
                }
            })?;
            let id = format!(
                "h{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            );
            let start = format!("({ANALYZE})({id:?})");
            let result = (|| {
                let until = Instant::now() + Duration::from_secs(20);
                loop {
                    if in_frontend(window, start.clone())?.as_deref() == Some("started") {
                        break;
                    }
                    if Instant::now() > until {
                        return Err(RpcError::failed(
                            "the Web Inspector's frontend did not come up (developer extras off?)",
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
                let until = Instant::now() + Duration::from_secs(180);
                let poll = format!("(window.__tpHeap && window.__tpHeap[{id:?}]) || ''");
                loop {
                    if let Some(text) = in_frontend(window, poll.clone())?.filter(|t| !t.is_empty())
                    {
                        return serde_json::from_str::<Value>(&text)
                            .map_err(|e| RpcError::failed(e.to_string()));
                    }
                    if Instant::now() > until {
                        return Err(RpcError::failed("the heap snapshot took over 3 minutes"));
                    }
                    std::thread::sleep(Duration::from_millis(500));
                }
            })();
            let _ = on_view(window, |view| unsafe {
                let inspector: *mut AnyObject = msg_send![view, _inspector];
                if !inspector.is_null() {
                    let _: () = msg_send![inspector, close];
                }
            });
            result
        }
    }

    /// The window at `x`, `y` with `width` x `height` (logical px, each within `tolerance`, 24 by
    /// default): `{"found": label}`; an error, with every window's place, when none is.
    fn window_near(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let want = [
            number(params, "x")?,
            number(params, "y")?,
            number(params, "width")?,
            number(params, "height")?,
        ];
        let tolerance = params["tolerance"].as_f64().unwrap_or(24.0);
        let all = windows(app);
        let found = all.as_array().into_iter().flatten().find(|w| {
            ["x", "y", "width", "height"]
                .iter()
                .zip(want)
                .all(|(k, v)| {
                    w[*k]
                        .as_f64()
                        .is_some_and(|got| (got - v).abs() <= tolerance)
                })
        });
        match found {
            Some(w) => Ok(json!({ "found": w["label"] })),
            None => Err(RpcError::failed(format!(
                "no window at {want:?} (within {tolerance}): {all}"
            ))),
        }
    }

    /// os.key: a key through the system's input path to window `window`'s web view (os_input.rs).
    fn os_key(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let done = crate::os_input::key(&window, params).map_err(RpcError::failed)?;
        settle(params);
        Ok(done)
    }

    /// os.type: text typed a key at a time, through the system's input path.
    fn os_type(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let text = params["text"].as_str().ok_or("os.type needs a text")?;
        for c in text.chars() {
            let mut p = params.clone();
            p["key"] = json!(c.to_string());
            crate::os_input::key(&window, &p).map_err(RpcError::failed)?;
        }
        settle(params);
        Ok(json!({ "typed": text.chars().count() }))
    }

    /// A pause after a system input, for what it does to show (`settleMs`, 150 by default).
    fn settle(params: &Value) {
        let ms = params["settleMs"].as_u64().unwrap_or(150).min(5000);
        std::thread::sleep(Duration::from_millis(ms));
    }

    /// A point of `window`'s page (CSS px) on the screen (physical px), from its client area's place.
    fn page_to_screen(
        window: &tauri::WebviewWindow,
        x: f64,
        y: f64,
    ) -> Result<(f64, f64), RpcError> {
        let scale = window.scale_factor().unwrap_or(1.0);
        let o = window
            .inner_position()
            .map_err(|e| RpcError::failed(e.to_string()))?;
        Ok((f64::from(o.x) + x * scale, f64::from(o.y) + y * scale))
    }

    /// A screen point (physical px) as a point of `window`'s page (CSS px; outside it too).
    fn screen_to_page(
        window: &tauri::WebviewWindow,
        x: f64,
        y: f64,
    ) -> Result<(f64, f64), RpcError> {
        let scale = window.scale_factor().unwrap_or(1.0);
        let o = window
            .inner_position()
            .map_err(|e| RpcError::failed(e.to_string()))?;
        Ok(((x - f64::from(o.x)) / scale, (y - f64::from(o.y)) / scale))
    }

    /// Where an os.mouse lands, CSS px of the page: element `selector` (the `index`th match, with `text`
    /// when given) at `at` (fractions of its box, the middle by default), or `x`, `y`; or `onMonitor`, a
    /// point of the window's monitor (fractions: [0.5, 0] the middle of its top row, the screen's very
    /// top). A point given with `window` (another window's page, or a point of its monitor) is the
    /// same place on the screen in this window's page, outside it: where a drag carries the mouse.
    fn page_point(
        app: &tauri::AppHandle,
        params: &Value,
        key: &str,
    ) -> Result<(f64, f64), RpcError> {
        let p = if key.is_empty() {
            params.clone()
        } else {
            params[key].clone()
        };
        if !key.is_empty() && p["window"].is_string() && p["window"] != params["window"] {
            let (x, y) = page_point(app, &p, "")?;
            let (sx, sy) = page_to_screen(&window_of(app, &p)?, x, y)?;
            return screen_to_page(&window_of(app, params)?, sx, sy);
        }
        if let (Some(x), Some(y)) = (p["x"].as_f64(), p["y"].as_f64()) {
            return Ok((x, y));
        }
        if let Some(f) = p["onMonitor"].as_array() {
            let window = window_of(app, params)?;
            let monitor = window
                .current_monitor()
                .map_err(|e| RpcError::failed(e.to_string()))?
                .ok_or("the window is on no monitor")?;
            let (o, size) = (monitor.position(), monitor.size());
            let fx = f.first().and_then(Value::as_f64).unwrap_or(0.5);
            let fy = f.get(1).and_then(Value::as_f64).unwrap_or(0.5);
            let sx = f64::from(o.x) + (fx * f64::from(size.width.saturating_sub(1))).round();
            let sy = f64::from(o.y) + (fy * f64::from(size.height.saturating_sub(1))).round();
            return screen_to_page(&window, sx, sy);
        }
        let at = p["at"].as_array();
        let fx = at
            .and_then(|a| a.first())
            .and_then(Value::as_f64)
            .unwrap_or(0.5);
        let fy = at
            .and_then(|a| a.get(1))
            .and_then(Value::as_f64)
            .unwrap_or(0.5);
        // Text on a pane's screen (`onText`, a regular expression), in pane `pane` of the window.
        if let Some(text) = p["onText"].as_str() {
            let mut ask = json!({ "window": label_of(params), "text": text });
            if !p["pane"].is_null() {
                ask["pane"] = p["pane"].clone();
            }
            let r = ask_page(app, "pane.textBox", ask)?;
            let n = |k: &str| r[k].as_f64().unwrap_or(0.0);
            return Ok((n("left") + n("width") * fx, n("top") + n("height") * fy));
        }
        // One of a pane's pages (`onPage`: content or canvas, with `index`).
        if let Some(kind) = p["onPage"].as_str() {
            let mut ask = json!({ "window": label_of(params), "page": kind, "index": p["index"].as_u64().unwrap_or(0) });
            if !p["pane"].is_null() {
                ask["pane"] = p["pane"].clone();
            }
            let r = ask_page(app, "pane.pageBox", ask)?;
            let n = |k: &str| r[k].as_f64().unwrap_or(0.0);
            return Ok((n("left") + n("width") * fx, n("top") + n("height") * fy));
        }
        let selector = p["selector"]
            .as_str()
            .ok_or("os.mouse needs a selector, onText, onPage, or x and y")?;
        let found = ask_page(
            app,
            "ui.query",
            json!({ "window": label_of(params), "selector": selector, "rects": true }),
        )?;
        let text = p["text"].as_str();
        let index = p["index"].as_u64().unwrap_or(0) as usize;
        let el = found
            .as_array()
            .into_iter()
            .flatten()
            .filter(|e| e["shown"] == json!(true))
            .filter(|e| text.is_none_or(|t| e["text"].as_str().unwrap_or("").contains(t)))
            .nth(index)
            .ok_or_else(|| RpcError::failed(format!("nothing shown matches {selector}")))?;
        let r = &el["rect"];
        let n = |k: &str| r[k].as_f64().unwrap_or(0.0);
        Ok((n("left") + n("width") * fx, n("top") + n("height") * fy))
    }

    /// os.mouse: a click (or `action`: double, down, up, move, drag to `to`, wheel by `deltaY`) of `button`
    /// (0 left, 1 middle, 2 right) through the system's input path, with `shift`, `ctrl`, `alt`.
    fn os_mouse(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let (x, y) = page_point(app, params, "")?;
        let to = if params["to"].is_object() {
            Some(page_point(app, params, "to")?)
        } else {
            None
        };
        let m = crate::os_input::Mouse {
            x,
            y,
            button: params["button"].as_u64().unwrap_or(0).min(2) as u8,
            action: params["action"].as_str().unwrap_or("click").to_string(),
            to,
            delta_y: params["deltaY"].as_f64().unwrap_or(100.0),
            mods: crate::os_input::Mods::of(params),
        };
        // What the system's hit test makes of a real mouse there (`route`: Windows, the window's own
        // part, before the action): the window that would take it and its code, as for a press.
        #[cfg(windows)]
        let route = if params["route"] == json!(true) {
            let (tx, rx) = mpsc::channel();
            let w = window.clone();
            window
                .run_on_main_thread(move || {
                    let _ = tx.send(crate::frame::hits(&w, &[[x, y]])["at"][0].clone());
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            Some(
                rx.recv_timeout(Duration::from_secs(5))
                    .map_err(|_| RpcError::failed("the main thread did not answer"))?,
            )
        } else {
            None
        };
        // Whether element `hits` is what is topmost in the page at the point (ui.click's dry atPoint
        // there), before the action: what a real mouse there is over.
        let hits = match params["hits"].as_str() {
            Some(selector) => Some(ask_page(
                app,
                "ui.click",
                json!({ "window": window.label(), "selector": selector, "atPoint": true, "dry": true, "x": x, "y": y, "index": params["index"].as_u64().unwrap_or(0) }),
            )?),
            None => None,
        };
        let mut done = crate::os_input::mouse(&window, &m, params).map_err(RpcError::failed)?;
        done["at"] = json!([x.round(), y.round()]);
        if let Some(hits) = hits {
            done["hits"] = hits;
        }
        if let Some((tx, ty)) = to {
            done["to"] = json!([tx.round(), ty.round()]);
        }
        #[cfg(windows)]
        if let Some(route) = route {
            done["route"] = route;
        }
        settle(params);
        Ok(done)
    }

    /// window.under: the windows whose rect holds a point (os.mouse's: `window`'s page point, `x`, `y` or a
    /// `selector`, `onMonitor`), as the screen has them now: where a tab dropped there went.
    fn windows_under(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let (x, y) = page_point(app, params, "")?;
        let (sx, sy) = page_to_screen(&window_of(app, params)?, x, y)?;
        let mut under: Vec<String> = app
            .webview_windows()
            .into_values()
            .filter(|w| {
                let (Ok(o), Ok(size)) = (w.outer_position(), w.outer_size()) else {
                    return false;
                };
                let (l, t) = (f64::from(o.x), f64::from(o.y));
                sx >= l
                    && sy >= t
                    && sx < l + f64::from(size.width)
                    && sy < t + f64::from(size.height)
            })
            .map(|w| w.label().to_string())
            .collect();
        under.sort();
        Ok(json!({ "under": under, "screen": [sx.round(), sy.round()] }))
    }

    /// Where `program` is: a path that exists, or a name found on PATH; an error saying it is not here.
    fn which(params: &Value) -> Result<Value, RpcError> {
        let program = params["program"]
            .as_str()
            .ok_or("program is not a string")?;
        let path = std::path::Path::new(program);
        let found = if path.is_absolute() {
            path.is_file().then(|| path.to_path_buf())
        } else {
            which::which(program).ok()
        }
        // Or where an installer that does not touch PATH put it, under the home folder (`orHome`:
        // .local/bin/claude), since the app's own PATH may lack what the user's shell adds.
        .or_else(|| {
            let rest = params["orHome"].as_str()?;
            let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
            let p = std::path::Path::new(&home).join(rest);
            p.is_file().then_some(p)
        });
        match found {
            Some(p) => Ok(json!({ "path": p.to_string_lossy() })),
            None => Err(RpcError::failed(format!("{program} is not here"))),
        }
    }

    /// The next file dialog's answer: `path`, or with `copySet` a copy of that window set's file (the
    /// first listed when `true`) in a folder of the profile's own, outside the sets' folder, named
    /// `copyAs` (Copied.json by default). Answers with the file.
    fn dialog_answer(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let file = if let Some(path) = params["path"].as_str() {
            std::path::PathBuf::from(path)
        } else if !params["copySet"].is_null() {
            let sets = crate::config::data_dir(app)
                .map_err(RpcError::failed)?
                .join(crate::window_sets::DIR);
            let name = match params["copySet"].as_str() {
                Some(name) => name.to_string(),
                None => crate::window_sets::list_in(&sets)
                    .into_iter()
                    .next()
                    .map(|s| s.name)
                    .ok_or("there is no window set to copy")?,
            };
            let profile = crate::self_test::profile().ok_or("the run has no profile")?;
            let elsewhere = profile.join("elsewhere");
            std::fs::create_dir_all(&elsewhere).map_err(|e| RpcError::failed(e.to_string()))?;
            let to = elsewhere.join(params["copyAs"].as_str().unwrap_or("Copied.json"));
            std::fs::copy(sets.join(format!("{name}.json")), &to)
                .map_err(|e| RpcError::failed(format!("{name}: {e}")))?;
            to
        } else {
            return Err(RpcError::failed("give path or copySet"));
        };
        *lock(&DIALOG_ANSWER) = Some(file.clone());
        Ok(json!({ "path": file.to_string_lossy() }))
    }

    /// The log from byte `from` on, and where it ends now (the next call's `from`), across a move aside
    /// (`applog::read_from`).
    fn log_read(params: &Value) -> Result<Value, RpcError> {
        let profile = crate::self_test::profile().ok_or("the run has no profile")?;
        let path = crate::self_test::log_dir(profile).join("termpaper.log");
        let (text, next) = crate::applog::read_from(&path, params["from"].as_u64().unwrap_or(0))?;
        Ok(json!({
            "text": text,
            "next": next,
            "path": path.to_string_lossy(),
        }))
    }

    /// Closes every window as the user would (each page saves as it closes), then quits; after a while
    /// the app goes whatever its windows did. Answered first, so the harness hears it.
    fn quit(app: &tauri::AppHandle) -> Result<Value, RpcError> {
        if !QUIT_ASKED.swap(true, Ordering::SeqCst) {
            crate::applog::info("dev harness: asked to quit");
        }
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            for window in app.webview_windows().into_values() {
                let _ = window.close();
            }
            std::thread::sleep(Duration::from_secs(5));
            app.exit(0);
        });
        Ok(Value::Null)
    }

    /// Quits as an update's restart does (updates.rs `save_and_quit`): the harness starts it again.
    fn quit_for_update(app: &tauri::AppHandle) -> Result<Value, RpcError> {
        QUIT_ASKED.store(true, Ordering::SeqCst);
        crate::applog::info("dev harness: asked to quit for an update");
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            crate::updates::save_and_quit(&app);
        });
        Ok(Value::Null)
    }

    /// Two windows' background pages read alike: `background.stats` asked of each window in `windows`
    /// (the rest of `params` its params), and the `fields` (dotted paths into its answer) set side by side:
    /// `same` when each is equal in both, and with `want` (true or false) `matches` when that is what came.
    /// With `attempts` (at most 10), read again (300 ms apart) until it matches: for a reading that moves
    /// on now and then (the onsets of a stretch of time), which two windows asked one after the other can
    /// straddle.
    fn background_compare(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let attempts = params["attempts"].as_u64().unwrap_or(1).clamp(1, 10);
        let mut answer = background_compare_once(app, params)?;
        for _ in 1..attempts {
            if answer["matches"] == json!(true) {
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
            answer = background_compare_once(app, params)?;
        }
        Ok(answer)
    }

    fn background_compare_once(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let labels: Vec<&str> = params["windows"]
            .as_array()
            .map(|w| w.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if labels.len() != 2 {
            return Err(RpcError::failed("give two windows"));
        }
        let fields: Vec<&str> = params["fields"]
            .as_array()
            .map(|f| f.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let mut each = Vec::new();
        for label in &labels {
            let mut asked = params.clone();
            asked["window"] = json!(label);
            if let Some(o) = asked.as_object_mut() {
                o.remove("windows");
                o.remove("fields");
                o.remove("want");
                o.remove("attempts");
            }
            each.push(ask_page(app, "background.stats", asked)?);
        }
        let at = |v: &Value, path: &str| path.split('.').fold(v.clone(), |v, k| v[k].clone());
        let values: Vec<Value> = fields
            .iter()
            .map(|f| json!({ "field": f, "values": [at(&each[0], f), at(&each[1], f)] }))
            .collect();
        // A field named in `near` (with a tolerance) is a list of numbers, each within it of the other's.
        let near = params["near"].as_object();
        let same = fields.iter().all(|f| {
            let (a, b) = (at(&each[0], f), at(&each[1], f));
            match near.and_then(|n| n.get(*f)).and_then(Value::as_f64) {
                Some(tolerance) => match (a.as_array(), b.as_array()) {
                    (Some(x), Some(y)) if x.len() == y.len() && !x.is_empty() => x
                        .iter()
                        .zip(y)
                        .all(|(p, q)| match (p.as_f64(), q.as_f64()) {
                            (Some(p), Some(q)) => (p - q).abs() <= tolerance,
                            _ => false,
                        }),
                    _ => false,
                },
                None => !a.is_null() && a == b,
            }
        });
        // A field named in `apart` (`{"by": d, "count": n}`) is a list of numbers of which at least `n`
        // differ from the other window's by more than `d`: two pictures clearly different.
        let mut differing = serde_json::Map::new();
        let apart = params["apart"].as_object().is_none_or(|want| {
            want.iter().all(|(f, spec)| {
                let by = spec["by"].as_f64().unwrap_or(0.0);
                let count = spec["count"].as_u64().unwrap_or(1);
                let (a, b) = (at(&each[0], f), at(&each[1], f));
                let n = match (a.as_array(), b.as_array()) {
                    (Some(x), Some(y)) if x.len() == y.len() => {
                        x.iter()
                            .zip(y)
                            .filter(|(p, q)| match (p.as_f64(), q.as_f64()) {
                                (Some(p), Some(q)) => (p - q).abs() > by,
                                _ => false,
                            })
                            .count() as u64
                    }
                    _ => 0,
                };
                differing.insert(f.clone(), json!(n));
                n >= count
            })
        });
        let matches = params["want"].as_bool().is_none_or(|w| w == same) && apart;
        Ok(
            json!({ "matches": matches, "same": same, "apart": apart, "differing": differing, "fields": values }),
        )
    }

    /// A request for a window's page: sent once the page listens, answered through REPLY_EVENT.
    fn ask_page(app: &tauri::AppHandle, method: &str, params: Value) -> Result<Value, RpcError> {
        let label = label_of(&params).to_string();
        let asked = Instant::now();
        loop {
            if app.get_webview_window(&label).is_none() {
                return Err(RpcError::failed(format!("no window {label}")));
            }
            if lock(&READY).as_ref().is_some_and(|r| r.contains(&label)) {
                break;
            }
            if asked.elapsed() > READY_WAIT {
                return Err(RpcError::failed(format!(
                    "window {label}'s page is not listening"
                )));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let wait = params["timeoutMs"]
            .as_u64()
            .map(Duration::from_millis)
            .unwrap_or_default()
            + PAGE_GRACE;
        let id = NEXT.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        lock(&WAITING)
            .get_or_insert_with(HashMap::new)
            .insert(id, tx);
        let sent = app.emit_to(
            tauri::EventTarget::webview_window(&label),
            REQUEST_EVENT,
            json!({ "id": id, "method": method, "params": params }),
        );
        let answer = match sent {
            Ok(()) => rx.recv_timeout(wait).map_err(|_| {
                RpcError::new(
                    wire::code::TIMEOUT,
                    format!(
                        "window {label} did not answer {method} in {} ms",
                        wait.as_millis()
                    ),
                )
            }),
            Err(e) => Err(RpcError::failed(e.to_string())),
        };
        if let Some(waiting) = lock(&WAITING).as_mut() {
            waiting.remove(&id);
        }
        answer?
    }

    /// A page's answer: `{ id, result }` or `{ id, error }`.
    fn answered(payload: &str) {
        let Ok(reply) = serde_json::from_str::<Value>(payload) else {
            return;
        };
        let Some(id) = reply["id"].as_u64() else {
            return;
        };
        let result = match reply.get("error") {
            Some(error) if !error.is_null() => Err(RpcError::failed(
                error
                    .as_str()
                    .map_or_else(|| error.to_string(), str::to_string),
            )),
            _ => Ok(reply.get("result").cloned().unwrap_or(Value::Null)),
        };
        if let Some(waiting) = lock(&WAITING).as_mut().and_then(|w| w.remove(&id)) {
            let _ = waiting.send(result);
        }
    }

    /// A PNG's width and height, from its IHDR chunk.
    pub(super) fn png_size(png: &[u8]) -> Option<(u32, u32)> {
        if png.len() < 24 || &png[..8] != b"\x89PNG\r\n\x1a\n" || &png[12..16] != b"IHDR" {
            return None;
        }
        let be = |at: usize| u32::from_be_bytes([png[at], png[at + 1], png[at + 2], png[at + 3]]);
        Some((be(16), be(20)))
    }

    /// Window `window`'s contents as they are shown, a PNG in Base64: its web view's own snapshot
    /// (WebView2's DevTools screenshot, WKWebView's takeSnapshot, WebKitGTK's get_snapshot). Nothing
    /// outside the web view is in it: not the system's frame, nor anything else on the screen.
    fn capture(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        use base64::Engine;
        let window = window_of(app, params)?;
        let turn = app
            .state::<crate::capture::Windows>()
            .of(window.label())
            .capture
            .clone();
        let png = shoot(window, turn)?;
        let (width, height) = png_size(&png).ok_or("the snapshot is not a PNG")?;
        Ok(json!({
            "png": base64::engine::general_purpose::STANDARD.encode(&png),
            "width": width,
            "height": height,
        }))
    }

    /// Whether the window's background webpage is what is drawn behind its panes: the page (the dev
    /// harness's `background.points`) names points over its panes where they draw nothing of their own and
    /// the color its page paints there, and the window's snapshot (`shoot`) is read at each. `matched`:
    /// every point within 24 of that color in each channel, in a snapshot taken within RENDER_WAIT (a
    /// terminal's drawing follows its change a few frames later: `tries` says how many were taken).
    fn background_render(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
        const RENDER_WAIT: Duration = Duration::from_secs(3);
        let asked = ask_page(app, "background.points", params.clone())?;
        let window = window_of(app, &params)?;
        let started = Instant::now();
        let mut tries = 0;
        loop {
            tries += 1;
            let turn = app
                .state::<crate::capture::Windows>()
                .of(window.label())
                .capture
                .clone();
            let png = shoot(window.clone(), turn)?;
            let (matched, seen, size) = render_seen(&asked, &png)?;
            if matched || started.elapsed() > RENDER_WAIT {
                return Ok(
                    json!({ "matched": matched, "seen": seen, "snapshot": size, "tries": tries, "page": asked }),
                );
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    /// The shift, in screen px, that best lays the columns `seen` on `reference` (each within a px), and how
    /// many it lays; None for fewer than three.
    fn column_shift(reference: &[i32], seen: &[i32]) -> Option<(i32, usize)> {
        let mut best: Option<(i32, usize)> = None;
        for s in -160..=160 {
            let n = seen
                .iter()
                .filter(|c| reference.iter().any(|r| (**c - s - r).abs() <= 1))
                .count();
            if best.is_none_or(|(_, m)| n > m) {
                best = Some((s, n));
            }
        }
        best.filter(|(_, n)| *n >= 3)
    }

    /// Now, in ms since 1970: the page's clock (`Date.now()`) too.
    fn now_ms() -> f64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
    }

    /// How far a window's screen space picture trails (or runs ahead of) the window while it is dragged.
    /// The page traces its frames (src/dev-harness/background.ts `background.trace`; `follow`: the page's
    /// shared place read in each frame or only the place heard). A drag starts as the platform says one does (Windows: the move
    /// loop's WM_ENTERSIZEMOVE, sent to the window), the window is moved by `dx` logical px in `steps`
    /// steps `intervalMs` apart (or with `unsynced` 7 to 13 ms apart, unsynced with the display; never
    /// activated), with one step of `jump` px instead at step `jumpAt`;
    /// the drag ends, and with `snap` the window jumps by that many px at once after it (a snap at the
    /// drop). Each step's place is the system's (`os_inner`), on one clock with the page's.
    ///
    /// What reached the screen (Windows): rows across the window's panes are read off the screen before
    /// the drag, then over and over on a thread of their own all through it (a few ms apart, wherever the
    /// window then is); in each, the screen-space image's white grid lines, which stay put on the screen
    /// when the picture keeps up, are laid on those before (`column_shift`): how far the picture moved with
    /// the window (CSS px, along the move; negative: it ran ahead). `trailPx`: the mean over the drag's
    /// readings (a picture a frame late shows moved for part of each step: the mean is its time-averaged
    /// trail), `aheadPx` the furthest ahead of any; `jumpAheadPx` and `snapAheadPx` the furthest ahead from a
    /// frame (17 ms) to 100 ms after the jump and the snap; `stepJitterPx` the mean change from one reading
    /// to the next (the stutter) and `jitterPx` the readings' standard deviation.
    fn background_drag(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
        let window = window_of(app, &params)?;
        let steps = params["steps"].as_u64().unwrap_or(30).clamp(2, 200);
        let interval =
            Duration::from_millis(params["intervalMs"].as_u64().unwrap_or(16).clamp(4, 200));
        let dx = params["dx"].as_f64().unwrap_or(8.0);
        let jump_at = params["jumpAt"].as_u64();
        let jump = params["jump"].as_f64().unwrap_or(400.0);
        let snap = params["snap"].as_f64();
        let label = window.label().to_string();
        let size = window
            .inner_size()
            .map_err(|e| RpcError::failed(e.to_string()))?;
        let (w, h) = (f64::from(size.width), f64::from(size.height));
        // The rows read off the screen: across the panes' lower part (no text there), in screen px: from,
        // to, and the rows.
        let block = move |inner: (f64, f64)| {
            let y = (inner.1 + h * 0.7) as i32;
            (
                (inner.0 + w * 0.08) as i32,
                (inner.0 + w * 0.92) as i32,
                [y, y + 6, y + 12],
            )
        };
        let read_screen = move |inner: (f64, f64)| -> Option<Vec<i32>> {
            let (x0, x1, rows) = block(inner);
            crate::screen_space::white_columns(x0, x1, &rows)
        };
        // `reader`: "dxgi" reads the screen from DXGI's duplication where it can be had, else by GDI (the
        // default, screen_space.rs `dxgi_reads` says why).
        crate::screen_space::dxgi_reads(params["reader"].as_str() == Some("dxgi"));
        // The screen's reader made ready while the page starts its trace (DXGI's duplication made and its
        // first frame had), so no reading waits for it.
        if let Ok(inner) = os_inner(&window) {
            let (x0, x1, rows) = block(inner);
            crate::screen_space::prepare_read(x0, x1, &rows);
        }
        ask_page(
            app,
            "background.trace",
            json!({ "window": label, "action": "start", "follow": params["follow"].as_bool().unwrap_or(true) }),
        )?;
        std::thread::sleep(Duration::from_millis(200));
        let scale = window.scale_factor().unwrap_or(1.0);
        let start = window
            .outer_position()
            .map_err(|e| RpcError::failed(e.to_string()))?
            .to_logical::<f64>(scale);
        let reference = read_screen(os_inner(&window)?);
        let sign = if dx < 0.0 { -1.0 } else { 1.0 };
        // The readings, on a thread of their own: (when, how far the picture moved with the window).
        let reading = Arc::new(std::sync::atomic::AtomicBool::new(true));
        // The reader stops however this ends: a step that fails returns early and must not leave it
        // reading the screen for the rest of the run.
        struct StopReading(Arc<AtomicBool>);
        impl Drop for StopReading {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _stop_reading = StopReading(reading.clone());
        let reader = {
            let (reading, window, reference) = (reading.clone(), window.clone(), reference.clone());
            std::thread::spawn(move || {
                let mut seen: Vec<(f64, f64)> = Vec::new();
                // (how many reads, and how long they took in all, ms)
                let mut reads = (0u32, 0.0);
                let Some(reference) = reference else {
                    return (seen, crate::screen_space::read_by(), reads);
                };
                while reading.load(Ordering::SeqCst) {
                    if let Ok(inner) = os_inner(&window) {
                        let began = Instant::now();
                        let columns = read_screen(inner);
                        reads.0 += 1;
                        reads.1 += began.elapsed().as_secs_f64() * 1000.0;
                        if let Some((s, _)) = columns.and_then(|c| column_shift(&reference, &c)) {
                            seen.push((now_ms(), f64::from(s) * sign / scale));
                        }
                    }
                    std::thread::sleep(Duration::from_millis(2));
                }
                (seen, crate::screen_space::read_by(), reads)
            })
        };
        crate::screen_space::harness_drag(&window, true);
        std::thread::sleep(Duration::from_millis(30));
        let mut timeline = Vec::new();
        let drag_began = now_ms();
        let mut jumped_at = None;
        let began = Instant::now();
        let mut x = start.x;
        // `unsynced`: steps 7 to 13 ms apart, from a fixed sequence that no display's rate divides, so a
        // value fitted on it is not fitted to the display's vsync.
        let unsynced = params["unsynced"].as_bool().unwrap_or(false);
        let mut seed: u32 = 0x2545_f491;
        let mut at = began;
        for i in 1..=steps {
            at += if unsynced {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                Duration::from_millis(7 + u64::from((seed >> 16) % 7))
            } else {
                interval
            };
            if let Some(wait) = at.checked_duration_since(Instant::now()) {
                std::thread::sleep(wait);
            }
            let is_jump = jump_at == Some(i);
            x += if is_jump { jump * sign } else { dx };
            window
                .set_position(tauri::LogicalPosition::new(x, start.y))
                .map_err(|e| RpcError::failed(e.to_string()))?;
            if is_jump {
                jumped_at = Some(now_ms());
            }
            let inner = os_inner(&window)?;
            timeline.push(json!({ "t": now_ms(), "x": inner.0, "y": inner.1 }));
        }
        std::thread::sleep(interval);
        let drag_ended = now_ms();
        crate::screen_space::harness_drag(&window, false);
        // A snap at the drop: one large move at once, the drag over.
        let mut snapped_at = None;
        if let Some(by) = snap {
            std::thread::sleep(Duration::from_millis(10));
            x += by * sign;
            window
                .set_position(tauri::LogicalPosition::new(x, start.y))
                .map_err(|e| RpcError::failed(e.to_string()))?;
            snapped_at = Some(now_ms());
            let inner = os_inner(&window)?;
            timeline.push(json!({ "t": now_ms(), "x": inner.0, "y": inner.1 }));
        }
        std::thread::sleep(Duration::from_millis(150));
        reading.store(false, Ordering::SeqCst);
        let (seen, read_by, reads) = reader.join().unwrap_or((Vec::new(), "none", (0, 0.0)));
        let read_ms = (reads.0 > 0).then(|| (reads.1 / f64::from(reads.0) * 10.0).round() / 10.0);
        std::thread::sleep(Duration::from_millis(150));
        let model = ask_page(
            app,
            "background.trace",
            json!({ "window": label, "action": "stop", "timeline": timeline }),
        )?;
        let round = |v: f64| (v * 10.0).round() / 10.0;
        // The drag's steps: from its start to its end, less the 100 ms after a jump.
        let in_drag: Vec<f64> = seen
            .iter()
            .filter(|(t, _)| *t >= drag_began && *t <= drag_ended)
            .filter(|(t, _)| jumped_at.is_none_or(|j| *t < j || *t > j + 100.0))
            .map(|(_, s)| *s)
            .collect();
        let after = |from: Option<f64>| -> Option<f64> {
            let from = from?;
            // From a frame on: before, the screen may still show the window where it was (the system's
            // place runs ahead of the composed frame), and the rows read there say nothing of the picture.
            seen.iter()
                .filter(|(t, _)| *t >= from + 17.0 && *t <= from + 100.0)
                .map(|(_, s)| *s)
                .reduce(f64::min)
                .map(round)
        };
        let jitter = (in_drag.len() > 1).then(|| {
            let mean = in_drag.iter().sum::<f64>() / in_drag.len() as f64;
            round(
                (in_drag.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / in_drag.len() as f64)
                    .sqrt(),
            )
        });
        let step_jitter = (in_drag.len() > 1).then(|| {
            round(
                in_drag.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>()
                    / (in_drag.len() - 1) as f64,
            )
        });
        // `needReadings`: the drag's readings asked for. Fewer, with reads too slow for that many in the
        // drag, is the screen's reader too slow, said as such: not a lag of the app's; fewer from enough
        // reads is the picture not found where it was on the screen.
        if let Some(need) = params["needReadings"].as_u64() {
            if reference.is_some() && (in_drag.len() as u64) < need {
                let notes = crate::screen_space::read_notes();
                let notes = if notes.is_empty() {
                    "none".to_string()
                } else {
                    notes.join("; ")
                };
                let ms = read_ms.unwrap_or(f64::INFINITY);
                let drag_ms = drag_ended - drag_began;
                return Err(RpcError::failed(if ms * need as f64 > drag_ms {
                    format!(
                        "the screen reader was too slow, not the app: {} readings in the {drag_ms:.0} ms \
                         drag ({need} needed), {ms:.1} ms a read by {read_by} ({} reads); DXGI: {notes}",
                        in_drag.len(),
                        reads.0
                    )
                } else {
                    format!(
                        "{} readings in the drag ({need} needed) of {} reads at {ms:.1} ms by {read_by}: \
                         the reads were fast enough but did not find the picture's grid lines where they \
                         were (the picture not shown as before: the app?); DXGI: {notes}",
                        in_drag.len(),
                        reads.0
                    )
                }));
            }
        }
        // The readings' 10th percentile: how far ahead, but for the read noise's outliers (a reading as the
        // screen still shows the window's last place).
        let ahead10 = {
            let mut v = in_drag.clone();
            v.sort_by(|a, b| a.total_cmp(b));
            v.get(v.len() / 10).copied().map(round)
        };
        Ok(json!({
            "model": model,
            // How the screen was read: "dxgi" (the desktop's frames), "gdi" (copies off it) or "none".
            "readBy": read_by,
            // The reads' mean time, ms (the reader thread's, through the drag and the 150 ms after).
            "readMs": read_ms,
            // What DXGI's calls answered (HRESULTs, adapters and outputs tried), where it was tried.
            "readNotes": crate::screen_space::read_notes(),
            "screen": reference.as_ref().map(|r| json!({
                "lines": r.len(),
                "readings": in_drag.len(),
                "trailPx": (!in_drag.is_empty()).then(|| round(in_drag.iter().sum::<f64>() / in_drag.len() as f64)),
                "aheadPx": in_drag.iter().copied().reduce(f64::min).map(round),
                "ahead10Px": ahead10,
                // How much the picture's place against the window wobbles from reading to reading: the
                // standard deviation of the drag's readings, and the mean change between successive ones
                // (stutter, where the mean trail says nothing).
                "jitterPx": jitter,
                "stepJitterPx": step_jitter,
                "behindPx": in_drag.iter().copied().reduce(f64::max).map(round),
                "jumpAheadPx": after(jumped_at),
                "snapAheadPx": after(snapped_at),
            })),
        }))
    }

    /// Where `window`'s page's top left is on the desktop, as the system has it, apart from tao and from
    /// screen_space.rs: in the desktop's units (screen_space.rs: Windows physical px, macOS points, Linux
    /// logical px). Windows: the web view's host window's rect; macOS: the web view's bounds converted to
    /// the screen (from the primary display's top left); X11: the web view's widget against its toplevel
    /// GDK window's origin; KDE on Wayland: KWin's client area, by a script of its own.
    fn os_inner(window: &tauri::WebviewWindow) -> Result<(f64, f64), RpcError> {
        #[cfg(target_os = "linux")]
        if crate::screen_space::wayland() {
            return tauri::async_runtime::block_on(crate::kwin::client_place(window))
                .map(|p| (p.x, p.y))
                .ok_or_else(|| RpcError::failed("KWin did not say where the window is"));
        }
        #[cfg(windows)]
        {
            crate::frame::webview_screen_origin(window)
                .map(|(x, y)| (x as f64, y as f64))
                .ok_or_else(|| RpcError::failed("no web view window"))
        }
        #[cfg(not(windows))]
        {
            let (tx, rx) = mpsc::channel::<Option<(f64, f64)>>();
            window
                .with_webview(move |webview| {
                    // SAFETY: wry's live WKWebView and its NSWindow, messaged on the main thread
                    // (`with_webview`) with AppKit's selectors and types; the primary screen is
                    // checked non-null.
                    #[cfg(target_os = "macos")]
                    let at = unsafe {
                        use objc2::msg_send;
                        use objc2::runtime::AnyObject;
                        use objc2_foundation::NSRect;
                        let view = webview.inner() as *mut AnyObject;
                        let win = webview.ns_window() as *mut AnyObject;
                        let bounds: NSRect = msg_send![view, bounds];
                        let in_window: NSRect = msg_send![view, convertRect: bounds, toView: std::ptr::null_mut::<AnyObject>()];
                        let on_screen: NSRect = msg_send![win, convertRectToScreen: in_window];
                        let screens: *mut AnyObject = msg_send![objc2::class!(NSScreen), screens];
                        let primary: *mut AnyObject = msg_send![screens, firstObject];
                        (!primary.is_null()).then(|| {
                            let p: NSRect = msg_send![primary, frame];
                            (
                                on_screen.origin.x,
                                p.size.height - (on_screen.origin.y + on_screen.size.height),
                            )
                        })
                    };
                    #[cfg(target_os = "linux")]
                    let at = {
                        use gtk::prelude::*;
                        let view = webview.inner();
                        let top = view.toplevel();
                        top.as_ref()
                            .and_then(|t| view.translate_coordinates(t, 0, 0))
                            .zip(top.and_then(|t| t.window()))
                            .map(|((x, y), w)| {
                                let (_, ox, oy) = w.origin();
                                ((ox + x) as f64, (oy + y) as f64)
                            })
                    };
                    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
                    let at = {
                        let _ = webview;
                        None
                    };
                    let _ = tx.send(at);
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            rx.recv_timeout(Duration::from_secs(5))
                .map_err(|_| RpcError::failed("the engine did not answer"))?
                .ok_or_else(|| RpcError::failed("the web view's place could not be read"))
        }
    }

    /// The client area's size where the place is KWin's (`os_inner` on KDE's Wayland), logical px; None
    /// elsewhere, where the place is read from the web view itself.
    fn os_size(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
        #[cfg(target_os = "linux")]
        if crate::screen_space::wayland() {
            return tauri::async_runtime::block_on(crate::kwin::client_place(window))
                .map(|p| (p.width, p.height));
        }
        let _ = window;
        None
    }

    fn num(v: &Value, key: &str) -> Result<f64, RpcError> {
        v[key]
            .as_f64()
            .ok_or_else(|| RpcError::failed(format!("background.screen gave no {key}")))
    }

    /// Whether the window's background picture is where the desktop says, against an outside reading
    /// of the window's place (`os_inner`), not Termpaper's own: the picture's top left on the desktop
    /// (its place in the page times the window's units per CSS px, plus where the system has the page)
    /// against where covering the desktop's box puts it (centered on it), within `tolerance` desktop
    /// units (2 by default). `offBy` says by how much; `termpaperOffBy` how far Termpaper's own reading of
    /// the window's place is from the system's.
    fn background_truth(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
        let window = window_of(app, &params)?;
        let page = ask_page(app, "background.screen", params.clone())?;
        let (ox, oy) = os_inner(&window)?;
        let g = &page["geometry"];
        if g.is_null() {
            return Ok(
                json!({ "mode": page["mode"], "matches": false, "why": "not in screen space" }),
            );
        }
        let pic = &page["pictureExact"];
        let d = &g["desktop"];
        let k = num(g, "unitsPerCss")?;
        let tolerance = params["tolerance"].as_f64().unwrap_or(2.0);
        let (dx, dy, dw, dh) = (
            num(d, "x")?,
            num(d, "y")?,
            num(d, "width")?,
            num(d, "height")?,
        );
        let (pl, pt, pw, ph) = (
            num(pic, "left")?,
            num(pic, "top")?,
            num(pic, "width")?,
            num(pic, "height")?,
        );
        let want = (dx + (dw - pw * k) / 2.0, dy + (dh - ph * k) / 2.0);
        let got = (pl * k + ox, pt * k + oy);
        let off = (got.0 - want.0, got.1 - want.1);
        let round = |v: f64| (v * 10.0).round() / 10.0;
        // KDE on Wayland: the place is KWin's clientGeometry, the source the watch follows too, so a
        // margin between it and the page (a shadow, a decoration) would move both alike. Its size must
        // then be the page's own (its view times the units per CSS px), which such a margin breaks.
        let size_off = os_size(&window)
            .map(|(w, h)| -> Result<(f64, f64), RpcError> {
                Ok((
                    w - num(&page["view"], "width")? * k,
                    h - num(&page["view"], "height")? * k,
                ))
            })
            .transpose()?;
        let size_ok = size_off.is_none_or(|(w, h)| w.abs() <= tolerance && h.abs() <= tolerance);
        Ok(json!({
            "matches": off.0.abs() <= tolerance && off.1.abs() <= tolerance && size_ok,
            "mode": page["mode"],
            "offBy": { "dx": round(off.0), "dy": round(off.1) },
            "sizeOffBy": size_off.map(|(w, h)| json!({ "dw": round(w), "dh": round(h) })),
            "system": { "x": ox, "y": oy },
            "termpaperOffBy": { "dx": round(num(g, "x")? - ox), "dy": round(num(g, "y")? - oy) },
            "unitsPerCss": k,
        }))
    }

    /// Whether windows `a` and `b` show one picture where they overlap: points on the desktop over both
    /// windows' panes (clear of each pane's top, where its bar and prompt are), read from each window's
    /// own snapshot at the place the system has each window (`os_inner`), along runs a pixel apart. A
    /// point matches when the other window has its color within 40 a channel at it or a device pixel
    /// beside it; `matched` when every point does, and the same runs read 4 px apart do not
    /// (`discriminates`: the picture has the detail to show a misalignment).
    fn background_match(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
        struct Side {
            os: (f64, f64),
            k: f64,
            view: (f64, f64),
            area: (f64, f64, f64, f64),
            png: (u32, u32, Vec<u8>),
        }
        let side = |label: &str| -> Result<Side, RpcError> {
            let p = json!({ "window": label });
            let window = window_of(app, &p)?;
            // Its terminals drawn again first: a snapshot then has them as the screen does.
            let page = ask_page(
                app,
                "background.screen",
                json!({ "window": label, "refresh": true }),
            )?;
            if page["geometry"].is_null() {
                return Err(RpcError::failed(format!(
                    "window {label} is not in screen space"
                )));
            }
            let os = os_inner(&window)?;
            let k = num(&page["geometry"], "unitsPerCss")?;
            let view = (num(&page["view"], "width")?, num(&page["view"], "height")?);
            let a = &page["area"];
            let area = (
                num(a, "left")?,
                num(a, "top")?,
                num(a, "width")?,
                num(a, "height")?,
            );
            let turn = app
                .state::<crate::capture::Windows>()
                .of(window.label())
                .capture
                .clone();
            let png = shoot(window.clone(), turn)?;
            let png = decode_rgba(&png).ok_or("the snapshot could not be read")?;
            Ok(Side {
                os,
                k,
                view,
                area,
                png,
            })
        };
        let a = side(params["a"].as_str().unwrap_or("main"))?;
        let b = side(params["b"].as_str().ok_or("no window b")?)?;
        // Each pane area on the desktop, clear of its top (bar and prompt).
        const CLEAR_TOP: f64 = 60.0;
        let on_desktop = |s: &Side| {
            (
                s.os.0 + s.area.0 * s.k,
                s.os.1 + (s.area.1 + CLEAR_TOP) * s.k,
                s.os.0 + (s.area.0 + s.area.2) * s.k,
                s.os.1 + (s.area.1 + s.area.3) * s.k,
            )
        };
        let (ra, rb) = (on_desktop(&a), on_desktop(&b));
        let both = (
            ra.0.max(rb.0),
            ra.1.max(rb.1),
            ra.2.min(rb.2),
            ra.3.min(rb.3),
        );
        if both.2 - both.0 < 8.0 || both.3 - both.1 < 8.0 {
            return Err(RpcError::failed("the windows' panes do not overlap"));
        }
        let pixel = |s: &Side, x: f64, y: f64| -> (i64, i64) {
            let cx = (x - s.os.0) / s.k;
            let cy = (y - s.os.1) / s.k;
            (
                (cx / s.view.0 * s.png.0 as f64) as i64,
                (cy / s.view.1 * s.png.1 as f64) as i64,
            )
        };
        let color = |s: &Side, (px, py): (i64, i64)| -> Option<[u8; 3]> {
            let (w, h, rgba) = (&s.png.0, &s.png.1, &s.png.2);
            if px < 0 || py < 0 || px >= *w as i64 || py >= *h as i64 {
                return None;
            }
            let at = (py as usize * *w as usize + px as usize) * 4;
            Some([rgba[at], rgba[at + 1], rgba[at + 2]])
        };
        let hex = |c: [u8; 3]| format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]);
        // The color of b nearest a's at desktop point (x, y), b read `shift` device px off (along the
        // run), within a device pixel each way: (a's, b's, the largest channel difference).
        let compare = |x: f64, y: f64, shift: (i64, i64)| -> Option<([u8; 3], [u8; 3], i32)> {
            let ca = color(&a, pixel(&a, x, y))?;
            let (bx, by) = pixel(&b, x, y);
            let mut best: Option<([u8; 3], i32)> = None;
            for ddx in -1..=1 {
                for ddy in -1..=1 {
                    if let Some(cb) = color(&b, (bx + shift.0 + ddx, by + shift.1 + ddy)) {
                        let diff = (0..3)
                            .map(|i| (ca[i] as i32 - cb[i] as i32).abs())
                            .max()
                            .unwrap_or(0);
                        if best.is_none_or(|(_, d)| diff < d) {
                            best = Some((cb, diff));
                        }
                    }
                }
            }
            best.map(|(cb, d)| (ca, cb, d))
        };
        // Runs a desktop unit apart across the whole overlap, three across and three down, so each
        // crosses the picture's lines (the grid's, the diagonals): a window off by 2 px or more shows
        // there. The same runs read with b shifted 4 px along them must not all match (`discriminates`):
        // the picture has the detail to tell, else the check proves nothing.
        let mut runs: Vec<(f64, f64, (i64, i64))> = Vec::new();
        for f in [0.25, 0.5, 0.75] {
            let y = both.1 + (both.3 - both.1) * f;
            let mut x = both.0 + 2.0;
            while x < both.2 - 2.0 {
                runs.push((x, y, (4, 0)));
                x += 1.0;
            }
            let x = both.0 + (both.2 - both.0) * f;
            let mut y = both.1 + 2.0;
            while y < both.3 - 2.0 {
                runs.push((x, y, (0, 4)));
                y += 1.0;
            }
        }
        const CLOSE: i32 = 40;
        let mut points = 0;
        let mut worst: Option<Value> = None;
        let mut worst_diff = -1;
        let mut shifted_off = 0;
        for (x, y, shift) in runs {
            let Some((ca, cb, diff)) = compare(x, y, (0, 0)) else {
                continue;
            };
            points += 1;
            if diff > worst_diff {
                worst_diff = diff;
                worst = Some(
                    json!({ "x": x.round(), "y": y.round(), "a": hex(ca), "b": hex(cb), "diff": diff }),
                );
            }
            if compare(x, y, shift).is_some_and(|(_, _, d)| d > CLOSE) {
                shifted_off += 1;
            }
        }
        let matched = points >= 100 && worst_diff <= CLOSE;
        let discriminates = shifted_off >= 4;
        Ok(json!({
            "matched": matched && discriminates,
            "discriminates": discriminates,
            "points": points,
            "shiftedOff": shifted_off,
            "worst": worst,
            "overlap": { "left": both.0.round(), "top": both.1.round(), "right": both.2.round(), "bottom": both.3.round() },
        }))
    }

    /// Maximizes (`on`, default true) or restores a window as the system lays a maximized one out, never
    /// activating it (Windows; frame.rs `maximize_quietly`); then every window, as window.list has them.
    fn maximize_quietly(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        let on = params["on"].as_bool().unwrap_or(true);
        #[cfg(windows)]
        {
            let (tx, rx) = mpsc::channel();
            let w = window.clone();
            window
                .run_on_main_thread(move || {
                    let _ = tx.send(crate::frame::maximize_quietly(&w, on));
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            rx.recv_timeout(Duration::from_secs(5))
                .map_err(|_| RpcError::failed("the main thread did not answer"))?
                .map_err(RpcError::failed)?;
            std::thread::sleep(Duration::from_millis(500));
            Ok(windows(app))
        }
        #[cfg(not(windows))]
        {
            let _ = (window, on);
            Err(RpcError::failed("only on Windows"))
        }
    }

    /// Whether old-style caption buttons get painted over DWM's (Windows; frame.rs `caption_paint`): run
    /// off the window's thread, which handles the posted hover and press meanwhile.
    fn caption_paint(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        #[cfg(windows)]
        {
            let mut seen = crate::frame::caption_paint(&window);
            // The window's thread runs its loop still (DefWindowProc's tracking of a press would hold
            // it): a turn on it, within 2 s.
            let (tx, rx) = mpsc::channel();
            let free = window.run_on_main_thread(move || {
                let _ = tx.send(());
            });
            seen["responsive"] =
                json!(free.is_ok() && rx.recv_timeout(Duration::from_secs(2)).is_ok());
            crate::frame::release_buttons(&window);
            std::thread::sleep(Duration::from_millis(300));
            Ok(seen)
        }
        #[cfg(not(windows))]
        {
            let _ = window;
            Err(RpcError::failed("only on Windows"))
        }
    }

    /// A click on DWM's caption button `button` (0 minimize, 1 maximize or restore, 2 close) as the system
    /// delivers one, posted, never activating the window (Windows, the system's frame; frame.rs
    /// `caption_click`); with `dry` the command it gives is recorded, not carried out. Then, 700 ms on, the
    /// command given (`issued`: minimize, maximize, restore, close; null for none) and whether the window
    /// is minimized; a minimized one is shown again as it was, never activated (`maximizedAfter`).
    fn caption_click(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        #[cfg(windows)]
        {
            let index = params["button"].as_i64().unwrap_or(0).clamp(0, 2) as i32;
            let dry = params["dry"].as_bool().unwrap_or(false);
            let (tx, rx) = mpsc::channel();
            let w = window.clone();
            window
                .run_on_main_thread(move || {
                    let _ = tx.send(crate::frame::caption_click(&w, index, dry));
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            let mut click = rx
                .recv_timeout(Duration::from_secs(5))
                .map_err(|_| RpcError::failed("the main thread did not answer"))?;
            std::thread::sleep(Duration::from_millis(700));
            let minimized = window.is_minimized().unwrap_or(false);
            click["issued"] = json!(crate::frame::caption_issued());
            click["minimized"] = json!(minimized);
            click["maximized"] = json!(window.is_maximized().unwrap_or(false));
            if minimized {
                let w = window.clone();
                let _ = window.run_on_main_thread(move || crate::frame::show_quietly(&w));
                std::thread::sleep(Duration::from_millis(700));
            }
            click["maximizedAfter"] = json!(window.is_maximized().unwrap_or(false));
            click["minimizedAfter"] = json!(window.is_minimized().unwrap_or(false));
            Ok(click)
        }
        #[cfg(not(windows))]
        {
            let _ = window;
            Err(RpcError::failed("only on Windows"))
        }
    }

    /// A window minimized as the system minimizes one, never activating another (Windows: SW_SHOWMINNOACTIVE;
    /// elsewhere the window's own minimize); then every window, as window.list has them.
    fn minimize_quietly(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        #[cfg(windows)]
        {
            #[link(name = "user32")]
            extern "system" {
                fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
            }
            let hwnd = window
                .hwnd()
                .map_err(|e| RpcError::failed(e.to_string()))?
                .0 as isize;
            const SW_SHOWMINNOACTIVE: i32 = 7;
            // SAFETY: a plain Win32 call on this process's window, on its thread; a stale handle
            // makes it fail, never UB.
            window
                .run_on_main_thread(move || unsafe {
                    ShowWindow(hwnd, SW_SHOWMINNOACTIVE);
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
        }
        #[cfg(not(windows))]
        window
            .minimize()
            .map_err(|e| RpcError::failed(e.to_string()))?;
        std::thread::sleep(Duration::from_millis(700));
        Ok(windows(app))
    }

    /// A minimized window shown again as it was, never activated (Windows; frame.rs `show_quietly`); then
    /// every window, as window.list has them.
    fn show_quietly(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        #[cfg(windows)]
        {
            let w = window.clone();
            window
                .run_on_main_thread(move || crate::frame::show_quietly(&w))
                .map_err(|e| RpcError::failed(e.to_string()))?;
            std::thread::sleep(Duration::from_millis(700));
            Ok(windows(app))
        }
        #[cfg(not(windows))]
        {
            let _ = window;
            Err(RpcError::failed("only on Windows"))
        }
    }

    /// What a press on each of DWM's caption buttons reaches (Windows, the system's frame): the window
    /// and its hit test as the system finds them (frame.rs `caption_presses`).
    fn caption_presses(app: &tauri::AppHandle, params: &Value) -> Result<Value, RpcError> {
        let window = window_of(app, params)?;
        #[cfg(windows)]
        {
            let (tx, rx) = mpsc::channel();
            let w = window.clone();
            // And what a press at each of `points` reaches (CSS px in the client area; a negative x is
            // from its right edge, where Termpaper's own buttons are).
            let width = window
                .inner_size()
                .map(|s| s.width as f64 / window.scale_factor().unwrap_or(1.0))
                .unwrap_or(0.0);
            let mut points: Vec<[f64; 2]> = params["points"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|p| {
                            let x = p[0].as_f64()?;
                            Some([if x < 0.0 { width + x } else { x }, p[1].as_f64()?])
                        })
                        .collect()
                })
                .unwrap_or_default();
            // And the middle of the first element each of `selectors` matches (Termpaper's own buttons).
            for selector in params["selectors"].as_array().into_iter().flatten() {
                let found = ask_page(
                    app,
                    "ui.query",
                    json!({ "window": window.label(), "selector": selector, "rects": true }),
                )?;
                let r = &found[0]["rect"];
                let (Some(l), Some(t), Some(w), Some(h)) = (
                    r["left"].as_f64(),
                    r["top"].as_f64(),
                    r["width"].as_f64(),
                    r["height"].as_f64(),
                ) else {
                    return Err(RpcError::failed(format!("nothing matches {selector}")));
                };
                points.push([l + w / 2.0, t + h / 2.0]);
            }
            window
                .run_on_main_thread(move || {
                    let mut presses = crate::frame::caption_presses(&w);
                    presses["at"] = crate::frame::hits(&w, &points)["at"].clone();
                    let _ = tx.send(presses);
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
            rx.recv_timeout(Duration::from_secs(5))
                .map_err(|_| RpcError::failed("the main thread did not answer"))
        }
        #[cfg(not(windows))]
        {
            let _ = window;
            Err(RpcError::failed("only on Windows"))
        }
    }

    /// The snapshot `png` read at the points `asked` names: whether each is the page's color, what each is,
    /// and the snapshot's size.
    fn render_seen(asked: &Value, png: &[u8]) -> Result<(bool, Vec<Value>, [u32; 2]), RpcError> {
        let (width, height, rgba) = decode_rgba(png).ok_or("the snapshot could not be read")?;
        let view_w = asked["width"]
            .as_f64()
            .filter(|w| *w > 0.0)
            .ok_or("no page width")?;
        let view_h = asked["height"]
            .as_f64()
            .filter(|h| *h > 0.0)
            .ok_or("no page height")?;
        let want =
            parse_hex(asked["color"].as_str().unwrap_or("")).ok_or("no color to look for")?;
        let mut seen = Vec::new();
        let mut matched = true;
        for p in asked["points"].as_array().cloned().unwrap_or_default() {
            let (Some(x), Some(y)) = (p["x"].as_f64(), p["y"].as_f64()) else {
                continue;
            };
            let px = ((x / view_w) * width as f64) as usize;
            let py = ((y / view_h) * height as f64) as usize;
            let at =
                (py.min(height as usize - 1) * width as usize + px.min(width as usize - 1)) * 4;
            let c = [rgba[at], rgba[at + 1], rgba[at + 2]];
            let close = c
                .iter()
                .zip(want.iter())
                .all(|(a, b)| (*a as i32 - *b as i32).abs() <= 24);
            matched &= close;
            seen.push(json!({ "what": p["what"], "color": format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]), "close": close }));
        }
        Ok((matched && !seen.is_empty(), seen, [width, height]))
    }

    fn parse_hex(text: &str) -> Option<[u8; 3]> {
        let hex = text.strip_prefix('#')?;
        if hex.len() != 6 {
            return None;
        }
        let at = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
        Some([at(0)?, at(2)?, at(4)?])
    }

    /// A PNG's pixels as 8-bit RGBA, with its size.
    fn decode_rgba(png: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let mut reader = decoder.read_info().ok()?;
        let mut buf = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).ok()?;
        let pixels = &buf[..info.buffer_size()];
        let rgba = match info.color_type {
            png::ColorType::Rgba => pixels.to_vec(),
            png::ColorType::Rgb => pixels
                .chunks(3)
                .flat_map(|c| [c[0], c[1], c[2], 255])
                .collect(),
            png::ColorType::GrayscaleAlpha => pixels
                .chunks(2)
                .flat_map(|c| [c[0], c[0], c[0], c[1]])
                .collect(),
            png::ColorType::Grayscale => pixels.iter().flat_map(|&g| [g, g, g, 255]).collect(),
            png::ColorType::Indexed => return None,
        };
        Some((info.width, info.height, rgba))
    }

    #[cfg(windows)]
    fn shoot(
        window: tauri::WebviewWindow,
        turn: Arc<tauri::async_runtime::Mutex<()>>,
    ) -> Result<Vec<u8>, RpcError> {
        use base64::Engine;
        let shot = tauri::async_runtime::block_on(async move {
            let _turn = turn.lock().await;
            crate::capture::devtools::call(
                &window,
                None,
                "Page.captureScreenshot",
                json!({ "format": "png", "fromSurface": true, "captureBeyondViewport": false }),
            )
            .await
        })?;
        let data = shot["data"]
            .as_str()
            .ok_or("Page.captureScreenshot gave no data")?;
        base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|e| RpcError::failed(e.to_string()))
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn shoot(
        window: tauri::WebviewWindow,
        turn: Arc<tauri::async_runtime::Mutex<()>>,
    ) -> Result<Vec<u8>, RpcError> {
        // The turn is held here, and given back when the snapshot is in or has been given up on: a
        // snapshot WebKit never finishes holds no later capture up.
        let _turn = tauri::async_runtime::block_on(turn.lock_owned());
        let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
        window
            .with_webview(move |webview| {
                let done = move |result| {
                    let _ = tx.send(result);
                };
                #[cfg(target_os = "macos")]
                {
                    // SAFETY: `inner()` is wry's live WKWebView, borrowed on the main thread for
                    // the call.
                    let wk = unsafe { &*(webview.inner() as *const objc2_web_kit::WKWebView) };
                    crate::capture::mac::snapshot_as_shown(wk, done);
                }
                #[cfg(target_os = "linux")]
                crate::capture::linux::snapshot_as_shown(&webview.inner(), done);
            })
            .map_err(|e| RpcError::failed(e.to_string()))?;
        // How long a snapshot may take.
        rx.recv_timeout(Duration::from_secs(10))
            .map_err(|_| RpcError::failed("the snapshot did not finish"))?
            .map_err(RpcError::failed)
    }

    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    fn shoot(
        _: tauri::WebviewWindow,
        _: Arc<tauri::async_runtime::Mutex<()>>,
    ) -> Result<Vec<u8>, RpcError> {
        Err(RpcError::failed("no snapshot on this platform"))
    }
}

#[cfg(test)]
mod refusal_tests {
    use super::refusal;
    use std::path::{Path, PathBuf};

    #[test]
    fn a_run_connects_only_with_a_profile_apart_from_the_users_own() {
        let home = std::env::temp_dir().join("tp-home");
        let defaults = [
            home.join("com.termpaper.app"),
            home.join("Local").join("com.termpaper.app"),
        ];
        assert!(refusal(None, &defaults).unwrap().contains("no --profile"));
        // The user's own folder, one inside it, or one holding it.
        for profile in [defaults[0].clone(), defaults[1].join("data"), home.clone()] {
            assert!(
                refusal(Some(&profile), &defaults)
                    .unwrap()
                    .contains("the user's own"),
                "{profile:?}"
            );
        }
        let scratch: PathBuf = std::env::temp_dir().join("termpaper-harness-smoke-1");
        assert_eq!(refusal(Some(&scratch), &defaults), None);
        // A neighbor whose name only starts the same is apart.
        assert_eq!(
            refusal(
                Some(Path::new(&format!("{}-2", defaults[0].display()))),
                &defaults
            ),
            None
        );
        if cfg!(windows) {
            let shouted = PathBuf::from(defaults[0].to_string_lossy().to_uppercase());
            assert!(refusal(Some(&shouted), &defaults).is_some());
        }
    }
}

#[cfg(all(test, feature = "dev-harness"))]
mod tests {
    use super::*;

    #[test]
    fn a_png_tells_its_size() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        png.extend_from_slice(&900u32.to_be_bytes());
        png.extend_from_slice(&600u32.to_be_bytes());
        assert_eq!(live::png_size(&png), Some((900, 600)));
        assert_eq!(live::png_size(b"GIF89a"), None);
        assert_eq!(live::png_size(&png[..20]), None);
    }

    #[test]
    fn the_harness_variables_are_its_own() {
        for name in wire::ENV_ALL {
            assert!(is_variable(name), "{name}");
        }
        assert!(!is_variable("PATH"));
        assert!(!is_variable("TERMPAPER_PROFILE"));
    }
}
