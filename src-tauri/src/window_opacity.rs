//! Settings > Window opacity on Linux (`set_window_opacity`, `window_platform` in window_commands.rs).

use gtk::prelude::{ObjectExt, WidgetExt};

/// Sets a toplevel's opacity. Termpaper's windows have an RGBA visual (they are transparent): for
/// those GTK paints the contents at this opacity itself, rather than asking the window manager, so
/// any compositor shows the window see-through, X11's or Wayland's (tests/webkitgtk_opacity.rs).
pub fn set(window: &gtk::Widget, opacity: f64) {
    window.set_opacity(opacity.clamp(0.0, 1.0));
}

/// Whether `window`'s opacity shows, said once in the log.
pub fn supported(window: &gtk::Widget) -> bool {
    let x11 = window.display().type_().name() == "GdkX11Display";
    let screen = window.screen();
    let composited = screen.as_ref().is_some_and(|s| s.is_composited());
    let rgba = screen
        .and_then(|s| s.rgba_visual())
        .is_some_and(|v| window.visual() == Some(v));
    let offered = shows(x11, composited, rgba);
    static SAID: std::sync::Once = std::sync::Once::new();
    SAID.call_once(|| {
        crate::applog::info(&format!(
            "window opacity: {} ({}, {}, {})",
            if offered { "offered" } else { "not offered" },
            if x11 { "X11" } else { "Wayland" },
            if composited {
                "composited"
            } else {
                "no compositor"
            },
            if rgba { "RGBA window" } else { "opaque window" },
        ))
    });
    offered
}

/// A window's opacity shows where a compositor draws it: one blends a window with an RGBA visual
/// (which GTK paints at its opacity) under X11 and Wayland alike (Wayland's is always there), and an
/// X11 compositing manager also draws an opaque window's _NET_WM_WINDOW_OPACITY. With no compositor
/// (a bare X11 window manager) nothing would change.
fn shows(x11: bool, composited: bool, rgba: bool) -> bool {
    composited && (rgba || x11)
}

#[cfg(test)]
mod tests {
    use super::shows;

    #[test]
    fn opacity_is_offered_where_a_compositor_draws_it() {
        // Termpaper's windows (RGBA), under X11 with a compositing manager, and under Wayland.
        assert!(shows(true, true, true));
        assert!(shows(false, true, true));
        // X11 with no compositing manager: nothing blends the window.
        assert!(!shows(true, false, true));
        assert!(!shows(true, false, false));
        // An opaque window: an X11 compositing manager draws its opacity, Wayland has no way to.
        assert!(shows(true, true, false));
        assert!(!shows(false, true, false));
    }
}
