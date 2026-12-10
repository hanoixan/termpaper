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
                let core =
                    unsafe { webview.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
                let tx2 = tx.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |result, json| {
                        let _ = tx2.send(result.map(|_| json).map_err(|e| e.to_string()));
                        Ok(())
                    },
                ));
                let name = windows::core::HSTRING::from(method);
                unsafe { core.CallDevToolsProtocolMethod(&name, windows::core::w!("{}"), &handler) }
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
