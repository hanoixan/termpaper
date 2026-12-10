//! Screen capture of line feed content (spec 2.3, 2.4). The frontend
//! (src/freeze/screen-capture.ts) marks the frames to capture; Rust hides
//! everything else (the class `termpaper-capturing`), captures the region with
//! alpha, and shows it again. On Windows it can also pause a frame Termpaper
//! is not showing, through DevTools, until it can be captured.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A region of the window, in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A capture: a PNG (Base64) of the window's area x, y, width × height, in CSS pixels.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct CaptureArea {
    pub png: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What this platform offers: whether it can capture, and what it does for a frame that is not shown.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInfo {
    pub supported: bool,
    pub off_screen: &'static str,
}

/// Each DevTools call or snapshot gets this long: a hidden WebView2 controller never answers (spec 2.5).
/// The frontend gives each command the same (CAPTURE_TIMEOUT_MS in src/freeze/policy.ts).
pub const CAPTURE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// Hides all but the frames marked data-termpaper-capture (CAPTURE_CSS in src/freeze/screen-capture.ts).
pub const HIDE_SCRIPT: &str = concat!(
    "document.documentElement.classList.add('",
    capture_class!(),
    "')"
);
/// The same, resolving once two animation frames have passed, so the composited surface no longer has the terminal.
pub const HIDE_AND_WAIT: &str = concat!(
    "new Promise((resolve) => { document.documentElement.classList.add('",
    capture_class!(),
    "'); requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); })"
);
pub const SHOW_SCRIPT: &str = concat!(
    "document.documentElement.classList.remove('",
    capture_class!(),
    "')"
);

/// DevTools object group of the pause's remote objects, released when it is done.
pub const OBJECT_GROUP: &str = "termpaper-pause";

/// Run in the paused frame (spec 2.4 step 4): animations held, transitions off, every timer and animation frame cleared.
pub const PAUSE_SCRIPT: &str = r#"(() => {
  const style = document.createElement('style');
  style.textContent = '*,*::before,*::after{animation-play-state:paused!important;transition:none!important}';
  (document.head || document.documentElement).appendChild(style);
  for (const a of document.getAnimations()) { try { a.pause(); } catch (e) {} }
  const lastTimer = setTimeout(() => {}, 0);
  for (let id = 1; id <= lastTimer; id++) clearTimeout(id);
  const lastFrame = requestAnimationFrame(() => {});
  for (let id = 1; id <= lastFrame; id++) cancelAnimationFrame(id);
  return true;
})()"#;

/// Called on the array Runtime.queryObjects gives (spec 2.4 step 3); a prototype in it is left alone.
pub const PAUSE_MEDIA: &str = "function () { for (const m of this) { if (!Object.prototype.hasOwnProperty.call(m, 'constructor') && typeof m.pause === 'function') { try { m.pause(); } catch (e) {} } } }";
pub const CLOSE_AUDIO: &str = "function () { for (const c of this) { if (!Object.prototype.hasOwnProperty.call(c, 'constructor') && typeof c.close === 'function') { try { c.close(); } catch (e) {} } } }";

/// Page.captureScreenshot of `rect`, from the composited surface, so alpha is kept.
pub fn screenshot_params(rect: &Rect) -> Value {
    json!({
        "format": "png",
        "fromSurface": true,
        "captureBeyondViewport": false,
        "clip": { "x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height, "scale": 1 }
    })
}

/// Emulation.setDefaultBackgroundColorOverride: a transparent page behind the frames.
pub fn transparent_background() -> Value {
    json!({ "color": { "r": 0, "g": 0, "b": 0, "a": 0 } })
}

/// DOM.describeNode's frame id for an <iframe>.
pub fn frame_id_of(described: &Value) -> Option<String> {
    described["node"]["frameId"].as_str().map(str::to_string)
}

/// The out-of-process frame target for a frame id, from Target.getTargets.
pub fn iframe_target_of(targets: &Value, frame_id: &str) -> Option<String> {
    targets["targetInfos"]
        .as_array()?
        .iter()
        .find(|t| t["type"] == "iframe" && t["targetId"] == frame_id)
        .and_then(|t| t["targetId"].as_str().map(str::to_string))
}

/// A Runtime.executionContextCreated event's context id, if it is `frame_id`'s default context.
pub fn default_context_of(event: &Value, frame_id: &str) -> Option<i64> {
    let context = &event["context"];
    let aux = &context["auxData"];
    if aux["frameId"] == frame_id && aux["isDefault"] == true {
        context["id"].as_i64()
    } else {
        None
    }
}

/// The remote object id at `key` of a Runtime reply.
pub fn object_id_of(reply: &Value, key: &str) -> Option<String> {
    reply[key]["objectId"].as_str().map(str::to_string)
}

/// The frontend's CAPTURE_TIMEOUT starts before the invoke reaches Rust; Rust gives up this much sooner.
pub const GIVE_UP_MARGIN: std::time::Duration = std::time::Duration::from_millis(250);

/// Whether a capture asked for at `asked` is one the frontend has given up on by `now`: taking it
/// would hide the window for nobody, with no frame marked to stay visible.
pub fn given_up(asked: std::time::Instant, now: std::time::Instant) -> bool {
    now.duration_since(asked) >= CAPTURE_TIMEOUT - GIVE_UP_MARGIN
}

/// How long a capture asked for at `asked` may still wait at `now` (for its turn, or its snapshot);
/// None once given_up.
#[cfg_attr(windows, allow(dead_code))] // macOS and Linux (platform_capture)
pub fn time_left(
    asked: std::time::Instant,
    now: std::time::Instant,
) -> Option<std::time::Duration> {
    (CAPTURE_TIMEOUT - GIVE_UP_MARGIN)
        .checked_sub(now.duration_since(asked))
        .filter(|left| !left.is_zero())
}

/// The attribute the frontend names a frame by for the pause (FREEZE_ATTR in src/freeze/screen-capture.ts).
const FREEZE_ATTR: &str = "data-termpaper-freeze";

/// Whether `selector` is exactly `iframe[data-termpaper-freeze="<digits>"]`: the pause is for
/// Termpaper's line feed frames only, never any other frame (a canvas page's).
pub fn is_freeze_selector(selector: &str) -> bool {
    selector
        .strip_prefix("iframe[data-termpaper-freeze=\"")
        .and_then(|rest| rest.strip_suffix("\"]"))
        .is_some_and(|name| !name.is_empty() && name.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether DOM.describeNode's node is an <iframe> carrying the pause's name attribute.
pub fn is_freeze_frame(described: &Value) -> bool {
    let node = &described["node"];
    let named = node["attributes"].as_array().is_some_and(|attributes| {
        let (pairs, _) = attributes.as_chunks::<2>();
        pairs.iter().any(|[name, _]| name == FREEZE_ATTR)
    });
    node["nodeName"] == "IFRAME" && named
}

/// The DevTools events a window's own session listens to from page load on (the pause spike's recipe).
pub const FRAME_EVENTS: [&str; 5] = [
    "Target.attachedToTarget",
    "Target.detachedFromTarget",
    "Runtime.executionContextCreated",
    "Runtime.executionContextDestroyed",
    "Runtime.executionContextsCleared",
];

/// What a window's DevTools session has heard about its frames: the session of each out-of-process
/// frame (Target.setAutoAttach, flatten), and the default context of each frame in the window's own
/// process (Runtime.enable, once: enabling again does not report the contexts again).
#[derive(Debug, Default)]
pub struct Frames {
    sessions: HashMap<String, String>,
    contexts: HashMap<String, i64>,
}

impl Frames {
    /// One of FRAME_EVENTS, from `session` ("" for the window's own).
    pub fn on_event(&mut self, name: &str, session: &str, params: &Value) {
        if !session.is_empty() {
            return;
        }
        match name {
            "Target.attachedToTarget" => {
                let info = &params["targetInfo"];
                if let (true, Some(target), Some(id)) = (
                    info["type"] == "iframe",
                    info["targetId"].as_str(),
                    params["sessionId"].as_str(),
                ) {
                    self.sessions.insert(target.to_string(), id.to_string());
                }
            }
            "Target.detachedFromTarget" => {
                if let Some(id) = params["sessionId"].as_str() {
                    self.sessions.retain(|_, s| s != id);
                }
            }
            "Runtime.executionContextCreated" => {
                if let Some(frame) = params["context"]["auxData"]["frameId"].as_str() {
                    if let Some(id) = default_context_of(params, frame) {
                        self.contexts.insert(frame.to_string(), id);
                    }
                }
            }
            "Runtime.executionContextDestroyed" => {
                if let Some(gone) = params["executionContextId"].as_i64() {
                    self.contexts.retain(|_, id| *id != gone);
                }
            }
            "Runtime.executionContextsCleared" => self.contexts.clear(),
            _ => {}
        }
    }

    pub fn session_of(&self, frame_id: &str) -> Option<String> {
        self.sessions.get(frame_id).cloned()
    }

    pub fn context_of(&self, frame_id: &str) -> Option<i64> {
        self.contexts.get(frame_id).copied()
    }
}

/// One window's DevTools state: its frames, and one capture and one pause at a time.
#[derive(Default)]
pub struct WindowDevtools {
    pub frames: Mutex<Frames>,
    /// Whether the frame events are registered (once per webview; they outlive navigations).
    pub watched: Mutex<bool>,
    /// Held for a whole capture, hide to show, so one capture ending never shows the window during another.
    /// On macOS and Linux the turn is owned by the snapshot's callback, which shows the window again.
    pub capture: Arc<tauri::async_runtime::Mutex<()>>,
    /// Held for a whole pause: DOM.getDocument invalidates the node ids of a pause in flight.
    pub pause: tauri::async_runtime::Mutex<()>,
}

/// Every window's DevTools state, by label (managed by the app).
#[derive(Default)]
pub struct Windows(Mutex<HashMap<String, Arc<WindowDevtools>>>);

impl Windows {
    pub fn of(&self, label: &str) -> Arc<WindowDevtools> {
        let mut all = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        all.entry(label.to_string()).or_default().clone()
    }

    /// The window is destroyed; a new window of the same label starts afresh.
    pub fn forget(&self, label: &str) {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(label);
    }
}

/// On every page load of a webview: its frame events registered (once), then Runtime.enable and
/// Target.setAutoAttach on its own session, so a pause finds its frame (spec 2.4 step 2).
pub fn watch(webview: &tauri::Webview) {
    #[cfg(windows)]
    devtools::watch(webview);
    #[cfg(not(windows))]
    let _ = webview;
}

#[tauri::command]
pub fn capture_info() -> CaptureInfo {
    // Off screen, only WebView2 can pause a frame; elsewhere screen capture fails there and page render is used.
    CaptureInfo {
        supported: cfg!(any(windows, target_os = "macos", target_os = "linux")),
        off_screen: if cfg!(windows) { "pause" } else { "none" },
    }
}

#[tauri::command]
pub async fn capture_region(
    window: tauri::WebviewWindow,
    rect: Rect,
) -> Result<CaptureArea, String> {
    #[cfg(windows)]
    {
        devtools::capture(&window, rect).await
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        platform_capture(&window, rect).await
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, rect);
        Err("screen capture is not supported on this platform".into())
    }
}

#[tauri::command]
pub async fn pause_frame(window: tauri::WebviewWindow, selector: String) -> Result<(), String> {
    if !is_freeze_selector(&selector) {
        return Err(format!(
            "{selector:?} does not name a line feed frame marked for the pause"
        ));
    }
    #[cfg(windows)]
    {
        devtools::pause(&window, &selector).await
    }
    #[cfg(not(windows))]
    {
        let _ = (window, selector);
        Err("pausing a frame is not supported on this platform".into())
    }
}

#[cfg(windows)]
pub(crate) mod devtools {
    use super::{CaptureArea, Rect, WindowDevtools, Windows, CAPTURE_TIMEOUT, FRAME_EVENTS};
    use serde_json::{json, Value};
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2DevToolsProtocolEventReceivedEventArgs2, ICoreWebView2_11,
    };
    use webview2_com::{
        CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
    };
    use windows::core::{Interface, HSTRING, PWSTR};

    fn core(webview: &tauri::webview::PlatformWebview) -> windows::core::Result<ICoreWebView2> {
        // SAFETY: the controller is live inside the with_webview callback.
        unsafe { webview.controller().CoreWebView2() }
    }

    fn state_of(webview: &tauri::Webview) -> Arc<WindowDevtools> {
        webview.state::<Windows>().of(webview.label())
    }

    /// Sends a method whose answer nobody waits for.
    fn send(core: &ICoreWebView2, method: &str, params: Value) -> windows::core::Result<()> {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        // SAFETY: the strings and handler are live for the call.
        unsafe {
            core.CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(params.to_string()),
                &handler,
            )
        }
    }

    /// Registers `frames` for FRAME_EVENTS on the webview's DevTools event receivers.
    fn register(core: &ICoreWebView2, state: &Arc<WindowDevtools>) -> windows::core::Result<()> {
        for name in FRAME_EVENTS {
            // SAFETY: the name is a live HSTRING.
            let receiver = unsafe { core.GetDevToolsProtocolEventReceiver(&HSTRING::from(name))? };
            let state = state.clone();
            let handler =
                DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut json = PWSTR::null();
                        // SAFETY: `json` is a valid out pointer, taken by take_pwstr.
                        unsafe { args.ParameterObjectAsJson(&mut json)? };
                        let params: Value = serde_json::from_str(&webview2_com::take_pwstr(json))
                            .unwrap_or(Value::Null);
                        let mut session = PWSTR::null();
                        let session = match args
                            .cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>()
                        {
                            Ok(args) => {
                                // SAFETY: `session` is a valid out pointer, taken by take_pwstr.
                                unsafe { args.SessionId(&mut session)? };
                                webview2_com::take_pwstr(session)
                            }
                            Err(_) => String::new(),
                        };
                        state
                            .frames
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .on_event(name, &session, &params);
                    }
                    Ok(())
                }));
            // The token is dropped: the webview releases the handler when it closes with the window.
            let mut token = 0i64;
            // SAFETY: the handler is live and `token` a valid out pointer.
            unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token)? };
        }
        Ok(())
    }

    pub fn watch(webview: &tauri::Webview) {
        let state = state_of(webview);
        let label = webview.label().to_string();
        let _ = webview.with_webview(move |platform| {
            let started = core(&platform).and_then(|core| {
                let mut watched = state
                    .watched
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if !*watched {
                    register(&core, &state)?;
                    *watched = true;
                }
                // Again on every page load, in case a navigation gave the page a new session; enabled
                // already, they report nothing twice.
                send(&core, "Runtime.enable", json!({}))?;
                send(
                    &core,
                    "Target.setAutoAttach",
                    json!({ "autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true }),
                )
            });
            if let Err(e) = started {
                crate::applog::warn(&format!(
                    "capture: DevTools frame events not started for {label}: {e}"
                ));
            }
        });
    }

    /// A reply from the main thread, waited for off the async runtime's threads, for at most CAPTURE_TIMEOUT.
    async fn wait<T: Send + 'static>(
        rx: std::sync::mpsc::Receiver<Result<T, String>>,
        what: String,
    ) -> Result<T, String> {
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(CAPTURE_TIMEOUT))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| {
                format!(
                    "{what}: the webview did not answer within {} s",
                    CAPTURE_TIMEOUT.as_secs()
                )
            })?
    }

    /// One DevTools method on the window's page, or on an attached session (an out-of-process frame).
    pub async fn call(
        window: &tauri::WebviewWindow,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
        let name = HSTRING::from(method);
        let params = HSTRING::from(params.to_string());
        let session = session.map(HSTRING::from);
        let what = method.to_string();
        window
            .with_webview(move |webview| {
                let done = tx.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |result, json| {
                        let _ = done.send(
                            result
                                .map(|_| json.clone())
                                .map_err(|e| format!("{what}: {e} {json}")),
                        );
                        Ok(())
                    },
                ));
                // SAFETY: the strings and handler are live for the call.
                let sent = core(&webview).and_then(|core| unsafe {
                    match &session {
                        None => core.CallDevToolsProtocolMethod(&name, &params, &handler),
                        Some(id) => core
                            .cast::<ICoreWebView2_11>()?
                            .CallDevToolsProtocolMethodForSession(id, &name, &params, &handler),
                    }
                });
                if let Err(e) = sent {
                    let _ = tx.send(Err(e.to_string()));
                }
            })
            .map_err(|e| e.to_string())?;
        let json = wait(rx, method.to_string()).await?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    }

    async fn sleep(time: Duration) {
        let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(time)).await;
    }

    /// The default context of a frame in the window's own process, as heard since page load; a frame
    /// created a moment ago may not have reported it yet.
    async fn default_context(state: &WindowDevtools, frame_id: &str) -> Result<i64, String> {
        let until = Instant::now() + Duration::from_millis(500);
        loop {
            if let Some(id) = state
                .frames
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .context_of(frame_id)
            {
                return Ok(id);
            }
            if Instant::now() >= until {
                return Err(format!("frame {frame_id} has no default context"));
            }
            sleep(Duration::from_millis(20)).await;
        }
    }

    /// Spec 2.4: the frame's media paused, its audio contexts closed, its animations and timers stopped.
    pub async fn pause(window: &tauri::WebviewWindow, selector: &str) -> Result<(), String> {
        let state = state_of(window.as_ref());
        let _turn = state.pause.lock().await;
        let doc = call(window, None, "DOM.getDocument", json!({ "depth": 0 })).await?;
        let root = doc["root"]["nodeId"]
            .as_i64()
            .ok_or("DOM.getDocument gave no root")?;
        let node = call(
            window,
            None,
            "DOM.querySelector",
            json!({ "nodeId": root, "selector": selector }),
        )
        .await?["nodeId"]
            .as_i64()
            .unwrap_or(0);
        if node == 0 {
            return Err(format!("no frame matches {selector}"));
        }
        let described = call(window, None, "DOM.describeNode", json!({ "nodeId": node })).await?;
        if !super::is_freeze_frame(&described) {
            return Err(format!(
                "{selector} is not a line feed frame marked for the pause"
            ));
        }
        let frame_id = super::frame_id_of(&described).ok_or("the node is not a frame")?;
        // Out of process: the session auto-attached at page load, or, if its attach was not heard,
        // one of our own, detached when done.
        let known = state
            .frames
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .session_of(&frame_id);
        let mut ours = None;
        let session = match known {
            Some(session) => Some(session),
            None => {
                let targets = call(window, None, "Target.getTargets", json!({})).await?;
                match super::iframe_target_of(&targets, &frame_id) {
                    Some(target) => {
                        let attached = call(
                            window,
                            None,
                            "Target.attachToTarget",
                            json!({ "targetId": target, "flatten": true }),
                        )
                        .await?;
                        let id = attached["sessionId"]
                            .as_str()
                            .ok_or("Target.attachToTarget gave no session")?
                            .to_string();
                        ours = Some(id.clone());
                        Some(id)
                    }
                    None => None,
                }
            }
        };
        let paused = async {
            let context = match session {
                Some(_) => None,
                None => Some(default_context(&state, &frame_id).await?),
            };
            let s = session.as_deref();
            let in_frame = |mut params: Value| {
                if let Some(id) = context {
                    params["contextId"] = json!(id);
                }
                params
            };
            if s.is_some() {
                call(window, s, "Runtime.enable", json!({})).await?;
            }
            for (prototype, function) in [("HTMLMediaElement.prototype", super::PAUSE_MEDIA), ("BaseAudioContext.prototype", super::CLOSE_AUDIO)] {
                let proto = call(window, s, "Runtime.evaluate", in_frame(json!({ "expression": prototype, "objectGroup": super::OBJECT_GROUP }))).await?;
                let proto_id = super::object_id_of(&proto, "result").ok_or_else(|| format!("{prototype} gave no object"))?;
                let found = call(window, s, "Runtime.queryObjects", json!({ "prototypeObjectId": proto_id, "objectGroup": super::OBJECT_GROUP })).await?;
                let array = super::object_id_of(&found, "objects").ok_or("Runtime.queryObjects gave no array")?;
                call(window, s, "Runtime.callFunctionOn", json!({ "objectId": array, "functionDeclaration": function, "objectGroup": super::OBJECT_GROUP })).await?;
            }
            let stopped = call(window, s, "Runtime.evaluate", in_frame(json!({ "expression": super::PAUSE_SCRIPT, "returnByValue": true }))).await?;
            if stopped.get("exceptionDetails").is_some() {
                return Err(format!("the pause script threw: {}", stopped["exceptionDetails"]["text"]));
            }
            Ok::<(), String>(())
        }
        .await;
        // Released and detached whatever happened.
        if let Err(e) = call(
            window,
            session.as_deref(),
            "Runtime.releaseObjectGroup",
            json!({ "objectGroup": super::OBJECT_GROUP }),
        )
        .await
        {
            crate::applog::warn(&format!("capture: the pause's objects not released: {e}"));
        }
        if let Some(id) = ours {
            if let Err(e) = call(
                window,
                None,
                "Target.detachFromTarget",
                json!({ "sessionId": id }),
            )
            .await
            {
                crate::applog::warn(&format!("capture: the pause's session not detached: {e}"));
            }
        }
        paused
    }

    /// The page's own background and the window shown again, sent in that order, not waited for.
    fn restore(window: &tauri::WebviewWindow) {
        let label = window.label().to_string();
        let queued = window.with_webview(move |webview| {
            let sent = core(&webview).and_then(|core| {
                send(
                    &core,
                    "Emulation.setDefaultBackgroundColorOverride",
                    json!({}),
                )?;
                send(
                    &core,
                    "Runtime.evaluate",
                    json!({ "expression": super::SHOW_SCRIPT }),
                )
            });
            if let Err(e) = sent {
                crate::applog::warn(&format!("capture: {label} not shown again: {e}"));
            }
        });
        if let Err(e) = queued {
            crate::applog::warn(&format!("capture: {} not shown again: {e}", window.label()));
        }
    }

    /// Spec 2.3: everything but the targets hidden, the region captured over a transparent page, then shown again.
    /// One capture at a time; one the frontend has given up on while it waited is not taken.
    pub async fn capture(window: &tauri::WebviewWindow, rect: Rect) -> Result<CaptureArea, String> {
        let asked = Instant::now();
        let state = state_of(window.as_ref());
        let _turn = state.capture.lock().await;
        let late = || super::given_up(asked, Instant::now());
        if late() {
            return Err(
                "the capture before took this one's time; the frontend has given up on it".into(),
            );
        }
        let shot = async {
            call(
                window,
                None,
                "Runtime.evaluate",
                json!({ "expression": super::HIDE_AND_WAIT, "awaitPromise": true }),
            )
            .await?;
            call(
                window,
                None,
                "Emulation.setDefaultBackgroundColorOverride",
                super::transparent_background(),
            )
            .await?;
            if late() {
                return Err(
                    "hiding took the capture's time; the frontend has given up on it".to_string(),
                );
            }
            call(
                window,
                None,
                "Page.captureScreenshot",
                super::screenshot_params(&rect),
            )
            .await
        }
        .await;
        // Shown again whatever happened (review focus 5); the frontend removes the class as well. Sent
        // without waiting, so a webview that stopped answering does not hold the turn: they are queued
        // on the main thread, and so on the window's session, before the next capture's hide.
        restore(window);
        let png = shot?["data"]
            .as_str()
            .ok_or("Page.captureScreenshot gave no data")?
            .to_string();
        Ok(CaptureArea {
            png,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        })
    }
}

/// macOS (spec 2.3): WKWebView's software snapshot, with the terminal hidden in the same run-loop turn: no blink.
#[cfg(target_os = "macos")]
pub mod mac {
    use super::{Rect, HIDE_SCRIPT, SHOW_SCRIPT};
    use block2::RcBlock;
    use objc2::runtime::{AnyObject, Bool, Sel};
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSPoint, NSRect, NSSize, NSString};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    use std::cell::RefCell;

    fn png_of(image: &NSImage) -> Result<Vec<u8>, String> {
        let tiff = image
            .TIFFRepresentation()
            .ok_or("the snapshot has no TIFF representation")?;
        let rep =
            NSBitmapImageRep::imageRepWithData(&tiff).ok_or("the snapshot is not a bitmap")?;
        // SAFETY: `rep` is a live bitmap rep; the properties dictionary is empty, which the method
        // accepts.
        let png = unsafe {
            rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
        }
        .ok_or("the snapshot cannot be written as PNG")?;
        Ok(png.to_vec())
    }

    /// Must run on the main thread (with_webview). `done` is called there, once.
    pub fn snapshot(
        webview: &WKWebView,
        rect: Rect,
        whole_document: bool,
        done: impl FnOnce(Result<Vec<u8>, String>) + 'static,
    ) {
        let Some(mtm) = MainThreadMarker::new() else {
            done(Err("not on the main thread".into()));
            return;
        };
        // SAFETY: main thread (`mtm`); a plain allocation and init.
        let config = unsafe { WKSnapshotConfiguration::new(mtm) };
        // SAFETY: `config` is live; every NSObject answers `respondsToSelector:`.
        let responds = |s: Sel| -> bool { unsafe { msg_send![&*config, respondsToSelector: s] } };
        // Private (macOS 14.2+ and 15+): without them the snapshot is opaque white, or only the viewport.
        if !responds(sel!(_setUsesTransparentBackground:))
            || (whole_document && !responds(sel!(_setUsesContentsRect:)))
        {
            done(Err("this macOS cannot take transparent snapshots".into()));
            return;
        }
        // SAFETY: main thread; `config` answers the private setters used (checked above) and takes
        // a BOOL; the public setters are WKSnapshotConfiguration's.
        unsafe {
            let _: () = msg_send![&*config, _setUsesTransparentBackground: Bool::YES];
            if whole_document {
                let _: () = msg_send![&*config, _setUsesContentsRect: Bool::YES];
            } else {
                config.setRect(NSRect::new(
                    NSPoint::new(rect.x, rect.y),
                    NSSize::new(rect.width, rect.height),
                ));
            }
            config.setAfterScreenUpdates(false);
        }
        shoot(webview, &config, true, done);
    }

    /// The window's web view as it is shown, nothing hidden (the dev harness's capture): its visible
    /// part, over a transparent background where this macOS offers one. On the main thread; `done` once.
    #[cfg(feature = "dev-harness")]
    pub fn snapshot_as_shown(
        webview: &WKWebView,
        done: impl FnOnce(Result<Vec<u8>, String>) + 'static,
    ) {
        let Some(mtm) = MainThreadMarker::new() else {
            done(Err("not on the main thread".into()));
            return;
        };
        // SAFETY: main thread (`mtm`); a plain allocation and init.
        let config = unsafe { WKSnapshotConfiguration::new(mtm) };
        // SAFETY: main thread; `config` is live; the private setter is sent only where it answers
        // (checked here).
        unsafe {
            let transparent: bool =
                msg_send![&*config, respondsToSelector: sel!(_setUsesTransparentBackground:)];
            if transparent {
                let _: () = msg_send![&*config, _setUsesTransparentBackground: Bool::YES];
            }
            config.setAfterScreenUpdates(false);
        }
        shoot(webview, &config, false, done);
    }

    /// Takes the snapshot `config` says, with the terminal hidden around it when `hide`.
    fn shoot(
        webview: &WKWebView,
        config: &WKSnapshotConfiguration,
        hide: bool,
        done: impl FnOnce(Result<Vec<u8>, String>) + 'static,
    ) {
        let done = RefCell::new(Some(done));
        let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            // SAFETY: WebKit passes null or a live NSError for the block's length.
            let failed = || match unsafe { error.as_ref() } {
                Some(error) => format!("the snapshot failed: {}", error.localizedDescription()),
                None => "the snapshot failed".to_string(),
            };
            // SAFETY: WebKit passes null or a live NSImage for the block's length.
            let result = unsafe { image.as_ref() }
                .ok_or_else(failed)
                .and_then(png_of);
            if let Some(done) = done.borrow_mut().take() {
                done(result);
            }
        });
        // One run-loop turn: the web process applies the hide (when asked), paints the snapshot from the DOM,
        // then restores.
        // SAFETY: main thread (the caller's, with_webview); `webview` is live and the block lives
        // through the calls.
        unsafe {
            if hide {
                webview.evaluateJavaScript_completionHandler(
                    &NSString::from_str(HIDE_SCRIPT),
                    None::<&block2::DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>>,
                );
            }
            webview.takeSnapshotWithConfiguration_completionHandler(Some(config), &block);
            if hide {
                webview.evaluateJavaScript_completionHandler(
                    &NSString::from_str(SHOW_SCRIPT),
                    None::<&block2::DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>>,
                );
            }
        }
    }
}

/// Linux (spec 2.3): WebKitGTK's snapshot with a transparent background, the terminal hidden around it.
#[cfg(target_os = "linux")]
pub mod linux {
    use super::{HIDE_SCRIPT, SHOW_SCRIPT};
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

    fn png_of(surface: cairo::Surface) -> Result<Vec<u8>, String> {
        let image = cairo::ImageSurface::try_from(surface)
            .map_err(|_| "the snapshot is not an image surface".to_string())?;
        let mut out = Vec::new();
        image.write_to_png(&mut out).map_err(|e| e.to_string())?;
        Ok(out)
    }

    /// Must run on the GTK main thread (with_webview). `done` is called there, once.
    #[allow(deprecated)] // run_javascript: evaluate_javascript needs WebKitGTK 2.40
    pub fn snapshot(
        webview: &webkit2gtk::WebView,
        whole_document: bool,
        done: impl FnOnce(Result<Vec<u8>, String>) + 'static,
    ) {
        let region = if whole_document {
            SnapshotRegion::FullDocument
        } else {
            SnapshotRegion::Visible
        };
        let view = webview.clone();
        webview.run_javascript(HIDE_SCRIPT, None::<&gio::Cancellable>, move |_| {
            let restore = view.clone();
            view.snapshot(
                region,
                SnapshotOptions::TRANSPARENT_BACKGROUND,
                None::<&gio::Cancellable>,
                move |result| {
                    restore.run_javascript(SHOW_SCRIPT, None::<&gio::Cancellable>, |_| {});
                    done(result.map_err(|e| e.to_string()).and_then(png_of));
                },
            );
        });
    }

    /// The window's web view as it is shown, nothing hidden (the dev harness's capture): its visible
    /// part, over a transparent background. On the GTK main thread; `done` once, there.
    #[cfg(feature = "dev-harness")]
    pub fn snapshot_as_shown(
        webview: &webkit2gtk::WebView,
        done: impl FnOnce(Result<Vec<u8>, String>) + 'static,
    ) {
        webview.snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::TRANSPARENT_BACKGROUND,
            None::<&gio::Cancellable>,
            move |result| done(result.map_err(|e| e.to_string()).and_then(png_of)),
        );
    }
}

/// macOS and Linux: a snapshot from the main thread, waited for off the async runtime's threads.
/// One capture at a time per window, as on Windows: the turn is moved into the snapshot's callback
/// and ends there, after the window is shown again, so a late show never lands in the next capture.
/// A capture the frontend has given up on (waiting for its turn, or for its snapshot) is not taken.
#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn platform_capture(
    window: &tauri::WebviewWindow,
    rect: Rect,
) -> Result<CaptureArea, String> {
    use base64::Engine;
    use std::time::Instant;
    use tauri::Manager;
    let asked = Instant::now();
    let state = window.state::<Windows>().of(window.label());
    let late =
        || "the capture before took this one's time; the frontend has given up on it".to_string();
    let wait = time_left(asked, Instant::now()).ok_or_else(late)?;
    let turn = tokio::time::timeout(wait, state.capture.clone().lock_owned())
        .await
        .map_err(|_| late())?;
    if given_up(asked, Instant::now()) {
        return Err(late());
    }
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    #[cfg(target_os = "linux")]
    let area = {
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let size = window
            .inner_size()
            .map_err(|e| e.to_string())?
            .to_logical::<f64>(scale);
        Rect {
            x: 0.0,
            y: 0.0,
            width: size.width,
            height: size.height,
        }
    };
    #[cfg(target_os = "macos")]
    let area = rect;
    // whole_document is false here: the frontend screen-captures only frames shown in full (one with
    // display:none comes out empty). _usesContentsRect and FULL_DOCUMENT are exercised by capture_check.
    window
        .with_webview(move |webview| {
            let done = move |result| {
                let _ = tx.send(result);
                drop(turn);
            };
            #[cfg(target_os = "macos")]
            {
                // SAFETY: on the main thread in with_webview, `inner()` is the window's live
                // WKWebView, borrowed only for the call.
                let wk = unsafe { &*(webview.inner() as *const objc2_web_kit::WKWebView) };
                mac::snapshot(wk, rect, false, done);
            }
            #[cfg(target_os = "linux")]
            {
                let _ = rect;
                linux::snapshot(&webview.inner(), false, done);
            }
        })
        .map_err(|e| e.to_string())?;
    let wait = time_left(asked, Instant::now()).unwrap_or_default();
    let png = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(wait))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| {
            "the snapshot did not finish before the frontend gave up on it".to_string()
        })??;
    Ok(CaptureArea {
        png: base64::engine::general_purpose::STANDARD.encode(png),
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_rect_comes_from_the_frontend_in_css_pixels() {
        let rect: Rect = serde_json::from_str(r#"{"x":1.5,"y":2,"width":30,"height":40}"#).unwrap();
        assert_eq!(
            rect,
            Rect {
                x: 1.5,
                y: 2.0,
                width: 30.0,
                height: 40.0
            }
        );
    }

    #[test]
    fn a_capture_and_the_platform_reach_the_frontend_in_camel_case() {
        let area = CaptureArea {
            png: "AA".into(),
            x: 1.0,
            y: 2.0,
            width: 3.0,
            height: 4.0,
        };
        assert_eq!(
            serde_json::to_value(&area).unwrap(),
            json!({"png": "AA", "x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0})
        );
        let info = CaptureInfo {
            supported: true,
            off_screen: "pause",
        };
        assert_eq!(
            serde_json::to_string(&info).unwrap(),
            r#"{"supported":true,"offScreen":"pause"}"#
        );
    }

    #[test]
    fn screenshots_are_png_clips_of_the_composited_surface_over_a_transparent_page() {
        let params = screenshot_params(&Rect {
            x: 10.0,
            y: 20.0,
            width: 30.0,
            height: 40.0,
        });
        assert_eq!(params["format"], "png");
        assert_eq!(params["fromSurface"], true);
        assert_eq!(
            params["clip"],
            json!({"x": 10.0, "y": 20.0, "width": 30.0, "height": 40.0, "scale": 1})
        );
        assert_eq!(
            transparent_background(),
            json!({"color": {"r": 0, "g": 0, "b": 0, "a": 0}})
        );
    }

    #[test]
    fn a_frames_target_session_and_default_context_are_found_in_devtools_replies() {
        let described = json!({"node": {"nodeId": 5, "frameId": "F1", "nodeName": "IFRAME"}});
        assert_eq!(frame_id_of(&described).as_deref(), Some("F1"));
        assert_eq!(frame_id_of(&json!({"node": {"nodeId": 5}})), None);
        let targets = json!({"targetInfos": [
            {"targetId": "P", "type": "page"},
            {"targetId": "F2", "type": "iframe"},
            {"targetId": "F1", "type": "iframe"}
        ]});
        assert_eq!(iframe_target_of(&targets, "F1").as_deref(), Some("F1"));
        assert_eq!(iframe_target_of(&targets, "P"), None);
        let created = |frame: &str, default: bool| json!({"context": {"id": 7, "auxData": {"frameId": frame, "isDefault": default}}});
        assert_eq!(default_context_of(&created("F1", true), "F1"), Some(7));
        assert_eq!(default_context_of(&created("F1", false), "F1"), None);
        assert_eq!(default_context_of(&created("F2", true), "F1"), None);
        assert_eq!(
            object_id_of(&json!({"result": {"objectId": "o1"}}), "result").as_deref(),
            Some("o1")
        );
        assert_eq!(
            object_id_of(&json!({"objects": {"objectId": "a1"}}), "objects").as_deref(),
            Some("a1")
        );
    }

    #[test]
    fn the_pause_stops_animations_transitions_timers_and_frames_and_leaves_prototypes_alone() {
        for part in [
            "animation-play-state:paused",
            "transition:none",
            "getAnimations()",
            "clearTimeout",
            "cancelAnimationFrame",
        ] {
            assert!(PAUSE_SCRIPT.contains(part), "{part}");
        }
        assert!(
            PAUSE_MEDIA.contains("hasOwnProperty.call(m, 'constructor')")
                && PAUSE_MEDIA.contains("m.pause()")
        );
        assert!(
            CLOSE_AUDIO.contains("hasOwnProperty.call(c, 'constructor')")
                && CLOSE_AUDIO.contains("c.close()")
        );
    }

    #[test]
    fn hiding_waits_two_animation_frames_so_the_captured_surface_has_it() {
        assert!(HIDE_AND_WAIT.contains(HIDE_SCRIPT));
        assert_eq!(HIDE_AND_WAIT.matches("requestAnimationFrame").count(), 2);
    }

    #[test]
    fn every_platform_says_what_it_can_do() {
        let info = capture_info();
        assert_eq!(
            info.supported,
            cfg!(any(windows, target_os = "macos", target_os = "linux"))
        );
        assert_eq!(
            info.off_screen,
            if cfg!(windows) { "pause" } else { "none" }
        );
    }

    // The pause spike's recipe (pre-flight ruling): the window's own DevTools session hears about
    // every frame from page load on, so a pause looks the frame up instead of asking again.

    fn attached(target: &str, kind: &str, session: &str) -> Value {
        json!({"sessionId": session, "targetInfo": {"targetId": target, "type": kind}, "waitingForDebugger": false})
    }

    fn context(id: i64, frame: &str, default: bool) -> Value {
        json!({"context": {"id": id, "auxData": {"frameId": frame, "isDefault": default}}})
    }

    #[test]
    fn an_out_of_process_frame_is_known_by_its_auto_attached_session_until_it_detaches() {
        let mut frames = Frames::default();
        frames.on_event(
            "Target.attachedToTarget",
            "",
            &attached("F1", "iframe", "S1"),
        );
        frames.on_event(
            "Target.attachedToTarget",
            "",
            &attached("W", "worker", "S2"),
        );
        // A frame nested in an out-of-process frame attaches on that frame's session: not ours to pause.
        frames.on_event(
            "Target.attachedToTarget",
            "S1",
            &attached("F3", "iframe", "S3"),
        );
        assert_eq!(frames.session_of("F1").as_deref(), Some("S1"));
        assert_eq!(frames.session_of("W"), None);
        assert_eq!(frames.session_of("F3"), None);
        frames.on_event(
            "Target.detachedFromTarget",
            "",
            &json!({"sessionId": "S1", "targetId": "F1"}),
        );
        assert_eq!(frames.session_of("F1"), None);
    }

    #[test]
    fn a_same_process_frame_is_known_by_its_default_context_on_the_windows_own_session() {
        let mut frames = Frames::default();
        frames.on_event(
            "Runtime.executionContextCreated",
            "",
            &context(3, "F1", false),
        );
        assert_eq!(
            frames.context_of("F1"),
            None,
            "an isolated world is not the page's own"
        );
        frames.on_event(
            "Runtime.executionContextCreated",
            "",
            &context(4, "F1", true),
        );
        frames.on_event(
            "Runtime.executionContextCreated",
            "S1",
            &context(9, "F2", true),
        );
        assert_eq!(frames.context_of("F1"), Some(4));
        assert_eq!(
            frames.context_of("F2"),
            None,
            "a context of another session has no meaning on ours"
        );
        // A navigated frame gets a new default context.
        frames.on_event(
            "Runtime.executionContextCreated",
            "",
            &context(5, "F1", true),
        );
        assert_eq!(frames.context_of("F1"), Some(5));
        frames.on_event(
            "Runtime.executionContextDestroyed",
            "",
            &json!({"executionContextId": 5}),
        );
        assert_eq!(frames.context_of("F1"), None);
        frames.on_event(
            "Runtime.executionContextCreated",
            "",
            &context(6, "F1", true),
        );
        frames.on_event("Runtime.executionContextsCleared", "", &json!({}));
        assert_eq!(frames.context_of("F1"), None, "the window's page navigated");
        for event in FRAME_EVENTS {
            assert!(
                event.starts_with("Target.") || event.starts_with("Runtime."),
                "{event}"
            );
        }
        assert_eq!(FRAME_EVENTS.len(), 5);
    }

    #[test]
    fn each_window_keeps_its_own_devtools_state_until_it_is_destroyed() {
        let windows = Windows::default();
        let main = windows.of("main");
        assert!(std::sync::Arc::ptr_eq(&main, &windows.of("main")));
        assert!(!std::sync::Arc::ptr_eq(&main, &windows.of("other")));
        windows.forget("main");
        assert!(!std::sync::Arc::ptr_eq(&main, &windows.of("main")));
    }

    #[test]
    fn a_capture_that_waited_out_the_frontends_timeout_is_not_taken() {
        let now = std::time::Instant::now();
        assert!(!given_up(now, now));
        // The frontend's 2 s started before the invoke reached Rust: Rust gives up GIVE_UP_MARGIN sooner.
        assert_eq!(GIVE_UP_MARGIN, std::time::Duration::from_millis(250));
        let deadline = CAPTURE_TIMEOUT - GIVE_UP_MARGIN;
        assert!(!given_up(
            now,
            now + deadline - std::time::Duration::from_millis(1)
        ));
        assert!(given_up(now, now + deadline));
        assert!(given_up(now, now + CAPTURE_TIMEOUT));
    }

    #[test]
    fn a_capture_waits_only_until_the_frontend_gives_up() {
        let now = std::time::Instant::now();
        let deadline = CAPTURE_TIMEOUT - GIVE_UP_MARGIN;
        assert_eq!(time_left(now, now), Some(deadline));
        let ms = std::time::Duration::from_millis;
        assert_eq!(time_left(now, now + deadline - ms(1)), Some(ms(1)));
        assert_eq!(time_left(now, now + deadline), None);
        assert_eq!(time_left(now, now + CAPTURE_TIMEOUT), None);
        for later in [ms(0), ms(500), deadline - ms(1), deadline, CAPTURE_TIMEOUT] {
            assert_eq!(
                time_left(now, now + later).is_none(),
                given_up(now, now + later),
                "{later:?}"
            );
        }
    }

    #[test]
    fn only_a_line_feed_frame_marked_for_the_pause_can_be_paused() {
        for ok in [
            r#"iframe[data-termpaper-freeze="1"]"#,
            r#"iframe[data-termpaper-freeze="1234567890"]"#,
        ] {
            assert!(is_freeze_selector(ok), "{ok}");
        }
        for bad in [
            "iframe",
            "iframe.canvas-page",
            r#"iframe[data-termpaper-freeze=""]"#,
            r#"iframe[data-termpaper-freeze="1a"]"#,
            r#"iframe[data-termpaper-freeze="-1"]"#,
            r#"iframe[data-termpaper-freeze='1']"#,
            r#"iframe[data-termpaper-freeze="1"], iframe"#,
            r#"iframe[data-termpaper-freeze="1"] iframe"#,
            r#" iframe[data-termpaper-freeze="1"]"#,
            r#"IFRAME[data-termpaper-freeze="1"]"#,
            r#"iframe[data-termpaper-freeze="١"]"#,
        ] {
            assert!(!is_freeze_selector(bad), "{bad}");
        }
        let node = |name: &str, attributes: Value| json!({"node": {"nodeName": name, "frameId": "F1", "attributes": attributes}});
        assert!(is_freeze_frame(&node(
            "IFRAME",
            json!(["src", "x", "data-termpaper-freeze", "3"])
        )));
        assert!(!is_freeze_frame(&node(
            "DIV",
            json!(["data-termpaper-freeze", "3"])
        )));
        assert!(!is_freeze_frame(&node(
            "IFRAME",
            json!(["src", "data-termpaper-freeze"])
        )));
        assert!(!is_freeze_frame(&node("IFRAME", json!([]))));
    }
}
