//! Linux: WebKitGTK's own key bindings and menu stay out of Termpaper's windows (no browser surface,
//! reference/designs/no-browser-surface.md). A WebKitGTK view with a focused text field (the role of
//! xterm's helper textarea, whose keydown xterm turns into pty input), guarded as Termpaper guards
//! every window (`engine::linux::guard`), is sent real GDK key and button events through GTK's own
//! dispatch (`gtk_main_do_event`): Ctrl+. and Ctrl+; reach the page and open no emoji chooser, the
//! keys after them still reach the text field, and a right click the page leaves alone opens no
//! engine menu.
//!
//! The view is in a GtkOffscreenWindow: nothing is shown on the desktop and nothing takes the focus.
//! It needs a display for GTK (WSLg in WSL); with none it says so and passes. `--control` leaves the
//! guard out, to show the checks see the engine's surface when it is there (they fail then).
//! Its own main (`harness = false`): GTK is used from the thread that started it.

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
    use std::time::{Duration, Instant};
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};

    const PAGE: &str = r#"<!doctype html><html><body>
      <textarea id="t"></textarea>
      <script>
        const log = [];
        const t = document.getElementById('t');
        const show = () => {
          document.title = JSON.stringify({ log, value: t.value, focused: document.activeElement === t });
        };
        t.addEventListener('keydown', (e) => { log.push((e.ctrlKey ? 'C-' : '') + e.key); show(); });
        t.addEventListener('blur', () => { log.push('blur'); show(); });
        t.addEventListener('input', show);
        document.addEventListener('contextmenu', () => { log.push('contextmenu'); show(); });
        t.focus();
        show();
      </script></body></html>"#;

    struct Page {
        log: Vec<String>,
        value: String,
        focused: bool,
    }

    fn page(view: &WebView) -> Page {
        let title = view.title().map(|t| t.to_string()).unwrap_or_default();
        let v: serde_json::Value = serde_json::from_str(&title).unwrap_or_default();
        Page {
            log: v["log"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|s| s.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
            value: v["value"].as_str().unwrap_or_default().to_string(),
            focused: v["focused"].as_bool().unwrap_or(false),
        }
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

    fn keyboard(display: &gdk::Display) -> gdk::Device {
        display
            .default_seat()
            .and_then(|s| s.keyboard())
            .expect("a keyboard device")
    }

    /// A key pressed and released, as GDK delivers it: to the toplevel, which hands it to its focus.
    fn key(window: &gdk::Window, keyval: u32, state: gdk::ModifierType) {
        let display = window.display();
        let keymap = gdk::Keymap::for_display(&display).expect("a keymap");
        let entry = keymap
            .entries_for_keyval(keyval)
            .into_iter()
            .min_by_key(|k| (k.group(), k.level()))
            .expect("the key is on the keyboard");
        let device = keyboard(&display);
        for ty in [gdk::EventType::KeyPress, gdk::EventType::KeyRelease] {
            let mut event = gdk::Event::new(ty);
            unsafe {
                let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
                let k = raw as *mut gdk::ffi::GdkEventKey;
                (*k).window = window.to_glib_full();
                (*k).send_event = 1;
                (*k).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*k).state = state.bits();
                (*k).keyval = keyval;
                (*k).hardware_keycode = entry.keycode() as u16;
                (*k).group = entry.group() as u8;
                gdk::ffi::gdk_event_set_device(raw, device.to_glib_none().0);
                gtk::ffi::gtk_main_do_event(raw);
            }
        }
    }

    /// The toplevel told it has the keyboard focus (an offscreen window is never told by the system).
    fn focus_in(window: &gdk::Window) {
        let mut event = gdk::Event::new(gdk::EventType::FocusChange);
        unsafe {
            let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
            let f = raw as *mut gdk::ffi::GdkEventFocus;
            (*f).window = window.to_glib_full();
            (*f).send_event = 1;
            (*f).in_ = 1;
            gdk::ffi::gdk_event_set_device(raw, keyboard(&window.display()).to_glib_none().0);
            gtk::ffi::gtk_main_do_event(raw);
        }
    }

    /// A right click at (x, y) of the view's own window.
    fn right_click(view: &WebView, x: f64, y: f64) {
        let window = view.window().expect("the view is realized");
        let display = window.display();
        let pointer = display
            .default_seat()
            .and_then(|s| s.pointer())
            .expect("a pointer device");
        for ty in [gdk::EventType::ButtonPress, gdk::EventType::ButtonRelease] {
            let mut event = gdk::Event::new(ty);
            unsafe {
                let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
                let b = raw as *mut gdk::ffi::GdkEventButton;
                (*b).window = window.to_glib_full();
                (*b).send_event = 1;
                (*b).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*b).x = x;
                (*b).y = y;
                (*b).button = 3;
                (*b).device = pointer.to_glib_none().0;
                gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
                gtk::ffi::gtk_main_do_event(raw);
            }
        }
    }

    /// Whether anything of the engine's own has opened over the view: a popover or menu takes a grab
    /// or the keyboard focus, and a menu is a popup toplevel of its own.
    fn engine_surface(view: &WebView, ours: &gtk::OffscreenWindow) -> Option<String> {
        if let Some(grab) = gtk::grab_get_current() {
            return Some(format!("a grab by {}", grab.type_().name()));
        }
        if !view.has_focus() {
            return Some("the view lost the keyboard focus".into());
        }
        let popups: Vec<String> = gtk::Window::list_toplevels()
            .into_iter()
            .filter(|w| w.is_visible() && w != ours.upcast_ref::<gtk::Widget>())
            .map(|w| w.type_().name().to_string())
            .collect();
        if !popups.is_empty() {
            return Some(format!("a window opened: {}", popups.join(", ")));
        }
        None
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
        let control = std::env::args().any(|a| a == "--control");
        if gtk::init().is_err() {
            println!("webkitgtk_keys: skipped, no display for GTK");
            return;
        }
        let window = gtk::OffscreenWindow::new();
        window.set_default_size(400, 300);
        let view = WebView::new();
        if !control {
            termpaper_lib::engine::linux::guard(&view);
        }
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
        let top = window.window().expect("the window is realized");
        view.grab_focus();
        focus_in(&top);
        assert!(
            pump(5_000, || page(&view).focused),
            "the text field has no focus"
        );

        let mut report = Report { failed: 0 };
        let mut typed = String::new();
        for (name, keyval, after) in [
            ("Ctrl+.", *gdk::keys::constants::period, 'x'),
            ("Ctrl+;", *gdk::keys::constants::semicolon, 'y'),
        ] {
            let before = page(&view).log.len();
            key(&top, keyval, gdk::ModifierType::CONTROL_MASK);
            let want = format!("C-{}", gdk::keys::Key::from(keyval).to_unicode().unwrap());
            let reached = pump(3_000, || page(&view).log[before..].contains(&want));
            report.check(
                &format!("{name} reaches the page"),
                reached,
                format!("{:?}", &page(&view).log[before..]),
            );
            // A chooser would open after the page had the key: give it the time to.
            pump(500, || false);
            let surface = engine_surface(&view, &window);
            report.check(
                &format!("{name} opens no emoji chooser"),
                surface.is_none(),
                surface.unwrap_or_default(),
            );
            typed.push(after);
            key(&top, after as u32, gdk::ModifierType::empty());
            let arrived = pump(3_000, || page(&view).value == typed);
            let now = page(&view);
            report.check(
                &format!("the key after {name} reaches the text field"),
                arrived && now.focused,
                format!("value {:?}, focused {}", now.value, now.focused),
            );
            if !arrived {
                // Close what opened, so the next check starts from the text field.
                key(
                    &top,
                    *gdk::keys::constants::Escape,
                    gdk::ModifierType::empty(),
                );
                pump(300, || false);
                typed = page(&view).value;
            }
        }

        let before = page(&view).log.len();
        right_click(&view, 200.0, 200.0);
        let reached = pump(3_000, || {
            page(&view).log[before..].contains(&"contextmenu".to_string())
        });
        report.check(
            "a right click reaches the page",
            reached,
            format!("{:?}", &page(&view).log[before..]),
        );
        pump(500, || false);
        let surface = engine_surface(&view, &window);
        report.check(
            "a right click the page leaves alone opens no engine menu",
            surface.is_none(),
            surface.unwrap_or_default(),
        );

        if control {
            println!(
                "webkitgtk_keys --control: {} checks failed (the engine's surface)",
                report.failed
            );
            return;
        }
        assert_eq!(report.failed, 0, "{} checks failed", report.failed);
    }
}
