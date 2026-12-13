//! Linux: which display backend GTK gives Termpaper's windows. Under WSLg (WSL's own Wayland and X11
//! server) Termpaper is an X11 client (`GDK_BACKEND=x11`): Wayland lets no app place its windows, and
//! WSLg's compositor has no way to ask (KDE's has, `kwin`), so a restored window would land wherever
//! the compositor puts it. Only when its X11 display is really there, though (`x11_usable`): a
//! `DISPLAY` left pointing at an X server on the Windows host that is not running (a `.bashrc`'s
//! `$(ip route ...):0`) kept GTK waiting two minutes, then failing, and tao panicked (hand check 4);
//! there it is Wayland. And should GTK still not start on X11, Wayland is tried before giving up
//! (`start_gtk`). Everywhere else it stays as GTK chooses (Wayland where there is one). A
//! `GDK_BACKEND` the user set is kept. Decided before GTK starts, and logged with the reason.

/// How long a display on another host has to take the connection.
#[cfg(target_os = "linux")]
const TCP_WAIT: std::time::Duration = std::time::Duration::from_millis(1500);

/// What `choose` decided: the backend set (None: GTK's own choice), and why, for the log.
#[derive(Debug, PartialEq)]
pub struct Choice {
    pub set: Option<&'static str>,
    pub why: String,
}

/// The backend for these surroundings: the user's `GDK_BACKEND` (`gdk_backend`) if set; X11 under
/// WSLg (`WSL_DISTRO_NAME`, or WSLg's `/mnt/wslg` folder, with a Wayland display) when its X11 display
/// is usable (`x11`: Ok, or why not); else GTK's own.
pub fn choose(
    gdk_backend: Option<&str>,
    wsl_distro: Option<&str>,
    wslg_folder: bool,
    wayland_display: Option<&str>,
    x11: Result<(), String>,
) -> Choice {
    if gdk_backend.is_some_and(|b| !b.is_empty()) {
        return Choice {
            set: None,
            why: "GDK_BACKEND set by the user: kept".into(),
        };
    }
    let wayland = wayland_display.is_some_and(|d| !d.is_empty());
    let wsl = wsl_distro.is_some_and(|d| !d.is_empty()) || wslg_folder;
    match (wayland, wsl, x11) {
        (true, true, Ok(())) => Choice {
            set: Some("x11"),
            why: "WSLg: X11, where a window can be placed (Wayland lets no app place its own)".into(),
        },
        (true, true, Err(why)) => Choice {
            set: Some("wayland"),
            why: format!("WSLg: Wayland, since X11 is not usable ({why}); restored windows are placed by WSLg"),
        },
        (true, false, _) => Choice {
            set: None,
            why: "Wayland (KDE's KWin places restored windows)".into(),
        },
        (false, _, _) => Choice {
            set: None,
            why: "X11 (no Wayland display)".into(),
        },
    }
}

/// Where an X11 `DISPLAY` is: a local display's socket (`:0`, `unix:0`, `:1.0`), or a host and its
/// TCP port (`172.23.0.1:0` is port 6000). Err with why for none or one not understood.
#[derive(Debug, PartialEq)]
pub enum X11At {
    Socket(std::path::PathBuf),
    Tcp(String, u16),
}

pub fn x11_at(display: Option<&str>) -> Result<X11At, String> {
    let display = display
        .filter(|d| !d.is_empty())
        .ok_or_else(|| "DISPLAY not set".to_string())?;
    let (host, rest) = display
        .rsplit_once(':')
        .ok_or_else(|| format!("DISPLAY={display} not understood"))?;
    let number: u16 = rest
        .split('.')
        .next()
        .and_then(|n| n.parse().ok())
        .ok_or_else(|| format!("DISPLAY={display} not understood"))?;
    match host {
        "" | "unix" => Ok(X11At::Socket(format!("/tmp/.X11-unix/X{number}").into())),
        // launchd's and others' own socket path.
        h if h.starts_with('/') => Ok(X11At::Socket(h.into())),
        // A display number past the port range is not one (and 6000 + it would overflow).
        h => 6000u16
            .checked_add(number)
            .map(|port| X11At::Tcp(h.to_string(), port))
            .ok_or_else(|| format!("DISPLAY={display} not understood")),
    }
}

/// Whether the X11 display `DISPLAY` names is there to take a connection: its socket a socket, or its
/// host's port taking one within TCP_WAIT. Err with why not.
#[cfg(target_os = "linux")]
fn x11_usable(display: Option<&str>) -> Result<(), String> {
    use std::os::unix::fs::FileTypeExt;
    let shown = display.unwrap_or("");
    match x11_at(display)? {
        X11At::Socket(path) => {
            if std::fs::metadata(&path).is_ok_and(|m| m.file_type().is_socket()) {
                Ok(())
            } else {
                Err(format!("DISPLAY={shown}: no socket {}", path.display()))
            }
        }
        X11At::Tcp(host, port) => {
            use std::net::ToSocketAddrs;
            let addrs = (host.as_str(), port)
                .to_socket_addrs()
                .map_err(|e| format!("DISPLAY={shown}: {host} not found ({e})"))?;
            for addr in addrs {
                if std::net::TcpStream::connect_timeout(&addr, TCP_WAIT).is_ok() {
                    return Ok(());
                }
            }
            Err(format!(
                "DISPLAY={shown}: nothing answers on {host}:{port} within {} ms",
                TCP_WAIT.as_millis()
            ))
        }
    }
}

/// Applies `choose` for this process, before GTK starts and before any other thread: the variable
/// set (also kept from the panes: programs there see the system as it is), for `keep_from_panes`.
/// Xlib is made safe for threads first (`xlib_threads`).
#[cfg(target_os = "linux")]
pub fn prepare() -> Vec<String> {
    xlib_threads();
    let var = |k: &str| std::env::var(k).ok();
    let display = var("DISPLAY");
    let (gdk, distro, wayland) = (
        var("GDK_BACKEND"),
        var("WSL_DISTRO_NAME"),
        var("WAYLAND_DISPLAY"),
    );
    let wslg = std::path::Path::new("/mnt/wslg").is_dir();
    // X11 is tried (a socket, or a TCP connection that can take 1.5 s on a dead host) only where `choose`
    // looks at it: under WSLg, with Wayland, and no GDK_BACKEND of the user's.
    let asked = gdk.as_deref().is_none_or(str::is_empty)
        && wayland.as_deref().is_some_and(|d| !d.is_empty())
        && (distro.as_deref().is_some_and(|d| !d.is_empty()) || wslg);
    let x11 = if asked {
        x11_usable(display.as_deref())
    } else {
        Err("not tried".into())
    };
    let choice = choose(
        gdk.as_deref(),
        distro.as_deref(),
        wslg,
        wayland.as_deref(),
        x11,
    );
    crate::applog::info(&format!(
        "display backend: {} ({})",
        choice.set.unwrap_or("GTK's choice"),
        choice.why
    ));
    let mut set = match choice.set {
        Some(backend) => {
            std::env::set_var("GDK_BACKEND", backend);
            vec!["GDK_BACKEND".to_string()]
        }
        None => Vec::new(),
    };
    // Under WSLg, WebKit's pages reach its UI process through shared memory, not DMA-BUF: on WSLg's GL
    // (Mesa over D3D12, an NVIDIA GPU) the DMA-BUF renderer's buffers shared between the processes hung
    // the GPU (Windows: "nvlddmkm stopped responding", event 4101, after event 153s), every WSL window's
    // pages then lost their device ("D3D12: Removing Device.") and ended: once in 20 minutes of the soak
    // on average (7 in 142 minutes), none in 106 with this. The pages still draw with the GPU. The user's
    // own setting stands.
    if wsl() && var(NO_DMABUF).is_none() {
        std::env::set_var(NO_DMABUF, "1");
        crate::applog::info("WebKit: the DMA-BUF renderer off under WSLg");
        set.push(NO_DMABUF.to_string());
    }
    // Two glibc malloc arenas for Termpaper and the processes it starts (WebKit's web and network
    // processes; kept from the panes), not one a thread up to 8 a core: on WSL a web process had 24 to 41,
    // and what glibc held in them grew from 82-103 MB to 162-164 MB in 111 minutes of the soak while what
    // was in use stayed at 37 to 76 MB (malloc_info through gdb): 90 to 120 MB of it free. WebKit's own
    // allocator takes most of a page's memory; glibc's is Mesa's, GLib's and the fonts'. The user's own
    // setting stands.
    if var(ARENAS).is_none() {
        std::env::set_var(ARENAS, "2");
        set.push(ARENAS.to_string());
        // And this process's own (glibc read the variable as it started): GTK's and GLib's threads.
        #[cfg(target_env = "gnu")]
        // SAFETY: mallopt takes plain integers; called before any other thread is started.
        unsafe {
            libc::mallopt(libc::M_ARENA_MAX, 2);
        }
    }
    // (Not GStreamer's GL sink turned off under WSLg, as f57a0ad did: without it WebKit's video sink
    // waits on the main thread for each frame while the main thread waits on the pipeline's lock, and a
    // window's page hung for good, three times in the soaks of 2026-11-13; hang-stacks.txt of 02:54Z.)
    set
}

/// Running under WSL (its distribution named, or WSLg's folder there), where WSLg draws the windows.
#[cfg(target_os = "linux")]
fn wsl() -> bool {
    std::env::var("WSL_DISTRO_NAME").is_ok_and(|d| !d.is_empty())
        || std::path::Path::new("/mnt/wslg").is_dir()
}

/// Whether WebKit shows a frame only once the next is drawn: under WSLg with its DMA-BUF renderer off (as
/// `prepare` turns it, or the user did), on the shared-memory path. The page then follows each terminal's
/// drawing with one more frame (src/late-frames.ts).
#[cfg(target_os = "linux")]
pub fn late_frames() -> bool {
    wsl() && std::env::var(NO_DMABUF).is_ok_and(|v| !v.is_empty() && v != "0")
}

/// glibc's limit on its malloc arenas.
#[cfg(target_os = "linux")]
const ARENAS: &str = "MALLOC_ARENA_MAX";

/// WebKitGTK's switch for its DMA-BUF renderer (its pages' frames shared with the UI process).
#[cfg(target_os = "linux")]
const NO_DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// WebKit's memory-pressure settings for Termpaper's web processes (through the vendored wry's patch 1,
/// vendor/wry/PATCHES.md): a web process whose footprint is over `conservative` of `limit` lets go of its
/// caches, and over `strict` collects its JS heap, drops its compiled code and returns malloc's free memory
/// to the system (malloc_trim), checked every `poll` seconds while it stays over (WTF's
/// MemoryPressureHandler); none is ever killed. WebKit's own defaults (3 GB, 0.33 and 0.5, 30 s) wait until
/// a process is past 1 GB. In the soaks a window's page grew 100 to 130 MB an hour after its stills, most
/// of it free memory glibc and libpas held (reference/designs/soak-test.md, the native heap hunt): a
/// window idles at 120 to 250 MB, so caches go past 256 MB and the rest past 384.
/// `TERMPAPER_WEBKIT_MEMORY_PRESSURE`: `off` for WebKit's defaults, or `<limit MB>,<conservative>,<strict>,<poll s>`.
#[cfg(any(target_os = "linux", test))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MemoryPressure {
    pub limit_mb: u32,
    pub conservative: f64,
    pub strict: f64,
    pub poll_seconds: f64,
}

#[cfg(any(target_os = "linux", test))]
pub const MEMORY_PRESSURE: MemoryPressure = MemoryPressure {
    limit_mb: 1024,
    conservative: 0.25,
    strict: 0.375,
    poll_seconds: 10.0,
};

/// The settings from `TERMPAPER_WEBKIT_MEMORY_PRESSURE` (None: off), Termpaper's when it is unset, and Err
/// with why for a value that is neither.
#[cfg(any(target_os = "linux", test))]
pub fn memory_pressure(value: Option<&str>) -> Result<Option<MemoryPressure>, String> {
    let Some(value) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(Some(MEMORY_PRESSURE));
    };
    if value.eq_ignore_ascii_case("off") {
        return Ok(None);
    }
    let parts: Vec<&str> = value.split(',').map(str::trim).collect();
    let bad = || {
        format!("{value:?}: off, or <limit MB>,<conservative>,<strict>,<poll s> (as 1024,0.25,0.375,10)")
    };
    let [limit, conservative, strict, poll] = parts[..] else {
        return Err(bad());
    };
    let p = MemoryPressure {
        limit_mb: limit.parse().map_err(|_| bad())?,
        conservative: conservative.parse().map_err(|_| bad())?,
        strict: strict.parse().map_err(|_| bad())?,
        poll_seconds: poll.parse().map_err(|_| bad())?,
    };
    // WebKit's own bounds: thresholds in (0, 1), conservative under strict, a limit and a poll (a finite
    // one, a day at most).
    let fraction = |f: f64| f > 0.0 && f < 1.0;
    if p.limit_mb == 0
        || !fraction(p.conservative)
        || !fraction(p.strict)
        || p.conservative >= p.strict
        || !p.poll_seconds.is_finite()
        || p.poll_seconds <= 0.0
        || p.poll_seconds > 86_400.0
    {
        return Err(bad());
    }
    Ok(Some(p))
}

/// Gives wry WebKit's memory-pressure settings for the web contexts it makes, before any webview is made.
#[cfg(target_os = "linux")]
pub fn set_memory_pressure() {
    let value = std::env::var("TERMPAPER_WEBKIT_MEMORY_PRESSURE").ok();
    let chosen = match memory_pressure(value.as_deref()) {
        Ok(p) => p,
        Err(why) => {
            crate::applog::warn(&format!("TERMPAPER_WEBKIT_MEMORY_PRESSURE ignored: {why}"));
            Some(MEMORY_PRESSURE)
        }
    };
    crate::applog::info(&match chosen {
        Some(p) => format!(
            "WebKit memory pressure: {} MB, caches let go over {:.0} MB, all over {:.0} MB, every {} s",
            p.limit_mb,
            p.limit_mb as f64 * p.conservative,
            p.limit_mb as f64 * p.strict,
            p.poll_seconds
        ),
        None => "WebKit memory pressure: WebKit's defaults".to_string(),
    });
    wry::set_web_process_memory_pressure(chosen.map(|p| wry::MemoryPressure {
        memory_limit_mb: p.limit_mb,
        conservative_threshold: p.conservative,
        strict_threshold: p.strict,
        kill_threshold: 0.0,
        poll_interval_seconds: p.poll_seconds,
    }));
}

/// The windows' app id where it is not the program's name (GTK's default, which the packages' desktop
/// entry is named after: `termpaper.desktop`): in the Flatpak, its ID, which its entry is named after
/// (`<ID>.desktop`). Wayland desktops take a window's entry, and its icon, by its app id: KWin matched
/// the Flatpak's windows to the program's name, found no entry, and drew its stand-in icon. Set as
/// GTK's program name before GTK starts (the Wayland app id, and X11's WM_CLASS, which the entry's
/// `StartupWMClass` names).
#[cfg(any(target_os = "linux", test))]
pub fn app_id(flatpak_id: Option<&str>) -> Option<&str> {
    flatpak_id.filter(|id| !id.is_empty())
}

/// GTK started here, on the main thread, before tao's event loop asks for it (where a failure is a
/// panic; a GTK started here is the one tao gets). When X11 was chosen (`prepare`) and GTK cannot start
/// on it, Wayland is tried, and the log says so. Err with why when GTK starts on nothing, for the
/// caller to say instead of a panic.
#[cfg(target_os = "linux")]
pub fn start_gtk() -> Result<(), String> {
    if let Some(id) = app_id(std::env::var("FLATPAK_ID").ok().as_deref()) {
        gtk::glib::set_prgname(Some(id));
    }
    let Err(e) = gtk::init() else {
        return Ok(());
    };
    let backend = std::env::var("GDK_BACKEND").unwrap_or_default();
    let wayland = std::env::var("WAYLAND_DISPLAY").is_ok_and(|d| !d.is_empty());
    if backend != "x11" || !wayland {
        return Err(format!("GTK could not start ({e})"));
    }
    std::env::set_var("GDK_BACKEND", "wayland");
    match gtk::init() {
        Ok(()) => {
            crate::applog::warn(&format!(
                "display backend: wayland (GTK did not start on X11: {e})"
            ));
            Ok(())
        }
        Err(again) => Err(format!(
            "GTK could start on neither X11 ({e}) nor Wayland ({again})"
        )),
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
            // SAFETY: libX11's XInitThreads, called before any other thread or Xlib call, as it requires.
            let on = unsafe { (xlib.XInitThreads)() } != 0;
            crate::applog::log(
                if on {
                    crate::applog::Level::Info
                } else {
                    crate::applog::Level::Warn
                },
                &format!(
                    "Xlib: {}",
                    if on {
                        "safe for threads (XInitThreads)"
                    } else {
                        "XInitThreads failed"
                    }
                ),
            );
        }
        Err(e) => crate::applog::info(&format!(
            "Xlib: not here ({e}); no X11 to make safe for threads"
        )),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_flatpak_s_windows_have_its_id_for_their_app_id() {
        assert_eq!(
            super::app_id(Some("io.github.hanoixan.Termpaper")),
            Some("io.github.hanoixan.Termpaper")
        );
        // Elsewhere GTK's own: the program's name.
        assert_eq!(super::app_id(None), None);
        assert_eq!(super::app_id(Some("")), None);
    }

    use super::*;

    #[test]
    fn memory_pressure_is_termpapers_unless_set_off_or_to_four_values() {
        assert_eq!(memory_pressure(None), Ok(Some(MEMORY_PRESSURE)));
        assert_eq!(memory_pressure(Some(" ")), Ok(Some(MEMORY_PRESSURE)));
        assert_eq!(memory_pressure(Some("OFF")), Ok(None));
        assert_eq!(
            memory_pressure(Some("2048, 0.3,0.5 ,30")),
            Ok(Some(MemoryPressure {
                limit_mb: 2048,
                conservative: 0.3,
                strict: 0.5,
                poll_seconds: 30.0
            }))
        );
        for bad in [
            "1024",
            "1024,0.5,0.4,10",
            "0,0.2,0.4,10",
            "1024,0.2,1,10",
            "1024,0.2,0.4,inf",
            "1024,0.2,0.4,1e300",
            "1024,0.2,0.4,0",
            "a,b,c,d",
            "1,0.1,0.2,NaN",
        ] {
            assert!(memory_pressure(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn x11_under_wslg_only_and_never_over_the_users_choice() {
        let ok = || Ok(());
        assert_eq!(
            choose(None, Some("Ubuntu-22.04"), true, Some("wayland-0"), ok()).set,
            Some("x11")
        );
        assert_eq!(
            choose(None, None, true, Some("wayland-0"), ok()).set,
            Some("x11")
        );
        assert_eq!(
            choose(None, Some("Ubuntu-22.04"), false, Some("wayland-0"), ok()).set,
            Some("x11")
        );
        // KDE or GNOME on Wayland, and X11 anywhere: GTK's own.
        assert_eq!(choose(None, None, false, Some("wayland-0"), ok()).set, None);
        assert_eq!(choose(None, Some("Ubuntu"), true, None, ok()).set, None);
        // The user's.
        assert_eq!(
            choose(
                Some("wayland"),
                Some("Ubuntu"),
                true,
                Some("wayland-0"),
                ok()
            )
            .set,
            None
        );
    }

    #[test]
    fn wslg_without_a_usable_x11_display_is_wayland_and_says_why() {
        let c = choose(
            None,
            Some("Ubuntu"),
            true,
            Some("wayland-0"),
            Err("DISPLAY=172.23.0.1:0: nothing answers on 172.23.0.1:6000 within 1500 ms".into()),
        );
        assert_eq!(c.set, Some("wayland"));
        assert!(c.why.contains("172.23.0.1:6000"), "{}", c.why);
    }

    #[test]
    fn a_display_is_a_local_socket_or_a_hosts_port() {
        let socket = |p: &str| Ok(X11At::Socket(p.into()));
        assert_eq!(x11_at(Some(":0")), socket("/tmp/.X11-unix/X0"));
        assert_eq!(x11_at(Some(":1.0")), socket("/tmp/.X11-unix/X1"));
        assert_eq!(x11_at(Some("unix:2")), socket("/tmp/.X11-unix/X2"));
        assert_eq!(
            x11_at(Some("/private/tmp/com.apple.launchd.x/org.xquartz:0")),
            socket("/private/tmp/com.apple.launchd.x/org.xquartz")
        );
        assert_eq!(
            x11_at(Some("172.23.0.1:0")),
            Ok(X11At::Tcp("172.23.0.1".into(), 6000))
        );
        assert_eq!(
            x11_at(Some("localhost:10.0")),
            Ok(X11At::Tcp("localhost".into(), 6010))
        );
        assert!(x11_at(None).is_err());
        assert!(x11_at(Some("")).is_err());
        assert!(x11_at(Some("nonsense")).is_err());
        // Past the TCP port range: not a display, not an overflow.
        assert!(x11_at(Some("host:60000")).is_err());
        assert_eq!(
            x11_at(Some("host:59535")),
            Ok(X11At::Tcp("host".into(), 65535))
        );
    }
}
