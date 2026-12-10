//! For the dev harness only: keys and mouse buttons given to a window's web view through the system's own
//! input path, below the page, with no window taking the desktop's focus (the harness's os.key and
//! os.mouse, dev_harness.rs). The page's synthetic events (bridge.ts pane.key) never reach the engine, so
//! what the engine does with a real key (its accelerators, zoom, its menus, a dead key, the text a key
//! types) is reached only from here.
//!
//! - Windows: the key and button messages are posted to the web view's own window (WebView2's
//!   Chrome_RenderWidgetHostHWND, in the browser's process), as the system would deliver them to it, with
//!   the modifiers in the keyboard state the browser's thread reads (its input queue is the window's,
//!   attached by the system since the web view's window is a child of Termpaper's). The browser's own loop
//!   translates them (TranslateMessage: WM_CHAR, a dead key's WM_DEADCHAR), under its thread's layout.
//! - Linux: GDK key and button events given to GTK's own dispatch (gtk_main_do_event) at the web view's
//!   window, as the display server's events come through it (tests/webkitgtk_keys.rs does the same).
//!   Nothing goes through the display server itself: under Wayland no client can send another, or itself,
//!   input, and X11's XTest moves the user's real pointer and keyboard focus.
//! - macOS: NSEvents given to the window (`sendEvent:`), and a key with Cmd first to the main menu's key
//!   equivalents, as NSApplication routes one; no app activation.

use serde_json::Value;

/// The modifiers held with a key or a mouse action, as the harness gives them (`ctrl`, `shift`, `alt`,
/// `meta`, `altGr`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Mods {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
    /// AltGr (Windows: right Alt with left Ctrl, as the system gives it).
    pub alt_gr: bool,
}

impl Mods {
    pub fn of(params: &Value) -> Mods {
        let on = |k: &str| params[k].as_bool().unwrap_or(false);
        Mods {
            ctrl: on("ctrl"),
            shift: on("shift"),
            alt: on("alt"),
            meta: on("meta"),
            alt_gr: on("altGr"),
        }
    }
}

/// A mouse action at a point of the window's page (CSS px).
#[derive(Clone, Debug, PartialEq)]
pub struct Mouse {
    pub x: f64,
    pub y: f64,
    /// 0 left, 1 middle, 2 right.
    pub button: u8,
    /// click, down, up, move, wheel, drag, double.
    pub action: String,
    /// Where a drag ends, or a move goes on to (Windows), CSS px.
    pub to: Option<(f64, f64)>,
    pub delta_y: f64,
    pub mods: Mods,
}

#[cfg(windows)]
pub use windows::{key, mouse};

#[cfg(target_os = "linux")]
#[path = "os_input_linux.rs"]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::{key, mouse};

#[cfg(target_os = "macos")]
#[path = "os_input_mac.rs"]
mod mac;
#[cfg(target_os = "macos")]
pub use mac::{key, mouse};

#[cfg(windows)]
mod windows {
    use super::{Mods, Mouse, Value};
    use serde_json::json;
    use std::time::Duration;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    type EnumProc = unsafe extern "system" fn(isize, isize) -> i32;

    #[link(name = "user32")]
    extern "system" {
        fn EnumChildWindows(parent: isize, f: EnumProc, data: isize) -> i32;
        fn GetClassNameW(hwnd: isize, name: *mut u16, len: i32) -> i32;
        fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
        fn GetKeyboardState(state: *mut u8) -> i32;
        fn SetKeyboardState(state: *const u8) -> i32;
        fn MapVirtualKeyW(code: u32, map: u32) -> u32;
        fn VkKeyScanW(ch: u16) -> i16;
        fn ClientToScreen(hwnd: isize, point: *mut Point) -> i32;
        fn ScreenToClient(hwnd: isize, point: *mut Point) -> i32;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: isize) -> i32;
        fn GetClientRect(hwnd: isize, rect: *mut Rect) -> i32;
        fn GetForegroundWindow() -> isize;
        fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
        fn GetGUIThreadInfo(thread: u32, info: *mut GuiThreadInfo) -> i32;
    }

    #[repr(C)]
    #[derive(Default)]
    struct GuiThreadInfo {
        size: u32,
        flags: u32,
        active: isize,
        focus: isize,
        capture: isize,
        menu_owner: isize,
        move_size: isize,
        caret: isize,
        caret_rect: Rect,
    }

    /// The window that has the mouse captured on `hwnd`'s thread (the browser's), its class: where the
    /// system sends a held button's moves even outside it, as a real drag's. None when none has.
    fn captured_by(hwnd: isize) -> Option<String> {
        // SAFETY: a null pid pointer is allowed; any hwnd is accepted (an invalid one yields 0).
        let thread = unsafe { GetWindowThreadProcessId(hwnd, std::ptr::null_mut()) };
        let mut info = GuiThreadInfo {
            size: std::mem::size_of::<GuiThreadInfo>() as u32,
            ..GuiThreadInfo::default()
        };
        // SAFETY: `info` is a live, repr(C) GUITHREADINFO with cbSize set.
        if unsafe { GetGUIThreadInfo(thread, &mut info) } == 0 || info.capture == 0 {
            return None;
        }
        let mut name = [0u16; 128];
        // SAFETY: the buffer and its length match; the call writes at most that many units.
        let n = unsafe { GetClassNameW(info.capture, name.as_mut_ptr(), name.len() as i32) };
        Some(String::from_utf16_lossy(&name[..n.max(0) as usize]))
    }

    const WM_KEYDOWN: u32 = 0x0100;
    const WM_KEYUP: u32 = 0x0101;
    const WM_SYSKEYDOWN: u32 = 0x0104;
    const WM_SYSKEYUP: u32 = 0x0105;
    const WM_MOUSEMOVE: u32 = 0x0200;
    const WM_LBUTTONDOWN: u32 = 0x0201;
    const WM_LBUTTONUP: u32 = 0x0202;
    const WM_LBUTTONDBLCLK: u32 = 0x0203;
    const WM_RBUTTONDOWN: u32 = 0x0204;
    const WM_RBUTTONUP: u32 = 0x0205;
    const WM_MBUTTONDOWN: u32 = 0x0207;
    const WM_MBUTTONUP: u32 = 0x0208;
    const WM_MOUSEWHEEL: u32 = 0x020A;
    const MK_LBUTTON: usize = 0x1;
    const MK_RBUTTON: usize = 0x2;
    const MK_SHIFT: usize = 0x4;
    const MK_CONTROL: usize = 0x8;
    const MK_MBUTTON: usize = 0x10;

    const VK_SHIFT: u8 = 0x10;
    const VK_CONTROL: u8 = 0x11;
    const VK_MENU: u8 = 0x12;
    const VK_LSHIFT: u8 = 0xA0;
    const VK_LCONTROL: u8 = 0xA2;
    const VK_LMENU: u8 = 0xA4;
    const VK_RMENU: u8 = 0xA5;
    const VK_LWIN: u8 = 0x5B;

    /// The web view's windows under `top`: class names and handles, deepest last.
    fn children(top: isize) -> Vec<(isize, String)> {
        unsafe extern "system" fn each(hwnd: isize, data: isize) -> i32 {
            // SAFETY: `data` is the `&mut found` that `children` passes, alive for the whole synchronous enumeration.
            let found = &mut *(data as *mut Vec<(isize, String)>);
            let mut name = [0u16; 128];
            let n = GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32);
            found.push((hwnd, String::from_utf16_lossy(&name[..n.max(0) as usize])));
            1
        }
        let mut found: Vec<(isize, String)> = Vec::new();
        // SAFETY: `each` matches EnumChildProc and `found` outlives the call (EnumChildWindows returns only when done).
        unsafe { EnumChildWindows(top, each, &mut found as *mut _ as isize) };
        found
    }

    /// The window the engine reads input from: the render widget's, else the deepest Chrome window.
    fn target(top: isize, class: Option<&str>) -> Result<(isize, String, Vec<String>), String> {
        let all = children(top);
        let names: Vec<String> = all.iter().map(|(_, c)| c.clone()).collect();
        let want = class.unwrap_or("Chrome_RenderWidgetHostHWND");
        // The web view's own: of those shown, the largest (a window may hold others, as a frame's or one
        // being made).
        let area = |h: isize| {
            let mut r = Rect::default();
            // SAFETY: `r` is a live repr(C) RECT; an invalid hwnd leaves it zeroed.
            unsafe { GetClientRect(h, &mut r) };
            i64::from(r.right - r.left) * i64::from(r.bottom - r.top)
        };
        all.iter()
            .filter(|(h, c)| c == want && unsafe { IsWindowVisible(*h) } != 0)
            .max_by_key(|(h, _)| area(*h))
            .or_else(|| all.iter().rev().find(|(_, c)| c == want))
            .map(|(h, c)| (*h, c.clone(), names.clone()))
            .ok_or_else(|| format!("no {want} under the window (its children: {names:?})"))
    }

    /// A key's virtual-key code and whether Shift (or Ctrl, Alt) is part of it on this layout.
    fn vk_of(key: &str) -> Result<(u8, Mods), String> {
        let named: &[(&str, u8)] = &[
            ("Enter", 0x0D),
            ("Escape", 0x1B),
            ("Tab", 0x09),
            ("Backspace", 0x08),
            (" ", 0x20),
            ("Space", 0x20),
            ("Insert", 0x2D),
            ("Delete", 0x2E),
            ("Home", 0x24),
            ("End", 0x23),
            ("PageUp", 0x21),
            ("PageDown", 0x22),
            ("ArrowLeft", 0x25),
            ("ArrowUp", 0x26),
            ("ArrowRight", 0x27),
            ("ArrowDown", 0x28),
            ("ContextMenu", 0x5D),
            ("NumpadAdd", 0x6B),
            ("NumpadSubtract", 0x6D),
            ("Numpad0", 0x60),
            ("Shift", VK_SHIFT),
            ("Control", VK_CONTROL),
            ("Alt", VK_MENU),
            // On a German layout: the dead acute (´, VK_OEM_6) and the dead circumflex (^, VK_OEM_5).
            ("DeadAcute", 0xDD),
            ("DeadCircumflex", 0xDC),
        ];
        if let Some((_, vk)) = named.iter().find(|(n, _)| *n == key) {
            return Ok((*vk, Mods::default()));
        }
        if let Some(n) = key.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()) {
            if (1..=24).contains(&n) {
                return Ok((0x6F + n, Mods::default()));
            }
        }
        let mut chars = key.chars();
        if let (Some(c), None) = (chars.next(), chars.next()) {
            let mut units = [0u16; 2];
            if c.encode_utf16(&mut units).len() == 1 {
                // SAFETY: a pure lookup on a UTF-16 unit.
                let scan = unsafe { VkKeyScanW(units[0]) };
                if scan != -1 {
                    let shifts = (scan >> 8) as u8;
                    return Ok((
                        (scan & 0xFF) as u8,
                        Mods {
                            shift: shifts & 1 != 0,
                            ctrl: shifts & 2 != 0,
                            alt: shifts & 4 != 0,
                            ..Mods::default()
                        },
                    ));
                }
            }
        }
        Err(format!("no key {key:?} on this keyboard layout"))
    }

    fn lparam(vk: u8, up: bool, extended: bool) -> isize {
        // SAFETY: a pure lookup on a key code.
        let scan = unsafe { MapVirtualKeyW(vk as u32, 0) } as isize;
        let mut l = 1 | (scan << 16);
        if extended {
            l |= 1 << 24;
        }
        if up {
            l |= (1 << 30) | (1 << 31);
        }
        l
    }

    fn extended(vk: u8) -> bool {
        matches!(
            vk,
            0x21..=0x28 | 0x2D | 0x2E | 0x5B | 0x5C | 0x5D | VK_RMENU
        )
    }

    /// The keyboard state the web view's thread reads, set with the modifiers held (Termpaper's main
    /// thread shares its input queue). Run on the main thread.
    fn hold(mods: Mods) -> [u8; 256] {
        let mut saved = [0u8; 256];
        // SAFETY: the buffer is the 256 bytes the call requires.
        unsafe { GetKeyboardState(saved.as_mut_ptr()) };
        let mut state = saved;
        for b in state.iter_mut() {
            *b &= !0x80;
        }
        let mut down = |vk: u8| state[vk as usize] |= 0x80;
        if mods.shift {
            down(VK_SHIFT);
            down(VK_LSHIFT);
        }
        if mods.ctrl || mods.alt_gr {
            down(VK_CONTROL);
            down(VK_LCONTROL);
        }
        if mods.alt {
            down(VK_MENU);
            down(VK_LMENU);
        }
        if mods.alt_gr {
            down(VK_MENU);
            down(VK_RMENU);
        }
        if mods.meta {
            down(VK_LWIN);
        }
        // SAFETY: the buffer is the 256 bytes the call reads.
        unsafe { SetKeyboardState(state.as_ptr()) };
        saved
    }

    fn on_main<T: Send + 'static>(
        window: &tauri::WebviewWindow,
        f: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .run_on_main_thread(move || {
                // The receiver gone (timed out): nobody waits for the answer.
                let _ = tx.send(f());
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "the main thread did not answer".to_string())
    }

    fn top(window: &tauri::WebviewWindow) -> Result<isize, String> {
        window
            .hwnd()
            .map(|h| h.0 as isize)
            .map_err(|e| e.to_string())
    }

    /// What a message takes to be handled by the browser's thread, between posts.
    const SETTLE: Duration = Duration::from_millis(40);

    /// Key `key` pressed and released (with its modifiers' own presses and releases around it, as a
    /// keyboard sends them) at the web view's window.
    pub fn key(window: &tauri::WebviewWindow, params: &Value) -> Result<Value, String> {
        let name = params["key"].as_str().ok_or("os.key needs a key")?;
        let (hwnd, class, names) = target(top(window)?, params["target"].as_str())?;
        let views = names.iter().filter(|n| **n == class).count();
        let (vk, own) = vk_of(name)?;
        let given = Mods::of(params);
        let mods = Mods {
            ctrl: given.ctrl || (own.ctrl && !own.alt),
            shift: given.shift || own.shift,
            alt: given.alt || (own.alt && !own.ctrl),
            meta: given.meta,
            alt_gr: given.alt_gr || (own.ctrl && own.alt),
        };
        let mut modifier_keys: Vec<u8> = Vec::new();
        if mods.ctrl || mods.alt_gr {
            modifier_keys.push(VK_CONTROL);
        }
        if mods.shift {
            modifier_keys.push(VK_SHIFT);
        }
        if mods.alt {
            modifier_keys.push(VK_MENU);
        }
        if mods.alt_gr {
            modifier_keys.push(VK_RMENU);
        }
        if mods.meta {
            modifier_keys.push(VK_LWIN);
        }
        // With Alt (and not AltGr), the system's messages are the SYSKEY ones.
        let sys = mods.alt && !mods.alt_gr;
        let (down_msg, up_msg) = if sys {
            (WM_SYSKEYDOWN, WM_SYSKEYUP)
        } else {
            (WM_KEYDOWN, WM_KEYUP)
        };
        let saved = on_main(window, move || hold(mods))?;
        let post = |msg: u32, vk: u8, up: bool| {
            let mut l = lparam(vk, up, extended(vk));
            if sys {
                l |= 1 << 29;
            }
            // SAFETY: posting a key message carries no pointers; a gone window only fails the call.
            unsafe { PostMessageW(hwnd, msg, vk as usize, l) };
            std::thread::sleep(SETTLE);
        };
        for m in &modifier_keys {
            post(down_msg, *m, false);
        }
        let repeat = params["repeat"].as_u64().unwrap_or(1).clamp(1, 50);
        for _ in 0..repeat {
            post(down_msg, vk, false);
        }
        if let Some(ms) = params["holdMs"].as_u64() {
            std::thread::sleep(Duration::from_millis(ms.min(5000)));
        }
        post(up_msg, vk, true);
        for m in modifier_keys.iter().rev() {
            post(up_msg, *m, true);
        }
        std::thread::sleep(SETTLE * 2);
        // SAFETY: `saved` is the 256-byte state `hold` read; given back on the thread it was read on.
        on_main(window, move || unsafe {
            SetKeyboardState(saved.as_ptr());
        })?;
        Ok(json!({ "key": name, "vk": vk, "target": class, "views": views, "posted": true }))
    }

    /// A mouse action at (x, y) of the page (CSS px) in the web view's window.
    pub fn mouse(
        window: &tauri::WebviewWindow,
        m: &Mouse,
        params: &Value,
    ) -> Result<Value, String> {
        if !matches!(
            m.action.as_str(),
            "move" | "down" | "up" | "click" | "double" | "drag" | "wheel"
        ) {
            return Err(format!(
                "action {}: click, double, down, up, move, drag or wheel",
                m.action
            ));
        }
        let top_hwnd = top(window)?;
        // A press makes the browser give its web view the keyboard focus (SetFocus), and the system then
        // activates the window it is in, taking the desktop's foreground where nothing holds it: the window
        // is kept from being activated meanwhile (WS_EX_NOACTIVATE), its style given back after.
        const GWL_EXSTYLE: i32 = -20;
        const WS_EX_NOACTIVATE: isize = 0x0800_0000;
        // SAFETY: reads a style word of this process's own window.
        let ex_style = unsafe { GetWindowLongPtrW(top_hwnd, GWL_EXSTYLE) };
        // SAFETY: sets a style word (no pointer value) on this process's own window.
        unsafe { SetWindowLongPtrW(top_hwnd, GWL_EXSTYLE, ex_style | WS_EX_NOACTIVATE) };
        let result = mouse_in(window, m, params, top_hwnd);
        // SAFETY: gives back the style word read above.
        unsafe { SetWindowLongPtrW(top_hwnd, GWL_EXSTYLE, ex_style) };
        let mut done = result?;
        // Whether the window has the desktop's foreground now (it must not, in a run that takes no focus).
        // SAFETY: takes no arguments.
        done["foreground"] = json!(unsafe { GetForegroundWindow() } == top_hwnd);
        Ok(done)
    }

    fn mouse_in(
        window: &tauri::WebviewWindow,
        m: &Mouse,
        params: &Value,
        top_hwnd: isize,
    ) -> Result<Value, String> {
        let (hwnd, class, names) = target(top_hwnd, params["target"].as_str())?;
        let views = names.iter().filter(|n| **n == class).count();
        let scale = window.scale_factor().unwrap_or(1.0);
        let at = |x: f64, y: f64| {
            // The page fills the window's client area: from its client point to the web view's.
            let mut p = Point {
                x: (x * scale).round() as i32,
                y: (y * scale).round() as i32,
            };
            // SAFETY: `p` is a live repr(C) POINT; both handles are windows of this process.
            unsafe {
                ClientToScreen(top_hwnd, &mut p);
                ScreenToClient(hwnd, &mut p);
            }
            p
        };
        let p = at(m.x, m.y);
        let lp = |p: Point| ((p.y as u16 as isize) << 16) | (p.x as u16 as isize);
        let mut keys = 0usize;
        if m.mods.shift {
            keys |= MK_SHIFT;
        }
        if m.mods.ctrl {
            keys |= MK_CONTROL;
        }
        let (down, up, held) = match m.button {
            1 => (WM_MBUTTONDOWN, WM_MBUTTONUP, MK_MBUTTON),
            2 => (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON),
            _ => (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON),
        };
        let mods = m.mods;
        // Checked before the modifiers are held, so a failure leaves the keyboard state untouched.
        if m.action == "drag" && m.to.is_none() {
            return Err("a drag needs `to`".into());
        }
        let saved = on_main(window, move || hold(mods))?;
        let post = |msg: u32, w: usize, l: isize| {
            // SAFETY: mouse messages carry coordinates and flags, no pointers.
            unsafe { PostMessageW(hwnd, msg, w, l) };
            std::thread::sleep(SETTLE);
        };
        // The modifiers pressed first and let go last, as a hand holds them round a click (the page hears
        // their keys too).
        let modifier_keys: Vec<u8> = [
            (mods.ctrl, VK_CONTROL),
            (mods.shift, VK_SHIFT),
            (mods.alt, VK_MENU),
        ]
        .into_iter()
        .filter(|(on, _)| *on)
        .map(|(_, vk)| vk)
        .collect();
        let key_msg = |vk: u8, up: bool| {
            let msg = match (mods.alt, up) {
                (true, false) => WM_SYSKEYDOWN,
                (true, true) => WM_SYSKEYUP,
                (false, false) => WM_KEYDOWN,
                (false, true) => WM_KEYUP,
            };
            // SAFETY: key messages carry codes and flags, no pointers.
            unsafe { PostMessageW(hwnd, msg, vk as usize, lparam(vk, up, false)) };
            std::thread::sleep(SETTLE);
        };
        for vk in &modifier_keys {
            key_msg(*vk, false);
        }
        let mut captured: Option<String> = None;
        post(WM_MOUSEMOVE, keys, lp(p));
        match m.action.as_str() {
            // With `to`, on along to it in `steps` moves, no button held: a pass of the mouse.
            "move" => {
                if let Some((tx, ty)) = m.to {
                    let steps = params["steps"].as_u64().unwrap_or(8).clamp(1, 100);
                    for i in 1..=steps {
                        let f = i as f64 / steps as f64;
                        let q = at(m.x + (tx - m.x) * f, m.y + (ty - m.y) * f);
                        post(WM_MOUSEMOVE, keys, lp(q));
                    }
                }
            }
            "down" => post(down, keys | held, lp(p)),
            "up" => post(up, keys, lp(p)),
            "click" => {
                post(down, keys | held, lp(p));
                post(up, keys, lp(p));
            }
            "double" => {
                post(down, keys | held, lp(p));
                post(up, keys, lp(p));
                post(
                    if m.button == 0 {
                        WM_LBUTTONDBLCLK
                    } else {
                        down
                    },
                    keys | held,
                    lp(p),
                );
                post(up, keys, lp(p));
            }
            "drag" => {
                let (tx, ty) = m.to.ok_or("a drag needs `to`")?;
                post(down, keys | held, lp(p));
                // Who holds the mouse once the button is down: a real drag's moves outside the window go
                // to that window (the system's capture), as the posted ones here go to the web view's.
                captured = captured_by(hwnd);
                let steps = params["steps"].as_u64().unwrap_or(8).clamp(1, 100);
                for i in 1..=steps {
                    let f = i as f64 / steps as f64;
                    let q = at(m.x + (tx - m.x) * f, m.y + (ty - m.y) * f);
                    post(WM_MOUSEMOVE, keys | held, lp(q));
                }
                // Rested there before the release (`holdMs`), as a hand stops over where it lets go: the
                // page hears a move there again after the rest.
                if let Some(ms) = params["holdMs"].as_u64() {
                    std::thread::sleep(Duration::from_millis(ms.min(5000)));
                    post(WM_MOUSEMOVE, keys | held, lp(at(tx, ty)));
                }
                post(up, keys, lp(at(tx, ty)));
            }
            "wheel" => {
                // The wheel's message carries screen coordinates; a notch is 120.
                let mut s = p;
                // SAFETY: `s` is a live repr(C) POINT.
                unsafe { ClientToScreen(hwnd, &mut s) };
                let delta = (-m.delta_y.signum() * 120.0) as i16;
                post(WM_MOUSEWHEEL, ((delta as u16 as usize) << 16) | keys, lp(s));
            }
            other => {
                // SAFETY: as below: the 256-byte state `hold` read, on its own thread.
                on_main(window, move || unsafe {
                    SetKeyboardState(saved.as_ptr());
                })?;
                return Err(format!(
                    "action {other}: click, double, down, up, move, drag or wheel"
                ));
            }
        }
        for vk in modifier_keys.iter().rev() {
            key_msg(*vk, true);
        }
        std::thread::sleep(SETTLE * 2);
        // SAFETY: `saved` is the 256-byte state `hold` read; given back on the thread it was read on.
        on_main(window, move || unsafe {
            SetKeyboardState(saved.as_ptr());
        })?;
        let mut pid = 0u32;
        // SAFETY: `pid` is a live u32 for the call to write.
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        let mut done = json!({ "target": class, "views": views, "x": p.x, "y": p.y, "pid": pid });
        if m.action == "drag" {
            done["captured"] = json!(captured);
        }
        Ok(done)
    }
}
