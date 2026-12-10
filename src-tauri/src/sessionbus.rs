//! Linux: Termpaper needs no D-Bus session bus. GTK (through tao's `gtk::Application`) asks GLib
//! for one at start, and GLib, finding none where it looks, autolaunches one (`dbus-launch
//! --autolaunch`), which can hang for good (WSL without systemd, started from a terminal). So,
//! before GTK starts, Termpaper decides as GLib does (`glib_finds_bus`): when GLib would find a
//! bus, nothing changes; when it would not but systemd's user bus is there (`/run/user/<uid>/bus`,
//! where GLib does not look), GLib is pointed at it (a real bus: the panes keep the address); else
//! GLib is given an address that fails at once (`NO_BUS_ADDRESS`), and accessibility's own bus is
//! turned off (`NO_AT_BRIDGE`, unless set).
//!
//! The panes' shells never get the made-up values (`termenv::keep_from_panes`): programs in panes
//! see the system as it is.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// A session bus address that fails at once, everywhere: a socket under `/dev/null`, which is not
/// a folder (ENOTDIR), so nothing can ever listen there. (GLib 2.72 has no `disabled:` transport:
/// it refuses that address too, but as an unknown one.)
pub const NO_BUS_ADDRESS: &str = "unix:path=/dev/null/termpaper-no-session-bus";

/// What the environment says of where a session bus would be.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Environment<'a> {
    /// `DBUS_SESSION_BUS_ADDRESS`.
    pub address: Option<&'a OsStr>,
    /// `XDG_RUNTIME_DIR`.
    pub runtime_dir: Option<&'a OsStr>,
    /// `XDG_CACHE_HOME` (GLib's runtime folder when `XDG_RUNTIME_DIR` is unset).
    pub cache_home: Option<&'a OsStr>,
    /// `HOME`.
    pub home: Option<&'a OsStr>,
    /// `NO_AT_BRIDGE`.
    pub at_bridge: Option<&'a OsStr>,
    /// The effective user id: a bus socket counts only if it is this user's.
    pub uid: u32,
}

/// The socket GLib looks for when no address is set: `g_get_user_runtime_dir()/bus`, that folder
/// being `$XDG_RUNTIME_DIR`, else GLib's cache folder (`$XDG_CACHE_HOME`, else `~/.cache`).
pub fn glib_socket(env: &Environment) -> Option<PathBuf> {
    let set = |v: Option<&OsStr>| v.filter(|v| !v.is_empty()).map(PathBuf::from);
    let dir = set(env.runtime_dir)
        .or_else(|| set(env.cache_home))
        .or_else(|| set(env.home).map(|h| h.join(".cache")))?;
    Some(dir.join("bus"))
}

/// systemd's user bus, which GLib does not look for (libdbus and sd-bus do).
pub fn systemd_socket(uid: u32) -> PathBuf {
    PathBuf::from(format!("/run/user/{uid}/bus"))
}

/// Whether GLib would find a session bus without autolaunching: an address is set (even one that
/// turns out not to work, which fails at once), or its socket (`glib_socket`) is a socket of this
/// user's. `owner` is the owner of the socket at a path (None: no socket there).
pub fn glib_finds_bus(env: &Environment, owner: impl Fn(&Path) -> Option<u32>) -> bool {
    env.address.is_some() || glib_socket(env).is_some_and(|p| owner(&p) == Some(env.uid))
}

/// What to set before GTK starts.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    /// Each variable and its value.
    pub set: Vec<(&'static str, String)>,
    /// Those of them the panes do not get (the made-up ones).
    pub kept_from_panes: Vec<&'static str>,
}

/// The plan: nothing when GLib finds a bus; systemd's bus, when it is there and GLib would miss it;
/// else the address that fails at once, and `NO_AT_BRIDGE=1` unless the user set it, none of which
/// the panes get.
pub fn plan(env: &Environment, owner: impl Fn(&Path) -> Option<u32>) -> Plan {
    if glib_finds_bus(env, &owner) {
        return Plan {
            set: Vec::new(),
            kept_from_panes: Vec::new(),
        };
    }
    let systemd = systemd_socket(env.uid);
    if owner(&systemd) == Some(env.uid) {
        return Plan {
            set: vec![(
                "DBUS_SESSION_BUS_ADDRESS",
                format!("unix:path={}", systemd.display()),
            )],
            kept_from_panes: Vec::new(),
        };
    }
    let mut set = vec![("DBUS_SESSION_BUS_ADDRESS", NO_BUS_ADDRESS.to_string())];
    if env.at_bridge.is_none() {
        set.push(("NO_AT_BRIDGE", "1".to_string()));
    }
    let kept_from_panes = set.iter().map(|(k, _)| *k).collect();
    Plan {
        set,
        kept_from_panes,
    }
}

/// The owner of the socket at `path` (followed if a link); None if there is no socket.
pub fn socket_owner(path: &Path) -> Option<u32> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    std::fs::metadata(path)
        .ok()
        .filter(|m| m.file_type().is_socket())
        .map(|m| m.uid())
}

/// Sets `plan`'s variables for this process, before GTK starts and before any other thread does,
/// and keeps the made-up ones (and `also_kept`, others the app set for itself) from the panes; what
/// it set, for the log.
#[cfg(target_os = "linux")]
pub fn prepare(also_kept: Vec<String>) -> Vec<(&'static str, String)> {
    let var = std::env::var_os;
    let (address, runtime_dir, cache_home, home, at_bridge) = (
        var("DBUS_SESSION_BUS_ADDRESS"),
        var("XDG_RUNTIME_DIR"),
        var("XDG_CACHE_HOME"),
        var("HOME"),
        var("NO_AT_BRIDGE"),
    );
    let env = Environment {
        address: address.as_deref(),
        runtime_dir: runtime_dir.as_deref(),
        cache_home: cache_home.as_deref(),
        home: home.as_deref(),
        at_bridge: at_bridge.as_deref(),
        // SAFETY: geteuid takes nothing and cannot fail.
        uid: unsafe { libc::geteuid() },
    };
    let plan = plan(&env, socket_owner);
    for (name, value) in &plan.set {
        std::env::set_var(name, value);
    }
    crate::spawn::termenv::keep_from_panes(
        plan.kept_from_panes
            .iter()
            .map(|k| k.to_string())
            .chain(also_kept)
            .collect(),
    );
    plan.set
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: u32 = 1000;

    fn env<'a>(address: Option<&'a str>, runtime: Option<&'a str>) -> Environment<'a> {
        Environment {
            address: address.map(OsStr::new),
            runtime_dir: runtime.map(OsStr::new),
            cache_home: None,
            home: Some(OsStr::new("/home/me")),
            at_bridge: None,
            uid: ME,
        }
    }

    /// Sockets at these paths, each of its owner.
    fn sockets(at: &'static [(&'static str, u32)]) -> impl Fn(&Path) -> Option<u32> {
        move |p| at.iter().find(|(s, _)| Path::new(s) == p).map(|(_, o)| *o)
    }

    fn dead(at_bridge: bool) -> Plan {
        let mut set = vec![("DBUS_SESSION_BUS_ADDRESS", NO_BUS_ADDRESS.to_string())];
        if at_bridge {
            set.push(("NO_AT_BRIDGE", "1".to_string()));
        }
        let kept_from_panes = set.iter().map(|(k, _)| *k).collect();
        Plan {
            set,
            kept_from_panes,
        }
    }

    fn unchanged() -> Plan {
        Plan {
            set: Vec::new(),
            kept_from_panes: Vec::new(),
        }
    }

    #[test]
    fn a_set_address_is_glibs_bus_and_nothing_changes() {
        let none = sockets(&[]);
        assert_eq!(
            plan(&env(Some("unix:path=/run/user/1000/bus"), None), &none),
            unchanged()
        );
        // Set but empty: GLib fails at once on it, never autolaunching.
        assert_eq!(plan(&env(Some(""), None), &none), unchanged());
    }

    #[test]
    fn glib_looks_in_the_runtime_folder_else_its_cache_folder() {
        assert_eq!(
            glib_socket(&env(None, Some("/mnt/wslg/runtime-dir"))),
            Some(PathBuf::from("/mnt/wslg/runtime-dir/bus"))
        );
        assert_eq!(
            glib_socket(&env(None, None)),
            Some(PathBuf::from("/home/me/.cache/bus"))
        );
        assert_eq!(
            glib_socket(&env(None, Some(""))),
            Some(PathBuf::from("/home/me/.cache/bus")),
            "an empty XDG_RUNTIME_DIR is unset to GLib"
        );
        let cache = Environment {
            cache_home: Some(OsStr::new("/c")),
            ..env(None, None)
        };
        assert_eq!(glib_socket(&cache), Some(PathBuf::from("/c/bus")));
    }

    #[test]
    fn the_users_own_socket_where_glib_looks_is_a_bus_and_nothing_changes() {
        let e = env(None, Some("/run/user/1000"));
        assert_eq!(
            plan(&e, sockets(&[("/run/user/1000/bus", ME)])),
            unchanged()
        );
        let cache = sockets(&[("/home/me/.cache/bus", ME)]);
        assert_eq!(plan(&env(None, None), cache), unchanged());
    }

    #[test]
    fn systemds_bus_with_no_runtime_folder_is_named_for_glib_and_the_panes_keep_it() {
        // su - without pam_systemd, a scrubbed environment: GLib would look in ~/.cache.
        let got = plan(&env(None, None), sockets(&[("/run/user/1000/bus", ME)]));
        assert_eq!(
            got.set,
            vec![(
                "DBUS_SESSION_BUS_ADDRESS",
                "unix:path=/run/user/1000/bus".to_string()
            )]
        );
        assert!(
            got.kept_from_panes.is_empty(),
            "a real bus: the panes keep it"
        );
    }

    #[test]
    fn systemds_bus_with_a_runtime_folder_elsewhere_is_named_for_glib() {
        // WSL with systemd: WSLg's XDG_RUNTIME_DIR has no bus, systemd's folder has.
        let e = env(None, Some("/mnt/wslg/runtime-dir"));
        let got = plan(&e, sockets(&[("/run/user/1000/bus", ME)]));
        assert_eq!(
            got.set,
            vec![(
                "DBUS_SESSION_BUS_ADDRESS",
                "unix:path=/run/user/1000/bus".to_string()
            )]
        );
    }

    #[test]
    fn another_users_socket_is_no_bus() {
        // sudo -E: the invoking user's XDG_RUNTIME_DIR, not their address.
        let e = env(None, Some("/run/user/1000"));
        let theirs = sockets(&[("/run/user/1000/bus", 1000)]);
        let root = Environment {
            uid: 0,
            ..e.clone()
        };
        assert!(!glib_finds_bus(&root, &theirs));
        assert_eq!(plan(&root, &theirs), dead(true));
        // Nor is another user's socket at systemd's path.
        let other = sockets(&[("/run/user/1000/bus", 1001)]);
        assert_eq!(plan(&env(None, None), other), dead(true));
    }

    #[test]
    fn with_no_bus_the_address_fails_at_once_and_accessibility_is_off() {
        let e = env(None, Some("/mnt/wslg/runtime-dir"));
        assert_eq!(plan(&e, sockets(&[])), dead(true));
        // With no folder at all to look in.
        let bare = Environment {
            home: None,
            ..env(None, None)
        };
        assert_eq!(glib_socket(&bare), None);
        assert_eq!(plan(&bare, sockets(&[])), dead(true));
    }

    #[test]
    fn the_users_own_no_at_bridge_is_kept() {
        let e = Environment {
            at_bridge: Some(OsStr::new("0")),
            ..env(None, None)
        };
        assert_eq!(plan(&e, sockets(&[])), dead(false));
    }

    #[test]
    fn only_a_socket_has_an_owner() {
        let dir = std::env::temp_dir().join(format!("termpaper-bus-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("bus");
        std::fs::write(&file, b"").unwrap();
        assert_eq!(socket_owner(&file), None, "a plain file");
        std::fs::remove_file(&file).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(&file).unwrap();
        assert_eq!(socket_owner(&file), Some(unsafe { libc::geteuid() }));
        assert_eq!(socket_owner(&dir.join("none")), None);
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
