//! Linux, diagnostic (the split pane wheel-up runaway of nov7): what WebKitGTK makes of GDK scroll
//! events (discrete and smooth) as DOM wheel events, and what xterm's wheel conversion for a terminal
//! without scrollback (the mini split's) makes of them: in its first moments, before its viewport has
//! measured a row, and after. xterm's conversion is wrapped so a non-finite line count is recorded and
//! sent as none (no runaway here). Also how fast JavaScriptCore builds the string that conversion would
//! build, and how much memory it takes, for a bounded number of steps.
//!
//! The view is in a GtkOffscreenWindow: nothing is shown and nothing takes the focus. It needs a display
//! for GTK (WSLg in WSL) and upstream xterm's bundle (node_modules/@xterm/xterm/lib/xterm.js).
//! In WSL: `cargo run --manifest-path src-tauri/Cargo.toml --example webkitgtk_wheel` (one JSON line per part).

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() {
    probe::run();
}

#[cfg(target_os = "linux")]
mod probe {
    use gtk::gdk;
    use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
    use gtk::prelude::*;
    use std::time::{Duration, Instant};
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};

    const SCRIPT: &str = r#"
      window.rec = [];
      window.wheels = [];
      window.addEventListener('wheel', (e) => wheels.push(`dy=${e.deltaY} mode=${e.deltaMode}`), true);
      window.open1 = () => {
        if (window.term) window.term.dispose();
        const el = document.getElementById('t');
        const term = window.term = new Terminal({ scrollback: 0, rows: 10, cols: 40 });
        const id = window.opened = (window.opened || 0) + 1;
        const at = performance.now();
        term.open(el);
        const vp = term._core.viewport;
        const lines = vp.getLinesScrolled.bind(vp);
        vp.getLinesScrolled = (ev) => {
          const h = vp._currentRowHeight;
          const p = vp._wheelPartialScroll;
          const n = lines(ev);
          rec.push(`term ${id} +${(performance.now() - at).toFixed(0)}ms p=${p} h=${h.toFixed(2)} dy=${ev.deltaY} mode=${ev.deltaMode} lines=${n}`);
          return Number.isFinite(n) ? n : 0;
        };
      };
      // The app's sequence: a wheel on the pane opens the strip (a terminal without scrollback) under the
      // pointer, in that wheel's own handling; the next wheel is the strip's.
      window.armed = false;
      window.addEventListener('wheel', () => { if (armed) { armed = false; open1(); } }, true);
      window.zero = () => { term._core.viewport._currentRowHeight = 0; term._core.viewport._wheelPartialScroll = 0; };
      window.grow = (n) => {
        const t0 = performance.now();
        let s = '';
        for (let i = 0; i < n; i++) s += '\x1b[A';
        window.kept = s;
        return `${n} steps, ${s.length} chars, ${(performance.now() - t0).toFixed(0)} ms`;
      };
      setInterval(() => { document.title = JSON.stringify({ rec, wheels, h: window.term ? term._core.viewport._currentRowHeight : -1, out: window.out || '' }); }, 20);
      open1();
    "#;

    fn state(view: &WebView) -> serde_json::Value {
        let title = view.title().map(|t| t.to_string()).unwrap_or_default();
        serde_json::from_str(&title).unwrap_or_default()
    }

    fn pump(ms: u64, done: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < deadline {
            while gtk::events_pending() {
                gtk::main_iteration_do(false);
            }
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        done()
    }

    /// A scroll at (x, y) of the view's window: discrete up, or smooth by `dy` (GTK's units).
    fn scroll(view: &WebView, smooth: Option<f64>) {
        let window = view.window().expect("the view is realized");
        let pointer = window
            .display()
            .default_seat()
            .and_then(|s| s.pointer())
            .expect("a pointer");
        let mut event = gdk::Event::new(gdk::EventType::Scroll);
        unsafe {
            let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
            let s = raw as *mut gdk::ffi::GdkEventScroll;
            (*s).window = window.to_glib_full();
            (*s).send_event = 1;
            (*s).time = gdk::ffi::GDK_CURRENT_TIME as u32;
            (*s).x = 100.0;
            (*s).y = 60.0;
            match smooth {
                None => (*s).direction = gdk::ffi::GDK_SCROLL_UP,
                Some(dy) => {
                    (*s).direction = gdk::ffi::GDK_SCROLL_SMOOTH;
                    (*s).delta_y = dy;
                }
            }
            (*s).device = pointer.to_glib_none().0;
            gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
            gtk::ffi::gtk_main_do_event(raw);
        }
    }

    fn rss_kb(name: &str) -> u64 {
        let mut total = 0;
        for entry in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
            let path = entry.path();
            let Ok(comm) = std::fs::read_to_string(path.join("comm")) else {
                continue;
            };
            if !comm.trim().starts_with(name) {
                continue;
            }
            // Only this test's children.
            let Ok(stat) = std::fs::read_to_string(path.join("stat")) else {
                continue;
            };
            let ppid: u32 = stat
                .rsplit(')')
                .next()
                .and_then(|r| r.split_whitespace().nth(1))
                .and_then(|p| p.parse().ok())
                .unwrap_or(0);
            if ppid != std::process::id() {
                continue;
            }
            if let Ok(status) = std::fs::read_to_string(path.join("status")) {
                for line in status.lines() {
                    if let Some(v) = line.strip_prefix("VmRSS:") {
                        total += v
                            .trim()
                            .trim_end_matches(" kB")
                            .trim()
                            .parse::<u64>()
                            .unwrap_or(0);
                    }
                }
            }
        }
        total
    }

    pub fn run() {
        if gtk::init().is_err() {
            println!("webkitgtk_wheel: SKIPPED (no display for GTK)");
            return;
        }
        let bundle = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../node_modules/@xterm/xterm/lib/xterm.js"
        );
        let Ok(xterm) = std::fs::read_to_string(bundle) else {
            println!("webkitgtk_wheel: SKIPPED (no {bundle})");
            return;
        };
        let page = format!(
            "<!doctype html><html><body style='margin:0'><div id='t' style='width:380px;height:200px'></div><script>{xterm}</script><script>{SCRIPT}</script></body></html>"
        );
        let window = gtk::OffscreenWindow::new();
        window.set_default_size(400, 300);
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
        view.load_html(&page, None);
        assert!(pump(20_000, || loaded.get()), "the page did not load");
        assert!(
            pump(5_000, || state(&view)["h"].as_f64().unwrap_or(0.0) > 0.0),
            "the terminal measured no row"
        );
        // webkit2gtk's evaluate_javascript wants a world and a source; the page's own world is enough here.
        #[allow(deprecated)]
        let eval = |js: &str| {
            view.run_javascript(js, None::<&gtk::gio::Cancellable>, |_| {});
        };

        // Measured: a discrete and a smooth scroll.
        scroll(&view, None);
        pump(300, || false);
        scroll(&view, Some(-1.0));
        pump(300, || false);
        // The row height as a terminal just opened has it (0), then the same two.
        for smooth in [None, Some(-1.0)] {
            eval("zero()");
            pump(100, || false);
            scroll(&view, smooth);
            pump(300, || false);
        }
        pump(100, || false);
        let s = state(&view);
        println!(
            "{}",
            serde_json::json!({ "measured_then_zero": s["rec"], "wheels": s["wheels"] })
        );
        // The strip opened by a wheel, and the next notch on it `gap` ms later.
        eval("rec.length = 0; wheels.length = 0");
        pump(100, || false);
        for gap in [0u64, 4, 8, 16, 33, 50] {
            eval("armed = true");
            pump(100, || false);
            scroll(&view, Some(-1.0));
            if gap > 0 {
                pump(gap, || false);
            }
            scroll(&view, Some(-1.0));
            pump(200, || false);
        }
        let s = state(&view);
        println!(
            "{}",
            serde_json::json!({ "opened_by_the_wheel_gaps_0_4_8_16_33_50": s["rec"] })
        );

        // JavaScriptCore building the conversion's string, bounded.
        for n in [1_000_000u64, 5_000_000] {
            let before = rss_kb("WebKitWebProces");
            eval(&format!("window.out = grow({n})"));
            pump(60_000, || {
                state(&view)["out"]
                    .as_str()
                    .is_some_and(|o| o.starts_with(&n.to_string()))
            });
            pump(500, || false);
            let after = rss_kb("WebKitWebProces");
            println!(
                "{}",
                serde_json::json!({ "grow": state(&view)["out"], "web_process_rss_mb": [before / 1024, after / 1024] })
            );
        }
    }
}
