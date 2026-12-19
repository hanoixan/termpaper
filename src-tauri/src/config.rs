//! Config and state files under the app data folder: `settings.json`,
//! `presets/<name>.json`, `templates/<name>.json`, `session/<window>.json` and
//! `window-sets/<name>.json` (`window_sets`). The frontend chooses the
//! content and its serialization; this module only resolves paths safely,
//! writes atomically, and reports when the user's files change on disk.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{Emitter, Manager};

/// Why a config file could not be read, written or found. Its text is what the window is told.
#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("Invalid config path: {0}")]
    InvalidPath(String),
    #[error("Invalid config folder: {0}")]
    InvalidFolder(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    /// The app data folder unknown, or the blocking thread lost.
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
}

impl From<ConfigError> for String {
    fn from(e: ConfigError) -> Self {
        e.to_string()
    }
}

/// Settings, sessions, presets and templates: the run's profile's (a self-test run, or --profile), else the user's.
pub fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, ConfigError> {
    if let Some(profile) = crate::self_test::profile() {
        return Ok(crate::self_test::data_dir(profile));
    }
    Ok(app.path().app_data_dir()?)
}

/// True for a relative path of one or two plain segments, such as
/// `settings.json` or `presets/My layout.json`: no `..`, no leading dot,
/// no separators or drive letters inside a segment.
pub fn is_safe_relative(rel: &str) -> bool {
    let segments: Vec<&str> = rel.split('/').collect();
    if segments.is_empty() || segments.len() > 2 {
        return false;
    }
    segments.iter().all(|s| {
        !s.is_empty()
            && !s.starts_with('.')
            && !s.ends_with(' ')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-'))
    })
}

fn resolve(app: &tauri::AppHandle, rel: &str) -> Result<PathBuf, ConfigError> {
    resolve_in(&data_dir(app)?, rel)
}

pub(crate) fn resolve_in(dir: &Path, rel: &str) -> Result<PathBuf, ConfigError> {
    if !is_safe_relative(rel) {
        return Err(ConfigError::InvalidPath(rel.to_string()));
    }
    Ok(dir.join(rel))
}

fn read_in(dir: &Path, rel: &str) -> Result<Option<String>, ConfigError> {
    match fs::read_to_string(resolve_in(dir, rel)?) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn write_in(dir: &Path, rel: &str, data: &str) -> Result<(), ConfigError> {
    Ok(write_atomic(&resolve_in(dir, rel)?, data)?)
}

/// The settings file, read and written through the same checked path as every other config file.
pub const SETTINGS_FILE: &str = "settings.json";

/// `settings.json`, or `{}` when there is none yet. A read refused for a moment (another program has the
/// file open: an editor, a virus scanner) is tried again before it counts as unreadable.
fn read_settings_in(dir: &Path) -> Result<String, ConfigError> {
    let path = resolve_in(dir, SETTINGS_FILE)?;
    let read = || match fs::read_to_string(&path) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    };
    Ok(read_retrying(read, READ_BACKOFF)?.unwrap_or_else(|| "{}".to_string()))
}

/// Settings' detailed log (applog.rs), as settings.json in `dir` has it: read at start and whenever the
/// file changes (`start_watcher`), so a change applies at once. A file that cannot be read or parsed
/// leaves it as it was.
pub fn apply_log_setting(dir: &Path) {
    if let Some(on) = read_settings_in(dir)
        .ok()
        .and_then(|text| crate::applog::detailed_in_settings(&text))
    {
        crate::applog::set_detailed(on);
    }
}

/// How many times a read refused for a moment is tried, and the wait before the next try grows by this.
const READ_ATTEMPTS: u32 = 3;
const READ_BACKOFF: Duration = Duration::from_millis(50);

/// `read`, tried again after an error (not after "there is none", which is an answer), at most
/// `READ_ATTEMPTS` times in all.
fn read_retrying(
    mut read: impl FnMut() -> std::io::Result<Option<String>>,
    backoff: Duration,
) -> std::io::Result<Option<String>> {
    let mut attempt = 1;
    loop {
        match read() {
            Err(_) if attempt < READ_ATTEMPTS => {
                std::thread::sleep(backoff * attempt);
                attempt += 1;
            }
            result => return result,
        }
    }
}

/// Moves an unreadable `settings.json` aside, to `settings.json.bad-<ms since 1970>` (another suffix if
/// that is taken), so the settings in use can be saved without losing it. Its new name; None if there was
/// no file.
fn set_aside_settings_in(dir: &Path, stamp: u128) -> Result<Option<String>, ConfigError> {
    let from = resolve_in(dir, SETTINGS_FILE)?;
    if !from.exists() {
        return Ok(None);
    }
    for n in 0..100 {
        let name = if n == 0 {
            format!("{SETTINGS_FILE}.bad-{stamp}")
        } else {
            format!("{SETTINGS_FILE}.bad-{stamp}-{n}")
        };
        let to = dir.join(&name);
        if to.exists() {
            continue;
        }
        rename_retrying(&from, &to)?;
        return Ok(Some(name));
    }
    Err(ConfigError::Io(std::io::Error::from(
        std::io::ErrorKind::AlreadyExists,
    )))
}

/// Moves `settings.json` aside (set_aside_settings_in): its new name, or null if there was none.
#[tauri::command]
pub async fn set_aside_settings(app_handle: tauri::AppHandle) -> Result<Option<String>, String> {
    let dir = data_dir(&app_handle)?;
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    off_main_thread(move || set_aside_settings_in(&dir, stamp)).await
}

#[tauri::command]
pub fn read_settings(app_handle: tauri::AppHandle) -> Result<String, String> {
    Ok(read_settings_in(&data_dir(&app_handle)?)?)
}

/// Runs `io` (file work) on a blocking thread: commands that touch the disk
/// are async, so the window's main thread never waits on it.
async fn off_main_thread<T: Send + 'static>(
    io: impl FnOnce() -> Result<T, ConfigError> + Send + 'static,
) -> Result<T, String> {
    Ok(tauri::async_runtime::spawn_blocking(io)
        .await
        .map_err(ConfigError::from)??)
}

#[tauri::command]
pub async fn write_settings(app_handle: tauri::AppHandle, data: String) -> Result<(), String> {
    let dir = data_dir(&app_handle)?;
    off_main_thread(move || write_in(&dir, SETTINGS_FILE, &data)).await
}

/// How many times a rename refused because another program has the file
/// open (Windows) is tried; the waits between grow by `RENAME_BACKOFF` each
/// time (about a second in all).
const RENAME_ATTEMPTS: u32 = 10;
const RENAME_BACKOFF: Duration = Duration::from_millis(25);

/// Write `data` to `path` through a temporary file of its own, flushed to
/// disk, and a rename, so neither a crash nor a power cut mid-write leaves a
/// truncated or empty file, and writes at once never mix. A rename refused
/// while another program has the file open is tried again for a moment; if
/// it never goes, the file is left as it was and the temporary file removed.
pub fn write_atomic(path: &Path, data: &str) -> std::io::Result<()> {
    use std::io::Write;
    let parent = path.parent();
    if let Some(parent) = parent {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("json.{}.tmp", uuid::Uuid::new_v4().simple()));
    let written = (|| {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(data.as_bytes())?;
        file.sync_all()?;
        drop(file);
        rename_retrying(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
        return written;
    }
    // The rename itself, on disk (POSIX: the folder's entry).
    #[cfg(unix)]
    if let Some(parent) = parent {
        let _ = fs::File::open(parent).and_then(|dir| dir.sync_all());
    }
    Ok(())
}

fn rename_retrying(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 1;
    loop {
        match fs::rename(from, to) {
            Err(e) if attempt < RENAME_ATTEMPTS && held_by_another_program(&e) => {
                std::thread::sleep(RENAME_BACKOFF * attempt);
                attempt += 1;
            }
            result => return result,
        }
    }
}

/// Windows refuses to replace a file another program has open without
/// delete sharing: access denied, or a sharing or lock violation.
fn held_by_another_program(e: &std::io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

/// A temporary file of `write_atomic` older than this was left by a write
/// that never finished (the app ended mid-write); a younger one may be
/// another instance's write under way (a self-test run beside the app).
const STALE_TEMPORARY: Duration = Duration::from_secs(60);

/// Whether `name` is one of `write_atomic`'s temporary files: `<name>.json.<32 hex>.tmp`.
fn is_temporary(name: &str) -> bool {
    let Some(rest) = name.strip_suffix(".tmp") else {
        return false;
    };
    let Some((stem, id)) = rest.rsplit_once('.') else {
        return false;
    };
    stem.ends_with(".json") && id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Removes the temporary files writes left behind in `dir` and its folders
/// (one level, as config files live); how many. Run at start.
pub fn sweep_temporary_files(dir: &Path) -> usize {
    let mut swept = 0;
    let mut folders = vec![dir.to_path_buf()];
    if let Ok(entries) = fs::read_dir(dir) {
        folders.extend(
            entries
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.is_dir()),
        );
    }
    for folder in folders {
        let Ok(entries) = fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.filter_map(|e| e.ok()) {
            let stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| t.elapsed().unwrap_or_default() > STALE_TEMPORARY)
                .unwrap_or(false);
            if stale
                && is_temporary(&entry.file_name().to_string_lossy())
                && fs::remove_file(entry.path()).is_ok()
            {
                swept += 1;
            }
        }
    }
    swept
}

/// Sets a saved file that cannot be read aside, never deleting it: `<path>.unreadable` (`-2`, `-3`... if
/// that is taken), out of its folder's listing (`json_names`), for a later build or by hand. Its new
/// name; None if there was no file.
fn set_aside_in(dir: &Path, rel: &str) -> Result<Option<String>, ConfigError> {
    let from = resolve_in(dir, rel)?;
    if !from.exists() {
        return Ok(None);
    }
    for n in 1..100 {
        let name = if n == 1 {
            format!("{rel}.unreadable")
        } else {
            format!("{rel}.unreadable-{n}")
        };
        let to = dir.join(&name);
        if to.exists() {
            continue;
        }
        rename_retrying(&from, &to)?;
        return Ok(Some(name));
    }
    Err(ConfigError::Io(std::io::Error::from(
        std::io::ErrorKind::AlreadyExists,
    )))
}

/// Sets a saved file aside (`set_aside_in`): its new name, or null if there was none.
#[tauri::command]
pub async fn set_aside_config(
    app_handle: tauri::AppHandle,
    path: String,
) -> Result<Option<String>, String> {
    let dir = data_dir(&app_handle)?;
    off_main_thread(move || set_aside_in(&dir, &path)).await
}

/// The file's contents, or None if it does not exist.
#[tauri::command]
pub async fn read_config(
    app_handle: tauri::AppHandle,
    path: String,
) -> Result<Option<String>, String> {
    let dir = data_dir(&app_handle)?;
    off_main_thread(move || read_in(&dir, &path)).await
}

/// Writes a config file (see `write_atomic`): a window's history can be
/// megabytes, written and flushed to disk on a blocking thread.
#[tauri::command]
pub async fn write_config(
    app_handle: tauri::AppHandle,
    path: String,
    data: String,
) -> Result<(), String> {
    let dir = data_dir(&app_handle)?;
    off_main_thread(move || write_in(&dir, &path, &data)).await
}

#[tauri::command]
pub async fn delete_config(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = resolve(&app_handle, &path)?;
    off_main_thread(move || match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    })
    .await
}

/// Names (without `.json`) of the JSON files in a config folder, sorted.
#[tauri::command]
pub fn list_config(app_handle: tauri::AppHandle, dir: String) -> Result<Vec<String>, String> {
    if dir.contains('/') || !is_safe_relative(&dir) {
        return Err(ConfigError::InvalidFolder(dir).into());
    }
    Ok(json_names(&data_dir(&app_handle)?.join(dir)))
}

/// Names (without `.md`) of the recipes in `recipes/` (experimental `recipes`: refused while it is off),
/// sorted; none if the folder is not there yet.
#[tauri::command]
pub fn list_recipes(app_handle: tauri::AppHandle) -> Result<Vec<String>, String> {
    if !crate::experimental::enabled("recipes") {
        return Err("recipes are an experimental feature that is off".into());
    }
    Ok(md_names(&data_dir(&app_handle)?.join("recipes")))
}

/// Names (without `.md`) of the markdown files in `dir`, those a config path can name, sorted.
pub(crate) fn md_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
                .filter_map(|e| e.file_name().to_str().map(str::to_string))
                .filter(|n| is_safe_relative(n))
                .filter_map(|n| n.strip_suffix(".md").map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

pub(crate) fn json_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter_map(|e| e.file_name().to_str().map(str::to_string))
                .filter_map(|n| n.strip_suffix(".json").map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

/// What a watched file or folder looked like: its modification time, and its entries' names and
/// modification times.
type Signature = (Option<SystemTime>, Vec<(String, Option<SystemTime>)>);

/// What a watched file or folder looks like now.
fn signature(path: &Path) -> Option<Signature> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta.modified().ok();
    if !meta.is_dir() {
        return Some((mtime, Vec::new()));
    }
    let mut entries: Vec<(String, Option<SystemTime>)> = fs::read_dir(path)
        .ok()?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
        .map(|e| {
            (
                e.file_name().to_string_lossy().into_owned(),
                e.metadata().ok().and_then(|m| m.modified().ok()),
            )
        })
        .collect();
    entries.sort();
    Some((mtime, entries))
}

/// Poll `settings.json`, `presets/`, `templates/`, `window-sets/` and the user's shells file (shell.rs: the
/// config folder's `shells.json`, or the one Settings' Shells file names) once a second and emit
/// `config-changed` with `{"kind": "settings" | "presets" | "templates" | "window-sets" | "shells"}` when one
/// changes, whether edited by hand or written by any window. Windows ignore changes they already have.
pub fn start_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let dir = match data_dir(&app) {
            Ok(dir) => dir,
            Err(e) => {
                crate::applog::error(&format!("config: files not watched for changes: {e}"));
                return;
            }
        };
        let mut watched = [
            ("settings", dir.join(SETTINGS_FILE)),
            ("presets", dir.join("presets")),
            ("templates", dir.join("templates")),
            ("window-sets", dir.join(crate::window_sets::DIR)),
            ("shells", crate::shell::user_file_in(&dir)),
        ];
        const SHELLS: usize = 4;
        let mut last: Vec<_> = watched.iter().map(|(_, p)| signature(p)).collect();
        // A change saved between setup's read and the signatures just taken is applied too.
        apply_log_setting(&dir);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            for i in 0..watched.len() {
                let (kind, path) = &watched[i];
                let now = signature(path);
                if now != last[i] {
                    last[i] = now;
                    if *kind == "settings" {
                        apply_log_setting(&dir);
                    }
                    emit_change(&app, kind);
                    // Settings' Shells file may name another file now: that one is watched from here on.
                    if *kind == "settings" {
                        let shells = crate::shell::user_file_in(&dir);
                        if shells != watched[SHELLS].1 {
                            last[SHELLS] = signature(&shells);
                            watched[SHELLS].1 = shells;
                            emit_change(&app, "shells");
                        }
                    }
                }
            }
        }
    });
}

/// Tells the windows that `kind`'s files changed (`start_watcher`).
fn emit_change(app: &tauri::AppHandle, kind: &str) {
    if let Err(e) = app.emit("config-changed", serde_json::json!({ "kind": kind })) {
        crate::applog::warn(&format!("config: {kind} change not sent: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recipes_are_the_markdown_files_a_config_path_can_name_sorted() {
        let dir = std::env::temp_dir().join(format!("termpaper-recipes-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("sub.md")).unwrap();
        for name in [
            "git status.md",
            "a-b.md",
            ".hidden.md",
            "notes.txt",
            "bad*name.md",
        ] {
            fs::write(dir.join(name), "x").ok();
        }
        assert_eq!(
            md_names(&dir),
            vec!["a-b".to_string(), "git status".to_string()]
        );
        assert!(md_names(&dir.join("missing")).is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_detailed_log_follows_settings_json_and_keeps_its_state_over_a_bad_file() {
        let dir = std::env::temp_dir().join(format!("termpaper-detailed-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let was = crate::applog::detailed();
        write_in(&dir, SETTINGS_FILE, r#"{"detailedLog":true}"#).unwrap();
        apply_log_setting(&dir);
        assert!(crate::applog::detailed());
        assert!(crate::applog::info_enabled());
        // A file that does not parse leaves it as it was.
        write_in(&dir, SETTINGS_FILE, "{ half").unwrap();
        apply_log_setting(&dir);
        assert!(crate::applog::detailed());
        write_in(&dir, SETTINGS_FILE, r#"{"fontSize":14}"#).unwrap();
        apply_log_setting(&dir);
        assert!(!crate::applog::detailed());
        crate::applog::set_detailed(was);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn accepts_plain_relative_paths() {
        assert!(is_safe_relative("settings.json"));
        assert!(is_safe_relative("presets/My layout-2.json"));
        assert!(is_safe_relative(
            "session/0b7c9f3e-1a2b-4c5d-8e9f-001122334455.json"
        ));
    }

    #[test]
    fn refuses_escapes_and_odd_names() {
        for bad in [
            "",
            "../settings.json",
            "presets/../x.json",
            "a/b/c.json",
            ".hidden",
            "presets/",
            "C:\\x.json",
            "presets/a\\b.json",
            "/abs.json",
            "presets/x .json ",
        ] {
            assert!(!is_safe_relative(bad), "{bad:?} should be refused");
        }
    }

    #[test]
    fn a_file_set_aside_is_kept_under_a_name_its_folder_does_not_list() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-aside-test-{}", uuid::Uuid::new_v4()));
        write_in(&dir, "session/w1.json", "{\"version\":2}").unwrap();
        write_in(&dir, "session/w2.json", "{}").unwrap();
        assert_eq!(
            set_aside_in(&dir, "session/w1.json").unwrap().as_deref(),
            Some("session/w1.json.unreadable")
        );
        write_in(&dir, "session/w1.json", "x").unwrap();
        assert_eq!(
            set_aside_in(&dir, "session/w1.json").unwrap().as_deref(),
            Some("session/w1.json.unreadable-2")
        );
        assert_eq!(
            fs::read_to_string(dir.join("session/w1.json.unreadable")).unwrap(),
            "{\"version\":2}"
        );
        assert_eq!(json_names(&dir.join("session")), vec!["w2".to_string()]);
        assert_eq!(set_aside_in(&dir, "session/gone.json").unwrap(), None);
        assert!(set_aside_in(&dir, "../x.json").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn settings_live_at_settings_json_through_the_safe_path() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-settings-test-{}", uuid::Uuid::new_v4()));
        assert_eq!(read_settings_in(&dir).unwrap(), "{}");
        write_in(&dir, SETTINGS_FILE, "{\"a\":1}").unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("settings.json")).unwrap(),
            "{\"a\":1}"
        );
        assert_eq!(read_settings_in(&dir).unwrap(), "{\"a\":1}");
        assert!(is_safe_relative(SETTINGS_FILE));
        assert!(resolve_in(&dir, "../settings.json").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_read_refused_for_a_moment_is_tried_again() {
        let mut tries = 0;
        let read = || {
            tries += 1;
            if tries < 3 {
                Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
            } else {
                Ok(Some("{}".to_string()))
            }
        };
        assert_eq!(
            read_retrying(read, Duration::ZERO).unwrap(),
            Some("{}".to_string())
        );
        assert_eq!(tries, 3);
        // Gone is an answer, not a failure: not tried again.
        let mut tries = 0;
        let gone = || {
            tries += 1;
            Ok(None)
        };
        assert_eq!(read_retrying(gone, Duration::ZERO).unwrap(), None);
        assert_eq!(tries, 1);
        // Refused every time: the error, after READ_ATTEMPTS tries.
        let mut tries = 0;
        let never = || {
            tries += 1;
            Err::<Option<String>, _>(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
        };
        assert!(read_retrying(never, Duration::ZERO).is_err());
        assert_eq!(tries, READ_ATTEMPTS);
    }

    #[test]
    fn an_unreadable_settings_file_is_set_aside_never_deleted() {
        let dir = temp_dir();
        assert_eq!(set_aside_settings_in(&dir, 1700000000123).unwrap(), None);
        write_in(&dir, SETTINGS_FILE, "{ broken").unwrap();
        let aside = set_aside_settings_in(&dir, 1700000000123).unwrap().unwrap();
        assert_eq!(aside, "settings.json.bad-1700000000123");
        assert!(!dir.join(SETTINGS_FILE).exists());
        assert_eq!(fs::read_to_string(dir.join(&aside)).unwrap(), "{ broken");
        // A second one in the same millisecond does not replace the first.
        write_in(&dir, SETTINGS_FILE, "{ again").unwrap();
        let second = set_aside_settings_in(&dir, 1700000000123).unwrap().unwrap();
        assert_ne!(second, aside);
        assert_eq!(fs::read_to_string(dir.join(&aside)).unwrap(), "{ broken");
        assert_eq!(fs::read_to_string(dir.join(&second)).unwrap(), "{ again");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Another program holding the file open without delete sharing (an
    /// editor, a virus scanner, the indexer) refuses the rename for a moment.
    #[cfg(windows)]
    fn hold_open(path: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(path)
            .unwrap()
    }

    fn temp_dir() -> PathBuf {
        std::env::temp_dir().join(format!("termpaper-config-test-{}", uuid::Uuid::new_v4()))
    }

    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect()
    }

    #[cfg(windows)]
    #[test]
    fn a_write_waits_out_another_program_holding_the_file_for_a_moment() {
        let dir = temp_dir();
        let path = dir.join("a.json");
        write_atomic(&path, "one").unwrap();
        let held = hold_open(&path);
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
        });
        write_atomic(&path, "two").unwrap();
        release.join().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        assert!(leftovers(&dir).is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_write_that_cannot_replace_the_file_fails_and_leaves_it_as_it_was() {
        let dir = temp_dir();
        let path = dir.join("a.json");
        write_atomic(&path, "one").unwrap();
        let held = hold_open(&path);
        assert!(write_atomic(&path, "two").is_err());
        drop(held);
        assert_eq!(fs::read_to_string(&path).unwrap(), "one");
        assert!(leftovers(&dir).is_empty(), "{:?}", leftovers(&dir));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn writes_from_many_threads_at_once_leave_one_of_them_whole() {
        let dir = temp_dir();
        let path = dir.join("a.json");
        let writers: Vec<_> = (0..8)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || write_atomic(&path, &i.to_string().repeat(100_000)))
            })
            .collect();
        for w in writers {
            let _ = w.join().unwrap();
        }
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(text.len(), 100_000);
        assert!(
            text.chars().all(|c| c == text.chars().next().unwrap()),
            "a mix of writes"
        );
        assert!(leftovers(&dir).is_empty(), "{:?}", leftovers(&dir));
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Temporary files a write left behind (the app ended mid-write) go at
    /// the next start; ones still being written (fresh) and real files stay.
    #[test]
    fn stale_temporary_files_are_swept_at_start() {
        let dir = temp_dir();
        let session = dir.join("session");
        fs::create_dir_all(&session).unwrap();
        let stale = session.join(format!("w.json.{}.tmp", uuid::Uuid::new_v4().simple()));
        let fresh = dir.join(format!(
            "settings.json.{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        let other = session.join("notes.tmp");
        for f in [&stale, &fresh, &other] {
            fs::write(f, "x").unwrap();
        }
        write_atomic(&session.join("w.json"), "kept").unwrap();
        let old = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options()
            .write(true)
            .open(&stale)
            .unwrap()
            .set_modified(old)
            .unwrap();
        assert_eq!(sweep_temporary_files(&dir), 1);
        assert!(!stale.exists());
        assert!(fresh.exists() && other.exists());
        assert_eq!(fs::read_to_string(session.join("w.json")).unwrap(), "kept");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn atomic_write_replaces_existing_file() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-config-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("presets").join("a.json");
        write_atomic(&path, "one").unwrap();
        write_atomic(&path, "two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        assert_eq!(json_names(&dir.join("presets")), vec!["a".to_string()]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
