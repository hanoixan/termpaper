//! A window whose page process dies. WebView2 leaves the window up with a
//! dead page, which cannot close the window (it has no title bar of its own,
//! and closing runs through the page), so its shells would run, unseen, until
//! the app quits. When the renderer exits or hangs, the page is reloaded: its
//! first call, `window_ready`, ends the shells of the page that died.

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
};

/// Whether a process failure of `kind` reloads the page: the page's own
/// renderer exited or hung. Not an iframe's renderer (the page lives on), the
/// GPU process (WebView2 restarts it), nor the browser process (the webview
/// is gone and cannot reload).
#[cfg(windows)]
pub fn reloads_after(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> bool {
    kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
        || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
}

/// Watched webviews, by label: the handler is added once, at the first page load.
#[cfg(windows)]
static WATCHED: std::sync::Mutex<Option<std::collections::HashSet<String>>> = std::sync::Mutex::new(None);

/// At each page load of a webview: from the first, its page reloads when its
/// renderer exits or hangs (`reloads_after`).
pub fn watch(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND;
        use webview2_com::ProcessFailedEventHandler;

        let label = webview.label().to_string();
        let first = WATCHED.lock().unwrap().get_or_insert_with(Default::default).insert(label.clone());
        if !first {
            return;
        }
        let _ = webview.with_webview(move |platform| {
            let added = unsafe { platform.controller().CoreWebView2() }.and_then(|core| {
                let label = label.clone();
                let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    if let Some(args) = args {
                        unsafe { args.ProcessFailedKind(&mut kind)? };
                    }
                    crate::applog::log(&format!("window {label}: WebView2 process failed (kind {})", kind.0));
                    if reloads_after(kind) {
                        if let Some(sender) = sender {
                            crate::applog::log(&format!("window {label}: page reloaded; its shells end"));
                            unsafe { sender.Reload()? };
                        }
                    }
                    Ok(())
                }));
                // The token is dropped: the webview releases the handler when it closes with the window.
                let mut token = 0i64;
                unsafe { core.add_ProcessFailed(&handler, &mut token) }
            });
            if let Err(e) = added {
                crate::applog::log(&format!("crash: ProcessFailed not watched: {e}"));
            }
        });
    }
    #[cfg(not(windows))]
    let _ = webview;
}

/// Window `label` is gone.
pub fn forget(label: &str) {
    #[cfg(windows)]
    if let Some(watched) = WATCHED.lock().unwrap().as_mut() {
        watched.remove(label);
    }
    #[cfg(not(windows))]
    let _ = label;
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
    };

    #[test]
    fn the_page_reloads_when_its_renderer_exits_or_hangs() {
        assert!(reloads_after(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED));
        assert!(reloads_after(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE));
    }

    #[test]
    fn other_process_failures_do_not_reload_it() {
        assert!(!reloads_after(COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED));
        assert!(!reloads_after(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED));
        assert!(!reloads_after(COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED));
    }
}
