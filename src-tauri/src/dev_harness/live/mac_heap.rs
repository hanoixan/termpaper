use super::RpcError;
use objc2::runtime::{AnyObject, Bool};
use objc2::{msg_send, sel};
use objc2_foundation::NSString;
use serde_json::Value;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const ANALYZE: &str = include_str!("../../js_heap.js");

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
fn in_frontend(window: &tauri::WebviewWindow, script: String) -> Result<Option<String>, RpcError> {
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
        let block = block2::RcBlock::new(move |result: *mut AnyObject, _error: *mut AnyObject| {
            let text = if result.is_null() {
                None
            } else {
                let is_string: Bool = msg_send![result, isKindOfClass: objc2::class!(NSString)];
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
            if let Some(text) = in_frontend(window, poll.clone())?.filter(|t| !t.is_empty()) {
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
