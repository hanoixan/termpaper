/// What the frontend and this side share, from contract.json (build.rs): the browser arguments, the
/// capture class, the output watermarks, and the commands' names.
#[macro_use]
mod contract {
    // Some are the frontend's (CAPTURE_CLASS, used here through capture_class!) or the tests' (the commands).
    #![allow(dead_code)]
    include!(concat!(env!("OUT_DIR"), "/contract.rs"));
}

mod appimage;
mod applog;
mod audio;
#[cfg(any(target_os = "linux", test))]
mod backend;
mod background_files;
mod background_page;
mod bar_cover;

/// TERMPAPER_DEV_HARNESS_HEAPTRACK_SELF=<dir>: Termpaper's own process traced into <dir>/heaptrack.<pid>.
#[cfg(all(feature = "dev-harness", target_os = "linux"))]
fn heaptrack_self() {
    use std::os::unix::process::CommandExt;
    const DONE: &str = "TERMPAPER_DEV_HARNESS_HEAPTRACK_SELF_ON";
    let Some(dir) = std::env::var_os("TERMPAPER_DEV_HARNESS_HEAPTRACK_SELF") else {
        return;
    };
    if std::env::var_os(DONE).is_some() {
        std::env::remove_var(DONE);
        std::env::remove_var("TERMPAPER_DEV_HARNESS_HEAPTRACK_SELF");
        return;
    }
    let lib = std::env::var("TERMPAPER_DEV_HARNESS_HEAPTRACK_LIB")
        .unwrap_or_else(|_| "/usr/lib/heaptrack/libheaptrack_preload.so".into());
    let mut out = std::path::PathBuf::from(dir);
    out.push("heaptrack.$$");
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let err = std::process::Command::new(exe)
        .args(std::env::args_os().skip(1))
        .env("LD_PRELOAD", lib)
        .env("DUMP_HEAPTRACK_OUTPUT", out)
        .env(DONE, "1")
        .exec();
    eprintln!("heaptrack: Termpaper not started again ({err})");
}
#[cfg(test)]
mod bench;
pub mod capture;
mod channel_post;
mod checkpoint;
pub mod chrome;
mod cli;
mod clipboard;
mod config;
#[cfg(any(windows, test))]
mod conpty;
mod conpty_hello;
mod conpty_host;
mod crash;
#[cfg(target_os = "linux")]
mod desktop_entry;
mod dev_harness;
mod echo_strip;
// Only macOS has a menu bar; elsewhere its menus are made by the tests alone (edit_menu.rs).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod edit_menu;
pub mod engine;
mod experimental;
pub mod file_dialog;
mod flatpak;
mod flow;
pub mod frame;
mod frontend_log;
#[cfg(windows)]
mod holder;
// The bar in macOS's full screen title bar window; elsewhere its state's rules are the tests' alone.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod full_screen_bar;
mod image;
mod input;
mod installer;
mod kwin;
mod link_handlers;
mod links;
// Only macOS has a menu bar to watch; elsewhere its reading is the tests' alone (menu_bar.rs).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod menu_bar;
// Its handler is macOS's; what each URL runs is worked out (and tested) everywhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod open_with;
#[cfg(feature = "dev-harness")]
mod os_input;
mod pane_idle;
mod popup_menu;
mod pty;
mod pty_capture;
pub(crate) mod recycle;
#[cfg(windows)]
mod redirection_guard;
mod restart;
mod screen_space;
pub mod scrollbar;
mod self_test;
mod session;
#[cfg(any(target_os = "linux", all(unix, test)))]
mod sessionbus;
mod shell;
mod shell_config;
mod shell_icon;
mod silent;
// build.rs stages the installers' backgrounds with it; compiled here for its tests.
#[cfg(test)]
mod ship_backgrounds;
pub mod spawn;
mod stall;
mod system_sound;
#[cfg(target_os = "macos")]
mod system_sound_mac;
mod tear_off;
mod teardown;
mod theme;
mod updates;
mod window_files;
#[cfg(target_os = "linux")]
pub mod window_opacity;
// The values for Windows' default terminal handoff, not written until Termpaper answers it.
#[allow(dead_code)]
mod win_handoff;
mod window_sets;
#[cfg(any(target_os = "macos", test))]
mod zoom;

pub use conpty_host::harden_dll_search;

use cli::Args;
use portable_pty::PtySize;
use session::SessionManager;
use tauri::{Emitter, Manager};

pub(crate) struct LaunchArgs(pub(crate) Args);

/// The first window's launch window is up, in the window of this label: a window opened meanwhile (a
/// second launch's) saves nothing until a choice is made in it, so it never becomes the last state in the
/// launch window's stead. The window closed with it up ends it as a choice would (`LaunchPending::gone`).
static LAUNCH_PENDING: std::sync::Mutex<LaunchPending> = std::sync::Mutex::new(LaunchPending(None));

/// The label of the window whose launch window is up, if one is.
struct LaunchPending(Option<String>);

impl LaunchPending {
    /// Up in window `label`, or no longer (`on` false).
    fn set(&mut self, label: &str, on: bool) {
        self.0 = on.then(|| label.to_string());
    }

    /// Window `label` is gone: whether its launch window was up (and is no longer).
    fn gone(&mut self, label: &str) -> bool {
        let was = self.0.as_deref() == Some(label);
        if was {
            self.0 = None;
        }
        was
    }
}

/// Whether the launch window is up; `pending` sets it (the first window, as it shows it and as it closes).
#[tauri::command]
fn launch_pending(window: tauri::Window, pending: Option<bool>) -> bool {
    let mut launch = session::lock(&LAUNCH_PENDING);
    if let Some(on) = pending {
        launch.set(window.label(), on);
    }
    launch.0.is_some()
}

/// Window `window` is gone: if its launch window was up, the windows that wait on its choice
/// (`launch-chosen`) are told, as the choice would have told them, and save from now on.
fn launch_window_gone(window: &tauri::Window) {
    if session::lock(&LAUNCH_PENDING).gone(window.label()) {
        applog::info(&format!(
            "launch window: window {} closed with it up; the windows waiting on it save from now on",
            window.label()
        ));
        if let Err(e) = window.emit("launch-chosen", serde_json::json!({})) {
            applog::warn(&format!(
                "launch window: the waiting windows were not told: {e}"
            ));
        }
    }
}

/// Session `session_id`'s last-command token (pty.rs `HISTORY_TOKEN`), for its pane alone to check its
/// shell's reports with; null for a session with none. Never logged.
#[tauri::command]
fn session_history_token(
    state: tauri::State<SessionManager>,
    session_id: String,
) -> Option<String> {
    state
        .with_session(&session_id, |s| s.history_token.clone())
        .ok()
        .flatten()
}

/// The background image's file, picked in the system's dialog (`file_dialog`); None for a cancel.
#[tauri::command]
async fn pick_image_file(
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    let default_dir = config::data_dir(&app_handle).ok();
    // The dev harness's answer instead of the dialog (dev_harness.rs; none in any other build).
    let picked = match dev_harness::take_dialog_answer() {
        Some(file) => Some(file),
        None => file_dialog::pick_file(window, default_dir, &file_dialog::IMAGES).await,
    };
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

/// The background image as a `data:` URL: image files only (see `image::data_url`).
#[tauri::command]
fn read_image_base64(path: String) -> Result<String, String> {
    Ok(image::data_url(std::path::Path::new(&path))?)
}

/// Whether the window is maximized. The frontend asks this, not Tauri's `isMaximized`. On macOS
/// it is the window's frame against its screen's (`zoom`): tao's `is_maximized` changes the
/// borderless window's style mask for a moment, which ended WebKit's hover and slider drags at every
/// window-state save (every two seconds) and took the keyboard. Sync, so it runs on the main thread.
#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    return keeping_keyboard(&window, mac_zoom::is_maximized);
    #[cfg(not(target_os = "macos"))]
    keeping_keyboard(&window, |w| w.is_maximized()).map_err(|e| e.to_string())
}

/// Whether the corners the page rounds (Linux, src/chrome.ts) are square now: the window is maximized,
/// full screen, or tiled (snapped to half the screen, where GNOME's own windows are square, libadwaita's
/// `.tiled`). Elsewhere the system rounds the corners, and this is `window_is_maximized`.
#[tauri::command]
fn window_corners_square(window: tauri::WebviewWindow) -> Result<bool, String> {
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
fn window_set_maximized(window: tauri::WebviewWindow, maximized: bool) -> Result<(), String> {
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
mod mac_zoom {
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
fn set_window_opacity(window: tauri::WebviewWindow, opacity: f64) -> Result<(), String> {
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
        extern "system" {
            fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
            fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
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
struct WindowPlatform {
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
fn conpty_build() -> Option<u32> {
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
fn conpty_build_for(os_build: u32, bundled: bool) -> u32 {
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
fn window_frame(window: tauri::WebviewWindow) -> frame::Metrics {
    frame::metrics(&window)
}

/// Sets the window's inner size, in logical px: the size it is saved at (src/window-options.ts), which a
/// restore gives back. In the system's frame on Windows, without the caption tao would add
/// (`frame::set_inner_size`). Sync: on the main thread, where the window is.
#[tauri::command]
fn window_set_inner_size(
    window: tauri::WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    frame::set_inner_size(&window, width, height).map_err(|e| e.to_string())
}

/// Windows, in the system's frame: the system's resize from the window's top (its top left `corner`),
/// for a press in the page's top band, which lies over the tabs (frame.ts).
#[tauri::command]
fn window_resize_from_top(window: tauri::WebviewWindow, corner: bool) {
    frame::resize_from_top(&window, corner);
}

/// Full screen mode (src/full-screen.ts): the window's bar hides or is back (`frame::set_bar_hidden`). Sync:
/// on the main thread, where Win32 is.
#[tauri::command]
fn window_bar_hidden(window: tauri::WebviewWindow, hidden: bool) {
    frame::set_bar_hidden(&window, hidden);
}

/// Windows, in the system's frame: Mica under the strip, or the frame's color (Settings > Mica backdrop).
#[tauri::command]
fn window_set_mica(window: tauri::WebviewWindow, on: bool) {
    frame::set_mica(&window, on);
}

/// The strip's height the page's tabs want, in CSS px (Settings' tab font sizes): the system's frame on
/// Windows is extended under all of it.
#[tauri::command]
fn window_set_strip_height(window: tauri::WebviewWindow, height: f64) {
    frame::set_strip_height(&window, height);
}

/// Whether `name` is set to 1 in the app's environment.
fn env_is_one(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|v| v == "1")
}

/// `TERMPAPER_REPRO_SPLIT_WHEEL=1`, in a run with a profile of its own (`--profile`): the repro splits a tab
/// and types into its shell, which a user's own session would keep. Without one it is refused, and logged.
fn repro_split_wheel() -> bool {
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
fn window_platform(window: tauri::WebviewWindow) -> WindowPlatform {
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
fn primary_selection_read() -> Option<String> {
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
fn primary_selection_write(text: String) {
    #[cfg(target_os = "linux")]
    gtk::Clipboard::get(&gtk::gdk::SELECTION_PRIMARY).set_text(&text);
    #[cfg(not(target_os = "linux"))]
    let _ = text;
}

/// Spawn a shell. `cwd` is the folder to start in (ignored if it no longer
/// exists), and `pane_id` is passed to the shell as `TERMPAPER_PANE_ID` (and the
/// window's label as `TERMPAPER_WINDOW`). With `spawn`, the token of a `termpaper
/// -w`/`-W` request this window was opened for, the pane runs that request
/// instead (`spawn::app::pane`), and its exit goes to the caller.
/// Async, and the spawn on a blocking thread: the window's main thread never
/// waits for it, and the panes of a restored window spawn at once (each
/// still finds its own console host, see `conpty_host::with_new_host`), so
/// each pane's output starts within ConPTY's wait for its first query.
#[tauri::command]
async fn create_session(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SessionManager>,
    shell: Option<String>,
    cwd: Option<String>,
    pane_id: Option<String>,
    spawn: Option<String>,
    spawns: tauri::State<'_, spawn::app::Spawns>,
) -> Result<serde_json::Value, String> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let env = spawn::app::pane_variables(pane_id, window.label());
    let pending = match spawn {
        Some(token) => {
            let pending = spawns
                .take(&token, window.label())
                .ok_or("create_session: no such request for this window")?;
            // The caller's Ctrl+C came first: the request is dropped, as a command stopped by it.
            if !session::lock(&pending.phase).start() {
                pending.exit.send(Some(130));
                spawn::app::close_canceled(window.app_handle(), window.label());
                return Err("the request was canceled".into());
            }
            Some(pending)
        }
        None => None,
    };
    let request = pending.as_ref().map(|p| p.request.clone());
    let notice = request.as_ref().and_then(|r| r.note.clone());

    let app_handle = window.app_handle().clone();
    let spawned = tauri::async_runtime::spawn_blocking(move || match request {
        Some(request) => spawn::app::pane(&app_handle, &request, env).map_err(|e| e.to_string()),
        None => {
            // A shell named (a reference from list_shells, or a path): its shells file's launch. None: the
            // app's own default, as it always was.
            let launch = shell.as_deref().map(|r| shell::launch_for(&app_handle, r));
            let shell_path = launch
                .as_ref()
                .map(|l| l.command.clone())
                .unwrap_or_else(shell::detect_shell);
            let shell_args = launch.as_ref().map(|l| l.args.clone()).unwrap_or_default();
            // The pane's folder first (restored, or its split's); else the shell's own.
            let cwd = cwd.or_else(|| launch.as_ref().and_then(|l| l.cwd.clone()));
            // The shell's variables, then the pane's, which are Termpaper's and win.
            let env: Vec<(String, String)> = launch
                .map(|l| l.env)
                .unwrap_or_default()
                .into_iter()
                .chain(env)
                .collect();
            // zsh's folder report comes from Termpaper's startup files (none on Windows).
            let zsh = spawn::launch::kind_of(&shell_path) == spawn::launch::ShellKind::Zsh;
            let scripts = zsh.then(|| spawn::app::scripts(&app_handle)).flatten();
            let zdotdir = scripts.as_ref().map(|s| s.zdotdir.as_path());
            // Its last-command reports' token (pty.rs `HISTORY_TOKEN`), random for each pane: only for
            // a shell whose hook takes it out of the environment.
            let token = pty::takes_history_token(&shell_path, zdotdir.is_some())
                .then(|| uuid::Uuid::new_v4().simple().to_string());
            let mut env = env;
            if let Some(token) = &token {
                env.push((pty::HISTORY_TOKEN.to_string(), token.clone()));
            }
            pty::spawn_shell_with(
                &shell_path,
                &shell_args,
                24,
                80,
                cwd.as_deref(),
                &env,
                zdotdir,
            )
            .map(|(mut session, reader)| {
                session.history_token = token;
                (session, reader)
            })
            .map_err(|e| {
                applog::warn(&format!("pane: {shell_path} could not be started: {e}"));
                e.to_string()
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    let (mut session, reader) = match (spawned, pending) {
        (Ok(spawned), None) => spawned,
        (Err(e), None) => return Err(e),
        // The caller hears why, not that its window closed.
        (Err(e), Some(pending)) => {
            pending.exit.fail(e.clone());
            return Err(e);
        }
        (Ok((mut session, reader)), Some(pending)) => {
            if !session::lock(&pending.phase).started(session_id.clone()) {
                // Canceled while it started: stopped now it is up.
                if let Some(child) = session.child.take() {
                    session.killer.kill_unwatched(child);
                }
                pending.exit.send(Some(130));
                spawn::app::close_canceled(window.app_handle(), window.label());
                return Err("the request was canceled".into());
            }
            session.exit_notice = Some(pending.exit);
            (session, reader)
        }
    };
    // A missing OpenConsole.exe or conpty.dll falls back to the inbox conhost
    // without an error; say which host this pane got (Windows: elsewhere there is none).
    #[cfg(windows)]
    applog::info(&conpty_host::pane_report(
        &session_id,
        session.host.as_ref(),
        conpty_host::loaded_conpty_dll().as_deref(),
    ));

    // Output starts flowing once the frontend calls start_session_output.
    session.pending_reader = Some(reader);
    session.owner = session::Owner::new(window.label());
    state.insert(session_id.clone(), session);

    Ok(serde_json::json!({
        "session_id": session_id,
        "notice": notice,
    }))
}

/// Where the pane's terminal has its cursor as its output starts (row and column from 1): ConPTY asks,
/// and is answered at once (conpty_hello.rs).
#[derive(serde::Deserialize)]
struct OutputCursor {
    row: u16,
    col: u16,
}

/// Starts sending a session's output through `output`, a channel of the
/// pane's own: output as raw bytes, then `{"exit": code}`; also
/// `{"foreground": pgid}` and `{"held": true}` (see `pty::channel_message`).
/// Called by the frontend once the pane can take it. For a session already
/// flowing (one this window adopted, or took back), its output comes through
/// `output` from now on, starting with what was held while it moved. The pane
/// acknowledges what it has parsed (`ack_pty_output`), or reading stops.
#[tauri::command]
fn start_session_output(
    window: tauri::WebviewWindow,
    app_handle: tauri::AppHandle,
    state: tauri::State<SessionManager>,
    session_id: String,
    output: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
    cursor: Option<OutputCursor>,
) -> Result<(), String> {
    let epoch = output.id() as u64;
    let emit = pty::channel_emitter(output);
    let started = pty::start_session(
        app_handle.clone(),
        &state,
        session_id.clone(),
        emit.clone(),
        epoch,
        cursor.map(|c| (c.row, c.col)),
    ) == Ok(true);
    // A session this run took from the last one (restart.rs) starts held, its output since the park
    // waiting: it goes now. Any other session that starts here holds nothing, and its flush does nothing.
    if started && !state.holding(&session_id) {
        return Ok(());
    }
    state
        .flush(&session_id, window.label(), emit, epoch)
        .map(|_| ())
        .map_err(String::from)
}

/// The pane has parsed `bytes` more of the output sent through its channel
/// `epoch` (the channel's id): the session reads on once it has caught up.
/// Sync, so it runs on the main thread: its reply, and the output it lets go
/// (`Owner::ack`), need no post to the main thread's queue (see `channel_post`).
#[tauri::command]
fn ack_pty_output(
    state: tauri::State<SessionManager>,
    session_id: String,
    epoch: u64,
    bytes: usize,
) -> Result<(), String> {
    state.ack(&session_id, epoch, bytes);
    Ok(())
}

/// Queues input for a session's child: the body is the bytes, raw, and the
/// session id is the `session-id` header. Returns how far the session's
/// input has got, this accepted (`input::Progress`). It only queues
/// (the session's own thread writes), so it never waits on the child; it stays
/// a sync command so that writes keep the order they were sent in.
#[tauri::command]
fn write_to_pty(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<SessionManager>,
) -> Result<input::Progress, String> {
    let session_id = request
        .headers()
        .get("session-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("write_to_pty: no session-id header")?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("write_to_pty: the body must be raw bytes".into());
    };
    state.write(session_id, data).map_err(String::from)
}

/// How far a session's input has got (a paste the window shows the progress of).
#[tauri::command]
async fn pty_input_progress(
    state: tauri::State<'_, SessionManager>,
    session_id: String,
) -> Result<input::Progress, String> {
    state.input_progress(&session_id).map_err(String::from)
}

/// Drops a session's input not yet written (Esc while a paste drains); how
/// many bytes. Sync, like `write_to_pty`, so it drops only what came before it.
#[tauri::command]
fn cancel_pty_input(
    state: tauri::State<SessionManager>,
    session_id: String,
) -> Result<u64, String> {
    state.cancel_input(&session_id).map_err(String::from)
}

/// Resizes a session's pseudo terminal. `seq` counts the pane's resizes:
/// async commands may arrive out of order, and an older one is ignored.
#[tauri::command]
async fn resize_pty(
    state: tauri::State<'_, SessionManager>,
    session_id: String,
    seq: u64,
    rows: u16,
    cols: u16,
    pixel_width: u16,
    pixel_height: u16,
) -> Result<(), String> {
    state
        .resize(
            &session_id,
            seq,
            PtySize {
                rows,
                cols,
                pixel_width,
                pixel_height,
            },
        )
        .map_err(String::from)
}

#[tauri::command]
fn close_session(state: tauri::State<SessionManager>, session_id: String) -> Result<(), String> {
    state.close(&session_id);
    Ok(())
}

/// A tab is being torn off: its session outlives this window closing or
/// reloading, until a window adopts it. `target` is the window opened for
/// it, if any; unclaimed within `session::claim_within`, it ends.
#[tauri::command]
fn release_session(
    state: tauri::State<SessionManager>,
    session_id: String,
    target: Option<String>,
) -> Result<(), String> {
    let wait = session::claim_within(target.as_deref());
    state
        .release(&session_id, target.as_deref(), wait)
        .map_err(String::from)
}

/// A torn-off tab, its sessions released (`release_session`), is offered to the
/// window it is dropped on: `payload` (the frontend's description of it) is kept
/// under the token returned, for one window to claim (`claim_tab`).
#[tauri::command]
fn offer_tab(
    offers: tauri::State<tear_off::TearOffs>,
    state: tauri::State<SessionManager>,
    payload: String,
    session_ids: Vec<String>,
) -> String {
    tear_off::offer_tab(
        &offers,
        &state,
        payload,
        session_ids,
        session::claim_within(None),
    )
}

/// No window took the tab at once: window `target` is to be opened for it, and
/// its sessions wait for that one (see `release_session`). False if a window
/// has claimed it meanwhile (or it expired): open none.
#[tauri::command]
fn retarget_tab(
    offers: tauri::State<tear_off::TearOffs>,
    state: tauri::State<SessionManager>,
    token: String,
    target: String,
) -> bool {
    tear_off::retarget_tab(
        &offers,
        &state,
        &token,
        &target,
        session::claim_within(Some(&target)),
    )
}

/// This window takes the torn-off tab offered under `token`: its sessions are
/// adopted here, and `{payload, sessions}` returned (the ids, so the page can end
/// them if it cannot use the payload). Only the first window to claim it gets
/// it; the rest get null.
#[tauri::command]
fn claim_tab(
    window: tauri::WebviewWindow,
    offers: tauri::State<tear_off::TearOffs>,
    state: tauri::State<SessionManager>,
    token: String,
) -> Option<serde_json::Value> {
    tear_off::claim_tab(&offers, &state, &token, window.label())
        .map(|(payload, sessions)| serde_json::json!({ "payload": payload, "sessions": sessions }))
}

/// This window parks before its page goes (a recycle; an app restart): its live sessions (`session_ids`,
/// released by the page as a torn-off tab's are) and `payload` (every tab, each pane's buffer at its hold)
/// wait under its window session id `window_id` for the page that comes back (`claim_parked`).
#[tauri::command]
fn park_window(
    offers: tauri::State<tear_off::TearOffs>,
    state: tauri::State<SessionManager>,
    window_id: String,
    payload: String,
    session_ids: Vec<String>,
) {
    tear_off::park_window(
        &offers,
        &state,
        &window_id,
        payload,
        session_ids,
        tear_off::PARKED_WAIT,
    );
}

/// This window checkpointed (checkpoint.rs): `payload` (as `park_window`'s, nothing released) with each
/// live pane's place in its session's output (`places`), kept for its page coming back after a crash.
#[tauri::command]
fn checkpoint_window(
    window: tauri::WebviewWindow,
    checkpoints: tauri::State<checkpoint::Checkpoints>,
    state: tauri::State<SessionManager>,
    window_id: String,
    payload: String,
    places: Vec<checkpoint::PanePlace>,
) {
    checkpoints.put(&state, window.label(), &window_id, payload, &places);
}

/// The window parked under window session id `window_id`, taken by this page (its sessions adopted
/// here): `{payload, sessions}`, or null if none is (or another page took it).
#[tauri::command]
fn claim_parked(
    window: tauri::WebviewWindow,
    offers: tauri::State<tear_off::TearOffs>,
    state: tauri::State<SessionManager>,
    window_id: String,
) -> Option<serde_json::Value> {
    let (payload, sessions) = tear_off::claim_tab(
        &offers,
        &state,
        &tear_off::parked_token(&window_id),
        window.label(),
    )?;
    applog::info(&format!(
        "window {} took back its parked window: {} session(s)",
        window.label(),
        sessions.len()
    ));
    Some(serde_json::json!({ "payload": payload, "sessions": sessions }))
}

/// Where the pointer is over this window, for a tab dropped on it, where no window knows its place on
/// the screen (Wayland); None where the windows' places and the drop's screen point tell (the page
/// hit-tests those). On the main thread (not async): GDK is read there.
#[tauri::command]
fn drop_pointer(window: tauri::WebviewWindow) -> Option<tear_off::DropPointer> {
    if let Some(stand_in) = dev_harness::drop_pointer(window.label()) {
        return Some(stand_in);
    }
    #[cfg(target_os = "linux")]
    return tear_off::linux::drop_pointer(&window);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        None
    }
}

/// This window takes over a session (a torn-off tab): its output comes here now.
#[tauri::command]
fn adopt_session(
    window: tauri::WebviewWindow,
    state: tauri::State<SessionManager>,
    session_id: String,
) -> Result<(), String> {
    state
        .adopt(&session_id, window.label())
        .map_err(String::from)
}

/// What a run does as it ends, quitting or restarting in place (restart.rs `exec`, which runs no exit):
/// the background page's trial ended (a clean end, not a crash: background_page.rs), and on KDE on
/// Wayland the screen space backgrounds' KWin scripts unloaded.
pub(crate) fn ending(app: &tauri::AppHandle) {
    background_page::end_trial(app);
    kwin::unload_all_watches();
}

/// This run of the app: when it started (ms since the epoch), the same for all its windows.
static RUN_ID: std::sync::LazyLock<u64> = std::sync::LazyLock::new(|| {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(1)
});

/// Stamped on every saved window, so the next start can tell this run's windows from earlier ones'.
#[tauri::command]
fn run_id() -> u64 {
    *RUN_ID
}

/// The id this window saves its layout under (see `window_files`).
#[tauri::command]
fn set_window_session(
    window: tauri::WebviewWindow,
    files: tauri::State<window_files::WindowFiles>,
    window_id: String,
) {
    files.set(window.label(), &window_id);
}

/// A window's page has loaded; its first call. After a reload (F5, Ctrl+R, a
/// renderer crash) the sessions the page before it owned have no pane: end
/// them, and the torn-off ones the page before was opened to adopt.
///
/// A page that comes back after a crash (one that did not park) finds its window parked from its last
/// checkpoint (checkpoint.rs): those sessions run on, for it to take.
#[tauri::command]
fn window_ready(
    window: tauri::WebviewWindow,
    state: tauri::State<SessionManager>,
    ready: tauri::State<session::ReadyWindows>,
    offers: tauri::State<tear_off::TearOffs>,
    checkpoints: tauri::State<checkpoint::Checkpoints>,
) {
    recycle::page_ready(window.label());
    let reloaded = ready.reloaded(window.label());
    if reloaded {
        let parked = checkpoints.park_crashed(&offers, &state, window.label());
        if !parked.is_empty() {
            applog::info(&format!(
                "window {} came back after a crash: {} session(s) parked from its checkpoint",
                window.label(),
                parked.len()
            ));
        }
    }
    let mut ended = state.close_owned_by(window.label());
    if reloaded {
        ended.extend(state.close_moving_to(window.label()));
        offers.forget_target(window.label());
    }
    if !ended.is_empty() {
        applog::info(&format!(
            "window {} reloaded: ended {} session(s)",
            window.label(),
            ended.len()
        ));
    }
}

/// Family names of the installed fixed-pitch fonts, sorted and de-duplicated.
/// Async so the font scan runs off the main thread.
#[tauri::command]
async fn list_monospace_fonts() -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let mut names: Vec<String> = db
        .faces()
        .filter(|face| face.monospaced)
        .filter_map(|face| {
            face.families
                .iter()
                .find(|(_, lang)| *lang == fontdb::Language::English_UnitedStates)
                .or_else(|| face.families.first())
                .map(|(name, _)| name.clone())
        })
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup();
    names
}

/// The shells offered (shell.rs, reference/designs/shell-config.md): each one's `path` is what a pane keeps
/// for it and gives create_session.
#[tauri::command]
fn list_shells(app: tauri::AppHandle) -> Vec<serde_json::Value> {
    shell::list(&app)
        .shells
        .into_iter()
        .map(|s| {
            serde_json::json!({
                "id": s.id, "name": s.name, "path": s.reference, "command": s.command,
                // Its icon as a data: URL (shell.rs `icon_data_url`): its own, else the one made for it
                // (`made_icons`); null when neither can be read.
                "iconUrl": s.icon_file.as_deref().and_then(shell::icon_data_url),
            })
        })
        .collect()
}

/// The shells files as last read: the user's file (and whether it is there), the shipped one (null for
/// the built-in copy), and what was wrong with them, for Settings and the menus' notice.
#[tauri::command]
fn shells_file_status(app: tauri::AppHandle) -> serde_json::Value {
    let listing = shell::list(&app);
    serde_json::json!({
        "userFile": listing.user_file.map(|p| p.to_string_lossy().into_owned()),
        "userFileExists": listing.user_file_exists,
        "shippedFile": listing.shipped_file.map(|p| p.to_string_lossy().into_owned()),
        "problems": listing.problems,
    })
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
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const u32, size: u32) -> i32;
    }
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

/// What the frontend starts with. `webviewDataDir` is the profile's WebView2 folder, which windows the
/// frontend opens use too (none without a profile: WebView2's default).
#[tauri::command]
fn get_launch_args(state: tauri::State<LaunchArgs>) -> serde_json::Value {
    let webview =
        self_test::profile().map(|p| self_test::webview_dir(p).to_string_lossy().into_owned());
    // `unfocused`: the windows the frontend opens take no focus either (`window_takes_focus`).
    serde_json::json!({ "shell": state.0.shell, "selfTest": state.0.self_test, "report": state.0.report, "webviewDataDir": webview, "unfocused": !window_takes_focus(&state.0), "browserArgs": dev_harness::browser_args(), "conptyBuild": conpty_build() })
}

/// Whether the main window is shown activated, with the focus: always, except in a --self-test run,
/// which must never take the focus from the user's own work (its input goes through DevTools), and in
/// a run of the split pane wheel-up (`TERMPAPER_REPRO_SPLIT_WHEEL=1`), whose input is the page's own,
/// and in a run of the dev harness's own test (`dev_harness::unfocused`).
pub(crate) fn window_takes_focus(args: &Args) -> bool {
    args.self_test.is_none() && !args.unfocused && !repro_split_wheel() && !dev_harness::unfocused()
}

/// Ends a --self-test run: writes the report and exits, with status 0 when it passed.
/// Outside a --self-test run it does nothing, so no page can close the app through it.
#[tauri::command]
fn finish_self_test(
    _app: tauri::AppHandle,
    state: tauri::State<LaunchArgs>,
    report: String,
    passed: bool,
) -> Result<(), String> {
    if let Some(status) = self_test_exit(&state.0, &report, passed) {
        // app.exit() drops the status (run() returns nothing), so exit the process directly.
        std::process::exit(status);
    }
    Ok(())
}

/// For a --self-test run, write the report and return the status to exit with:
/// 0 passed, 1 failed, 2 the report could not be written. None when the app was
/// not started with --self-test.
fn self_test_exit(args: &Args, report: &str, passed: bool) -> Option<i32> {
    args.self_test.as_ref()?;
    if let Some(path) = &args.report {
        if let Err(e) = std::fs::write(path, report) {
            // Still exit: the window would stay open and the run would hang.
            eprintln!("self-test: cannot write report to {path}: {e}");
            return Some(2);
        }
    }
    Some(if passed { 0 } else { 1 })
}

fn read_spawn_behavior(app: &tauri::AppHandle) -> String {
    if let Ok(contents) = config::read_settings(app.clone()) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&contents) {
            if let Some(val) = json.get("spawnBehavior").and_then(|v| v.as_str()) {
                return val.to_string();
            }
        }
    }
    "newWindow".to_string()
}

/// Second launches, one at a time: each comes on a connection of its own, and two must not both
/// open the main window of a run -w/-W started (`becomes_ordinary`).
static LAUNCHES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A new window's label for a second launch: one of its own, however many come at once.
fn launch_label() -> String {
    format!(
        "termpaper-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    )
}

/// A second launch's window's page: with its `--shell`, as one query value.
fn launch_url(shell: Option<&str>) -> String {
    match shell {
        Some(shell) => format!("index.html?{}", spawn::app::query(&[("shell", shell)])),
        None => "index.html".to_string(),
    }
}

/// A second launch, handed over (`spawn::instance`): a new tab or a new window, per spawnBehavior.
fn handle_new_instance(app: &tauri::AppHandle, args: Vec<String>, _cwd: String) {
    let _one_at_a_time = session::lock(&LAUNCHES);
    let parsed = Args::parse_line(&args).unwrap_or_default();
    // An app -w/-W started as this one started: its request comes over the channel.
    if parsed.spawn_server {
        return;
    }
    // The first ordinary launch of a run -w/-W started: the run becomes an ordinary one.
    if becomes_ordinary(app) {
        return;
    }
    let spawn_behavior = read_spawn_behavior(app);

    match spawn_behavior.as_str() {
        "newTab" => {
            if let Err(e) = app.emit(
                "new-tab-requested",
                serde_json::json!({
                    "shell": parsed.shell,
                }),
            ) {
                applog::warn(&format!("a launch's new tab was not asked for: {e}"));
            }
            if let Some((_, win)) = app.webview_windows().into_iter().last() {
                let _ = win.set_focus();
            }
        }
        _ => {
            // "newWindow" (default)
            let url = launch_url(parsed.shell.as_deref());
            if let Err(e) = open_window(app, &launch_label(), url, None, true) {
                applog::error(&format!("a launch handed over opened no window: {e}"));
            }
        }
    }
}

/// The app's identifier (tauri.conf.json, or the build's `--config` over it: build.rs), which names its
/// folders.
const IDENTIFIER: &str = env!("TERMPAPER_IDENTIFIER");

/// The app's log folder as Tauri names it (`app_log_dir`), for a process that builds no Tauri app
/// (a launch handing itself over).
fn log_dir_early() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    let absolute = |v: Option<std::ffi::OsString>| v.map(PathBuf::from).filter(|p| p.is_absolute());
    let home = || absolute(std::env::var_os("HOME"));
    if cfg!(target_os = "macos") {
        return Some(home()?.join("Library/Logs").join(IDENTIFIER));
    }
    let data = if cfg!(windows) {
        absolute(std::env::var_os("LOCALAPPDATA"))?
    } else {
        absolute(std::env::var_os("XDG_DATA_HOME"))
            .or_else(|| Some(home()?.join(".local/share")))?
    };
    Some(data.join(IDENTIFIER).join("logs"))
}

/// Where settings.json is, before Tauri runs: the profile's, else where Tauri's `app_data_dir` puts it
/// (`%APPDATA%`, `~/Library/Application Support`, `$XDG_DATA_HOME` or `~/.local/share`, then the app's
/// identifier). For the detailed log's setting at the first line; setup reads it again from Tauri's.
fn data_dir_early() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    if let Some(profile) = self_test::profile() {
        return Some(self_test::data_dir(profile));
    }
    let absolute = |v: Option<std::ffi::OsString>| v.map(PathBuf::from).filter(|p| p.is_absolute());
    let home = || absolute(std::env::var_os("HOME"));
    let base = if cfg!(target_os = "macos") {
        home()?.join("Library/Application Support")
    } else if cfg!(windows) {
        absolute(std::env::var_os("APPDATA"))?
    } else {
        absolute(std::env::var_os("XDG_DATA_HOME"))
            .or_else(|| Some(home()?.join(".local/share")))?
    };
    Some(base.join(IDENTIFIER))
}

/// Says `message` where the launch's caller sees it, and in the app's log (a launch from a desktop
/// launcher has no one to read stderr).
fn say_and_log(message: &str) {
    spawn::client::say(&format!("termpaper: {message}"));
    if let Some(dir) = log_dir_early() {
        // Never moved aside: the running app is writing to it.
        if applog::join(&dir).is_ok() {
            // On purpose: a terminal's launch that started this one says it (`detach`).
            applog::fatal(&format!(
                "{}a launch could not hand itself over: {message}",
                spawn::detach::COULD_NOT_START
            ));
        }
    }
}

/// Claims the user's channel for this launch (`spawn::instance`): the listener, if this run is the
/// app; else why not (this run is then an app that hears no later launch). With an app already
/// listening, the process ends here: a plain launch hands its arguments and folder to it, and a
/// run -w/-W started (`--spawn-server`) just goes (its caller finds that app).
///
/// An app that goes away before it takes the launch (it was quitting) leaves the channel changing
/// hands: the launch claims it again, for `instance::PATIENCE`, and becomes the app or hands itself to
/// the next one.
fn claim_or_hand_over(args: &Args) -> Result<spawn::channel::Listener, String> {
    use spawn::instance::{self, Claim};
    let channel = spawn::channel::launch_channel().map_err(|e| format!("no channel: {e}"))?;
    let deadline = std::time::Instant::now() + instance::PATIENCE;
    loop {
        match instance::claim(&channel, instance::PATIENCE) {
            Claim::Listen(listener) => return Ok(listener),
            Claim::Neither(e) => return Err(format!("{}: {e}", channel.address.display())),
            Claim::Running(_) if args.spawn_server => std::process::exit(0),
            Claim::Running(conn) => {
                hand_over(conn);
                if std::time::Instant::now() >= deadline {
                    return Err(instance::Handover::Gone.to_string());
                }
            }
        }
    }
}

/// The hand-over under way (`hand_over`), counted: its watch ends the launch only if it is still the
/// one under way.
static HANDING_OVER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Hands this launch's arguments and folder to the app at the other end of `conn`, and exits: 0
/// once the app has taken them, else 1 (saying why). Returns only when the app went away before it
/// took the launch (`instance::Handover::Gone`): the caller claims the channel again.
fn hand_over(conn: spawn::channel::Conn) {
    use spawn::instance;
    use std::sync::atomic::Ordering;
    // The new window is the user's to see: the app may take the foreground (Windows).
    #[cfg(windows)]
    spawn::client::allow_foreground(conn.peer);
    // An app that takes the launch but never answers does not keep this one; one still
    // starting (it serves from its setup) has as long as a -w caller gives it.
    let this = HANDING_OVER.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(spawn::client::START_WAIT);
        if HANDING_OVER.load(Ordering::SeqCst) == this {
            say_and_log("the running Termpaper did not answer");
            std::process::exit(1);
        }
    });
    let (line, cwd) = instance::this_launch();
    let launch_id = spawn::detach::own_mark().map(str::to_string);
    match instance::forward(conn, line, cwd, launch_id) {
        Ok(()) => std::process::exit(0),
        Err(instance::Handover::Gone) => {
            // No longer this hand-over: its watch lets the launch go on.
            HANDING_OVER.fetch_add(1, Ordering::SeqCst);
        }
        Err(e) => {
            say_and_log(&e.to_string());
            std::process::exit(1);
        }
    }
}

/// A plain launch from a terminal (`spawn::detach`): hands itself to the running app, else starts
/// one detached with its arguments; the status to exit with, at once (1 saying why, if neither).
fn launch_from_a_terminal() -> i32 {
    let fail = |e: String| {
        spawn::client::say(&format!("termpaper: {e}"));
        1
    };
    let channel = match spawn::channel::launch_channel() {
        Ok(c) => c,
        Err(e) => return fail(format!("no channel to Termpaper: {e}")),
    };
    let reachable = match spawn::channel::connect(&channel) {
        // Gone before it took the launch: one is started, which claims the channel.
        Ok(conn) => {
            hand_over(conn);
            true
        }
        Err(e) if spawn::channel::nobody_listens(&e) => true,
        // As before a terminal's launch detached: an app of its own, which hears no later launch.
        Err(e) => {
            spawn::client::say(&format!(
                "termpaper: cannot reach Termpaper's channel ({e}): starting one that hears no \
                 later launch"
            ));
            false
        }
    };
    let log = log_dir_early().map(|d| d.join("termpaper.log"));
    let args = std::env::args_os().skip(1).collect();
    match spawn::detach::start_detached(&channel, args, reachable, log.as_deref()) {
        Ok(()) => 0,
        Err(line) => {
            spawn::client::say(&line);
            1
        }
    }
}

/// Opens the log (the profile's, else the user's, where Tauri keeps it) before anything that can
/// fail (GTK, the display, the event loop), and has it take panics: a start that fails says why
/// there, for the terminal's launch that started it (`detach::reason_in_log`). Its path, or why
/// it could not be opened (setup then tries Tauri's own path).
fn open_log_early() -> Result<std::path::PathBuf, String> {
    let dir = match self_test::profile() {
        Some(profile) => self_test::log_dir(profile),
        None => log_dir_early().ok_or("no log folder (no HOME?)")?,
    };
    let path = applog::init(&dir).map_err(|e| e.to_string())?;
    applog::started(&format!(
        "Termpaper {} started; log {}",
        env!("CARGO_PKG_VERSION"),
        path.display()
    ));
    // Settings' detailed log, at once: info lines from the start (its line writes the start line first,
    // if that was held).
    if let Some(data) = data_dir_early() {
        config::apply_log_setting(&data);
    }
    #[cfg(target_os = "macos")]
    frame::log_sdk();
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        applog::fatal(&format!("{}{info}", spawn::detach::PANICKED));
        default(info);
    }));
    Ok(path)
}

/// Says in the log why the app cannot start (the launch that started it reads it), and on stderr
/// when that is a terminal (a run in place: `tauri dev`), and exits 1.
#[cfg(any(debug_assertions, target_os = "linux"))]
fn cannot_start(reason: &str, log: Option<&std::path::Path>) -> ! {
    applog::fatal(&format!("{}{reason}", spawn::detach::COULD_NOT_START));
    #[cfg(unix)]
    // SAFETY: isatty(3) on a descriptor number; no memory involved.
    if unsafe { libc::isatty(2) } == 1 {
        eprintln!("{}", spawn::detach::could_not_start(reason, log));
    }
    #[cfg(not(unix))]
    let _ = log;
    std::process::exit(1);
}

/// The main window (tauri.conf.json, create: false), built at setup so a --self-test run shows it
/// without activating it (SW_SHOWNOACTIVATE) and never moves the focus; in a run -w/-W started
/// (`--spawn-server`), at the first ordinary launch instead (`becomes_ordinary`). Its page offers
/// to restore the saved session, as at any start.
fn open_main_window(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let args = &app.state::<LaunchArgs>().0;
    let focus = window_takes_focus(args);
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or("tauri.conf.json has no main window")?;
    // Its page in the run's frame from its first paint (frame.rs).
    if let tauri::WebviewUrl::App(page) = &config.url {
        config.url = tauri::WebviewUrl::App(frame::page_url(&page.to_string_lossy()).into());
    }
    // The dev harness's DevTools port, where it asks for one (its heap checks): every window's arguments
    // must match, as WebView2 shares one browser among them.
    if let Some(args) = dev_harness::browser_args() {
        config.additional_browser_args = Some(args);
    }
    let mut main =
        frame::configure(tauri::WebviewWindowBuilder::from_config(app, &config)?.focused(focus));
    if let Some(profile) = self_test::profile() {
        main = main.data_directory(self_test::webview_dir(profile));
    }
    // A self-test window opens in the lower right of the primary screen, out of the way.
    if args.self_test.is_some() {
        if let Some((x, y)) = self_test::lower_right(app, config.width, config.height) {
            main = main.position(x, y);
        }
    }
    // The dev harness lays it out beside its own window.
    if let Some((x, y, width, height)) = dev_harness::main_bounds() {
        main = main.position(x, y).inner_size(width, height);
    }
    main.build()?;
    Ok(())
}

/// In a run -w/-W started (`--spawn-server`, no main window yet), the user's first ordinary
/// launch (a second instance, or macOS's reopen) opens the main window, with the session restore
/// any start offers: the run is an ordinary one from then on. False (nothing done) otherwise.
fn becomes_ordinary(app: &tauri::AppHandle) -> bool {
    if !app.state::<LaunchArgs>().0.spawn_server || app.get_webview_window("main").is_some() {
        return false;
    }
    applog::info("spawn: an ordinary launch: the main window opens, with the saved session");
    if let Err(e) = open_main_window(app) {
        applog::error(&format!("spawn: the main window did not open: {e}"));
    }
    true
}

/// Opens a window of the app at `url`: at `place` (logical; else the default size), focused if
/// `focus`, its WebView2 data in the run's profile when it has one, in the run's frame (`frame`).
pub(crate) fn open_window(
    app: &tauri::AppHandle,
    label: &str,
    url: String,
    place: Option<spawn::bounds::Rect>,
    focus: bool,
) -> tauri::Result<tauri::WebviewWindow> {
    let (width, height) = place.map_or(spawn::app::DEFAULT_SIZE, |r| (r.width, r.height));
    let mut builder = frame::configure(
        tauri::WebviewWindowBuilder::new(
            app,
            label,
            tauri::WebviewUrl::App(frame::page_url(&url).into()),
        )
        .title("Termpaper")
        .inner_size(width, height)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .disable_drag_drop_handler()
        .additional_browser_args(
            &dev_harness::browser_args().unwrap_or_else(|| audio::BROWSER_ARGS.to_string()),
        )
        .focused(focus),
    );
    // Shown by frame.rs on Linux: without the focus, as asked.
    if !focus {
        frame::opened_unfocused(label);
    }
    if let Some(r) = place {
        builder = builder.position(r.x, r.y);
    }
    if let Some(profile) = self_test::profile() {
        builder = builder.data_directory(self_test::webview_dir(profile));
    }
    let win = builder.build()?;
    if focus {
        let _ = win.set_focus();
    }
    Ok(win)
}

/// A handler made by `tauri::generate_handler!` and the names of its commands, from one list.
macro_rules! handler_and_names {
    ($($($segment:ident)::+),* $(,)?) => {
        (
            &[$(stringify!($($segment)::+)),*] as &'static [&'static str],
            typed(tauri::generate_handler![$($($segment)::+),*]),
        )
    };
}

/// The self-test's commands: a handler a command reaches only in a --self-test run
/// (self_test::routes_to_self_test), and their names.
fn harness_commands() -> (
    &'static [&'static str],
    impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
) {
    handler_and_names![
        self_test::selftest_cdp,
        self_test::selftest_show,
        self_test::selftest_place,
        self_test::selftest_foreground,
        self_test::selftest_store,
        self_test::selftest_sessions,
        self_test::selftest_process_alive,
        self_test::selftest_log,
        self_test::selftest_profile,
        self_test::selftest_write_file,
        self_test::selftest_env,
        self_test::selftest_activations,
        self_test::selftest_engine,
        self_test::selftest_snapshot,
        self_test::selftest_frame_hits,
    ]
}

/// The app's commands, none of them a self-test one, and their names.
fn app_commands() -> (
    &'static [&'static str],
    impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
) {
    handler_and_names![
        set_window_opacity,
        window_platform,
        theme::set_theme_setting,
        primary_selection_read,
        primary_selection_write,
        clipboard::clipboard_read_text,
        clipboard::clipboard_write_text,
        clipboard::native_paste,
        clipboard::clipboard_key_pressed,
        clipboard::clipboard_key_taken,
        window_is_maximized,
        window_set_maximized,
        window_corners_square,
        window_frame,
        window_bar_hidden,
        edit_menu::app_menu_model,
        popup_menu::popup_menu,
        edit_menu::app_menu_items,
        window_set_mica,
        window_set_strip_height,
        window_resize_from_top,
        window_set_inner_size,
        create_session,
        start_session_output,
        ack_pty_output,
        write_to_pty,
        pty_input_progress,
        cancel_pty_input,
        resize_pty,
        close_session,
        release_session,
        adopt_session,
        offer_tab,
        retarget_tab,
        claim_tab,
        park_window,
        claim_parked,
        checkpoint_window,
        drop_pointer,
        run_id,
        set_window_session,
        window_ready,
        recycle::recycle_page,
        recycle::recycle_deferred,
        teardown::window_destroy,
        list_shells,
        shells_file_status,
        list_monospace_fonts,
        config::read_settings,
        config::write_settings,
        config::set_aside_settings,
        pick_image_file,
        read_image_base64,
        background_page::background_page_open,
        background_page::background_page_close,
        background_page::background_page_manifest,
        background_page::background_page_opened,
        background_page::pick_background_page,
        background_files::background_next_file,
        system_sound::background_sound,
        screen_space::screen_geometry,
        screen_space::screen_space_watch,
        get_launch_args,
        launch_pending,
        finish_self_test,
        audio::window_audio_state,
        audio::set_window_muted,
        audio::watch_window_audio,
        capture::capture_info,
        capture::capture_region,
        capture::pause_frame,
        config::read_config,
        config::write_config,
        config::delete_config,
        config::list_config,
        config::set_aside_config,
        window_sets::window_sets_list,
        window_sets::window_set_create,
        window_sets::window_set_put_window,
        window_sets::window_set_fields,
        window_sets::pick_window_set,
        window_sets::window_set_import,
        window_sets::window_set_delete,
        window_sets::window_sets_assign,
        window_sets::window_sets_titles,
        window_sets::window_sets_open,
        window_sets::window_sets_claim,
        kwin::window_place,
        kwin::window_kwin_geometry,
        kwin::window_kwin_client,
        kwin::kwin_cursor,
        session_history_token,
        frontend_log::log,
        links::open_link,
        links::link_check,
        updates::update_saved,
        updates::update_restore,
        updates::update_status,
        updates::update_check,
        updates::update_install,
        updates::update_restart,
    ]
}

/// Pins a generated handler's type, so two can be combined in one closure.
fn typed<F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool>(f: F) -> F {
    f
}

/// macOS: the Dock shows the app's icon (icons/icon-macos.png, from art/termpaper_icon_macos.png) when it runs
/// from outside an app bundle too, as a release binary does; a bundle's is its .icns already. It is
/// for those release binaries: in a dev build Tauri has already set the Dock icon from the config's
/// first PNG, which this replaces with the same art at 512 px.
#[cfg(target_os = "macos")]
fn dock_icon() {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;
    let in_bundle = std::env::current_exe().ok().is_some_and(|exe| {
        exe.ancestors()
            .any(|dir| dir.extension().is_some_and(|e| e == "app"))
    });
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    if in_bundle {
        return;
    }
    let data = NSData::with_bytes(include_bytes!("../icons/icon-macos.png"));
    match NSImage::initWithData(NSImage::alloc(), &data) {
        // SAFETY: on the main thread (mtm), with an image.
        Some(image) => unsafe {
            NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&image))
        },
        None => applog::warn("the Dock icon could not be read"),
    }
}

/// Linux: the desktop entry and icons a build run in place needs for its windows' icon
/// (`desktop_entry`), written before the first window; never by a run with a profile (a self-test).
#[cfg(target_os = "linux")]
fn desktop_entry_at_start() {
    let var = |k: &str| std::env::var_os(k);
    if !desktop_entry::wanted(self_test::profile().is_some(), cfg!(debug_assertions), var) {
        return;
    }
    let (Some(places), Ok(exe)) = (
        desktop_entry::Places::from_env(var),
        std::env::current_exe(),
    ) else {
        return;
    };
    if !desktop_entry::own_identity(IDENTIFIER) {
        return;
    }
    match desktop_entry::ensure(&exe, &places) {
        Ok(desktop_entry::Outcome::Written) => applog::info(&format!(
            "desktop entry and icons written in {} for {}",
            places.data_home.display(),
            exe.display()
        )),
        Ok(desktop_entry::Outcome::Installed(at)) => applog::info(&format!(
            "desktop entry: an installed one at {}",
            at.display()
        )),
        Ok(desktop_entry::Outcome::Removed(at)) => applog::info(&format!(
            "desktop entry: an installed one at {}; the one made at start and its icons removed from {}",
            at.display(),
            places.data_home.display()
        )),
        Ok(desktop_entry::Outcome::Current) => {}
        Err(e) => applog::warn(&format!("desktop entry not written: {e}")),
    }
}

/// macOS and Linux: a window that has begun to load a page other than the app's goes back to the app's
/// (engine.rs: the guard lets a frame go to its window's background page, and on these platforms cannot
/// tell a frame's navigation from the window's).
#[cfg(not(windows))]
fn keep_app_page(webview: &tauri::Webview, url: &tauri::Url) {
    let dev = if cfg!(debug_assertions) {
        tauri::Manager::config(webview).build.dev_url.clone()
    } else {
        None
    };
    if engine::window_url_allowed(url, dev.as_ref()) {
        return;
    }
    applog::warn(&format!(
        "window {}: its own page went to {}: back to the app's",
        webview.label(),
        url.scheme()
    ));
    let app = dev
        .and_then(|d| d.join("index.html").ok())
        .or_else(|| tauri::Url::parse("tauri://localhost/index.html").ok());
    if let Some(app) = app {
        if let Err(e) = webview.navigate(app) {
            applog::error(&format!(
                "window {}: not sent back to the app's page: {e}",
                webview.label()
            ));
        }
    }
}

pub fn run() {
    // Dev harness only: heaptrack in Termpaper's own process (for a leak hunt, which traces
    // its web processes too), started again here, at once, with it preloaded: heaptrack takes itself out
    // of LD_PRELOAD for the processes this one starts.
    #[cfg(all(feature = "dev-harness", target_os = "linux"))]
    heaptrack_self();
    // Before any DLL is loaded by bare name: the current directory is no place to find one.
    let dll_search = harden_dll_search();
    // An installer's call (installer.rs): the processes run from the install folder, and nothing else.
    if let Some(status) = installer::run(&std::env::args_os().collect::<Vec<_>>()) {
        std::process::exit(status);
    }
    // A restart's holder (holder.rs): the shells' handles kept until the next run takes them.
    #[cfg(windows)]
    if let Some(status) = holder::run(&std::env::args_os().collect::<Vec<_>>()) {
        std::process::exit(status);
    }
    let launch_args = match Args::parse_line(std::env::args_os()) {
        Ok(args) => args,
        // A caller's mistake (`termpaper --nope -w top`) is said, not taken for a plain launch.
        // So is a terminal's (`termpaper --nope`, Linux and macOS): a launcher's is not.
        Err(e)
            if std::env::args_os()
                .any(|a| ["-w", "-W", "-e", "--", "--silent"].iter().any(|m| a == *m))
                || (cfg!(unix) && spawn::detach::on_a_terminal()) =>
        {
            // --help and --version are output, not errors: stdout, where a pipe takes them.
            if cfg!(unix) && !e.use_stderr() {
                use std::io::Write;
                // A closed stdout is no reason to panic.
                let _ = write!(std::io::stdout().lock(), "{}", e.render());
                std::process::exit(0);
            }
            spawn::client::say(e.render().to_string().trim_end());
            std::process::exit(if e.use_stderr() { 2 } else { 0 });
        }
        Err(_) => Args::default(),
    };
    // termpaper --silent -- COMMAND: the command alone, with no window at all (`silent`).
    match launch_args.silent_command() {
        Ok(Some(command)) => std::process::exit(silent::run(&command)),
        Ok(None) => {}
        Err(usage) => {
            spawn::client::say(&format!("termpaper: {usage}"));
            std::process::exit(2);
        }
    }
    // termpaper -w / -W (and -e / --, as -W): the caller's side, which opens no window of its own.
    if let Some(spawn) = launch_args.spawn() {
        std::process::exit(spawn::client::run(&launch_args, spawn));
    }
    #[cfg(windows)]
    if let Some(handle) = &launch_args.spawn_waiter {
        std::process::exit(spawn::client::run_waiter(handle));
    }
    // A plain launch from a terminal (Linux, macOS) never runs the app itself (`spawn::detach`).
    let launch = spawn::detach::this_launch(&launch_args);
    // The mark of an app a terminal's launch started is not its panes'.
    spawn::detach::take_own_mark();
    if spawn::detach::how_to_start(&launch) == spawn::detach::Start::Detach {
        std::process::exit(launch_from_a_terminal());
    }
    // Fixed at start, not at the first window's first save.
    std::sync::LazyLock::force(&RUN_ID);
    // A self-test run, or a run given --profile, keeps everything in its profile, never the user's.
    if let Some(profile) = self_test::choose_profile(&launch_args, &std::env::temp_dir(), *RUN_ID) {
        self_test::set_profile(profile);
    }
    // The dev harness's variables, read and taken out of the environment before any thread starts.
    dev_harness::take_environment();
    let self_test_run = launch_args.self_test.is_some();
    if self_test_run {
        self_test::mark_self_test_run();
    }
    // Windows' Redirection Guard, inherited from what started this run (an installer's start): this
    // run starts again through the desktop shell, without it, and exits, before it claims anything.
    #[cfg(windows)]
    let redirection_guard = redirection_guard::start_again_without_it(self_test_run);
    // One app per user: a launch while it runs hands itself to it and exits; the first listens on
    // the user's channel from here on. A run with a profile of its own neither forwards to the
    // user's running Termpaper (which would open a window there, focused) nor hears from later
    // launches: it listens on its profile's channel, at setup.
    let claimed = if self_test::profile().is_none() {
        Some(claim_or_hand_over(&launch_args))
    } else {
        None
    };
    // The end-to-end test's app, which has no display (debug builds only).
    #[cfg(debug_assertions)]
    let claimed = match (claimed, std::env::var_os(spawn::detach::TEST_NO_GUI)) {
        (Some(Ok(listener)), Some(record)) => {
            spawn::detach::serve_headless(listener, record.into())
        }
        (claimed, _) => claimed,
    };
    let early_log = open_log_early();
    // Linux: no session bus, none needed (before GTK starts, and before any other thread).
    #[cfg(target_os = "linux")]
    {
        // Dev harness only: WebKit's inspector server for this Termpaper alone (the harness's own
        // window, which shares its environment, would take WEBKIT_INSPECTOR_HTTP_SERVER first), for a
        // leak hunt's heap snapshots.
        #[cfg(feature = "dev-harness")]
        if let Some(at) = std::env::var_os("TERMPAPER_DEV_HARNESS_WEBKIT_INSPECTOR") {
            std::env::set_var("WEBKIT_INSPECTOR_HTTP_SERVER", at);
        }
        // Its display backend first (X11 under WSLg: `backend`), then its bus.
        #[allow(unused_mut)]
        let mut backend_set = backend::prepare();
        backend::set_memory_pressure();
        // Kept from the panes too: a WebKitGTK program started in one would take the same port.
        #[cfg(feature = "dev-harness")]
        if std::env::var_os("TERMPAPER_DEV_HARNESS_WEBKIT_INSPECTOR").is_some() {
            backend_set.push("WEBKIT_INSPECTOR_HTTP_SERVER".to_string());
        }
        // Dev harness only: heaptrack in its launch mode (LD_PRELOAD, no ptrace) in the processes this
        // Termpaper starts from here on (its web and network processes), each writing its raw trace to
        // <dir>/heaptrack.<pid>; kept from the panes. For a leak hunt.
        #[cfg(feature = "dev-harness")]
        if let Some(dir) = std::env::var_os("TERMPAPER_DEV_HARNESS_HEAPTRACK") {
            let lib = std::env::var("TERMPAPER_DEV_HARNESS_HEAPTRACK_LIB")
                .unwrap_or_else(|_| "/usr/lib/heaptrack/libheaptrack_preload.so".into());
            let preload = match std::env::var("LD_PRELOAD") {
                Ok(p) if !p.is_empty() => format!("{lib}:{p}"),
                _ => lib,
            };
            std::env::set_var("LD_PRELOAD", &preload);
            let mut out = std::path::PathBuf::from(dir);
            out.push("heaptrack.$$");
            std::env::set_var("DUMP_HEAPTRACK_OUTPUT", &out);
            applog::info(&format!("heaptrack: {preload} into {}", out.display()));
            backend_set.push("LD_PRELOAD".to_string());
            backend_set.push("DUMP_HEAPTRACK_OUTPUT".to_string());
        }
        let no_bus = sessionbus::prepare(backend_set);
        if !no_bus.is_empty() {
            let set: Vec<String> = no_bus.iter().map(|(k, v)| format!("{k}={v}")).collect();
            let dead = no_bus.iter().any(|(_, v)| v == sessionbus::NO_BUS_ADDRESS);
            applog::info(&if dead {
                format!(
                    "no D-Bus session bus: none used ({}; panes get neither)",
                    set.join(", ")
                )
            } else {
                format!(
                    "D-Bus session bus: systemd's, where GLib does not look ({})",
                    set.join(", ")
                )
            });
        }
    }
    // A test's run never starts a GUI (debug builds only).
    #[cfg(any(debug_assertions, target_os = "linux"))]
    let log_path = early_log.as_ref().ok().cloned();
    #[cfg(debug_assertions)]
    if let Some(forbid) = std::env::var_os(spawn::detach::TEST_FORBID_GUI) {
        // `exit:<code>`: as an app that dies saying nothing.
        if let Some(code) = forbid
            .to_str()
            .and_then(|f| f.strip_prefix("exit:"))
            .and_then(|c| c.parse().ok())
        {
            std::process::exit(code);
        }
        cannot_start(
            "a test forbids a window (TERMPAPER_TEST_FORBID_GUI)",
            log_path.as_deref(),
        );
    }
    // GTK cannot start without a display: said, rather than a panic in tao.
    #[cfg(target_os = "linux")]
    if !spawn::detach::has_display(
        |name: &str| std::env::var_os(name),
        |p: &std::path::Path| {
            use std::os::unix::fs::FileTypeExt;
            std::fs::metadata(p).is_ok_and(|m| m.file_type().is_socket())
        },
    ) {
        cannot_start(
            "no display (no DISPLAY, and no Wayland socket)",
            log_path.as_deref(),
        );
    }
    // GTK on the backend chosen, falling back to Wayland where X11 was chosen and fails (`backend`);
    // said, rather than a panic in tao, where it starts on nothing.
    #[cfg(target_os = "linux")]
    if let Err(why) = backend::start_gtk() {
        cannot_start(&why, log_path.as_deref());
    }

    // macOS: a run that takes no focus (a self-test, the split pane wheel-up repro, the dev harness's soak
    // and automatic steps) does not activate itself as it finishes launching, which tao does by default
    // (activateIgnoringOtherApps): the user's app keeps the front. A normal start activates as ever.
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(
        !(launch_args.self_test.is_some() || repro_split_wheel() || dev_harness::asks_unfocused()),
    );
    // macOS: a window's web content process ending reloads its page (crash.rs), as WebView2's and
    // WebKitGTK's do.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(crash::terminated);
    // macOS: the menu bar, Termpaper's own menus in it and its Edit menu's Select All the app's (edit_menu.rs).
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(edit_menu::menu)
        .on_menu_event(edit_menu::chosen);
    let app = builder
        .channel_interceptor(channel_post::intercept)
        // No engine prompt: every permission a document asks for is refused (engine.rs).
        .on_permission_request(engine::on_permission_request)
        .plugin(engine::guard())
        .plugin(frame::plugin())
        .manage(SessionManager::new())
        .manage(LaunchArgs(launch_args))
        .manage(audio::Watched::default())
        .manage(capture::Windows::default())
        .manage(session::ReadyWindows::default())
        .manage(window_files::WindowFiles::default())
        .manage(window_sets::Members::default())
        .manage(tear_off::TearOffs::default())
        .manage(checkpoint::Checkpoints::default())
        .manage(self_test::Store::default())
        .manage(frontend_log::FrontendLog::default())
        .manage(spawn::app::Spawns::default())
        .manage(updates::Found::default())
        // Updates from GitHub releases (tauri.conf.json plugins.updater), through updates.rs's commands.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // The windows' background pages (Settings' Background type: Webpage), each from its window's token.
        .register_asynchronous_uri_scheme_protocol(background_page::SCHEME, background_page::handle)
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                // macOS and Linux: a window's own page that is not the app's is put back at once (the
                // navigation guard lets frames go to their background page, and cannot tell them apart).
                #[cfg(not(windows))]
                keep_app_page(webview, payload.url());
                capture::watch(webview);
                crash::watch(webview);
                // KDE on Wayland, in the dev harness's unfocused run: the window kept above the others,
                // or covered it would draw nothing (kwin.rs).
                #[cfg(target_os = "linux")]
                if let Some(window) = webview.app_handle().get_webview_window(webview.label()) {
                    kwin::keep_above_unfocused(window);
                }
            }
            // macOS: a transparent window's shadow is drawn from its content, which its page paints.
            #[cfg(target_os = "macos")]
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                chrome::refresh_shadow_when_settled(&webview.window());
            }
        })
        .on_window_event(|window, event| {
            // A screen space background follows the window's place, size and scale (screen_space.rs).
            if matches!(
                event,
                tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. }
            ) {
                screen_space::changed(window);
            }
            // macOS: dark or light mode changed, and the window background's color with it.
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::ThemeChanged(_) = event {
                chrome::appearance_changed(window);
            }
            // macOS: its corners square while it is full screen, round otherwise
            // (`mac_zoom::square`), followed at each resize, whatever made it.
            // In the system's frame AppKit rounds the titled window itself.
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::Resized(_) = event {
                use tauri::Manager;
                if let Some(webview) = window.get_webview_window(window.label()) {
                    if !frame::system() {
                        chrome::round_corners(window, !mac_zoom::square(&webview));
                    }
                    // Its shadow drawn again for its new size, once the resize has settled.
                    chrome::refresh_shadow_when_settled(window);
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                use tauri::Manager;
                #[cfg(target_os = "macos")]
                chrome::forget(window.label());
                window.state::<capture::Windows>().forget(window.label());
                // Its sessions have no pane left (torn-off ones aside, on their way elsewhere),
                // nor do the torn-off ones it was opened for and had not adopted.
                window
                    .state::<session::ReadyWindows>()
                    .forget(window.label());
                crash::forget(window.label());
                full_screen_bar::forget(window.label());
                recycle::forget(window.label());
                background_page::forget(window.label());
                system_sound::forget(window.app_handle(), window.label());
                screen_space::forget(window.label());
                kwin::forget(window.label());
                launch_window_gone(window);
                window
                    .state::<window_files::WindowFiles>()
                    .take(window.label());
                window
                    .state::<window_sets::Members>()
                    .forget(window.label());
                window
                    .state::<checkpoint::Checkpoints>()
                    .forget(window.label());
                let sessions = window.state::<SessionManager>();
                sessions.close_owned_by(window.label());
                sessions.close_moving_to(window.label());
                window
                    .state::<tear_off::TearOffs>()
                    .forget_target(window.label());
                window
                    .state::<spawn::app::Spawns>()
                    .forget_window(window.label());
                dev_harness::window_destroyed(window.label());
            }
        })
        .setup(move |app| {
            recycle::start(app.handle());
            // macOS: each window entering and leaving full screen heard (full_screen_bar.rs).
            full_screen_bar::install(app.handle());
            // KDE on Wayland: KWin scripts an ended Termpaper left loaded, unloaded (kwin.rs).
            kwin::clean_stale_watches();
            // Opened before GTK (`open_log_early`); else Tauri's own path, now.
            if let Err(early) = &early_log {
                let log_dir = match self_test::profile() {
                    Some(profile) => Ok(self_test::log_dir(profile)),
                    None => app.path().app_log_dir(),
                };
                match log_dir
                    .map_err(|e| e.to_string())
                    .and_then(|dir| applog::init(&dir).map_err(|e| e.to_string()))
                {
                    Ok(path) => applog::started(&format!(
                        "Termpaper {} started; log {} (not at first: {early})",
                        env!("CARGO_PKG_VERSION"),
                        path.display()
                    )),
                    Err(e) => eprintln!("cannot open the log: {e}"),
                }
            }
            // A restart that kept the shells (restart.rs): what the run before handed on is this run's,
            // its windows parked for their pages, before any page loads.
            restart::take_over(
                &app.state::<SessionManager>(),
                &app.state::<tear_off::TearOffs>(),
            );
            if let Some(profile) = self_test::profile() {
                applog::info(&format!(
                    "profile {}: settings and sessions in {}, WebView2 data in {}",
                    profile.display(),
                    self_test::data_dir(profile).display(),
                    self_test::webview_dir(profile).display()
                ));
            }
            // ConPTY and the DLL search are Windows' alone: elsewhere their lines would only mislead.
            #[cfg(windows)]
            {
                if let Some(exe_dir) = std::env::current_exe()
                    .ok()
                    .and_then(|exe| exe.parent().map(|d| d.to_path_buf()))
                {
                    applog::info(&conpty_host::startup_report(&exe_dir));
                }
                match &redirection_guard {
                    redirection_guard::Outcome::Off => applog::info(&redirection_guard.log_line()),
                    _ => applog::warn(&redirection_guard.log_line()),
                }
                match &dll_search {
                    Ok(()) => applog::info("DLL search: current directory excluded"),
                    Err(e) => {
                        applog::warn(&format!("DLL search: current directory not excluded: {e}"))
                    }
                }
            }
            #[cfg(not(windows))]
            let _ = &dll_search;
            #[cfg(target_os = "macos")]
            dock_icon();
            #[cfg(target_os = "linux")]
            desktop_entry_at_start();
            // The dev harness that started this run, if one did and may: heard before the first page loads,
            // and before what its own test asks of the windows (`dev_harness::unfocused`) is read.
            dev_harness::start(app.handle());
            // A self-test run, or the dev harness's own test, never activates a window of its own (setup runs
            // on the UI thread).
            #[cfg(windows)]
            if app.state::<LaunchArgs>().0.self_test.is_some()
                || app.state::<LaunchArgs>().0.unfocused
                || dev_harness::unfocused()
            {
                self_test::refuse_activation();
            }
            // An installer's ask to save and quit for an update (installer.rs `close`).
            updates::listen(app.handle());
            // A package upgraded under this run, an app replaced in Applications: the gears' dot.
            updates::watch_replaced(app.handle());
            applog::info(&format!(
                "install: {:?} {} ({})",
                updates::this_kind(),
                app.package_info().version,
                updates::program().display()
            ));
            // termpaper -w / -W reach this run here (the profile's channel, else the user's).
            let claimed = match claimed {
                Some(Ok(listener)) => Some(listener),
                Some(Err(why)) => {
                    applog::warn(&format!("spawn: this run hears no later launch: {why}"));
                    None
                }
                None => None,
            };
            spawn::app::listen(app.handle(), claimed);
            // Started by -w/-W with no Termpaper running: only the window asked for opens, and with
            // none open after a while (the request went wrong), the app goes.
            if app.state::<LaunchArgs>().0.spawn_server {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(60));
                    if handle.webview_windows().is_empty() {
                        applog::warn("spawn: started for a request, but no window opened: exiting");
                        handle.exit(0);
                    }
                });
            }
            // The main window (tauri.conf.json, create: false), built here so a --self-test run shows it
            // without activating it (SW_SHOWNOACTIVATE) and never moves the focus.
            // The window frame (Settings > Window frame) for every window of this run.
            frame::init(app.handle());
            theme::init(app.handle());
            // The experimental flags (Settings > Experimental), likewise for the whole run.
            experimental::init(app.handle());
            // Settings' detailed log, from Tauri's own settings folder (open_log_early read it already
            // from where it is expected to be); then followed as settings.json changes (start_watcher).
            if let Ok(dir) = config::data_dir(app.handle()) {
                config::apply_log_setting(&dir);
            }
            if !app.state::<LaunchArgs>().0.spawn_server {
                open_main_window(app.handle())?;
            }
            // Temporary files of writes the last run never finished.
            if let Ok(dir) = config::data_dir(app.handle()) {
                std::thread::spawn(move || {
                    let swept = config::sweep_temporary_files(&dir);
                    if swept > 0 {
                        applog::info(&format!(
                            "removed {swept} temporary file(s) left by unfinished writes"
                        ));
                    }
                });
            }
            config::start_watcher(app.handle().clone());
            // The platform's chrome color, told to every window as it changes.
            chrome::watch(app.handle());
            // Up, its first window open: a terminal's launch waiting for it may go.
            spawn::app::up();
            Ok(())
        })
        .invoke_handler({
            // The self-test's commands are in a handler of their own, which a command reaches only in a
            // --self-test run (self_test::routes_to_self_test); the app's handler has none of them.
            let (_, harness_handler) = harness_commands();
            let (_, app_handler) = app_commands();
            move |invoke| {
                if self_test::routes_to_self_test(invoke.message.command(), self_test_run) {
                    harness_handler(invoke)
                } else {
                    app_handler(invoke)
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // macOS: a run of the dev harness that takes no focus (its soak, its automatic steps) is an accessory
    // app, which the system does not bring to the front as it starts (tao activates an app as it finishes
    // launching); its windows still show, unfocused. Set before the app runs, where the start reads it.
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        if dev_harness::asks_unfocused() {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        }
        app
    };

    // Intercept Ctrl+C: kill child processes, then hard-exit to avoid
    // WebView2's window class unregistration race on Windows.
    let handle = app.handle().clone();
    ctrlc::set_handler(move || {
        let manager = handle.state::<SessionManager>();
        manager.kill_all();

        // Hard-terminate: skip atexit handlers where WebView2's
        // UnregisterClassW races and prints spurious errors.
        #[cfg(windows)]
        unsafe {
            extern "system" {
                fn TerminateProcess(handle: isize, exit_code: u32) -> i32;
                fn GetCurrentProcess() -> isize;
            }
            TerminateProcess(GetCurrentProcess(), 0);
        }

        #[cfg(not(windows))]
        std::process::exit(0);
    })
    .ok();

    app.run(|app_handle, event| {
        // macOS: the Dock or Finder opening the running app.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = &event {
            becomes_ordinary(app_handle);
        }
        // macOS: a script (.command, .tool, .sh) or a terminal URL (x-man-page:, ssh:) opened with
        // Termpaper (Info.plist): a window running it.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            open_with::open(app_handle, urls);
        }
        if let tauri::RunEvent::Exit = event {
            // Said, so a log that ends shows how: a quit, not a crash (which says nothing).
            applog::info("exit: Termpaper quits (its last window closed, or asked to)");
            channel_post::exiting();
            ending(app_handle);
            // Normal exit (window close, etc.): clean up child processes
            let manager = app_handle.state::<SessionManager>();
            manager.kill_all();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[test]
    fn xterm_is_told_the_bundled_conpty_rewraps_whatever_the_system() {
        // Windows 10's own ConPTY (19045) does not rewrap; the bundled one does, on any Windows.
        assert_eq!(conpty_build_for(19045, false), 19045);
        assert!(conpty_build_for(19045, true) >= 21376);
        assert_eq!(conpty_build_for(22631, true), 22631);
        assert_eq!(conpty_build_for(22631, false), 22631);
    }

    #[test]
    fn the_launch_window_ends_with_its_window_and_with_no_other() {
        let mut launch = LaunchPending(None);
        launch.set("main", true);
        // Another window going leaves it up.
        assert!(!launch.gone("termpaper-2"));
        assert_eq!(launch.0.as_deref(), Some("main"));
        // Its own window going ends it, once.
        assert!(launch.gone("main"));
        assert!(launch.0.is_none());
        assert!(!launch.gone("main"));
        // A choice ends it too, and its window going later says nothing.
        launch.set("main", true);
        launch.set("main", false);
        assert!(!launch.gone("main"));
    }

    #[test]
    fn each_launchs_window_has_a_label_of_its_own() {
        let labels: std::collections::HashSet<String> = (0..1000).map(|_| launch_label()).collect();
        assert_eq!(labels.len(), 1000);
        assert!(labels.iter().all(|l| l.starts_with("termpaper-")));
    }

    #[test]
    fn a_launchs_shell_is_one_query_value() {
        assert_eq!(launch_url(None), "index.html");
        assert_eq!(
            launch_url(Some("/bin/zsh")),
            "index.html?shell=%2Fbin%2Fzsh"
        );
        assert_eq!(
            launch_url(Some("x&spawn=1")),
            "index.html?shell=x%26spawn%3D1",
            "no parameter of its own"
        );
    }

    #[test]
    fn the_log_folder_is_tauris() {
        // The forwarding launch writes the app's log before any Tauri exists (`log_dir_early`).
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], IDENTIFIER);
        let dir = log_dir_early().unwrap();
        assert!(dir.is_absolute());
        assert!(dir.to_string_lossy().contains(IDENTIFIER), "{dir:?}");
    }

    fn report_path(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("termpaper-{name}-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    /// The commands a handler registers, by their own names (a listed path's last segment), sorted.
    fn registered(listed: &[&str]) -> Vec<String> {
        let mut names: Vec<String> = listed
            .iter()
            .map(|path| path.rsplit("::").next().unwrap().trim().to_string())
            .collect();
        names.sort();
        names
    }

    fn sorted(names: &[&str]) -> Vec<String> {
        let mut names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
        names.sort();
        names
    }

    #[test]
    fn the_handlers_register_the_contracts_commands() {
        // The frontend calls only contract.json's commands (src/invoke.ts): each must be here, and only them.
        assert_eq!(registered(app_commands().0), sorted(contract::APP_COMMANDS));
        assert_eq!(
            registered(harness_commands().0),
            sorted(contract::SELF_TEST_COMMANDS)
        );
    }

    #[test]
    fn a_self_test_window_never_takes_the_focus() {
        assert!(window_takes_focus(&Args::default()));
        assert!(!window_takes_focus(&Args {
            self_test: Some("canvas".into()),
            ..Args::default()
        }));
        assert!(!window_takes_focus(&Args {
            self_test: Some("app".into()),
            ..Args::default()
        }));
    }

    #[test]
    fn an_unfocused_run_never_takes_the_focus() {
        // An install test's run, started again so by the installer (installer.rs `relaunch_args`).
        let args = Args::parse_line(["termpaper", "--unfocused"]).unwrap();
        assert!(args.unfocused);
        assert!(!window_takes_focus(&args));
        assert!(!Args::parse_line(["termpaper"]).unwrap().unfocused);
    }

    #[test]
    fn the_main_window_is_built_at_setup_where_its_focus_is_decided() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let window = &conf["app"]["windows"][0];
        assert_eq!(window["create"].as_bool(), Some(false));
        assert_eq!(window["label"].as_str(), Some("main"));
    }

    #[test]
    fn the_profile_flag_parses() {
        let args =
            Args::try_parse_from(["termpaper", "--self-test", "app", "--profile", "D:/p"]).unwrap();
        assert_eq!(args.profile.as_deref(), Some("D:/p"));
        assert!(
            Args::try_parse_from(["termpaper", "--self-test", "canvas", "--real-input"]).is_err()
        );
    }

    #[test]
    fn finish_self_test_does_nothing_outside_self_test_mode() {
        let path = report_path("not-self-test");
        let args = Args {
            report: Some(path.to_string_lossy().into_owned()),
            ..Args::default()
        };
        assert_eq!(self_test_exit(&args, "{}", true), None);
        assert!(!path.exists());
    }

    #[test]
    fn finish_self_test_writes_the_report_and_exits_with_the_result_in_self_test_mode() {
        let path = report_path("self-test");
        let args = Args {
            self_test: Some("canvas".into()),
            report: Some(path.to_string_lossy().into_owned()),
            ..Args::default()
        };
        assert_eq!(self_test_exit(&args, "{\"passed\":false}", false), Some(1));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{\"passed\":false}"
        );
        assert_eq!(self_test_exit(&args, "{}", true), Some(0));
        let _ = std::fs::remove_file(&path);
    }
}
