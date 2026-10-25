//! Linux: Termpaper needs no D-Bus session bus. GTK (through tao's `gtk::Application`) asks GLib
//! for one at start, and with none GLib falls back to autolaunching one (`dbus-launch
//! --autolaunch`), which can hang for good (WSL without systemd, started from a terminal). So when
//! there is no session bus, before GTK starts, Termpaper names one that fails at once
//! (`NO_BUS_ADDRESS`), and turns accessibility's own bus off (`NO_AT_BRIDGE`, unless set). With a
//! session bus, nothing changes.
//!
//! The panes' shells never get what Termpaper made up here (`termenv::keep_from_panes`): programs
//! in panes see the system as it is.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// A session bus address that fails at once, everywhere: a socket under `/dev/null`, which is not
/// a folder (ENOTDIR), so nothing can ever listen there. (GLib 2.72 has no `disabled:` transport:
/// it refuses that address too, but as an unknown one.)
pub const NO_BUS_ADDRESS: &str = "unix:path=/dev/null/termpaper-no-session-bus";

/// Where a session bus would be, by what the environment says.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Environment<'a> {
    /// `DBUS_SESSION_BUS_ADDRESS`.
    pub address: Option<&'a OsStr>,
    /// `XDG_RUNTIME_DIR`.
    pub runtime_dir: Option<&'a OsStr>,
    /// `NO_AT_BRIDGE`.
    pub at_bridge: Option<&'a OsStr>,
    /// The user's id: systemd's runtime folder is `/run/user/<uid>`.
    pub uid: u32,
}

/// The sockets a session bus listens on when no address names it: `$XDG_RUNTIME_DIR/bus` (where
/// GLib and libdbus look) and systemd's `/run/user/<uid>/bus`.
pub fn bus_sockets(env: &Environment) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(dir) = env.runtime_dir.map(Path::new).filter(|d| d.is_absolute()) {
        out.push(dir.join("bus"));
    }
    let systemd = PathBuf::from(format!("/run/user/{}/bus", env.uid));
    if !out.contains(&systemd) {
        out.push(systemd);
    }
    out
}

/// Whether there is a session bus: an address is set (even one that turns out not to work, which
/// fails at once rather than autolaunching), or a bus socket exists (`is_socket`).
pub fn has_bus(env: &Environment, is_socket: impl Fn(&Path) -> bool) -> bool {
    env.address.is_some() || bus_sockets(env).iter().any(|p| is_socket(p))
}

/// The variables to set before GTK starts: none with a session bus; else the address that fails at
/// once, and `NO_AT_BRIDGE=1` unless the user set it.
pub fn no_bus_variables(
    env: &Environment,
    is_socket: impl Fn(&Path) -> bool,
) -> Vec<(&'static str, &'static str)> {
    if has_bus(env, is_socket) {
        return Vec::new();
    }
    let mut set = vec![("DBUS_SESSION_BUS_ADDRESS", NO_BUS_ADDRESS)];
    if env.at_bridge.is_none() {
        set.push(("NO_AT_BRIDGE", "1"));
    }
    set
}

/// Whether `path` is a socket (followed if a link).
pub fn is_socket(path: &Path) -> bool {
    use std::os::unix::fs::FileTypeExt;
    std::fs::metadata(path).is_ok_and(|m| m.file_type().is_socket())
}

/// Sets `no_bus_variables` for this process, before GTK starts and before any other thread
/// does, and keeps them from the panes; what it set, for the log.
#[cfg(target_os = "linux")]
pub fn prepare() -> Vec<(&'static str, &'static str)> {
    let (address, runtime_dir, at_bridge) = (
        std::env::var_os("DBUS_SESSION_BUS_ADDRESS"),
        std::env::var_os("XDG_RUNTIME_DIR"),
        std::env::var_os("NO_AT_BRIDGE"),
    );
    let env = Environment {
        address: address.as_deref(),
        runtime_dir: runtime_dir.as_deref(),
        at_bridge: at_bridge.as_deref(),
        uid: unsafe { libc::geteuid() },
    };
    let set = no_bus_variables(&env, is_socket);
    for (name, value) in &set {
        std::env::set_var(name, value);
    }
    crate::spawn::termenv::keep_from_panes(set.iter().map(|(k, _)| k.to_string()).collect());
    set
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env<'a>(address: Option<&'a str>, runtime: Option<&'a str>) -> Environment<'a> {
        Environment {
            address: address.map(OsStr::new),
            runtime_dir: runtime.map(OsStr::new),
            at_bridge: None,
            uid: 1000,
        }
    }

    const NO_SOCKETS: fn(&Path) -> bool = |_| false;

    #[test]
    fn a_set_address_is_a_bus_and_nothing_changes() {
        let e = env(Some("unix:path=/run/user/1000/bus"), None);
        assert!(has_bus(&e, NO_SOCKETS));
        assert!(no_bus_variables(&e, NO_SOCKETS).is_empty());
        // Set but empty: GLib fails at once on it, never autolaunching.
        assert!(no_bus_variables(&env(Some(""), None), NO_SOCKETS).is_empty());
    }

    #[test]
    fn a_socket_in_the_runtime_folder_or_systemds_is_a_bus() {
        let e = env(None, Some("/mnt/wslg/runtime-dir"));
        assert_eq!(
            bus_sockets(&e),
            vec![
                PathBuf::from("/mnt/wslg/runtime-dir/bus"),
                PathBuf::from("/run/user/1000/bus")
            ]
        );
        let xdg = |p: &Path| p == Path::new("/mnt/wslg/runtime-dir/bus");
        assert!(no_bus_variables(&e, xdg).is_empty());
        let systemd = |p: &Path| p == Path::new("/run/user/1000/bus");
        assert!(no_bus_variables(&env(None, None), systemd).is_empty());
        assert_eq!(
            bus_sockets(&env(None, Some("/run/user/1000"))),
            vec![PathBuf::from("/run/user/1000/bus")],
            "one place, looked at once"
        );
    }

    #[test]
    fn with_no_bus_the_address_fails_at_once_and_accessibility_is_off() {
        let e = env(None, Some("/mnt/wslg/runtime-dir"));
        assert_eq!(
            no_bus_variables(&e, NO_SOCKETS),
            vec![
                ("DBUS_SESSION_BUS_ADDRESS", NO_BUS_ADDRESS),
                ("NO_AT_BRIDGE", "1")
            ]
        );
        // A relative runtime folder names nothing.
        assert_eq!(bus_sockets(&env(None, Some("run"))).len(), 1);
    }

    #[test]
    fn the_users_own_no_at_bridge_is_kept() {
        let e = Environment {
            at_bridge: Some(OsStr::new("0")),
            ..env(None, None)
        };
        assert_eq!(
            no_bus_variables(&e, NO_SOCKETS),
            vec![("DBUS_SESSION_BUS_ADDRESS", NO_BUS_ADDRESS)]
        );
    }

    #[test]
    fn only_a_socket_counts() {
        let dir = std::env::temp_dir().join(format!("termpaper-bus-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("bus");
        std::fs::write(&file, b"").unwrap();
        assert!(!is_socket(&file), "a plain file");
        std::fs::remove_file(&file).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(&file).unwrap();
        assert!(is_socket(&file));
        assert!(!is_socket(&dir.join("none")));
        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }

    #[test]
    fn the_address_fails_at_once() {
        let path = NO_BUS_ADDRESS.strip_prefix("unix:path=").unwrap();
        let started = std::time::Instant::now();
        let e = std::os::unix::net::UnixStream::connect(path).unwrap_err();
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        assert_eq!(e.raw_os_error(), Some(libc::ENOTDIR), "{e}");
    }
}
