//! Linux: a left press in an undecorated window's resize band starts the resize and never reaches the
//! page (`scrollbar::hold_band_presses`), so WebKit and the page are not left waiting for the release
//! the window manager takes. A WebKitGTK view fills an undecorated GtkOffscreenWindow, with a handler
//! connected first that stands for tauri-runtime-wry's, which starts the resize (it is recorded: an
//! offscreen window has none to start), then Termpaper's. Real GDK button events go through GTK's own
//! dispatch (`gtk_main_do_event`):
//! - a press in the band (the right edge, a corner) reaches tauri's handler and the page hears nothing;
//! - the double and triple presses GDK makes of a double or triple click in the band reach neither
//!   (tauri's would start the resize again, and WebKit would take them for a double click);
//! - a press just inside the band's inner edge, and one in the middle, single or double, reach both.
//!
//! Nothing is shown on the desktop and nothing takes the focus. It needs a display for GTK (WSLg in
//! WSL); with none it says SKIPPED and passes, unless TERMPAPER_REQUIRE_DISPLAY=1 (scripts/ci-linux.sh
//! sets it), when it fails. Its own main (`harness = false`): GTK is used from the thread that started it.

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() {
    checks::run();
}

#[cfg(target_os = "linux")]
mod checks {
    use gtk::gdk;
    use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
    use gtk::prelude::*;
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};

    const WIDTH: i32 = 400;
    const HEIGHT: i32 = 300;

    const PAGE: &str = r#"<!doctype html><html><body style="margin:0;height:100vh">
      <script>
        const log = [];
        const show = () => { document.title = JSON.stringify(log); };
        document.addEventListener('mousedown', (e) => { log.push('down@' + Math.round(e.clientX)); show(); });
        document.addEventListener('mouseup', (e) => { log.push('up@' + Math.round(e.clientX)); show(); });
        show();
      </script></body></html>"#;

    fn heard(view: &WebView) -> Vec<String> {
        let title = view.title().map(|t| t.to_string()).unwrap_or_default();
        serde_json::from_str(&title).unwrap_or_default()
    }

    /// Runs GTK's main loop for `ms`, or until `done`.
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

    /// A left click at (x, y) of the view's own window, its root coordinates the window's place plus
    /// those: as GDK delivers the `clicks`-th click of a run, the press (and for a second or third, the
    /// double or triple press GDK makes after it), then the release.
    fn click(view: &WebView, top: &gdk::Window, x: f64, y: f64, clicks: u32) {
        let window = view.window().expect("the view is realized");
        let (at_x, at_y) = top.position();
        let pointer = window
            .display()
            .default_seat()
            .and_then(|s| s.pointer())
            .expect("a pointer device");
        let mut types = vec![gdk::EventType::ButtonPress];
        match clicks {
            2 => types.push(gdk::EventType::DoubleButtonPress),
            3 => types.push(gdk::EventType::TripleButtonPress),
            _ => {}
        }
        types.push(gdk::EventType::ButtonRelease);
        for ty in types {
            let mut event = gdk::Event::new(ty);
            unsafe {
                let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
                let b = raw as *mut gdk::ffi::GdkEventButton;
                (*b).window = window.to_glib_full();
                (*b).send_event = 1;
                (*b).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*b).x = x;
                (*b).y = y;
                (*b).x_root = x + f64::from(at_x);
                (*b).y_root = y + f64::from(at_y);
                (*b).button = 1;
                (*b).device = pointer.to_glib_none().0;
                gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
                gtk::ffi::gtk_main_do_event(raw);
            }
        }
    }

    struct Report {
        failed: u32,
    }

    impl Report {
        fn check(&mut self, name: &str, ok: bool, detail: String) {
            if !ok {
                self.failed += 1;
            }
            println!(
                "{}",
                serde_json::json!({ "check": name, "ok": ok, "detail": detail })
            );
        }
    }

    pub fn run() {
        if gtk::init().is_err() {
            assert!(
                std::env::var("TERMPAPER_REQUIRE_DISPLAY").as_deref() != Ok("1"),
                "webkitgtk_band: no display for GTK, and TERMPAPER_REQUIRE_DISPLAY=1"
            );
            println!("webkitgtk_band: SKIPPED (no display for GTK): nothing was checked");
            return;
        }
        let window = gtk::OffscreenWindow::new();
        window.set_decorated(false);
        window.set_resizable(true);
        window.set_default_size(WIDTH, HEIGHT);
        let view = WebView::new();
        // tauri-runtime-wry's handler, connected when the view is made: each press it sees, by type.
        let first: Rc<RefCell<Vec<gdk::EventType>>> = Rc::default();
        let seen = first.clone();
        view.connect_button_press_event(move |_, e| {
            seen.borrow_mut().push(e.event_type());
            gtk::glib::Propagation::Proceed
        });
        termpaper_lib::scrollbar::hold_band_presses(&view);
        window.add(&view);
        window.show_all();
        let loaded = Rc::new(std::cell::Cell::new(false));
        let flag = loaded.clone();
        view.connect_load_changed(move |_, e| {
            if e == LoadEvent::Finished {
                flag.set(true)
            }
        });
        view.load_html(PAGE, None);
        assert!(pump(20_000, || loaded.get()), "the page did not load");
        let top = window.window().expect("the window is realized");
        let scale = top.scale_factor().max(1);
        let band = f64::from(5 * scale);
        let width = f64::from(top.width());
        let height = f64::from(top.height());

        let mut report = Report { failed: 0 };
        use gdk::EventType::{ButtonPress, DoubleButtonPress, TripleButtonPress};
        let mut press = |name: &str, x: f64, y: f64, clicks: u32, held: bool| {
            let before = heard(&view).len();
            first.borrow_mut().clear();
            click(&view, &top, x, y, clicks);
            pump(1_500, || {
                heard(&view).len() > before
                    && heard(&view).last().is_some_and(|e| e.starts_with("up@"))
            });
            pump(100, || false);
            let page = heard(&view)[before..].to_vec();
            let downs = page.iter().filter(|e| e.starts_with("down@")).count();
            let tauri = first.borrow().clone();
            let repeat = match clicks {
                2 => Some(DoubleButtonPress),
                3 => Some(TripleButtonPress),
                _ => None,
            };
            report.check(
                &format!(
                    "{name}: tauri's handler sees the press (in the band it starts the resize)"
                ),
                tauri.first() == Some(&ButtonPress),
                format!("{tauri:?}"),
            );
            if held {
                report.check(
                    &format!(
                        "{name}: tauri's handler sees no double or triple press (no second resize)"
                    ),
                    tauri.len() == 1,
                    format!("{tauri:?}"),
                );
                report.check(
                    &format!("{name}: the page hears no press"),
                    downs == 0,
                    format!("{page:?}"),
                );
            } else {
                report.check(
                    &format!("{name}: every press goes on"),
                    tauri.len() == 1 + usize::from(repeat.is_some()),
                    format!("{tauri:?}"),
                );
                report.check(
                    &format!("{name}: the page hears it"),
                    downs >= 1,
                    format!("{page:?}"),
                );
            }
        };
        let right = width - band + 1.0;
        let inside = width - band - 1.0;
        press("a press in the right band", right, 150.0, 1, true);
        press(
            "a double click's second press in the right band",
            right,
            150.0,
            2,
            true,
        );
        press(
            "a triple click's third press in the right band",
            right,
            150.0,
            3,
            true,
        );
        press(
            "a press in the bottom right corner",
            width - 1.0,
            height - 1.0,
            1,
            true,
        );
        press(
            "a double click's second press in the top band",
            width / 2.0,
            1.0,
            2,
            true,
        );
        press(
            "a press just inside the band's inner edge",
            inside,
            150.0,
            1,
            false,
        );
        press(
            "a double click's second press just inside the band",
            inside,
            150.0,
            2,
            false,
        );
        press("a press in the middle", width / 2.0, height / 2.0, 1, false);
        assert_eq!(report.failed, 0, "{} checks failed", report.failed);
    }
}
