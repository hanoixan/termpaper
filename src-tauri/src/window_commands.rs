//! The window commands: maximized, corners, opacity, frame and the platform's facts a window starts
//! with, and the primary selection.

use super::*;

/// Whether the window is maximized. The frontend asks this, not Tauri's `isMaximized`. On macOS
/// it is the window's frame against its screen's (`zoom`): tao's `is_maximized` changes the
/// borderless window's style mask for a moment, which ended WebKit's hover and slider drags at every
/// window-state save (every two seconds) and took the keyboard. Sync, so it runs on the main thread.
#[tauri::command]
pub(super) fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    return keeping_keyboard(&window, mac_zoom::is_maximized);
    #[cfg(not(target_os = "macos"))]
    keeping_keyboard(&window, |w| w.is_maximized()).map_err(|e| e.to_string())
}

/// Whether the corners the page rounds (Linux, src/chrome.ts) are square now: the window is maximized,
/// full screen, or tiled (snapped to half the screen, where GNOME's own windows are square, libadwaita's
/// `.tiled`). Elsewhere the system rounds the corners, and this is `window_is_maximized`.
#[tauri::command]
pub(super) fn window_corners_square(window: tauri::WebviewWindow) -> Result<bool, String> {
    #[cfg(target_os = "linux")]
    {
        use gtk::gdk::WindowState;
        use gtk::prelude::{GtkWindowExt, WidgetExt};
        let gtk_window = window.gtk_window().map_err(|e| e.to_string())?;
        let edges = WindowState::FULLSCREEN | WindowState::TILED;
        let state = gtk_window.window().map(|w| w.state());
        Ok(gtk_window.is_maximized() || state.is_some_and(|s| s.intersects(edges)))
    }
    #[cfg(not(target_os = "linux"))]
    window_is_maximized(window)
}

/// Maximizes the window, or gives it its size back. The frontend does this, not Tauri's
/// `maximize`/`unmaximize`: on macOS by its frame alone (`zoom`), never its style mask.
#[tauri::command]
pub(super) fn window_set_maximized(
    window: tauri::WebviewWindow,
    maximized: bool,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return keeping_keyboard(&window, |w| mac_zoom::set_maximized(w, maximized));
    #[cfg(not(target_os = "macos"))]
    keeping_keyboard(&window, |w| {
        if maximized {
            w.maximize()
        } else {
            w.unmaximize()
        }
    })
    .map_err(|e| e.to_string())
}

/// macOS: maximizing by the window's frame (`zoom`), with AppKit, never through tao (whose zoom
/// calls change the borderless window's style mask).
#[cfg(target_os = "macos")]
pub(super) mod mac_zoom {
    use crate::zoom::{self, Rect, Zoom};
    use objc2::msg_send;
    use objc2::runtime::{AnyObject, Bool};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// Each window's maximized state, by label.
    static ZOOMS: Mutex<Option<HashMap<String, Zoom>>> = Mutex::new(None);

    fn rect(r: NSRect) -> Rect {
        Rect {
            x: r.origin.x,
            y: r.origin.y,
            width: r.size.width,
            height: r.size.height,
        }
    }

    /// The window's NSWindow, its frame and its screen's visible frame (the main screen's when it
    /// is on none).
    fn frames(window: &tauri::WebviewWindow) -> Result<(*mut AnyObject, Rect, Rect), String> {
        let ns_window = window.ns_window().map_err(|e| e.to_string())? as *mut AnyObject;
        // SAFETY (the messages below): the window's live NSWindow and its NSScreen, on the main thread
        // (the commands that call this are sync); each selector is one AppKit has, with its own types.
        let frame: NSRect = unsafe { msg_send![ns_window, frame] };
        let mut screen: *mut AnyObject = unsafe { msg_send![ns_window, screen] };
        if screen.is_null() {
            screen = unsafe { msg_send![objc2::class!(NSScreen), mainScreen] };
        }
        if screen.is_null() {
            return Err("the window is on no screen".into());
        }
        let visible: NSRect = unsafe { msg_send![screen, visibleFrame] };
        Ok((ns_window, rect(frame), rect(visible)))
    }

    pub fn is_maximized(window: &tauri::WebviewWindow) -> Result<bool, String> {
        let (_, frame, visible) = frames(window)?;
        Ok(zoom::fills(frame, visible))
    }

    pub fn set_maximized(window: &tauri::WebviewWindow, maximized: bool) -> Result<(), String> {
        let (ns_window, frame, visible) = frames(window)?;
        let target = {
            let mut zooms = crate::session::lock(&ZOOMS);
            zooms
                .get_or_insert_with(HashMap::new)
                .entry(window.label().to_string())
                .or_default()
                .target(maximized, frame, visible)
        };
        if let Some(to) = target {
            let to = NSRect::new(NSPoint::new(to.x, to.y), NSSize::new(to.width, to.height));
            // As macOS's own zoom: animated.
            // SAFETY: the live NSWindow from `frames`, on the main thread.
            let _: () = unsafe {
                msg_send![ns_window, setFrame: to, display: Bool::YES, animate: Bool::YES]
            };
        }
        Ok(())
    }

    /// Whether the window's corners are square: only while it is full screen (the green button's, View >
    /// Enter Full Screen, Ctrl+Cmd+F), as macOS's own windows are. One that fills the screen (this
    /// maximize, Window > Fill) keeps its round corners, as macOS's zoomed windows do.
    pub fn square(window: &tauri::WebviewWindow) -> bool {
        const NS_WINDOW_STYLE_MASK_FULL_SCREEN: u64 = 1 << 14;
        let Ok(ns_window) = window.ns_window() else {
            return false;
        };
        // SAFETY: the window's live NSWindow; `styleMask` takes nothing and returns an integer.
        let mask: u64 = unsafe { msg_send![ns_window as *mut AnyObject, styleMask] };
        mask & NS_WINDOW_STYLE_MASK_FULL_SCREEN != 0
    }
}

/// Runs `f` (on the main thread) and gives the keyboard back to whatever had it.
///
/// On macOS, tao's `is_zoomed` (behind `is_maximized`, and run by `maximize` and
/// `unmaximize` too) briefly adds a title bar to the borderless window, and its
/// `set_style_mask` then makes tao's own view the window's first responder. That
/// view is not the webview: every key after it beeps and reaches no pane until
/// the next click (tao 0.34). Elsewhere `f` simply runs.
fn keeping_keyboard<R>(
    window: &tauri::WebviewWindow,
    f: impl FnOnce(&tauri::WebviewWindow) -> R,
) -> R {
    #[cfg(target_os = "macos")]
    {
        use objc2::msg_send;
        use objc2::runtime::{AnyObject, Bool};
        let Ok(ns_window) = window.ns_window() else {
            return f(window);
        };
        let ns_window = ns_window as *mut AnyObject;
        // SAFETY (the three messages): the window's live NSWindow, on the main thread; `before` is a
        // responder the window held a moment ago, given back to it.
        let before: *mut AnyObject = unsafe { msg_send![ns_window, firstResponder] };
        let result = f(window);
        let after: *mut AnyObject = unsafe { msg_send![ns_window, firstResponder] };
        if !before.is_null() && after != before {
            let _: Bool = unsafe { msg_send![ns_window, makeFirstResponder: before] };
        }
        result
    }
    #[cfg(not(target_os = "macos"))]
    f(window)
}

/// Sets the whole window's opacity (Settings > Window opacity): Windows (a layered window), macOS
/// (the NSWindow's alpha) and Linux (GTK paints the window at it, `window_opacity::set`; Settings
/// leaves the slider out where nothing would show it, `window_platform`). Runs on the main
/// thread (a command that is not async).
#[tauri::command]
pub(super) fn set_window_opacity(window: tauri::WebviewWindow, opacity: f64) -> Result<(), String> {
    let opacity = opacity.clamp(0.0, 1.0);
    #[cfg(target_os = "macos")]
    {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        let ns_window = window.ns_window().map_err(|e| e.to_string())? as *mut AnyObject;
        // SAFETY: the window's live NSWindow, on the main thread; `setAlphaValue:` takes a CGFloat.
        let _: () = unsafe { msg_send![ns_window, setAlphaValue: opacity] };
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::Cast;
        let gtk_window = window.gtk_window().map_err(|e| e.to_string())?;
        window_opacity::set(gtk_window.upcast_ref(), opacity);
    }
    #[cfg(windows)]
    {
        use crate::platform::win::{GetWindowLongPtrW, SetWindowLongPtrW};
        extern "system" {
            fn SetLayeredWindowAttributes(hwnd: isize, cr_key: u32, alpha: u8, flags: u32) -> i32;
        }
        const GWL_EXSTYLE: i32 = -20;
        const WS_EX_LAYERED: isize = 0x80000;
        const LWA_ALPHA: u32 = 0x02;

        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        // SAFETY: plain Win32 calls on the window's own HWND, on the thread that made it.
        let ok = unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style | WS_EX_LAYERED);
            let alpha = (opacity * 255.0) as u8;
            SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA)
        };
        if ok == 0 {
            return Err(format!(
                "the window's opacity was not set: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

/// What a window can do here, for the frontend at its start.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WindowPlatform {
    /// The window's opacity shows, so Settings offers it: always on Windows and macOS; on Linux where a
    /// compositor draws it (`window_opacity::shows`).
    window_opacity: bool,
    /// The system has a primary selection (Linux), which the panes take and paste
    /// (src/primary-selection.ts).
    primary_selection: bool,
    /// The panes' scroll bar as the platform has its own (src/scroll-bar.ts).
    scrollbar: scrollbar::Metrics,
    /// `TERMPAPER_TRACE_FRAMES=1` in the app's environment: the frame-timing log (src/frame-trace.ts).
    trace_frames: bool,
    /// `TERMPAPER_NO_MINI_SPLIT=1`: no mini split, to tell its part in a stall (src/mini-split.ts).
    no_mini_split: bool,
    /// `TERMPAPER_REPRO_SPLIT_WHEEL=1` in a run with a profile of its own: the split pane wheel-up, run by
    /// the app (src/repro-split-wheel.ts; `repro_split_wheel`).
    repro_split_wheel: bool,
    /// The theme's mode and the platform's chrome colors for it, an active window's and an inactive one's,
    /// `{ active, inactive, theme }` (src/chrome.ts, src/theme.ts; `chrome::state`).
    chrome: serde_json::Value,
    /// The corner radius the page rounds the window by, in CSS px: the Linux desktop's where its
    /// transparent corners show, else 0 (the system rounds them, or they are square; `chrome::page_radius`).
    /// None in the system's frame: the window manager rounds a decorated window.
    window_radius: f64,
    /// The run's window frame and the room it leaves the tab strip (`frame::metrics`; again, after a
    /// resize, `window_frame`).
    frame: frame::Metrics,
    /// Windows 11 22H2 and later in the system's frame: the frame can have Mica under the strip
    /// (`window_set_mica`).
    mica: bool,
    /// KDE on Wayland: KWin places a window and tells its place (`kwin`); the app does neither.
    kwin: bool,
    /// Why Settings' Screen space cannot be had here (screen_space.rs `unavailable`: Wayland without
    /// KWin), or none where it can.
    screen_space_off: Option<&'static str>,
    /// WebKit shows a frame only once the next is drawn (WSLg with the DMA-BUF renderer off,
    /// `backend::late_frames`): the page follows each drawing with one more frame (src/late-frames.ts).
    late_frames: bool,
    /// The run's experimental flags, by id (experimental.rs: settings.json's at the start, kept for the
    /// run), which src/experimental.ts freezes.
    experimental: std::collections::BTreeMap<String, bool>,
}

/// Windows 11 22H2 (build 22621) and later, which have DWM's system backdrops (Mica).
#[cfg(windows)]
fn has_backdrops() -> bool {
    os_build() >= 22621
}

/// The ConPTY the panes get, as xterm's `windowsPty.buildNumber` takes it: the bundled one (beside the
/// exe, conpty_host.rs) is newer than any Windows' own, so at least BUNDLED_CONPTY_BUILD; else the
/// system's build (its inbox ConPTY). None off Windows.
pub(super) fn conpty_build() -> Option<u32> {
    #[cfg(windows)]
    {
        let bundled = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|d| d.to_path_buf()))
            .is_some_and(|dir| {
                dir.join("conpty.dll").is_file() && dir.join("OpenConsole.exe").is_file()
            });
        Some(conpty_build_for(os_build(), bundled))
    }
    #[cfg(not(windows))]
    None
}

/// What xterm is told of a ConPTY: build 21376 and later rewrap their lines as xterm does; the bundled
/// one does, whatever the system.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn conpty_build_for(os_build: u32, bundled: bool) -> u32 {
    const BUNDLED_CONPTY_BUILD: u32 = 21376;
    if bundled {
        os_build.max(BUNDLED_CONPTY_BUILD)
    } else {
        os_build
    }
}

/// The system's build number (RtlGetVersion: not lied to by compatibility shims); 0 if unknown.
#[cfg(windows)]
fn os_build() -> u32 {
    #[repr(C)]
    struct OsVersion {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut OsVersion) -> i32;
    }
    let mut info = OsVersion {
        size: std::mem::size_of::<OsVersion>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform: 0,
        service_pack: [0; 128],
    };
    // SAFETY: `info` is the OSVERSIONINFOW layout with its size set, as RtlGetVersion requires.
    if unsafe { RtlGetVersion(&mut info) } == 0 {
        info.build
    } else {
        0
    }
}

/// The panes' scroll bar metrics, with no resize band in the system's frame: the window's border is
/// outside its client area there (Windows' top band is in the tab strip, away from the panes).
fn scrollbar_metrics(window: &tauri::WebviewWindow) -> scrollbar::Metrics {
    let metrics = scrollbar::metrics(window);
    if frame::system() {
        scrollbar::Metrics {
            inset: 0.0,
            inset_per_scale: None,
            ..metrics
        }
    } else {
        metrics
    }
}

/// The room the window's frame leaves the tab strip now: asked again after a resize (macOS full screen,
/// Windows' maximize and DPI). Sync: it runs on the main thread, where AppKit and Win32 are.
#[tauri::command]
pub(super) fn window_frame(window: tauri::WebviewWindow) -> frame::Metrics {
    frame::metrics(&window)
}

/// Sets the window's inner size, in logical px: the size it is saved at (src/window-options.ts), which a
/// restore gives back. In the system's frame on Windows, without the caption tao would add
/// (`frame::set_inner_size`). Sync: on the main thread, where the window is.
#[tauri::command]
pub(super) fn window_set_inner_size(
    window: tauri::WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    frame::set_inner_size(&window, width, height).map_err(|e| e.to_string())
}

/// Windows, in the system's frame: the system's resize from the window's top (its top left `corner`),
/// for a press in the page's top band, which lies over the tabs (frame.ts).
#[tauri::command]
pub(super) fn window_resize_from_top(window: tauri::WebviewWindow, corner: bool) {
    frame::resize_from_top(&window, corner);
}

/// Full screen mode (src/full-screen.ts): the window's bar hides or is back (`frame::set_bar_hidden`). Sync:
/// on the main thread, where Win32 is.
#[tauri::command]
pub(super) fn window_bar_hidden(window: tauri::WebviewWindow, hidden: bool) {
    frame::set_bar_hidden(&window, hidden);
}

/// Windows, in the system's frame: Mica under the strip, or the frame's color (Settings > Mica backdrop).
#[tauri::command]
pub(super) fn window_set_mica(window: tauri::WebviewWindow, on: bool) {
    frame::set_mica(&window, on);
}

/// The strip's height the page's tabs want, in CSS px (Settings' tab font sizes): the system's frame on
/// Windows is extended under all of it.
#[tauri::command]
pub(super) fn window_set_strip_height(window: tauri::WebviewWindow, height: f64) {
    frame::set_strip_height(&window, height);
}

/// Whether `name` is set to 1 in the app's environment.
pub(super) fn env_is_one(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|v| v == "1")
}

/// `TERMPAPER_REPRO_SPLIT_WHEEL=1`, in a run with a profile of its own (`--profile`): the repro splits a tab
/// and types into its shell, which a user's own session would keep. Without one it is refused, and logged.
pub(super) fn repro_split_wheel() -> bool {
    if !env_is_one("TERMPAPER_REPRO_SPLIT_WHEEL") {
        return false;
    }
    let profile = self_test::profile().is_some();
    if !profile {
        static SAID: std::sync::Once = std::sync::Once::new();
        SAID.call_once(|| {
            applog::warn("TERMPAPER_REPRO_SPLIT_WHEEL=1 refused: the run has no --profile")
        });
    }
    profile
}

/// Runs on the main thread (a command that is not async), where GTK is.
#[tauri::command]
pub(super) fn window_platform(window: tauri::WebviewWindow) -> WindowPlatform {
    // A new window takes a forced theme (Settings' Theme Light or Dark) before its mode is read.
    theme::apply(&window, false);
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::Cast;
        // The window's opacity shows where its transparent parts do: so do rounded corners.
        let window_opacity = window
            .gtk_window()
            .is_ok_and(|w| window_opacity::supported(w.upcast_ref()));
        WindowPlatform {
            window_opacity,
            primary_selection: true,
            scrollbar: scrollbar_metrics(&window),
            trace_frames: env_is_one("TERMPAPER_TRACE_FRAMES"),
            no_mini_split: env_is_one("TERMPAPER_NO_MINI_SPLIT"),
            repro_split_wheel: repro_split_wheel(),
            chrome: chrome::state(&window),
            window_radius: chrome::page_radius(window_opacity && !frame::system()),
            frame: frame::metrics(&window),
            mica: false,
            kwin: kwin::here(),
            late_frames: backend::late_frames(),
            screen_space_off: screen_space::unavailable(),
            experimental: experimental::values(),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        WindowPlatform {
            window_opacity: true,
            primary_selection: false,
            scrollbar: scrollbar_metrics(&window),
            trace_frames: env_is_one("TERMPAPER_TRACE_FRAMES"),
            no_mini_split: env_is_one("TERMPAPER_NO_MINI_SPLIT"),
            repro_split_wheel: repro_split_wheel(),
            chrome: chrome::state(&window),
            window_radius: chrome::page_radius(false),
            frame: frame::metrics(&window),
            #[cfg(windows)]
            mica: frame::system() && has_backdrops(),
            #[cfg(not(windows))]
            mica: false,
            kwin: false,
            late_frames: false,
            screen_space_off: screen_space::unavailable(),
            experimental: experimental::values(),
        }
    }
}

/// The primary selection's text (Linux; none elsewhere). On the main thread (not async): GTK waits for
/// the selection's owner there.
#[tauri::command]
pub(super) fn primary_selection_read() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        gtk::Clipboard::get(&gtk::gdk::SELECTION_PRIMARY)
            .wait_for_text()
            .map(String::from)
    }
    #[cfg(not(target_os = "linux"))]
    None
}

/// Makes `text` the primary selection (Linux; nothing elsewhere). On the main thread (not async).
#[tauri::command]
pub(super) fn primary_selection_write(text: String) {
    #[cfg(target_os = "linux")]
    gtk::Clipboard::get(&gtk::gdk::SELECTION_PRIMARY).set_text(&text);
    #[cfg(not(target_os = "linux"))]
    let _ = text;
}

/// Rounds the window's corners as the platform's own windows are (src-tauri/src/chrome.rs). Windows 11, in Termpaper's frame:
/// DWM's rounding, which squares them while the window is maximized; Windows 10 has no such preference
/// (the call fails) and its corners stay square. macOS: AppKit's window radius (`chrome::round_corners`),
/// on the main thread; in the system's frame a titled window, which AppKit rounds itself. Linux: the page
/// rounds itself (src/chrome.ts).
pub(crate) fn apply_rounded_corners(window: &tauri::Window) {
    #[cfg(target_os = "macos")]
    if !frame::system() {
        let rounded = window.clone();
        if let Err(e) = window.run_on_main_thread(move || chrome::round_corners(&rounded, true)) {
            applog::warn(&format!(
                "window {}: corners not rounded: {e}",
                window.label()
            ));
        }
    }
    // In the system's frame a window's corners are the OS's own: no preference forced (the user's
    // decision, native-window-look.md).
    #[cfg(windows)]
    if !frame::system() {
        round_with_dwm(window);
    }
    #[cfg(target_os = "linux")]
    let _ = window;
}

#[cfg(windows)]
fn round_with_dwm(window: &tauri::Window) {
    use crate::platform::win::DwmSetWindowAttribute;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: u32 = 2;

    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: the window's own HWND, and a pointer to a u32 constant of the size given. The
        // result is not looked at: Windows 10 has no such attribute, and its corners stay square.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as isize,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &DWMWCP_ROUND,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}
