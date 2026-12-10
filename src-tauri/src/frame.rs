//! The window's frame (Settings > Window frame, src/frame.ts): Termpaper's own (every window
//! undecorated, its title bar the page's), or the system's (the default), where the platform draws the frame and its
//! window buttons and the page draws the tab strip beside or below them
//! (reference/designs/native-window-look.md, "The designs as built").
//!
//! The setting is read once, at start (`init`), and every window of the run is built for it: a window
//! is never re-decorated in place. In System mode:
//! - **Windows:** a decorated window whose caption is taken into its client area (`WM_NCCALCSIZE`), with
//!   DWM's frame extended under the strip and DWM's own caption buttons (`DwmDefWindowProc`, which
//!   gives Snap Layouts); the web view's host has a window region without the buttons and the top
//!   resize band, so they are hit there (`windows`).
//! - **macOS:** a standard titled window: macOS's own title bar at its normal height, the real traffic
//!   lights, and the strip below it (the user's choice). A first click on an inactive window acts as
//!   well.
//! - **Linux:** a decorated window: the window manager's title bar (KWin's, Mutter's), or GTK's own where
//!   the desktop draws none, with the strip below it. tao's own Wayland header bar is taken off before
//!   the window is shown (`linux`).

/// The window's frame, for the whole run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Frame {
    /// Termpaper's: undecorated, its title bar the page's.
    Termpaper,
    /// The system's: the platform's own frame and window buttons (the default).
    #[default]
    System,
}

impl Frame {
    /// As settings.json and the frontend have it.
    pub fn name(self) -> &'static str {
        match self {
            Frame::Termpaper => "termpaper",
            Frame::System => "system",
        }
    }
}

/// The frame settings.json asks for (`windowFrame`): Termpaper's only for "termpaper", else the system's
/// (absent, unreadable, anything else).
pub fn from_settings(json: &str) -> Frame {
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    match serde_json::from_str::<serde_json::Value>(json) {
        Ok(v) if v.get("windowFrame").and_then(|f| f.as_str()) == Some("termpaper") => {
            Frame::Termpaper
        }
        _ => Frame::System,
    }
}

/// The run's frame, once read.
static MODE: std::sync::OnceLock<Frame> = std::sync::OnceLock::new();

/// Reads the frame from the settings, once, before the first window: the run keeps it, whatever
/// settings.json says later (it applies at the next start).
pub fn init(app: &tauri::AppHandle) {
    let frame = crate::config::read_settings(app.clone())
        .map(|text| from_settings(&text))
        .unwrap_or_default();
    // Said either way: a run's frame is its start's, which the log tells a hand check.
    if MODE.set(frame).is_ok() {
        crate::applog::info(&format!(
            "window frame: {} (settings.json's windowFrame at this start; a change applies at the next)",
            match frame {
                Frame::System => "the system's",
                Frame::Termpaper => "Termpaper's",
            }
        ));
    }
}

/// The run's frame: Termpaper's until `init` (nothing is decorated for a frame not yet read), then the
/// one settings.json had (the system's by default).
pub fn mode() -> Frame {
    MODE.get().copied().unwrap_or(Frame::Termpaper)
}

/// Whether the run's windows have the system's frame.
pub fn system() -> bool {
    mode() == Frame::System
}

/// The tab strip's height in CSS px in Termpaper's frame, and in the system's where the platform does
/// not set it (src/styles/titlebar.css).
pub const STRIP_HEIGHT: f64 = 36.0;

/// Where the platform's frame leaves the tab strip room, for the frontend (`window_frame`), in CSS px.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// "termpaper" or "system" (`Frame::name`).
    pub mode: &'static str,
    /// The platform the frame is drawn by: "windows", "macos" or "linux" (Rust's `std::env::consts::OS`).
    pub platform: &'static str,
    /// The strip's height: macOS's title bar height in System mode, else STRIP_HEIGHT.
    pub strip_height: f64,
    /// Room on the strip's left (macOS: the traffic lights), right (Windows: DWM's caption buttons) and
    /// top (Windows: the resize band above the tabs, none when maximized).
    pub left: f64,
    pub right: f64,
    pub top: f64,
    /// The page's rows above its monitor's top (Windows' system frame, maximized: the client area keeps
    /// the top border that hangs off the screen, WM_NCCALCSIZE); the screen's top row is this far down
    /// the page. 0 elsewhere.
    pub hang: f64,
}

impl Metrics {
    fn termpaper() -> Metrics {
        Metrics {
            mode: Frame::Termpaper.name(),
            platform: std::env::consts::OS,
            strip_height: STRIP_HEIGHT,
            left: 0.0,
            right: 0.0,
            top: 0.0,
            hang: 0.0,
        }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    fn system(strip_height: f64, left: f64, right: f64, top: f64, hang: f64) -> Metrics {
        Metrics {
            mode: Frame::System.name(),
            platform: std::env::consts::OS,
            strip_height,
            left,
            right,
            top,
            hang,
        }
    }
}

/// The room the frame leaves `window`'s strip now. On the main thread (AppKit's and Win32's).
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    if !system() {
        return Metrics::termpaper();
    }
    #[cfg(windows)]
    return windows::metrics(window);
    // macOS and Linux: the system's title bar above the strip, which keeps its own height.
    #[cfg(not(windows))]
    {
        let _ = window;
        Metrics {
            mode: Frame::System.name(),
            ..Metrics::termpaper()
        }
    }
}

/// `builder` for the run's frame: Termpaper's as it was given (tauri.conf.json's main window, or
/// `open_window`'s), else the system's.
pub fn configure<'a>(
    builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    if !system() {
        return builder;
    }
    let builder = builder.decorations(true);
    // macOS: a standard titled window, its shadow the system's; a first click on an inactive window acts
    // as well as activating it (the user's decision 10, for the panes).
    #[cfg(target_os = "macos")]
    let builder = builder.shadow(true).accept_first_mouse(true);
    // Shown once tao's header bar is off (`after_build`).
    #[cfg(target_os = "linux")]
    let builder = builder.visible(false);
    builder
}

/// Every window gets what the system's frame needs once it is made, whoever made it (`open_window`, or the
/// frontend: src/window-options.ts builds those for the frame as `configure` does), and its corners as
/// the platform rounds them (`apply_rounded_corners` in lib.rs), in either frame.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("termpaper-frame")
        .on_window_ready(|window| {
            after_build(&window);
            crate::apply_rounded_corners(&window);
        })
        .build()
}

/// `url` (an app page, `index.html` with or without a query) with the query that gives its page the
/// system's frame from its first paint (`tpFrame=system-<platform>`, index.html); as it is in Termpaper's.
pub fn page_url(url: &str) -> String {
    if !system() {
        return url.to_string();
    }
    let join = if url.contains('?') { '&' } else { '?' };
    format!("{url}{join}tpFrame=system-{}", std::env::consts::OS)
}

/// The event that tells a window the room its frame leaves the strip may have changed without a resize
/// (Windows' theme or settings moved DWM's buttons): its page asks `window_frame` again.
pub const EVENT: &str = "window-frame";

/// The windows opened not to take the focus (`open_window`'s `focus` false), by label: Linux shows them
/// without presenting them. That is all it can do: on Wayland whether a shown window is activated is the
/// compositor's to decide (KWin activates it), whatever GTK's focus hints say.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
static UNFOCUSED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Says window `label` is opened not to be presented (Linux shows it without presenting it; on Wayland
/// the compositor may still activate it). Kept on Linux alone, where it is taken back.
pub fn opened_unfocused(label: &str) {
    #[cfg(target_os = "linux")]
    if system() {
        crate::session::lock(&UNFOCUSED).push(label.to_string());
    }
    #[cfg(not(target_os = "linux"))]
    let _ = label;
}

/// Whether a window frame.rs shows is presented (asked to have the focus), as its builder would have
/// focused it: never in a self-test run, nor when opened unfocused; else yes, as any app's window the user
/// opens. Not presenting it does not keep it from the focus on Wayland (the compositor's choice).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn takes_focus(label: &str) -> bool {
    let mut unfocused = crate::session::lock(&UNFOCUSED);
    let opened_unfocused = match unfocused.iter().position(|l| l == label) {
        Some(i) => {
            unfocused.remove(i);
            true
        }
        None => false,
    };
    !crate::self_test::self_test_run() && !crate::dev_harness::unfocused() && !opened_unfocused
}

/// What the system's frame needs once `window` is made: on Windows the caption in the client area and
/// DWM's buttons; on macOS its title bar logged (`mac`); on Linux tao's header bar off, then the window
/// shown.
/// At once where this is the main thread (no frame of the standard caption first), else on the main
/// thread's next turn. Nothing in Termpaper's frame.
fn after_build(window: &tauri::Window) {
    if !system() {
        return;
    }
    #[cfg(windows)]
    {
        if windows::on_window_thread(window) {
            windows::install(window);
        } else {
            let built = window.clone();
            let _ = window.run_on_main_thread(move || windows::install(&built));
        }
    }
    #[cfg(target_os = "macos")]
    {
        if objc2::MainThreadMarker::new().is_some() {
            mac::content_below_title_bar(window);
        } else {
            let built = window.clone();
            let _ = window.run_on_main_thread(move || mac::content_below_title_bar(&built));
        }
        mac::log_when_shown(window);
    }
    #[cfg(target_os = "linux")]
    {
        let focus = takes_focus(window.label());
        if gtk::is_initialized_main_thread() {
            linux::show_without_tao_header(window, focus);
        } else {
            let built = window.clone();
            let _ =
                window.run_on_main_thread(move || linux::show_without_tao_header(&built, focus));
        }
    }
}

/// Sets `window`'s inner size (logical px), the size it is saved at (src/window-options.ts `windowSize`).
/// On Windows in the system's frame the window's client is made that size by the window's own frame (its
/// sides and bottom, the caption being client area): tao's `set_inner_size` adds a caption, which would
/// make the client that much taller at each restore. A maximized window, and every other, through tao.
pub fn set_inner_size(window: &tauri::WebviewWindow, width: f64, height: f64) -> tauri::Result<()> {
    #[cfg(windows)]
    if system() && windows::set_client_size(window, width, height) {
        return Ok(());
    }
    window.set_size(tauri::LogicalSize::new(width, height))
}

/// Windows: sets the frame's backdrop under the strip, Mica (`DWMSBT_MAINWINDOW`) or the system's choice
/// (`DWMSBT_AUTO`: the frame's color). Nothing in Termpaper's frame, nor elsewhere.
pub fn set_mica(window: &tauri::WebviewWindow, on: bool) {
    #[cfg(windows)]
    if system() {
        windows::set_mica(window, on);
    }
    let _ = (window, on);
}

/// Full screen mode (src/full-screen.ts): the window's bar hides (`hidden`) or is back. In Windows' system
/// frame DWM's caption buttons and its frame under the strip are taken off meanwhile, and the page told the
/// room the frame now leaves (`windows::set_bar_hidden`); on macOS the bar goes into full screen's title bar
/// window while the window is in macOS's full screen (full_screen_bar.rs), and the menu bar coming down over
/// the window's top is watched meanwhile (menu_bar.rs), in either frame; elsewhere the page alone hides the bar.
pub fn set_bar_hidden(window: &tauri::WebviewWindow, hidden: bool) {
    #[cfg(windows)]
    if system() {
        windows::set_bar_hidden(window, hidden);
    }
    crate::full_screen_bar::bar_hidden(window, hidden);
    crate::menu_bar::watch(window, hidden);
}

/// The page's tabs want a strip `height` CSS px high (Settings' tab font sizes). Windows, the system's frame:
/// DWM's frame is extended under all of it (`windows::set_strip_height`); nothing elsewhere, where the page
/// draws its strip itself. macOS: the bar's catcher in full screen's title bar window is as high
/// (full_screen_bar.rs).
pub fn set_strip_height(window: &tauri::WebviewWindow, height: f64) {
    crate::full_screen_bar::strip_height(window, height);
    #[cfg(windows)]
    if system() && height.is_finite() && height > 0.0 {
        windows::set_strip_height(window, height);
    }
}

/// Windows, the system's frame: the system's resize from the window's top (`windows::resize_from_top`);
/// nothing elsewhere.
#[cfg_attr(not(windows), allow(unused_variables))]
pub fn resize_from_top(window: &tauri::WebviewWindow, corner: bool) {
    #[cfg(windows)]
    if system() {
        windows::resize_from_top(window, corner);
    }
}

/// Windows: the theme changed: each window's caption takes the title row's color again
/// (`windows::paint_caption`), on the main thread. Nothing in Termpaper's frame.
#[cfg(windows)]
pub fn title_row_changed(app: &tauri::AppHandle) {
    use tauri::Manager;
    if !system() {
        return;
    }
    for window in app.webview_windows().into_values() {
        let w = window.as_ref().window();
        let _ = window.run_on_main_thread(move || {
            if let Ok(hwnd) = w.hwnd() {
                windows::paint_caption(hwnd.0 as isize);
            }
        });
    }
}

/// The macOS SDK and the least macOS a Mach-O image was built for (its `LC_BUILD_VERSION`), as
/// "major.minor[.patch]" each; None for anything but a thin 64-bit image with that load command.
/// macOS 26 gives its larger window controls only to an app built with its own SDK (hand check 3).
#[cfg(any(target_os = "macos", test))]
pub fn build_version(image: &[u8]) -> Option<(String, String)> {
    const MH_MAGIC_64: u32 = 0xfeed_facf;
    const LC_BUILD_VERSION: u32 = 0x32;
    let word = |at: usize| -> Option<u32> {
        Some(u32::from_le_bytes(image.get(at..at + 4)?.try_into().ok()?))
    };
    if word(0)? != MH_MAGIC_64 {
        return None;
    }
    let commands = word(16)? as usize;
    let mut at = 32;
    for _ in 0..commands {
        let (cmd, size) = (word(at)?, word(at + 4)? as usize);
        if cmd == LC_BUILD_VERSION {
            // platform, minos, sdk: each version X.Y.Z packed as 16.8.8 bits.
            let version = |v: u32| {
                let (major, minor, patch) = (v >> 16, (v >> 8) & 0xff, v & 0xff);
                if patch == 0 {
                    format!("{major}.{minor}")
                } else {
                    format!("{major}.{minor}.{patch}")
                }
            };
            return Some((version(word(at + 16)?), version(word(at + 12)?)));
        }
        if size == 0 {
            return None;
        }
        at += size;
    }
    None
}

/// The start of a Mach-O image `build_version` needs: its header and load commands, read from `file`
/// (at most `MAX_LOAD_COMMANDS` of them), not the whole program (tens of MB).
#[cfg(any(target_os = "macos", test))]
fn image_head(file: &mut impl std::io::Read) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    const MAX_LOAD_COMMANDS: u64 = 1024 * 1024;
    let mut head = vec![0u8; 32];
    file.read_exact(&mut head)?;
    // sizeofcmds: the load commands' bytes, after the 32 of the 64-bit header.
    let commands = u32::from_le_bytes([head[20], head[21], head[22], head[23]]) as u64;
    file.take(commands.min(MAX_LOAD_COMMANDS))
        .read_to_end(&mut head)?;
    Ok(head)
}

/// macOS: says in the log which SDK this program was built with, and the least macOS it runs on.
#[cfg(target_os = "macos")]
pub fn log_sdk() {
    let read = std::env::current_exe()
        .and_then(std::fs::File::open)
        .and_then(|mut f| image_head(&mut f));
    match read.ok().as_deref().and_then(build_version) {
        Some((sdk, min)) => crate::applog::info(&format!(
            "macOS SDK: built with {sdk} (runs on {min} and later); macOS 26's window controls need the 26 SDK"
        )),
        None => crate::applog::warn("macOS SDK: not read from this program"),
    }
}

/// For the self-test: what DWM's caption buttons, the top band and `points` (CSS px) hit (Windows).
#[cfg(windows)]
pub fn hits(window: &tauri::WebviewWindow, points: &[[f64; 2]]) -> serde_json::Value {
    windows::hits(window, points)
}

/// For the dev harness: where `window`'s web view is on the screen, the top left of its host window
/// (wry's WRY_WEBVIEW child) in physical px, as the system has it (Windows).
#[cfg(windows)]
pub fn webview_screen_origin(window: &tauri::WebviewWindow) -> Option<(i32, i32)> {
    windows::webview_screen_origin(window)
}

/// For the dev harness: `window` maximized (`on`) or restored as the system does it, but never activated
/// (ShowWindow's maximize activates): its style's WS_MAXIMIZE set and its rect the monitor's work area
/// grown by the frame's border, as Windows lays a maximized window out (Windows).
#[cfg(all(windows, feature = "dev-harness"))]
pub fn maximize_quietly(window: &tauri::WebviewWindow, on: bool) -> Result<(), String> {
    windows::maximize_quietly(window, on)
}

/// For the dev harness: a probe for old-style caption buttons painted over DWM's on a hover or a press
/// that slides off (Windows).
#[cfg(all(windows, feature = "dev-harness"))]
pub fn caption_paint(window: &tauri::WebviewWindow) -> serde_json::Value {
    windows::caption_paint(window)
}

/// For the dev harness: press tracking the probe started ended (Windows).
#[cfg(all(windows, feature = "dev-harness"))]
pub fn release_buttons(window: &tauri::WebviewWindow) {
    windows::release_buttons(window)
}

/// For the dev harness: a click on DWM's caption button `index` (0 minimize, 1 maximize or restore, 2
/// close) as the system delivers one: the window found at the button's middle and its hit test there,
/// then, if that is the window itself, a press and a release with that code posted to it (never moving
/// the pointer or activating it). With `dry`, the command the click gives is recorded and not carried
/// out (`caption_issued`): restore and maximize activate the window, close may ask.
#[cfg(all(windows, feature = "dev-harness"))]
pub fn caption_click(window: &tauri::WebviewWindow, index: i32, dry: bool) -> serde_json::Value {
    windows::caption_click(window, index, dry)
}

/// For the dev harness: the command the last caption click gave (`caption_click`), or None.
#[cfg(all(windows, feature = "dev-harness"))]
pub fn caption_issued() -> Option<&'static str> {
    *crate::session::lock(&windows::ISSUED)
}

/// For the dev harness: `window` shown again from minimized as it was, never activated (Windows).
#[cfg(all(windows, feature = "dev-harness"))]
pub fn show_quietly(window: &tauri::WebviewWindow) {
    windows::show_quietly(window)
}

/// For the dev harness: what a press on each of DWM's caption buttons of `window` reaches, as the system
/// finds it (the deepest window there, then its hit test), with the window's maximized state (Windows).
#[cfg(all(windows, feature = "dev-harness"))]
pub fn caption_presses(window: &tauri::WebviewWindow) -> serde_json::Value {
    windows::caption_presses(window)
}

#[cfg(windows)]
mod windows {
    use super::Metrics;
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    struct Margins {
        left: i32,
        right: i32,
        top: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct NcCalcSizeParams {
        rgrc: [Rect; 3],
        lppos: *mut c_void,
    }

    type SubclassProc = unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize;

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(hwnd: isize, proc_: SubclassProc, id: usize, data: usize) -> i32;
        fn RemoveWindowSubclass(hwnd: isize, proc_: SubclassProc, id: usize) -> i32;
        fn DefSubclassProc(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmDefWindowProc(
            hwnd: isize,
            msg: u32,
            wparam: usize,
            lparam: isize,
            result: *mut isize,
        ) -> i32;
        fn DwmExtendFrameIntoClientArea(hwnd: isize, margins: *const Margins) -> i32;
        fn DwmGetWindowAttribute(hwnd: isize, attr: u32, value: *mut Rect, size: u32) -> i32;
        fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const u32, size: u32) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetDpiForWindow(hwnd: isize) -> u32;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn GetSystemMetricsForDpi(index: i32, dpi: u32) -> i32;
        fn IsZoomed(hwnd: isize) -> i32;
        fn GetClientRect(hwnd: isize, rect: *mut Rect) -> i32;
        fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
        fn ClientToScreen(hwnd: isize, point: *mut Point) -> i32;
        fn ScreenToClient(hwnd: isize, point: *mut Point) -> i32;
        fn FindWindowExW(
            parent: isize,
            after: isize,
            class: *const u16,
            title: *const u16,
        ) -> isize;
        fn SetWindowRgn(hwnd: isize, region: isize, redraw: i32) -> i32;
        fn SetWindowPos(
            hwnd: isize,
            after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn FillRect(dc: isize, rect: *const Rect, brush: isize) -> i32;
        fn ReleaseCapture() -> i32;
        fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
        fn GetCursorPos(point: *mut Point) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
    }
    #[link(name = "gdi32")]
    extern "system" {
        fn CreateRectRgn(left: i32, top: i32, right: i32, bottom: i32) -> isize;
        fn CombineRgn(dest: isize, a: isize, b: isize, mode: i32) -> i32;
        fn DeleteObject(object: isize) -> i32;
        fn GetStockObject(index: i32) -> isize;
    }

    const WM_SIZE: u32 = 0x0005;
    const WM_ACTIVATE: u32 = 0x0006;
    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_SETTINGCHANGE: u32 = 0x001A;
    const WM_NCDESTROY: u32 = 0x0082;
    const WM_NCCALCSIZE: u32 = 0x0083;
    const WM_NCHITTEST: u32 = 0x0084;
    const WM_DPICHANGED: u32 = 0x02E0;
    const WM_THEMECHANGED: u32 = 0x031A;
    const WM_DWMCOMPOSITIONCHANGED: u32 = 0x031E;
    const HTNOWHERE: isize = 0;
    const HTMINBUTTON: usize = 8;
    const HTMAXBUTTON: usize = 9;
    const HTCLOSE: usize = 20;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const SC_MINIMIZE: usize = 0xF020;
    const SC_MAXIMIZE: usize = 0xF030;
    const SC_RESTORE: usize = 0xF120;
    const SC_CLOSE: usize = 0xF060;
    const WM_NCMOUSEMOVE: u32 = 0x00A0;
    const WM_NCLBUTTONDOWN: u32 = 0x00A1;
    const WM_NCLBUTTONUP: u32 = 0x00A2;
    const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
    const WM_NCMOUSEHOVER: u32 = 0x02A0;
    const WM_NCMOUSELEAVE: u32 = 0x02A2;
    const HTTOP: isize = 12;
    const HTTOPLEFT: isize = 13;
    const HTTOPRIGHT: isize = 14;
    const SM_CXFRAME: i32 = 32;
    const SM_CYFRAME: i32 = 33;
    const SM_CXPADDEDBORDER: i32 = 92;
    const DWMWA_CAPTION_BUTTON_BOUNDS: u32 = 5;
    const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;
    const DWMSBT_AUTO: u32 = 0;
    const DWMSBT_MAINWINDOW: u32 = 2;
    const RGN_DIFF: i32 = 4;
    const BLACK_BRUSH: i32 = 4;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    /// Mica under the strip (Settings' Mica backdrop, one setting for every window): DWM's caption keeps
    /// its own look then.
    static MICA: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    /// The subclass's id: one per window.
    const SUBCLASS_ID: usize = 0x7470_6672;
    /// The windows whose bar hides (full screen mode, `set_bar_hidden`): no DWM frame under the strip, and
    /// none of DWM's caption buttons, drawn or hit.
    static BARE: std::sync::Mutex<Vec<isize>> = std::sync::Mutex::new(Vec::new());

    fn bare(hwnd: isize) -> bool {
        crate::session::lock(&BARE).contains(&hwnd)
    }

    /// The window's bar hides (`hidden`) or is back: DWM's frame and buttons follow, and its page is told
    /// the room the frame leaves its strip now. On the main thread (a sync command).
    pub fn set_bar_hidden(window: &tauri::WebviewWindow, hidden: bool) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as isize;
        {
            let mut windows = crate::session::lock(&BARE);
            windows.retain(|w| *w != hwnd);
            if hidden {
                windows.push(hwnd);
            }
        }
        extend_frame(hwnd);
        cut_webview(hwnd, None);
        // DWM's buttons drawn again, or not.
        unsafe {
            SetWindowPos(
                hwnd,
                0,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        use tauri::Emitter;
        let _ = window.emit_to(window.label(), super::EVENT, ());
    }

    /// The strip's height in physical px, which the frame is extended by: twice the middle of DWM's
    /// buttons, so the tabs from the window's top have their middle at the buttons' middle (hand check 3);
    /// STRIP_HEIGHT where DWM gives no buttons or implausibly small ones.
    fn strip(hwnd: isize) -> i32 {
        let scale = f64::from(dpi(hwnd)) / 96.0;
        buttons(hwnd)
            .map(|b| b.top + b.bottom)
            .filter(|h| f64::from(*h) >= 28.0 * scale)
            .unwrap_or_else(|| (super::STRIP_HEIGHT * scale).round() as i32)
    }

    /// The resizing border's thickness at `dpi`: the frame and its padding, as DefWindowProc's sides.
    fn band(dpi: u32) -> i32 {
        unsafe {
            GetSystemMetricsForDpi(SM_CYFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi)
        }
    }

    // SAFETY (the Win32 calls through this module): each takes a window handle and plain-old-data
    // out-pointers to locals; a handle gone stale makes the call fail (checked or harmless), never UB.
    fn dpi(hwnd: isize) -> u32 {
        match unsafe { GetDpiForWindow(hwnd) } {
            0 => 96,
            d => d,
        }
    }

    fn maximized(hwnd: isize) -> bool {
        unsafe { IsZoomed(hwnd) != 0 }
    }

    /// The top resize band inside the client area: none while maximized (no border to resize from).
    fn top_band(hwnd: isize) -> i32 {
        if maximized(hwnd) {
            0
        } else {
            band(dpi(hwnd))
        }
    }

    /// DWM's caption buttons, in `hwnd`'s client coordinates (DWM gives them in the window's).
    fn buttons(hwnd: isize) -> Option<Rect> {
        let mut bounds = Rect::default();
        let read = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_BUTTON_BOUNDS,
                &mut bounds,
                std::mem::size_of::<Rect>() as u32,
            )
        };
        if read != 0 || bounds.right <= bounds.left {
            return None;
        }
        let (mut window, mut origin) = (Rect::default(), Point::default());
        unsafe {
            GetWindowRect(hwnd, &mut window);
            ClientToScreen(hwnd, &mut origin);
        }
        let (dx, dy) = (window.left - origin.x, window.top - origin.y);
        Some(Rect {
            left: bounds.left + dx,
            top: bounds.top + dy,
            right: bounds.right + dx,
            bottom: bounds.bottom + dy,
        })
    }

    fn client(hwnd: isize) -> Rect {
        let mut r = Rect::default();
        unsafe { GetClientRect(hwnd, &mut r) };
        r
    }

    /// wry's host window of the web view, a child of the window.
    pub fn webview_screen_origin(window: &tauri::WebviewWindow) -> Option<(i32, i32)> {
        let hwnd = window.hwnd().ok()?.0 as isize;
        let host = webview_host(hwnd);
        if host == 0 {
            return None;
        }
        let mut r = Rect::default();
        (unsafe { GetWindowRect(host, &mut r) } != 0).then_some((r.left, r.top))
    }

    fn webview_host(hwnd: isize) -> isize {
        let class: Vec<u16> = "WRY_WEBVIEW".encode_utf16().chain([0]).collect();
        unsafe { FindWindowExW(hwnd, 0, class.as_ptr(), std::ptr::null()) }
    }

    /// What the subclass keeps of a window (its `dwRefData`, freed at WM_NCDESTROY): the window, to tell
    /// its page; and what its web view's region was last cut for, so it is not cut again for nothing.
    struct State {
        window: tauri::Window,
        cut: std::cell::Cell<Option<[isize; 8]>>,
        /// The window's DPI, as last set (a DPI change scales its client from it).
        dpi: std::cell::Cell<u32>,
        /// The caption button pressed (its hit code), until its release or the mouse leaving: 0 for none.
        pressed: std::cell::Cell<usize>,
    }

    /// Makes `hwnd`'s client `width` x `height` physical px, by its window rect less its client (the
    /// frame round the client as the window has it now); never moving or activating it.
    fn resize_client(hwnd: isize, width: i32, height: i32) {
        let (mut w, c) = (Rect::default(), client(hwnd));
        unsafe {
            GetWindowRect(hwnd, &mut w);
            let frame_w = (w.right - w.left) - c.right;
            let frame_h = (w.bottom - w.top) - c.bottom;
            SetWindowPos(
                hwnd,
                0,
                0,
                0,
                width + frame_w,
                height + frame_h,
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    /// The window's client made `width` x `height` logical px (`super::set_inner_size`); false where it
    /// is maximized, which tao's own setter then handles.
    pub fn set_client_size(window: &tauri::WebviewWindow, width: f64, height: f64) -> bool {
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        let hwnd = hwnd.0 as isize;
        if maximized(hwnd) {
            return false;
        }
        let scale = f64::from(dpi(hwnd)) / 96.0;
        resize_client(
            hwnd,
            (width * scale).round() as i32,
            (height * scale).round() as i32,
        );
        true
    }

    /// The web view's host gets a region of the whole client area less DWM's buttons, so they are the
    /// window's to hit (a child over them would take the mouse). The top resize band elsewhere is the
    /// page's: it draws the tabs whole there, and a press in its band starts the resize (frame.ts,
    /// `window_resize_from_top`; hand check 4: cut out, the band hid the tabs' top 8 px). Not again
    /// for the same host, size, band and buttons as `state` last cut it for (setting a region redraws
    /// the host).
    fn cut_webview(hwnd: isize, state: Option<&State>) {
        let host = webview_host(hwnd);
        if host == 0 {
            return;
        }
        let c = client(hwnd);
        let band = top_band(hwnd);
        // While the bar hides, DWM's buttons are not there to leave room for.
        let b = if bare(hwnd) {
            Rect::default()
        } else {
            buttons(hwnd).unwrap_or_default()
        };
        let key = [c.right, c.bottom, band, b.left, b.top, b.right, b.bottom].map(|v| v as isize);
        let key = [host, key[0], key[1], key[2], key[3], key[4], key[5], key[6]];
        if let Some(state) = state {
            if state.cut.get() == Some(key) {
                return;
            }
            state.cut.set(Some(key));
        }
        unsafe {
            let region = CreateRectRgn(0, 0, c.right, c.bottom);
            if b.right > b.left {
                let hole = CreateRectRgn(b.left, b.top, b.right, b.bottom);
                CombineRgn(region, region, hole, RGN_DIFF);
                DeleteObject(hole);
            }
            // The system owns the region from here (and deletes the one before).
            if SetWindowRgn(host, region, 1) == 0 {
                DeleteObject(region);
            }
        }
    }

    /// Gives DWM's caption, which shows under the strip and behind DWM's buttons, the title row's one
    /// color (chrome.rs `windows_title_row`), whether the window is active or not: left to itself, an
    /// active window's extended frame showed black in dark mode (hand check 3). With Mica, DWM's own.
    /// Fails before Windows 11 (no caption color), where DWM's own stays.
    pub fn paint_caption(hwnd: isize) {
        let color = if MICA.load(std::sync::atomic::Ordering::Relaxed) {
            DWMWA_COLOR_DEFAULT
        } else {
            let crate::chrome::Rgb(r, g, b) = crate::chrome::windows_title_row_now();
            // A COLORREF: 0x00BBGGRR.
            u32::from(r) | u32::from(g) << 8 | u32::from(b) << 16
        };
        unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_COLOR,
                &color,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }

    /// The strips the pages' tabs want, in CSS px, by window (`set_strip_height`): Settings' tab font sizes.
    static WANTED: std::sync::Mutex<Option<std::collections::HashMap<isize, f64>>> =
        std::sync::Mutex::new(None);

    /// DWM's frame under the strip, in physical px for the window's DPI: the caption buttons' strip, or the
    /// one the page's tabs want where that is taller (so Mica, or the frame's color, is under all of it);
    /// none while the bar hides (full screen mode, `set_bar_hidden`): the wanted strip again once it is back.
    fn extend_frame(hwnd: isize) {
        let scale = f64::from(dpi(hwnd)) / 96.0;
        let wanted = crate::session::lock(&WANTED)
            .as_ref()
            .and_then(|m| m.get(&hwnd).copied())
            .unwrap_or(0.0);
        let margins = Margins {
            left: 0,
            right: 0,
            top: if bare(hwnd) {
                0
            } else {
                strip(hwnd).max((wanted * scale).round() as i32)
            },
            bottom: 0,
        };
        unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) };
    }

    /// The window `hwnd` is gone: its wanted strip goes with it.
    fn forget_strip_height(hwnd: isize) {
        if let Some(m) = crate::session::lock(&WANTED).as_mut() {
            m.remove(&hwnd);
        }
    }

    /// The page's tabs want a strip `height` CSS px high: DWM's frame is extended under all of it.
    pub fn set_strip_height(window: &tauri::WebviewWindow, height: f64) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as isize;
        crate::session::lock(&WANTED)
            .get_or_insert_with(Default::default)
            .insert(hwnd, height);
        extend_frame(hwnd);
    }

    /// The top resize band's answer at `lparam` (a screen point), with its corners, over DWM's buttons too,
    /// as on the system's own windows. None below it, outside the client area, and while maximized.
    fn band_hit(hwnd: isize, lparam: isize) -> Option<isize> {
        let top = top_band(hwnd);
        let mut p = Point {
            x: (lparam & 0xffff) as i16 as i32,
            y: ((lparam >> 16) & 0xffff) as i16 as i32,
        };
        unsafe { ScreenToClient(hwnd, &mut p) };
        let width = client(hwnd).right;
        if p.y < 0 || p.y >= top || p.x < 0 || p.x >= width {
            return None;
        }
        let corner = unsafe { GetSystemMetricsForDpi(SM_CXFRAME, dpi(hwnd)) } * 2;
        Some(if p.x < corner {
            HTTOPLEFT
        } else if p.x >= width - corner {
            HTTOPRIGHT
        } else {
            HTTOP
        })
    }

    #[link(name = "user32")]
    extern "system" {
        #[link_name = "MonitorFromWindow"]
        fn monitor_of(hwnd: isize, flags: u32) -> isize;
        #[link_name = "GetMonitorInfoW"]
        fn monitor_info(monitor: isize, info: *mut MonitorInfo) -> i32;
    }
    #[repr(C)]
    struct MonitorInfo {
        size: u32,
        monitor: Rect,
        work: Rect,
        flags: u32,
    }

    /// The monitor `hwnd` is on, its whole rect in screen coordinates.
    fn monitor_rect(hwnd: isize) -> Option<Rect> {
        const MONITOR_DEFAULTTONEAREST: u32 = 2;
        let mut info = MonitorInfo {
            size: std::mem::size_of::<MonitorInfo>() as u32,
            monitor: Rect::default(),
            work: Rect::default(),
            flags: 0,
        };
        (unsafe { monitor_info(monitor_of(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) } != 0)
            .then_some(info.monitor)
    }

    /// Whether screen point `p` is off `monitor` (on another monitor, or on none).
    fn off_monitor(p: Point, monitor: Rect) -> bool {
        p.x < monitor.left || p.x >= monitor.right || p.y < monitor.top || p.y >= monitor.bottom
    }

    /// A maximized window hangs a border off its monitor on each side, and its client area takes the top
    /// one (`WM_NCCALCSIZE`): a press there, on the monitor next to it, is nobody's here, never a caption
    /// button's (DWM's run a border onto a monitor above) nor the strip's.
    fn overhang_hit(hwnd: isize, lparam: isize) -> Option<isize> {
        if !maximized(hwnd) {
            return None;
        }
        let p = Point {
            x: (lparam & 0xffff) as i16 as i32,
            y: ((lparam >> 16) & 0xffff) as i16 as i32,
        };
        monitor_rect(hwnd)
            .filter(|m| off_monitor(p, *m))
            .map(|_| HTNOWHERE)
    }

    /// Whether `msg` with `wparam` is a mouse message over a caption button that DefWindowProc would track
    /// and paint the old-style button for (`subclass`).
    fn classic_button_message(msg: u32, wparam: usize) -> bool {
        matches!(
            msg,
            WM_NCMOUSEMOVE
                | WM_NCLBUTTONDOWN
                | WM_NCLBUTTONUP
                | WM_NCLBUTTONDBLCLK
                | WM_NCMOUSEHOVER
                | WM_NCMOUSELEAVE
        ) && matches!(wparam, HTMINBUTTON | HTMAXBUTTON | HTCLOSE)
    }

    /// The command a click on caption button `code` gives: minimize; maximize, or restore when `maximized`;
    /// close. None for anything else.
    fn caption_command(code: usize, maximized: bool) -> Option<usize> {
        match code {
            HTMINBUTTON => Some(SC_MINIMIZE),
            HTMAXBUTTON if maximized => Some(SC_RESTORE),
            HTMAXBUTTON => Some(SC_MAXIMIZE),
            HTCLOSE => Some(SC_CLOSE),
            _ => None,
        }
    }

    /// A caption button's press (`WM_NCLBUTTONDOWN`, or a double click's second press) and release
    /// (`WM_NCLBUTTONUP`) that DWM left to the window: a release on the button pressed gives its command
    /// (`caption_command`), posted, as DefWindowProc's own tracking would, without its drawing. A press
    /// that slides off and is let go elsewhere gives none.
    fn press(hwnd: isize, state: &State, msg: u32, code: usize, lparam: isize) {
        match msg {
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => state.pressed.set(code),
            WM_NCLBUTTONUP => {
                let pressed = state.pressed.replace(0);
                if pressed != code {
                    return;
                }
                if let Some(command) = caption_command(code, maximized(hwnd)) {
                    #[cfg(feature = "dev-harness")]
                    {
                        *crate::session::lock(&ISSUED) = Some(match command {
                            SC_MINIMIZE => "minimize",
                            SC_MAXIMIZE => "maximize",
                            SC_RESTORE => "restore",
                            _ => "close",
                        });
                        if DRY.swap(false, std::sync::atomic::Ordering::SeqCst) {
                            return;
                        }
                    }
                    unsafe { PostMessageW(hwnd, WM_SYSCOMMAND, command, lparam) };
                }
            }
            _ => {}
        }
    }

    /// Tells the window's page the room for its strip may have changed (`super::EVENT`), from one worker
    /// thread made at the first such change: nothing of Tauri's runs inside the window procedure.
    fn tell_page(state: Option<&State>) {
        static WORKER: std::sync::OnceLock<Option<std::sync::mpsc::Sender<tauri::Window>>> =
            std::sync::OnceLock::new();
        let Some(state) = state else {
            return;
        };
        let worker = WORKER.get_or_init(|| {
            let (tx, rx) = std::sync::mpsc::channel::<tauri::Window>();
            let spawned = std::thread::Builder::new()
                .name("frame-tell-page".into())
                .spawn(move || {
                    use tauri::Emitter;
                    for window in rx {
                        if let Err(e) = window.emit_to(window.label(), super::EVENT, ()) {
                            crate::applog::warn(&format!(
                                "window frame: window {} not told its frame changed: {e}",
                                window.label()
                            ));
                        }
                    }
                });
            match spawned {
                Ok(_) => Some(tx),
                Err(e) => {
                    crate::applog::warn(&format!(
                        "window frame: no thread to tell pages their frame changed: {e}"
                    ));
                    None
                }
            }
        });
        if let Some(tx) = worker {
            let _ = tx.send(state.window.clone());
        }
    }

    /// # Safety
    /// Called by comctl32 alone, on the window's thread, with `data` the `Box<State>` `install` leaked
    /// (freed here at WM_NCDESTROY, the last message) and `lparam` what `msg` documents: for
    /// WM_NCCALCSIZE with `wparam` set, an NCCALCSIZE_PARAMS the system owns for the call.
    unsafe extern "system" fn subclass(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _id: usize,
        data: usize,
    ) -> isize {
        let state = (data as *const State).as_ref();
        // Off a maximized window's monitor first, then the top band: it resizes over DWM's buttons too.
        if msg == WM_NCHITTEST {
            if let Some(hit) = overhang_hit(hwnd, lparam).or_else(|| band_hit(hwnd, lparam)) {
                return hit;
            }
        }
        // DWM's caption buttons next: their hover, press and hit tests (HTMAXBUTTON's Snap Layouts); none
        // while the bar hides, whose own buttons are the page's.
        let mut dwm = 0isize;
        if !bare(hwnd) && DwmDefWindowProc(hwnd, msg, wparam, lparam, &mut dwm) != 0 {
            return dwm;
        }
        // Never DefWindowProc's caption buttons: for a hover, press, double click or release on one that
        // DWM did not take, it hot-tracks and paints the old-style buttons over DWM's (the owner saw them
        // on a maximized window). DWM answers their hit test and draws their hover and pressed look, but
        // gives no command: a press and a release on the same button give it here (`press`). Swallowing
        // them all instead left the buttons doing nothing (the owner's hand step, run 20261122-201906Z).
        if classic_button_message(msg, wparam) {
            if let Some(state) = state {
                press(hwnd, state, msg, wparam, lparam);
            }
            return 0;
        }
        if msg == WM_NCMOUSELEAVE {
            if let Some(state) = state {
                state.pressed.set(0);
            }
        }
        match msg {
            // The frame's sides and bottom as DefWindowProc has them; the caption is client area, from the
            // window's top. Maximized too, though its top border then hangs off the screen: DWM lays its
            // buttons out from the window's top, and answers for them (DwmDefWindowProc: hover, press,
            // Snap Layouts) only where the client starts there. With the client's top kept on the screen
            // instead, DWM answered nothing over them and minimize, restore and close did nothing. The
            // strip loses its top border's height off the screen, as DWM's buttons do, and lines up with
            // them; a press on the monitor next to it is nobody's (`overhang_hit`).
            WM_NCCALCSIZE if wparam != 0 => {
                let params = &mut *(lparam as *mut NcCalcSizeParams);
                let top = params.rgrc[0].top;
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                params.rgrc[0].top = top;
                result
            }
            // Black is DWM's glass: the extended frame shows where nothing else is drawn.
            WM_ERASEBKGND => {
                let c = client(hwnd);
                FillRect(wparam as isize, &c, GetStockObject(BLACK_BRUSH));
                1
            }
            // A resize, maximize and restore (a move alone changes none of the region's parts).
            WM_SIZE => {
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                cut_webview(hwnd, state);
                result
            }
            // A new DPI: tao sizes the window for it with a caption (its inner size's), which is client
            // area here; the client is then made its old size at the new scale.
            WM_DPICHANGED => {
                let before = client(hwnd);
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                let new_dpi = (wparam & 0xffff) as u32;
                if let Some(state) = state {
                    let old_dpi = state.dpi.replace(new_dpi);
                    if old_dpi > 0 && new_dpi > 0 && !maximized(hwnd) {
                        let scale = |v: i32| {
                            (i64::from(v) * i64::from(new_dpi) / i64::from(old_dpi)) as i32
                        };
                        resize_client(hwnd, scale(before.right), scale(before.bottom));
                    }
                }
                extend_frame(hwnd);
                cut_webview(hwnd, state);
                result
            }
            WM_ACTIVATE => {
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                extend_frame(hwnd);
                cut_webview(hwnd, state);
                result
            }
            // DWM's buttons may move with no resize: the region follows, and the page is told.
            WM_SETTINGCHANGE | WM_THEMECHANGED | WM_DWMCOMPOSITIONCHANGED => {
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                extend_frame(hwnd);
                cut_webview(hwnd, state);
                tell_page(state);
                result
            }
            WM_NCDESTROY => {
                crate::session::lock(&BARE).retain(|w| *w != hwnd);
                RemoveWindowSubclass(hwnd, subclass, SUBCLASS_ID);
                // Its strip's height goes with it: a window given its handle later starts from none.
                forget_strip_height(hwnd);
                if data != 0 {
                    drop(Box::from_raw(data as *mut State));
                }
                DefSubclassProc(hwnd, msg, wparam, lparam)
            }
            _ => DefSubclassProc(hwnd, msg, wparam, lparam),
        }
    }

    /// Whether this is `window`'s own thread (the main one), where its subclass is set up.
    pub fn on_window_thread(window: &tauri::Window) -> bool {
        window.hwnd().is_ok_and(|h| unsafe {
            GetWindowThreadProcessId(h.0 as isize, std::ptr::null_mut()) == GetCurrentThreadId()
        })
    }

    /// The window's caption taken into its client area, DWM's frame and buttons under the strip, and
    /// the web view's host cut away from them. The client area stays the size the window was asked for
    /// (tao made the window larger by its caption, which is client area now): a window saved and opened
    /// again at its size is the same size. On the window's thread (the main one).
    pub fn install(window: &tauri::Window) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as isize;
        let asked = client(hwnd);
        let state = Box::into_raw(Box::new(State {
            window: window.clone(),
            cut: std::cell::Cell::new(None),
            dpi: std::cell::Cell::new(dpi(hwnd)),
            pressed: std::cell::Cell::new(0),
        }));
        // SAFETY: `state` is a fresh Box, freed here if the subclass is refused, else by `subclass` at
        // WM_NCDESTROY; this is the window's own thread (`on_window_thread`), so it is never shared.
        unsafe {
            if SetWindowSubclass(hwnd, subclass, SUBCLASS_ID, state as usize) == 0 {
                drop(Box::from_raw(state));
                crate::applog::warn("window frame: the system's frame could not be set up");
                return;
            }
            extend_frame(hwnd);
            paint_caption(hwnd);
            // The frame worked out again with the caption gone, then the caption's height given back;
            // never activating.
            let quiet = SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE;
            SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOSIZE | quiet);
            // A window built maximized would keep the caption's height in its restored size: none is
            // (maximize comes after the build, window_set_maximized).
            let grown = client(hwnd).bottom - asked.bottom;
            if grown > 0 && !maximized(hwnd) {
                let mut w = Rect::default();
                GetWindowRect(hwnd, &mut w);
                SetWindowPos(
                    hwnd,
                    0,
                    0,
                    0,
                    w.right - w.left,
                    w.bottom - w.top - grown,
                    quiet,
                );
            }
            cut_webview(hwnd, state.as_ref());
        }
    }

    pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
        let Ok(hwnd) = window.hwnd() else {
            return Metrics::system(super::STRIP_HEIGHT, 0.0, 0.0, 0.0, 0.0);
        };
        let hwnd = hwnd.0 as isize;
        // The region follows the window; asked after a resize, it is right for this size too.
        cut_webview(hwnd, None);
        let scale = f64::from(dpi(hwnd)) / 96.0;
        let right = buttons(hwnd)
            .filter(|_| !bare(hwnd))
            .map_or(0, |b| client(hwnd).right - b.left);
        // The top band still resizes over the tabs' top (band_hit).
        Metrics::system(
            f64::from(strip(hwnd)) / scale,
            0.0,
            f64::from(right.max(0)) / scale,
            f64::from(top_band(hwnd)) / scale,
            f64::from(hang(hwnd)) / scale,
        )
    }

    /// The client area's rows above its monitor's top, physical px: a maximized window's top border,
    /// which its client keeps (WM_NCCALCSIZE); none restored.
    fn hang(hwnd: isize) -> i32 {
        if !maximized(hwnd) {
            return 0;
        }
        let mut origin = Point::default();
        unsafe { ClientToScreen(hwnd, &mut origin) };
        monitor_rect(hwnd).map_or(0, |m| rows_above(origin.y, m.top))
    }

    /// The rows from `client_top` down to `monitor_top` (screen px), none where the client starts on it.
    fn rows_above(client_top: i32, monitor_top: i32) -> i32 {
        (monitor_top - client_top).max(0)
    }

    #[link(name = "user32")]
    extern "system" {
        fn ChildWindowFromPointEx(parent: isize, point: Point, flags: u32) -> isize;
        fn GetParent(hwnd: isize) -> isize;
        fn GetWindowRgn(hwnd: isize, region: isize) -> i32;
        fn GetClassNameW(hwnd: isize, name: *mut u16, len: i32) -> i32;
        fn SendMessageTimeoutW(
            hwnd: isize,
            msg: u32,
            wparam: usize,
            lparam: isize,
            flags: u32,
            timeout: u32,
            result: *mut isize,
        ) -> isize;
    }
    #[link(name = "gdi32")]
    extern "system" {
        fn PtInRegion(region: isize, x: i32, y: i32) -> i32;
    }

    /// `hwnd`'s answer to WM_NCHITTEST at `screen` (it may be WebView2's, in its own process: not waited
    /// on if that one hangs).
    fn hit_test(hwnd: isize, screen: Point) -> isize {
        const SMTO_ABORTIFHUNG: u32 = 0x2;
        let lparam = ((screen.y as u16 as isize) << 16) | (screen.x as u16 as isize);
        let mut code = 0isize;
        let sent = unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_NCHITTEST,
                0,
                lparam,
                SMTO_ABORTIFHUNG,
                1000,
                &mut code,
            )
        };
        if sent == 0 {
            -99
        } else {
            code
        }
    }

    /// Whether `screen` is in `hwnd`'s window region (everywhere in it when it has none).
    fn in_region(hwnd: isize, screen: Point) -> bool {
        const ERROR: i32 = 0;
        let mut r = Rect::default();
        unsafe {
            GetWindowRect(hwnd, &mut r);
            let region = CreateRectRgn(0, 0, 0, 0);
            let inside = GetWindowRgn(hwnd, region) == ERROR
                || PtInRegion(region, screen.x - r.left, screen.y - r.top) != 0;
            DeleteObject(region);
            inside
        }
    }

    fn class_of(hwnd: isize) -> String {
        let mut buf = [0u16; 128];
        let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    /// The window a press at `screen` goes to, and its hit-test code, as `WindowFromPoint` and the system
    /// find them but within `top` alone (another app's window over it changes nothing): the deepest
    /// visible child there whose region holds the point (WS_EX_TRANSPARENT ones too: WebView2's render
    /// widget is one), then up past each that answers HTTRANSPARENT; and the windows it went through.
    fn hit_at(top: isize, screen: Point) -> (String, isize, Vec<String>) {
        const CWP_SKIPINVISIBLE: u32 = 0x1;
        const HTTRANSPARENT: isize = -1;
        let mut window = top;
        let mut chain = Vec::new();
        loop {
            let mut p = screen;
            unsafe { ScreenToClient(window, &mut p) };
            let child = unsafe { ChildWindowFromPointEx(window, p, CWP_SKIPINVISIBLE) };
            if child == 0 || child == window || !in_region(child, screen) {
                break;
            }
            window = child;
            chain.push(class_of(window));
        }
        loop {
            let code = hit_test(window, screen);
            chain.push(format!("{}={code}", class_of(window)));
            if code != HTTRANSPARENT || window == top {
                return (class_of(window), code, chain);
            }
            window = unsafe { GetParent(window) };
        }
    }

    #[cfg(feature = "dev-harness")]
    #[link(name = "user32")]
    extern "system" {
        #[link_name = "GetWindowLongPtrW"]
        fn style_of(hwnd: isize, index: i32) -> isize;
        #[link_name = "SetWindowLongPtrW"]
        fn set_style_of(hwnd: isize, index: i32, value: isize) -> isize;
    }

    /// The restored rects of windows maximized quietly, to give back.
    #[cfg(feature = "dev-harness")]
    static RESTORED: std::sync::Mutex<Vec<(isize, Rect)>> = std::sync::Mutex::new(Vec::new());

    #[cfg(feature = "dev-harness")]
    pub fn maximize_quietly(window: &tauri::WebviewWindow, on: bool) -> Result<(), String> {
        const GWL_STYLE: i32 = -16;
        const WS_MAXIMIZE: isize = 0x0100_0000;
        const MONITOR_DEFAULTTONEAREST: u32 = 2;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let quiet = SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED;
        unsafe {
            let style = style_of(hwnd, GWL_STYLE);
            if on {
                if style & WS_MAXIMIZE != 0 {
                    return Ok(());
                }
                let mut was = Rect::default();
                GetWindowRect(hwnd, &mut was);
                let mut info = MonitorInfo {
                    size: std::mem::size_of::<MonitorInfo>() as u32,
                    monitor: Rect::default(),
                    work: Rect::default(),
                    flags: 0,
                };
                if monitor_info(monitor_of(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) == 0 {
                    return Err("no monitor".into());
                }
                crate::session::lock(&RESTORED).retain(|(h, _)| *h != hwnd);
                crate::session::lock(&RESTORED).push((hwnd, was));
                set_style_of(hwnd, GWL_STYLE, style | WS_MAXIMIZE);
                let b = band(dpi(hwnd));
                let w = info.work;
                SetWindowPos(
                    hwnd,
                    0,
                    w.left - b,
                    w.top - b,
                    w.right - w.left + 2 * b,
                    w.bottom - w.top + 2 * b,
                    quiet,
                );
            } else {
                if style & WS_MAXIMIZE == 0 {
                    return Ok(());
                }
                set_style_of(hwnd, GWL_STYLE, style & !WS_MAXIMIZE);
                let was = {
                    let mut all = crate::session::lock(&RESTORED);
                    let at = all.iter().position(|(h, _)| *h == hwnd);
                    at.map(|i| all.remove(i).1)
                };
                if let Some(r) = was {
                    SetWindowPos(
                        hwnd,
                        0,
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        quiet,
                    );
                } else {
                    SetWindowPos(hwnd, 0, 0, 0, 0, 0, quiet | SWP_NOMOVE | SWP_NOSIZE);
                }
            }
        }
        Ok(())
    }

    /// For the dev harness, a probe for old-style (classic) caption buttons painted over DWM's, and for
    /// DefWindowProc's tracking of one (a loop that holds the window's thread until the button is up):
    /// the buttons' rect read off the screen (where the window shows there), then a hover over each
    /// button and a press on minimize that slides off (WM_NCMOUSEMOVE, WM_NCLBUTTONDOWN, a move off),
    /// posted as input is, then the rect read again. `changed`: the share of the rect whose color moved
    /// by more than 24 in a channel (null where another window covers the buttons). The caller then sees
    /// whether the window's thread still runs its loop, and `release_buttons` ends any tracking.
    #[cfg(feature = "dev-harness")]
    pub fn caption_paint(window: &tauri::WebviewWindow) -> serde_json::Value {
        #[link(name = "user32")]
        extern "system" {
            fn GetDC(hwnd: isize) -> isize;
            fn ReleaseDC(hwnd: isize, dc: isize) -> i32;
            fn WindowFromPoint(point: Point) -> isize;
            fn GetAncestor(hwnd: isize, flags: u32) -> isize;
        }
        #[link(name = "gdi32")]
        extern "system" {
            fn CreateCompatibleDC(dc: isize) -> isize;
            fn CreateCompatibleBitmap(dc: isize, w: i32, h: i32) -> isize;
            fn SelectObject(dc: isize, object: isize) -> isize;
            fn DeleteDC(dc: isize) -> i32;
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
        const GA_ROOT: u32 = 2;
        let Ok(hwnd) = window.hwnd() else {
            return serde_json::Value::Null;
        };
        let hwnd = hwnd.0 as isize;
        let Some(b) = buttons(hwnd) else {
            return serde_json::json!({ "buttons": null });
        };
        let screen_at = |x: i32, y: i32| {
            let mut p = Point { x, y };
            unsafe { ClientToScreen(hwnd, &mut p) };
            p
        };
        let lp = |p: Point| ((p.y as u16 as isize) << 16) | (p.x as u16 as isize);
        let third = (b.right - b.left) / 3;
        let mid_y = (b.top.max(0) + b.bottom) / 2;
        let center = screen_at((b.left + b.right) / 2, mid_y);
        let shows = unsafe { GetAncestor(WindowFromPoint(center), GA_ROOT) } == hwnd;
        // The buttons' rect on the screen: its left, top, width and height.
        let on_screen = || {
            let (top, bottom) = (screen_at(0, b.top.max(0)).y, screen_at(0, b.bottom).y);
            let (left, right) = (screen_at(b.left, 0).x, screen_at(b.right, 0).x);
            (left, top, (right - left).max(1), (bottom - top).max(1))
        };
        // The rect off the screen in one copy, as BGRA (a pixel at a time off the screen is slow).
        let read = || -> Vec<u32> {
            let (left, top, w, h) = on_screen();
            let mut bits = vec![0u8; (w * h * 4) as usize];
            unsafe {
                let screen = GetDC(0);
                let dc = CreateCompatibleDC(screen);
                let bitmap = CreateCompatibleBitmap(screen, w, h);
                let old = SelectObject(dc, bitmap);
                BitBlt(dc, 0, 0, w, h, screen, left, top, SRCCOPY);
                SelectObject(dc, old);
                let mut info = BitmapInfo {
                    size: 40,
                    width: w,
                    height: -h,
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
                GetDIBits(dc, bitmap, 0, h as u32, bits.as_mut_ptr(), &mut info, 0);
                DeleteObject(bitmap);
                DeleteDC(dc);
                ReleaseDC(0, screen);
            }
            bits.chunks(4)
                .map(|c| u32::from(c[0]) | u32::from(c[1]) << 8 | u32::from(c[2]) << 16)
                .collect()
        };
        let before = if shows { read() } else { Vec::new() };
        unsafe {
            for (i, code) in [HTMINBUTTON, HTMAXBUTTON, HTCLOSE].into_iter().enumerate() {
                let x = b.left + third * i as i32 + third / 2;
                PostMessageW(hwnd, WM_NCMOUSEMOVE, code, lp(screen_at(x, mid_y)));
            }
            PostMessageW(
                hwnd,
                WM_NCLBUTTONDOWN,
                HTMINBUTTON,
                lp(screen_at(b.left + third / 2, mid_y)),
            );
            PostMessageW(hwnd, WM_NCMOUSEMOVE, 2, lp(screen_at(b.left - 40, mid_y)));
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
        // Each third of the rect (minimize, maximize, close): the share that changed, and its mean color
        // before and after (DWM's own hover or pressed look changes a button's middle; old-style buttons
        // paint gray faces and edges).
        let (_, _, w_px, h_px) = on_screen();
        let (w_px, h_px) = (w_px as usize, h_px as usize);
        let after = if shows { read() } else { Vec::new() };
        let thirds: Vec<serde_json::Value> = (0..3)
            .map(|third_i| {
                let (x0, x1) = (w_px * third_i / 3, w_px * (third_i + 1) / 3);
                let (mut n, mut moved) = (0usize, 0usize);
                let (mut sb, mut sa) = ([0u64; 3], [0u64; 3]);
                for y in 0..h_px {
                    for x in x0..x1 {
                        let i = y * w_px + x;
                        let (Some(a), Some(c)) = (before.get(i), after.get(i)) else { continue };
                        n += 1;
                        for k in 0..3 {
                            sb[k] += u64::from((a >> (8 * k)) & 0xFF);
                            sa[k] += u64::from((c >> (8 * k)) & 0xFF);
                        }
                        if (0..3).any(|k| {
                            let (x, y) = ((a >> (8 * k)) & 0xFF, (c >> (8 * k)) & 0xFF);
                            (x as i32 - y as i32).abs() > 24
                        }) {
                            moved += 1;
                        }
                    }
                }
                let hex = |s: [u64; 3]| {
                    let n = n.max(1) as u64;
                    format!("#{:02x}{:02x}{:02x}", s[2] / n, s[1] / n, s[0] / n)
                };
                serde_json::json!({
                    "changed": if n == 0 { 0.0 } else { (moved as f64 / n as f64 * 1000.0).round() / 1000.0 },
                    "before": hex(sb),
                    "after": hex(sa),
                })
            })
            .collect();
        // Old-style buttons paint their face in COLOR_BTNFACE: the share of the rect that is that color
        // after and was not before (DWM's own hover and pressed looks are other colors, and come and go
        // with the real mouse too, so a plain change would not tell them apart).
        #[link(name = "user32")]
        extern "system" {
            fn GetSysColor(index: i32) -> u32;
        }
        const COLOR_BTNFACE: i32 = 15;
        let face = unsafe { GetSysColor(COLOR_BTNFACE) } & 0x00FF_FFFF;
        let near_face = |px: u32| {
            (0..3).all(|k| {
                let (a, f) = ((px >> (8 * k)) & 0xFF, (face >> (8 * k)) & 0xFF);
                (a as i32 - f as i32).abs() <= 6
            })
        };
        let classic = shows.then(|| {
            let new_face = before
                .iter()
                .zip(&after)
                .filter(|(a, b)| near_face(**b) && !near_face(**a))
                .count();
            if before.is_empty() {
                0.0
            } else {
                (new_face as f64 / before.len() as f64 * 1000.0).round() / 1000.0
            }
        });
        // Covered by another window there: nothing was read, and the result says why (the check fails).
        let covered =
            (!shows).then_some("another window covers the caption buttons: nothing was read");
        serde_json::json!({ "classic": classic, "covered": covered, "maximized": maximized(hwnd), "thirds": thirds })
    }

    /// For the dev harness: any press tracking `caption_paint` started ended: the left button's release
    /// and WM_CANCELMODE, posted.
    #[cfg(feature = "dev-harness")]
    pub fn release_buttons(window: &tauri::WebviewWindow) {
        const WM_LBUTTONUP: u32 = 0x0202;
        const WM_CANCELMODE: u32 = 0x001F;
        if let Ok(hwnd) = window.hwnd() {
            let hwnd = hwnd.0 as isize;
            unsafe {
                PostMessageW(hwnd, WM_LBUTTONUP, 0, 0);
                PostMessageW(hwnd, WM_CANCELMODE, 0, 0);
            }
        }
    }

    /// The command the last caption click gave (dev harness), and whether the next is only recorded.
    #[cfg(feature = "dev-harness")]
    pub static ISSUED: std::sync::Mutex<Option<&'static str>> = std::sync::Mutex::new(None);
    #[cfg(feature = "dev-harness")]
    pub static DRY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    #[cfg(feature = "dev-harness")]
    pub fn caption_click(
        window: &tauri::WebviewWindow,
        index: i32,
        dry: bool,
    ) -> serde_json::Value {
        let Ok(hwnd) = window.hwnd() else {
            return serde_json::Value::Null;
        };
        let hwnd = hwnd.0 as isize;
        let Some(b) = buttons(hwnd) else {
            return serde_json::json!({ "clicked": false, "why": "no caption buttons" });
        };
        let third = (b.right - b.left) / 3;
        let mut p = Point {
            x: b.left + third * index + third / 2,
            y: (b.top + b.bottom) / 2,
        };
        unsafe { ClientToScreen(hwnd, &mut p) };
        let (class, code, chain) = hit_at(hwnd, p);
        let reached = chain.len() == 1 && class == class_of(hwnd);
        *crate::session::lock(&ISSUED) = None;
        DRY.store(dry, std::sync::atomic::Ordering::SeqCst);
        if reached {
            let lparam = ((p.y as u16 as isize) << 16) | (p.x as u16 as isize);
            unsafe {
                PostMessageW(hwnd, WM_NCLBUTTONDOWN, code as usize, lparam);
                PostMessageW(hwnd, WM_NCLBUTTONUP, code as usize, lparam);
            }
        }
        serde_json::json!({ "clicked": reached, "class": class, "code": code, "chain": chain })
    }

    #[cfg(feature = "dev-harness")]
    pub fn show_quietly(window: &tauri::WebviewWindow) {
        #[link(name = "user32")]
        extern "system" {
            #[link_name = "ShowWindow"]
            fn show(hwnd: isize, cmd: i32) -> i32;
        }
        const SW_SHOWNOACTIVATE: i32 = 4;
        if let Ok(hwnd) = window.hwnd() {
            unsafe { show(hwnd.0 as isize, SW_SHOWNOACTIVATE) };
        }
    }

    #[cfg(feature = "dev-harness")]
    pub fn caption_presses(window: &tauri::WebviewWindow) -> serde_json::Value {
        let Ok(hwnd) = window.hwnd() else {
            return serde_json::Value::Null;
        };
        let hwnd = hwnd.0 as isize;
        let Some(b) = buttons(hwnd) else {
            return serde_json::json!({ "buttons": null, "maximized": maximized(hwnd) });
        };
        let third = (b.right - b.left) / 3;
        let presses: Vec<serde_json::Value> = (0..3)
            .map(|i| {
                let mut p = Point {
                    x: b.left + third * i + third / 2,
                    y: (b.top + b.bottom) / 2,
                };
                unsafe { ClientToScreen(hwnd, &mut p) };
                let (class, code, chain) = hit_at(hwnd, p);
                // DWM's own answer there, apart from the window's (null: DWM did not take the point).
                let lparam = ((p.y as u16 as isize) << 16) | (p.x as u16 as isize);
                let mut dwm = 0isize;
                let taken =
                    unsafe { DwmDefWindowProc(hwnd, WM_NCHITTEST, 0, lparam, &mut dwm) } != 0;
                serde_json::json!({ "class": class, "code": code, "chain": chain, "dwm": taken.then_some(dwm), "x": p.x, "y": p.y })
            })
            .collect();
        let c = client(hwnd);
        serde_json::json!({
            "buttons": presses,
            "bounds": [b.left, b.top, b.right, b.bottom],
            "client": [c.right, c.bottom],
            "maximized": maximized(hwnd),
        })
    }

    /// For the self-test (`selftest_frame_hits`): DWM's caption buttons (each one's middle, what the
    /// window answers there, and whether the web view is cut away there), the top band's middle, and
    /// what is hit at each of `points` (CSS px in the client area).
    pub fn hits(window: &tauri::WebviewWindow, points: &[[f64; 2]]) -> serde_json::Value {
        let Ok(hwnd) = window.hwnd() else {
            return serde_json::Value::Null;
        };
        let hwnd = hwnd.0 as isize;
        let host = webview_host(hwnd);
        let scale = f64::from(dpi(hwnd)) / 96.0;
        let screen = |x: i32, y: i32| {
            let mut p = Point { x, y };
            unsafe { ClientToScreen(hwnd, &mut p) };
            p
        };
        let buttons = buttons(hwnd).map(|b| {
            let third = (b.right - b.left) / 3;
            (0..3)
                .map(|i| {
                    let p = screen(b.left + third * i + third / 2, (b.top + b.bottom) / 2);
                    serde_json::json!({
                        "window": hit_test(hwnd, p),
                        "cut": host != 0 && !in_region(host, p),
                    })
                })
                .collect::<Vec<_>>()
        });
        let band = screen(client(hwnd).right / 2, top_band(hwnd) / 2);
        // In the band over DWM's close button: the corner resizes there.
        let corner = screen(client(hwnd).right - 2, top_band(hwnd) / 2);
        let at: Vec<serde_json::Value> = points
            .iter()
            .map(|[x, y]| {
                let p = screen((x * scale).round() as i32, (y * scale).round() as i32);
                let (class, code, chain) = hit_at(hwnd, p);
                serde_json::json!({ "class": class, "code": code, "chain": chain })
            })
            .collect();
        serde_json::json!({
            "buttons": buttons,
            "band": { "height": top_band(hwnd), "window": hit_test(hwnd, band), "corner": hit_test(hwnd, corner) },
            "at": at,
            "maximized": maximized(hwnd),
        })
    }

    /// The system's resize from the window's top (its top left corner with `corner`), from where the
    /// mouse is: as a press on the top border would start it.
    pub fn resize_from_top(window: &tauri::WebviewWindow, corner: bool) {
        const WM_NCLBUTTONDOWN: u32 = 0x00A1;
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = hwnd.0 as isize;
        let _ = window.run_on_main_thread(move || unsafe {
            let mut at = Point::default();
            GetCursorPos(&mut at);
            let lparam = ((at.y as u16 as isize) << 16) | (at.x as u16 as isize);
            ReleaseCapture();
            PostMessageW(
                hwnd,
                WM_NCLBUTTONDOWN,
                (if corner { HTTOPLEFT } else { HTTOP }) as usize,
                lparam,
            );
        });
    }

    pub fn set_mica(window: &tauri::WebviewWindow, on: bool) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let kind = if on { DWMSBT_MAINWINDOW } else { DWMSBT_AUTO };
        MICA.store(on, std::sync::atomic::Ordering::Relaxed);
        paint_caption(hwnd.0 as isize);
        // Fails before Windows 11 22H2 (no backdrops): the frame's color stays.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as isize,
                DWMWA_SYSTEMBACKDROP_TYPE,
                &kind,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }

    /// Tests': `off_monitor` and `classic_button_message` on plain numbers.
    #[cfg(test)]
    pub mod overhang_test_api {
        pub fn classic(msg: u32, code: usize) -> bool {
            super::classic_button_message(msg, code)
        }
        pub fn command(code: usize, maximized: bool) -> Option<usize> {
            super::caption_command(code, maximized)
        }
        pub fn rows_above(client_top: i32, monitor_top: i32) -> i32 {
            super::rows_above(client_top, monitor_top)
        }
        pub fn off(x: i32, y: i32, m: (i32, i32, i32, i32)) -> bool {
            super::off_monitor(
                super::Point { x, y },
                super::Rect {
                    left: m.0,
                    top: m.1,
                    right: m.2,
                    bottom: m.3,
                },
            )
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use objc2_foundation::NSRect;

    /// The page entirely below the title bar, as a plain titled window has it (Terminal's, TextEdit's):
    /// Tauri's default title bar style (`Visible`) sets NSWindowStyleMaskFullSizeContentView, which puts
    /// the content under the title bar. Cleared here, keeping what has the keyboard (a new style mask can
    /// take it, as tao says). On the main thread, before the window is shown.
    pub fn content_below_title_bar(window: &tauri::Window) {
        const FULL_SIZE_CONTENT_VIEW: usize = 1 << 15;
        let Ok(w) = window.ns_window() else {
            return;
        };
        let w = w as *mut AnyObject;
        // SAFETY: `w` is tao's live NSWindow, messaged on the main thread; each selector is NSWindow's
        // own with the argument and return types AppKit declares.
        unsafe {
            let mask: usize = msg_send![w, styleMask];
            if mask & FULL_SIZE_CONTENT_VIEW == 0 {
                return;
            }
            let keyboard: *mut AnyObject = msg_send![w, firstResponder];
            let _: () = msg_send![w, setStyleMask: mask & !FULL_SIZE_CONTENT_VIEW];
            if !keyboard.is_null() {
                let _: objc2::runtime::Bool = msg_send![w, makeFirstResponder: keyboard];
            }
        }
    }

    /// The window's title bar is macOS's own, as any titled window has it: logged as it is made, and
    /// again two seconds after its first move, resize or focus change, on the main thread (a run's log
    /// then says what was shown: nothing else can see the window).
    pub fn log_when_shown(window: &tauri::Window) {
        // AppKit is read on the main thread alone: `on_window_ready` may run elsewhere.
        let first = window.clone();
        let log_first = move || match first.ns_window() {
            Ok(w) => log_title_bar(first.label(), "before it is shown", w as *mut AnyObject),
            Err(_) => crate::applog::warn(&format!(
                "window {}: macOS title bar: no NSWindow",
                first.label()
            )),
        };
        if objc2::MainThreadMarker::new().is_some() {
            log_first();
        } else {
            let _ = window.run_on_main_thread(log_first);
        }
        let done = std::sync::atomic::AtomicBool::new(false);
        let shown = window.clone();
        window.on_window_event(move |event| {
            use tauri::WindowEvent::{Focused, Moved, Resized};
            if !matches!(event, Focused(_) | Moved(_) | Resized(_))
                || done.swap(true, std::sync::atomic::Ordering::SeqCst)
            {
                return;
            }
            let later = shown.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let on_main = later.clone();
                let _ = later.run_on_main_thread(move || {
                    if let Ok(w) = on_main.ns_window() {
                        log_title_bar(on_main.label(), "shown, 2 s on", w as *mut AnyObject);
                    }
                });
            });
        });
    }

    /// Says in the log what AppKit made of `ns_window`'s title bar: whether it is titled, its height, and
    /// each traffic light's place and whether it is hidden (a hand check reads it; nothing else can see
    /// the window).
    fn log_title_bar(label: &str, when: &str, w: *mut AnyObject) {
        const TITLED: usize = 1;
        const FULL_SIZE_CONTENT_VIEW: usize = 1 << 15;
        // SAFETY: as in `content_below_title_bar`: a live NSWindow on the main thread, NSWindow's and
        // NSButton's own selectors with AppKit's types; a missing button is null and skipped.
        unsafe {
            let mask: usize = msg_send![w, styleMask];
            let frame: NSRect = msg_send![w, frame];
            let layout: NSRect = msg_send![w, contentLayoutRect];
            let null = std::ptr::null_mut::<AnyObject>();
            let lights: Vec<String> = (0..3usize)
                .map(|i| {
                    let b: *mut AnyObject = msg_send![w, standardWindowButton: i];
                    if b.is_null() {
                        return "none".to_string();
                    }
                    let bounds: NSRect = msg_send![b, bounds];
                    let r: NSRect = msg_send![b, convertRect: bounds, toView: null];
                    let hidden: objc2::runtime::Bool = msg_send![b, isHidden];
                    format!(
                        "{}x{} {}x{}{}",
                        r.origin.x,
                        frame.size.height - r.origin.y - r.size.height,
                        r.size.width,
                        r.size.height,
                        if hidden.as_bool() { " hidden" } else { "" }
                    )
                })
                .collect();
            // The toolbar and its style (3 unified, 4 compact): what lays the bar out.
            let toolbar: *mut AnyObject = msg_send![w, toolbar];
            let style: isize = msg_send![w, toolbarStyle];
            let visible: objc2::runtime::Bool = msg_send![w, isVisible];
            let visible = visible.as_bool();
            crate::applog::info(&format!(
                "window {label}: macOS title bar ({when}): visible {visible}, titled {}, full-size content {}, toolbar {} (style {style}), {} pt high; traffic lights at {}",
                mask & TITLED != 0,
                mask & FULL_SIZE_CONTENT_VIEW != 0,
                !toolbar.is_null(),
                frame.size.height - layout.size.height,
                lights.join(", ")
            ));
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use gtk::prelude::{GtkWindowExt, WidgetExt};

    /// A decorated window with a title bar of GTK's set on it draws its decorations itself; tao 0.34 gave
    /// every Wayland window a header bar of its own, in tao's button layout. tao 0.37 sets none on a
    /// decorated window, and on an undecorated one (Termpaper's own frame) an empty one, which keeps the
    /// compositor from drawing its own decorations (KWin's title bar) above the window: that one is left.
    /// A decorated window's, should there be one, is taken off before the window is first shown, so that
    /// GTK decides as for any of its windows: the compositor's decorations where it offers them (KWin),
    /// else GTK's own title bar. Then the window is shown (as tao shows one, `show_all`), and presented
    /// where it is to have the focus (`focus`: a window the user opened; never a self-test's), as its
    /// builder would have focused it. Not presenting it does not keep it from the focus on Wayland: GTK's
    /// focus-on-map and accept-focus are X11 hints, and KWin activates a window as it is shown (seen on
    /// perfbox). On the main thread.
    pub fn show_without_tao_header(window: &tauri::Window, focus: bool) {
        let Ok(gtk_window) = window.gtk_window() else {
            let _ = window.show();
            return;
        };
        if gtk_window.is_decorated() && gtk_window.titlebar().is_some() {
            if gtk_window.is_realized() {
                crate::applog::warn(
                    "window frame: the window was realized before its title bar could go",
                );
            } else {
                gtk_window.set_titlebar(None::<&gtk::Widget>);
            }
        }
        gtk_window.show_all();
        if focus {
            gtk_window.present();
        }
    }
}

#[cfg(all(test, windows))]
mod overhang_tests {
    use super::windows::overhang_test_api::off;

    #[test]
    fn a_press_off_a_maximized_window_monitor_is_nobodys() {
        // A 3840 x 2160 monitor below another: its top border's rows above y = 0 are the upper monitor's.
        let m = (0, 0, 3840, 2160);
        assert!(
            off(3766, -1, m),
            "the upper monitor's bottom row, over DWM's buttons"
        );
        assert!(off(3766, -8, m));
        assert!(
            !off(3766, 0, m),
            "the monitor's top row: the buttons' visible part"
        );
        assert!(off(3840, 10, m), "the monitor to the right");
        assert!(!off(3839, 10, m));
        assert!(off(-1, 10, m));
        assert!(off(100, 2160, m), "the monitor below");
    }

    #[test]
    fn defwindowproc_never_gets_a_mouse_message_over_a_caption_button() {
        use super::windows::overhang_test_api::classic;
        // Hover, press, release, double click, hover and leave, over minimize, maximize and close.
        for msg in [0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x02A0, 0x02A2] {
            for code in [8, 9, 20] {
                assert!(classic(msg, code), "message {msg:#x} over {code}");
            }
            // The caption (2) and the strip's client area (1) are DefWindowProc's as before.
            assert!(!classic(msg, 2) && !classic(msg, 1));
        }
        assert!(!classic(0x0084, 20), "the hit test itself");
    }

    #[test]
    fn a_click_on_a_caption_button_gives_its_command() {
        use super::windows::overhang_test_api::command;
        // Minimize; maximize, or restore when maximized; close: as the system's own buttons.
        assert_eq!(command(8, false), Some(0xF020));
        assert_eq!(command(9, false), Some(0xF030));
        assert_eq!(command(9, true), Some(0xF120));
        assert_eq!(command(20, true), Some(0xF060));
        assert_eq!(command(2, false), None, "the caption gives none");
    }

    #[test]
    fn a_maximized_window_tells_its_page_the_rows_above_the_screen() {
        use super::windows::overhang_test_api::rows_above;
        // Its top border (8 px at 100%) hangs off the monitor: the screen's top row is 8 px down the page,
        // where the full screen mode's top edge must reach (the screen-top step found it 2 px high).
        assert_eq!(rows_above(-8, 0), 8);
        // A monitor below another: its top at 1080.
        assert_eq!(rows_above(1068, 1080), 12);
        assert_eq!(rows_above(0, 0), 0);
        assert_eq!(rows_above(40, 0), 0, "a client on the screen: none");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mach_o_images_sdk_and_least_macos_are_read_from_its_build_version() {
        let mut image = Vec::new();
        let put = |image: &mut Vec<u8>, v: u32| image.extend_from_slice(&v.to_le_bytes());
        // A 64-bit header: magic, cpu, subtype, filetype, 2 commands, their size, flags, reserved.
        for v in [0xfeed_facf, 0x0100_000c, 0, 2, 2, 48, 0, 0] {
            put(&mut image, v);
        }
        // Another command first (LC_UUID, 24 bytes), then LC_BUILD_VERSION: macOS, 11.0, SDK 14.4.
        for v in [0x1b, 24, 0, 0, 0, 0] {
            put(&mut image, v);
        }
        for v in [0x32, 24, 1, 0x000b_0000, 0x000e_0400, 0] {
            put(&mut image, v);
        }
        assert_eq!(build_version(&image), Some(("14.4".into(), "11.0".into())));
        assert_eq!(build_version(b"not a program"), None);
        assert_eq!(build_version(&image[..40]), None);
        // Read from a program: its header and load commands alone, not what follows them.
        let mut program = image.clone();
        program.extend(std::iter::repeat_n(0xaa, 4096));
        let head = image_head(&mut program.as_slice()).unwrap();
        assert_eq!(head, image);
        assert_eq!(build_version(&head), Some(("14.4".into(), "11.0".into())));
    }

    #[test]
    fn the_frame_is_termpapers_only_when_settings_say_so() {
        assert_eq!(from_settings(r#"{"windowFrame":"system"}"#), Frame::System);
        assert_eq!(
            from_settings("\u{feff}{\"windowFrame\":\"system\",\"fontSize\":14}"),
            Frame::System
        );
        assert_eq!(
            from_settings(r#"{"windowFrame":"termpaper"}"#),
            Frame::Termpaper
        );
        assert_eq!(
            from_settings(r#"{"windowFrame":"Termpaper"}"#),
            Frame::System
        );
        assert_eq!(from_settings(r#"{"windowFrame":true}"#), Frame::System);
        assert_eq!(from_settings("{}"), Frame::System);
        assert_eq!(from_settings("not json"), Frame::System);
        assert_eq!(Frame::default(), Frame::System);
    }

    #[test]
    fn termpapers_frame_leaves_the_strip_as_it_is() {
        let m = Metrics::termpaper();
        assert_eq!(
            (m.mode, m.strip_height, m.left, m.right, m.top),
            ("termpaper", 36.0, 0.0, 0.0, 0.0)
        );
    }
}
