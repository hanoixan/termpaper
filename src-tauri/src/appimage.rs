//! Linux: Termpaper run from its AppImage. The AppImage's runtime and its start scripts (AppRun, and
//! linuxdeploy's GTK hook) set up Termpaper's environment for the libraries in the AppImage's mount:
//! they put the mount's folders ahead of the user's in `PATH`, `LD_LIBRARY_PATH`, `XDG_DATA_DIRS`,
//! `PYTHONPATH` and the like, point GTK, GIO, GdkPixbuf, GStreamer and Python at the mount
//! (`GTK_PATH`, `GSETTINGS_SCHEMA_DIR`, `PYTHONHOME`...), set `GTK_THEME` and
//! `PYTHONDONTWRITEBYTECODE`, and name the AppImage (`APPDIR`, `APPIMAGE`, `ARGV0`, `OWD`). None of that is
//! the user's: a pane's programs would load Termpaper's bundled libraries, schemas and modules, or none
//! once the mount is gone. So a pane, and a start again (updates.rs `restart`), get the environment as it
//! was: each list without the mount's entries (the scripts put theirs ahead of the user's value, which
//! comes back whole), the mount's own variables taken out (`pane_changes`).
//!
//! An AppImage run is known by `APPDIR` (`run_dir`): the mount of this run (`.mount_*`, or the folder
//! `--appimage-extract-and-run` unpacks to), with this program in it. `APPIMAGE` alone, which a pane of
//! an AppImage passes on, is no AppImage run.

#![cfg_attr(not(unix), allow(dead_code))]

use std::path::{Path, PathBuf};

/// The variables naming the AppImage, which only its own run has.
const NAMES: [&str; 4] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

/// What `--appimage-extract-and-run` and the runtime's mount call their folders.
const RUN_DIRS: [&str; 2] = [".mount_", "appimage_extracted_"];

/// This run's AppImage folder (`APPDIR`), when the program `exe` runs from it: an absolute folder whose
/// name is the AppImage runtime's (`RUN_DIRS`), the program in it.
pub fn run_dir(appdir: Option<&str>, exe: &Path) -> Option<PathBuf> {
    let dir = PathBuf::from(appdir?);
    let named = dir
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| RUN_DIRS.iter().any(|p| n.starts_with(p)));
    (dir.is_absolute() && named && exe.starts_with(&dir)).then_some(dir)
}

/// Whether `part` (a path) is in folder `dir`.
fn under(part: &str, dir: &str) -> bool {
    part.strip_prefix(dir)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The changes that give a pane the environment as it was before the AppImage's scripts, from this
/// run's environment `vars` and its AppImage folder `dir`: each variable to set again (Some) or take out
/// (None). Nothing when `dir` is None (no AppImage run).
pub fn pane_changes(
    vars: &[(String, String)],
    dir: Option<&Path>,
) -> Vec<(String, Option<String>)> {
    let Some(dir) = dir.and_then(|d| d.to_str()) else {
        return Vec::new();
    };
    let dir = dir.trim_end_matches('/');
    let get = |name: &str| {
        vars.iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    };
    // linuxdeploy's GTK hook ran: its GTK_DATA_PREFIX is the folder.
    let gtk_hook = get("GTK_DATA_PREFIX").is_some_and(|v| under(v, dir));
    let mut out = Vec::new();
    for (name, value) in vars {
        if NAMES.contains(&name.as_str()) {
            out.push((name.clone(), None));
            continue;
        }
        // AppRun's, and the GTK hook's theme (it replaces the user's: theirs is not known any more).
        let set_by_scripts = (name == "PYTHONDONTWRITEBYTECODE" && value == "1")
            || (gtk_hook
                && name == "GTK_THEME"
                && get("APPIMAGE_GTK_THEME").is_none()
                && matches!(value.as_str(), "Adwaita:dark" | "Adwaita:light"));
        if set_by_scripts {
            out.push((name.clone(), None));
            continue;
        }
        let parts: Vec<&str> = value.split(':').collect();
        if !parts.iter().any(|p| under(p, dir)) {
            continue;
        }
        // The scripts put the folder's entries first, then `:` and the user's value as it was (empty
        // entries and all; nothing after the `:` when the user had none).
        let first_users = parts
            .iter()
            .position(|p| !under(p, dir))
            .unwrap_or(parts.len());
        let mut kept: Vec<&str> = parts[first_users..]
            .iter()
            .copied()
            .filter(|p| !under(p, dir))
            .collect();
        // The GTK hook puts /usr/share between the folder's and the user's (GLib's own default then
        // being lost): it is not the user's.
        if gtk_hook && name == "XDG_DATA_DIRS" && kept.first() == Some(&"/usr/share") {
            kept.remove(0);
        }
        let users = kept.join(":");
        out.push((name.clone(), (!users.is_empty()).then_some(users)));
    }
    out
}

/// This process's AppImage folder (`run_dir`), from its environment.
pub fn this_run_dir() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    run_dir(std::env::var("APPDIR").ok().as_deref(), &exe)
}

/// `pane_changes` for this process (worked out once).
pub fn changes() -> &'static [(String, Option<String>)] {
    static CHANGES: std::sync::OnceLock<Vec<(String, Option<String>)>> = std::sync::OnceLock::new();
    CHANGES.get_or_init(|| {
        let vars: Vec<(String, String)> = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .collect();
        pane_changes(&vars, this_run_dir().as_deref())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIR: &str = "/tmp/.mount_t.AppImGAjbI";

    fn vars(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    // Unix paths: absolute only off Windows.
    #[cfg(unix)]
    #[test]
    fn an_appimage_run_is_its_mount_with_the_program_in_it() {
        let exe = Path::new("/tmp/.mount_t.AppImGAjbI/usr/bin/termpaper");
        assert_eq!(run_dir(Some(DIR), exe), Some(PathBuf::from(DIR)));
        let extracted = Path::new("/tmp/appimage_extracted_0123abcd/usr/bin/termpaper");
        assert!(run_dir(Some("/tmp/appimage_extracted_0123abcd"), extracted).is_some());
        // APPDIR passed on to a program not in it (a pane's, a dev build), another name, none.
        assert_eq!(
            run_dir(Some(DIR), Path::new("/home/u/src/target/release/termpaper")),
            None
        );
        assert_eq!(
            run_dir(
                Some("/home/u/squashfs-root"),
                Path::new("/home/u/squashfs-root/AppRun")
            ),
            None
        );
        assert_eq!(
            run_dir(Some("relative/.mount_x"), Path::new("relative/.mount_x/t")),
            None
        );
        assert_eq!(run_dir(None, exe), None);
    }

    /// The environment a pane of the AppImage had on the Linux test machine (2026-11-20), against what it was before.
    #[test]
    fn a_pane_gets_the_environment_as_it_was_before_the_appimages_scripts() {
        let m = DIR;
        let run = vars(&[
            ("APPDIR", m),
            ("APPIMAGE", "/home/u/t.AppImage"),
            ("ARGV0", "/home/u/t.AppImage"),
            ("OWD", "/home/u"),
            (
                "GDK_PIXBUF_MODULE_FILE",
                &format!("{m}//usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache"),
            ),
            ("GIO_MODULE_DIR", &format!("{m}//usr/lib/gio/modules")),
            (
                "GSETTINGS_SCHEMA_DIR",
                &format!("{m}/usr/share/glib-2.0/schemas/:{m}//usr/share/glib-2.0/schemas"),
            ),
            ("GST_PLUGIN_SYSTEM_PATH", &format!("{m}/usr/lib/gstreamer:")),
            ("GTK_DATA_PREFIX", m),
            ("GTK_EXE_PREFIX", &format!("{m}//usr")),
            ("GTK_PATH", &format!("{m}//usr/lib/gtk-3.0")),
            ("GTK_THEME", "Adwaita:dark"),
            ("LD_LIBRARY_PATH", &format!("{m}/usr/lib/:{m}/lib64/:")),
            (
                "PATH",
                &format!("{m}/usr/bin/:{m}/sbin/:/home/u/.local/bin:/usr/bin:/bin"),
            ),
            ("PYTHONDONTWRITEBYTECODE", "1"),
            ("PYTHONHOME", &format!("{m}/usr/")),
            ("PYTHONPATH", &format!("{m}/usr/share/pyshared/:/home/u/py")),
            (
                "XDG_DATA_DIRS",
                &format!("{m}/usr/share/:{m}/usr/share:/usr/share:/usr/local/share:/usr/share"),
            ),
            ("HOME", "/home/u"),
            ("TERM", "xterm-256color"),
        ]);
        let changes = pane_changes(&run, Some(Path::new(m)));
        let change = |name: &str| {
            changes
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.clone())
        };
        for gone in [
            "APPDIR",
            "APPIMAGE",
            "ARGV0",
            "OWD",
            "GDK_PIXBUF_MODULE_FILE",
            "GIO_MODULE_DIR",
            "GSETTINGS_SCHEMA_DIR",
            "GST_PLUGIN_SYSTEM_PATH",
            "GTK_DATA_PREFIX",
            "GTK_EXE_PREFIX",
            "GTK_PATH",
            "GTK_THEME",
            "LD_LIBRARY_PATH",
            "PYTHONDONTWRITEBYTECODE",
            "PYTHONHOME",
        ] {
            assert_eq!(change(gone), Some(None), "{gone} taken out");
        }
        // The user's own value of each list, whole.
        assert_eq!(
            change("PATH"),
            Some(Some("/home/u/.local/bin:/usr/bin:/bin".into()))
        );
        assert_eq!(change("PYTHONPATH"), Some(Some("/home/u/py".into())));
        assert_eq!(
            change("XDG_DATA_DIRS"),
            Some(Some("/usr/local/share:/usr/share".into()))
        );
        // Nothing else changes.
        assert_eq!(change("HOME"), None);
        assert_eq!(change("TERM"), None);
        // Not an AppImage run: nothing at all.
        assert!(pane_changes(&run, None).is_empty());
    }

    #[test]
    fn the_users_own_values_stay() {
        let m = DIR;
        // A theme of the user's (no GTK hook ran), their own PYTHONDONTWRITEBYTECODE of another value, a
        // folder whose name only starts like the mount's.
        let run = vars(&[
            ("APPDIR", m),
            ("GTK_THEME", "Adwaita:dark"),
            ("PYTHONDONTWRITEBYTECODE", "x"),
            ("PATH", &format!("{m}2/bin:/usr/bin")),
        ]);
        let changes = pane_changes(&run, Some(Path::new(m)));
        assert_eq!(changes, vec![("APPDIR".to_string(), None)]);
        // The user's own empty entries (in PATH, the current folder) stay as they were.
        let run = vars(&[
            ("APPDIR", m),
            ("PATH", &format!("{m}/usr/bin/:{m}/bin/:/a::/b:")),
            ("PYTHONPATH", &format!("{m}/usr/share/pyshared/::")),
        ]);
        let changes = pane_changes(&run, Some(Path::new(m)));
        let change = |name: &str| {
            changes
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.clone())
        };
        assert_eq!(change("PATH"), Some(Some("/a::/b:".into())));
        assert_eq!(change("PYTHONPATH"), Some(Some(":".into())));
    }
}
