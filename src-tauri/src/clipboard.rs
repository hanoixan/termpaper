//! The system clipboard's text, read and written by Termpaper itself (src/clipboard.ts): never through
//! the web engine's clipboard API, whose read asks the user for a permission in the engine's own prompt
//! (WebView2's "clipboard" dialog, WKWebView's Paste callout), which is no part of Termpaper
//! (reference/designs/no-browser-surface.md). Windows: the Win32 clipboard (CF_UNICODETEXT). macOS: the
//! general NSPasteboard. Linux: GTK's CLIPBOARD selection (the primary selection is lib.rs's
//! `primary_selection_*`). The commands are the app's (contract.json): the programs' pages, sandboxed
//! frames with `connect-src 'none'` and an opaque origin, reach no command.

/// The clipboard's text, or None when it holds none.
pub fn read_text() -> Result<Option<String>, String> {
    imp::read_text()
}

/// Makes `text` the clipboard's contents.
pub fn write_text(text: &str) -> Result<(), String> {
    imp::write_text(text)
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
        OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };

    /// CF_UNICODETEXT: UTF-16, ending in a NUL.
    const CF_UNICODETEXT: u32 = 13;
    /// Another program may hold the clipboard open for a moment: tries this many times, 10 ms apart.
    const OPEN_TRIES: u32 = 20;

    /// The clipboard, open until it is dropped.
    struct Open;

    impl Open {
        fn new() -> Result<Self, String> {
            let mut last = None;
            for _ in 0..OPEN_TRIES {
                match unsafe { OpenClipboard(None) } {
                    Ok(()) => return Ok(Open),
                    Err(e) => last = Some(e),
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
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
        let _open = Open::new()?;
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
        let wide = unsafe { std::slice::from_raw_parts(data, units) };
        let len = wide.iter().position(|&u| u == 0).unwrap_or(units);
        let text = String::from_utf16_lossy(&wide[..len]);
        let _ = unsafe { GlobalUnlock(memory) };
        Ok(Some(text))
    }

    pub fn write_text(text: &str) -> Result<(), String> {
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
        let open = Open::new();
        let result = open.and_then(|_open| {
            unsafe { EmptyClipboard() }.map_err(|e| e.to_string())?;
            // The system owns the block once it is set.
            unsafe { SetClipboardData(CF_UNICODETEXT, Some(HANDLE(memory.0))) }
                .map(|_| ())
                .map_err(|e| e.to_string())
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

    pub fn write_text(text: &str) -> Result<(), String> {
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

    pub fn write_text(text: &str) -> Result<(), String> {
        clipboard().set_text(text);
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod imp {
    pub fn read_text() -> Result<Option<String>, String> {
        Err("no clipboard here".into())
    }

    pub fn write_text(_: &str) -> Result<(), String> {
        Err("no clipboard here".into())
    }
}

/// The clipboard's text (None when it holds none). On the main thread (not async): GTK waits for the
/// clipboard's owner there, and AppKit's pasteboard is the main thread's.
#[tauri::command]
pub fn clipboard_read_text() -> Result<Option<String>, String> {
    read_text()
}

/// Makes `text` the clipboard's contents. On the main thread (not async), as `clipboard_read_text`.
#[tauri::command]
pub fn clipboard_write_text(text: String) -> Result<(), String> {
    write_text(&text)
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
        super::write_text(text).unwrap();
        let back = super::read_text().unwrap();
        if let Some(before) = before {
            super::write_text(&before).unwrap();
        }
        assert_eq!(back.as_deref(), Some(text));
    }
}
