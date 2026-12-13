//! Linux: Settings > Window opacity (`set_window_opacity`). Termpaper's windows are transparent (an
//! RGBA visual), and for such a toplevel GTK does not ask the window manager for an opacity: it
//! paints the window's contents at the widget's opacity itself, so the compositor (any compositor, X11's
//! or Wayland's) shows them see-through. A WebKitGTK view with an opaque page, in an RGBA offscreen
//! window as Termpaper's, is painted at 1.0 and then at 0.5, and the alpha of what GTK drew is read.
//!
//! Offscreen: nothing is shown on the desktop. Needs a display for GTK (WSLg in WSL); with none it
//! says SKIPPED and passes, unless TERMPAPER_REQUIRE_DISPLAY=1 (scripts/ci-linux.sh sets it).
//! Its own main (`harness = false`): GTK is used from the thread that started it.

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() {
    checks::run();
}

#[cfg(target_os = "linux")]
mod checks {
    use gtk::prelude::*;
    use std::time::{Duration, Instant};
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};

    const PAGE: &str =
        r#"<!doctype html><html><body style="margin:0;background:rgb(200,0,0)"></body></html>"#;

    fn pump(ms: u64, done: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < deadline {
            while gtk::events_pending() {
                gtk::main_iteration_do(false);
            }
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        done()
    }

    /// The alpha at the window's middle, as GTK paints it now.
    fn alpha(window: &gtk::OffscreenWindow) -> Option<u8> {
        window.queue_draw();
        pump(300, || false);
        let pixbuf = window.pixbuf()?;
        let (w, h) = (pixbuf.width(), pixbuf.height());
        if !pixbuf.has_alpha() {
            return Some(255);
        }
        let stride = pixbuf.rowstride() as usize;
        let bytes = pixbuf.read_pixel_bytes();
        let at = (h as usize / 2) * stride + (w as usize / 2) * 4;
        Some(bytes[at + 3])
    }

    pub fn run() {
        if gtk::init().is_err() {
            assert!(
                std::env::var("TERMPAPER_REQUIRE_DISPLAY").as_deref() != Ok("1"),
                "webkitgtk_opacity: no display for GTK, and TERMPAPER_REQUIRE_DISPLAY=1"
            );
            println!("webkitgtk_opacity: SKIPPED (no display for GTK): nothing was checked");
            return;
        }
        let window = gtk::OffscreenWindow::new();
        // As tao makes a transparent window: an RGBA visual, painted by the app.
        if let Some(visual) = WidgetExt::screen(&window).and_then(|s| s.rgba_visual()) {
            window.set_visual(Some(&visual));
        }
        window.set_app_paintable(true);
        window.set_default_size(200, 120);
        let view = WebView::new();
        window.add(&view);
        window.show_all();
        let loaded = std::rc::Rc::new(std::cell::Cell::new(false));
        let flag = loaded.clone();
        view.connect_load_changed(move |_, e| {
            if e == LoadEvent::Finished {
                flag.set(true)
            }
        });
        view.load_html(PAGE, None);
        assert!(pump(20_000, || loaded.get()), "the page did not load");
        pump(500, || false);

        let opaque = alpha(&window);
        termpaper_lib::window_opacity::set(window.upcast_ref::<gtk::Widget>(), 0.5);
        let half = alpha(&window);
        termpaper_lib::window_opacity::set(window.upcast_ref::<gtk::Widget>(), 1.0);
        let back = alpha(&window);
        println!(
            "{}",
            serde_json::json!({ "opaque": opaque, "half": half, "back": back })
        );
        assert_eq!(opaque, Some(255), "the page is painted opaque");
        let half = half.expect("a picture at 0.5");
        assert!(
            (120..=136).contains(&half),
            "at 0.5 the window is painted at half alpha: {half}"
        );
        assert_eq!(back, Some(255), "and at 1.0 opaque again");
    }
}
