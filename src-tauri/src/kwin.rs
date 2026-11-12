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
            crate::applog::log(&format!("kwin: window {label}'s place not read ({e})"));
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
        crate::applog::log(&match kept {
            Ok(_) => format!("kwin: window {label} kept above the others (an unfocused run)"),
            Err(e) => format!("kwin: window {label} not kept above the others ({e})"),
        });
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
    #[derive(Default)]
    struct Reports {
        waiting: Vec<String>,
        heard: Vec<(String, super::Place)>,
    }
    static REPORTS: std::sync::Mutex<Reports> = std::sync::Mutex::new(Reports {
        waiting: Vec::new(),
        heard: Vec::new(),
    });
    /// The runs' numbers (`report_tag`), across every window.
    static RUNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static HEARD: std::sync::Condvar = std::sync::Condvar::new();
    /// The object KWin reports to, served once on the session bus connection.
    static SERVED: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();

    const GEOMETRY_XML: &str = r#"<node><interface name="org.termpaper.Geometry"><method name="Report"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/></method></interface></node>"#;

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
                bus.register_object(
                    super::GEOMETRY_PATH,
                    &interface,
                    |_, _, _, _, method, params, invocation| {
                        if method == "Report" {
                            if let Some((token, x, y, w, h)) =
                                params.get::<(String, String, String, String, String)>()
                            {
                                let n = |s: &str| s.parse::<f64>().ok();
                                if let (Some(x), Some(y), Some(width), Some(height)) =
                                    (n(&x), n(&y), n(&w), n(&h))
                                {
                                    let mut reports = crate::session::lock(&REPORTS);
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
                        }
                        invocation.return_value(None);
                    },
                    |_, _, _, _, _| ().to_variant(),
                    |_, _, _, _, _, _| false,
                )
                .map(|_| ())
                .map_err(|e| e.to_string())
            })
            .clone()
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
        // Its work is done as run returns; unloaded whatever happened.
        let _ = call(
            &bus,
            "/Scripting",
            "org.kde.kwin.Scripting",
            "unloadScript",
            Some(&(plugin.to_string(),).to_variant()),
        );
        ran.map(|_| ())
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
                crate::applog::log(&format!(
                    "kwin: placed window {label} at {x:.0},{y:.0} {width:.0}x{height:.0}: {} (read back after each move: {})",
                    if arrived(&at, &place) { "there" } else { "NOT there" },
                    seen.join("; ")
                ));
                true
            }
            Err(e) => {
                crate::applog::log(&format!(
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
