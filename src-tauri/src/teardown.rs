//! A window closed as its engine expects. macOS: wry's teardown takes the WKWebView out of its window and
//! keeps it (an extra retain, wry 0.57 `InnerWebView::drop`), with its page still open: a page with no
//! window went on receiving display-link refreshes and deferred work, and the main thread crashed in
//! WebKit on a scrolling tree or drawing area already torn down (`ScrollingTree::takePendingScrollUpdates`
//! from `RemoteLayerTreeDisplayLinkClient::displayLinkFired`, the soak's proof run 2 of 2026-11-12, and
//! `WebPageProxy::dispatchSetObscuredContentInsets` on 2026-11-08). So the page is ended first: loading
//! stopped, the page closed (`_close`, WebKit's own for a view going away), the view taken out of its
//! window; then the window is destroyed. Elsewhere the window is destroyed as it is.

/// Ends `window`'s page as its engine expects, then destroys the window. On the main thread, in order:
/// with_webview's work is queued before the destroy.
pub fn destroy(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let ended = window.with_webview(|webview| {
            let view = webview.inner() as *mut objc2::runtime::AnyObject;
            if !view.is_null() {
                // SAFETY: wry's live WKWebView for this window, on the main thread (where
                // `with_webview` runs).
                unsafe { mac::close_page(&*view) };
            }
        });
        if let Err(e) = ended {
            crate::applog::warn(&format!(
                "window {}: its page was not ended before the window: {e}",
                window.label()
            ));
        }
    }
    #[allow(clippy::disallowed_methods)] // the one place it is called (clippy.toml)
    window.destroy()
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel};

    /// Stops loading, closes the page (private `_close`, where WebKit has it), and takes the view out of its
    /// window. The view itself stays wry's to release.
    ///
    /// # Safety
    /// `view` is a WKWebView, on the main thread.
    pub unsafe fn close_page(view: &AnyObject) {
        let _: () = msg_send![view, stopLoading];
        let closes: Bool = msg_send![view, respondsToSelector: sel!(_close)];
        if closes.as_bool() {
            let _: () = msg_send![view, _close];
        }
        let _: () = msg_send![view, removeFromSuperview];
    }
}

/// The page's own close (window-session.ts, main.ts): its window ended as `destroy` does. The page goes
/// with it, so the answer may never reach it.
#[tauri::command]
pub fn window_destroy(window: tauri::WebviewWindow) -> Result<(), String> {
    destroy(&window).map_err(|e| e.to_string())
}
