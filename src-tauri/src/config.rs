//! Config and state files under the app data folder: `settings.json`,
//! `presets/<name>.json` and `session/<window>.json`. The frontend chooses the
//! content and its serialization; this module only resolves paths safely,
//! writes atomically, and reports when the user's files change on disk.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{Emitter, Manager};

pub fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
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
            && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-'))
    })
}

fn resolve(app: &tauri::AppHandle, rel: &str) -> Result<PathBuf, String> {
    resolve_in(&data_dir(app)?, rel)
}

fn resolve_in(dir: &Path, rel: &str) -> Result<PathBuf, String> {
    if !is_safe_relative(rel) {
        return Err(format!("Invalid config path: {rel}"));
    }
    Ok(dir.join(rel))
}

fn read_in(dir: &Path, rel: &str) -> Result<Option<String>, String> {
    match fs::read_to_string(resolve_in(dir, rel)?) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn write_in(dir: &Path, rel: &str, data: &str) -> Result<(), String> {
    write_atomic(&resolve_in(dir, rel)?, data).map_err(|e| e.to_string())
}

/// The settings file, read and written through the same checked path as every other config file.
pub const SETTINGS_FILE: &str = "settings.json";

/// `settings.json`, or `{}` when there is none yet.
fn read_settings_in(dir: &Path) -> Result<String, String> {
    Ok(read_in(dir, SETTINGS_FILE)?.unwrap_or_else(|| "{}".to_string()))
}

fn write_settings_in(dir: &Path, data: &str) -> Result<(), String> {
    write_in(dir, SETTINGS_FILE, data)
}

#[tauri::command]
pub fn read_settings(app_handle: tauri::AppHandle) -> Result<String, String> {
    read_settings_in(&data_dir(&app_handle)?)
}

#[tauri::command]
pub fn write_settings(app_handle: tauri::AppHandle, data: String) -> Result<(), String> {
    write_settings_in(&data_dir(&app_handle)?, &data)
}

/// Write `data` to `path` through a temporary file and a rename, so a crash
/// mid-write never leaves a truncated file.
pub fn write_atomic(path: &Path, data: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, path)
}

/// The file's contents, or None if it does not exist.
#[tauri::command]
pub fn read_config(app_handle: tauri::AppHandle, path: String) -> Result<Option<String>, String> {
    read_in(&data_dir(&app_handle)?, &path)
}

#[tauri::command]
pub fn write_config(app_handle: tauri::AppHandle, path: String, data: String) -> Result<(), String> {
    write_in(&data_dir(&app_handle)?, &path, &data)
}

#[tauri::command]
pub fn delete_config(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    match fs::remove_file(resolve(&app_handle, &path)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Names (without `.json`) of the JSON files in a config folder, sorted.
#[tauri::command]
pub fn list_config(app_handle: tauri::AppHandle, dir: String) -> Result<Vec<String>, String> {
    if dir.contains('/') || !is_safe_relative(&dir) {
        return Err(format!("Invalid config folder: {dir}"));
    }
    Ok(json_names(&data_dir(&app_handle)?.join(dir)))
}

fn json_names(dir: &Path) -> Vec<String> {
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

/// What a watched file or folder looked like: modification times and names.
fn signature(path: &Path) -> Option<(Option<SystemTime>, Vec<(String, Option<SystemTime>)>)> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta.modified().ok();
    if !meta.is_dir() {
        return Some((mtime, Vec::new()));
    }
    let mut entries: Vec<(String, Option<SystemTime>)> = fs::read_dir(path)
        .ok()?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.metadata().ok().and_then(|m| m.modified().ok())))
        .collect();
    entries.sort();
    Some((mtime, entries))
}

/// Poll `settings.json`, `presets/` and `templates/` once a second and emit
/// `config-changed` with `{"kind": "settings" | "presets" | "templates"}` when one changes, whether edited
/// by hand or written by any window. Windows ignore changes they already have.
pub fn start_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let Ok(dir) = data_dir(&app) else { return };
        let watched = [
            ("settings", dir.join(SETTINGS_FILE)),
            ("presets", dir.join("presets")),
            ("templates", dir.join("templates")),
        ];
        let mut last: Vec<_> = watched.iter().map(|(_, p)| signature(p)).collect();
        loop {
            std::thread::sleep(Duration::from_secs(1));
            for (i, (kind, path)) in watched.iter().enumerate() {
                let now = signature(path);
                if now != last[i] {
                    last[i] = now;
                    let _ = app.emit("config-changed", serde_json::json!({ "kind": kind }));
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_relative_paths() {
        assert!(is_safe_relative("settings.json"));
        assert!(is_safe_relative("presets/My layout-2.json"));
        assert!(is_safe_relative("session/0b7c9f3e-1a2b-4c5d-8e9f-001122334455.json"));
    }

    #[test]
    fn refuses_escapes_and_odd_names() {
        for bad in ["", "../settings.json", "presets/../x.json", "a/b/c.json", ".hidden", "presets/", "C:\\x.json", "presets/a\\b.json", "/abs.json", "presets/x .json "] {
            assert!(!is_safe_relative(bad), "{bad:?} should be refused");
        }
    }

    #[test]
    fn settings_live_at_settings_json_through_the_safe_path() {
        let dir = std::env::temp_dir().join(format!("termpaper-settings-test-{}", uuid::Uuid::new_v4()));
        assert_eq!(read_settings_in(&dir).unwrap(), "{}");
        write_settings_in(&dir, "{\"a\":1}").unwrap();
        assert_eq!(fs::read_to_string(dir.join("settings.json")).unwrap(), "{\"a\":1}");
        assert_eq!(read_settings_in(&dir).unwrap(), "{\"a\":1}");
        assert!(is_safe_relative(SETTINGS_FILE));
        assert!(resolve_in(&dir, "../settings.json").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn atomic_write_replaces_existing_file() {
        let dir = std::env::temp_dir().join(format!("termpaper-config-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("presets").join("a.json");
        write_atomic(&path, "one").unwrap();
        write_atomic(&path, "two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        assert_eq!(json_names(&dir.join("presets")), vec!["a".to_string()]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
