//! Termpaper's side of the dev harness (harness/, README.md "Dev harness"), compiled only with the
//! `dev-harness` feature, which no release build enables (scripts/check-no-harness.mjs checks one).
//! Without it every function here is an empty stub.
//!
//! The harness starts Termpaper with its address and a token in the environment
//! (termpaper_harness_protocol's ENV_URL and ENV_TOKEN). At setup the app connects back over a
//! WebSocket on 127.0.0.1 and answers the harness's JSON-RPC requests: what the app and its windows
//! are, a window's contents as a PNG (its web view's own snapshot), the log, closing windows and
//! quitting. What a window's page knows (its tabs, panes, their text and input) is asked of that
//! page (src/dev-harness/bridge.ts) through an event, and its answer comes back through another.
//! The app tells the harness of each log line, each window ready and each window gone.

/// Whether the harness asked for windows that never take the focus (its own test, ENV_UNFOCUSED).
pub fn unfocused() -> bool {
    #[cfg(feature = "dev-harness")]
    return live::configured().is_some() && live::env_is("1", wire::ENV_UNFOCUSED);
    #[cfg(not(feature = "dev-harness"))]
    false
}

/// Where the harness asked the main window to open (ENV_BOUNDS): logical x, y, width, height.
pub fn main_bounds() -> Option<(f64, f64, f64, f64)> {
    #[cfg(feature = "dev-harness")]
    return live::configured()
        .and(std::env::var(wire::ENV_BOUNDS).ok())
        .and_then(|b| wire::Bounds::parse(&b))
        .map(|b| (b.x, b.y, b.width, b.height));
    #[cfg(not(feature = "dev-harness"))]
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

#[cfg(feature = "dev-harness")]
use termpaper_harness_protocol as wire;

#[cfg(feature = "dev-harness")]
mod live {
    use super::wire::{self, Handler, Peer, RpcError};
    use serde_json::{json, Value};
    use std::collections::{HashMap, HashSet};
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

    /// The methods a window's page answers (bridge.ts `METHODS`).
    const PAGE_METHODS: [&str; 13] = [
        "ui.state",
        "ui.query",
        "ui.click",
        "pane.text",
        "pane.send",
        "pane.run",
        "pane.waitFor",
        "tab.new",
        "tab.close",
        "tab.select",
        "window.new",
        "settings.get",
        "settings.set",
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
        mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn env_is(value: &str, name: &str) -> bool {
        std::env::var(name).is_ok_and(|v| v.trim() == value)
    }

    /// The harness's address and token, when one started this run.
    pub fn configured() -> Option<(String, String)> {
        let url = std::env::var(wire::ENV_URL).ok()?;
        let token = std::env::var(wire::ENV_TOKEN).ok()?;
        (!url.trim().is_empty() && !token.trim().is_empty())
            .then(|| (url.trim().to_string(), token.trim().to_string()))
    }

    pub fn notify(method: &str, params: Value) {
        if let Some(peer) = lock(&PEER).as_ref() {
            peer.notify(method, params);
        }
    }

    pub fn window_destroyed(label: &str) {
        if let Some(ready) = lock(&READY).as_mut() {
            ready.remove(label);
        }
        notify("window.closed", json!({ "label": label }));
    }

    pub fn start(app: &tauri::AppHandle) {
        let Some((url, token)) = configured() else {
            return;
        };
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
                    Err(e) if started.elapsed() > CONNECT_WAIT => {
                        crate::applog::log(&format!("dev harness: not connected to {url}: {e}"));
                        return;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(250)),
                }
            };
            let peer = match Peer::start(socket, Arc::new(Answers)) {
                Ok(peer) => peer,
                Err(e) => {
                    crate::applog::log(&format!("dev harness: the connection did not start: {e}"));
                    return;
                }
            };
            *lock(&PEER) = Some(peer.clone());
            crate::applog::log(&format!("dev harness: connected to {url}"));
            if let Err(e) = peer.request("hello", info(), Duration::from_secs(10)) {
                crate::applog::log(&format!(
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
            "unfocused": super::unfocused(),
        })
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
                "log.read" => log_read(&params),
                "app.quit" => quit(app),
                m if PAGE_METHODS.contains(&m) => ask_page(app, m, params),
                other => Err(RpcError::method_not_found(other)),
            }
        }

        fn closed(&self) {
            *lock(&PEER) = None;
            crate::applog::log("dev harness: the connection closed");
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
                    let position = w.outer_position().ok().map(|p| p.to_logical::<f64>(scale));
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

    /// The log from byte `from` on, and where it ends now (the next call's `from`).
    fn log_read(params: &Value) -> Result<Value, RpcError> {
        let profile = crate::self_test::profile().ok_or("the run has no profile")?;
        let path = crate::self_test::log_dir(profile).join("termpaper.log");
        let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let from = params["from"].as_u64().unwrap_or(0) as usize;
        let start = from.min(bytes.len());
        Ok(json!({
            "text": String::from_utf8_lossy(&bytes[start..]),
            "next": bytes.len(),
            "path": path.to_string_lossy(),
        }))
    }

    /// Closes every window as the user would (each page saves as it closes), then quits; after a while
    /// the app goes whatever its windows did. Answered first, so the harness hears it.
    fn quit(app: &tauri::AppHandle) -> Result<Value, RpcError> {
        crate::applog::log("dev harness: asked to quit");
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
        let turn = tauri::async_runtime::block_on(turn.lock_owned());
        let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
        window
            .with_webview(move |webview| {
                let done = move |result| {
                    let _ = tx.send(result);
                    drop(turn);
                };
                #[cfg(target_os = "macos")]
                {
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
