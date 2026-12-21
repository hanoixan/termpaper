//! The shells Termpaper offers (shell_config.rs: the shipped shells file and the user's own) and the
//! one a pane starts when none is named.

use crate::shell_config::{self, Shell, UserFile};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The user's shells file in the config folder, unless Settings' Shells file names another.
pub const USER_FILE: &str = "shells.json";

/// The shells offered, and what was wrong with the files they came from.
pub struct Listing {
    pub shells: Vec<Shell>,
    pub problems: Vec<String>,
    /// The user's shells file (Settings' Shells file, else the config folder's), read or not.
    pub user_file: Option<PathBuf>,
    pub user_file_exists: bool,
    /// The installed shipped file read, or None for the built-in copy.
    pub shipped_file: Option<PathBuf>,
    /// The recipe shells (shell_config.rs `recipe_shells`): a name a recipe's code block gives, its programs.
    pub recipe_shells: std::collections::BTreeMap<String, Vec<String>>,
}

/// The shells offered now: the shipped file installed with Termpaper (else its built-in copy) and the
/// user's, read afresh each time, so an edit to either applies at the next menu.
pub fn list(app: &tauri::AppHandle) -> Listing {
    let data = crate::config::data_dir(app).ok();
    let user_file = data.as_deref().map(user_file_in);
    let mut listing = load(shipped_file(app), user_file);
    if let Some(data) = &data {
        made_icons(&mut listing.shells, &data.join(crate::shell_icon::DIR));
    }
    listing
}

/// Each shell with no icon of its own (none named, or the one named cannot be used: `load`) takes the one
/// made from its name, in `dir` (the config folder's `shell-icons`): written the first time, or should the
/// file be gone, else used as it is (shell_icon.rs). One that cannot be written shows the page's stand-in.
pub fn made_icons(shells: &mut [Shell], dir: &Path) {
    for shell in shells.iter_mut().filter(|s| s.icon_file.is_none()) {
        match crate::shell_icon::ensure(dir, &shell.name, &shell.id, &shell.command) {
            Ok(path) => shell.icon_file = Some(path),
            Err(e) => {
                static SAID: std::sync::Once = std::sync::Once::new();
                SAID.call_once(|| {
                    crate::applog::warn(&format!(
                        "shells: could not write an icon in {}: {e}",
                        dir.display()
                    ))
                });
            }
        }
    }
}

/// `list` from these files.
pub fn load(shipped_file: Option<PathBuf>, user_file: Option<PathBuf>) -> Listing {
    let installed = shipped_file
        .as_ref()
        .and_then(|p| std::fs::read_to_string(p).ok().map(|t| (p.clone(), t)));
    let (shipped_text, shipped_label) = match &installed {
        Some((path, text)) => (text.as_str(), path.display().to_string()),
        None => (shell_config::BUILT_IN, "the built-in shells".to_string()),
    };
    let (user, user_file_exists) = match &user_file {
        None => (UserFile::None, false),
        Some(path) => match std::fs::read_to_string(path) {
            Ok(text) => (UserFile::Text(text), true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (UserFile::None, false),
            Err(e) => (UserFile::Unreadable(e.to_string()), true),
        },
    };
    let user_label = user_file
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| USER_FILE.to_string());
    // Icons are relative to the folder of the file that names them; the built-in copy has none.
    let shipped_dir = installed.as_ref().and_then(|(p, _)| p.parent());
    let user_dir = user_file.as_deref().and_then(Path::parent);
    let user_text = match &user {
        UserFile::Text(text) => Some(text.as_str()),
        _ => None,
    };
    let (recipe_shells, mut recipe_problems) =
        shell_config::recipe_shells(shipped_text, user_text, &user_label);
    let files = shell_config::Files {
        shipped: shipped_text,
        shipped_label: &shipped_label,
        shipped_dir,
        user,
        user_label: &user_label,
        user_dir,
        made: crate::ssh_hosts::from_home(user_dir),
    };
    let (shells, mut problems) = shell_config::load(
        files,
        shell_config::PLATFORM,
        locate,
        shell_config::check_icon,
    );
    problems.append(&mut recipe_problems);
    report(&problems);
    Listing {
        shells,
        problems,
        user_file,
        user_file_exists,
        shipped_file: installed.map(|(p, _)| p),
        recipe_shells,
    }
}

/// The problems in the log when they change: once, not at every menu.
fn report(problems: &[String]) {
    static LAST: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let mut last = LAST.lock().unwrap_or_else(crate::applog::recovered);
    if last.as_slice() == problems {
        return;
    }
    for problem in problems.iter().filter(|p| !last.contains(p)) {
        crate::applog::warn(&format!("shells: {problem}"));
    }
    if problems.is_empty() {
        crate::applog::info("shells: the shells files have no problems now");
    }
    *last = problems.to_vec();
}

/// The shipped shells file installed with Termpaper: in its resources' `shells` folder, else beside
/// the program (a development build in a target folder not named `target`); None when neither has it.
fn shipped_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let resources = app.path().resource_dir().ok();
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    resources
        .into_iter()
        .chain(beside)
        .map(|d| d.join("shells").join(USER_FILE))
        .find(|p| p.is_file())
}

/// The user's shells file for the config folder `dir`: settings.json's `shellsFile` when it names one
/// (`~` is the home folder; a relative path is the config folder's), else `dir`'s shells.json.
pub fn user_file_in(dir: &Path) -> PathBuf {
    let named = std::fs::read_to_string(dir.join(crate::config::SETTINGS_FILE))
        .ok()
        .and_then(|text| shells_file_setting(&text));
    match named {
        Some(path) => user_path(&path, dir, home_dir().as_deref()),
        None => dir.join(USER_FILE),
    }
}

/// settings.json's `shellsFile`, when it is text that is not blank.
pub fn shells_file_setting(json: &str) -> Option<String> {
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    let v = serde_json::from_str::<serde_json::Value>(json).ok()?;
    let path = v.get("shellsFile")?.as_str()?.trim();
    (!path.is_empty()).then(|| path.to_string())
}

/// The path Settings' Shells file names: `~` and `~/...` in `home`; relative ones in `dir`.
fn user_path(path: &str, dir: &Path, home: Option<&Path>) -> PathBuf {
    let expanded = match (path.strip_prefix('~'), home) {
        (Some(""), Some(home)) => home.to_path_buf(),
        (Some(rest), Some(home)) if rest.starts_with('/') || rest.starts_with('\\') => {
            home.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(path),
    };
    if expanded.is_absolute() {
        expanded
    } else {
        dir.join(expanded)
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
}

/// Where `command` is: its full path when it is found, else None. A bare name is looked for on PATH;
/// a path (or `~/...`) is checked. In the Flatpak the shells are the host's (flatpak.rs), not the runtime's.
fn locate(command: &str) -> Option<String> {
    let command = command.trim();
    let is_path = command.contains('/') || (cfg!(windows) && command.contains('\\'));
    if is_path {
        let path = match command.strip_prefix("~/") {
            Some(rest) => home_dir()?.join(rest),
            None => PathBuf::from(command),
        };
        let there = if crate::flatpak::sandboxed() {
            crate::flatpak::host_has(&path)
        } else {
            path.exists()
        };
        return there.then(|| path.to_string_lossy().into_owned());
    }
    if crate::flatpak::sandboxed() {
        return ["/usr/local/bin", "/usr/bin", "/bin"]
            .iter()
            .map(|dir| Path::new(dir).join(command))
            .find(|p| crate::flatpak::host_has(p))
            .map(|p| p.to_string_lossy().into_owned());
    }
    let found = which::which(command).ok()?;
    // The first match on PATH, as Bash was offered before shells files (System32's is the WSL launcher,
    // the others Git Bash, and collapsing tells them apart by it: src/collapse.ts).
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    let first = resolve_on_path(command, &path_var, |p| p.is_file());
    Some(if first != command {
        first
    } else {
        found.to_string_lossy().into_owned()
    })
}

/// A shell's icon file as a `data:` URL the page shows as an image: only a file a shells file names
/// (`Shell::icon_file`, checked by `shell_config::check_icon`) or one made for the shell (`made_icons`),
/// never a path the page asks for. None when it cannot be read now: the page shows its stand-in.
pub fn icon_data_url(path: &Path) -> Option<String> {
    use base64::Engine as _;
    let kind = shell_config::icon_type(path)?;
    // The size checked before the read, so a file grown huge since it was checked is not read whole.
    if std::fs::metadata(path).ok()?.len() > shell_config::ICON_MAX_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() as u64 > shell_config::ICON_MAX_BYTES {
        return None;
    }
    Some(format!(
        "data:{kind};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// What a pane given `reference` (a shell's, or a path from `--shell` or an older file) starts.
pub struct Launch {
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub cwd: Option<String>,
    /// An SSH host's options (ssh_hosts.rs): its args are made from them for the pane.
    pub ssh: Option<shell_config::Ssh>,
}

/// The launch for `reference`: the listed shell it names (shell_config::launch_for), else its command
/// alone, as every pane started before shells files.
pub fn launch_for(app: &tauri::AppHandle, reference: &str) -> Launch {
    let (command, id) = shell_config::split_reference(reference);
    let listing = list(app);
    match shell_config::launch_for(&listing.shells, reference) {
        Some(shell) => Launch {
            command: shell.command.clone(),
            args: shell.args.clone(),
            env: shell.env.clone(),
            cwd: shell.cwd.clone(),
            ssh: shell.ssh.clone(),
        },
        None => {
            // A path with a "#" of its own (`/opt/c#sh`) is no `command#id`: started whole.
            let command = if id.is_some() && Path::new(reference).is_file() {
                reference
            } else {
                if let Some(id) = id {
                    crate::applog::warn(&format!(
                        "shells: no shell \"{id}\" now: the pane starts {command} alone"
                    ));
                }
                command
            };
            Launch {
                command: command.to_string(),
                args: Vec::new(),
                env: Vec::new(),
                cwd: None,
                ssh: None,
            }
        }
    }
}

/// `name`'s first match in the folders of `path_var` (a PATH value), as a full
/// path, or `name` itself when no folder has it.
pub fn resolve_on_path(
    name: &str,
    path_var: &std::ffi::OsStr,
    exists: impl Fn(&std::path::Path) -> bool,
) -> String {
    std::env::split_paths(path_var)
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(name))
        .find(|candidate| exists(candidate))
        .map(|found| found.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string())
}

pub fn detect_shell() -> String {
    #[cfg(unix)]
    {
        // In the Flatpak, SHELL is the sandbox's /bin/sh: the user's own is the host's login shell.
        if crate::flatpak::sandboxed() {
            if let Some(shell) = crate::flatpak::host_login_shell() {
                return shell;
            }
        }
        std::env::var("SHELL").unwrap_or_else(|_| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".to_string()
            } else {
                "/bin/bash".to_string()
            }
        })
    }

    #[cfg(windows)]
    {
        for candidate in &["pwsh.exe", "powershell.exe", "cmd.exe"] {
            if which::which(candidate).is_ok() {
                return candidate.to_string();
            }
        }
        "cmd.exe".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::{load, resolve_on_path, shells_file_setting, user_file_in, user_path, USER_FILE};
    use std::path::{Path, PathBuf};

    fn temp_dir() -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("termpaper-shells-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_shipped_shells_icons_are_made_on_first_use_and_come_as_data_urls() {
        let shipped = Path::new(env!("CARGO_MANIFEST_DIR")).join("shells");
        let file = shipped.join(if cfg!(windows) {
            "windows.json"
        } else {
            "linux.json"
        });
        let mut listing = load(Some(file), None);
        assert!(listing.problems.is_empty(), "{:?}", listing.problems);
        assert!(listing.shells.iter().all(|s| s.icon_file.is_none()));
        let dir = temp_dir().join(crate::shell_icon::DIR);
        super::made_icons(&mut listing.shells, &dir);
        for shell in &listing.shells {
            let icon = shell.icon_file.as_deref().expect("a made icon");
            assert_eq!(
                icon,
                dir.join(crate::shell_icon::file_name(&shell.name)),
                "{}",
                shell.name
            );
            let url = super::icon_data_url(icon).expect("read");
            assert!(url.starts_with("data:image/svg+xml;base64,"), "{url}");
            let svg = std::fs::read_to_string(icon).unwrap();
            assert_eq!(
                svg.trim_end(),
                crate::shell_icon::icon_for(&shell.name, &shell.id, &shell.command).svg
            );
        }
        assert_eq!(super::icon_data_url(&dir.join("none.svg")), None);
        assert_eq!(super::icon_data_url(&shipped.join("windows.json")), None);
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn a_users_icon_wins_and_a_missing_one_takes_a_made_one() {
        let dir = temp_dir();
        std::fs::write(
            dir.join("mine.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
        )
        .unwrap();
        let user = dir.join("shells.json");
        std::fs::write(
            &user,
            r#"{ "shells": [
                { "id": "mine", "name": "Mine", "command": "mine-shell", "icon": "mine.svg", "onlyIfFound": false },
                { "id": "gone", "name": "Gone Icon", "command": "gone-shell", "icon": "gone.svg", "onlyIfFound": false },
                { "id": "plain", "name": "Plain Shell", "command": "plain-shell", "onlyIfFound": false }
            ] }"#,
        )
        .unwrap();
        let mut listing = load(None, Some(user));
        // The missing icon is a problem, as before; the shell still gets one.
        assert_eq!(listing.problems.len(), 1, "{:?}", listing.problems);
        let made = dir.join(crate::shell_icon::DIR);
        super::made_icons(&mut listing.shells, &made);
        let file = |id: &str| {
            listing
                .shells
                .iter()
                .find(|s| s.id == id)
                .unwrap()
                .icon_file
                .clone()
                .unwrap()
        };
        assert_eq!(file("mine"), dir.join("mine.svg"));
        assert_eq!(file("gone"), made.join("gone-icon.svg"));
        assert_eq!(file("plain"), made.join("plain-shell.svg"));
        assert!(!made.join("mine.svg").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_shells_file_setting_is_text_that_is_not_blank() {
        assert_eq!(
            shells_file_setting(r#"{"shellsFile":"/srv/shells.json"}"#).as_deref(),
            Some("/srv/shells.json")
        );
        assert_eq!(
            shells_file_setting("\u{feff}{\"shellsFile\":\" x.json \"}").as_deref(),
            Some("x.json")
        );
        assert_eq!(shells_file_setting(r#"{"shellsFile":"  "}"#), None);
        assert_eq!(shells_file_setting(r#"{"shellsFile":3}"#), None);
        assert_eq!(shells_file_setting("{}"), None);
        assert_eq!(shells_file_setting("not json"), None);
    }

    #[test]
    fn the_user_file_is_the_config_folders_unless_settings_name_another() {
        let dir = temp_dir();
        assert_eq!(user_file_in(&dir), dir.join(USER_FILE));
        std::fs::write(
            dir.join("settings.json"),
            r#"{"shellsFile":"team/shells.json"}"#,
        )
        .unwrap();
        assert_eq!(user_file_in(&dir), dir.join("team/shells.json"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_named_path_takes_home_and_the_config_folder() {
        let dir = Path::new(if cfg!(windows) {
            r"C:\config"
        } else {
            "/config"
        });
        let home = Path::new(if cfg!(windows) {
            r"C:\Users\me"
        } else {
            "/home/me"
        });
        assert_eq!(
            user_path("~/shells.json", dir, Some(home)),
            home.join("shells.json")
        );
        assert_eq!(user_path("~", dir, Some(home)), home.to_path_buf());
        assert_eq!(
            user_path("mine.json", dir, Some(home)),
            dir.join("mine.json")
        );
        let absolute = if cfg!(windows) {
            r"\\server\share\shells.json"
        } else {
            "/srv/shells.json"
        };
        assert_eq!(
            user_path(absolute, dir, Some(home)),
            PathBuf::from(absolute)
        );
    }

    #[test]
    fn a_user_file_on_disk_adds_its_shells_and_a_bad_one_leaves_the_shipped() {
        let dir = temp_dir();
        let user = dir.join("shells.json");
        // Offered whether or not it is found: the test machine need not have it.
        std::fs::write(
            &user,
            r#"{ "shells": [{ "id": "mine", "name": "Mine", "command": "mine-shell", "args": ["-l"], "onlyIfFound": false }] }"#,
        )
        .unwrap();
        let listing = load(None, Some(user.clone()));
        assert!(listing.problems.is_empty(), "{:?}", listing.problems);
        assert!(listing.user_file_exists);
        let mine = listing.shells.last().unwrap();
        assert_eq!(
            (mine.name.as_str(), mine.reference.as_str()),
            ("Mine", "mine-shell#mine")
        );
        let shipped = load(None, None).shells;
        assert_eq!(&listing.shells[..listing.shells.len() - 1], &shipped[..]);

        std::fs::write(&user, "{ \"shells\": [").unwrap();
        let listing = load(None, Some(user.clone()));
        assert_eq!(listing.shells, shipped);
        assert_eq!(listing.problems.len(), 1);
        assert!(listing.problems[0].contains("not valid JSON"));

        let gone = load(None, Some(dir.join("none.json")));
        assert!(!gone.user_file_exists && gone.problems.is_empty());
        assert_eq!(gone.shells, shipped);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn path_var(dirs: &[&str]) -> std::ffi::OsString {
        std::env::join_paths(dirs).unwrap()
    }

    fn full(dir: &str, name: &str) -> String {
        Path::new(dir).join(name).to_string_lossy().into_owned()
    }

    // Two folders in this platform's own form: off Windows, join_paths refuses
    // a drive path (':' separates PATH entries there).
    #[cfg(windows)]
    const SYSTEM32: &str = r"C:\Windows\System32";
    #[cfg(windows)]
    const GIT_BIN: &str = r"C:\Program Files\Git\bin";
    #[cfg(not(windows))]
    const SYSTEM32: &str = "/usr/bin";
    #[cfg(not(windows))]
    const GIT_BIN: &str = "/opt/git/bin";

    #[test]
    fn resolves_to_the_first_match_on_path() {
        let present = [
            PathBuf::from(full(SYSTEM32, "bash.exe")),
            PathBuf::from(full(GIT_BIN, "bash.exe")),
        ];
        let exists = |p: &Path| present.iter().any(|q| q == p);
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[SYSTEM32, GIT_BIN]), exists),
            full(SYSTEM32, "bash.exe")
        );
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[GIT_BIN, SYSTEM32]), exists),
            full(GIT_BIN, "bash.exe")
        );
    }

    #[test]
    fn skips_folders_without_it() {
        let present = [PathBuf::from(full(GIT_BIN, "bash.exe"))];
        let exists = |p: &Path| present.iter().any(|q| q == p);
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[SYSTEM32, GIT_BIN]), exists),
            full(GIT_BIN, "bash.exe")
        );
    }

    #[test]
    fn keeps_the_bare_name_when_nothing_matches() {
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[SYSTEM32, GIT_BIN]), |_| false),
            "bash.exe"
        );
        assert_eq!(
            resolve_on_path("bash.exe", &path_var(&[]), |_| true),
            "bash.exe"
        );
    }
}
