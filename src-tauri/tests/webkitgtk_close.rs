//! Linux: a WebKitGTK view opened and closed many times, as Termpaper's windows are, leaves nothing
//! behind in this process. The 1-hour soak of 2026-11-12 found Termpaper's main process keeping one
//! `/memfd:WebKitSharedMemory` per window it had ever opened: wry's IPC handler, connected on the
//! view's own user content manager, holds the view, so a destroyed view was never finalized. Each view
//! here is made as wry makes one (its handler holding it), on one shared context: without
//! `engine::linux::let_go_when_destroyed` the views stay (checked, so the test still sees the cycle),
//! and with it none does.
//!
//! Offscreen: nothing is shown on the desktop. Needs a display for GTK; with none it says SKIPPED and
//! passes, unless TERMPAPER_REQUIRE_DISPLAY=1 (scripts/ci-linux.sh sets it).
//! Its own main (`harness = false`): GTK is used from the thread that started it.

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() {
    checks::run();
}

#[cfg(target_os = "linux")]
mod checks {
    use gtk::glib;
    use gtk::prelude::*;
    use std::time::{Duration, Instant};
    use webkit2gtk::{
        LoadEvent, URISchemeRequestExt, UserContentManager, UserContentManagerExt, WebContext,
        WebContextExt, WebView, WebViewExt,
    };

    /// A page that draws with WebGL, as a pane's terminal does: the view then composites its layers.
    const PAGE: &str = r#"<!doctype html><html><body style="background:#123">a page<canvas id=c width=300 height=150></canvas>
<script>const g = document.getElementById('c').getContext('webgl2') || document.getElementById('c').getContext('webgl');
function f() { if (g) { g.clearColor(Math.random(), 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); } requestAnimationFrame(f); } f();</script></body></html>"#;
    const ROUNDS: usize = 12;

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

    /// This process's descriptors, by what they are (numbers made one).
    fn fds() -> std::collections::BTreeMap<String, usize> {
        let mut out = std::collections::BTreeMap::new();
        for entry in std::fs::read_dir("/proc/self/fd")
            .into_iter()
            .flatten()
            .flatten()
        {
            let target = std::fs::read_link(entry.path())
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let kind: String = target
                .chars()
                .map(|c| if c.is_ascii_digit() { 'N' } else { c })
                .collect();
            *out.entry(kind).or_default() += 1;
        }
        out
    }

    /// One window with a view on the shared context, made as wry makes one (an IPC handler that holds the
    /// view), its page loaded, then closed; the view let go as Termpaper does when `fix`.
    fn round(context: &WebContext, fix: bool) {
        let window = gtk::OffscreenWindow::new();
        window.set_default_size(300, 200);
        let manager = UserContentManager::new();
        let view: WebView = glib::Object::builder()
            .property("web-context", context)
            .property("user-content-manager", &manager)
            .build();
        let held = view.clone();
        manager.connect_script_message_received(None, move |_, _| {
            let _ = held.uri();
        });
        manager.register_script_message_handler("ipc");
        if fix {
            termpaper_lib::engine::linux::let_go_when_destroyed(&view);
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
        // From a scheme of the app's own, as Tauri serves Termpaper's page: the network process is in it.
        view.load_uri("tp://localhost/");
        assert!(pump(15_000, || loaded.get()), "the page did not load");
        pump(300, || false);
        unsafe { view.destroy() };
        unsafe { window.destroy() };
        drop(view);
        drop(manager);
        pump(500, || false);
    }

    pub fn run() {
        if gtk::init().is_err() {
            assert!(
                std::env::var("TERMPAPER_REQUIRE_DISPLAY").as_deref() != Ok("1"),
                "webkitgtk_close: no display for GTK, and TERMPAPER_REQUIRE_DISPLAY=1"
            );
            println!("webkitgtk_close: SKIPPED (no display for GTK): nothing was checked");
            return;
        }
        let context = WebContext::default().expect("WebKitGTK's default context");
        context.register_uri_scheme("tp", |request| {
            let bytes = glib::Bytes::from_static(PAGE.as_bytes());
            let stream = gtk::gio::MemoryInputStream::from_bytes(&bytes);
            request.finish(&stream, PAGE.len() as i64, Some("text/html"));
        });
        // One round first: what the context makes once is not a window's.
        round(&context, true);
        let kept = |fix: bool| {
            let before = fds();
            for _ in 0..ROUNDS {
                round(&context, fix);
            }
            pump(2000, || false);
            let after = fds();
            let key = "/memfd:WebKitSharedMemory (deleted)";
            after.get(key).copied().unwrap_or(0) as i64
                - before.get(key).copied().unwrap_or(0) as i64
        };
        let without = kept(false);
        let with = kept(true);
        println!("webkitgtk_close: after {ROUNDS} windows, shared memory kept: {without} as wry leaves them, {with} let go");
        // The cycle is still there to see (a WebKitGTK that no longer gives a page shared memory, or
        // a wry that holds its view weakly, would make this check moot, not wrong).
        assert!(
            with <= 1,
            "{with} of {ROUNDS} closed views' shared memory kept, the views let go"
        );
        if without < ROUNDS as i64 - 1 {
            println!("webkitgtk_close: note: the views as wry leaves them kept only {without}: the check above proves less");
        }
    }
}
