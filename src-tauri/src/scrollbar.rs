//! The panes' scroll bar as the platform has its own (src/scroll-bar.ts): its width, whether it hides
//! while unused, and the band inside the window's edges where a press resizes the window, which the
//! scroll bar keeps out of (`window_platform` in lib.rs).
//!
//! The band is the undecorated window's resize border, which the window takes inside its own client
//! area. On Windows it is tauri-runtime-wry's resize window, a child over the client area's outer
//! `SM_CXFRAME` pixels (its `undecorated_resizing.rs`): a press there never reaches the page. On Linux it
//! is the `BORDERLESS_RESIZE_INSET` (5) times the GTK scale, in GTK's logical pixels: both
//! tauri-runtime-wry (on the web view) and tao (on the window) start a resize at a press there, and let
//! the page have the press too. The window manager then holds the pointer until the release, which the
//! page never gets, so a scroll bar under the band went on dragging after it. On macOS the window
//! resizes outside its frame: there is no band.
//!
//! On Linux a press in the band is also kept from the page (`hold_band_presses`): it starts the resize
//! (tauri-runtime-wry's) and goes no further, so nothing in the page (WebKit's own scroll bars, a
//! terminal's selection) is left waiting for a release it will never get.

/// What the panes' scroll bar is, from the platform. All lengths are in CSS pixels.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// The platform's scroll bar width, as its own apps draw it today (`MODERN_WIDTH`).
    pub width: f64,
    /// The width of the band inside the window's edges where a press resizes the window.
    pub inset: f64,
    /// Where the band grows with the scale (Linux): its width at scale 1, which the frontend multiplies
    /// by the scale it has now (the window may move to a screen of another scale).
    pub inset_per_scale: Option<f64>,
    /// The platform's scroll bars hide while they are not used.
    pub hide: bool,
}

/// The scroll bar width of each platform's own apps today, which none of its metrics give: the legacy
/// ones (Windows' `SM_CXVSCROLL`, 17; a legacy `NSScroller`, 15, and an overlay one's frame, 16; a GTK 3
/// theme's `GtkScrollbar`, 16 to 17) are those of bars no current app draws.
/// - Windows 11 (Fluent, WinUI): `ScrollBarSize` 12, its thumb at least 8 wide (microsoft-ui-xaml,
///   controls/dev/CommonStyles/ScrollBar_themeresources.xaml).
/// - GNOME (libadwaita): an 8 px slider, 3 px at rest, in a trough with 8 px margins
///   (src/stylesheet/widgets/_scrolling.scss).
/// - KDE (Breeze): an 8 px slider in a 21 px extent (kstyle/breezemetrics.h, `ScrollBar_SliderWidth`,
///   `ScrollBar_Extend`).
/// - macOS: a knob drawn inside the scroller's 15 px (legacy) or 16 px (overlay) frame.
///
/// So one width for all: Windows 11's 12, which holds the 8 px thumbs of the others with their margins.
pub const MODERN_WIDTH: f64 = 12.0;

/// Each value where the platform gives none.
pub const FALLBACK: Metrics = Metrics {
    width: MODERN_WIDTH,
    inset: 0.0,
    inset_per_scale: None,
    hide: false,
};

/// tauri-runtime-wry's and tao's resize border on Linux, in GTK logical pixels at scale 1.
#[cfg(any(target_os = "linux", test))]
const GTK_RESIZE_INSET: i32 = 5;

/// The edge or corner a press resizes the window from.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResizeEdge {
    North,
    South,
    East,
    West,
    NorthEast,
    NorthWest,
    SouthEast,
    SouthWest,
}

/// The edge a press at (`x`, `y`) in a window `width` by `height` resizes from, `border` inside its
/// edges, or None inside the band's inner edge. It is tauri-runtime-wry's `hit_test` (and tao's), which
/// starts the resize, so a press is kept from the page exactly where it starts one.
#[cfg(any(target_os = "linux", test))]
pub fn resize_edge(width: f64, height: f64, x: f64, y: f64, border: f64) -> Option<ResizeEdge> {
    let (left, right) = (x < border, x >= width - border);
    let (top, bottom) = (y < border, y >= height - border);
    match (left, right, top, bottom) {
        (true, false, false, false) => Some(ResizeEdge::West),
        (false, true, false, false) => Some(ResizeEdge::East),
        (false, false, true, false) => Some(ResizeEdge::North),
        (false, false, false, true) => Some(ResizeEdge::South),
        (true, false, true, false) => Some(ResizeEdge::NorthWest),
        (false, true, true, false) => Some(ResizeEdge::NorthEast),
        (true, false, false, true) => Some(ResizeEdge::SouthWest),
        (false, true, false, true) => Some(ResizeEdge::SouthEast),
        _ => None,
    }
}

/// Keeps a left press in the resize band of an undecorated, resizable, unmaximized window from the
/// page, so no scroll bar or selection of the page waits on its release, which the window manager takes
/// for the resize. A press inside the band's inner edge goes on to the page as before.
///
/// A single press goes first to tauri-runtime-wry's handler (connected when the web view was made),
/// which starts the resize, then to this one, which stops it before WebKit's own handler. The double and
/// triple presses GDK makes of a second and third press (from their times alone, the releases being the
/// window manager's) are stopped before any handler of the press (the view's `event` signal comes first):
/// tauri's would start the resize again, and WebKit would take them for a double click. A double click on
/// the top band does not maximize the window: the band is its border, not its title bar. A pen's press
/// (its own device, which the window manager may not take a resize from) goes on to the page, as before.
#[cfg(target_os = "linux")]
pub fn hold_band_presses(webview: &webkit2gtk::WebView) {
    use gtk::gdk::EventType;
    use gtk::glib::Propagation;
    use gtk::prelude::WidgetExt;
    webview.connect_event(|webview, event| {
        let repeat = matches!(
            event.event_type(),
            EventType::DoubleButtonPress | EventType::TripleButtonPress
        );
        if repeat && in_band(webview, event) {
            Propagation::Stop
        } else {
            Propagation::Proceed
        }
    });
    webview.connect_button_press_event(|webview, event| {
        if event.event_type() == EventType::ButtonPress && in_band(webview, event) {
            Propagation::Stop
        } else {
            Propagation::Proceed
        }
    });
}

/// Whether `event`, a press, is one that starts tauri-runtime-wry's resize: the left button, not a pen's,
/// in the band of the view's undecorated, resizable, unmaximized window (as its `hit_test` measures).
#[cfg(target_os = "linux")]
fn in_band(webview: &webkit2gtk::WebView, event: &gtk::gdk::Event) -> bool {
    use gtk::gdk::prelude::DeviceExt;
    use gtk::gdk::InputSource;
    use gtk::prelude::{Cast, GtkWindowExt, WidgetExt};
    if event.button() != Some(1) {
        return false;
    }
    let pen = event
        .source_device()
        .is_some_and(|d| matches!(d.source(), InputSource::Pen | InputSource::Eraser));
    let (Some((root_x, root_y)), false) = (event.root_coords(), pen) else {
        return false;
    };
    let Some(window) = webview
        .toplevel()
        .and_then(|w| w.downcast::<gtk::Window>().ok())
    else {
        return false;
    };
    if window.is_decorated() || !window.is_resizable() || window.is_maximized() {
        return false;
    }
    let Some(surface) = window.window() else {
        return false;
    };
    let (at_x, at_y) = surface.position();
    resize_edge(
        f64::from(surface.width()),
        f64::from(surface.height()),
        root_x - f64::from(at_x),
        root_y - f64::from(at_y),
        gtk_inset(surface.scale_factor()),
    )
    .is_some()
}

/// A length of `device` pixels at `scale` device pixels to the CSS pixel, or None for none (a metric
/// the system does not have).
#[cfg(any(windows, test))]
fn css(device: i32, scale: f64) -> Option<f64> {
    (device > 0 && scale > 0.0).then(|| f64::from(device) / scale)
}

/// The Windows "Always show scroll bars" setting's value (`DynamicScrollbars`: 0 is always shown), as
/// whether scroll bars hide. Absent, they hide: Windows' own default.
#[cfg(any(windows, test))]
fn hides(dynamic_scrollbars: Option<u32>) -> bool {
    dynamic_scrollbars != Some(0)
}

/// The Linux resize border at GTK scale `scale`, in GTK logical pixels (CSS pixels): tauri-runtime-wry
/// and tao multiply it by the scale in logical pixels, so it grows with the square of it in device ones.
#[cfg(any(target_os = "linux", test))]
fn gtk_inset(scale: i32) -> f64 {
    f64::from(GTK_RESIZE_INSET * scale.max(1))
}

/// Whether scroll bars hide on the Linux desktop the user sees. Under KDE Plasma (`XDG_CURRENT_DESKTOP`
/// names KDE, or `KDE_FULL_SESSION` is true) they do not: Plasma's own scroll bars always show, and it
/// has no setting to hide them (GTK's overlay scrolling there is GNOME's default, not the desktop's).
/// Elsewhere (GNOME and the other GTK desktops) it is GTK's overlay scrolling (`gtk_overlay`, read only
/// then), off where `GTK_OVERLAY_SCROLLING` is 0, as GTK does.
#[cfg(any(target_os = "linux", test))]
fn linux_hides(
    current_desktop: Option<&str>,
    kde_full_session: Option<&str>,
    gtk_overlay_env: Option<&str>,
    gtk_overlay: impl FnOnce() -> bool,
) -> bool {
    let kde = crate::chrome::is_kde(current_desktop, kde_full_session);
    !kde && gtk_overlay_env != Some("0") && gtk_overlay()
}

/// The metrics for `window`. On the main thread: GTK's and AppKit's are read there.
#[cfg(windows)]
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    #[link(name = "user32")]
    extern "system" {
        fn GetSystemMetricsForDpi(index: i32, dpi: u32) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            key: isize,
            subkey: *const u16,
            value: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut core::ffi::c_void,
            size: *mut u32,
        ) -> u32;
    }
    const SM_CXFRAME: i32 = 32;
    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    const RRF_RT_REG_DWORD: u32 = 0x10;

    let scale = window.scale_factor().unwrap_or(1.0);
    let dpi = (96.0 * scale).round() as u32;
    // SAFETY: a pure lookup by index and dpi.
    let metric = |index| css(unsafe { GetSystemMetricsForDpi(index, dpi) }, scale);
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (subkey, value) = (
        wide("Control Panel\\Accessibility"),
        wide("DynamicScrollbars"),
    );
    let mut data = 0u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    // SAFETY: both names are NUL-terminated wide strings alive for the call; `data` is a live u32
    // whose size `size` gives, and RRF_RT_REG_DWORD makes the call write at most that; a null type
    // pointer is allowed.
    let read = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut data as *mut u32).cast(),
            &mut size,
        )
    };
    Metrics {
        width: MODERN_WIDTH,
        inset: metric(SM_CXFRAME).unwrap_or(FALLBACK.inset),
        inset_per_scale: None,
        hide: hides((read == 0).then_some(data)),
    }
}

/// The metrics for `window`. On the main thread: GTK's and AppKit's are read there.
///
/// Hiding follows the desktop (`linux_hides`): off under KDE Plasma, else GTK's
/// overlay scrolling (from GNOME's settings, or the desktop's portal, as GTK reads it: Termpaper asks no
/// bus itself).
#[cfg(target_os = "linux")]
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    use gtk::prelude::{ObjectExt, WidgetExt};
    let scale = window.gtk_window().map_or(1, |w| w.scale_factor());
    let overlay = || {
        gtk::Settings::default().is_some_and(|s| {
            s.find_property("gtk-overlay-scrolling").is_some()
                && s.property::<bool>("gtk-overlay-scrolling")
        })
    };
    let env = |name| std::env::var(name).ok();
    let hide = linux_hides(
        env("XDG_CURRENT_DESKTOP").as_deref(),
        env("KDE_FULL_SESSION").as_deref(),
        env("GTK_OVERLAY_SCROLLING").as_deref(),
        overlay,
    );
    Metrics {
        width: MODERN_WIDTH,
        inset: gtk_inset(scale),
        inset_per_scale: Some(f64::from(GTK_RESIZE_INSET)),
        hide,
    }
}

/// The metrics for `window`. On the main thread: GTK's and AppKit's are read there.
///
/// Scroll bars hide where the system prefers overlay scrollers (System Settings' "Show scroll bars":
/// automatically, or when scrolling). The window resizes outside its frame: no band of its own (the
/// frontend keeps the bar off the edge all the same, scroll-bar.ts).
#[cfg(target_os = "macos")]
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScroller, NSScrollerStyle};
    let _ = window;
    let Some(mtm) = MainThreadMarker::new() else {
        return FALLBACK;
    };
    Metrics {
        width: MODERN_WIDTH,
        inset: 0.0,
        inset_per_scale: None,
        hide: NSScroller::preferredScrollerStyle(mtm) == NSScrollerStyle::Overlay,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_pixels_become_css_pixels_at_the_scale() {
        assert_eq!(css(17, 1.0), Some(17.0));
        assert_eq!(css(26, 1.5), Some(26.0 / 1.5));
        assert_eq!(css(0, 1.0), None);
        assert_eq!(css(4, 0.0), None);
    }

    #[test]
    fn windows_scroll_bars_hide_unless_always_shown() {
        assert!(hides(None));
        assert!(hides(Some(1)));
        assert!(!hides(Some(0)));
    }

    #[test]
    fn a_press_in_the_band_resizes_from_its_edge_and_one_inside_it_does_not() {
        let at = |x, y| resize_edge(800.0, 600.0, x, y, 5.0);
        // The band's inner edge: 795 is in it (tauri-runtime-wry's `cx >= right - border`), 794.9 is not.
        assert_eq!(at(795.0, 300.0), Some(ResizeEdge::East));
        assert_eq!(at(794.9, 300.0), None);
        assert_eq!(at(799.0, 300.0), Some(ResizeEdge::East));
        assert_eq!(at(4.9, 300.0), Some(ResizeEdge::West));
        assert_eq!(at(5.0, 300.0), None);
        assert_eq!(at(400.0, 0.0), Some(ResizeEdge::North));
        assert_eq!(at(400.0, 595.0), Some(ResizeEdge::South));
        assert_eq!(at(797.0, 598.0), Some(ResizeEdge::SouthEast));
        assert_eq!(at(1.0, 1.0), Some(ResizeEdge::NorthWest));
        assert_eq!(at(799.0, 2.0), Some(ResizeEdge::NorthEast));
        assert_eq!(at(2.0, 599.0), Some(ResizeEdge::SouthWest));
        assert_eq!(at(400.0, 300.0), None);
        // At scale 2 the band is 10 logical px.
        assert_eq!(
            resize_edge(800.0, 600.0, 791.0, 300.0, gtk_inset(2)),
            Some(ResizeEdge::East)
        );
        assert_eq!(resize_edge(800.0, 600.0, 789.0, 300.0, gtk_inset(2)), None);
    }

    #[test]
    fn linux_scroll_bars_hide_as_the_desktop_the_user_sees() {
        let on = || true;
        // KDE Plasma shows its scroll bars, whatever GTK's overlay scrolling (GNOME's default) says.
        assert!(!linux_hides(Some("KDE"), None, None, on));
        assert!(!linux_hides(Some("ubuntu:KDE"), None, None, on));
        assert!(!linux_hides(None, Some("true"), None, on));
        assert!(!linux_hides(Some("X-Generic"), Some("true"), None, on));
        // GNOME and the other GTK desktops: GTK's overlay scrolling, unless GTK_OVERLAY_SCROLLING=0.
        assert!(linux_hides(Some("ubuntu:GNOME"), None, None, on));
        assert!(!linux_hides(Some("GNOME"), None, None, || false));
        assert!(!linux_hides(Some("GNOME"), None, Some("0"), on));
        assert!(linux_hides(Some("XFCE"), Some("false"), Some("1"), on));
        assert!(linux_hides(None, None, None, on));
        // Not a KDE name, only one that contains it.
        assert!(linux_hides(Some("NOTKDE"), None, None, on));
    }

    #[test]
    fn the_gtk_border_grows_with_the_scale() {
        assert_eq!(gtk_inset(1), 5.0);
        assert_eq!(gtk_inset(2), 10.0);
        assert_eq!(gtk_inset(0), 5.0);
    }
}
