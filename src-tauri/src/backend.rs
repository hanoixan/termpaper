//! Linux: which display backend GTK gives Termpaper's windows. Under WSLg (WSL's own Wayland and X11
//! server) Termpaper is an X11 client (`GDK_BACKEND=x11`): Wayland lets no app place its windows, and
//! WSLg's compositor has no way to ask (KDE's has, `kwin`), so a restored window would land wherever
//! the compositor puts it. Everywhere else it stays as GTK chooses (Wayland where there is one). A
//! `GDK_BACKEND` the user set is kept. Decided before GTK starts, and logged.

/// What `choose` decided: the backend set (None: GTK's own choice), and why, for the log.
#[derive(Debug, PartialEq)]
pub struct Choice {
    pub set: Option<&'static str>,
    pub why: &'static str,
}

/// The backend for these surroundings: the user's `GDK_BACKEND` (`gdk_backend`) if set; X11 under
/// WSLg (`WSL_DISTRO_NAME`, or WSLg's `/mnt/wslg` folder, with a Wayland display); else GTK's own.
pub fn choose(
    gdk_backend: Option<&str>,
    wsl_distro: Option<&str>,
    wslg_folder: bool,
    wayland_display: Option<&str>,
) -> Choice {
    if gdk_backend.is_some_and(|b| !b.is_empty()) {
        return Choice {
            set: None,
            why: "GDK_BACKEND set by the user: kept",
        };
    }
    let wayland = wayland_display.is_some_and(|d| !d.is_empty());
    let wsl = wsl_distro.is_some_and(|d| !d.is_empty()) || wslg_folder;
    match (wayland, wsl) {
        (true, true) => Choice {
            set: Some("x11"),
            why: "WSLg: X11, where a window can be placed (Wayland lets no app place its own)",
        },
        (true, false) => Choice {
            set: None,
            why: "Wayland (KDE's KWin places restored windows)",
        },
        (false, _) => Choice {
            set: None,
            why: "X11 (no Wayland display)",
        },
    }
}

/// Applies `choose` for this process, before GTK starts and before any other thread: the variable
/// set (also kept from the panes: programs there see the system as it is), for `keep_from_panes`.
/// Xlib is made safe for threads first (`xlib_threads`).
#[cfg(target_os = "linux")]
pub fn prepare() -> Vec<String> {
    xlib_threads();
    let var = |k: &str| std::env::var(k).ok();
    let choice = choose(
        var("GDK_BACKEND").as_deref(),
        var("WSL_DISTRO_NAME").as_deref(),
        std::path::Path::new("/mnt/wslg").is_dir(),
        var("WAYLAND_DISPLAY").as_deref(),
    );
    crate::applog::log(&format!(
        "display backend: {} ({})",
        choice.set.unwrap_or("GTK's choice"),
        choice.why
    ));
    match choice.set {
        Some(backend) => {
            std::env::set_var("GDK_BACKEND", backend);
            vec!["GDK_BACKEND".to_string()]
        }
        None => Vec::new(),
    }
}

/// Xlib made safe for threads (`XInitThreads`), before anything uses it. On X11 GDK's display connection
/// is used from more than GTK's thread: WebKitGTK's rendering (and the GL driver under it, WSLg's
/// d3d12 among them) uses it from its own. Without this, two threads' requests can cross and Xlib
/// aborts ("[xcb] Unknown sequence number while processing queue ... XInitThreads has not been
/// called"), ending Termpaper with nothing in its log. Harmless where no X11 is used. libX11 is
/// opened, not linked: a system without it skips this (and has no X11 to protect).
#[cfg(target_os = "linux")]
fn xlib_threads() {
    match x11_dl::xlib::Xlib::open() {
        Ok(xlib) => {
            let on = unsafe { (xlib.XInitThreads)() } != 0;
            crate::applog::log(&format!(
                "Xlib: {}",
                if on {
                    "safe for threads (XInitThreads)"
                } else {
                    "XInitThreads failed"
                }
            ));
        }
        Err(e) => crate::applog::log(&format!(
            "Xlib: not here ({e}); no X11 to make safe for threads"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn x11_under_wslg_only_and_never_over_the_users_choice() {
        assert_eq!(
            choose(None, Some("Ubuntu-22.04"), true, Some("wayland-0")).set,
            Some("x11")
        );
        assert_eq!(choose(None, None, true, Some("wayland-0")).set, Some("x11"));
        assert_eq!(
            choose(None, Some("Ubuntu-22.04"), false, Some("wayland-0")).set,
            Some("x11")
        );
        // KDE or GNOME on Wayland, and X11 anywhere: GTK's own.
        assert_eq!(choose(None, None, false, Some("wayland-0")).set, None);
        assert_eq!(choose(None, Some("Ubuntu"), true, None).set, None);
        // The user's.
        assert_eq!(
            choose(Some("wayland"), Some("Ubuntu"), true, Some("wayland-0")).set,
            None
        );
    }
}
