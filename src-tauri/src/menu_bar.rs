//! macOS's menu bar over a window's top, while full screen mode hides the window's own bar
//! (src/full-screen.ts). In macOS's full screen the menu bar comes down at the screen's top (with the
//! window's title bar under it), and in a zoom that fills the screen with the menu bar set to hide itself it
//! comes down over the window: the page never hears the mouse up there, so the app watches for it and tells
//! the page (`EVENT`), whose bar then slides in under it.
//!
//! While a window's bar hides (`watch`, from `frame::set_bar_hidden`) a thread reads the pointer's place
//! every `TICK`; only while the pointer is in the band at the window's top (`near`), or the menu bar was down
//! at the last reading, does it list the window server's windows (CGWindowListCopyWindowInfo): the menu bar
//! is its window "Menubar", owned by "Window Server", which lies above the screen (or is off it) while hidden
//! and slides down to the screen's top. `read` says whether one is down over the window, and where its
//! bottom is against the page's top (full screen's title bar, a window of the app's own under it, too).
//! A menu bar always shown is above a zoomed window, not over it: that is not down.
//!
//! In macOS's full screen the bar is put in the title bar's own window while it hides (full_screen_bar.rs):
//! while it is there, its readings (the same `EVENT`) come from it, and this watch stands down for the window,
//! reading nothing; it serves the zoom, and full screen without that accessory.

use serde::Serialize;

/// The event to the window's page: a `Reading` (src/full-screen.ts `MENU_BAR_APP_EVENT`).
pub const EVENT: &str = "window-menu-bar";

/// How high the band at the window's top is in which the pointer has the menu bar watched (points): the
/// menu bar, and full screen's title bar and toolbar under it, are well within it.
const NEAR: f64 = 200.0;

/// How tall a window of the app's own may be and still be taken for full screen's title bar (points).
const TITLE_BAR_MAX: f64 = 150.0;

/// A rect in the screen's global coordinates (points, the main display's top left at 0, 0, y down), as
/// the window server lists them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn right(&self) -> f64 {
        self.x + self.width
    }
    fn bottom(&self) -> f64 {
        self.y + self.height
    }
    /// Whether `other` shares some of this rect's columns.
    fn across(&self, other: &Rect) -> bool {
        other.x < self.right() && other.right() > self.x
    }
}

/// One window as the window server lists it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Listed {
    pub owner: String,
    pub name: String,
    pub pid: i64,
    pub number: i64,
    pub alpha: f64,
    pub bounds: Rect,
}

impl Listed {
    /// The menu bar's window (one a display).
    pub fn is_menu_bar(&self) -> bool {
        self.owner == "Window Server" && self.name == "Menubar"
    }
}

/// The watched window, as AppKit has it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Window {
    /// Its window number (the window server's).
    pub number: i64,
    /// The app's process.
    pub pid: i64,
    /// How far below the window's frame top its content (the page) starts: its title bar (points); 0 in
    /// full screen, where the title bar is apart.
    pub content_offset: f64,
    /// The page's height (points).
    pub content_height: f64,
    /// In macOS's full screen.
    pub full_screen: bool,
}

/// What the page is told: whether the menu bar is down over the window's top, and how far below the page's
/// top its bottom is (with full screen's title bar), with the page's height to scale it by (points).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Reading {
    pub down: bool,
    pub top: f64,
    pub height: f64,
}

impl Reading {
    /// Whether the page must hear `next` after this.
    pub(crate) fn changed(&self, next: &Reading) -> bool {
        self.down != next.down || (next.down && (self.top - next.top).abs() >= 0.5)
    }
}

/// Whether `pointer` is in the band at the top of `frame` where the menu bar comes down.
pub fn near(pointer: (f64, f64), frame: &Rect) -> bool {
    let (x, y) = pointer;
    x >= frame.x && x < frame.right() && y < frame.y + NEAR && y >= frame.y - NEAR
}

/// Whether a menu bar in `listed` is down over `window`'s top (its frame is found in `listed` by its number),
/// and where its bottom is below the page's top: in full screen the title bar's that comes down under it
/// (a window of the app's own as wide as the window, at its top) is taken in.
pub fn read(listed: &[Listed], window: &Window) -> Reading {
    let up = Reading {
        down: false,
        top: 0.0,
        height: window.content_height,
    };
    let Some(frame) = listed
        .iter()
        .find(|w| w.number == window.number)
        .map(|w| w.bounds)
    else {
        return up;
    };
    let shown = |w: &&Listed| w.alpha > 0.0 && w.bounds.width > 0.0 && w.bounds.height > 0.0;
    let cover = listed
        .iter()
        .filter(shown)
        .filter(|w| w.is_menu_bar() && frame.across(&w.bounds))
        .map(|w| w.bounds.bottom())
        // Over the window: its bottom below the window's top (a menu bar always shown is above a zoomed one).
        .filter(|&bottom| bottom > frame.y + 0.5 && bottom - frame.y < frame.height)
        .fold(None, |most: Option<f64>, b| {
            Some(most.map_or(b, |m| m.max(b)))
        });
    let Some(mut bottom) = cover else {
        return up;
    };
    if window.full_screen {
        for w in listed.iter().filter(shown) {
            let title_bar = w.pid == window.pid
                && w.number != window.number
                && (w.bounds.x - frame.x).abs() <= 2.0
                && (w.bounds.width - frame.width).abs() <= 2.0
                && w.bounds.height <= TITLE_BAR_MAX
                && w.bounds.y <= bottom + 2.0
                && w.bounds.bottom() > bottom;
            if title_bar {
                bottom = w.bounds.bottom();
            }
        }
    }
    Reading {
        down: true,
        top: (bottom - (frame.y + window.content_offset)).max(0.0),
        height: window.content_height,
    }
}

/// Starts watching the menu bar over `window` (`on`, its bar hidden) or stops (macOS; nothing elsewhere).
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn watch(window: &tauri::WebviewWindow, on: bool) {
    #[cfg(target_os = "macos")]
    mac::watch(window, on);
}

/// For the dev harness (`window.menuBar`): what the menu bar is over `window` now, the menu bars found
/// across it, its frame, and whether it is watched (its bar hidden). Unsupported elsewhere than macOS.
#[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
pub fn describe(window: &tauri::WebviewWindow) -> serde_json::Value {
    #[cfg(target_os = "macos")]
    return mac::describe(window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        serde_json::json!({ "supported": false })
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Listed, Reading, Rect, Window};
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSPoint, NSRect, NSString};
    use std::collections::HashMap;
    use std::ffi::{c_void, CStr};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;
    use tauri::{Emitter, Manager};

    /// How often the pointer's place is read while a bar hides.
    const TICK: Duration = Duration::from_millis(80);
    /// How many ticks the window's frame is kept before it is read again (the pointer far from its top).
    const FRAME_TICKS: u32 = 12;

    type CFTypeRef = *const c_void;
    const ON_SCREEN_ONLY: u32 = 1 << 0;
    const INCLUDING_WINDOW: u32 = 1 << 3;
    const EXCLUDE_DESKTOP: u32 = 1 << 4;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFTypeRef;
        fn CGEventCreate(source: CFTypeRef) -> CFTypeRef;
        fn CGEventGetLocation(event: CFTypeRef) -> NSPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: CFTypeRef);
    }

    /// The watched windows, by label: each one's thread runs while its flag is set.
    static WATCHING: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

    fn watching() -> std::sync::MutexGuard<'static, Option<HashMap<String, Arc<AtomicBool>>>> {
        WATCHING.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn watch(window: &tauri::WebviewWindow, on: bool) {
        let label = window.label().to_string();
        let mut all = watching();
        let all = all.get_or_insert_with(HashMap::new);
        if !on {
            if let Some(flag) = all.remove(&label) {
                flag.store(false, Ordering::SeqCst);
            }
            return;
        }
        if all.contains_key(&label) {
            return;
        }
        let flag = Arc::new(AtomicBool::new(true));
        all.insert(label.clone(), flag.clone());
        let window = window.clone();
        let mine = label.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("menu-bar-{label}"))
            .spawn(move || {
                run(&window, &flag);
                // Ended on its own (the window gone, no window number): its entry goes too, so a
                // later `watch` of the label starts a watch again. Only its own entry: a newer watch's
                // flag stays.
                if let Some(all) = watching().as_mut() {
                    if all.get(&mine).is_some_and(|f| Arc::ptr_eq(f, &flag)) {
                        all.remove(&mine);
                    }
                }
            });
        if let Err(e) = spawned {
            all.remove(&label);
            crate::applog::warn(&format!("window {label}: the menu bar is not watched: {e}"));
        }
    }

    /// The watch: the pointer every TICK, the window server's windows while it is near the window's top or the
    /// menu bar is down; the page told each change.
    fn run(window: &tauri::WebviewWindow, flag: &AtomicBool) {
        let label = window.label().to_string();
        let Some(number) = on_main(window, window_number).flatten() else {
            crate::applog::warn(&format!(
                "window {label}: the menu bar is not watched: no window number"
            ));
            return;
        };
        let pid = i64::from(std::process::id());
        let mut last = Reading::default();
        let mut frame: Option<Rect> = None;
        let mut age = 0u32;
        while flag.load(Ordering::SeqCst) {
            std::thread::sleep(TICK);
            if !flag.load(Ordering::SeqCst) {
                break;
            }
            if window.app_handle().get_webview_window(&label).is_none() {
                break;
            }
            // The bar in full screen's title bar window: its readings are the accessory's (which says the
            // menu bar is up as it goes).
            if crate::full_screen_bar::attached(&label) {
                last = Reading::default();
                continue;
            }
            if frame.is_none() || age >= FRAME_TICKS {
                frame = frame_of(number);
                age = 0;
            } else {
                age += 1;
            }
            let Some(f) = frame else { continue };
            if !last.down && !super::near(pointer(), &f) {
                continue;
            }
            let Some(mut me) = on_main(window, layout).flatten() else {
                continue;
            };
            me.number = number;
            me.pid = pid;
            let listed = list();
            let reading = super::read(&listed, &me);
            if last.changed(&reading) {
                if reading.down != last.down {
                    let bars: Vec<Rect> = listed
                        .iter()
                        .filter(|w| w.is_menu_bar())
                        .map(|w| w.bounds)
                        .collect();
                    crate::applog::info(&format!(
                        "window {label}: macOS's menu bar {} over the window's top ({} pt below the page's top; window {:?}, full screen {}, menu bars {:?})",
                        if reading.down { "down" } else { "up" },
                        reading.top,
                        f,
                        me.full_screen,
                        bars
                    ));
                }
                if let Err(e) = window.emit_to(window.label(), super::EVENT, reading) {
                    crate::applog::warn(&format!(
                        "window {}: menu bar reading not sent: {e}",
                        window.label()
                    ));
                }
                last = reading;
            }
        }
    }

    /// `f` on the main thread with the window, its answer within a second.
    fn on_main<T: Send + 'static>(
        window: &tauri::WebviewWindow,
        f: fn(&tauri::WebviewWindow) -> T,
    ) -> Option<T> {
        let (tx, rx) = mpsc::channel();
        let w = window.clone();
        window
            .run_on_main_thread(move || {
                // The receiver gone (timed out): nobody waits for the answer.
                let _ = tx.send(f(&w));
            })
            .ok()?;
        rx.recv_timeout(Duration::from_secs(1)).ok()
    }

    fn ns_window(window: &tauri::WebviewWindow) -> Option<*mut AnyObject> {
        window
            .ns_window()
            .ok()
            .map(|w| w as *mut AnyObject)
            .filter(|w| !w.is_null())
    }

    fn window_number(window: &tauri::WebviewWindow) -> Option<i64> {
        let w = ns_window(window)?;
        // SAFETY: `w` is this window's live, non-null NSWindow, read on the main thread.
        let n: isize = unsafe { msg_send![w, windowNumber] };
        (n > 0).then_some(n as i64)
    }

    /// The window's title bar above its page, the page's height, and whether it is in full screen (main thread).
    fn layout(window: &tauri::WebviewWindow) -> Option<Window> {
        const FULL_SCREEN: usize = 1 << 14;
        let w = ns_window(window)?;
        // SAFETY: `w` is this window's live, non-null NSWindow, on the main thread; `view` is checked
        // non-null; every getter returns the type declared here.
        unsafe {
            let frame: NSRect = msg_send![w, frame];
            let view: *mut AnyObject = msg_send![w, contentView];
            if view.is_null() {
                return None;
            }
            let content: NSRect = msg_send![view, frame];
            let mask: usize = msg_send![w, styleMask];
            Some(Window {
                content_offset: (frame.size.height - content.size.height).max(0.0),
                content_height: content.size.height,
                full_screen: mask & FULL_SCREEN != 0,
                ..Window::default()
            })
        }
    }

    /// The pointer's place in global coordinates (points, y down).
    fn pointer() -> (f64, f64) {
        // SAFETY: CGEventCreate(NULL) returns an owned event or null (checked); it is released once.
        unsafe {
            let event = CGEventCreate(std::ptr::null());
            if event.is_null() {
                return (f64::NAN, f64::NAN);
            }
            let at = CGEventGetLocation(event);
            CFRelease(event);
            (at.x, at.y)
        }
    }

    /// The window `number`'s frame as the window server has it.
    fn frame_of(number: i64) -> Option<Rect> {
        let number = u32::try_from(number).ok()?;
        windows(INCLUDING_WINDOW, number)
            .into_iter()
            .find(|w| w.number == i64::from(number))
            .map(|w| w.bounds)
    }

    /// The windows on the screen, front to back.
    fn list() -> Vec<Listed> {
        windows(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0)
    }

    fn windows(option: u32, relative_to: u32) -> Vec<Listed> {
        // SAFETY: the array is owned (a Copy function), checked non-null and released once after the
        // last read; its elements are CFDictionary (toll-free NSDictionary), borrowed from it meanwhile.
        objc2::rc::autoreleasepool(|_| unsafe {
            let array = CGWindowListCopyWindowInfo(option, relative_to);
            if array.is_null() {
                return Vec::new();
            }
            // A CFArray of CFDictionary: NSArray and NSDictionary, toll-free.
            let a = array as *mut AnyObject;
            let count: usize = msg_send![a, count];
            let out = (0..count)
                .map(|i| {
                    let d: *mut AnyObject = msg_send![a, objectAtIndex: i];
                    let bounds = value(d, "kCGWindowBounds");
                    Listed {
                        owner: text(value(d, "kCGWindowOwnerName")),
                        name: text(value(d, "kCGWindowName")),
                        pid: number(value(d, "kCGWindowOwnerPID")) as i64,
                        number: number(value(d, "kCGWindowNumber")) as i64,
                        alpha: if value(d, "kCGWindowAlpha").is_null() {
                            1.0
                        } else {
                            number(value(d, "kCGWindowAlpha"))
                        },
                        bounds: Rect {
                            x: number(value(bounds, "X")),
                            y: number(value(bounds, "Y")),
                            width: number(value(bounds, "Width")),
                            height: number(value(bounds, "Height")),
                        },
                    }
                })
                .collect();
            CFRelease(array);
            out
        })
    }

    /// `dict`'s value for `key`, or null.
    ///
    /// # Safety
    /// `dict` is null or a live NSDictionary (or toll-free CFDictionary).
    unsafe fn value(dict: *mut AnyObject, key: &str) -> *mut AnyObject {
        if dict.is_null() {
            return std::ptr::null_mut();
        }
        let key = NSString::from_str(key);
        msg_send![dict, objectForKey: &*key]
    }

    /// `n`'s value as a double, 0 for null.
    ///
    /// # Safety
    /// `n` is null or a live object that answers `doubleValue` (an NSNumber).
    unsafe fn number(n: *mut AnyObject) -> f64 {
        if n.is_null() {
            return 0.0;
        }
        msg_send![n, doubleValue]
    }

    /// `s`'s text, empty for null or anything not a string.
    ///
    /// # Safety
    /// `s` is null or a live Objective-C object.
    unsafe fn text(s: *mut AnyObject) -> String {
        if s.is_null() {
            return String::new();
        }
        let is_string: objc2::runtime::Bool = msg_send![s, isKindOfClass: objc2::class!(NSString)];
        if !is_string.as_bool() {
            return String::new();
        }
        let utf8: *const std::ffi::c_char = msg_send![s, UTF8String];
        if utf8.is_null() {
            return String::new();
        }
        CStr::from_ptr(utf8).to_string_lossy().into_owned()
    }

    #[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
    pub fn describe(window: &tauri::WebviewWindow) -> serde_json::Value {
        let number = on_main(window, window_number).flatten();
        let me = on_main(window, layout).flatten();
        let frame = number.and_then(frame_of);
        let listed = list();
        let reading = match (number, me) {
            (Some(number), Some(mut me)) => {
                me.number = number;
                me.pid = i64::from(std::process::id());
                Some(super::read(&listed, &me))
            }
            _ => None,
        };
        let bars: Vec<Rect> = listed
            .iter()
            .filter(|w| w.is_menu_bar())
            .filter(|w| frame.is_some_and(|f| f.across(&w.bounds)))
            .map(|w| w.bounds)
            .collect();
        let watched = watching()
            .as_ref()
            .is_some_and(|all| all.contains_key(window.label()));
        serde_json::json!({
            "supported": true,
            "watching": watched,
            "frame": frame,
            "fullScreen": me.map(|m| m.full_screen),
            "menuBars": bars.len(),
            "menuBarRects": bars,
            "reading": reading,
            "accessory": crate::full_screen_bar::mac::describe(window),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PID: i64 = 500;
    const ME: i64 = 42;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn menu_bar(bounds: Rect) -> Listed {
        Listed {
            owner: "Window Server".into(),
            name: "Menubar".into(),
            pid: 1,
            number: 7,
            alpha: 1.0,
            bounds,
        }
    }

    fn mine(number: i64, bounds: Rect) -> Listed {
        Listed {
            owner: "termpaper".into(),
            name: String::new(),
            pid: PID,
            number,
            alpha: 1.0,
            bounds,
        }
    }

    /// A zoomed window: its title bar (28 pt) above its page.
    fn zoomed() -> Window {
        Window {
            number: ME,
            pid: PID,
            content_offset: 28.0,
            content_height: 1052.0,
            full_screen: false,
        }
    }

    fn full_screen() -> Window {
        Window {
            number: ME,
            pid: PID,
            content_offset: 0.0,
            content_height: 1080.0,
            full_screen: true,
        }
    }

    #[test]
    fn a_menu_bar_always_shown_is_above_a_zoomed_window_not_over_it() {
        let listed = [
            menu_bar(rect(0.0, 0.0, 1920.0, 30.0)),
            mine(ME, rect(0.0, 30.0, 1920.0, 1050.0)),
        ];
        assert!(!read(&listed, &zoomed()).down);
    }

    #[test]
    fn a_menu_bar_set_to_hide_comes_down_over_a_zoomed_window_its_bottom_against_the_page() {
        // The window fills the screen; the menu bar (37 pt, a notched display) is down over its title bar.
        let mut listed = vec![
            menu_bar(rect(0.0, 0.0, 1920.0, 37.0)),
            mine(ME, rect(0.0, 0.0, 1920.0, 1080.0)),
        ];
        let r = read(&listed, &zoomed());
        assert!(r.down);
        assert_eq!(r.top, 9.0);
        assert_eq!(r.height, 1052.0);
        // A menu bar no taller than the title bar: down, the bar at the page's top.
        listed[0].bounds.height = 24.0;
        let r = read(&listed, &zoomed());
        assert!(r.down);
        assert_eq!(r.top, 0.0);
    }

    #[test]
    fn a_hidden_menu_bar_above_the_screen_or_off_it_is_up_and_one_sliding_in_partly_down() {
        let window = mine(ME, rect(0.0, 0.0, 1920.0, 1080.0));
        let up = [menu_bar(rect(0.0, -37.0, 1920.0, 37.0)), window.clone()];
        assert!(!read(&up, &full_screen()).down);
        assert!(!read(std::slice::from_ref(&window), &full_screen()).down);
        let mut clear = menu_bar(rect(0.0, 0.0, 1920.0, 37.0));
        clear.alpha = 0.0;
        assert!(!read(&[clear, window.clone()], &full_screen()).down);
        let sliding = [menu_bar(rect(0.0, -17.0, 1920.0, 37.0)), window];
        let r = read(&sliding, &full_screen());
        assert!(r.down);
        assert_eq!(r.top, 20.0);
    }

    #[test]
    fn a_menu_bar_on_another_display_is_not_over_the_window() {
        let listed = [
            menu_bar(rect(1920.0, 0.0, 2560.0, 30.0)),
            mine(ME, rect(0.0, 0.0, 1920.0, 1080.0)),
        ];
        assert!(!read(&listed, &full_screen()).down);
        // The window on a display below the main one: the main one's menu bar is not over it.
        let listed = [
            menu_bar(rect(0.0, 0.0, 1920.0, 30.0)),
            mine(ME, rect(0.0, 1080.0, 1920.0, 1080.0)),
        ];
        assert!(!read(&listed, &full_screen()).down);
    }

    #[test]
    fn in_full_screen_the_title_bar_under_the_menu_bar_is_taken_in() {
        let listed = [
            menu_bar(rect(0.0, 0.0, 1920.0, 30.0)),
            mine(43, rect(0.0, 30.0, 1920.0, 28.0)),
            mine(ME, rect(0.0, 0.0, 1920.0, 1080.0)),
        ];
        assert_eq!(read(&listed, &full_screen()).top, 58.0);
        // Not in full screen, the app's other windows are not taken for its title bar.
        let mut zoomed = zoomed();
        zoomed.content_offset = 0.0;
        assert_eq!(read(&listed, &zoomed).top, 30.0);
        // Another of the app's windows at the top, not the window's width: not its title bar.
        let other = [
            menu_bar(rect(0.0, 0.0, 1920.0, 30.0)),
            mine(44, rect(100.0, 30.0, 800.0, 28.0)),
            mine(ME, rect(0.0, 0.0, 1920.0, 1080.0)),
        ];
        assert_eq!(read(&other, &full_screen()).top, 30.0);
    }

    #[test]
    fn the_window_not_listed_is_up() {
        let listed = [menu_bar(rect(0.0, 0.0, 1920.0, 30.0))];
        assert!(!read(&listed, &full_screen()).down);
    }

    #[test]
    fn only_the_band_at_the_window_top_has_the_menu_bar_watched() {
        let frame = rect(100.0, 0.0, 1000.0, 800.0);
        assert!(near((500.0, 0.0), &frame));
        assert!(near((500.0, 150.0), &frame));
        assert!(!near((500.0, 400.0), &frame));
        assert!(!near((50.0, 0.0), &frame));
        assert!(!near((f64::NAN, f64::NAN), &frame));
    }

    #[test]
    fn the_page_hears_a_change_down_or_up_or_of_the_bottom_while_down() {
        let up = Reading::default();
        let down = Reading {
            down: true,
            top: 30.0,
            height: 900.0,
        };
        assert!(up.changed(&down));
        assert!(down.changed(&up));
        assert!(!down.changed(&down));
        assert!(down.changed(&Reading { top: 31.0, ..down }));
        assert!(!up.changed(&Reading { top: 5.0, ..up }));
    }
}
