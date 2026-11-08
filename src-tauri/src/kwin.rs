//! Linux, KDE Plasma on Wayland: a restored window back where it was saved. Wayland lets no app
//! place its own windows (tao's `set_position` does nothing there), so Termpaper asks KWin to: it
//! loads a small KWin script over the session bus (org.kde.KWin /Scripting `loadScript`, then the
//! script's `run`), which moves the one window that is Termpaper's own (KWin's `pid` for it is this
//! process) and has this window's token in its title for the moment it takes, to the saved place
//! and size. Nothing is done without Wayland, without KDE, or without a session bus (the no-bus rule:
//! `sessionbus`); a call that fails is logged and given up. On X11 tao places the window itself.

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
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The KWin script that moves the window of process `pid` whose title has `token` to `place`: its
/// frame at the saved position, its client area the saved size (the frame's decoration added).
/// KWin 6's `workspace.windowList()`, else KWin 5's `clientList()`.
#[cfg(any(target_os = "linux", test))]
pub fn script(token: &str, pid: u32, place: Place) -> String {
    let token = token.replace(|c: char| !c.is_ascii_alphanumeric(), "");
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
    print("termpaper: moved " + w.caption);
  }}
}})();
"#,
        x = place.x.round(),
        y = place.y.round(),
        width = place.width.round(),
        height = place.height.round(),
    )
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
        let var = |k: &str| std::env::var(k).ok();
        if !wanted(
            var("WAYLAND_DISPLAY").as_deref(),
            var("GDK_BACKEND").as_deref(),
            var("XDG_CURRENT_DESKTOP").as_deref(),
            var("DBUS_SESSION_BUS_ADDRESS").as_deref(),
        ) {
            return false;
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        let title = window.title().unwrap_or_else(|_| "Termpaper".into());
        let _ = window.set_title(&format!("{title} {token}"));
        let place = Place {
            x,
            y,
            width,
            height,
        };
        let file = std::env::temp_dir().join(format!("termpaper-kwin-{token}.js"));
        let text = script(&token, std::process::id(), place);
        let plugin = format!("termpaper-place-{token}");
        let done = tauri::async_runtime::spawn_blocking(move || {
            std::fs::write(&file, text).map_err(|e| e.to_string())?;
            let ran = linux::run(&file, &plugin);
            let _ = std::fs::remove_file(&file);
            ran
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        let _ = window.set_title(&title);
        match done {
            Ok(()) => {
                crate::applog::log(&format!(
                    "kwin: asked to place window {} at {x:.0},{y:.0} {width:.0}x{height:.0}",
                    window.label()
                ));
                true
            }
            Err(e) => {
                crate::applog::log(&format!(
                    "kwin: window {} not placed (KWin's scripting: {e})",
                    window.label()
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
    fn the_script_moves_only_this_process_window_with_the_token() {
        let s = script(
            "ab12\"; evil()",
            4242,
            Place {
                x: 10.4,
                y: 20.0,
                width: 800.0,
                height: 600.6,
            },
        );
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
                }
            )
        );
    }
}
