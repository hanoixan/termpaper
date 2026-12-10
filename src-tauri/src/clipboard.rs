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

    // SAFETY (every unsafe in this module): Win32 clipboard and global-memory calls. The clipboard
    // is only read or written while `Open` holds it; a block is only touched between GlobalLock and
    // GlobalUnlock, within GlobalSize; a block is freed only when SetClipboardData did not take it.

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
        // SAFETY: NSPasteboardTypeString is an immutable AppKit constant.
        Ok(board
            .stringForType(unsafe { NSPasteboardTypeString })
            .map(|s| s.to_string()))
    }

    pub fn write_text(text: &str, _owner: Option<usize>) -> Result<(), String> {
        let board = NSPasteboard::generalPasteboard();
        board.clearContents();
        // SAFETY: NSPasteboardTypeString is an immutable AppKit constant.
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
        // SAFETY: respondsToSelector: is NSObject's, returns BOOL, and takes a selector.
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
                // SAFETY: on macOS webview.inner() is the live WKWebView, an Objective-C object, for
                // the length of this callback on the main thread.
                let view = unsafe { &*(webview.inner() as *const AnyObject) };
                let app = objc2_app_kit::NSApp(mtm);
                // SAFETY: paste: is a standard responder action taking one sender argument.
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

/// A copy or paste key of Windows' and Linux's (src/keys/clipboard-keys.ts): copy is Ctrl+Shift+C or
/// Ctrl+Insert, paste Ctrl+Shift+V or Shift+Insert.
#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClipboardKey {
    Copy,
    Paste,
}

/// Which copy or paste key a press is, from its key (a letter, lower-case, or "insert") and its modifiers.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn key_of(key: &str, ctrl: bool, shift: bool, alt: bool) -> Option<ClipboardKey> {
    if alt {
        return None;
    }
    match key {
        "c" if ctrl && shift => Some(ClipboardKey::Copy),
        "v" if ctrl && shift => Some(ClipboardKey::Paste),
        "insert" if ctrl && !shift => Some(ClipboardKey::Copy),
        "insert" if shift && !ctrl => Some(ClipboardKey::Paste),
        _ => None,
    }
}

/// How long after the user's press a page's request still counts as that press's (the request's trip from
/// the page's frame to here takes milliseconds).
const PRESS_FRESH: std::time::Duration = std::time::Duration::from_millis(1500);

/// The last copy or paste key the user pressed in each window (by its label), and when: noted from the
/// engine's own key events for that window's view, which only the keyboard makes (never a page's script),
/// and taken by the one request it answers.
static PRESSES: std::sync::Mutex<
    Option<std::collections::HashMap<String, (ClipboardKey, std::time::Instant)>>,
> = std::sync::Mutex::new(None);

/// Notes the user's press of `key` in window `label`.
#[cfg_attr(not(any(windows, target_os = "linux", test)), allow(dead_code))]
fn note_press(label: &str, key: ClipboardKey) {
    if let Ok(mut presses) = PRESSES.lock() {
        presses
            .get_or_insert_with(Default::default)
            .insert(label.to_string(), (key, std::time::Instant::now()));
    }
}

/// Whether window `label` has a fresh press of `key` noted, taking it: one press answers one request.
fn take_press(label: &str, key: ClipboardKey) -> bool {
    let Ok(mut presses) = PRESSES.lock() else {
        return false;
    };
    let Some(presses) = presses.as_mut() else {
        return false;
    };
    match presses.get(label) {
        Some(&(pressed, at)) if pressed == key && at.elapsed() <= PRESS_FRESH => {
            presses.remove(label);
            true
        }
        Some(_) => {
            // Another key's, or stale: no request may use it later either.
            presses.remove(label);
            false
        }
        None => false,
    }
}

/// Linux: notes the user's own copy and paste key presses in window `label`'s view (GTK's key events, which
/// only the keyboard makes, and only for the focused view), ahead of WebKit's own handling (engine.rs). A key
/// held down notes its first press alone, not its repeats (GTK marks none: a press of the key still held is one).
#[cfg(target_os = "linux")]
pub fn watch_keys(webview: &webkit2gtk::WebView, label: String) {
    use gtk::prelude::WidgetExt;
    let held = std::rc::Rc::new(std::cell::Cell::new(None::<u16>));
    let released = held.clone();
    webview.connect_key_release_event(move |_, event| {
        if released.get() == Some(event.hardware_keycode()) {
            released.set(None);
        }
        gtk::glib::Propagation::Proceed
    });
    webview.connect_key_press_event(move |_, event| {
        let code = event.hardware_keycode();
        if held.replace(Some(code)) == Some(code) {
            return gtk::glib::Propagation::Proceed;
        }
        let state = event.state();
        let name = event
            .keyval()
            .to_lower()
            .name()
            .map(|n| n.to_lowercase())
            .unwrap_or_default();
        if let Some(key) = key_of(
            &name,
            state.contains(gtk::gdk::ModifierType::CONTROL_MASK),
            state.contains(gtk::gdk::ModifierType::SHIFT_MASK),
            state.contains(gtk::gdk::ModifierType::MOD1_MASK),
        ) {
            note_press(&label, key);
        }
        gtk::glib::Propagation::Proceed
    });
}

/// Windows: notes the user's own copy and paste key presses in window `label`'s web view, from WebView2's
/// AcceleratorKeyPressed: raised only for that view while it has the keyboard, for the keyboard's own keys
/// with Ctrl or Alt (never for a page's script), the page still getting the key (not handled here). A key held
/// down notes its first press alone, not its auto-repeats.
#[cfg(windows)]
pub fn watch_keys(platform: &tauri::webview::PlatformWebview, label: String) {
    use webview2_com::AcceleratorKeyPressedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        COREWEBVIEW2_PHYSICAL_KEY_STATUS,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    let warn_label = label.clone();
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
        // SAFETY (each unsafe in this handler): COM calls on the event's own live arguments, with
        // live out-pointers; GetKeyState has no preconditions.
        unsafe { args.KeyEventKind(&mut kind)? };
        if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
            return Ok(());
        }
        // A key held down notes its first press alone, not its repeats.
        let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
        unsafe { args.PhysicalKeyStatus(&mut status)? };
        if status.WasKeyDown.as_bool() {
            return Ok(());
        }
        let mut vk = 0u32;
        unsafe { args.VirtualKey(&mut vk)? };
        let name = match vk {
            0x43 => "c",
            0x56 => "v",
            0x2D => "insert",
            _ => return Ok(()),
        };
        // The modifiers as the key's own message had them (this thread's keyboard state).
        let down = |vk: u16| unsafe { GetKeyState(i32::from(vk)) } < 0;
        if let Some(key) = key_of(name, down(VK_CONTROL.0), down(VK_SHIFT.0), down(VK_MENU.0)) {
            note_press(&label, key);
        }
        Ok(())
    }));
    let mut token = 0i64;
    // SAFETY: called with the window's live controller; `token` is a live out-pointer.
    if let Err(e) = unsafe {
        platform
            .controller()
            .add_AcceleratorKeyPressed(&handler, &mut token)
    } {
        crate::applog::error(&format!(
            "window {warn_label}: a page's copy and paste keys cannot be told from a script's: {e}"
        ));
    }
}

/// Whether the user has just pressed `key` in `window` (src/page-clipboard.ts: a program's page asks
/// Termpaper to copy or paste for it, and gets that only for the user's own key press in its own window,
/// never at will): `window` has the keyboard, and the engine noted a press of `key` in its view within
/// PRESS_FRESH, which this takes, so one press answers one request. macOS: never (Cmd's keys are the Edit
/// menu's, which reach a page's field natively).
#[tauri::command]
pub fn clipboard_key_pressed(window: tauri::WebviewWindow, key: ClipboardKey) -> bool {
    if cfg!(target_os = "macos") || !window.is_focused().unwrap_or(false) {
        // Taken all the same: a press noted before the window lost the keyboard answers nothing later.
        take_press(window.label(), key);
        return false;
    }
    take_press(window.label(), key)
}

/// The terminal's own copy or paste key was used in `window` (a pane's, keys/clipboard-keys.ts): its press is
/// the pane's, and no page's request may take it.
#[tauri::command]
pub fn clipboard_key_taken(window: tauri::WebviewWindow) {
    if let Ok(mut presses) = PRESSES.lock() {
        if let Some(presses) = presses.as_mut() {
            presses.remove(window.label());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{key_of, ClipboardKey};

    /// A press answers one request, of its own key, in its own window, while fresh.
    #[test]
    fn a_press_answers_one_request_of_its_window() {
        super::note_press("a", ClipboardKey::Paste);
        assert!(!super::take_press("b", ClipboardKey::Paste));
        assert!(super::take_press("a", ClipboardKey::Paste));
        assert!(!super::take_press("a", ClipboardKey::Paste));
        super::note_press("a", ClipboardKey::Copy);
        assert!(!super::take_press("a", ClipboardKey::Paste));
        assert!(!super::take_press("a", ClipboardKey::Copy));
    }

    #[test]
    fn the_copy_and_paste_keys() {
        assert_eq!(key_of("c", true, true, false), Some(ClipboardKey::Copy));
        assert_eq!(key_of("v", true, true, false), Some(ClipboardKey::Paste));
        assert_eq!(
            key_of("insert", true, false, false),
            Some(ClipboardKey::Copy)
        );
        assert_eq!(
            key_of("insert", false, true, false),
            Some(ClipboardKey::Paste)
        );
        assert_eq!(key_of("v", true, false, false), None);
        assert_eq!(key_of("v", true, true, true), None);
        assert_eq!(key_of("insert", true, true, false), None);
        assert_eq!(key_of("x", true, true, false), None);
    }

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
