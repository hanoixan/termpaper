//! os_input.rs on macOS: NSEvents given to the web view's window as NSApplication routes the system's
//! (see there). A key with Cmd goes to the window's key equivalents, then the main menu's, then the window;
//! any other key to the window, which hands it to its first responder. No app activation.

use super::{Mods, Mouse};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::{NSPoint, NSString};
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;

const KEY_DOWN: usize = 10;
const KEY_UP: usize = 11;
const SHIFT: usize = 1 << 17;
const CONTROL: usize = 1 << 18;
const OPTION: usize = 1 << 19;
const COMMAND: usize = 1 << 20;

/// A key's virtual key code (Carbon's kVK_*), and its character unshifted and shifted, on a US layout.
fn key_of(key: &str) -> Result<(u16, String, String), String> {
    let special: &[(&str, u16, u32)] = &[
        ("Enter", 0x24, 0x0D),
        ("Tab", 0x30, 0x09),
        (" ", 0x31, 0x20),
        ("Space", 0x31, 0x20),
        ("Backspace", 0x33, 0x7F),
        ("Escape", 0x35, 0x1B),
        ("Delete", 0x75, 0xF728),
        ("Home", 0x73, 0xF729),
        ("End", 0x77, 0xF72B),
        ("PageUp", 0x74, 0xF72C),
        ("PageDown", 0x79, 0xF72D),
        ("ArrowLeft", 0x7B, 0xF702),
        ("ArrowRight", 0x7C, 0xF703),
        ("ArrowDown", 0x7D, 0xF701),
        ("ArrowUp", 0x7E, 0xF700),
        ("NumpadAdd", 0x45, 0x2B),
        ("NumpadSubtract", 0x4E, 0x2D),
        ("Numpad0", 0x52, 0x30),
        ("F1", 0x7A, 0xF704),
        ("F2", 0x78, 0xF705),
        ("F3", 0x63, 0xF706),
        ("F4", 0x76, 0xF707),
        ("F5", 0x60, 0xF708),
        ("F6", 0x61, 0xF709),
        ("F7", 0x62, 0xF70A),
        ("F8", 0x64, 0xF70B),
        ("F9", 0x65, 0xF70C),
        ("F10", 0x6D, 0xF70D),
        ("F11", 0x67, 0xF70E),
        ("F12", 0x6F, 0xF70F),
    ];
    if let Some((_, code, ch)) = special.iter().find(|(n, _, _)| *n == key) {
        let c = char::from_u32(*ch).unwrap_or(' ').to_string();
        return Ok((*code, c.clone(), c));
    }
    // kVK_ANSI_*: the key under each character, unshifted and shifted.
    let ansi: &[(u16, char, char)] = &[
        (0x00, 'a', 'A'),
        (0x0B, 'b', 'B'),
        (0x08, 'c', 'C'),
        (0x02, 'd', 'D'),
        (0x0E, 'e', 'E'),
        (0x03, 'f', 'F'),
        (0x05, 'g', 'G'),
        (0x04, 'h', 'H'),
        (0x22, 'i', 'I'),
        (0x26, 'j', 'J'),
        (0x28, 'k', 'K'),
        (0x25, 'l', 'L'),
        (0x2E, 'm', 'M'),
        (0x2D, 'n', 'N'),
        (0x1F, 'o', 'O'),
        (0x23, 'p', 'P'),
        (0x0C, 'q', 'Q'),
        (0x0F, 'r', 'R'),
        (0x01, 's', 'S'),
        (0x11, 't', 'T'),
        (0x20, 'u', 'U'),
        (0x09, 'v', 'V'),
        (0x0D, 'w', 'W'),
        (0x07, 'x', 'X'),
        (0x10, 'y', 'Y'),
        (0x06, 'z', 'Z'),
        (0x1D, '0', ')'),
        (0x12, '1', '!'),
        (0x13, '2', '@'),
        (0x14, '3', '#'),
        (0x15, '4', '$'),
        (0x17, '5', '%'),
        (0x16, '6', '^'),
        (0x1A, '7', '&'),
        (0x1C, '8', '*'),
        (0x19, '9', '('),
        (0x18, '=', '+'),
        (0x1B, '-', '_'),
        (0x21, '[', '{'),
        (0x1E, ']', '}'),
        (0x2A, '\\', '|'),
        (0x29, ';', ':'),
        (0x27, '\'', '"'),
        (0x2B, ',', '<'),
        (0x2F, '.', '>'),
        (0x2C, '/', '?'),
        (0x32, '`', '~'),
    ];
    let mut chars = key.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        if let Some((code, lower, upper)) = ansi.iter().find(|(_, l, u)| *l == c || *u == c) {
            return Ok((*code, lower.to_string(), upper.to_string()));
        }
    }
    Err(format!("no key {key:?}"))
}

fn flags_of(m: Mods) -> usize {
    let mut f = 0;
    if m.shift {
        f |= SHIFT;
    }
    if m.ctrl {
        f |= CONTROL;
    }
    if m.alt {
        f |= OPTION;
    }
    if m.meta {
        f |= COMMAND;
    }
    f
}

/// `f` with the window's web view (a WKWebView) on the main thread; then a moment for what it set off.
fn on_view(
    window: &tauri::WebviewWindow,
    f: impl FnOnce(*mut AnyObject) -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |wv| {
            // The receiver gone (timed out): nobody waits for the answer.
            let _ = tx.send(f(wv.inner() as *mut AnyObject));
        })
        .map_err(|e| e.to_string())?;
    let out = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the main thread did not answer".to_string())?;
    std::thread::sleep(Duration::from_millis(40));
    out
}

/// Key `key` pressed and released.
pub fn key(window: &tauri::WebviewWindow, params: &Value) -> Result<Value, String> {
    let name = params["key"]
        .as_str()
        .ok_or("os.key needs a key")?
        .to_string();
    let mut mods = Mods::of(params);
    let (code, lower, upper) = key_of(&name)?;
    if name.chars().count() == 1 && name == upper && name != lower {
        mods.shift = true;
    }
    let flags = flags_of(mods);
    // What the key types: with Shift its shifted character; with Ctrl a control character for a letter.
    let typed = if mods.shift {
        upper.clone()
    } else {
        lower.clone()
    };
    let chars = if mods.ctrl && lower.len() == 1 && lower.as_bytes()[0].is_ascii_lowercase() {
        ((lower.as_bytes()[0] - b'a' + 1) as char).to_string()
    } else {
        typed
    };
    let ignoring = if mods.shift { upper } else { lower };
    let repeat = params["repeat"].as_u64().unwrap_or(1).clamp(1, 50);
    let mut route = String::new();
    for (i, ty) in std::iter::repeat_n(KEY_DOWN, repeat as usize)
        .chain(std::iter::once(KEY_UP))
        .enumerate()
    {
        let (chars, ignoring) = (chars.clone(), ignoring.clone());
        let is_repeat = ty == KEY_DOWN && i > 0;
        // SAFETY: `view` is the live WKWebView `on_view` hands over on the main thread; every message
        // sent is a public AppKit one with the argument types its selector declares, and `win` is
        // checked non-null before use.
        let took = on_view(window, move |view| unsafe {
            let win: *mut AnyObject = msg_send![view, window];
            if win.is_null() {
                return Err("the web view has no window".into());
            }
            let number: isize = msg_send![win, windowNumber];
            let chars = NSString::from_str(&chars);
            let ignoring = NSString::from_str(&ignoring);
            let event: *mut AnyObject = msg_send![class!(NSEvent),
                keyEventWithType: ty,
                location: NSPoint::new(0.0, 0.0),
                modifierFlags: flags,
                timestamp: 0.0f64,
                windowNumber: number,
                context: std::ptr::null_mut::<AnyObject>(),
                characters: &*chars,
                charactersIgnoringModifiers: &*ignoring,
                isARepeat: Bool::new(is_repeat),
                keyCode: code];
            if event.is_null() {
                return Err("NSEvent made no key event".into());
            }
            // As NSApplication routes a key down with Cmd: the window's key equivalents, then the menu's.
            if ty == KEY_DOWN && flags & COMMAND != 0 {
                let taken: Bool = msg_send![win, performKeyEquivalent: event];
                if taken.as_bool() {
                    return Ok(json!("window key equivalent"));
                }
                let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let menu: *mut AnyObject = msg_send![app, mainMenu];
                if !menu.is_null() {
                    let taken: Bool = msg_send![menu, performKeyEquivalent: event];
                    if taken.as_bool() {
                        return Ok(json!("menu"));
                    }
                }
            }
            let _: () = msg_send![win, sendEvent: event];
            Ok(json!("window"))
        })?;
        if ty == KEY_DOWN && i == 0 {
            route = took.as_str().unwrap_or_default().to_string();
        }
    }
    Ok(json!({ "key": name, "keyCode": code, "target": route }))
}

/// A mouse action at (x, y) of the page (CSS px: the web view's points, at the page's zoom 1).
pub fn mouse(window: &tauri::WebviewWindow, m: &Mouse, _params: &Value) -> Result<Value, String> {
    // NSEventType: left 1/2, right 3/4, other 25/26; moved 5; dragged 6, 7, 27.
    let (down, up, dragged) = match m.button {
        1 => (25usize, 26usize, 27usize),
        2 => (3, 4, 7),
        _ => (1, 2, 6),
    };
    let flags = flags_of(m.mods);
    let (x, y) = (m.x, m.y);
    let mut events: Vec<(usize, f64, f64, isize)> = vec![(5, x, y, 0)];
    match m.action.as_str() {
        "move" => {}
        "down" => events.push((down, x, y, 1)),
        "up" => events.push((up, x, y, 1)),
        "click" => {
            events.push((down, x, y, 1));
            events.push((up, x, y, 1));
        }
        "double" => {
            events.push((down, x, y, 1));
            events.push((up, x, y, 1));
            events.push((down, x, y, 2));
            events.push((up, x, y, 2));
        }
        "drag" => {
            let (tx, ty) = m.to.ok_or("a drag needs `to`")?;
            events.push((down, x, y, 1));
            for i in 1..=8 {
                let f = f64::from(i) / 8.0;
                events.push((dragged, x + (tx - x) * f, y + (ty - y) * f, 1));
            }
            events.push((up, tx, ty, 1));
        }
        other => {
            return Err(format!(
                "action {other}: click, double, down, up, move or drag here (no wheel on macOS)"
            ))
        }
    }
    for (ty, ex, ey, clicks) in events {
        // SAFETY: as in `key`: the live WKWebView on the main thread, public AppKit messages with their
        // declared argument types, `win` and `event` checked non-null.
        on_view(window, move |view| unsafe {
            let win: *mut AnyObject = msg_send![view, window];
            if win.is_null() {
                return Err("the web view has no window".into());
            }
            let number: isize = msg_send![win, windowNumber];
            // The page's point, in the window's base coordinates (the view converts its flipped ones).
            let at: NSPoint = msg_send![view, convertPoint: NSPoint::new(ex, ey), toView: std::ptr::null_mut::<AnyObject>()];
            let event: *mut AnyObject = msg_send![class!(NSEvent),
                mouseEventWithType: ty,
                location: at,
                modifierFlags: flags,
                timestamp: 0.0f64,
                windowNumber: number,
                context: std::ptr::null_mut::<AnyObject>(),
                eventNumber: 0isize,
                clickCount: clicks,
                pressure: if ty == 5 { 0.0f32 } else { 1.0f32 }];
            if event.is_null() {
                return Err("NSEvent made no mouse event".into());
            }
            let _: () = msg_send![win, sendEvent: event];
            Ok(Value::Null)
        })?;
    }
    Ok(json!({ "target": "NSWindow sendEvent", "x": x, "y": y }))
}
