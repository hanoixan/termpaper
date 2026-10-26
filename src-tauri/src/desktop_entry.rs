//! Linux: the app's desktop entry for a build run where it was built or unpacked (no installer).
//!
//! Under Wayland (and WSLg, which shows Linux windows in the Windows taskbar) the desktop takes a
//! window's icon from the `.desktop` entry named after its app id (`termpaper`), with the icon in
//! the hicolor theme. An installer puts both in place; a build run in place had neither, so its
//! windows showed the desktop's default icon. At start such a run writes them for the user:
//! `~/.local/share/applications/termpaper.desktop` (`$XDG_DATA_HOME`) and the hicolor PNGs, made
//! again when the program has moved (the entry runs it by its path) or the icons changed.
//!
//! Nothing is written when an installer's entry is there (in `$XDG_DATA_DIRS`, or a per-user one
//! not made here), from a sandbox's or AppImage's run (their own integration does it), from a debug
//! build, or from a run with a profile (every self-test): those leave the user's files alone.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The app id the windows have (the program's name: GTK's program name, X11's WM_CLASS).
const APP_ID: &str = "termpaper";

/// The line that marks an entry this module made: one without it is the user's or an installer's.
const MADE_HERE: &str = "X-Termpaper-Made-At-Start=true";

/// The hicolor icons, by size: the bundle's PNGs (`bundle.icon` in tauri.conf.json).
const ICONS: [(&str, &[u8]); 5] = [
    ("32x32", include_bytes!("../icons/32x32.png")),
    ("64x64", include_bytes!("../icons/64x64.png")),
    ("128x128", include_bytes!("../icons/128x128.png")),
    ("256x256", include_bytes!("../icons/128x128@2x.png")),
    ("512x512", include_bytes!("../icons/icon.png")),
];

/// Where the entry and the icons go, and where installers put theirs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Places {
    /// `$XDG_DATA_HOME`, else `~/.local/share`.
    pub data_home: PathBuf,
    /// `$XDG_DATA_DIRS`, else `/usr/local/share` and `/usr/share`.
    pub data_dirs: Vec<PathBuf>,
}

impl Places {
    /// From the environment `var`: None without a home folder (nowhere to write).
    pub fn from_env(var: impl Fn(&str) -> Option<OsString>) -> Option<Places> {
        let absolute = |v: OsString| Some(PathBuf::from(v)).filter(|p| p.is_absolute());
        let data_home = var("XDG_DATA_HOME").and_then(absolute).or_else(|| {
            var("HOME")
                .and_then(absolute)
                .map(|h| h.join(".local/share"))
        })?;
        let dirs: Vec<PathBuf> = var("XDG_DATA_DIRS")
            .map(|v| {
                std::env::split_paths(&v)
                    .filter(|p| p.is_absolute())
                    .collect()
            })
            .unwrap_or_default();
        let data_dirs = if dirs.is_empty() {
            vec![
                PathBuf::from("/usr/local/share"),
                PathBuf::from("/usr/share"),
            ]
        } else {
            dirs
        };
        Some(Places {
            data_home,
            data_dirs,
        })
    }
}

/// Whether this run may write the entry: not a run with a profile (a self-test), a debug build, or a
/// run from a sandbox or an AppImage (`var`: the environment).
pub fn wanted(
    profile_run: bool,
    debug_build: bool,
    var: impl Fn(&str) -> Option<OsString>,
) -> bool {
    !profile_run
        && !debug_build
        && ["APPIMAGE", "FLATPAK_ID", "SNAP"]
            .iter()
            .all(|v| var(v).filter(|x| !x.is_empty()).is_none())
}

/// What `ensure` found, or did.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// An installer's entry (or the user's own) is there: nothing written.
    Installed(PathBuf),
    /// The entry and icons were as they should be.
    Current,
    /// The entry or some icons were written.
    Written,
}

/// The entry's text for the program at `exe`.
fn entry(exe: &Path) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=Termpaper\nComment=Terminal\nExec={}\nIcon={APP_ID}\n\
         Terminal=false\nCategories=System;TerminalEmulator;\nStartupWMClass={APP_ID}\n{MADE_HERE}\n",
        exec_quoted(exe)
    )
}

/// `exe` as an Exec key's program (desktop entry spec): quoted, with `"`, `` ` ``, `$` and `\`
/// escaped, then each `\` doubled again as a string value's escape; `%` doubled (a field code otherwise).
fn exec_quoted(exe: &Path) -> String {
    let mut quoted = String::from("\"");
    for c in exe.to_string_lossy().chars() {
        match c {
            '"' | '`' | '$' => {
                quoted.push_str("\\\\");
                quoted.push(c);
            }
            '\\' => quoted.push_str("\\\\\\\\"),
            '%' => quoted.push_str("%%"),
            _ => quoted.push(c),
        }
    }
    quoted.push('"');
    quoted
}

/// An installer's entry, or one of the user's not made here, if there is one.
fn installed(places: &Places) -> Option<PathBuf> {
    let names = [format!("{APP_ID}.desktop"), "Termpaper.desktop".to_string()];
    let own = places.data_home.join("applications");
    for dir in places.data_dirs.iter().map(|d| d.join("applications")) {
        if let Some(found) = names.iter().map(|n| dir.join(n)).find(|p| p.is_file()) {
            return Some(found);
        }
    }
    names.iter().map(|n| own.join(n)).find(|p| {
        p.is_file()
            && !std::fs::read_to_string(p).is_ok_and(|text| text.lines().any(|l| l == MADE_HERE))
    })
}

/// `bytes` at `path` unless it holds them already (written beside it, then moved over it); whether written.
fn put(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).is_ok_and(|have| have == bytes) {
        return Ok(false);
    }
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(dir)?;
    let part = dir.join(format!(".{APP_ID}-{}.part", std::process::id()));
    std::fs::write(&part, bytes)?;
    std::fs::rename(&part, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&part);
    })?;
    Ok(true)
}

/// The entry and icons for the program at `exe`, in `places`: written where missing or different,
/// unless an installer's entry is there.
pub fn ensure(exe: &Path, places: &Places) -> std::io::Result<Outcome> {
    if let Some(found) = installed(places) {
        return Ok(Outcome::Installed(found));
    }
    let mut wrote = false;
    for (size, png) in ICONS {
        let path = places
            .data_home
            .join("icons/hicolor")
            .join(size)
            .join("apps")
            .join(format!("{APP_ID}.png"));
        wrote |= put(&path, png)?;
    }
    // Last: an entry whose icons are in place.
    let desktop = places
        .data_home
        .join("applications")
        .join(format!("{APP_ID}.desktop"));
    wrote |= put(&desktop, entry(exe).as_bytes())?;
    Ok(if wrote {
        Outcome::Written
    } else {
        Outcome::Current
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// A fresh folder of its own under the temp folder, as the home and data folders of a test.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tp-desktop-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn places(root: &Path) -> Places {
        Places {
            data_home: root.join("home/.local/share"),
            data_dirs: vec![root.join("usr/share")],
        }
    }

    fn env(vars: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), OsString::from(v)))
            .collect();
        move |k| map.get(k).cloned()
    }

    #[test]
    fn writes_the_entry_and_icons_once_and_again_when_the_program_moves() {
        let root = scratch("write");
        let at = places(&root);
        let exe = Path::new("/opt/my builds/termpaper");
        assert_eq!(ensure(exe, &at).unwrap(), Outcome::Written);
        let desktop = at.data_home.join("applications/termpaper.desktop");
        let text = std::fs::read_to_string(&desktop).unwrap();
        assert!(text.starts_with("[Desktop Entry]\n"), "{text}");
        for line in [
            "Exec=\"/opt/my builds/termpaper\"",
            "Icon=termpaper",
            "StartupWMClass=termpaper",
            "Name=Termpaper",
            MADE_HERE,
        ] {
            assert!(
                text.lines().any(|l| l == line),
                "{line} missing from {text}"
            );
        }
        for size in ["32x32", "64x64", "128x128", "256x256", "512x512"] {
            let png = at
                .data_home
                .join(format!("icons/hicolor/{size}/apps/termpaper.png"));
            assert!(
                std::fs::read(&png).unwrap().starts_with(b"\x89PNG"),
                "{size}"
            );
        }
        // As it should be: nothing written again.
        assert_eq!(ensure(exe, &at).unwrap(), Outcome::Current);
        // The program moved: the entry follows it.
        assert_eq!(
            ensure(Path::new("/home/me/termpaper"), &at).unwrap(),
            Outcome::Written
        );
        assert!(std::fs::read_to_string(&desktop)
            .unwrap()
            .contains("Exec=\"/home/me/termpaper\"\n"));
        let left: Vec<_> = std::fs::read_dir(at.data_home.join("applications"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, vec![OsString::from("termpaper.desktop")]);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn leaves_an_installers_entry_and_the_users_own_alone() {
        let root = scratch("installed");
        let at = places(&root);
        let system = root.join("usr/share/applications/termpaper.desktop");
        std::fs::create_dir_all(system.parent().unwrap()).unwrap();
        std::fs::write(&system, "[Desktop Entry]\nExec=termpaper\n").unwrap();
        assert_eq!(
            ensure(Path::new("/x/termpaper"), &at).unwrap(),
            Outcome::Installed(system.clone())
        );
        assert!(!at.data_home.exists(), "something was written");
        std::fs::remove_file(&system).unwrap();
        // The user's own entry (not made here) is kept as it is.
        let own = at.data_home.join("applications/Termpaper.desktop");
        std::fs::create_dir_all(own.parent().unwrap()).unwrap();
        std::fs::write(&own, "[Desktop Entry]\nExec=/mine\n").unwrap();
        assert_eq!(
            ensure(Path::new("/x/termpaper"), &at).unwrap(),
            Outcome::Installed(own.clone())
        );
        assert_eq!(
            std::fs::read_to_string(&own).unwrap(),
            "[Desktop Entry]\nExec=/mine\n"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn quotes_the_program_as_the_spec_asks() {
        assert_eq!(
            exec_quoted(Path::new("/a b/$x`y\"z%")),
            r#""/a b/\\$x\\`y\\"z%%""#
        );
        assert_eq!(exec_quoted(Path::new("/a\\b")), r#""/a\\\\b""#);
    }

    #[test]
    fn places_follow_xdg_and_the_home_folder() {
        assert_eq!(
            Places::from_env(env(&[("HOME", "/home/me")])),
            Some(Places {
                data_home: PathBuf::from("/home/me/.local/share"),
                data_dirs: vec![
                    PathBuf::from("/usr/local/share"),
                    PathBuf::from("/usr/share")
                ],
            })
        );
        let set = Places::from_env(env(&[
            ("HOME", "/home/me"),
            ("XDG_DATA_HOME", "/data"),
            ("XDG_DATA_DIRS", "/one:relative:/two"),
        ]))
        .unwrap();
        assert_eq!(set.data_home, PathBuf::from("/data"));
        assert_eq!(
            set.data_dirs,
            vec![PathBuf::from("/one"), PathBuf::from("/two")]
        );
        // A relative XDG_DATA_HOME is ignored (the spec); no home folder, nowhere to write.
        assert_eq!(
            Places::from_env(env(&[("HOME", "/h"), ("XDG_DATA_HOME", "rel")]))
                .unwrap()
                .data_home,
            PathBuf::from("/h/.local/share")
        );
        assert_eq!(Places::from_env(env(&[])), None);
    }

    #[test]
    fn is_never_written_by_a_profile_run_a_debug_build_or_a_sandbox() {
        assert!(wanted(false, false, env(&[])));
        assert!(
            !wanted(true, false, env(&[])),
            "a run with a profile (every self-test)"
        );
        assert!(!wanted(false, true, env(&[])), "a debug build");
        for var in ["APPIMAGE", "FLATPAK_ID", "SNAP"] {
            assert!(!wanted(false, false, env(&[(var, "x")])), "{var}");
        }
        assert!(wanted(false, false, env(&[("SNAP", "")])));
    }
}
