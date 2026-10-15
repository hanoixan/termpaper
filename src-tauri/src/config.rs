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
    if !is_safe_relative(rel) {
        return Err(format!("Invalid config path: {rel}"));
    }
    Ok(data_dir(app)?.join(rel))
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
    match fs::read_to_string(resolve(&app_handle, &path)?) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn write_config(app_handle: tauri::AppHandle, path: String, data: String) -> Result<(), String> {
    write_atomic(&resolve(&app_handle, &path)?, &data).map_err(|e| e.to_string())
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
            ("settings", dir.join("settings.json")),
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
