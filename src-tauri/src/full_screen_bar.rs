//! The bar in macOS's full screen title bar window (src/full-screen.ts), while full screen mode hides it.
//!
//! In macOS's full screen the menu bar and the window's title bar come down at the screen's top in a window
//! of AppKit's own (the full screen toolbar window), and go up again as soon as the pointer leaves it. So
//! while a window is in macOS's full screen and its bar hides (`bar_hidden`, from `frame::set_bar_hidden`), an
//! accessory of the title bar (`NSTitlebarAccessoryViewController`, at its bottom) is attached: a transparent
//! view as high as the bar (the catcher) that is part of that window, so macOS keeps everything down while the
//! pointer is on it. The page draws its bar where the catcher is, and the catcher hands every mouse event it
//! gets (moves, presses, drags, the wheel) on to the page's web view at the same screen point, so the bar
//! under it works as anywhere else. The toolbar window's own backgrounds are hidden meanwhile, and the window's
//! title bar made transparent with its title hidden and its content view full size (its look before put back
//! at the detach), so the page shows through.
//!
//! The page is told the accessory is there (`EVENT`), and while it is, readings of the bar's place come from
//! the accessory, on menu_bar.rs's event (`menu_bar::EVENT`, whose watcher stands down for the window
//! meanwhile): `down` while the catcher shows with the title row above it on the screen (right after the
//! entry macOS leaves its toolbar window there unrevealed, the title row scrolled above the screen's top and
//! only the catcher left: not down), `top` its top against the page's. A timer in the run loop's
//! common modes reads it, so it keeps reading while a native menu (popup_menu.rs) is open: every display frame
//! while the toolbar window moves, four times a second otherwise.
//!
//! macOS only; the state's rules (`apply`) and the readings' sums are plain functions, tested everywhere.

use crate::menu_bar::{Reading, Rect};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// The event to the window's page: `{ attached }` (src/full-screen.ts `BAR_ACCESSORY_APP_EVENT`).
pub const EVENT: &str = "window-bar-accessory";

/// One window's state, by its label.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct State {
    /// Its bar hides (full screen mode).
    pub hidden: bool,
    /// It is in macOS's full screen.
    pub full_screen: bool,
    /// The accessory is attached.
    pub attached: bool,
}

static STATES: LazyLock<Mutex<HashMap<String, State>>> = LazyLock::new(Mutex::default);

/// Each window's NSWindow (its address), by label: filled as its state is made (`mac::on_main`, from a command),
/// read by full screen's notifications, which must not ask Tauri for a window (`mac::install`).
static NS_WINDOWS: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(Mutex::default);

/// The tab strip's height each window's page asked for (CSS px, `frame::set_strip_height`).
static STRIPS: LazyLock<Mutex<HashMap<String, f64>>> = LazyLock::new(Mutex::default);

fn states() -> std::sync::MutexGuard<'static, HashMap<String, State>> {
    STATES.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the accessory belongs on a window: its bar hides and it is in macOS's full screen.
fn should_attach(hidden: bool, full_screen: bool) -> bool {
    hidden && full_screen
}

/// `label`'s state with what changed (`None`: as it was): the accessory's new attached value when that
/// changed, else `None`.
fn apply(
    state: &mut HashMap<String, State>,
    label: &str,
    hidden: Option<bool>,
    full: Option<bool>,
) -> Option<bool> {
    let s = state.entry(label.to_string()).or_default();
    if let Some(hidden) = hidden {
        s.hidden = hidden;
    }
    if let Some(full) = full {
        s.full_screen = full;
    }
    let attach = should_attach(s.hidden, s.full_screen);
    (attach != s.attached).then(|| {
        s.attached = attach;
        attach
    })
}

/// The page's reading from the accessory: its top and the page's (points, y down, the same origin), how much
/// of it shows, and the page's height.
fn reading(acc_top: f64, acc_visible_height: f64, page_top: f64, page_height: f64) -> Reading {
    let down = acc_visible_height > 0.5;
    Reading {
        down,
        top: if down { acc_top - page_top } else { 0.0 },
        height: page_height,
    }
}

/// Whether full screen's title row is wholly above the screen's top: its close button (`close`, AppKit's
/// coordinates, y up) has its bottom at or above the top of `screen`. Unknown (`None`) is not above.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn title_row_above_screen(close: Option<Rect>, screen: &Rect) -> bool {
    close.is_some_and(|c| c.y >= screen.y + screen.height)
}

/// A point on the screen as AppKit has it (points, y up from the main display's bottom) in the page whose
/// frame on the screen is `page` (the same coordinates): from its top left, y down.
fn to_page(screen: (f64, f64), page: Rect) -> (f64, f64) {
    (screen.0 - page.x, page.y + page.height - screen.1)
}

/// The window's bar hides (`hidden`) or is back (`frame::set_bar_hidden`).
pub fn bar_hidden(window: &tauri::WebviewWindow, hidden: bool) {
    #[cfg(target_os = "macos")]
    mac::changed(window, Some(hidden), None);
    #[cfg(not(target_os = "macos"))]
    let _ = (window, hidden);
}

/// The window entered macOS's full screen (`on`) or is leaving it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn full_screen(window: &tauri::WebviewWindow, on: bool) {
    #[cfg(target_os = "macos")]
    mac::changed(window, None, Some(on));
    #[cfg(not(target_os = "macos"))]
    let _ = (window, on);
}

/// Whether the window `label` has the accessory now (menu_bar.rs stands down meanwhile).
pub fn attached(label: &str) -> bool {
    states().get(label).is_some_and(|s| s.attached)
}

/// The tab strip's height the window's page asked for (CSS px): the catcher is as high, made so at once
/// when it is attached (and an attach that failed is tried again).
pub fn strip_height(window: &tauri::WebviewWindow, height: f64) {
    if height.is_finite() && height > 0.0 {
        STRIPS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(window.label().to_string(), height);
        #[cfg(target_os = "macos")]
        mac::strip_changed(window);
    }
}

/// Whether the window `label`'s accessory belongs on it and is not attached (an attach that failed).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn wanted_unattached(label: &str) -> bool {
    states()
        .get(label)
        .is_some_and(|s| should_attach(s.hidden, s.full_screen) && !s.attached)
}

/// Whether `pointer` is one of `recorded` (a view or a layer `clear` already took).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn recorded<T>(recorded: impl IntoIterator<Item = *const T>, pointer: *const T) -> bool {
    recorded.into_iter().any(|p| std::ptr::eq(p, pointer))
}

/// The window `label`'s NSWindow is at `address` (0: none).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn remember_ns_window(label: &str, address: usize) {
    if address != 0 {
        NS_WINDOWS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(label.to_string(), address);
    }
}

/// The label of the window whose NSWindow is at `address`, if one is remembered.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn label_of_ns_window(address: usize) -> Option<String> {
    NS_WINDOWS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find(|(_, a)| **a == address)
        .map(|(label, _)| label.clone())
}

/// The window's notifications of full screen, heard for every window (macOS; nothing elsewhere).
pub fn install(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    mac::install(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// The window `label` is gone.
pub fn forget(label: &str) {
    states().remove(label);
    NS_WINDOWS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
    STRIPS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
    #[cfg(target_os = "macos")]
    mac::forget(label);
}

#[cfg(target_os = "macos")]
pub mod mac {
    //! # Safety
    //!
    //! Every `unsafe fn` here, and every `msg_send!` group, holds to the same invariants: it runs on the
    //! main thread (AppKit's views and windows are main-thread only; the callers are `run_on_main_thread`
    //! closures, the timer in the main run loop, AppKit's own calls into the catcher and the main queue's
    //! notifications); each receiver is a live object (a `Retained` held for the call, or a pointer AppKit
    //! just returned and checked for null); and each selector is one the receiver's class has in the macOS
    //! 26 SDK (optional ones are checked with `respondsToSelector:` first), with the argument and return
    //! types its declaration gives.
    use super::{Reading, Rect};
    use block2::RcBlock;
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel, Encoding, RefEncode};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::{mpsc, Once, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{Emitter, Manager};

    /// The timer's interval while the toolbar window moves (a display frame), and otherwise.
    const FAST: f64 = 1.0 / 60.0;
    const SLOW: f64 = 0.25;
    /// How long after the toolbar window last moved the timer stays fast.
    const MOVING: Duration = Duration::from_millis(500);
    /// How long after the first `down` since the attach what the toolbar window looks like is logged again
    /// (its slide settled).
    const SETTLED: Duration = Duration::from_secs(1);
    /// An attach that failed (no web view yet, say) is tried again this often, this many times.
    const RETRY: Duration = Duration::from_millis(250);
    const RETRIES: u32 = 8;

    /// The class names of the toolbar window's own backgrounds, hidden while the accessory is there (the
    /// title bar's background and decoration, the scroll pocket's backdrop, glass and effect views).
    const BACKGROUNDS: [&str; 7] = [
        "Background",
        "Effect",
        "Glass",
        "Backdrop",
        "Decoration",
        "Separator",
        "Material",
    ];

    // NSEvent's types (NSEventType).
    const LEFT_DOWN: usize = 1;
    const LEFT_UP: usize = 2;
    const RIGHT_DOWN: usize = 3;
    const RIGHT_UP: usize = 4;
    const MOVED: usize = 5;
    const LEFT_DRAGGED: usize = 6;
    const RIGHT_DRAGGED: usize = 7;
    const ENTERED: usize = 8;
    const EXITED: usize = 9;
    const OTHER_DOWN: usize = 25;
    const OTHER_UP: usize = 26;
    const OTHER_DRAGGED: usize = 27;

    /// CGColorRef and CGEventRef, as AppKit's methods take and give them.
    #[repr(C)]
    pub struct CGColor {
        _private: [u8; 0],
    }
    // SAFETY: a pointer to the opaque CGColor struct, as CoreGraphics' headers encode CGColorRef.
    unsafe impl RefEncode for CGColor {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGColor", &[]));
    }
    #[repr(C)]
    pub struct CGEvent {
        _private: [u8; 0],
    }
    // SAFETY: a pointer to the opaque __CGEvent struct, as CoreGraphics' headers encode CGEventRef.
    unsafe impl RefEncode for CGEvent {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("__CGEvent", &[]));
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreateCopy(event: *const CGEvent) -> *mut CGEvent;
        fn CGEventSetIntegerValueField(event: *mut CGEvent, field: u32, value: i64);
        fn CGColorGetAlpha(color: *const CGColor) -> f64;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRetain(cf: *const c_void) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }
    #[link(name = "Foundation", kind = "framework")]
    extern "C" {
        static NSRunLoopCommonModes: &'static NSString;
    }
    /// kCGMouseEventWindowUnderMousePointer and ...ThatCanHandleThisEvent.
    const WINDOW_UNDER_POINTER: u32 = 91;
    const WINDOW_UNDER_POINTER_HANDLING: u32 = 92;

    /// The toolbar window as it was before its backgrounds were cleared.
    struct SavedWindow {
        window: Retained<AnyObject>,
        opaque: bool,
        background: Option<Retained<AnyObject>>,
        separator: isize,
    }

    /// The window's title bar look before the accessory was attached: while it is, the title bar is
    /// transparent, its title hidden and its separator gone (as in the spike's window), so AppKit paints no
    /// title bar material over the accessory in the full screen toolbar window; and its content view is full
    /// size (`full_size`: whether it was already).
    struct TitlebarLook {
        transparent: bool,
        visibility: isize,
        separator: isize,
        full_size: bool,
    }

    /// NSWindowTitleHidden and NSTitlebarSeparatorStyleNone.
    const TITLE_HIDDEN: isize = 1;
    const SEPARATOR_NONE: isize = 1;
    /// NSWindowStyleMaskFullSizeContentView.
    pub(crate) const FULL_SIZE_CONTENT_VIEW: usize = 1 << 15;

    /// Makes `w`'s title bar transparent, its title hidden and its separator gone, and its content view full
    /// size, giving its look before.
    ///
    /// The full size content view is what lets the page show under full screen's title bar window: without it
    /// (a window in the system's frame), while that window is down the window server draws it opaque, the
    /// window background's gray, over the title bar and the accessory, though none of its views draws and the
    /// window is clear; the page's bar under the accessory was hidden by it. The dev harness's window.barCover
    /// found it (bar_cover.rs: the toolbar window's own capture gray across the bar, no view of it drawing).
    unsafe fn make_titlebar_clear(w: &AnyObject) -> TitlebarLook {
        let transparent: bool = msg_send![w, titlebarAppearsTransparent];
        let visibility: isize = msg_send![w, titleVisibility];
        let separator: isize = msg_send![w, titlebarSeparatorStyle];
        let mask: usize = msg_send![w, styleMask];
        let _: () = msg_send![w, setTitlebarAppearsTransparent: true];
        let _: () = msg_send![w, setTitleVisibility: TITLE_HIDDEN];
        let _: () = msg_send![w, setTitlebarSeparatorStyle: SEPARATOR_NONE];
        let full_size = mask & FULL_SIZE_CONTENT_VIEW != 0;
        if !full_size {
            let _: () = msg_send![w, setStyleMask: mask | FULL_SIZE_CONTENT_VIEW];
        }
        TitlebarLook {
            transparent,
            visibility,
            separator,
            full_size,
        }
    }

    /// `w`'s title bar look as `make_titlebar_clear` found it.
    unsafe fn restore_titlebar(w: &AnyObject, look: &TitlebarLook) {
        if !look.full_size {
            let mask: usize = msg_send![w, styleMask];
            let _: () = msg_send![w, setStyleMask: mask & !FULL_SIZE_CONTENT_VIEW];
        }
        let _: () = msg_send![w, setTitlebarAppearsTransparent: look.transparent];
        let _: () = msg_send![w, setTitleVisibility: look.visibility];
        let _: () = msg_send![w, setTitlebarSeparatorStyle: look.separator];
    }

    #[derive(Default)]
    struct Clear {
        window: Option<SavedWindow>,
        hidden: Vec<Retained<AnyObject>>,
        /// Layers of the catcher's ancestors whose background was cleared, with it (retained).
        layers: Vec<(Retained<AnyObject>, *const CGColor)>,
    }

    /// One window's accessory and what it has read.
    struct Attached {
        window: tauri::WebviewWindow,
        ns_window: Retained<AnyObject>,
        web_view: Retained<AnyObject>,
        controller: Retained<AnyObject>,
        catcher: Retained<AnyObject>,
        /// The catcher's height (points).
        height: f64,
        timer: Option<Retained<AnyObject>>,
        interval: f64,
        last: Option<Reading>,
        toolbar_frame: Option<Rect>,
        moved_at: Instant,
        showing: bool,
        /// What the toolbar window looks like was logged at the first `down` since the attach.
        described: bool,
        /// When that was, until it is logged again SETTLED later.
        first_down: Option<Instant>,
        clear: Clear,
        /// The window's title bar look before the attach (put back at the detach).
        look: TitlebarLook,
    }

    thread_local! {
        /// The accessories attached, by window label (main thread).
        static ATTACHED: RefCell<HashMap<String, Attached>> = RefCell::new(HashMap::new());
    }

    fn ns_window(window: &tauri::WebviewWindow) -> Option<*mut AnyObject> {
        window
            .ns_window()
            .ok()
            .map(|w| w as *mut AnyObject)
            .filter(|w| !w.is_null())
    }

    /// Whether `w` is in macOS's full screen (main thread).
    unsafe fn in_full_screen(w: *mut AnyObject) -> bool {
        const FULL_SCREEN: usize = 1 << 14;
        let mask: usize = msg_send![w, styleMask];
        mask & FULL_SCREEN != 0
    }

    pub fn changed(window: &tauri::WebviewWindow, hidden: Option<bool>, full: Option<bool>) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || on_main(&w, hidden, full));
    }

    /// The state changed (main thread): the accessory attached or detached as it now belongs.
    fn on_main(window: &tauri::WebviewWindow, hidden: Option<bool>, full: Option<bool>) {
        let label = window.label().to_string();
        let ns = ns_window(window);
        // Its NSWindow kept for full screen's notifications, which must not ask Tauri for it (`install`).
        if let Some(w) = ns {
            super::remember_ns_window(&label, w as usize);
        }
        let mut all = super::states();
        // A window first heard of: whether it is in full screen read from it (its notifications after).
        let full = full.or_else(|| {
            // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
            (!all.contains_key(&label)).then(|| ns.is_some_and(|w| unsafe { in_full_screen(w) }))
        });
        let change = super::apply(&mut all, &label, hidden, full);
        drop(all);
        match change {
            Some(true) => try_attach(window, 0),
            Some(false) => detach(&label),
            None => {}
        }
    }

    /// Attaches the accessory while it still belongs (main thread), the `attempt`th time. Failed, it is tried
    /// again RETRY later, up to RETRIES times (the page's next strip height tries too); warned of only once.
    fn try_attach(window: &tauri::WebviewWindow, attempt: u32) {
        let label = window.label().to_string();
        let wanted = super::states()
            .get(&label)
            .is_some_and(|s| super::should_attach(s.hidden, s.full_screen));
        if !wanted {
            return;
        }
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        let result = unsafe { attach(window) };
        let ok = result.is_ok();
        if let Some(s) = super::states().get_mut(&label) {
            s.attached = ok;
        }
        let Err(why) = result else {
            return;
        };
        if attempt == 0 {
            crate::applog::warn(&format!(
                "window {label}: the bar is not put in full screen's title bar: {why} (trying again up to {RETRIES} times)"
            ));
        }
        if attempt < RETRIES {
            let w = window.clone();
            std::thread::spawn(move || {
                std::thread::sleep(RETRY);
                let again = w.clone();
                let _ = w.run_on_main_thread(move || try_attach(&again, attempt + 1));
            });
        }
    }

    /// The page asked for a strip height: the catcher made as high, or an attach that failed tried again.
    pub fn strip_changed(window: &tauri::WebviewWindow) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            let label = w.label().to_string();
            if super::wanted_unattached(&label) {
                try_attach(&w, RETRIES);
            } else {
                fit(&label);
            }
        });
    }

    /// The catcher as high as the page's strip by its zoom now (main thread), when that changed.
    fn fit(label: &str) {
        let parts = ATTACHED.with(|all| {
            all.borrow()
                .get(label)
                .map(|a| (a.catcher.clone(), a.web_view.clone(), a.height))
        });
        let Some((catcher, web_view, height)) = parts else {
            return;
        };
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        let want = unsafe { bar_height(label, &web_view) };
        if (want - height).abs() < 0.01 {
            return;
        }
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        unsafe {
            let frame: NSRect = msg_send![&*catcher, frame];
            let _: () = msg_send![&*catcher, setFrameSize: NSSize::new(frame.size.width, want)];
        }
        ATTACHED.with(|all| {
            if let Some(a) = all.borrow_mut().get_mut(label) {
                a.height = want;
            }
        });
        crate::applog::info(&format!(
            "window {label}: the bar in full screen's title bar is {want} pt high now"
        ));
    }

    /// The page's web view in `view`'s tree.
    unsafe fn find_web_view(view: *mut AnyObject) -> Option<*mut AnyObject> {
        if view.is_null() {
            return None;
        }
        let is_web: bool = msg_send![view, isKindOfClass: class!(WKWebView)];
        if is_web {
            return Some(view);
        }
        let subviews: *mut AnyObject = msg_send![view, subviews];
        let count: usize = msg_send![subviews, count];
        (0..count).find_map(|i| {
            let sub: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
            find_web_view(sub)
        })
    }

    /// The catcher's height in points: the page's tab strip, by the page's zoom.
    unsafe fn bar_height(label: &str, web_view: &AnyObject) -> f64 {
        let css = super::STRIPS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(label)
            .copied()
            .unwrap_or(crate::frame::STRIP_HEIGHT);
        let zooms: bool = msg_send![web_view, respondsToSelector: sel!(pageZoom)];
        let zoom: f64 = if zooms {
            msg_send![web_view, pageZoom]
        } else {
            1.0
        };
        css * if zoom.is_finite() && zoom > 0.0 {
            zoom
        } else {
            1.0
        }
    }

    /// Attaches the accessory to the window (main thread).
    unsafe fn attach(window: &tauri::WebviewWindow) -> Result<(), String> {
        const TITLED: usize = 1;
        let label = window.label().to_string();
        if ATTACHED.with(|a| a.borrow().contains_key(&label)) {
            return Ok(());
        }
        let w = ns_window(window).ok_or("no NSWindow")?;
        let mask: usize = msg_send![w, styleMask];
        if mask & TITLED == 0 {
            return Err("the window has no title bar".into());
        }
        let content: *mut AnyObject = msg_send![w, contentView];
        let web_view = find_web_view(content).ok_or("no web view")?;
        let class = catcher_class().ok_or("the catcher's class could not be made")?;
        let frame: NSRect = msg_send![w, frame];
        let height = bar_height(&label, &*web_view);
        let rect = NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(frame.size.width, height),
        );
        let catcher: Allocated<AnyObject> = msg_send![class, alloc];
        let catcher: Retained<AnyObject> = msg_send![catcher, initWithFrame: rect];
        // As wide as the title bar.
        let _: () = msg_send![&*catcher, setAutoresizingMask: 2usize];
        // Moves, entering and leaving, whether the app is active or not, over whatever of it shows.
        const ENTERED_AND_EXITED: usize = 0x01;
        const MOUSE_MOVED: usize = 0x02;
        const ACTIVE_ALWAYS: usize = 0x80;
        const IN_VISIBLE_RECT: usize = 0x200;
        let area: Allocated<AnyObject> = msg_send![class!(NSTrackingArea), alloc];
        let none: Option<&AnyObject> = None;
        let area: Retained<AnyObject> = msg_send![
            area,
            initWithRect: NSRect::ZERO,
            options: ENTERED_AND_EXITED | MOUSE_MOVED | ACTIVE_ALWAYS | IN_VISIBLE_RECT,
            owner: &*catcher,
            userInfo: none
        ];
        let _: () = msg_send![&*catcher, addTrackingArea: &*area];
        let controller: Retained<AnyObject> =
            msg_send![class!(NSTitlebarAccessoryViewController), new];
        let _: () = msg_send![&*controller, setView: &*catcher];
        // NSLayoutAttributeBottom: under the title bar.
        let _: () = msg_send![&*controller, setLayoutAttribute: 4isize];
        let _: () = msg_send![&*controller, setAutomaticallyAdjustsSize: false];
        let _: () = msg_send![&*controller, setFullScreenMinHeight: 0.0f64];
        // No title bar material over the accessory (the page's bar shows through it).
        let look = make_titlebar_clear(&*w);
        let _: () = msg_send![w, addTitlebarAccessoryViewController: &*controller];
        let ns_window = Retained::retain(w).ok_or("no NSWindow")?;
        let web_view = Retained::retain(web_view).ok_or("no web view")?;
        let timer = schedule(&label, SLOW);
        ATTACHED.with(|a| {
            a.borrow_mut().insert(
                label.clone(),
                Attached {
                    window: window.clone(),
                    ns_window,
                    web_view,
                    controller,
                    catcher,
                    height,
                    timer: Some(timer),
                    interval: SLOW,
                    last: None,
                    toolbar_frame: None,
                    moved_at: Instant::now(),
                    showing: false,
                    described: false,
                    first_down: None,
                    clear: Clear::default(),
                    look,
                },
            )
        });
        // The title bar's look changed: the toolbar window's backgrounds hidden again at once.
        clear_now(&label);
        crate::applog::info(&format!(
            "window {label}: the bar is in full screen's title bar ({height} pt high)"
        ));
        let _ = window.emit_to(
            window.label(),
            super::EVENT,
            serde_json::json!({ "attached": true }),
        );
        Ok(())
    }

    /// Detaches the window's accessory, its toolbar window as it was (main thread).
    fn detach(label: &str) {
        let Some(mut a) = ATTACHED.with(|all| all.borrow_mut().remove(label)) else {
            return;
        };
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        unsafe {
            if let Some(timer) = a.timer.take() {
                let _: () = msg_send![&*timer, invalidate];
            }
            restore(&mut a.clear);
            let _: () = msg_send![&*a.controller, removeFromParentViewController];
            restore_titlebar(&a.ns_window, &a.look);
        }
        crate::applog::info(&format!(
            "window {label}: the bar is out of full screen's title bar"
        ));
        let height = a.last.map_or(0.0, |r| r.height);
        let _ = a.window.emit_to(
            label,
            super::EVENT,
            serde_json::json!({ "attached": false }),
        );
        let _ = a.window.emit_to(
            label,
            crate::menu_bar::EVENT,
            Reading {
                down: false,
                top: 0.0,
                height,
            },
        );
    }

    pub fn forget(label: &str) {
        let gone = ATTACHED.with(|all| all.borrow_mut().remove(label));
        if let Some(mut a) = gone {
            // SAFETY: the module's invariants (main thread: a window event); the objects are
            // retained.
            unsafe {
                if let Some(timer) = a.timer.take() {
                    let _: () = msg_send![&*timer, invalidate];
                }
                // The hidden views shown again and the layers' colors put back and released (they were
                // retained by `clear`), as at a detach.
                restore(&mut a.clear);
                restore_titlebar(&a.ns_window, &a.look);
            }
        }
    }

    /// The toolbar window's backgrounds of `label`'s accessory hidden now, if it is in one (main thread).
    fn clear_now(label: &str) {
        let parts = ATTACHED.with(|all| {
            all.borrow()
                .get(label)
                .map(|a| (a.catcher.clone(), a.ns_window.clone(), a.web_view.clone()))
        });
        let Some((catcher, ns_window, web_view)) = parts else {
            return;
        };
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        let m = unsafe { measure(&catcher, &ns_window, &web_view) };
        let Some((tw, _)) = m.toolbar else {
            return;
        };
        ATTACHED.with(|all| {
            if let Some(a) = all.borrow_mut().get_mut(label) {
                // SAFETY: the module's invariants (main thread, live receivers, declared
                // selectors).
                unsafe { clear(&mut a.clear, &catcher, &tw) };
            }
        });
    }

    /// A timer in the main run loop's common modes (so it runs while a menu tracks) reading `label`'s
    /// accessory every `interval` seconds.
    fn schedule(label: &str, interval: f64) -> Retained<AnyObject> {
        let label = label.to_string();
        let block = RcBlock::new(move |timer: *mut AnyObject| tick(&label, timer));
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        unsafe {
            let timer: Retained<AnyObject> = msg_send![
                class!(NSTimer),
                timerWithTimeInterval: interval,
                repeats: true,
                block: &*block
            ];
            let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), mainRunLoop];
            let _: () = msg_send![run_loop, addTimer: &*timer, forMode: NSRunLoopCommonModes];
            timer
        }
    }

    /// What the accessory's place says now.
    struct Measure {
        reading: Reading,
        /// The toolbar window the catcher is in (not the window's own), and its frame.
        toolbar: Option<(Retained<AnyObject>, Rect)>,
        /// The catcher on the screen (AppKit's coordinates).
        frame: Option<Rect>,
    }

    fn rect(r: NSRect) -> Rect {
        Rect {
            x: r.origin.x,
            y: r.origin.y,
            width: r.size.width,
            height: r.size.height,
        }
    }

    /// `r` of `view` (its own coordinates) on the screen (AppKit's coordinates).
    unsafe fn on_screen(view: &AnyObject, window: &AnyObject, r: NSRect) -> NSRect {
        let none: Option<&AnyObject> = None;
        let in_window: NSRect = msg_send![view, convertRect: r, toView: none];
        msg_send![window, convertRectToScreen: in_window]
    }

    /// How much of `a`'s height `b` covers.
    fn overlap(a: &Rect, b: &Rect) -> f64 {
        ((a.y + a.height).min(b.y + b.height) - a.y.max(b.y)).max(0.0)
    }

    /// The window's close button on the screen while it is in full screen's toolbar window `tw` (the title row's
    /// there), else `None`.
    unsafe fn close_button(ns_window: &AnyObject, tw: &AnyObject) -> Option<Rect> {
        let close: Option<Retained<AnyObject>> = msg_send![ns_window, standardWindowButton: 0usize];
        let close = close?;
        let cw: Option<Retained<AnyObject>> = msg_send![&*close, window];
        let cw = cw?;
        if !std::ptr::eq(&*cw as *const AnyObject, tw as *const AnyObject) {
            return None;
        }
        let bounds: NSRect = msg_send![&*close, bounds];
        Some(rect(on_screen(&close, &cw, bounds)))
    }

    unsafe fn measure(catcher: &AnyObject, ns_window: &AnyObject, web_view: &AnyObject) -> Measure {
        let page_bounds: NSRect = msg_send![web_view, bounds];
        let page = rect(on_screen(web_view, ns_window, page_bounds));
        let up = Measure {
            reading: super::reading(0.0, 0.0, 0.0, page.height),
            toolbar: None,
            frame: None,
        };
        let tw: Option<Retained<AnyObject>> = msg_send![catcher, window];
        let Some(tw) = tw else {
            return up;
        };
        let bounds: NSRect = msg_send![catcher, bounds];
        let acc = rect(on_screen(catcher, &tw, bounds));
        let visible: NSRect = msg_send![catcher, visibleRect];
        let shown: bool = msg_send![&*tw, isVisible];
        let mut visible_height = 0.0;
        if shown && visible.size.height > 0.0 && visible.size.width > 0.0 {
            let vis = rect(on_screen(catcher, &tw, visible));
            let screen: Option<Retained<AnyObject>> = msg_send![ns_window, screen];
            visible_height = match screen {
                Some(screen) => {
                    let frame: NSRect = msg_send![&*screen, frame];
                    let screen = rect(frame);
                    // Right after entering full screen macOS leaves its toolbar window on the screen, unrevealed:
                    // the title row scrolled above the screen's top and only the accessory left there. The bars
                    // are not down then (the menu bar and the title bar are not there): the catcher counts as
                    // shown only with the title row above it on the screen.
                    if super::title_row_above_screen(close_button(ns_window, &tw), &screen) {
                        0.0
                    } else {
                        overlap(&vis, &screen)
                    }
                }
                None => vis.height,
            };
        }
        let top = super::to_page((acc.x, acc.y + acc.height), page).1;
        let own = std::ptr::eq(&*tw as *const AnyObject, ns_window as *const AnyObject);
        let toolbar = (!own).then(|| {
            let frame: NSRect = msg_send![&*tw, frame];
            (tw.clone(), rect(frame))
        });
        Measure {
            reading: super::reading(top, visible_height, 0.0, page.height),
            toolbar,
            frame: Some(acc),
        }
    }

    /// The timer: the accessory's place read, the page told when it changed, the toolbar window's
    /// backgrounds hidden again after it moved or came down, the timer fast while it moves.
    fn tick(label: &str, timer: *mut AnyObject) {
        let parts = ATTACHED.with(|all| {
            all.borrow().get(label).map(|a| {
                (
                    a.catcher.clone(),
                    a.ns_window.clone(),
                    a.web_view.clone(),
                    a.window.clone(),
                )
            })
        });
        let Some((catcher, ns_window, web_view, window)) = parts else {
            if !timer.is_null() {
                // SAFETY: the module's invariants (main thread, live receivers, declared
                // selectors).
                let _: () = unsafe { msg_send![timer, invalidate] };
            }
            return;
        };
        // The page's zoom may have changed (its strip height comes with strip_changed).
        fit(label);
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        let m = unsafe { measure(&catcher, &ns_window, &web_view) };
        let now = Instant::now();
        let mut emit = None;
        let mut reschedule = None;
        let mut describe_now = false;
        let mut settled_now = false;
        ATTACHED.with(|all| {
            let mut all = all.borrow_mut();
            let Some(a) = all.get_mut(label) else {
                return;
            };
            let toolbar_frame = m.toolbar.as_ref().map(|t| t.1);
            let moved = toolbar_frame != a.toolbar_frame;
            if moved {
                a.toolbar_frame = toolbar_frame;
                a.moved_at = now;
            }
            let came_down = m.reading.down && !a.showing;
            a.showing = m.reading.down;
            if m.reading.down && !a.described {
                a.described = true;
                a.first_down = Some(now);
                describe_now = true;
            }
            if a
                .first_down
                .is_some_and(|at| now.duration_since(at) >= SETTLED)
            {
                a.first_down = None;
                settled_now = true;
            }
            if let Some((tw, _)) = &m.toolbar {
                let other = a
                    .clear
                    .window
                    .as_ref()
                    .is_none_or(|s| !std::ptr::eq(&*s.window, &**tw));
                if moved || came_down || other {
                    // SAFETY: the module's invariants (main thread, live receivers, declared
                    // selectors).
                    unsafe { clear(&mut a.clear, &catcher, tw) };
                }
            }
            if a.last.is_none_or(|last| last.changed(&m.reading)) {
                if a.last.is_none_or(|last| last.down != m.reading.down) {
                    // SAFETY: the module's invariants (main thread, live receivers, declared
                    // selectors).
                    let state = unsafe {
                        reveal_state(&catcher, Some(&*a.controller), &ns_window)
                    };
                    crate::applog::info(&format!(
                        "window {label}: full screen's title bar {} (the bar {} pt below the page's top; catcher {:?}; {state})",
                        if m.reading.down { "down" } else { "up" },
                        m.reading.top,
                        m.frame
                    ));
                }
                a.last = Some(m.reading);
                emit = Some(m.reading);
            }
            let want = if now.duration_since(a.moved_at) < MOVING {
                FAST
            } else {
                SLOW
            };
            if (want - a.interval).abs() > f64::EPSILON {
                a.interval = want;
                reschedule = Some((want, a.timer.take()));
            }
        });
        if describe_now {
            // Once per attach, its backgrounds just cleared: whether they really are (the hand run's evidence).
            // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
            let d = unsafe { description(&catcher, &ns_window, &web_view) };
            crate::applog::info(&format!(
                "window {label}: full screen's title bar first down: {}",
                d.to_json()
            ));
        }
        if settled_now {
            // Once per attach, its slide settled: the title bar's look and its views (the hand run's evidence).
            // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
            let mut d = unsafe { description(&catcher, &ns_window, &web_view) }.to_json();
            // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
            unsafe { add_titlebar_look(&mut d, &catcher, &ns_window) };
            crate::applog::info(&format!(
                "window {label}: full screen's title bar settled: {d}"
            ));
        }
        if let Some(reading) = emit {
            let _ = window.emit_to(label, crate::menu_bar::EVENT, reading);
        }
        if let Some((interval, old)) = reschedule {
            if let Some(old) = old {
                // SAFETY: the module's invariants (main thread, live receivers, declared
                // selectors).
                let _: () = unsafe { msg_send![&*old, invalidate] };
            }
            let timer = schedule(label, interval);
            ATTACHED.with(|all| match all.borrow_mut().get_mut(label) {
                Some(a) => a.timer = Some(timer),
                None => {
                    // SAFETY: the module's invariants (main thread, live receivers, declared
                    // selectors).
                    let _: () = unsafe { msg_send![&*timer, invalidate] };
                }
            });
        }
    }

    /// The class name of `object`.
    unsafe fn class_name(object: &AnyObject) -> String {
        object.class().name().to_string_lossy().into_owned()
    }

    /// Whether `view` is one of the toolbar window's backgrounds (by its class, see `BACKGROUNDS`).
    unsafe fn is_background(view: &AnyObject) -> bool {
        let effect: bool = msg_send![view, isKindOfClass: class!(NSVisualEffectView)];
        let name = class_name(view);
        effect || BACKGROUNDS.iter().any(|b| name.contains(b))
    }

    /// The views of `tw` other than the catcher and its ancestors, `f` given each (stopping at a view for
    /// which it answers false) and the ancestors given to `ancestor`.
    unsafe fn walk(
        view: &AnyObject,
        catcher: &AnyObject,
        f: &mut dyn FnMut(&AnyObject) -> bool,
        ancestor: &mut dyn FnMut(&AnyObject),
    ) {
        let inside: bool = msg_send![view, isDescendantOf: catcher];
        if inside {
            return;
        }
        let above: bool = msg_send![catcher, isDescendantOf: view];
        if above {
            ancestor(view);
        } else if !f(view) {
            return;
        }
        let subviews: Retained<AnyObject> = msg_send![view, subviews];
        let count: usize = msg_send![&*subviews, count];
        for i in 0..count {
            let sub: *mut AnyObject = msg_send![&*subviews, objectAtIndex: i];
            if !sub.is_null() {
                walk(&*sub, catcher, f, ancestor);
            }
        }
    }

    /// The root of `tw`'s views (the content view's superview: the title bar's views are its).
    unsafe fn root(tw: &AnyObject) -> Option<Retained<AnyObject>> {
        let content: Option<Retained<AnyObject>> = msg_send![tw, contentView];
        let content = content?;
        let superview: Option<Retained<AnyObject>> = msg_send![&*content, superview];
        Some(superview.unwrap_or(content))
    }

    /// The toolbar window clear: not opaque, a clear background and no separator, its background views hidden
    /// and the catcher's ancestors' layers without a background (AppKit shows its views again as it lays the
    /// window out, so this is done again after each move).
    unsafe fn clear(c: &mut Clear, catcher: &AnyObject, tw: &Retained<AnyObject>) {
        let same = c
            .window
            .as_ref()
            .is_some_and(|s| std::ptr::eq(&*s.window, &**tw));
        if !same {
            // Another toolbar window (full screen entered again): the last one's bookkeeping is gone with it.
            restore(c);
            let opaque: bool = msg_send![&**tw, isOpaque];
            let background: Option<Retained<AnyObject>> = msg_send![&**tw, backgroundColor];
            let separator: isize = msg_send![&**tw, titlebarSeparatorStyle];
            c.window = Some(SavedWindow {
                window: tw.clone(),
                opaque,
                background,
                separator,
            });
            let clear: Retained<AnyObject> = msg_send![class!(NSColor), clearColor];
            let _: () = msg_send![&**tw, setOpaque: false];
            let _: () = msg_send![&**tw, setBackgroundColor: &*clear];
            // NSTitlebarSeparatorStyleNone.
            let _: () = msg_send![&**tw, setTitlebarSeparatorStyle: 1isize];
        }
        let Some(root) = root(tw) else {
            return;
        };
        let hidden = &mut c.hidden;
        let layers = &mut c.layers;
        walk(
            &root,
            catcher,
            &mut |view| {
                let is_hidden: bool = msg_send![view, isHidden];
                if is_hidden || !is_background(view) {
                    return true;
                }
                let _: () = msg_send![view, setHidden: true];
                // Shown again by AppKit after a move: hidden again, recorded once.
                let pointer = view as *const AnyObject;
                if !super::recorded(hidden.iter().map(|v| &**v as *const AnyObject), pointer) {
                    if let Some(v) = Retained::retain(pointer as *mut AnyObject) {
                        hidden.push(v);
                    }
                }
                false
            },
            &mut |view| {
                let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
                let Some(layer) = layer else {
                    return;
                };
                let color: *const CGColor = msg_send![&*layer, backgroundColor];
                if color.is_null() || CGColorGetAlpha(color) <= 0.0 {
                    return;
                }
                let none: *const CGColor = std::ptr::null();
                let _: () = msg_send![&*layer, setBackgroundColor: none];
                // A layer given a background again: cleared again, its first color the one put back.
                let pointer = &*layer as *const AnyObject;
                if !super::recorded(
                    layers.iter().map(|(l, _)| &**l as *const AnyObject),
                    pointer,
                ) {
                    CFRetain(color as *const c_void);
                    layers.push((layer, color));
                }
            },
        );
    }

    /// The toolbar window as it was before `clear`.
    unsafe fn restore(c: &mut Clear) {
        for view in c.hidden.drain(..) {
            let _: () = msg_send![&*view, setHidden: false];
        }
        for (layer, color) in c.layers.drain(..) {
            let _: () = msg_send![&*layer, setBackgroundColor: color];
            CFRelease(color as *const c_void);
        }
        if let Some(s) = c.window.take() {
            let _: () = msg_send![&*s.window, setOpaque: s.opaque];
            let background = s.background.as_deref();
            let _: () = msg_send![&*s.window, setBackgroundColor: background];
            let _: () = msg_send![&*s.window, setTitlebarSeparatorStyle: s.separator];
        }
    }

    // ----- the catcher -----

    /// The window and web view the catcher `this` hands its events to.
    fn target(this: &AnyObject) -> Option<(Retained<AnyObject>, Retained<AnyObject>)> {
        ATTACHED.with(|all| {
            all.borrow()
                .values()
                .find(|a| std::ptr::eq(&*a.catcher, this))
                .map(|a| (a.ns_window.clone(), a.web_view.clone()))
        })
    }

    /// `event`, rebuilt for the window at the same screen point (as `kind`, else its own type), handed to the
    /// page's web view.
    unsafe fn forward(this: &AnyObject, event: *mut AnyObject, kind: Option<usize>) {
        if event.is_null() {
            return;
        }
        let Some((window, web_view)) = target(this) else {
            return;
        };
        let source: Option<Retained<AnyObject>> = msg_send![event, window];
        let Some(source) = source else {
            return;
        };
        let at: NSPoint = msg_send![event, locationInWindow];
        let screen: NSPoint = msg_send![&*source, convertPointToScreen: at];
        let location: NSPoint = msg_send![&*window, convertPointFromScreen: screen];
        let own: usize = msg_send![event, type];
        let kind = kind.unwrap_or(own);
        let button = matches!(
            own,
            LEFT_DOWN
                | LEFT_UP
                | LEFT_DRAGGED
                | RIGHT_DOWN
                | RIGHT_UP
                | RIGHT_DRAGGED
                | OTHER_DOWN
                | OTHER_UP
                | OTHER_DRAGGED
        );
        let tracking = matches!(own, ENTERED | EXITED);
        let flags: usize = msg_send![event, modifierFlags];
        let timestamp: f64 = msg_send![event, timestamp];
        let number: isize = msg_send![&*window, windowNumber];
        let event_number: isize = if tracking {
            0
        } else {
            msg_send![event, eventNumber]
        };
        let (clicks, pressure): (isize, f32) = if button {
            (msg_send![event, clickCount], msg_send![event, pressure])
        } else {
            (0, 0.0)
        };
        let none: Option<&AnyObject> = None;
        let rebuilt: Option<Retained<AnyObject>> = msg_send![
            class!(NSEvent),
            mouseEventWithType: kind,
            location: location,
            modifierFlags: flags,
            timestamp: timestamp,
            windowNumber: number,
            context: none,
            eventNumber: event_number,
            clickCount: clicks,
            pressure: pressure
        ];
        let Some(e) = rebuilt else {
            return;
        };
        let e = &*e;
        let v = &*web_view;
        match kind {
            MOVED => msg_send![v, mouseMoved: e],
            LEFT_DOWN => msg_send![v, mouseDown: e],
            LEFT_UP => msg_send![v, mouseUp: e],
            LEFT_DRAGGED => msg_send![v, mouseDragged: e],
            RIGHT_DOWN => msg_send![v, rightMouseDown: e],
            RIGHT_UP => msg_send![v, rightMouseUp: e],
            RIGHT_DRAGGED => msg_send![v, rightMouseDragged: e],
            OTHER_DOWN => msg_send![v, otherMouseDown: e],
            OTHER_UP => msg_send![v, otherMouseUp: e],
            OTHER_DRAGGED => msg_send![v, otherMouseDragged: e],
            _ => (),
        }
    }

    extern "C-unwind" fn mouse(this: &AnyObject, _cmd: Sel, event: *mut AnyObject) {
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        unsafe { forward(this, event, None) }
    }

    /// Entering and leaving go to the page as moves (it drops its hover at the point it left by).
    extern "C-unwind" fn crossing(this: &AnyObject, _cmd: Sel, event: *mut AnyObject) {
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        unsafe { forward(this, event, Some(MOVED)) }
    }

    /// The wheel: a copy of the event pointed at the window.
    extern "C-unwind" fn scroll(this: &AnyObject, _cmd: Sel, event: *mut AnyObject) {
        if event.is_null() {
            return;
        }
        let Some((window, web_view)) = target(this) else {
            return;
        };
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        unsafe {
            let cg: *const CGEvent = msg_send![event, CGEvent];
            if cg.is_null() {
                return;
            }
            let copy = CGEventCreateCopy(cg);
            if copy.is_null() {
                return;
            }
            let number: isize = msg_send![&*window, windowNumber];
            CGEventSetIntegerValueField(copy, WINDOW_UNDER_POINTER, number as i64);
            CGEventSetIntegerValueField(copy, WINDOW_UNDER_POINTER_HANDLING, number as i64);
            let rebuilt: Option<Retained<AnyObject>> =
                msg_send![class!(NSEvent), eventWithCGEvent: copy as *const CGEvent];
            CFRelease(copy as *const c_void);
            if let Some(e) = rebuilt {
                let _: () = msg_send![&*web_view, scrollWheel: &*e];
            }
        }
    }

    /// The cursor stays the one the page set (WebKit sets it as it handles the moves handed on), rather than
    /// the arrow AppKit would set over the toolbar window.
    extern "C-unwind" fn cursor_update(_this: &AnyObject, _cmd: Sel, _event: *mut AnyObject) {}

    /// The catcher takes every point within it.
    extern "C-unwind" fn hit_test(this: &AnyObject, _cmd: Sel, point: NSPoint) -> *mut AnyObject {
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        let frame: NSRect = unsafe { msg_send![this, frame] };
        let inside = point.x >= frame.origin.x
            && point.x < frame.origin.x + frame.size.width
            && point.y >= frame.origin.y
            && point.y < frame.origin.y + frame.size.height;
        if inside {
            this as *const AnyObject as *mut AnyObject
        } else {
            std::ptr::null_mut()
        }
    }

    extern "C-unwind" fn yes(_this: &AnyObject, _cmd: Sel, _event: *mut AnyObject) -> Bool {
        Bool::YES
    }

    extern "C-unwind" fn no(_this: &AnyObject, _cmd: Sel) -> Bool {
        Bool::NO
    }

    fn catcher_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut builder = ClassBuilder::new(c"TermpaperBarCatcher", class!(NSView))?;
            // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
            unsafe {
                for s in [
                    sel!(mouseDown:),
                    sel!(mouseUp:),
                    sel!(mouseDragged:),
                    sel!(mouseMoved:),
                    sel!(rightMouseDown:),
                    sel!(rightMouseUp:),
                    sel!(rightMouseDragged:),
                    sel!(otherMouseDown:),
                    sel!(otherMouseUp:),
                    sel!(otherMouseDragged:),
                ] {
                    builder.add_method(s, mouse as extern "C-unwind" fn(_, _, _));
                }
                builder.add_method(
                    sel!(mouseEntered:),
                    crossing as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(mouseExited:),
                    crossing as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(sel!(scrollWheel:), scroll as extern "C-unwind" fn(_, _, _));
                builder.add_method(
                    sel!(cursorUpdate:),
                    cursor_update as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(hitTest:),
                    hit_test as extern "C-unwind" fn(_, _, _) -> _,
                );
                builder.add_method(
                    sel!(acceptsFirstMouse:),
                    yes as extern "C-unwind" fn(_, _, _) -> _,
                );
                builder.add_method(sel!(isOpaque), no as extern "C-unwind" fn(_, _) -> _);
                builder.add_method(
                    sel!(mouseDownCanMoveWindow),
                    no as extern "C-unwind" fn(_, _) -> _,
                );
            }
            Some(builder.register())
        })
    }

    // ----- full screen's notifications -----

    /// Hears every window enter macOS's full screen and start to leave it (main queue): windows whose state was
    /// made (`on_main` remembers their NSWindow), told on a later turn of the event loop.
    pub fn install(app: &tauri::AppHandle) {
        static ONCE: Once = Once::new();
        // SAFETY: the module's invariants (main thread, live receivers, declared selectors).
        ONCE.call_once(|| unsafe {
            let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
            let queue: *mut AnyObject = msg_send![class!(NSOperationQueue), mainQueue];
            for (name, on) in [
                ("NSWindowDidEnterFullScreenNotification", true),
                ("NSWindowWillExitFullScreenNotification", false),
            ] {
                let app = app.clone();
                let block = RcBlock::new(move |note: *mut AnyObject| {
                    if note.is_null() {
                        return;
                    }
                    let object: *mut AnyObject = msg_send![note, object];
                    if object.is_null() {
                        return;
                    }
                    // No Tauri call here: the notification can come in the middle of Tauri's own work
                    // on the window (its close leaving full screen, with the runtime's windows borrowed), and
                    // a window's handle asked for on the main thread is answered at once, in that borrow.
                    // The label from the windows remembered, and the rest on a later turn of the event loop:
                    // posted from another thread, so it is queued (on the main thread it would run now).
                    let Some(label) = super::label_of_ns_window(object as usize) else {
                        return;
                    };
                    let app = app.clone();
                    std::thread::spawn(move || {
                        let later = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            // Gone meanwhile (closed): nothing to do.
                            if let Some(window) = later.get_webview_window(&label) {
                                super::full_screen(&window, on);
                            }
                        });
                    });
                });
                let name = NSString::from_str(name);
                let none: Option<&AnyObject> = None;
                let observer: Option<Retained<AnyObject>> = msg_send![
                    center,
                    addObserverForName: &*name,
                    object: none,
                    queue: queue,
                    usingBlock: &*block
                ];
                // Kept for the app's life.
                std::mem::forget(observer);
            }
        });
    }

    // ----- what the toolbar window looks like -----

    /// What the accessory and the toolbar window look like now: the catcher on the screen (AppKit's
    /// coordinates), its reading, the toolbar window's frame, whether it is opaque and its background's alpha,
    /// and the class names of its background views that still show (none may: they would be a gray band over
    /// the page).
    struct Description {
        frame: Option<Rect>,
        reading: Reading,
        toolbar: Option<Rect>,
        opaque: Option<bool>,
        background_alpha: Option<f64>,
        showing: Vec<String>,
    }

    impl Description {
        fn to_json(&self) -> serde_json::Value {
            serde_json::json!({
                "accessoryFrame": self.frame,
                "toolbarWindow": self.toolbar,
                "toolbarOpaque": self.opaque,
                "toolbarBackgroundAlpha": self.background_alpha,
                "reading": self.reading,
                "visibleBackgroundViews": self.showing,
            })
        }
    }

    /// The accessory's `Description` (main thread).
    unsafe fn description(
        catcher: &AnyObject,
        ns_window: &AnyObject,
        web_view: &AnyObject,
    ) -> Description {
        let m = measure(catcher, ns_window, web_view);
        let mut showing = Vec::new();
        let mut opaque = None;
        let mut background_alpha = None;
        if let Some((tw, _)) = m.toolbar.as_ref() {
            opaque = Some(msg_send![&**tw, isOpaque]);
            let background: Option<Retained<AnyObject>> = msg_send![&**tw, backgroundColor];
            background_alpha = background.map(|c| {
                let alpha: f64 = msg_send![&*c, alphaComponent];
                alpha
            });
            if let Some(root) = root(tw) {
                walk(
                    &root,
                    catcher,
                    &mut |view| {
                        let is_hidden: bool = msg_send![view, isHidden];
                        if is_hidden {
                            return false;
                        }
                        if is_background(view) {
                            showing.push(class_name(view));
                            return false;
                        }
                        true
                    },
                    &mut |_| {},
                );
            }
        }
        Description {
            frame: m.frame,
            reading: m.reading,
            toolbar: m.toolbar.map(|t| t.1),
            opaque,
            background_alpha,
            showing,
        }
    }

    /// What macOS has of the reveal now, for the log and the dev harness: full screen content view's
    /// `revealProgress` and the accessory controller's `revealAmount` (AppKit's own, read where they answer;
    /// nothing depends on them), the close button's frame on the screen, the toolbar window's alpha and
    /// occlusion, and whether the menu bar shows.
    unsafe fn reveal_state(
        catcher: &AnyObject,
        controller: Option<&AnyObject>,
        ns_window: &AnyObject,
    ) -> serde_json::Value {
        let mut out = serde_json::json!({});
        let tw: Option<Retained<AnyObject>> = msg_send![catcher, window];
        if let Some(tw) = tw.as_deref() {
            let alpha: f64 = msg_send![tw, alphaValue];
            let occlusion: usize = msg_send![tw, occlusionState];
            out["toolbarAlpha"] = serde_json::json!(alpha);
            out["toolbarOcclusionVisible"] = serde_json::json!(occlusion & 2 != 0);
            if let Some(cv) = root(tw).and_then(|r| find_view(&r, "NSToolbarFullScreenContentView"))
            {
                let can: bool = msg_send![&*cv, respondsToSelector: sel!(revealProgress)];
                if can {
                    let p: f64 = msg_send![&*cv, revealProgress];
                    out["revealProgress"] = serde_json::json!(p);
                }
                let f: NSRect = msg_send![&*cv, frame];
                out["contentViewFrame"] = serde_json::json!(rect(f));
            }
        }
        if let Some(c) = controller {
            let can: bool = msg_send![c, respondsToSelector: sel!(revealAmount)];
            if can {
                let a: f64 = msg_send![c, revealAmount];
                out["revealAmount"] = serde_json::json!(a);
            }
        }
        // The title row's close button in the toolbar window (measure's test for the bars being down).
        out["closeButton"] =
            serde_json::json!(tw.as_deref().and_then(|tw| close_button(ns_window, tw)));
        let menu_bar: bool = msg_send![class!(NSMenu), menuBarVisible];
        out["menuBarVisible"] = serde_json::json!(menu_bar);
        out
    }

    /// The first view in `view`'s tree whose class is named `name`.
    unsafe fn find_view(view: &AnyObject, name: &str) -> Option<Retained<AnyObject>> {
        if class_name(view) == name {
            return Retained::retain(view as *const AnyObject as *mut AnyObject);
        }
        let subviews: Retained<AnyObject> = msg_send![view, subviews];
        let count: usize = msg_send![&*subviews, count];
        (0..count).find_map(|i| {
            let sub: *mut AnyObject = msg_send![&*subviews, objectAtIndex: i];
            if sub.is_null() {
                None
            } else {
                find_view(&*sub, name)
            }
        })
    }

    /// `d` with the window's title bar look (`titlebarAppearsTransparent`, `titleVisibility`) and the toolbar
    /// window's NSTitlebarView's subviews, one level deep (class, hidden, frame).
    unsafe fn add_titlebar_look(
        d: &mut serde_json::Value,
        catcher: &AnyObject,
        ns_window: &AnyObject,
    ) {
        let transparent: bool = msg_send![ns_window, titlebarAppearsTransparent];
        let visibility: isize = msg_send![ns_window, titleVisibility];
        d["titlebarAppearsTransparent"] = serde_json::Value::Bool(transparent);
        d["titleVisibility"] = serde_json::json!(if visibility == TITLE_HIDDEN {
            "hidden"
        } else {
            "visible"
        });
        let tw: Option<Retained<AnyObject>> = msg_send![catcher, window];
        let titlebar = tw
            .as_deref()
            .and_then(|tw| root(tw))
            .and_then(|r| find_view(&r, "NSTitlebarView"));
        d["titlebarViewSubviews"] = match titlebar {
            Some(view) => {
                let subviews: Retained<AnyObject> = msg_send![&*view, subviews];
                let count: usize = msg_send![&*subviews, count];
                let list: Vec<serde_json::Value> = (0..count)
                    .filter_map(|i| {
                        let sub: *mut AnyObject = msg_send![&*subviews, objectAtIndex: i];
                        let sub = sub.as_ref()?;
                        let hidden: bool = msg_send![sub, isHidden];
                        let frame: NSRect = msg_send![sub, frame];
                        Some(serde_json::json!({
                            "class": class_name(sub),
                            "hidden": hidden,
                            "frame": rect(frame),
                        }))
                    })
                    .collect();
                serde_json::Value::Array(list)
            }
            None => serde_json::Value::Null,
        };
    }

    // ----- the dev harness -----

    /// An accessory's parts: the catcher, the window, its web view and the accessory's controller.
    pub(crate) type Parts = (
        Retained<AnyObject>,
        Retained<AnyObject>,
        Retained<AnyObject>,
        Retained<AnyObject>,
    );

    /// The accessory's parts for `label` (main thread): the catcher, the window, its web view and the
    /// accessory's controller (bar_cover.rs).
    #[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
    pub(crate) fn parts(label: &str) -> Option<Parts> {
        ATTACHED.with(|all| {
            all.borrow().get(label).map(|a| {
                (
                    a.catcher.clone(),
                    a.ns_window.clone(),
                    a.web_view.clone(),
                    a.controller.clone(),
                )
            })
        })
    }

    /// For the dev harness (in `window.menuBar`): whether the accessory is attached, and its `Description`.
    #[cfg_attr(not(feature = "dev-harness"), allow(dead_code))]
    pub fn describe(window: &tauri::WebviewWindow) -> serde_json::Value {
        let (tx, rx) = mpsc::channel();
        let label = window.label().to_string();
        let attached = super::attached(&label);
        let _ = window.run_on_main_thread(move || {
            // SAFETY: the module's invariants (main thread; the parts are retained).
            let answer = parts(&label).map(|(catcher, ns_window, web_view, controller)| unsafe {
                let mut d = description(&catcher, &ns_window, &web_view).to_json();
                d["reveal"] = reveal_state(&catcher, Some(&*controller), &ns_window);
                d
            });
            let _ = tx.send(answer);
        });
        let mut answer = rx
            .recv_timeout(Duration::from_secs(1))
            .ok()
            .flatten()
            .unwrap_or_else(|| {
                serde_json::json!({
                    "accessoryFrame": null,
                    "toolbarWindow": null,
                    "reading": null,
                    "visibleBackgroundViews": [],
                })
            });
        answer["attached"] = serde_json::Value::Bool(attached);
        answer
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attaches_only_when_hidden_and_full_screen() {
        assert!(should_attach(true, true));
        assert!(!should_attach(true, false));
        assert!(!should_attach(false, true));
        assert!(!should_attach(false, false));
    }

    #[test]
    fn reading_from_the_accessory() {
        let r = reading(62.0, 36.0, 0.0, 2160.0);
        assert!(r.down);
        assert_eq!(r.top, 62.0);
        assert_eq!(r.height, 2160.0);
        assert!(!reading(-36.0, 0.0, 0.0, 2160.0).down);
    }

    #[test]
    fn title_row_above_the_screen_is_not_down() {
        let screen = Rect {
            x: 0.0,
            y: 0.0,
            width: 3840.0,
            height: 2160.0,
        };
        let close = |y| {
            Some(Rect {
                x: 9.0,
                y,
                width: 14.0,
                height: 14.0,
            })
        };
        // Right after entering full screen (the Mac test machine, macOS 26): the close button wholly above the screen.
        assert!(title_row_above_screen(close(2169.0), &screen));
        assert!(title_row_above_screen(close(2160.0), &screen));
        // Revealed (2137), or sliding in with part of the button on the screen.
        assert!(!title_row_above_screen(close(2137.0), &screen));
        assert!(!title_row_above_screen(close(2150.0), &screen));
        // No close button found: as before.
        assert!(!title_row_above_screen(None, &screen));
        // A screen above the main one (y from the main display's bottom).
        let upper = Rect {
            x: 0.0,
            y: 2160.0,
            width: 2560.0,
            height: 1440.0,
        };
        assert!(title_row_above_screen(close(3609.0), &upper));
        assert!(!title_row_above_screen(close(3577.0), &upper));
    }

    #[test]
    fn windows_are_kept_apart() {
        let mut state = HashMap::new();
        assert_eq!(apply(&mut state, "a", Some(true), Some(true)), Some(true));
        assert_eq!(apply(&mut state, "b", Some(true), Some(true)), Some(true));
        assert_eq!(apply(&mut state, "a", Some(false), None), Some(false));
        assert!(!state["a"].attached);
        assert!(state["b"].attached);
        // Full screen left by "b": detached, its bar still hiding.
        assert_eq!(apply(&mut state, "b", None, Some(false)), Some(false));
        assert!(state["b"].hidden);
    }

    #[test]
    fn detach_twice_is_quiet() {
        let mut state = HashMap::new();
        apply(&mut state, "a", Some(true), Some(true));
        assert_eq!(apply(&mut state, "a", Some(false), None), Some(false));
        assert_eq!(apply(&mut state, "a", Some(false), None), None);
        // Nothing attached yet: nothing to detach either.
        assert_eq!(apply(&mut state, "c", Some(false), Some(true)), None);
    }

    #[test]
    fn an_attach_that_failed_is_wanted_again() {
        let label = "wanted-unattached-test";
        apply(&mut states(), label, Some(true), Some(true));
        // apply marks it attached as it asks for the attach; the attach failed.
        states().get_mut(label).unwrap().attached = false;
        assert!(wanted_unattached(label));
        states().get_mut(label).unwrap().attached = true;
        assert!(!wanted_unattached(label));
        apply(&mut states(), label, Some(false), None);
        assert!(!wanted_unattached(label));
        forget(label);
        assert!(!wanted_unattached(label));
    }

    #[test]
    fn ns_windows_are_found_by_address_until_forgotten() {
        let label = "ns-window-test";
        remember_ns_window(label, 0);
        assert_eq!(label_of_ns_window(0), None);
        remember_ns_window(label, 0x5eed_0000);
        assert_eq!(label_of_ns_window(0x5eed_0000).as_deref(), Some(label));
        assert_eq!(label_of_ns_window(0x5eed_0008), None);
        forget(label);
        assert_eq!(label_of_ns_window(0x5eed_0000), None);
    }

    #[test]
    fn recorded_pointers_are_found_once() {
        let (a, b) = (1u8, 2u8);
        let seen = [&a as *const u8];
        assert!(recorded(seen, &a as *const u8));
        assert!(!recorded(seen, &b as *const u8));
        assert!(!recorded(std::iter::empty(), &a as *const u8));
    }

    #[test]
    fn to_page_converts_screen_to_page() {
        let page = Rect {
            x: 0.0,
            y: 0.0,
            width: 3840.0,
            height: 2160.0,
        };
        assert_eq!(to_page((230.0, 2050.0), page), (230.0, 110.0));
        // A page on a display beside the main one, not at the bottom.
        let page = Rect {
            x: 1920.0,
            y: 100.0,
            width: 1000.0,
            height: 800.0,
        };
        assert_eq!(to_page((1930.0, 890.0), page), (10.0, 10.0));
    }
}
