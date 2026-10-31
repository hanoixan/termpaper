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

/// What the panes' scroll bar is, from the platform. All lengths are in CSS pixels.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// The platform's own scroll bar width.
    pub width: f64,
    /// The width of the band inside the window's edges where a press resizes the window.
    pub inset: f64,
    /// The platform's scroll bars hide while they are not used.
    pub hide: bool,
}

/// Each value where the platform gives none.
pub const FALLBACK: Metrics = Metrics {
    width: 12.0,
    inset: 0.0,
    hide: false,
};

/// tauri-runtime-wry's and tao's resize border on Linux, in GTK logical pixels at scale 1.
#[cfg(any(target_os = "linux", test))]
const GTK_RESIZE_INSET: i32 = 5;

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
    const SM_CXVSCROLL: i32 = 2;
    const SM_CXFRAME: i32 = 32;
    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    const RRF_RT_REG_DWORD: u32 = 0x10;

    let scale = window.scale_factor().unwrap_or(1.0);
    let dpi = (96.0 * scale).round() as u32;
    let metric = |index| css(unsafe { GetSystemMetricsForDpi(index, dpi) }, scale);
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (subkey, value) = (
        wide("Control Panel\\Accessibility"),
        wide("DynamicScrollbars"),
    );
    let mut data = 0u32;
    let mut size = std::mem::size_of::<u32>() as u32;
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
        width: metric(SM_CXVSCROLL).unwrap_or(FALLBACK.width),
        inset: metric(SM_CXFRAME).unwrap_or(FALLBACK.inset),
        hide: hides((read == 0).then_some(data)),
    }
}

/// The metrics for `window`. On the main thread: GTK's and AppKit's are read there.
///
/// The width is a GTK scroll bar's own (its slider's minimum width, borders and margins in the theme),
/// made and never shown. Overlay scrolling is GTK's setting (from GNOME's, or the desktop's portal, as
/// GTK reads it: Termpaper asks no bus itself), or off where `GTK_OVERLAY_SCROLLING` is 0, as GTK does.
#[cfg(target_os = "linux")]
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    use gtk::prelude::{ObjectExt, WidgetExt};
    let scale = window.gtk_window().map_or(1, |w| w.scale_factor());
    let bar = gtk::Scrollbar::new(gtk::Orientation::Vertical, None::<&gtk::Adjustment>);
    let (width, _) = bar.preferred_width();
    let overlay = || {
        gtk::Settings::default().is_some_and(|s| {
            s.find_property("gtk-overlay-scrolling").is_some()
                && s.property::<bool>("gtk-overlay-scrolling")
        })
    };
    let hide = match std::env::var_os("GTK_OVERLAY_SCROLLING") {
        Some(v) if v == "0" => false,
        _ => overlay(),
    };
    Metrics {
        width: if width > 0 {
            f64::from(width)
        } else {
            FALLBACK.width
        },
        inset: gtk_inset(scale),
        hide,
    }
}

/// The metrics for `window`. On the main thread: GTK's and AppKit's are read there.
///
/// The width is a legacy (always shown) regular scroller's; scroll bars hide where the system prefers
/// overlay scrollers (System Settings' "Show scroll bars": automatically, or when scrolling).
#[cfg(target_os = "macos")]
pub fn metrics(window: &tauri::WebviewWindow) -> Metrics {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSControlSize, NSScroller, NSScrollerStyle};
    let _ = window;
    let Some(mtm) = MainThreadMarker::new() else {
        return FALLBACK;
    };
    let width = NSScroller::scrollerWidthForControlSize_scrollerStyle(
        NSControlSize::Regular,
        NSScrollerStyle::Legacy,
        mtm,
    );
    Metrics {
        width: if width > 0.0 { width } else { FALLBACK.width },
        inset: 0.0,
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
    fn the_gtk_border_grows_with_the_scale() {
        assert_eq!(gtk_inset(1), 5.0);
        assert_eq!(gtk_inset(2), 10.0);
        assert_eq!(gtk_inset(0), 5.0);
    }
}
