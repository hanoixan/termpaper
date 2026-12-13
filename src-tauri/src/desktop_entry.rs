//! Linux: the app's desktop entry for a run with no installer's: a build run where it was built or
//! unpacked, or an AppImage.
//!
//! Under Wayland (and WSLg, which shows Linux windows in the Windows taskbar) the desktop takes a
//! window's icon from the `.desktop` entry named after its app id (`termpaper`), with the icon in
//! the hicolor theme. An installer puts both in place; a build run in place had neither, so its
//! windows showed the desktop's default icon. At start such a run writes them for the user:
//! `~/.local/share/applications/termpaper.desktop` (`$XDG_DATA_HOME`) and the hicolor PNGs, made
//! again when the program has moved (the entry runs it by its path) or the icons changed.
//!
//! The entry made here is marked as Termpaper's own (`X-Termpaper-Generated=true`). Once an installer's
//! entry is there (in `$XDG_DATA_DIRS`), the per-user one, which would shadow it (the user's data
//! folder comes first), is removed with the icons made here, and nothing is written again. An entry
//! not made here (the user's own, a per-user install) is never touched, and none is written beside it.
//!
//! An AppImage's run writes it too, for the AppImage file (`program`), which its updater replaces in place.
//! AppImage tools (AppImageLauncher, Gear Lever) add an entry of their own, named for the file
//! (`appimagekit_<hash>-Termpaper.desktop`), not for the app id, so the desktop never takes the windows'
//! icon from it: the one made here is still written, hidden from the menu (`NoDisplay=true`) beside an
//! entry of theirs for the same file, so the menu lists Termpaper once.
//!
//! Nothing is written from a sandbox's run (Flatpak's, Snap's: their own entry is the windows'), from a
//! debug build, from a program whose path is not UTF-8, or from a run with a profile (every self-test).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The app id the windows have (the program's name: GTK's program name, X11's WM_CLASS).
const APP_ID: &str = "termpaper";

/// What a terminal's desktop entry says for the launchers that start a command in it (the
/// xdg-terminal-exec spec's `X-TerminalArgExec`, and `X-ExecArg`, its earlier name): `-e`, after
/// which the rest of the line is the command (cli.rs); and the options it takes before it: the tab's
/// title, the command's folder, and keeping the window when it ends. No `X-TerminalArgAppId`: one
/// running Termpaper has one app id, and cannot take a launcher's. The packages' entries
/// (linux/termpaper.desktop, linux/flatpak/app.desktop) say the same.
pub const TERMINAL_KEYS: &str = "X-TerminalArgExec=-e
X-ExecArg=-e
X-TerminalArgTitle=--title=
X-TerminalArgDir=--working-directory=
X-TerminalArgHold=--hold
";

/// The line that marks an entry this module made: one without it is the user's or an installer's.
const MADE_HERE: &str = "X-Termpaper-Generated=true";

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

    /// Without the data folders inside `mount`, an AppImage run's own (`appimage::this_run_dir`): its
    /// launcher puts the mount's `usr/share` first in `XDG_DATA_DIRS`, and the AppImage's own
    /// `Termpaper.desktop` there was taken for an installer's, so nothing was written.
    pub fn without(mut self, mount: Option<&Path>) -> Places {
        if let Some(mount) = mount {
            self.data_dirs.retain(|d| !d.starts_with(mount));
        }
        self
    }
}

/// Whether this run may write the entry: not a run with a profile (a self-test), a debug build, or a
/// run from a sandbox (`var`: the environment).
pub fn wanted(
    profile_run: bool,
    debug_build: bool,
    var: impl Fn(&str) -> Option<OsString>,
) -> bool {
    !profile_run
        && !debug_build
        && ["FLATPAK_ID", "SNAP"]
            .iter()
            .all(|v| var(v).filter(|x| !x.is_empty()).is_none())
}

/// The program the entry runs: an AppImage's file (`APPIMAGE`, absolute), whose program (`current`) runs
/// from a mount that is gone once it ends; else the program itself.
pub fn program(current: PathBuf, var: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    var("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or(current)
}

/// Whether a run of an app of `identifier` keeps Termpaper's entry: Termpaper's own identity only.
/// Another (the install tests' "Termpaper Install Test") would write its program into Termpaper's
/// `termpaper.desktop`, over the user's, and never sees its own package's entry under its own name.
pub fn own_identity(identifier: &str) -> bool {
    identifier == "com.termpaper.app"
}

/// What `ensure` found, or did.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// An installer's entry (or the user's own) is there: nothing written.
    Installed(PathBuf),
    /// An installer's entry is there: the entry and icons made here before were removed.
    Removed(PathBuf),
    /// The entry and icons were as they should be.
    Current,
    /// The entry or some icons were written.
    Written,
}

/// The entry's text for the program at `exe`, hidden from the menu when another entry lists it there;
/// None for a path that is not UTF-8 (no Exec for it).
fn entry(exe: &Path, hidden: bool) -> Option<String> {
    Some(format!(
        "[Desktop Entry]\nType=Application\nName=Termpaper\nComment=Terminal\nExec={}\nIcon={APP_ID}\n\
         Terminal=false\nCategories=System;TerminalEmulator;\n{TERMINAL_KEYS}StartupWMClass={APP_ID}\n{}{MADE_HERE}\n",
        exec_quoted(exe.to_str()?),
        if hidden { "NoDisplay=true\n" } else { "" }
    ))
}

/// Another entry in the user's data folder that runs the program at `exe` (an AppImage tool's, named for
/// the file): not one of the names the windows' entry takes, nor one made here.
fn listed_elsewhere(places: &Places, exe: &Path) -> Option<PathBuf> {
    let exe = exe.to_str()?;
    let ours = names();
    std::fs::read_dir(places.data_home.join("applications"))
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "desktop"))
        .filter(|p| {
            !ours
                .iter()
                .any(|n| p.file_name().is_some_and(|f| f == n.as_str()))
        })
        .find(|p| {
            std::fs::read_to_string(p).is_ok_and(|text| {
                !text.lines().any(|l| l == MADE_HERE)
                    && text
                        .lines()
                        .any(|l| l.starts_with("Exec=") && l.contains(exe))
            })
        })
}

/// `exe` as an Exec key's program (desktop entry spec): quoted, with `"`, `` ` ``, `$` and `\`
/// escaped, then each `\` doubled again as a string value's escape; `%` doubled (a field code otherwise).
fn exec_quoted(exe: &str) -> String {
    let mut quoted = String::from("\"");
    for c in exe.chars() {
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

/// The entry names an installer may use.
fn names() -> [String; 2] {
    [format!("{APP_ID}.desktop"), "Termpaper.desktop".to_string()]
}

/// An installer's entry in the system's data folders (not the user's own, even when listed there).
fn installed(places: &Places) -> Option<PathBuf> {
    places
        .data_dirs
        .iter()
        .filter(|d| **d != places.data_home)
        .map(|d| d.join("applications"))
        .find_map(|dir| {
            names()
                .into_iter()
                .map(|n| dir.join(n))
                .find(|p| p.is_file())
        })
}

/// Whether the entry at `path` was made here (it has the mark).
fn made_here(path: &Path) -> bool {
    std::fs::read_to_string(path).is_ok_and(|text| text.lines().any(|l| l == MADE_HERE))
}

/// The hicolor icon of `size` in the user's data folder.
fn icon_path(places: &Places, size: &str) -> PathBuf {
    places
        .data_home
        .join("icons/hicolor")
        .join(size)
        .join("apps")
        .join(format!("{APP_ID}.png"))
}

/// The hicolor theme's own folder in the user's data folder touched (its time now), as the icon theme spec
/// asks of whoever adds or removes icons: icon caches (KDE's `icon-cache.kcache`, GTK's) look at that
/// folder's time to know their icons changed, and writing into `hicolor/<size>/apps` does not change it.
/// Without it KDE kept showing the icon it had cached before. A failure is no reason to stop.
fn touch_theme(places: &Places) {
    let theme = places.data_home.join("icons/hicolor");
    if let Err(e) =
        std::fs::File::open(&theme).and_then(|d| d.set_modified(std::time::SystemTime::now()))
    {
        crate::applog::warn(&format!(
            "desktop entry: {} not touched: {e}",
            theme.display()
        ));
    }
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
/// unless an installer's entry is there (then the ones made here before are removed) or the user's own.
pub fn ensure(exe: &Path, places: &Places) -> std::io::Result<Outcome> {
    let own = places
        .data_home
        .join("applications")
        .join(format!("{APP_ID}.desktop"));
    if let Some(found) = installed(places) {
        let mut removed = false;
        if made_here(&own) {
            std::fs::remove_file(&own)?;
            removed = true;
        }
        // The icons made here: only those that are still ours, byte for byte.
        let mut icons_gone = false;
        for (size, png) in ICONS {
            let path = icon_path(places, size);
            if std::fs::read(&path).is_ok_and(|have| have == png) {
                std::fs::remove_file(&path)?;
                removed = true;
                icons_gone = true;
            }
        }
        if icons_gone {
            touch_theme(places);
        }
        return Ok(if removed {
            Outcome::Removed(found)
        } else {
            Outcome::Installed(found)
        });
    }
    // An entry not made here, of the user's own: left as it is, and none written beside it.
    let user = names()
        .into_iter()
        .map(|n| places.data_home.join("applications").join(n));
    if let Some(theirs) = user.into_iter().find(|p| p.is_file() && !made_here(p)) {
        return Ok(Outcome::Installed(theirs));
    }
    let text = entry(exe, listed_elsewhere(places, exe).is_some()).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "the program's path is not UTF-8",
        )
    })?;
    let mut wrote = false;
    for (size, png) in ICONS {
        wrote |= put(&icon_path(places, size), png)?;
    }
    // Also when the folder is older than the icons in it: written by a run from before it was touched.
    let theme_time =
        std::fs::metadata(places.data_home.join("icons/hicolor")).and_then(|m| m.modified());
    let stale = ICONS.iter().any(|(size, _)| {
        let icon = std::fs::metadata(icon_path(places, size)).and_then(|m| m.modified());
        matches!((&theme_time, icon), (Ok(theme), Ok(icon)) if icon > *theme)
    });
    if wrote || stale {
        touch_theme(places);
    }
    // Last: an entry whose icons are in place.
    wrote |= put(&own, text.as_bytes())?;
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
    fn new_icons_touch_the_theme_folder_so_icon_caches_read_them_again() {
        let root = scratch("touch");
        let at = places(&root);
        let theme = at.data_home.join("icons/hicolor");
        std::fs::create_dir_all(theme.join("128x128/apps")).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
        std::fs::File::open(&theme)
            .unwrap()
            .set_modified(old)
            .unwrap();
        let when = |p: &Path| std::fs::metadata(p).unwrap().modified().unwrap();
        assert!(when(&theme) <= old + std::time::Duration::from_secs(1));
        assert_eq!(
            ensure(Path::new("/opt/termpaper"), &at).unwrap(),
            Outcome::Written
        );
        assert!(
            when(&theme) > old + std::time::Duration::from_secs(3600),
            "hicolor/ was not touched"
        );
        // Icons in place from an earlier run, the folder older than they are: touched, nothing written.
        std::fs::File::open(&theme)
            .unwrap()
            .set_modified(old)
            .unwrap();
        assert_eq!(
            ensure(Path::new("/opt/termpaper"), &at).unwrap(),
            Outcome::Current
        );
        assert!(
            when(&theme) > old + std::time::Duration::from_secs(3600),
            "a stale hicolor/ was not touched"
        );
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
            "Categories=System;TerminalEmulator;",
            "X-TerminalArgExec=-e",
            "X-ExecArg=-e",
            "X-TerminalArgTitle=--title=",
            "X-TerminalArgDir=--working-directory=",
            "X-TerminalArgHold=--hold",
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
    fn an_install_after_removes_the_entry_and_icons_made_here_and_none_is_written_again() {
        let root = scratch("replaced");
        let at = places(&root);
        assert_eq!(
            ensure(Path::new("/b/termpaper"), &at).unwrap(),
            Outcome::Written
        );
        let own = at.data_home.join("applications/termpaper.desktop");
        let edited = at.data_home.join("icons/hicolor/64x64/apps/termpaper.png");
        // An icon the user replaced is theirs now.
        std::fs::write(&edited, b"mine").unwrap();
        let system = root.join("usr/share/applications/Termpaper.desktop");
        std::fs::create_dir_all(system.parent().unwrap()).unwrap();
        std::fs::write(&system, "[Desktop Entry]\nExec=termpaper\n").unwrap();
        assert_eq!(
            ensure(Path::new("/b/termpaper"), &at).unwrap(),
            Outcome::Removed(system.clone())
        );
        assert!(!own.exists(), "the entry made here shadows the installer's");
        for size in ["32x32", "128x128", "256x256", "512x512"] {
            let png = at
                .data_home
                .join(format!("icons/hicolor/{size}/apps/termpaper.png"));
            assert!(!png.exists(), "{size}");
        }
        assert_eq!(std::fs::read(&edited).unwrap(), b"mine");
        // Never written again.
        assert_eq!(
            ensure(Path::new("/b/termpaper"), &at).unwrap(),
            Outcome::Installed(system.clone())
        );
        assert!(!own.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_install_leaves_an_entry_not_made_here_alone() {
        let root = scratch("not-ours");
        let at = places(&root);
        let mine = at.data_home.join("applications/termpaper.desktop");
        std::fs::create_dir_all(mine.parent().unwrap()).unwrap();
        std::fs::write(&mine, "[Desktop Entry]\nExec=/mine\n").unwrap();
        let system = root.join("usr/share/applications/termpaper.desktop");
        std::fs::create_dir_all(system.parent().unwrap()).unwrap();
        std::fs::write(&system, "[Desktop Entry]\n").unwrap();
        assert_eq!(
            ensure(Path::new("/b/termpaper"), &at).unwrap(),
            Outcome::Installed(system)
        );
        assert_eq!(
            std::fs::read_to_string(&mine).unwrap(),
            "[Desktop Entry]\nExec=/mine\n"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_users_data_folder_listed_among_the_system_ones_is_still_the_users() {
        let root = scratch("listed");
        let mut at = places(&root);
        at.data_dirs.insert(0, at.data_home.clone());
        assert_eq!(
            ensure(Path::new("/b/termpaper"), &at).unwrap(),
            Outcome::Written
        );
        // The program moved: its own entry is made again, not taken for an installer's.
        assert_eq!(
            ensure(Path::new("/c/termpaper"), &at).unwrap(),
            Outcome::Written
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn writes_nothing_for_a_program_whose_path_is_not_utf8() {
        use std::os::unix::ffi::OsStrExt;
        let root = scratch("utf8");
        let at = places(&root);
        let exe = Path::new(std::ffi::OsStr::from_bytes(b"/b/term\xffpaper"));
        assert!(ensure(exe, &at).is_err());
        assert!(!at.data_home.join("applications/termpaper.desktop").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// The packages' entry (deb, rpm: linux/termpaper.desktop) is a terminal's, as the one made here.
    #[test]
    fn the_packages_entry_is_a_terminals_for_launchers() {
        let template = include_str!("../linux/termpaper.desktop");
        let lines: Vec<&str> = template.lines().collect();
        assert!(lines
            .iter()
            .any(|l| l.starts_with("Categories=") && l.contains("TerminalEmulator;")));
        for key in TERMINAL_KEYS.lines() {
            assert!(lines.contains(&key), "{key} missing from the template");
        }
    }

    #[test]
    fn quotes_the_program_as_the_spec_asks() {
        assert_eq!(exec_quoted("/a b/$x`y\"z%"), r#""/a b/\\$x\\`y\\"z%%""#);
        assert_eq!(exec_quoted("/a\\b"), r#""/a\\\\b""#);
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
        for var in ["FLATPAK_ID", "SNAP"] {
            assert!(!wanted(false, false, env(&[(var, "x")])), "{var}");
        }
        assert!(wanted(false, false, env(&[("SNAP", "")])));
        // An AppImage has no entry of its own the windows' app id names: it writes one.
        assert!(wanted(false, false, env(&[("APPIMAGE", "/a/T.AppImage")])));
    }

    #[test]
    fn an_appimage_s_own_entry_in_its_mount_is_not_an_installers() {
        let root = scratch("appimage-mount");
        let mount = root.join("tmp/.mount_TermpaXYZ");
        let bundled = mount.join("usr/share/applications/Termpaper.desktop");
        std::fs::create_dir_all(bundled.parent().unwrap()).unwrap();
        std::fs::write(
            &bundled,
            "[Desktop Entry]
Exec=termpaper
",
        )
        .unwrap();
        // As the AppImage's launcher has it: its mount's usr/share first (twice, with and without a slash).
        let dirs = [
            mount.join("usr/share/"),
            mount.join("usr/share"),
            root.join("usr/share"),
        ];
        let mut at = places(&root);
        at.data_dirs = dirs.to_vec();
        let at = at.without(Some(&mount));
        assert_eq!(at.data_dirs, vec![root.join("usr/share")]);
        let image = Path::new("/home/me/Applications/Termpaper.AppImage");
        assert_eq!(ensure(image, &at).unwrap(), Outcome::Written);
        // Not an AppImage run: as they are.
        assert_eq!(places(&root).without(None), places(&root));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_appimage_s_entry_runs_its_file_not_its_mounted_program() {
        let current = PathBuf::from("/tmp/.mount_TermpaXYZ/usr/bin/termpaper");
        assert_eq!(
            program(
                current.clone(),
                env(&[("APPIMAGE", "/home/me/Apps/T.AppImage")])
            ),
            PathBuf::from("/home/me/Apps/T.AppImage")
        );
        assert_eq!(program(current.clone(), env(&[])), current);
        assert_eq!(
            program(current.clone(), env(&[("APPIMAGE", "rel.AppImage")])),
            current
        );
        assert_eq!(program(current.clone(), env(&[("APPIMAGE", "")])), current);
    }

    #[test]
    fn beside_an_appimage_tool_s_entry_for_the_same_file_it_is_hidden_from_the_menu() {
        let root = scratch("appimage-tool");
        let at = places(&root);
        let image = Path::new("/home/me/Applications/Termpaper_0.1.0_amd64.AppImage");
        let apps = at.data_home.join("applications");
        std::fs::create_dir_all(&apps).unwrap();
        // A tool's entry for another file: no reason to hide.
        let other = apps.join("appimagekit_0123-Other.desktop");
        std::fs::write(
            &other,
            "[Desktop Entry]\nExec=/home/me/Applications/Other.AppImage\n",
        )
        .unwrap();
        assert_eq!(ensure(image, &at).unwrap(), Outcome::Written);
        let own = apps.join("termpaper.desktop");
        assert!(!std::fs::read_to_string(&own).unwrap().contains("NoDisplay"));
        // AppImageLauncher's for this one: the windows' entry is still written (the desktop takes their
        // icon from it), out of the menu.
        let tool = apps.join("appimagekit_4567-Termpaper.desktop");
        let theirs = "[Desktop Entry]\nName=Termpaper\nExec=/home/me/Applications/Termpaper_0.1.0_amd64.AppImage %U\n";
        std::fs::write(&tool, theirs).unwrap();
        assert_eq!(ensure(image, &at).unwrap(), Outcome::Written);
        let text = std::fs::read_to_string(&own).unwrap();
        assert!(text.lines().any(|l| l == "NoDisplay=true"), "{text}");
        assert!(text.lines().any(|l| l == "Icon=termpaper"), "{text}");
        assert_eq!(std::fs::read_to_string(&tool).unwrap(), theirs);
        assert_eq!(ensure(image, &at).unwrap(), Outcome::Current);
        // The tool's entry gone (the AppImage taken out of it): in the menu again.
        std::fs::remove_file(&tool).unwrap();
        assert_eq!(ensure(image, &at).unwrap(), Outcome::Written);
        assert!(!std::fs::read_to_string(&own).unwrap().contains("NoDisplay"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn is_never_written_for_another_identity() {
        assert!(own_identity("com.termpaper.app"));
        // The install tests' identity, installed or run in place: never Termpaper's entry.
        assert!(!own_identity("com.termpaper.installtest"));
    }
}

#[cfg(test)]
mod package_tests {
    /// The packages' entries declare what a build run in place writes.
    #[test]
    fn the_packages_entries_declare_the_launchers_options() {
        for file in ["linux/termpaper.desktop", "linux/flatpak/app.desktop"] {
            let text = std::fs::read_to_string(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file),
            )
            .unwrap();
            for line in super::TERMINAL_KEYS.lines() {
                assert!(
                    text.lines().any(|l| l == line),
                    "{line} missing from {file}"
                );
            }
        }
    }
}
