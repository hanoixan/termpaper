//! The window's frame (Settings > Window frame, src/frame.ts): Termpaper's own (the default, every window
//! undecorated, its title bar the page's), or the system's, where the platform draws the frame and its
//! window buttons and the page draws the tab strip below them
//! (reference/designs/native-window-look.md, "The designs as built").
//!
//! The setting is read once, at start (`init`), and every window of the run is built for it: a window
//! is never re-decorated in place. In System mode:
//! - **Windows:** a decorated window: Windows' own standard title bar, painted entirely by Windows (its
//!   buttons, Snap Layouts, resize and system menu), with the strip below it, as on Linux (the user's
//!   choice, native-window-look.md).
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
        crate::applog::log(&format!(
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

/// The run's frame, for the frontend (`window_frame`).
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// "termpaper" or "system" (`Frame::name`).
    pub mode: &'static str,
    /// The platform the frame is drawn by: "windows", "macos" or "linux" (Rust's `std::env::consts::OS`).
    pub platform: &'static str,
}

impl Metrics {
    fn of(frame: Frame) -> Metrics {
        Metrics {
            mode: frame.name(),
            platform: std::env::consts::OS,
        }
    }
}

/// The run's frame. The strip is the same in either: below the system's title bar in its frame.
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    let _ = window;
    Metrics::of(if system() {
        Frame::System
    } else {
        Frame::Termpaper
    })
}

/// `builder` for the run's frame: Termpaper's as it was given (tauri.conf.json's main window, or
/// `open_window`'s), else the system's.
pub fn configure<'a>(
    builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    if !system() {
        return builder;
    }
    // A standard decorated window, its shadow the system's. On macOS a first click on an inactive window
    // acts as well as activating it (the user's decision, native-window-look.md: the panes behave).
    let builder = builder.decorations(true).shadow(true);
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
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

/// What the system's frame needs once `window` is made: on Linux tao's header bar off, then the window
/// shown; on macOS its title bar logged (`mac`); on Windows nothing (its standard frame is the builder's).
/// At once where this is the main thread (no frame of the standard caption first), else on the main
/// thread's next turn. Nothing in Termpaper's frame.
fn after_build(window: &tauri::Window) {
    if !system() {
        return;
    }
    #[cfg(windows)]
    let _ = window;
    #[cfg(target_os = "macos")]
    mac::log_when_shown(window);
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

/// Sets `window`'s inner size (logical px), the size it is saved at (src/window-options.ts `windowSize`),
/// through tao, in either frame.
pub fn set_inner_size(window: &tauri::WebviewWindow, width: f64, height: f64) -> tauri::Result<()> {
    window.set_size(tauri::LogicalSize::new(width, height))
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use objc2_foundation::NSRect;

    /// The window's title bar is macOS's own, as any titled window has it: logged as it is made, and
    /// again two seconds after its first move, resize or focus change, on the main thread (a run's log
    /// then says what was shown: nothing else can see the window).
    pub fn log_when_shown(window: &tauri::Window) {
        let label = window.label();
        match window.ns_window() {
            Ok(w) => log_title_bar(label, "before it is shown", w as *mut AnyObject),
            Err(_) => crate::applog::log(&format!("window {label}: macOS title bar: no NSWindow")),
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
            crate::applog::log(&format!(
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

    /// tao gives every Wayland window a header bar of its own as its title bar, which makes GTK draw the
    /// window's decorations itself, in tao's button layout. Taken off before the window is first shown,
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
        if gtk_window.titlebar().is_some() {
            if gtk_window.is_realized() {
                crate::applog::log(
                    "window frame: the window was realized before tao's header bar could go",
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn the_metrics_name_the_frame_and_the_platform() {
        let m = Metrics::of(Frame::Termpaper);
        assert_eq!((m.mode, m.platform), ("termpaper", std::env::consts::OS));
        assert_eq!(Metrics::of(Frame::System).mode, "system");
    }
}
