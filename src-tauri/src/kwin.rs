//! Linux, KDE Plasma on Wayland: a restored window back where it was saved. Wayland lets no app
//! place its own windows (tao's `set_position` does nothing there), so Termpaper asks KWin to: it
//! loads a small KWin script over the session bus (org.kde.KWin /Scripting `loadScript`, then the
//! script's `run`), which moves the one window that is Termpaper's own (KWin's `pid` for it is this
//! process) and has this window's token in its title for the moment it takes, to the saved place
//! and size. Nothing is done without Wayland, without KDE, or without a session bus (the no-bus rule:
//! `sessionbus`); a call that fails is logged and given up. On X11 tao places the window itself.
//!
//! Wayland tells no app where its window is either (GTK reads 0, 0), so a window's place is read back
//! from KWin the same way (`window_kwin_geometry`): a script that finds the window by its token reports
//! its frame's place and its client's size to Termpaper over the bus (`callDBus` to a small object
//! Termpaper serves on its own connection, `GEOMETRY_PATH`). A place never read is never sent to KWin.
//!
//! The token reaches KWin only once GTK has sent the new title, on its own thread, a moment after
//! `set_title` returns: a script run before then finds no window and does nothing (perfbox's hand check
//! 5: a restored window left where KWin first put it, the other window's place). So the moving script
//! reports too, and each script is run again until KWin reports the window (`linux::ask`).
//!
//! KWin applies a move to a Wayland window once the window has taken the new size, after the script
//! returns: what the script reports is where the window was. So the window is read back a moment later
//! (`SETTLE`), and moved again while it is not where asked (`window_place`), each read logged. Each run
//! of a script reports under a tag of its own (`report_tag`), so a late report of an earlier run is never
//! taken as a later one's (a move's, where the window was, as the read after it).
//!
//! A window that is not to take the focus (the dev harness's unfocused run) opens behind the user's
//! active window, and KWin sends a covered window no frame callbacks: its page draws nothing, it never
//! takes a new size (so KWin never moves it), and its transitions stand still. In such a run each
//! window is kept above the others (`keep_above`), never activated.

/// The address `sessionbus` makes up to fail (its NO_BUS_ADDRESS; a module of Linux's alone).
#[cfg(any(target_os = "linux", test))]
const NO_BUS: &str = "unix:path=/dev/null/termpaper-no-session-bus";

/// Whether KWin can be asked to place a window here: a Wayland session (`wayland_display`, and GDK
/// not told to use X11, `gdk_backend`), KDE's (`desktop`, `XDG_CURRENT_DESKTOP`), and a session bus
/// that is not the one `sessionbus` made up to fail (`bus`).
#[cfg(any(target_os = "linux", test))]
pub fn wanted(
    wayland_display: Option<&str>,
    gdk_backend: Option<&str>,
    desktop: Option<&str>,
    bus: Option<&str>,
) -> bool {
    wayland_display.is_some_and(|d| !d.is_empty())
        && gdk_backend.is_none_or(|b| b.split(',').next() != Some("x11"))
        && desktop.is_some_and(|d| d.split(':').any(|p| p.eq_ignore_ascii_case("KDE")))
        && bus.is_some_and(|b| !b.is_empty() && b != NO_BUS)
}

/// The place a window is moved to: logical pixels, its outer position and its inner size (as the
/// session files save them).
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `token` as a script's string: letters and digits, nothing else.
#[cfg(any(target_os = "linux", test))]
fn clean_token(token: &str) -> String {
    token.replace(|c: char| !c.is_ascii_alphanumeric(), "")
}

/// What run `run` of a script for `token` reports under: the token and the run, so a report is taken
/// only by the run that asked for it.
#[cfg(any(target_os = "linux", test))]
pub fn report_tag(token: &str, run: u64) -> String {
    format!("{}r{run}", clean_token(token))
}

/// The KWin script that moves the window of process `pid` whose title has `token` to `place`: its
/// frame at the saved position, its client area the saved size (the frame's decoration added); then
/// reports where it put it, as `read_script` does, to `service`, under run `run`'s tag.
/// KWin 6's `workspace.windowList()`, else KWin 5's `clientList()`.
#[cfg(any(target_os = "linux", test))]
pub fn script(token: &str, run: u64, pid: u32, place: Place, service: &str) -> String {
    let tag = report_tag(token, run);
    let token = clean_token(token);
    let service = clean_service(service);
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    const frame = w.frameGeometry;
    const client = w.clientGeometry || frame;
    const dw = frame.width - client.width;
    const dh = frame.height - client.height;
    w.frameGeometry = {{ x: {x}, y: {y}, width: {width} + dw, height: {height} + dh }};
    const now = w.frameGeometry;
    const inside = w.clientGeometry || now;
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
      String(now.x), String(now.y), String(inside.width), String(inside.height));
  }}
}})();
"#,
        x = place.x.round(),
        y = place.y.round(),
        width = place.width.round(),
        height = place.height.round(),
    )
}

/// The object KWin's read script reports a window's place to, on Termpaper's own bus connection.
#[cfg(any(target_os = "linux", test))]
const GEOMETRY_PATH: &str = "/org/termpaper/Geometry";
#[cfg(any(target_os = "linux", test))]
const GEOMETRY_INTERFACE: &str = "org.termpaper.Geometry";

/// The KWin script that reports where the window of process `pid` whose title has `token` is: its
/// frame's place and its client area's size (as `script` takes them), each as text, to `service`'s
/// `Report` (`GEOMETRY_PATH`), with run `run`'s tag first. With `keep_above`, it keeps the window above
/// the others first (`keep_above`: never activated).
#[cfg(any(target_os = "linux", test))]
pub fn read_script(token: &str, run: u64, pid: u32, service: &str, keep_above: bool) -> String {
    let tag = report_tag(token, run);
    let token = clean_token(token);
    let service = clean_service(service);
    let above = if keep_above {
        "w.keepAbove = true;\n    "
    } else {
        ""
    };
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    {above}const frame = w.frameGeometry;
    const client = w.clientGeometry || frame;
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
      String(frame.x), String(frame.y), String(client.width), String(client.height));
  }}
}})();
"#
    )
}

/// The KWin script that watches the window of process `pid` whose title has `token` (screen space
/// backgrounds, screen_space.rs): reports its client area's place and size to `service`'s `Report`
/// under `tag` now, and again at each change of its frame (a drag, a resize, a move KWin makes), for as
/// long as the script is loaded (`watch`). KWin 6's `frameGeometryChanged`, else KWin 5's
/// `geometryChanged`.
#[cfg(any(target_os = "linux", test))]
pub fn watch_script(token: &str, tag: &str, pid: u32, service: &str) -> String {
    let tag = clean_token(tag);
    let token = clean_token(token);
    let service = clean_service(service);
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    const report = function () {{
      const c = w.clientGeometry || w.frameGeometry;
      callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
        String(c.x), String(c.y), String(c.width), String(c.height));
    }};
    const changed = w.frameGeometryChanged || w.geometryChanged;
    if (changed) changed.connect(report);
    report();
    return;
  }}
}})();
"#
    )
}

/// A bus name as a script's string: what a unique name has, nothing else.
#[cfg(any(target_os = "linux", test))]
fn clean_service(service: &str) -> String {
    service.replace(
        |c: char| !(c.is_ascii_alphanumeric() || c == ':' || c == '.' || c == '_' || c == '-'),
        "",
    )
}

/// Each window's turn for a job with a token in its title (`with_token`), by label.
#[cfg(target_os = "linux")]
type Turns = std::collections::HashMap<String, std::sync::Arc<tauri::async_runtime::Mutex<()>>>;
#[cfg(target_os = "linux")]
static TURNS: std::sync::Mutex<Option<Turns>> = std::sync::Mutex::new(None);

/// Runs `job` with `token` in `window`'s title, by which a script finds it, and gives the title back.
/// One job at a time for a window: two at once (a set's Update reading the window while a restore still
/// places it) would each put back the title they read, the other's token in it, for good (the final
/// review's M3). The title given back is the window's then without the token, so a title the page set
/// meanwhile is kept.
#[cfg(target_os = "linux")]
async fn with_token<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    job: impl FnOnce(String) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let turn = crate::session::lock(&TURNS)
        .get_or_insert_with(Turns::new)
        .entry(window.label().to_string())
        .or_default()
        .clone();
    let _turn = turn.lock().await;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let title = window.title().unwrap_or_else(|_| "Termpaper".into());
    let tail = format!(" {token}");
    let _ = window.set_title(&format!("{title}{tail}"));
    let done = tauri::async_runtime::spawn_blocking(move || job(token))
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    let now = window.title().unwrap_or(title);
    let _ = window.set_title(now.replace(&tail, "").as_str());
    done
}

/// Window `label` is gone: its turn goes with it (one a window, kept for every window ever opened).
pub fn forget(label: &str) {
    #[cfg(target_os = "linux")]
    if let Some(turns) = crate::session::lock(&TURNS).as_mut() {
        turns.remove(label);
    }
    #[cfg(target_os = "linux")]
    linux::stop_watch(label);
    #[cfg(not(target_os = "linux"))]
    let _ = label;
}

/// Whether KWin can place and read this process's windows (`wanted`, from the environment).
#[cfg(target_os = "linux")]
pub fn here() -> bool {
    let var = |k: &str| std::env::var(k).ok();
    wanted(
        var("WAYLAND_DISPLAY").as_deref(),
        var("GDK_BACKEND").as_deref(),
        var("XDG_CURRENT_DESKTOP").as_deref(),
        var("DBUS_SESSION_BUS_ADDRESS").as_deref(),
    )
}

/// Where KWin has `window`: its frame's place and its client area's size, logical px. None where KWin
/// is not asked (`here`), or it did not answer (logged).
#[cfg(target_os = "linux")]
pub async fn geometry(window: &tauri::WebviewWindow) -> Option<Place> {
    if !here() {
        return None;
    }
    let label = window.label().to_string();
    let read = with_token(window, |token| {
        let file = std::env::temp_dir().join(format!("termpaper-kwin-read-{token}.js"));
        let plugin = format!("termpaper-read-{token}");
        let pid = std::process::id();
        let place = linux::ask(&file, &plugin, &token, |service, run| {
            read_script(&token, run, pid, service, false)
        });
        let _ = std::fs::remove_file(&file);
        place.map(|(place, _)| place)
    })
    .await;
    match read {
        Ok(place) => Some(place),
        Err(e) => {
            crate::applog::warn(&format!("kwin: window {label}'s place not read ({e})"));
            None
        }
    }
}

/// Where KWin has this window (`geometry`); null where it cannot be read.
#[tauri::command]
pub async fn window_kwin_geometry(window: tauri::WebviewWindow) -> Option<serde_json::Value> {
    #[cfg(target_os = "linux")]
    {
        geometry(&window).await.map(|p| serde_json::json!(p))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        None
    }
}

/// Whether KWin can tell this process's windows' places as they change (`watch`): where it can be asked
/// at all (`here`).
pub fn watch_here() -> bool {
    #[cfg(target_os = "linux")]
    return here();
    #[cfg(not(target_os = "linux"))]
    false
}

/// Where KWin last reported window `label`'s client area (`watch`), logical px; None before its first
/// report, or with no watch.
#[cfg(target_os = "linux")]
pub fn watched_place(label: &str) -> Option<Place> {
    linux::watched(label)
}

/// Screen space backgrounds on KDE's Wayland (screen_space.rs): KWin is asked to report `window`'s place
/// at each change (`watch_script`, loaded until the watch ends: `on` false, or the window gone), each
/// report told to the window (`screen_space::tell`); or, `on` false, the watch ends. Its title holds a
/// token for the moment the script takes to find it. Logged either way. In the background.
#[cfg(target_os = "linux")]
pub fn watch(window: tauri::WebviewWindow, on: bool) {
    let label = window.label().to_string();
    if !on {
        linux::stop_watch(&label);
        return;
    }
    if !here() || linux::watching(&label) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let watched = window.clone();
        let started = with_token(&window, move |token| {
            let file = std::env::temp_dir().join(format!("termpaper-kwin-watch-{token}.js"));
            let plugin = format!("termpaper-watch-{token}");
            let pid = std::process::id();
            let tries = linux::start_watch(&file, &plugin, &token, watched, |service, tag| {
                watch_script(&token, tag, pid, service)
            });
            let _ = std::fs::remove_file(&file);
            tries
        })
        .await;
        match started {
            Ok(tries) => crate::applog::info(&format!(
                "kwin: window {label}'s place watched (screen space background; {tries} run(s))"
            )),
            Err(e) => crate::applog::warn(&format!(
                "kwin: window {label}'s place not watched ({e}): its background stays in the window"
            )),
        }
    });
}

/// Keeps `window` above the others, never activated, where KWin can be asked (`here`) and the run's
/// windows take no focus (the dev harness's unfocused run): opened behind the active window, covered, it
/// would draw nothing (the module's doc). Logged either way. In the background: as its page starts.
#[cfg(target_os = "linux")]
pub fn keep_above_unfocused(window: tauri::WebviewWindow) {
    if !crate::dev_harness::unfocused() || !here() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let label = window.label().to_string();
        let kept = with_token(&window, |token| {
            let file = std::env::temp_dir().join(format!("termpaper-kwin-above-{token}.js"));
            let plugin = format!("termpaper-above-{token}");
            let pid = std::process::id();
            let place = linux::ask(&file, &plugin, &token, |service, run| {
                read_script(&token, run, pid, service, true)
            });
            let _ = std::fs::remove_file(&file);
            place
        })
        .await;
        let level = if kept.is_ok() {
            crate::applog::Level::Info
        } else {
            crate::applog::Level::Warn
        };
        crate::applog::log(
            level,
            &match kept {
                Ok(_) => format!("kwin: window {label} kept above the others (an unfocused run)"),
                Err(e) => format!("kwin: window {label} not kept above the others ({e})"),
            },
        );
    });
}

#[cfg(target_os = "linux")]
mod linux {
    use gtk::glib::prelude::*;
    use gtk::glib::Variant;

    const WAIT_MS: i32 = 3000;

    fn call(
        bus: &gtk::gio::DBusConnection,
        path: &str,
        interface: &str,
        method: &str,
        args: Option<&Variant>,
    ) -> Result<Variant, String> {
        bus.call_sync(
            Some("org.kde.KWin"),
            path,
            interface,
            method,
            args,
            None,
            gtk::gio::DBusCallFlags::NONE,
            WAIT_MS,
            None::<&gtk::gio::Cancellable>,
        )
        .map_err(|e| e.to_string())
    }

    /// The tags a run waits on, and the places KWin's scripts reported under them; a wake for whoever
    /// waits on one. A report under a tag no run waits on (a late one, its run given up) is dropped.
    /// And each window's watch (`start_watch`), by label, and the place its watch last reported.
    #[derive(Default)]
    struct Reports {
        waiting: Vec<String>,
        heard: Vec<(String, super::Place)>,
        watches: Vec<(String, Watch)>,
        places: Vec<(String, super::Place)>,
    }
    static REPORTS: std::sync::Mutex<Reports> = std::sync::Mutex::new(Reports {
        waiting: Vec::new(),
        heard: Vec::new(),
        watches: Vec::new(),
        places: Vec::new(),
    });

    /// A window's watch: the tag its script reports under, the script's name in KWin, the window told.
    struct Watch {
        tag: String,
        plugin: String,
        window: tauri::WebviewWindow,
    }
    /// The runs' numbers (`report_tag`), across every window.
    static RUNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static HEARD: std::sync::Condvar = std::sync::Condvar::new();
    /// The object KWin reports to, served once on the session bus connection.
    static SERVED: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();

    #[cfg(test)]
    pub(super) const GEOMETRY_XML_FOR_TESTS: &str = GEOMETRY_XML;
    const GEOMETRY_XML: &str = r#"<node><interface name="org.termpaper.Geometry"><method name="Report"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/></method></interface></node>"#;

    /// One Report: kept under its token while a run waits on it.
    fn heard(params: &Variant) {
        let Some((token, x, y, w, h)) = params.get::<(String, String, String, String, String)>()
        else {
            return;
        };
        let n = |s: &str| s.parse::<f64>().ok();
        if let (Some(x), Some(y), Some(width), Some(height)) = (n(&x), n(&y), n(&w), n(&h)) {
            let mut reports = crate::session::lock(&REPORTS);
            // A watch's: kept as the window's place, and the window told (outside the lock).
            if let Some((label, watch)) = reports.watches.iter().find(|(_, w)| w.tag == token) {
                let (label, window) = (label.clone(), watch.window.clone());
                let place = super::Place {
                    x,
                    y,
                    width,
                    height,
                };
                reports.places.retain(|(l, _)| *l != label);
                reports.places.push((label, place));
                HEARD.notify_all();
                drop(reports);
                crate::screen_space::tell(&window);
                return;
            }
            if reports.waiting.contains(&token) {
                reports.heard.push((
                    token,
                    super::Place {
                        x,
                        y,
                        width,
                        height,
                    },
                ));
                HEARD.notify_all();
            }
        }
    }

    /// Serves `GEOMETRY_PATH` on `bus`: each Report kept under its token. Its calls are answered on
    /// the main loop's thread (GTK's), not the waiting one.
    fn serve(bus: &gtk::gio::DBusConnection) -> Result<(), String> {
        SERVED
            .get_or_init(|| {
                let info =
                    gtk::gio::DBusNodeInfo::for_xml(GEOMETRY_XML).map_err(|e| e.to_string())?;
                let interface = info
                    .lookup_interface(super::GEOMETRY_INTERFACE)
                    .ok_or("no interface in the XML")?;
                register(bus, super::GEOMETRY_PATH, &interface, heard).map(|_| ())
            })
            .clone()
    }

    /// `object` served on `bus` with GLib's own table of calls, each method call given to `on_call` and
    /// answered with nothing. Not gio's `register_object`: that is GLib's `..._with_closures`, which
    /// kept every call's GDBusMethodInvocation, and the message in it (GLib before 2.84; fixed only in
    /// its `..._with_closures2`): Termpaper's main process kept each KWin report, about 1 KB, 28 a
    /// minute in the soak (heaptrack: GDBusMessages parsed and never freed). Here the invocation the
    /// call is given (GLib's: transfer full) is answered, which takes it.
    pub(super) fn register(
        bus: &gtk::gio::DBusConnection,
        object: &str,
        interface: &gtk::gio::DBusInterfaceInfo,
        on_call: fn(&Variant),
    ) -> Result<u32, String> {
        use gtk::gio::ffi;
        use gtk::glib::translate::{from_glib_full, from_glib_none, ToGlibPtr};
        use std::ffi::{c_char, c_void};

        unsafe extern "C" fn method_call(
            _bus: *mut ffi::GDBusConnection,
            _sender: *const c_char,
            _object: *const c_char,
            _interface: *const c_char,
            _method: *const c_char,
            params: *mut gtk::glib::ffi::GVariant,
            invocation: *mut ffi::GDBusMethodInvocation,
            on_call: *mut c_void,
        ) {
            let on_call: fn(&Variant) = std::mem::transmute(on_call);
            let params: Variant = from_glib_none(params);
            // A panic must not cross into C; the call is answered whatever happened.
            let _ = std::panic::catch_unwind(|| on_call(&params));
            #[cfg(test)]
            finished::watch(invocation.cast());
            ffi::g_dbus_method_invocation_return_value(invocation, std::ptr::null_mut());
        }
        struct Table(ffi::GDBusInterfaceVTable);
        // Only function pointers and nulls: the same from every thread.
        unsafe impl Sync for Table {}
        static TABLE: Table = Table(ffi::GDBusInterfaceVTable {
            method_call: Some(method_call),
            get_property: None,
            set_property: None,
            padding: [std::ptr::null_mut(); 8],
        });
        let path = std::ffi::CString::new(object).map_err(|e| e.to_string())?;
        let mut error = std::ptr::null_mut();
        let id = unsafe {
            ffi::g_dbus_connection_register_object(
                bus.to_glib_none().0,
                path.as_ptr(),
                interface.to_glib_none().0,
                &TABLE.0,
                on_call as *mut c_void,
                None,
                &mut error,
            )
        };
        if error.is_null() {
            Ok(id)
        } else {
            Err(unsafe { from_glib_full::<_, gtk::glib::Error>(error) }.to_string())
        }
    }

    /// How long one run of a script has for KWin's report, and how many runs there are: the window's
    /// new title may reach KWin only after the first.
    const REPORT_WAIT: std::time::Duration = std::time::Duration::from_millis(300);
    const TRIES: u32 = 8;

    /// Runs the script `text` makes for this connection's name and a run's number (a read or a move,
    /// which reports the window with `token` to `GEOMETRY_PATH` under the run's tag), in `file`, again
    /// until KWin reports: the place reported and the runs it took. Only the run's own report is
    /// taken; one of a run given up is dropped as it comes.
    pub fn ask(
        file: &std::path::Path,
        plugin: &str,
        token: &str,
        text: impl Fn(&str, u64) -> String,
    ) -> Result<(super::Place, u32), String> {
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        serve(&bus)?;
        let service = bus.unique_name().ok_or("no name on the session bus")?;
        for tries in 1..=TRIES {
            let n = RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let tag = super::report_tag(token, n);
            std::fs::write(file, text(&service, n)).map_err(|e| e.to_string())?;
            crate::session::lock(&REPORTS).waiting.push(tag.clone());
            let ran = run(file, plugin);
            // callDBus is KWin's own message, sent as the script runs: a moment to arrive.
            let mut reports = crate::session::lock(&REPORTS);
            let until = std::time::Instant::now() + REPORT_WAIT;
            let heard = loop {
                if ran.is_err() {
                    break None;
                }
                if let Some(i) = reports.heard.iter().position(|(t, _)| *t == tag) {
                    break Some(reports.heard.remove(i).1);
                }
                let left = until.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break None;
                }
                reports = HEARD
                    .wait_timeout(reports, left)
                    .unwrap_or_else(|p| p.into_inner())
                    .0;
            };
            reports.waiting.retain(|t| *t != tag);
            reports.heard.retain(|(t, _)| *t != tag);
            drop(reports);
            ran?;
            if let Some(place) = heard {
                return Ok((place, tries));
            }
        }
        Err(format!(
            "KWin did not find the window in {TRIES} runs (its title without the token)"
        ))
    }

    /// Loads, runs and unloads `script` (in `file`) in KWin; what failed, if anything.
    pub fn run(file: &std::path::Path, plugin: &str) -> Result<(), String> {
        let ran = run_kept(file, plugin);
        // Its work is done as run returns; unloaded whatever happened.
        unload(plugin);
        ran
    }

    /// Unloads script `plugin` from KWin, if it is loaded.
    fn unload(plugin: &str) {
        let Ok(bus) =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
        else {
            return;
        };
        let _ = call(
            &bus,
            "/Scripting",
            "org.kde.kwin.Scripting",
            "unloadScript",
            Some(&(plugin.to_string(),).to_variant()),
        );
    }

    /// Whether window `label` has a watch (started or starting).
    pub fn watching(label: &str) -> bool {
        crate::session::lock(&REPORTS)
            .watches
            .iter()
            .any(|(l, _)| l == label)
    }

    /// Where window `label`'s watch last reported it.
    pub fn watched(label: &str) -> Option<super::Place> {
        crate::session::lock(&REPORTS)
            .places
            .iter()
            .find(|(l, _)| l == label)
            .map(|(_, p)| *p)
    }

    /// Ends window `label`'s watch: its script unloaded from KWin (on a thread of its own: the bus call
    /// may take a moment), its place forgotten.
    pub fn stop_watch(label: &str) {
        let mut reports = crate::session::lock(&REPORTS);
        let gone: Vec<String> = reports
            .watches
            .iter()
            .filter(|(l, _)| l == label)
            .map(|(_, w)| w.plugin.clone())
            .collect();
        reports.watches.retain(|(l, _)| l != label);
        reports.places.retain(|(l, _)| l != label);
        drop(reports);
        if !gone.is_empty() {
            std::thread::spawn(move || {
                for plugin in gone {
                    unload(&plugin);
                }
            });
        }
    }

    /// Starts `window`'s watch: the script `text` makes for this connection's name and a tag of its
    /// own (`watch_script`, for the window with `token`), in `file`, loaded in KWin and left loaded; run
    /// again (the last one unloaded) until KWin reports the window: the runs it took. A watch ended
    /// meanwhile (`stop_watch`) is unloaded.
    pub fn start_watch(
        file: &std::path::Path,
        plugin: &str,
        token: &str,
        window: tauri::WebviewWindow,
        text: impl Fn(&str, &str) -> String,
    ) -> Result<u32, String> {
        let label = window.label().to_string();
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        serve(&bus)?;
        let service = bus.unique_name().ok_or("no name on the session bus")?;
        for tries in 1..=TRIES {
            let n = RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let tag = format!("{}w", super::report_tag(token, n));
            let plugin = format!("{plugin}-{n}");
            std::fs::write(file, text(&service, &tag)).map_err(|e| e.to_string())?;
            {
                let mut reports = crate::session::lock(&REPORTS);
                reports.watches.retain(|(l, _)| *l != label);
                reports.places.retain(|(l, _)| *l != label);
                reports.watches.push((
                    label.clone(),
                    Watch {
                        tag: tag.clone(),
                        plugin: plugin.clone(),
                        window: window.clone(),
                    },
                ));
            }
            let ran = run_kept(file, &plugin);
            let mut reports = crate::session::lock(&REPORTS);
            let until = std::time::Instant::now() + REPORT_WAIT;
            let heard = loop {
                if ran.is_err() {
                    break false;
                }
                if reports.places.iter().any(|(l, _)| *l == label) {
                    break true;
                }
                let left = until.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break false;
                }
                reports = HEARD
                    .wait_timeout(reports, left)
                    .unwrap_or_else(|p| p.into_inner())
                    .0;
            };
            // Ended while it started: nothing kept.
            let still = reports
                .watches
                .iter()
                .any(|(l, w)| *l == label && w.tag == tag);
            if heard && still {
                return Ok(tries);
            }
            reports
                .watches
                .retain(|(l, w)| !(*l == label && w.tag == tag));
            drop(reports);
            unload(&plugin);
            ran?;
            if !still {
                return Err("the watch ended as it started".into());
            }
        }
        Err(format!(
            "KWin did not find the window in {TRIES} runs (its title without the token)"
        ))
    }

    /// Loads and runs `script` (in `file`) in KWin and leaves it loaded (unloaded if it did not run);
    /// what failed, if anything.
    fn run_kept(file: &std::path::Path, plugin: &str) -> Result<(), String> {
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        let path = file.to_string_lossy().into_owned();
        let loaded = call(
            &bus,
            "/Scripting",
            "org.kde.kwin.Scripting",
            "loadScript",
            Some(&(path, plugin.to_string()).to_variant()),
        )?;
        let id = loaded
            .child_value(0)
            .get::<i32>()
            .ok_or("loadScript gave no id")?;
        // KWin 6's object for it, else KWin 5's.
        let ran = call(
            &bus,
            &format!("/Scripting/Script{id}"),
            "org.kde.kwin.Script",
            "run",
            None,
        )
        .or_else(|_| call(&bus, &format!("/{id}"), "org.kde.kwin.Script", "run", None));
        if ran.is_err() {
            unload(plugin);
        }
        ran.map(|_| ())
    }

    /// Tests': how many method invocations watched have been finalized.
    #[cfg(test)]
    pub(super) mod finished {
        use std::sync::atomic::{AtomicUsize, Ordering};
        pub static COUNT: AtomicUsize = AtomicUsize::new(0);
        unsafe extern "C" fn gone(
            _: *mut std::ffi::c_void,
            _: *mut gtk::glib::gobject_ffi::GObject,
        ) {
            COUNT.fetch_add(1, Ordering::SeqCst);
        }
        pub fn watch(object: *mut gtk::glib::gobject_ffi::GObject) {
            unsafe {
                gtk::glib::gobject_ffi::g_object_weak_ref(object, Some(gone), std::ptr::null_mut())
            };
        }
    }
}

/// How long KWin is given to apply a move before the window is read back, and how many moves.
#[cfg(target_os = "linux")]
const SETTLE: std::time::Duration = std::time::Duration::from_millis(300);
#[cfg(target_os = "linux")]
const MOVES: u32 = 4;

/// Whether `at` is `place` (within a pixel).
#[cfg(any(target_os = "linux", test))]
fn arrived(at: &Place, place: &Place) -> bool {
    (at.x - place.x).abs() <= 1.0
        && (at.y - place.y).abs() <= 1.0
        && (at.width - place.width).abs() <= 1.0
        && (at.height - place.height).abs() <= 1.0
}

/// Puts window `window` at `place` through KWin, where `wanted` says KWin can: true if KWin was asked
/// (whether the window moved is KWin's), false where it was not (not KDE on Wayland, no bus, a
/// failure: logged). Its title holds a token for the moment it takes.
#[tauri::command]
pub async fn window_place(
    window: tauri::WebviewWindow,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    #[cfg(target_os = "linux")]
    {
        if !here() {
            return false;
        }
        let place = Place {
            x,
            y,
            width,
            height,
        };
        let label = window.label().to_string();
        let done = with_token(&window, move |token| {
            let file = std::env::temp_dir().join(format!("termpaper-kwin-{token}.js"));
            let read_file = std::env::temp_dir().join(format!("termpaper-kwin-read-{token}.js"));
            let plugin = format!("termpaper-place-{token}");
            let read_plugin = format!("termpaper-read-{token}");
            let pid = std::process::id();
            // Moved, then read back once KWin has applied it; moved again while it is not there.
            let mut seen = Vec::new();
            let mut last = Err(String::new());
            for _ in 0..MOVES {
                if let Err(e) = linux::ask(&file, &plugin, &token, |service, run| {
                    script(&token, run, pid, place, service)
                }) {
                    last = Err(e);
                    break;
                }
                std::thread::sleep(SETTLE);
                match linux::ask(&read_file, &read_plugin, &token, |service, run| {
                    read_script(&token, run, pid, service, false)
                }) {
                    Ok((at, _)) => {
                        seen.push(format!(
                            "{:.0},{:.0} {:.0}x{:.0}",
                            at.x, at.y, at.width, at.height
                        ));
                        let there = arrived(&at, &place);
                        last = Ok(at);
                        if there {
                            break;
                        }
                    }
                    Err(e) => {
                        last = Err(e);
                        break;
                    }
                }
            }
            let _ = std::fs::remove_file(&file);
            let _ = std::fs::remove_file(&read_file);
            last.map(|at| (at, seen))
        })
        .await;
        match done {
            Ok((at, seen)) => {
                let there = arrived(&at, &place);
                crate::applog::log(
                    if there {
                        crate::applog::Level::Info
                    } else {
                        crate::applog::Level::Warn
                    },
                    &format!(
                    "kwin: placed window {label} at {x:.0},{y:.0} {width:.0}x{height:.0}: {} (read back after each move: {})",
                    if there { "there" } else { "NOT there" },
                    seen.join("; ")
                ));
                true
            }
            Err(e) => {
                crate::applog::warn(&format!(
                    "kwin: window {label} not placed (KWin's scripting: {e})"
                ));
                false
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, x, y, width, height);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The object KWin reports to answers each call and keeps nothing: every call's method invocation
    /// is finalized (gio's `register_object`, GLib's `..._with_closures`, kept them all). Over a
    /// peer-to-peer connection, so no session bus is needed.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_report_served_keeps_no_call() {
        use gtk::gio;
        use gtk::gio::prelude::*;
        use gtk::glib;
        use std::sync::atomic::Ordering;
        const CALLS: usize = 200;
        let context = glib::MainContext::new();
        let main_loop = glib::MainLoop::new(Some(&context), false);
        let (ready, address) = std::sync::mpsc::channel();
        let looping = main_loop.clone();
        let serving = std::thread::spawn(move || {
            let context = looping.context();
            context
                .with_thread_default(|| {
                    let dir = std::env::temp_dir();
                    let server = gio::DBusServer::new_sync(
                        &format!("unix:tmpdir={}", dir.display()),
                        gio::DBusServerFlags::NONE,
                        &gio::dbus_generate_guid(),
                        None,
                        None::<&gio::Cancellable>,
                    )
                    .expect("a server");
                    // The server's side of each connection, kept: GLib leaves holding it to the handler.
                    let kept = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
                    let keep = kept.clone();
                    server.connect_new_connection(move |_, conn| {
                        keep.borrow_mut().push(conn.clone());
                        let info =
                            gio::DBusNodeInfo::for_xml(linux::GEOMETRY_XML_FOR_TESTS).unwrap();
                        let interface = info.lookup_interface(GEOMETRY_INTERFACE).unwrap();
                        linux::register(conn, GEOMETRY_PATH, &interface, |_| {}).unwrap();
                        true
                    });
                    server.start();
                    ready.send(server.client_address().to_string()).unwrap();
                    looping.run();
                    server.stop();
                })
                .unwrap();
        });
        let address = address.recv().unwrap();
        let client = gio::DBusConnection::for_address_sync(
            &address,
            gio::DBusConnectionFlags::AUTHENTICATION_CLIENT,
            None,
            None::<&gio::Cancellable>,
        )
        .expect("a connection");
        let before = linux::finished::COUNT.load(Ordering::SeqCst);
        for i in 0..CALLS {
            let args = (
                format!("t{i}"),
                "1".to_string(),
                "2".to_string(),
                "3".to_string(),
                "4".to_string(),
            );
            client
                .call_sync(
                    None,
                    GEOMETRY_PATH,
                    GEOMETRY_INTERFACE,
                    "Report",
                    Some(&args.to_variant()),
                    None,
                    gio::DBusCallFlags::NONE,
                    3000,
                    None::<&gio::Cancellable>,
                )
                .expect("an answer");
        }
        // The last answer may still be on its way out of the server's loop.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while linux::finished::COUNT.load(Ordering::SeqCst) - before < CALLS
            && std::time::Instant::now() < until
        {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let _ = client.close_sync(None::<&gio::Cancellable>);
        main_loop.quit();
        serving.join().unwrap();
        assert_eq!(
            linux::finished::COUNT.load(Ordering::SeqCst) - before,
            CALLS
        );
    }

    #[test]
    fn kwin_is_asked_only_on_kde_wayland_with_a_session_bus() {
        let bus = Some("unix:path=/run/user/1000/bus");
        assert!(wanted(Some("wayland-0"), None, Some("KDE"), bus));
        assert!(wanted(
            Some("wayland-0"),
            Some("wayland"),
            Some("ubuntu:KDE"),
            bus
        ));
        assert!(!wanted(None, None, Some("KDE"), bus), "X11");
        assert!(
            !wanted(Some("wayland-0"), Some("x11"), Some("KDE"), bus),
            "GDK on X11"
        );
        assert!(
            !wanted(Some("wayland-0"), None, Some("GNOME"), bus),
            "not KDE"
        );
        assert!(
            !wanted(Some("wayland-0"), None, Some("KDE"), None),
            "no bus"
        );
        assert!(!wanted(Some("wayland-0"), None, Some("KDE"), Some(NO_BUS)));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn the_made_up_bus_is_sessionbus_own() {
        assert_eq!(NO_BUS, crate::sessionbus::NO_BUS_ADDRESS);
    }

    #[test]
    fn a_window_has_arrived_within_a_pixel_of_its_place_and_size() {
        let place = Place {
            x: 546.0,
            y: 255.0,
            width: 760.0,
            height: 480.0,
        };
        assert!(arrived(&place, &place));
        assert!(arrived(&Place { x: 547.0, ..place }, &place));
        // Where KWin had it before the move applied (perfbox, hand check 6): not there.
        assert!(!arrived(
            &Place {
                x: 506.0,
                y: 234.0,
                width: 900.0,
                height: 600.0
            },
            &place
        ));
        assert!(!arrived(
            &Place {
                width: 900.0,
                ..place
            },
            &place
        ));
    }

    #[test]
    fn the_read_script_reports_only_this_process_window_with_the_token() {
        let s = read_script("ab12\"; evil()", 7, 4242, ":1.95\"); x()", false);
        assert!(s.contains("w.pid !== 4242"), "{s}");
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        // Under its run's tag: a late report of another run is never taken for this one.
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12evilr7","#), "{s}");
        assert!(!s.contains("keepAbove"), "{s}");
        assert!(read_script("ab12", 8, 4242, ":1.95", true).contains("w.keepAbove = true;"));
        assert_ne!(report_tag("ab12", 7), report_tag("ab12", 8));
        assert!(
            s.contains(
                "String(frame.x), String(frame.y), String(client.width), String(client.height)"
            ),
            "{s}"
        );
    }

    #[test]
    fn the_script_moves_only_this_process_window_with_the_token_and_reports_it() {
        let s = script(
            "ab12\"; evil()",
            3,
            4242,
            Place {
                x: 10.4,
                y: 20.0,
                width: 800.0,
                height: 600.6,
            },
            ":1.95\"); x()",
        );
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12evilr3","#), "{s}");
        assert!(s.contains("w.pid !== 4242"), "{s}");
        // The token is letters and digits only: nothing breaks out of its string.
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        assert!(
            s.contains("x: 10, y: 20, width: 800 + dw, height: 601 + dh"),
            "{s}"
        );
    }

    #[test]
    fn the_watch_script_reports_this_process_window_now_and_at_each_change() {
        let s = watch_script("ab12\"; evil()", "ab12r9w\")", 4242, ":1.95\"); x()");
        assert!(s.contains("w.pid !== 4242"), "{s}");
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12r9w","#), "{s}");
        // The client area's place (the page's top left), not the frame's.
        assert!(
            s.contains("String(c.x), String(c.y), String(c.width), String(c.height)"),
            "{s}"
        );
        assert!(
            s.contains("w.frameGeometryChanged || w.geometryChanged"),
            "{s}"
        );
        assert!(s.contains("changed.connect(report);\n    report();"), "{s}");
    }

    /// The script as perfbox's KWin is given it, for a check by hand (`--ignored --nocapture`).
    #[test]
    #[ignore]
    fn print_a_script() {
        println!(
            "{}",
            script(
                "nomatchtoken",
                0,
                1,
                Place {
                    x: 0.0,
                    y: 0.0,
                    width: 100.0,
                    height: 100.0
                },
                ":1.1"
            )
        );
    }
}
