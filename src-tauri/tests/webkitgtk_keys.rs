//! Linux: WebKitGTK's own key bindings and menu stay out of Termpaper's windows (no browser surface,
//! reference/designs/no-browser-surface.md). A WebKitGTK view with a focused text field (the role of
//! xterm's helper textarea, whose keydown xterm turns into pty input), guarded as Termpaper guards
//! every window (`engine::linux::guard`), is sent real GDK key and button events through GTK's own
//! dispatch (`gtk_main_do_event`): Ctrl+. and Ctrl+; reach the page and open no emoji chooser, the
//! keys after them still reach the text field, a right click the page leaves alone opens no
//! engine menu, a touchpad pinch does not zoom the page, and a middle click reaches the page,
//! where preventing its mouseup keeps WebKitGTK from pasting the primary selection into the field
//! (src/primary-selection.ts relies on that to paste it through the pane instead; WebKitGTK does
//! not follow GTK's gtk-enable-primary-paste).
//!
//! The view is in a GtkOffscreenWindow: nothing is shown on the desktop and nothing takes the focus.
//! It needs a display for GTK (WSLg in WSL); with none it says SKIPPED and passes, unless
//! TERMPAPER_REQUIRE_DISPLAY=1 (scripts/ci-linux.sh sets it), when it fails. `--control` leaves the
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
          const scale = window.visualViewport ? visualViewport.scale : 1;
          document.title = JSON.stringify({ log, value: t.value, focused: document.activeElement === t, scale });
        };
        t.addEventListener('keydown', (e) => { log.push((e.ctrlKey ? 'C-' : '') + e.key); show(); });
        t.addEventListener('blur', () => { log.push('blur'); show(); });
        t.addEventListener('input', show);
        document.addEventListener('contextmenu', () => { log.push('contextmenu'); show(); });
        document.addEventListener('auxclick', (e) => { log.push('auxclick' + e.button); show(); });
        t.addEventListener('mouseup', (e) => { if (e.button === 1) e.preventDefault(); });
        // The pinch check reads the scale a while after its gesture.
        setInterval(show, 50);
        t.focus();
        show();
      </script></body></html>"#;

    struct Page {
        log: Vec<String>,
        value: String,
        focused: bool,
        scale: f64,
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
            scale: v["scale"].as_f64().unwrap_or(0.0),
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

    /// An event given to GTK's own dispatch, inside an X error trap. On X11, GTK answers some events
    /// (a focus change) by asking the X server where the pointer is over the window, and an offscreen
    /// window is not one the server has: the BadWindow that comes back would end the program in GDK's
    /// default handler. Ignored here, the event is handled as it is on Wayland, which asks nothing.
    ///
    /// # Safety
    /// `raw` is a valid event, on GTK's thread.
    unsafe fn deliver(raw: *mut gdk::ffi::GdkEvent) {
        unsafe {
            gdk::ffi::gdk_error_trap_push();
            gtk::ffi::gtk_main_do_event(raw);
            gdk::ffi::gdk_error_trap_pop_ignored();
        }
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
                deliver(raw);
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
            deliver(raw);
        }
    }

    /// A click of `button` at (x, y) of the view's own window.
    fn click(view: &WebView, button: u32, x: f64, y: f64) {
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
                (*b).button = button;
                (*b).device = pointer.to_glib_none().0;
                gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
                deliver(raw);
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

    /// A touchpad pinch at (x, y) of the view's window, spreading the fingers to twice their distance.
    fn pinch(view: &WebView, x: f64, y: f64) {
        let window = view.window().expect("the view is realized");
        let pointer = window
            .display()
            .default_seat()
            .and_then(|s| s.pointer())
            .expect("a pointer device");
        let steps = [(0i8, 1.0), (1, 1.3), (1, 1.6), (1, 2.0), (2, 2.0)]; // begin, update.., end
        for (phase, scale) in steps {
            let mut event = gdk::Event::new(gdk::EventType::TouchpadPinch);
            unsafe {
                let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
                let p = raw as *mut gdk::ffi::GdkEventTouchpadPinch;
                (*p).window = window.to_glib_full();
                (*p).send_event = 1;
                (*p).phase = phase;
                (*p).n_fingers = 2;
                (*p).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*p).x = x;
                (*p).y = y;
                (*p).scale = scale;
                gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
                deliver(raw);
            }
            pump(30, || false);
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
        let control = std::env::args().any(|a| a == "--control");
        if gtk::init().is_err() {
            assert!(
                std::env::var("TERMPAPER_REQUIRE_DISPLAY").as_deref() != Ok("1"),
                "webkitgtk_keys: no display for GTK, and TERMPAPER_REQUIRE_DISPLAY=1"
            );
            println!("webkitgtk_keys: SKIPPED (no display for GTK): nothing was checked");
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

        // Without the guard the engine's menu would open, and under Wayland its popup, parented to an
        // offscreen window, can end the display connection: --control leaves the right click out.
        if !control {
            let before = page(&view).log.len();
            click(&view, 3, 200.0, 200.0);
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
        }

        // A middle click on the text field, with text in the primary selection: the page hears it,
        // and with its mouseup prevented (as src/primary-selection.ts does in a pane) WebKitGTK pastes
        // nothing into the field. Not the guard's doing: --control passes it too.
        gtk::Clipboard::get(&gdk::SELECTION_PRIMARY).set_text("PRIMARY-TEXT");
        pump(200, || false);
        let before = page(&view);
        click(&view, 2, 20.0, 20.0);
        let heard = pump(3_000, || {
            page(&view).log[before.log.len()..].contains(&"auxclick1".to_string())
        });
        pump(500, || false);
        let after = page(&view);
        report.check(
            "a middle click reaches the page",
            heard,
            format!("{:?}", &after.log[before.log.len()..]),
        );
        report.check(
            "a middle click whose mouseup is prevented pastes nothing of the engine's own",
            !after.value.contains("PRIMARY-TEXT"),
            format!("value {:?}", after.value),
        );

        // A touchpad pinch: the page keeps its scale.
        let scale = page(&view).scale;
        pinch(&view, 200.0, 150.0);
        pump(800, || false);
        let now = page(&view).scale;
        report.check(
            "a touchpad pinch does not zoom the page",
            (now - scale).abs() < 1e-6 && scale > 0.0,
            format!("scale {scale} -> {now}"),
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
