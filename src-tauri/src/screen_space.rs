//! Screen space backgrounds (Settings' Screen space): the background image or webpage spans the whole
//! desktop, every monitor's bounding box, as one picture, and each window shows its own part of it, as a
//! portal into it (src/screen-space.ts places it). Here: the desktop's box and the window's place, in one
//! space consistent with the page's CSS pixels.
//!
//! The desktop's units (`Space`):
//! - Windows: physical pixels. Windows lays its monitors out in one physical space (the per-monitor
//!   aware process's), side by side however their DPIs differ, and a window's client area is placed in
//!   it; one of the window's CSS px is its scale factor of them. A window on a 150% monitor and one on a
//!   100% monitor show one continuous picture, each pixel where the desktop has it.
//! - macOS: points. AppKit lays its screens out in points whatever their backing scale; a page's CSS px is
//!   a point. tao gives each screen's place in its own scale's pixels (`MonitorHandle::position`: points
//!   times that screen's scale), and the window's in its own: each is turned back into points by the
//!   scale it was made with.
//! - Linux: GDK's logical pixels (X11's scale is one for every monitor; tao's places are logical times
//!   it), which are the page's CSS px. KWin's places (KDE on Wayland) are logical too.
//!
//! Negative places (a monitor left of or above the primary one) are the desktop's like any other: the box
//! starts at its least corner.
//!
//! Where a window cannot learn its own place, the background stays in the window (`unavailable`): Wayland
//! tells no app where its windows are, except through KWin on KDE (kwin.rs, `watch`).
//!
//! A window is told its geometry at each move (`changed`): Windows and X11 report a drag's every step.
//! macOS tells an app its window moved only once the drag ends (`windowDidMove`), the window server having
//! moved it meanwhile; so from the drag's start (`NSWindowWillMoveNotification`) until the mouse button is
//! up, the window's place is read from the window server at each frame (`mac`).
//!
//! A moved window shows at its new place at once, composed by the system with the page's last frame; the
//! page draws its picture for where the window is at each frame it draws, the latest place known when the
//! frame is drawn, with nothing predicted (src/screen-space.ts `frame`). On Windows that place is read in
//! the frame itself, from memory the window procedure writes at each WM_WINDOWPOSCHANGING and
//! WM_WINDOWPOSCHANGED, which the page reads synchronously (`win`, WebView2's shared buffer), not the
//! place a move event brought, which is a few ms old by the frame; on macOS it is the window server's
//! latest (`mac`), on KDE's Wayland KWin's latest report (kwin.rs).

use serde::Serialize;
use std::collections::HashSet;
use std::sync::Mutex;

/// Told to a window whose place, size, scale or desktop changed, while it watches (`screen_space_watch`):
/// its `Geometry`.
pub const GEOMETRY_EVENT: &str = "termpaper://screen-geometry";

/// Told to a window whose place could not be watched after all (kwin.rs `watch`): why, for Settings.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const FAILED_EVENT: &str = "termpaper://screen-space-failed";

/// A rectangle in the desktop's units.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A monitor as tao gives it: its place and size in physical pixels (on macOS and Linux, its own scale
/// times its logical place), and its scale.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Monitor {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub primary: bool,
}

/// What the desktop is measured in (the module's doc).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Space {
    /// Windows: physical pixels, one of the window's CSS px its scale factor of them.
    Physical,
    /// macOS, Linux: logical pixels (points), a CSS px each.
    Logical,
}

impl Space {
    /// This platform's.
    pub fn here() -> Space {
        if cfg!(windows) {
            Space::Physical
        } else {
            Space::Logical
        }
    }
}

/// The desktop's box and the window's place in it, for the page (src/screen-space.ts).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    /// Every monitor's bounding box, in the desktop's units.
    pub desktop: Rect,
    /// The window's page's top left (its client area's), in the desktop's units.
    pub x: f64,
    pub y: f64,
    /// The desktop's units in one of this window's CSS px.
    pub units_per_css: f64,
    /// The desktop's units in one of a background webpage's CSS px: the same in every window, so a page
    /// is laid out alike in each and shows one picture across monitors of different DPIs (Windows: the
    /// primary monitor's scale; elsewhere 1, as a CSS px is a logical one everywhere).
    pub page_units_per_css: f64,
    /// When the window was seen at this place, in ms since 1970 (`send`): the dev harness measures how
    /// late the page draws it (src/dev-harness/background.ts `background.trace`).
    pub at: f64,
}

/// Now, in ms since 1970.
fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// `monitor` in the desktop's units.
fn in_space(space: Space, m: &Monitor) -> Rect {
    let k = match space {
        Space::Physical => 1.0,
        Space::Logical => valid_scale(m.scale),
    };
    Rect {
        x: m.x / k,
        y: m.y / k,
        width: m.width / k,
        height: m.height / k,
    }
}

/// A scale that divides: 1 for none or nonsense.
fn valid_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

/// The bounding box of `monitors` in the desktop's units; None for none (or none with a size).
pub fn desktop(space: Space, monitors: &[Monitor]) -> Option<Rect> {
    let rects: Vec<Rect> = monitors
        .iter()
        .map(|m| in_space(space, m))
        .filter(|r| r.width > 0.0 && r.height > 0.0)
        .collect();
    let first = rects.first()?;
    let (mut left, mut top) = (first.x, first.y);
    let (mut right, mut bottom) = (first.x + first.width, first.y + first.height);
    for r in &rects[1..] {
        left = left.min(r.x);
        top = top.min(r.y);
        right = right.max(r.x + r.width);
        bottom = bottom.max(r.y + r.height);
    }
    Some(Rect {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    })
}

/// The geometry of a window whose page's top left is at `inner` (tao's physical place: on macOS and
/// Linux its logical place times `scale`) and whose scale is `scale`, on a desktop of `monitors`; None
/// with no monitor.
pub fn geometry(
    space: Space,
    monitors: &[Monitor],
    inner: (f64, f64),
    scale: f64,
) -> Option<Geometry> {
    let desktop = desktop(space, monitors)?;
    let scale = valid_scale(scale);
    let (x, y, units_per_css, page_units_per_css) = match space {
        Space::Physical => {
            let primary = monitors
                .iter()
                .find(|m| m.primary)
                .or(monitors.first())
                .map_or(1.0, |m| valid_scale(m.scale));
            (inner.0, inner.1, scale, primary)
        }
        Space::Logical => (inner.0 / scale, inner.1 / scale, 1.0, 1.0),
    };
    Some(Geometry {
        desktop,
        x,
        y,
        units_per_css,
        page_units_per_css,
        at: 0.0,
    })
}

/// The geometry of a window whose page's top left is at `at` in logical pixels already (KWin's place on
/// Wayland), on `monitors`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn geometry_at_logical(monitors: &[Monitor], at: (f64, f64)) -> Option<Geometry> {
    geometry(Space::Logical, monitors, at, 1.0)
}

/// Why a window here cannot show its part of the desktop's picture, or None where it can. Wayland tells
/// no app where its windows are; KDE's KWin does, through its scripting (kwin.rs).
pub fn unavailable() -> Option<&'static str> {
    if wayland() && !crate::kwin::watch_here() {
        return Some(
            "Wayland doesn't tell Termpaper where its windows are, so the background stays in each window.",
        );
    }
    None
}

/// Whether the app's windows are Wayland ones (Linux with a Wayland display, GDK not made X11).
pub fn wayland() -> bool {
    cfg!(target_os = "linux")
        && std::env::var("GDK_BACKEND").map_or(true, |b| b.split(',').next() != Some("x11"))
        && std::env::var("WAYLAND_DISPLAY").is_ok_and(|d| !d.is_empty())
}

/// tao's monitors as `Monitor`s.
fn monitors(window: &tauri::WebviewWindow) -> Vec<Monitor> {
    let primary = window.primary_monitor().ok().flatten().map(|m| {
        (
            m.position().x,
            m.position().y,
            m.size().width,
            m.size().height,
        )
    });
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let (p, s) = (m.position(), m.size());
            Monitor {
                x: p.x as f64,
                y: p.y as f64,
                width: s.width as f64,
                height: s.height as f64,
                scale: m.scale_factor(),
                primary: primary == Some((p.x, p.y, s.width, s.height)),
            }
        })
        .collect()
}

/// `window`'s geometry now: None where its place cannot be known (`unavailable`), it is minimised (its
/// place then is none on the desktop: Windows puts it at -32000), or there is no monitor.
pub fn window_geometry(window: &tauri::WebviewWindow) -> Option<Geometry> {
    if unavailable().is_some() || window.is_minimized().unwrap_or(false) {
        return None;
    }
    let monitors = monitors(window);
    #[cfg(target_os = "linux")]
    if wayland() {
        // KWin's place, as its watch last reported it.
        let at = crate::kwin::watched_place(window.label())?;
        return geometry_at_logical(&monitors, (at.x, at.y));
    }
    let inner = window.inner_position().ok()?;
    let scale = window.scale_factor().unwrap_or(1.0);
    geometry(
        Space::here(),
        &monitors,
        (inner.x as f64, inner.y as f64),
        scale,
    )
}

/// The windows that watch their geometry (`screen_space_watch`), by label.
static WATCHING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn watching(label: &str) -> bool {
    crate::session::lock(&WATCHING)
        .as_ref()
        .is_some_and(|w| w.contains(label))
}

/// `window` moved, took a new size or scale: told its geometry, if it watches.
pub fn changed(window: &tauri::Window) {
    use tauri::Manager;
    if !watching(window.label()) {
        return;
    }
    if let Some(webview) = window.get_webview_window(window.label()) {
        tell(&webview);
    }
}

/// Tells `window` its geometry now (none: nothing is told).
pub fn tell(window: &tauri::WebviewWindow) {
    if let Some(g) = window_geometry(window) {
        send(window, g);
    }
}

/// Tells `window` geometry `g`.
fn send(window: &tauri::WebviewWindow, mut g: Geometry) {
    use tauri::Emitter;
    g.at = now_ms();
    let _ = window.emit_to(
        tauri::EventTarget::webview_window(window.label()),
        GEOMETRY_EVENT,
        g,
    );
}

/// `window`'s place could not be watched after all: `why`, for Settings (src/screen-space.ts).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn failed(window: &tauri::WebviewWindow, why: &str) {
    use tauri::Emitter;
    let _ = window.emit_to(
        tauri::EventTarget::webview_window(window.label()),
        FAILED_EVENT,
        why,
    );
}

/// What a drag's follower does after a tick (`mac`): goes on while the button is down (`down`: the
/// main thread's answer, None when it did not answer in time) and the drag is younger than `at_most`.
#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Follow {
    On,
    /// The button is up: the drag is over.
    Dropped,
    /// The main thread did not answer: it is held (logged, so a jump at the drop shows why).
    Blocked,
    /// Longer than any drag: given up.
    TooLong,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn follow_on(
    down: Option<bool>,
    elapsed: std::time::Duration,
    at_most: std::time::Duration,
) -> Follow {
    match down {
        None => Follow::Blocked,
        Some(false) => Follow::Dropped,
        Some(true) if elapsed > at_most => Follow::TooLong,
        Some(true) => Follow::On,
    }
}

/// Window `label` is gone: it watches no more.
pub fn forget(label: &str) {
    if let Some(w) = crate::session::lock(&WATCHING).as_mut() {
        w.remove(label);
    }
    #[cfg(target_os = "macos")]
    mac::forget(label);
}

/// The window's geometry now (null: it cannot be known, `unavailable`, or it is minimised).
/// On the main thread (not async), where GTK and AppKit are.
#[tauri::command]
pub fn screen_geometry(window: tauri::WebviewWindow) -> Option<Geometry> {
    window_geometry(&window).map(|mut g| {
        g.at = now_ms();
        g
    })
}

/// The window is told its geometry at each move, size and scale change (`on`), or no more. On KDE's
/// Wayland KWin is asked to report its moves (kwin.rs `watch`).
#[tauri::command]
pub fn screen_space_watch(window: tauri::WebviewWindow, on: bool) {
    let label = window.label().to_string();
    {
        let mut all = crate::session::lock(&WATCHING);
        let all = all.get_or_insert_with(HashSet::new);
        if on {
            all.insert(label.clone());
        } else {
            all.remove(&label);
        }
    }
    #[cfg(target_os = "linux")]
    if wayland() {
        crate::kwin::watch(window.clone(), on);
        return;
    }
    #[cfg(target_os = "macos")]
    if on {
        mac::observe(&window);
    }
    #[cfg(windows)]
    if on {
        win::observe(&window);
        win::share(&window);
    }
    if on {
        tell(&window);
    }
}

/// Windows: the window's place, as the window procedure has it at each WM_WINDOWPOSCHANGING (where the
/// window is about to be, a move's every step) and WM_WINDOWPOSCHANGED, written to memory shared with the
/// page (WebView2's shared buffer, posted to it as `{"termpaper":"screen-place"}`): four f64s, a count
/// odd while being written and even once written (0: nothing yet), then the page's top left in the
/// desktop's units (physical px), as `Geometry` has it. The page reads it in each frame it draws, so the
/// picture is drawn where the window is then (src/screen-space.ts `sharedPlace`).
#[cfg(windows)]
mod win {
    use std::sync::Mutex;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17,
        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
    };
    use windows::core::Interface;

    type SubclassProc = unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize;
    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(hwnd: isize, proc_: SubclassProc, id: usize, data: usize) -> i32;
        fn RemoveWindowSubclass(hwnd: isize, proc_: SubclassProc, id: usize) -> i32;
        fn DefSubclassProc(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    }
    #[link(name = "user32")]
    extern "system" {
        fn ClientToScreen(hwnd: isize, point: *mut Point) -> i32;
        fn GetWindowRect(hwnd: isize, rect: *mut WinRect) -> i32;
        fn IsIconic(hwnd: isize) -> i32;
    }
    const WM_NCDESTROY: u32 = 0x0082;
    const WM_WINDOWPOSCHANGING: u32 = 0x0046;
    const WM_WINDOWPOSCHANGED: u32 = 0x0047;
    #[cfg(feature = "dev-harness")]
    const WM_ENTERSIZEMOVE: u32 = 0x0231;
    #[cfg(feature = "dev-harness")]
    const WM_EXITSIZEMOVE: u32 = 0x0232;
    const SWP_NOMOVE: u32 = 0x0002;
    /// The subclass's id (frame.rs has its own).
    const ID: usize = 0x7470_7364;
    /// The shared memory's size: the count, x, y, and one spare f64.
    const SHARED_BYTES: u64 = 32;

    /// The windows observed, by their handle.
    static WINDOWS: Mutex<Vec<isize>> = Mutex::new(Vec::new());
    /// Each window's shared memory, by its handle: its address (written under this lock alone, and
    /// dropped from here before its buffer is let go).
    static PLACES: Mutex<Vec<(isize, usize)>> = Mutex::new(Vec::new());
    thread_local! {
        /// The shared buffers, by their window's handle: on the main thread, where WebView2 is.
        static BUFFERS: std::cell::RefCell<Vec<(isize, ICoreWebView2SharedBuffer)>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }

    #[repr(C)]
    struct WindowPos {
        hwnd: isize,
        after: isize,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct WinRect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    pub fn observe(window: &tauri::WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0 as isize;
        let mut all = crate::session::lock(&WINDOWS);
        if all.contains(&hwnd) {
            return;
        }
        if unsafe { SetWindowSubclass(hwnd, subclass, ID, 0) } != 0 {
            all.push(hwnd);
        }
    }

    /// The window's place shared with its page (a buffer made once a window, posted again to each page
    /// that watches: a page loaded again has lost it), with its place now. Where WebView2 has no shared
    /// buffers (a runtime before 1.0.1661), the page draws the latest place heard instead.
    pub fn share(window: &tauri::WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0 as isize;
        let label = window.label().to_string();
        let _ = window.with_webview(move |webview| {
            let made = (|| -> windows::core::Result<()> {
                let buffer = match BUFFERS.with(|b| {
                    b.borrow().iter().find(|(h, _)| *h == hwnd).map(|(_, b)| b.clone())
                }) {
                    Some(buffer) => buffer,
                    None => {
                        let env = webview.environment().cast::<ICoreWebView2Environment12>()?;
                        let buffer = unsafe { env.CreateSharedBuffer(SHARED_BYTES)? };
                        let mut mem: *mut u8 = std::ptr::null_mut();
                        unsafe { buffer.Buffer(&mut mem)? };
                        if mem.is_null() {
                            return Err(windows::core::Error::empty());
                        }
                        BUFFERS.with(|b| b.borrow_mut().push((hwnd, buffer.clone())));
                        crate::session::lock(&PLACES).push((hwnd, mem as usize));
                        buffer
                    }
                };
                write_client(hwnd);
                let core = unsafe { webview.controller().CoreWebView2()? }.cast::<ICoreWebView2_17>()?;
                unsafe {
                    core.PostSharedBufferToScript(
                        &buffer,
                        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                        windows::core::w!(r#"{"termpaper":"screen-place"}"#),
                    )
                }
            })();
            if let Err(e) = made {
                crate::applog::warn(&format!(
                    "screen space: window {label}'s place not shared with its page ({e}): it draws the place last heard"
                ));
            }
        });
    }

    /// Writes `hwnd`'s page place, `x`, `y`, to its shared memory, if it has one.
    fn write(hwnd: isize, x: f64, y: f64) {
        let places = crate::session::lock(&PLACES);
        let Some(&(_, mem)) = places.iter().find(|(h, _)| *h == hwnd) else {
            return;
        };
        let p = mem as *mut f64;
        use std::sync::atomic::{fence, Ordering};
        // SAFETY: the buffer's memory, SHARED_BYTES long, lives while it is in PLACES (under this lock).
        unsafe {
            let count = std::ptr::read_volatile(p);
            let count = if count.is_finite() && count >= 0.0 {
                count
            } else {
                0.0
            };
            let odd = count - count % 2.0 + 1.0;
            std::ptr::write_volatile(p, odd);
            fence(Ordering::SeqCst);
            std::ptr::write_volatile(p.add(1), x);
            std::ptr::write_volatile(p.add(2), y);
            fence(Ordering::SeqCst);
            std::ptr::write_volatile(p, odd + 1.0);
        }
    }

    /// Where the window's client area's top left is on the screen (the page's: `Geometry`'s place).
    fn client_origin(hwnd: isize) -> Option<(i32, i32)> {
        let mut at = Point::default();
        (unsafe { ClientToScreen(hwnd, &mut at) } != 0).then_some((at.x, at.y))
    }

    /// The window's page place now, written, unless it is minimised.
    fn write_client(hwnd: isize) {
        if unsafe { IsIconic(hwnd) } != 0 {
            return;
        }
        if let Some((x, y)) = client_origin(hwnd) {
            write(hwnd, x as f64, y as f64);
        }
    }

    unsafe extern "system" fn subclass(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _id: usize,
        _data: usize,
    ) -> isize {
        match msg {
            WM_WINDOWPOSCHANGING if lparam != 0 => {
                // Where the window is about to be (a move's step, before it is shown there): its page
                // as far from its frame's top left as now.
                let pos = &*(lparam as *const WindowPos);
                let mut frame = WinRect::default();
                if pos.flags & SWP_NOMOVE == 0
                    && pos.x > -32000
                    && IsIconic(hwnd) == 0
                    && GetWindowRect(hwnd, &mut frame) != 0
                {
                    if let Some((cx, cy)) = client_origin(hwnd) {
                        write(
                            hwnd,
                            (pos.x + cx - frame.left) as f64,
                            (pos.y + cy - frame.top) as f64,
                        );
                    }
                }
            }
            WM_WINDOWPOSCHANGED => {
                // Where it is, exactly, once the system has put it there.
                let answer = DefSubclassProc(hwnd, msg, wparam, lparam);
                write_client(hwnd);
                return answer;
            }
            WM_NCDESTROY => {
                RemoveWindowSubclass(hwnd, subclass, ID);
                crate::session::lock(&WINDOWS).retain(|h| *h != hwnd);
                crate::session::lock(&PLACES).retain(|(h, _)| *h != hwnd);
                BUFFERS.with(|b| b.borrow_mut().retain(|(h, _)| *h != hwnd));
            }
            _ => {}
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    /// For the dev harness: `super::white_columns`, from the desktop's own frames (DXGI Desktop Duplication,
    /// `duplication`); by one copy of the rows off the screen (GDI) where that cannot be had. Which read it
    /// was is the thread's `read_by`.
    #[cfg(feature = "dev-harness")]
    pub fn white_columns(x0: i32, x1: i32, rows: &[i32]) -> Vec<i32> {
        if let Some(columns) = super::duplication::white_columns(x0, x1, rows) {
            return columns;
        }
        super::duplication::note_read("gdi");
        gdi_white_columns(x0, x1, rows)
    }

    /// `white_columns` by GDI: the rows' block copied off the screen's DC. Each such copy is a read back from
    /// the compositor, as slow as it makes it (on 2026-11-29, 34 ms a copy on the owner's 4K desktop at 59 Hz).
    #[cfg(feature = "dev-harness")]
    fn gdi_white_columns(x0: i32, x1: i32, rows: &[i32]) -> Vec<i32> {
        #[link(name = "user32")]
        extern "system" {
            fn GetDC(hwnd: isize) -> isize;
            fn ReleaseDC(hwnd: isize, dc: isize) -> i32;
        }
        #[link(name = "gdi32")]
        extern "system" {
            fn CreateCompatibleDC(dc: isize) -> isize;
            fn CreateCompatibleBitmap(dc: isize, w: i32, h: i32) -> isize;
            fn SelectObject(dc: isize, object: isize) -> isize;
            fn DeleteDC(dc: isize) -> i32;
            fn DeleteObject(object: isize) -> i32;
            fn BitBlt(
                dest: isize,
                x: i32,
                y: i32,
                w: i32,
                h: i32,
                src: isize,
                sx: i32,
                sy: i32,
                rop: u32,
            ) -> i32;
            fn GetDIBits(
                dc: isize,
                bitmap: isize,
                start: u32,
                lines: u32,
                bits: *mut u8,
                info: *mut BitmapInfo,
                usage: u32,
            ) -> i32;
        }
        #[repr(C)]
        struct BitmapInfo {
            size: u32,
            width: i32,
            height: i32,
            planes: u16,
            bit_count: u16,
            compression: u32,
            size_image: u32,
            x_ppm: i32,
            y_ppm: i32,
            used: u32,
            important: u32,
            colors: [u32; 1],
        }
        const SRCCOPY: u32 = 0x00CC_0020;
        let width = (x1 - x0).max(1);
        let mut white = vec![true; width as usize];
        let (Some(&top), Some(&bottom)) = (rows.iter().min(), rows.iter().max()) else {
            return Vec::new();
        };
        let height = bottom - top + 1;
        unsafe {
            let screen = GetDC(0);
            let dc = CreateCompatibleDC(screen);
            let bitmap = CreateCompatibleBitmap(screen, width, height);
            // The rows' block in one copy: each copy off the screen is a read back from the compositor.
            let old = SelectObject(dc, bitmap);
            BitBlt(dc, 0, 0, width, height, screen, x0, top, SRCCOPY);
            SelectObject(dc, old);
            let mut bits = vec![0u8; (width * height * 4) as usize];
            let mut info = BitmapInfo {
                size: 40,
                width,
                height: -height,
                planes: 1,
                bit_count: 32,
                compression: 0,
                size_image: 0,
                x_ppm: 0,
                y_ppm: 0,
                used: 0,
                important: 0,
                colors: [0],
            };
            GetDIBits(
                dc,
                bitmap,
                0,
                height as u32,
                bits.as_mut_ptr(),
                &mut info,
                0,
            );
            for &y in rows {
                let row =
                    &bits[((y - top) * width * 4) as usize..((y - top + 1) * width * 4) as usize];
                for (i, px) in row.chunks(4).enumerate() {
                    if px[0] < 200 || px[1] < 200 || px[2] < 200 {
                        white[i] = false;
                    }
                }
            }
            DeleteObject(bitmap);
            DeleteDC(dc);
            ReleaseDC(0, screen);
        }
        white
            .iter()
            .enumerate()
            .filter(|(_, w)| **w)
            .map(|(i, _)| x0 + i as i32)
            .collect()
    }

    /// For the dev harness: a drag's start or end as the system's move loop sends them (to this
    /// window's procedure, from the caller's thread).
    #[cfg(feature = "dev-harness")]
    pub fn send_move_loop(window: &tauri::WebviewWindow, start: bool) {
        #[link(name = "user32")]
        extern "system" {
            #[link_name = "SendMessageW"]
            fn send(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
        }
        if let Ok(hwnd) = window.hwnd() {
            let msg = if start {
                WM_ENTERSIZEMOVE
            } else {
                WM_EXITSIZEMOVE
            };
            unsafe { send(hwnd.0 as isize, msg, 0, 0) };
        }
    }
}

/// For the dev harness, on Windows: the screen read from the desktop's own frames, by DXGI Desktop
/// Duplication: each frame the compositor makes is handed over as a GPU texture, kept (a GPU copy), and the
/// rows asked for are copied from it to memory. A read waits at most for the next frame, never for a read
/// back from the compositor as GDI's copy off the screen's DC does (which grew to two frames a copy on the
/// owner's desktop: too few readings for a 400 ms drag). It takes no focus, opens no window and draws no
/// border. Each thread keeps its own duplication (a reader thread its own); one that cannot be made, or is
/// lost (a mode change, a secure desktop), is made again once, then the caller falls back to GDI.
#[cfg(all(windows, feature = "dev-harness"))]
mod duplication {
    use std::cell::{Cell, RefCell};
    use windows::core::Interface;
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BOX,
        D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_FLAG, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ,
        D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, D3D11_USAGE_STAGING,
    };
    use windows::Win32::Graphics::Dxgi::Common::{
        DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_MODE_ROTATION_IDENTITY, DXGI_MODE_ROTATION_UNSPECIFIED,
        DXGI_SAMPLE_DESC,
    };
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication, IDXGIResource,
        DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
    };

    /// One output's duplication: its device, the last frame (a GPU copy) and where the output is on the
    /// desktop.
    struct Dup {
        context: ID3D11DeviceContext,
        device: ID3D11Device,
        dup: IDXGIOutputDuplication,
        frame: Option<ID3D11Texture2D>,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    thread_local! {
        static DUP: RefCell<Option<Dup>> = const { RefCell::new(None) };
        /// Tries left to make one (made again once after a loss, then GDI).
        static TRIES: Cell<u32> = const { Cell::new(2) };
        static LAST: Cell<&'static str> = const { Cell::new("none") };
    }

    /// How this thread's last read was had: "dxgi", "gdi" or "none".
    pub fn last_read() -> &'static str {
        LAST.with(Cell::get)
    }

    pub fn note_read(how: &'static str) {
        LAST.with(|l| l.set(how));
    }

    fn failed() -> windows::core::Error {
        windows::core::Error::from_hresult(windows::core::HRESULT(-1))
    }

    /// The duplication of the output that holds the point (x, y), on its own adapter's device.
    fn make(x: i32, y: i32) -> windows::core::Result<Dup> {
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
            let mut a = 0;
            while let Ok(adapter) = factory.EnumAdapters1(a) {
                a += 1;
                let mut o = 0;
                while let Ok(output) = adapter.EnumOutputs(o) {
                    o += 1;
                    let desc = output.GetDesc()?;
                    let r = desc.DesktopCoordinates;
                    if !(x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
                        continue;
                    }
                    if desc.Rotation != DXGI_MODE_ROTATION_IDENTITY
                        && desc.Rotation != DXGI_MODE_ROTATION_UNSPECIFIED
                    {
                        return Err(failed());
                    }
                    let mut device = None;
                    let mut context = None;
                    D3D11CreateDevice(
                        &adapter,
                        D3D_DRIVER_TYPE_UNKNOWN,
                        HMODULE::default(),
                        D3D11_CREATE_DEVICE_FLAG(0),
                        None,
                        D3D11_SDK_VERSION,
                        Some(&mut device),
                        None,
                        Some(&mut context),
                    )?;
                    let (Some(device), Some(context)) = (device, context) else {
                        return Err(failed());
                    };
                    let output1: IDXGIOutput1 = output.cast()?;
                    let dup = output1.DuplicateOutput(&device)?;
                    return Ok(Dup {
                        context,
                        device,
                        dup,
                        frame: None,
                        left: r.left,
                        top: r.top,
                        right: r.right,
                        bottom: r.bottom,
                    });
                }
            }
            Err(failed())
        }
    }

    /// The next frame, if one comes within `wait_ms`, kept as the last (a GPU copy); Ok(false) for none.
    fn next(d: &mut Dup, wait_ms: u32) -> windows::core::Result<bool> {
        unsafe {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource: Option<IDXGIResource> = None;
            match d.dup.AcquireNextFrame(wait_ms, &mut info, &mut resource) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(false),
                Err(e) => return Err(e),
            }
            let kept = (|| -> windows::core::Result<()> {
                let Some(resource) = resource else {
                    return Ok(());
                };
                let texture: ID3D11Texture2D = resource.cast()?;
                if d.frame.is_none() {
                    let mut desc = D3D11_TEXTURE2D_DESC::default();
                    texture.GetDesc(&mut desc);
                    desc.Usage = D3D11_USAGE_DEFAULT;
                    desc.BindFlags = 0;
                    desc.CPUAccessFlags = 0;
                    desc.MiscFlags = 0;
                    let mut copy = None;
                    d.device.CreateTexture2D(&desc, None, Some(&mut copy))?;
                    d.frame = copy;
                }
                if let Some(frame) = &d.frame {
                    d.context.CopyResource(frame, &texture);
                }
                Ok(())
            })();
            d.dup.ReleaseFrame()?;
            kept.map(|()| true)
        }
    }

    /// The rows' block (x0..x0 + width, top..=bottom) from the last frame, as BGRA bytes, `width` a row.
    fn block(
        d: &Dup,
        x0: i32,
        width: i32,
        top: i32,
        bottom: i32,
    ) -> windows::core::Result<Vec<u8>> {
        let height = bottom - top + 1;
        unsafe {
            let Some(frame) = &d.frame else {
                return Err(failed());
            };
            let desc = D3D11_TEXTURE2D_DESC {
                Width: width as u32,
                Height: height as u32,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_STAGING,
                BindFlags: 0,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                MiscFlags: 0,
            };
            let mut staging = None;
            d.device.CreateTexture2D(&desc, None, Some(&mut staging))?;
            let Some(staging) = staging else {
                return Err(failed());
            };
            let area = D3D11_BOX {
                left: (x0 - d.left) as u32,
                top: (top - d.top) as u32,
                front: 0,
                right: (x0 - d.left + width) as u32,
                bottom: (top - d.top + height) as u32,
                back: 1,
            };
            d.context
                .CopySubresourceRegion(&staging, 0, 0, 0, 0, frame, 0, Some(&area));
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            d.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let row_bytes = width as usize * 4;
            let mut out = vec![0u8; row_bytes * height as usize];
            for row in 0..height as usize {
                let from = (mapped.pData as *const u8).add(row * mapped.RowPitch as usize);
                std::ptr::copy_nonoverlapping(
                    from,
                    out.as_mut_ptr().add(row * row_bytes),
                    row_bytes,
                );
            }
            d.context.Unmap(&staging, 0);
            Ok(out)
        }
    }

    /// `super::white_columns` from the desktop's frames: the latest frame, waiting up to two frames for a
    /// new one; None where none can be had (the caller reads by GDI).
    pub fn white_columns(x0: i32, x1: i32, rows: &[i32]) -> Option<Vec<i32>> {
        let (Some(&top), Some(&bottom)) = (rows.iter().min(), rows.iter().max()) else {
            return Some(Vec::new());
        };
        let width = (x1 - x0).max(1);
        DUP.with(|cell| {
            let mut slot = cell.borrow_mut();
            for _ in 0..2 {
                if slot.as_ref().is_some_and(|d| {
                    x0 < d.left || x0 + width > d.right || top < d.top || bottom >= d.bottom
                }) {
                    *slot = None;
                }
                if slot.is_none() {
                    if TRIES.with(Cell::get) == 0 {
                        return None;
                    }
                    TRIES.with(|t| t.set(t.get() - 1));
                    *slot = Some(make(x0, top).ok()?);
                }
                let d = slot.as_mut()?;
                // (a new duplication's first frame is the whole desktop: waited for; after it, the next one
                // if it comes within two frames, else the last, the screen unchanged)
                let wait = if d.frame.is_none() { 500 } else { 33 };
                match next(d, wait).and_then(|_| block(d, x0, width, top, bottom)) {
                    Ok(bits) => {
                        note_read("dxgi");
                        let mut white = vec![true; width as usize];
                        for &y in rows {
                            let at = ((y - top) * width * 4) as usize;
                            let row = &bits[at..at + width as usize * 4];
                            for (i, px) in row.chunks(4).enumerate() {
                                if px[0] < 200 || px[1] < 200 || px[2] < 200 {
                                    white[i] = false;
                                }
                            }
                        }
                        return Some(
                            white
                                .iter()
                                .enumerate()
                                .filter(|(_, w)| **w)
                                .map(|(i, _)| x0 + i as i32)
                                .collect(),
                        );
                    }
                    // (lost: made again, once)
                    Err(_) => *slot = None,
                }
            }
            None
        })
    }
}

/// For the dev harness: how this thread's last `white_columns` read the screen: "dxgi" (the desktop's
/// frames), "gdi" (copies off the screen), or "none" (not read, or not on Windows).
#[cfg(feature = "dev-harness")]
pub fn read_by() -> &'static str {
    #[cfg(windows)]
    {
        duplication::last_read()
    }
    #[cfg(not(windows))]
    {
        "none"
    }
}

/// For the dev harness: what the screen shows along a few rows, read off the screen itself (what reached it,
/// not what Termpaper meant to draw): the columns, in screen px, where every row of `rows` is near white,
/// between `x0` and `x1` (Windows; None elsewhere). The screen-space image's grid lines are such columns,
/// and stay put on the screen while a window over them moves, if its picture keeps up.
#[cfg(feature = "dev-harness")]
pub fn white_columns(x0: i32, x1: i32, rows: &[i32]) -> Option<Vec<i32>> {
    #[cfg(windows)]
    {
        Some(win::white_columns(x0, x1, rows))
    }
    #[cfg(not(windows))]
    {
        let _ = (x0, x1, rows);
        None
    }
}

/// For the dev harness: a drag's start (`start`) or end as Windows' move loop sends them to the window
/// (`win`), so a measured drag is one as the system has it; nothing elsewhere.
#[cfg(feature = "dev-harness")]
pub fn harness_drag(window: &tauri::WebviewWindow, start: bool) {
    #[cfg(windows)]
    win::send_move_loop(window, start);
    #[cfg(not(windows))]
    let _ = (window, start);
}

/// macOS: a drag followed from the window server (the module's doc).
#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
        /// A CGRect as its four doubles: x, y, width, height (spawn/app.rs declares it so too).
        fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut [f64; 4])
            -> bool;
        static kCGWindowBounds: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFRelease(object: *const c_void);
    }
    /// kCGWindowListOptionIncludingWindow: the one window named.
    const INCLUDING_WINDOW: u32 = 1 << 3;
    /// How often a drag is followed (twice a frame: a place read just after a frame starts is not a
    /// frame old by the next, so each frame draws a place at most half a frame old), and for how long at
    /// most.
    const EVERY: Duration = Duration::from_millis(8);
    const AT_MOST: Duration = Duration::from_secs(120);

    /// Each window's observer of its drags' starts (NSNotificationCenter's token), by label.
    static OBSERVERS: Mutex<Option<HashMap<String, usize>>> = Mutex::new(None);
    /// The windows whose drag is being followed.
    static FOLLOWING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

    /// The window server's place for window `number`: its frame's top left, in points from the primary
    /// display's top left (as tao's places are). Its own window's bounds need no permission.
    fn server_origin(number: u32) -> Option<(f64, f64)> {
        unsafe {
            let list = CGWindowListCopyWindowInfo(INCLUDING_WINDOW, number);
            if list.is_null() {
                return None;
            }
            let mut rect = [0.0f64; 4];
            let found = CFArrayGetCount(list) > 0 && {
                let info = CFArrayGetValueAtIndex(list, 0);
                let bounds = CFDictionaryGetValue(info, kCGWindowBounds);
                !bounds.is_null() && CGRectMakeWithDictionaryRepresentation(bounds, &mut rect)
            };
            CFRelease(list);
            found.then_some((rect[0], rect[1]))
        }
    }

    /// Whether the left mouse button is down. On the main thread.
    fn button_down() -> bool {
        let pressed: usize = unsafe { msg_send![class!(NSEvent), pressedMouseButtons] };
        pressed & 1 != 0
    }

    /// Follows `window`'s drags from their start (NSWindowWillMoveNotification), once a window. On the
    /// main thread (a command that is not async).
    pub fn observe(window: &tauri::WebviewWindow) {
        let label = window.label().to_string();
        if crate::session::lock(&OBSERVERS)
            .as_ref()
            .is_some_and(|o| o.contains_key(&label))
        {
            return;
        }
        let Ok(ns) = window.ns_window() else { return };
        let watched = window.clone();
        let block = block2::RcBlock::new(move |_note: *mut AnyObject| follow(watched.clone()));
        let name = objc2_foundation::NSString::from_str("NSWindowWillMoveNotification");
        let token: *mut AnyObject = unsafe {
            let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
            msg_send![center, addObserverForName: &*name, object: ns as *mut AnyObject, queue: std::ptr::null_mut::<AnyObject>(), usingBlock: &*block]
        };
        if !token.is_null() {
            crate::session::lock(&OBSERVERS)
                .get_or_insert_with(HashMap::new)
                .insert(label, token as usize);
        }
    }

    /// Window `label` is gone: its observer goes (the center holds it until then).
    pub fn forget(label: &str) {
        let token = crate::session::lock(&OBSERVERS)
            .as_mut()
            .and_then(|o| o.remove(label));
        if let Some(token) = token {
            unsafe {
                let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
                let _: () = msg_send![center, removeObserver: token as *mut AnyObject];
            }
        }
    }

    /// A drag of `window` began: its place read from the window server at each frame, and told, until the
    /// button is up (then its place as AppKit has it). On the main thread.
    fn follow(window: tauri::WebviewWindow) {
        let label = window.label().to_string();
        if !super::watching(&label) {
            return;
        }
        if !crate::session::lock(&FOLLOWING)
            .get_or_insert_with(HashSet::new)
            .insert(label.clone())
        {
            return;
        }
        let Ok(ns) = window.ns_window() else {
            stop(&label);
            return;
        };
        let number: isize = unsafe { msg_send![ns as *mut AnyObject, windowNumber] };
        let number = number as u32;
        // The page's top left against the frame's, in points: the same all through the drag.
        let scale = window.scale_factor().unwrap_or(1.0);
        let offset = window
            .inner_position()
            .ok()
            .zip(server_origin(number))
            .map(|(inner, at)| (inner.x as f64 / scale - at.0, inner.y as f64 / scale - at.1));
        let Some(offset) = offset else {
            stop(&label);
            return;
        };
        // The monitors do not change in a drag: taken once, so a tick is one window server read.
        let monitors = std::sync::Arc::new(super::monitors(&window));
        std::thread::spawn(move || {
            let started = Instant::now();
            loop {
                std::thread::sleep(EVERY);
                let (tx, rx) = std::sync::mpsc::channel();
                let on_main = window.clone();
                let monitors = monitors.clone();
                let asked = window.run_on_main_thread(move || {
                    if let Some(at) = server_origin(number) {
                        let place = (at.0 + offset.0, at.1 + offset.1);
                        if let Some(g) =
                            super::geometry(super::Space::Logical, &monitors, place, 1.0)
                        {
                            super::send(&on_main, g);
                        }
                    }
                    let _ = tx.send(button_down());
                });
                let down = asked
                    .ok()
                    .and_then(|_| rx.recv_timeout(Duration::from_secs(1)).ok());
                match super::follow_on(down, started.elapsed(), AT_MOST) {
                    super::Follow::On => continue,
                    super::Follow::Dropped => {}
                    why => crate::applog::warn(&format!(
                        "screen space: window {}'s drag no longer followed ({why:?} after {:.1} s): its background catches up at the drop",
                        window.label(),
                        started.elapsed().as_secs_f64()
                    )),
                }
                break;
            }
            let last = window.clone();
            let _ = window.run_on_main_thread(move || {
                super::tell(&last);
                stop(last.label());
            });
        });
    }

    fn stop(label: &str) {
        if let Some(f) = crate::session::lock(&FOLLOWING).as_mut() {
            f.remove(label);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(x: f64, y: f64, width: f64, height: f64, scale: f64, primary: bool) -> Monitor {
        Monitor {
            x,
            y,
            width,
            height,
            scale,
            primary,
        }
    }

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_drag_is_followed_while_the_button_is_down_and_no_longer() {
        use std::time::Duration;
        let most = Duration::from_secs(120);
        assert_eq!(
            follow_on(Some(true), Duration::from_secs(3), most),
            Follow::On
        );
        assert_eq!(
            follow_on(Some(false), Duration::from_millis(16), most),
            Follow::Dropped
        );
        // The main thread held: not followed blind.
        assert_eq!(
            follow_on(None, Duration::from_secs(1), most),
            Follow::Blocked
        );
        assert_eq!(
            follow_on(Some(true), Duration::from_secs(121), most),
            Follow::TooLong
        );
    }

    #[test]
    fn one_monitor_is_the_desktop() {
        let m = [monitor(0.0, 0.0, 1920.0, 1080.0, 1.0, true)];
        let g = geometry(Space::Physical, &m, (100.0, 50.0), 1.0).unwrap();
        assert_eq!(g.desktop, rect(0.0, 0.0, 1920.0, 1080.0));
        assert_eq!(
            (g.x, g.y, g.units_per_css, g.page_units_per_css),
            (100.0, 50.0, 1.0, 1.0)
        );
    }

    #[test]
    fn the_desktop_is_every_monitor_bounding_box() {
        // Two side by side, the second lower and shorter: the box is the tallest's height from the top.
        let m = [
            monitor(0.0, 0.0, 1920.0, 1080.0, 1.0, true),
            monitor(1920.0, 200.0, 1280.0, 1024.0, 1.0, false),
        ];
        assert_eq!(
            desktop(Space::Physical, &m),
            Some(rect(0.0, 0.0, 3200.0, 1224.0))
        );
    }

    #[test]
    fn negative_offsets_start_the_box() {
        // A monitor left of the primary one, and one above it (Windows' and AppKit's places both go negative).
        let m = [
            monitor(0.0, 0.0, 1920.0, 1080.0, 1.0, true),
            monitor(-2560.0, -300.0, 2560.0, 1440.0, 1.0, false),
            monitor(0.0, -1080.0, 1920.0, 1080.0, 1.0, false),
        ];
        assert_eq!(
            desktop(Space::Physical, &m),
            Some(rect(-2560.0, -1080.0, 4480.0, 2220.0))
        );
        // A window on the left monitor has its place there, as Windows gives it.
        let g = geometry(Space::Physical, &m, (-2000.0, 100.0), 1.0).unwrap();
        assert_eq!((g.x, g.y), (-2000.0, 100.0));
    }

    #[test]
    fn windows_mixed_dpi_stays_in_physical_pixels() {
        // A 4K monitor at 150% (primary) and a 1080p one at 100% to its right, as Windows lays them out:
        // side by side in physical pixels.
        let m = [
            monitor(0.0, 0.0, 3840.0, 2160.0, 1.5, true),
            monitor(3840.0, 0.0, 1920.0, 1080.0, 1.0, false),
        ];
        assert_eq!(
            desktop(Space::Physical, &m),
            Some(rect(0.0, 0.0, 5760.0, 2160.0))
        );
        // On the 4K one a CSS px is 1.5 of them; on the other, 1. The page is laid out at the primary's.
        let on_4k = geometry(Space::Physical, &m, (300.0, 150.0), 1.5).unwrap();
        assert_eq!(
            (on_4k.x, on_4k.units_per_css, on_4k.page_units_per_css),
            (300.0, 1.5, 1.5)
        );
        let on_1080 = geometry(Space::Physical, &m, (4000.0, 100.0), 1.0).unwrap();
        assert_eq!(
            (on_1080.x, on_1080.units_per_css, on_1080.page_units_per_css),
            (4000.0, 1.0, 1.5)
        );
    }

    #[test]
    fn mac_mixed_dpi_is_turned_back_into_points() {
        // A Retina built-in screen (1512 x 982 points at 2x, primary) and an external 1920 x 1080 at 1x
        // to its left, a little higher: tao gives each screen's place times its own scale.
        let m = [
            monitor(0.0, 0.0, 3024.0, 1964.0, 2.0, true),
            monitor(-1920.0, -200.0, 1920.0, 1080.0, 1.0, false),
        ];
        assert_eq!(
            desktop(Space::Logical, &m),
            Some(rect(-1920.0, -200.0, 3432.0, 1182.0))
        );
        // A window on the Retina screen at (100, 80) points: tao's place is 200, 160 at its scale of 2.
        let g = geometry(Space::Logical, &m, (200.0, 160.0), 2.0).unwrap();
        assert_eq!(
            (g.x, g.y, g.units_per_css, g.page_units_per_css),
            (100.0, 80.0, 1.0, 1.0)
        );
        // And one on the external screen, at its scale of 1.
        let g = geometry(Space::Logical, &m, (-1500.0, -100.0), 1.0).unwrap();
        assert_eq!((g.x, g.y), (-1500.0, -100.0));
    }

    #[test]
    fn linux_scale_is_divided_out() {
        // X11 at 2x: GDK's logical places times 2.
        let m = [
            monitor(0.0, 0.0, 3840.0, 2160.0, 2.0, true),
            monitor(3840.0, 0.0, 3840.0, 2160.0, 2.0, false),
        ];
        let g = geometry(Space::Logical, &m, (400.0, 200.0), 2.0).unwrap();
        assert_eq!(g.desktop, rect(0.0, 0.0, 3840.0, 1080.0));
        assert_eq!((g.x, g.y, g.units_per_css), (200.0, 100.0, 1.0));
    }

    #[test]
    fn kwin_places_are_logical_already() {
        let m = [
            monitor(0.0, 0.0, 2560.0, 1440.0, 1.0, true),
            // At 2x, logically 1920 x 1080 at 2560, 0: tao's places are logical times the scale.
            monitor(5120.0, 0.0, 3840.0, 2160.0, 2.0, false),
        ];
        let g = geometry_at_logical(&m, (2700.0, 40.0)).unwrap();
        assert_eq!(g.desktop, rect(0.0, 0.0, 4480.0, 1440.0));
        assert_eq!((g.x, g.y, g.units_per_css), (2700.0, 40.0, 1.0));
    }

    #[test]
    fn no_monitor_is_no_geometry() {
        assert_eq!(geometry(Space::Physical, &[], (0.0, 0.0), 1.0), None);
        // Nor one with no size (a monitor going away).
        let m = [monitor(0.0, 0.0, 0.0, 0.0, 1.0, true)];
        assert_eq!(geometry(Space::Logical, &m, (0.0, 0.0), 1.0), None);
    }

    #[test]
    fn a_nonsense_scale_is_one() {
        let m = [monitor(0.0, 0.0, 1920.0, 1080.0, 0.0, true)];
        let g = geometry(Space::Logical, &m, (10.0, 20.0), f64::NAN).unwrap();
        assert_eq!(g.desktop, rect(0.0, 0.0, 1920.0, 1080.0));
        assert_eq!((g.x, g.y), (10.0, 20.0));
    }

    #[test]
    fn the_primary_monitor_need_not_be_first() {
        let m = [
            monitor(-1920.0, 0.0, 1920.0, 1080.0, 1.25, false),
            monitor(0.0, 0.0, 2560.0, 1440.0, 1.75, true),
        ];
        let g = geometry(Space::Physical, &m, (0.0, 0.0), 1.25).unwrap();
        assert_eq!(g.page_units_per_css, 1.75);
    }
}
