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
//! (`SETTLE`), and moved again while it is not where asked (`window_place`), each read logged.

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

/// The KWin script that moves the window of process `pid` whose title has `token` to `place`: its
/// frame at the saved position, its client area the saved size (the frame's decoration added); then
/// reports where it put it, as `read_script` does, to `service`.
/// KWin 6's `workspace.windowList()`, else KWin 5's `clientList()`.
#[cfg(any(target_os = "linux", test))]
pub fn script(token: &str, pid: u32, place: Place, service: &str) -> String {
    let token = token.replace(|c: char| !c.is_ascii_alphanumeric(), "");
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
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{token}",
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
/// `Report` (`GEOMETRY_PATH`), with the token first.
#[cfg(any(target_os = "linux", test))]
pub fn read_script(token: &str, pid: u32, service: &str) -> String {
    let token = token.replace(|c: char| !c.is_ascii_alphanumeric(), "");
    let service = clean_service(service);
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    const frame = w.frameGeometry;
    const client = w.clientGeometry || frame;
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{token}",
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

/// Runs `job` with `token` in `window`'s title, by which a script finds it, and gives the title back.
#[cfg(target_os = "linux")]
async fn with_token<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    job: impl FnOnce(String) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let title = window.title().unwrap_or_else(|_| "Termpaper".into());
    let _ = window.set_title(&format!("{title} {token}"));
    let done = tauri::async_runtime::spawn_blocking(move || job(token))
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    let _ = window.set_title(&title);
    done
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
        let place = linux::ask(&file, &plugin, &token, |service| {
            read_script(&token, pid, service)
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

    /// The places KWin's read scripts reported, by token, and a wake for whoever waits on one.
    static REPORTS: std::sync::Mutex<Vec<(String, super::Place)>> =
        std::sync::Mutex::new(Vec::new());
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
                                    crate::session::lock(&REPORTS).push((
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

    /// Runs the script `text` makes for this connection's name (a read or a move, which reports the
    /// window with `token` to `GEOMETRY_PATH`), in `file`, again until KWin reports: the place reported
    /// and the runs it took.
    pub fn ask(
        file: &std::path::Path,
        plugin: &str,
        token: &str,
        text: impl Fn(&str) -> String,
    ) -> Result<(super::Place, u32), String> {
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        serve(&bus)?;
        let service = bus.unique_name().ok_or("no name on the session bus")?;
        std::fs::write(file, text(&service)).map_err(|e| e.to_string())?;
        for tries in 1..=TRIES {
            run(file, plugin)?;
            // callDBus is KWin's own message, sent as the script runs: a moment to arrive.
            let mut reports = crate::session::lock(&REPORTS);
            let until = std::time::Instant::now() + REPORT_WAIT;
            loop {
                if let Some(i) = reports.iter().position(|(t, _)| t == token) {
                    return Ok((reports.remove(i).1, tries));
                }
                let left = until.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break;
                }
                reports = HEARD
                    .wait_timeout(reports, left)
                    .unwrap_or_else(|p| p.into_inner())
                    .0;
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
                if let Err(e) = linux::ask(&file, &plugin, &token, |service| {
                    script(&token, pid, place, service)
                }) {
                    last = Err(e);
                    break;
                }
                std::thread::sleep(SETTLE);
                match linux::ask(&read_file, &read_plugin, &token, |service| {
                    read_script(&token, pid, service)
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
        let s = read_script("ab12\"; evil()", 4242, ":1.95\"); x()");
        assert!(s.contains("w.pid !== 4242"), "{s}");
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12evil","#), "{s}");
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
            4242,
            Place {
                x: 10.4,
                y: 20.0,
                width: 800.0,
                height: 600.6,
            },
            ":1.95\"); x()",
        );
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12evil","#), "{s}");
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
