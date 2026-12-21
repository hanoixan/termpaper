use super::wire::{self, Handler, Peer, RpcError};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicBool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, Listener, Manager};

mod background;
use background::*;

/// The event a page gets a request on (src/dev-harness/bridge.ts REQUEST_EVENT).
const REQUEST_EVENT: &str = "devharness-request";
/// The event a page answers on (REPLY_EVENT there).
const REPLY_EVENT: &str = "devharness-reply";
/// The event a page says it listens on (READY_EVENT there).
const READY_EVENT: &str = "devharness-ready";

/// The methods a window's page answers (the cases of bridge.ts `answer`).
const PAGE_METHODS: [&str; 97] = [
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
    "pane.scrollback",
    "pane.find",
    "pane.commandBlocks",
    "pane.blockAction",
    "pane.runRecipe",
    "pane.hints",
    "themes.save",
    "pane.setTheme",
    "recipes.list",
    "recipes.save",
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
                Err(e) if started.elapsed() > CONNECT_WAIT || e.contains(wire::NOT_THE_HARNESS) => {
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
        "version": env!("TERMPAPER_VERSION"),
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
            // The default terminal switch (default_terminal.rs): its state, or with `on` turned so.
            "app.defaultTerminal" => match params["on"].as_bool() {
                Some(on) => crate::default_terminal::set(on, Some(app))
                    .map(|s| json!(s))
                    .map_err(RpcError::failed),
                None => Ok(json!(crate::default_terminal::state())),
            },
            // A console program started as Explorer starts one, in a console of its own (Windows):
            // with Termpaper the default terminal, Windows hands it to Termpaper.
            "app.startConsole" => start_console(&params),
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
        .map(|t| tauri::Url::parse(t).map_err(|e| RpcError::failed(format!("not a URL: {t}: {e}"))))
        .collect::<Result<Vec<_>, _>>()?;
    let executable = |p: &std::path::Path| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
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
    let [x, y, width, height] = source_rect
        .ok_or_else(|| RpcError::failed(format!("window {source}'s place could not be read")))?;
    let inside = |r: &[f64; 4], px: f64, py: f64| {
        px >= r[0] - 8.0 && px <= r[0] + r[2] + 8.0 && py >= r[1] - 8.0 && py <= r[1] + r[3] + 8.0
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
    let label =
        opened.ok_or_else(|| RpcError::failed("no window opened for the torn-off tab in 15 s"))?;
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
mod win_heap;

#[cfg(target_os = "macos")]
mod mac_heap;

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
fn page_to_screen(window: &tauri::WebviewWindow, x: f64, y: f64) -> Result<(f64, f64), RpcError> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let o = window
        .inner_position()
        .map_err(|e| RpcError::failed(e.to_string()))?;
    Ok((f64::from(o.x) + x * scale, f64::from(o.y) + y * scale))
}

/// A screen point (physical px) as a point of `window`'s page (CSS px; outside it too).
fn screen_to_page(window: &tauri::WebviewWindow, x: f64, y: f64) -> Result<(f64, f64), RpcError> {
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
fn page_point(app: &tauri::AppHandle, params: &Value, key: &str) -> Result<(f64, f64), RpcError> {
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
            sx >= l && sy >= t && sx < l + f64::from(size.width) && sy < t + f64::from(size.height)
        })
        .map(|w| w.label().to_string())
        .collect();
    under.sort();
    Ok(json!({ "under": under, "screen": [sx.round(), sy.round()] }))
}

/// Where `program` is: a path that exists, or a name found on PATH; an error saying it is not here.
/// `command` (a command line) started in a new console, as a program started from Explorer or Run
/// is; its process id. Windows only.
fn start_console(params: &Value) -> Result<Value, RpcError> {
    let line = params["command"]
        .as_str()
        .ok_or("command is not a string")?;
    // CreateProcessW itself, as Explorer starts a program: Rust's Command would hand on this process's
    // standard handles (STARTF_USESTDHANDLES), and the program would write to them, not to its console.
    #[cfg(windows)]
    {
        use windows::core::PWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            CreateProcessW, CREATE_NEW_CONSOLE, PROCESS_INFORMATION, STARTUPINFOW,
        };
        let mut command: Vec<u16> = line.encode_utf16().chain(std::iter::once(0)).collect();
        let startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut info = PROCESS_INFORMATION::default();
        // SAFETY: `command` is a writable, NUL-ended buffer, as CreateProcessW asks; `startup` and `info`
        // outlive the call; the handles it gives are closed below.
        unsafe {
            CreateProcessW(
                None,
                Some(PWSTR(command.as_mut_ptr())),
                None,
                None,
                false,
                CREATE_NEW_CONSOLE,
                None,
                None,
                &startup,
                &mut info,
            )
            .map_err(|e| RpcError::failed(format!("{line}: {e}")))?;
            let _ = CloseHandle(info.hThread);
            let _ = CloseHandle(info.hProcess);
        }
        Ok(json!({ "pid": info.dwProcessId }))
    }
    #[cfg(not(windows))]
    {
        let _ = line;
        Err(RpcError::failed("app.startConsole is for Windows"))
    }
}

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
        seen["responsive"] = json!(free.is_ok() && rx.recv_timeout(Duration::from_secs(2)).is_ok());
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
        use crate::platform::win::ShowWindow;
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
