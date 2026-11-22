//! The system clipboard's text, read and written by Termpaper itself (src/clipboard.ts): never through
//! the web engine's clipboard API, whose read asks the user for a permission in the engine's own prompt
//! (WebView2's "clipboard" dialog, WKWebView's Paste callout), which is no part of Termpaper
//! (reference/designs/no-browser-surface.md). Windows: the Win32 clipboard (CF_UNICODETEXT). macOS: the
//! general NSPasteboard. Linux: GTK's CLIPBOARD selection (the primary selection is lib.rs's
//! `primary_selection_*`). The commands are the app's (contract.json). The programs' pages reach no
//! command: Tauri gives its invoke key to the app's own document alone (its main frame), and drops a
//! request without it; their frames' origins are opaque besides.

/// The most clipboard text a paste takes (64 MiB as UTF-8 or UTF-16): more is refused, and nothing pasted.
const MAX_TEXT_BYTES: usize = 64 << 20;

fn too_big(bytes: usize) -> String {
    format!(
        "the clipboard's text is {} MiB, over the {} MiB a paste takes: nothing pasted",
        bytes >> 20,
        MAX_TEXT_BYTES >> 20
    )
}

/// The clipboard's text, or None when it holds none.
pub fn read_text() -> Result<Option<String>, String> {
    match imp::read_text()? {
        Some(text) if text.len() > MAX_TEXT_BYTES => Err(too_big(text.len())),
        text => Ok(text),
    }
}

/// Makes `text` the clipboard's contents. `owner`: the window that does (Windows' HWND, as a number).
pub fn write_text(text: &str, owner: Option<usize>) -> Result<(), String> {
    imp::write_text(text, owner)
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
        OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };

    /// CF_UNICODETEXT: UTF-16, ending in a NUL.
    const CF_UNICODETEXT: u32 = 13;
    /// Another program may hold the clipboard open for a moment: tries this many times, 5 ms apart (on
    /// the main thread, so 50 ms at most).
    const OPEN_TRIES: u32 = 10;

    /// The clipboard, open until it is dropped.
    struct Open;

    impl Open {
        /// Opened by `owner` (a window: what SetClipboardData after EmptyClipboard wants), or by none.
        fn new(owner: Option<usize>) -> Result<Self, String> {
            let mut last = None;
            for _ in 0..OPEN_TRIES {
                match unsafe { OpenClipboard(owner.map(|h| HWND(h as *mut _))) } {
                    Ok(()) => return Ok(Open),
                    Err(e) => last = Some(e),
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            Err(format!(
                "the clipboard is held by another program: {}",
                last.map(|e| e.to_string()).unwrap_or_default()
            ))
        }
    }

    impl Drop for Open {
        fn drop(&mut self) {
            let _ = unsafe { CloseClipboard() };
        }
    }

    pub fn read_text() -> Result<Option<String>, String> {
        let _open = Open::new(None)?;
        if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) }.is_err() {
            return Ok(None);
        }
        let handle = unsafe { GetClipboardData(CF_UNICODETEXT) }.map_err(|e| e.to_string())?;
        let memory = HGLOBAL(handle.0);
        let data = unsafe { GlobalLock(memory) } as *const u16;
        if data.is_null() {
            return Err("the clipboard's text could not be read".into());
        }
        // Up to its NUL, within the block's size.
        let units = unsafe { GlobalSize(memory) } / 2;
        if units * 2 > super::MAX_TEXT_BYTES {
            let _ = unsafe { GlobalUnlock(memory) };
            return Err(super::too_big(units * 2));
        }
        let wide = unsafe { std::slice::from_raw_parts(data, units) };
        let len = wide.iter().position(|&u| u == 0).unwrap_or(units);
        let text = String::from_utf16_lossy(&wide[..len]);
        let _ = unsafe { GlobalUnlock(memory) };
        Ok(Some(text))
    }

    pub fn write_text(text: &str, owner: Option<usize>) -> Result<(), String> {
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = wide.len() * 2;
        let memory = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes) }.map_err(|e| e.to_string())?;
        let data = unsafe { GlobalLock(memory) } as *mut u16;
        if data.is_null() {
            let _ = unsafe { GlobalFree(Some(memory)) };
            return Err("no memory for the clipboard's text".into());
        }
        unsafe { std::ptr::copy_nonoverlapping(wide.as_ptr(), data, wide.len()) };
        let _ = unsafe { GlobalUnlock(memory) };
        let open = Open::new(owner);
        let result = open.and_then(|_open| {
            unsafe { EmptyClipboard() }.map_err(|e| e.to_string())?;
            // The system owns the block once it is set.
            unsafe { SetClipboardData(CF_UNICODETEXT, Some(HANDLE(memory.0))) }
                .map(|_| ())
                .map_err(|e| format!("the clipboard was cleared, and the text not set: {e}"))
        });
        if result.is_err() {
            let _ = unsafe { GlobalFree(Some(memory)) };
        }
        result
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSString;

    pub fn read_text() -> Result<Option<String>, String> {
        let board = NSPasteboard::generalPasteboard();
        Ok(board
            .stringForType(unsafe { NSPasteboardTypeString })
            .map(|s| s.to_string()))
    }

    pub fn write_text(text: &str, _owner: Option<usize>) -> Result<(), String> {
        let board = NSPasteboard::generalPasteboard();
        board.clearContents();
        if board.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString }) {
            Ok(())
        } else {
            Err("the pasteboard refused the text".into())
        }
    }
}

/// GTK's, on the main thread (the commands are not async): it waits for the clipboard's owner there.
#[cfg(target_os = "linux")]
mod imp {
    fn clipboard() -> gtk::Clipboard {
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD)
    }

    pub fn read_text() -> Result<Option<String>, String> {
        Ok(clipboard().wait_for_text().map(String::from))
    }

    pub fn write_text(text: &str, _owner: Option<usize>) -> Result<(), String> {
        clipboard().set_text(text);
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod imp {
    pub fn read_text() -> Result<Option<String>, String> {
        Err("no clipboard here".into())
    }

    pub fn write_text(_: &str, _: Option<usize>) -> Result<(), String> {
        Err("no clipboard here".into())
    }
}

/// How the system lets Termpaper read another program's clipboard without asking: macOS 15.4 and later's
/// `NSPasteboard.accessBehavior` for the general pasteboard (`default` and `ask` show the system's "Allow
/// Paste" alert at a read that is not a native paste; `alwaysAllow`, `alwaysDeny`). On Linux, the display's:
/// `wayland`, where the compositor gives the clipboard to the focused window alone (a run that takes no
/// focus can neither set it nor see another program's), or `x11`. Else `none` (no such check). The dev
/// harness reads it (app.clipboardAccess), on the main thread.
#[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
pub fn access() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPasteboard, NSPasteboardAccessBehavior};
        let board = NSPasteboard::generalPasteboard();
        let responds: bool =
            unsafe { objc2::msg_send![&board, respondsToSelector: objc2::sel!(accessBehavior)] };
        if !responds {
            return "none";
        }
        match board.accessBehavior() {
            NSPasteboardAccessBehavior::Default => "default",
            NSPasteboardAccessBehavior::Ask => "ask",
            NSPasteboardAccessBehavior::AlwaysAllow => "alwaysAllow",
            NSPasteboardAccessBehavior::AlwaysDeny => "alwaysDeny",
            _ => "unknown",
        }
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::glib::prelude::ObjectExt;
        match gtk::gdk::Display::default() {
            Some(d) if d.type_().name().contains("Wayland") => "wayland",
            Some(_) => "x11",
            None => "none",
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    "none"
}

/// macOS: a native paste into `window`'s page, where the page has put the keyboard (a pane's xterm textarea,
/// a text field): AppKit's `paste:` sent to its WKWebView (`NSApp.sendAction(paste:, to:, from:)`), which
/// pastes as Cmd+V does. The page then gets a paste event, which xterm turns into its paste (bracketed when
/// asked, then the pane's input), and a field takes as typed. A read by `clipboard_read_text` is no native
/// paste: where the system asks before an app reads another app's pasteboard (`access`), it would show its
/// "Allow Paste" alert; a native paste never asks. Elsewhere an error: the pane reads the clipboard itself.
#[tauri::command]
pub fn native_paste(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        window
            .with_webview(|webview| {
                use objc2::runtime::AnyObject;
                let Some(mtm) = objc2::MainThreadMarker::new() else {
                    return;
                };
                let view = unsafe { &*(webview.inner() as *const AnyObject) };
                let app = objc2_app_kit::NSApp(mtm);
                let sent = unsafe { app.sendAction_to_from(objc2::sel!(paste:), Some(view), None) };
                if !sent {
                    crate::applog::warn("native paste: the page's view took no paste:");
                }
            })
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Err("a native paste is the Mac's".into())
    }
}

/// The clipboard's text (None when it holds none). On the main thread (not async): GTK waits for the
/// clipboard's owner there, and AppKit's pasteboard is the main thread's.
#[tauri::command]
pub fn clipboard_read_text() -> Result<Option<String>, String> {
    read_text()
}

/// Makes `text` the clipboard's contents, `window` its owner. On the main thread (not async), as
/// `clipboard_read_text`.
#[tauri::command]
pub fn clipboard_write_text(window: tauri::WebviewWindow, text: String) -> Result<(), String> {
    #[cfg(windows)]
    let owner = window.hwnd().ok().map(|h| h.0 as usize);
    #[cfg(not(windows))]
    let owner = {
        let _ = window;
        None
    };
    write_text(&text, owner)
}

#[cfg(test)]
mod tests {
    /// The system's clipboard, written and read back: the user's own clipboard, so only when asked
    /// (`TERMPAPER_TEST_CLIPBOARD=1`); its text is put back after.
    #[test]
    fn text_written_reads_back() {
        if std::env::var_os("TERMPAPER_TEST_CLIPBOARD").is_none_or(|v| v != "1") {
            eprintln!("SKIPPED: TERMPAPER_TEST_CLIPBOARD=1 runs it (it uses the system clipboard)");
            return;
        }
        #[cfg(target_os = "linux")]
        if gtk::init().is_err() {
            eprintln!("SKIPPED: no display");
            return;
        }
        let before = super::read_text().unwrap();
        let text = "Termpaper clipboard test \u{e9}\u{4e2d}\u{1f600}\nsecond line";
        super::write_text(text, None).unwrap();
        let back = super::read_text().unwrap();
        if let Some(before) = before {
            super::write_text(&before, None).unwrap();
        }
        assert_eq!(back.as_deref(), Some(text));
    }
}
