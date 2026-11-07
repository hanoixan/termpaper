//! Window sets: windows saved together under a name, in `window-sets/<name>.json`, and loaded together
//! (src/window-sets.ts). The frontend chooses each window's content; this module keeps the file whole
//! while every window of a set writes its own part of it. Each change is a read, a merge (of one
//! window's entry, or of the set's own fields) and an atomic write, one at a time, so two windows
//! saving at once never lose each other's change.
//!
//! A set's file: `{"version": 1, "name", "autoUpdate", "lastLoaded", "windows": [{"member", ...}]}`,
//! each window's entry its layout and history as a window's session file has them, under the id it has
//! in the set (`member`). Written with sorted keys and two-space indentation, as the frontend writes
//! its files.

use crate::config::{self, ConfigError};
use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The folder under the data folder.
pub const DIR: &str = "window-sets";

/// One change to a set's file at a time, whichever window makes it.
static CHANGING: Mutex<()> = Mutex::new(());

/// A set, as the launch window and the window set manager list it.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetSummary {
    pub name: String,
    /// When it was last loaded (or made), ms since 1970; 0 if unknown.
    pub last_loaded: u64,
    pub auto_update: bool,
    /// Its windows' titles: each window's tabs' labels.
    pub windows: Vec<Vec<String>>,
}

/// `window-sets/<name>.json`, for a name that is a plain one (`config::is_safe_relative`).
fn set_path(dir: &Path, name: &str) -> Result<PathBuf, ConfigError> {
    config::resolve_in(dir, &format!("{DIR}/{name}.json"))
}

/// `value` with every object's keys in order, at every level: the bytes the frontend's
/// `stableStringify` gives, whatever order serde_json keeps keys in.
fn sorted(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(String, Value)> = map.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Object(entries.into_iter().map(|(k, v)| (k, sorted(v))).collect())
        }
        Value::Array(items) => Value::Array(items.into_iter().map(sorted).collect()),
        other => other,
    }
}

fn text(value: Value) -> String {
    let mut out = serde_json::to_string_pretty(&sorted(value)).unwrap_or_default();
    out.push('\n');
    out
}

/// A set's file, parsed: None if there is none; an error if it is not a set's.
fn read_set(path: &Path) -> Result<Option<Map<String, Value>>, ConfigError> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    match serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
        Ok(Value::Object(map)) if map.get("windows").is_some_and(Value::is_array) => Ok(Some(map)),
        _ => Err(ConfigError::InvalidPath(format!(
            "{} is not a window set",
            path.display()
        ))),
    }
}

/// A window entry's titles: its tabs' labels (their `title`, else `shellName`).
fn titles(window: &Value) -> Vec<String> {
    let tabs = window
        .pointer("/layout/tabs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    tabs.iter()
        .filter_map(|t| {
            t.get("title")
                .or_else(|| t.get("shellName"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect()
}

/// Every set in the folder, by name (its file's), in no particular order; a file that is not a set's
/// is left out.
pub fn list_in(dir: &Path) -> Vec<SetSummary> {
    config::json_names(&dir.join(DIR))
        .into_iter()
        .filter_map(|name| {
            let map = read_set(&set_path(dir, &name).ok()?).ok()??;
            let windows = map["windows"]
                .as_array()
                .map(|w| w.iter().map(titles).collect())
                .unwrap_or_default();
            Some(SetSummary {
                last_loaded: map.get("lastLoaded").and_then(Value::as_u64).unwrap_or(0),
                auto_update: map
                    .get("autoUpdate")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                windows,
                name,
            })
        })
        .collect()
}

/// A new, empty set, auto-updated, loaded `now`. An error if the name is taken (or not a plain one).
pub fn create_in(dir: &Path, name: &str, now: u64) -> Result<(), ConfigError> {
    let _one = crate::session::lock(&CHANGING);
    let path = set_path(dir, name)?;
    if path.exists() {
        return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists).into());
    }
    let set = serde_json::json!({ "version": 1, "name": name, "autoUpdate": true, "lastLoaded": now, "windows": [] });
    Ok(config::write_atomic(&path, &text(set))?)
}

/// Window `window` (an object with its `member` id) into the set: its entry's fields replaced by those
/// it has (the rest kept: a layout saved without its history keeps the history saved before), or a new
/// entry. False if the set is gone (deleted: the window is a free one now).
pub fn put_window_in(dir: &Path, name: &str, window: Value) -> Result<bool, ConfigError> {
    let Value::Object(fields) = window else {
        return Err(ConfigError::InvalidPath(
            "a window set's window is not an object".into(),
        ));
    };
    let Some(member) = fields
        .get("member")
        .and_then(Value::as_str)
        .map(str::to_string)
    else {
        return Err(ConfigError::InvalidPath(
            "a window set's window has no member id".into(),
        ));
    };
    let _one = crate::session::lock(&CHANGING);
    let path = set_path(dir, name)?;
    let Some(mut set) = read_set(&path)? else {
        return Ok(false);
    };
    let windows = set
        .get_mut("windows")
        .and_then(Value::as_array_mut)
        .expect("read_set: windows");
    match windows
        .iter_mut()
        .find(|w| w.get("member").and_then(Value::as_str) == Some(&member))
    {
        Some(Value::Object(entry)) => entry.extend(fields),
        _ => windows.push(Value::Object(fields)),
    }
    config::write_atomic(&path, &text(Value::Object(set)))?;
    Ok(true)
}

/// The set's own fields changed: auto-update, when it was last loaded. False if the set is gone.
pub fn set_fields_in(
    dir: &Path,
    name: &str,
    auto_update: Option<bool>,
    last_loaded: Option<u64>,
) -> Result<bool, ConfigError> {
    let _one = crate::session::lock(&CHANGING);
    let path = set_path(dir, name)?;
    let Some(mut set) = read_set(&path)? else {
        return Ok(false);
    };
    if let Some(on) = auto_update {
        set.insert("autoUpdate".into(), Value::Bool(on));
    }
    if let Some(at) = last_loaded {
        set.insert("lastLoaded".into(), Value::from(at));
    }
    config::write_atomic(&path, &text(Value::Object(set)))?;
    Ok(true)
}

/// A set name made of a file's: its characters that a set name may not have become `-`, cut to 64.
fn name_of_file(stem: &str) -> String {
    let plain: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .take(64)
        .collect();
    let plain = plain.trim().trim_start_matches(['-', '_']).to_string();
    if plain.is_empty() {
        "window set".to_string()
    } else {
        plain
    }
}

/// The set a picked file is: its name, if the file is in the folder; else the file copied into the
/// folder (a set brought from elsewhere), under its own name or, if that is taken, the first of
/// "<name> 2", "<name> 3"... that is not.
pub fn take_picked_in(dir: &Path, picked: &Path) -> Result<String, ConfigError> {
    let folder = dir.join(DIR);
    let same = |a: &Path, b: &Path| match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    let stem = picked
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    if picked.parent().is_some_and(|p| same(p, &folder)) && set_path(dir, &stem).is_ok() {
        read_set(picked)?.ok_or_else(|| ConfigError::InvalidPath(picked.display().to_string()))?;
        return Ok(stem);
    }
    let mut set =
        read_set(picked)?.ok_or_else(|| ConfigError::InvalidPath(picked.display().to_string()))?;
    let _one = crate::session::lock(&CHANGING);
    let base = name_of_file(&stem);
    let name = (1..1000)
        .map(|n| {
            if n == 1 {
                base.clone()
            } else {
                format!("{base} {n}")
            }
        })
        .find(|n| set_path(dir, n).is_ok_and(|p| !p.exists()))
        .ok_or_else(|| ConfigError::Io(std::io::Error::from(std::io::ErrorKind::AlreadyExists)))?;
    set.insert("name".into(), Value::String(name.clone()));
    config::write_atomic(&set_path(dir, &name)?, &text(Value::Object(set)))?;
    Ok(name)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn blocking<T: Send + 'static>(
    app: &tauri::AppHandle,
    io: impl FnOnce(&Path) -> Result<T, ConfigError> + Send + 'static,
) -> Result<T, String> {
    let dir = config::data_dir(app)?;
    tauri::async_runtime::spawn_blocking(move || io(&dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(String::from)
}

/// The sets, as `list_in` reads them.
#[tauri::command]
pub async fn window_sets_list(app_handle: tauri::AppHandle) -> Result<Vec<SetSummary>, String> {
    blocking(&app_handle, |dir| Ok(list_in(dir))).await
}

#[tauri::command]
pub async fn window_set_create(app_handle: tauri::AppHandle, name: String) -> Result<(), String> {
    blocking(&app_handle, move |dir| create_in(dir, &name, now_ms())).await
}

#[tauri::command]
pub async fn window_set_put_window(
    app_handle: tauri::AppHandle,
    name: String,
    window: Value,
) -> Result<bool, String> {
    blocking(&app_handle, move |dir| put_window_in(dir, &name, window)).await
}

/// Auto-update turned on or off; `loaded` stamps the set as loaded now.
#[tauri::command]
pub async fn window_set_fields(
    app_handle: tauri::AppHandle,
    name: String,
    auto_update: Option<bool>,
    loaded: Option<bool>,
) -> Result<bool, String> {
    let at = loaded.unwrap_or(false).then(now_ms);
    blocking(&app_handle, move |dir| {
        set_fields_in(dir, &name, auto_update, at)
    })
    .await
}

/// A set's file, picked in the system's dialog (`file_dialog`) in the sets' folder: the set's name
/// (see `take_picked_in`), or None for a cancel.
#[tauri::command]
pub async fn pick_window_set(
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    let folder = config::data_dir(&app_handle)?.join(DIR);
    // It opens in the folder, made if there is none yet.
    let _ = fs::create_dir_all(&folder);
    let Some(picked) =
        crate::file_dialog::pick_file(window, Some(folder), &crate::file_dialog::WINDOW_SETS).await
    else {
        return Ok(None);
    };
    blocking(&app_handle, move |dir| take_picked_in(dir, &picked))
        .await
        .map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("termpaper-window-sets-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(dir: &Path, name: &str) -> Value {
        serde_json::from_str(&fs::read_to_string(set_path(dir, name).unwrap()).unwrap()).unwrap()
    }

    #[test]
    fn a_new_set_is_empty_auto_updated_and_its_name_taken_once() {
        let dir = scratch();
        create_in(&dir, "casement 3", 1234).unwrap();
        let set = read(&dir, "casement 3");
        assert_eq!(
            set,
            serde_json::json!({ "version": 1, "name": "casement 3", "autoUpdate": true, "lastLoaded": 1234, "windows": [] })
        );
        assert!(create_in(&dir, "casement 3", 5).is_err());
        assert!(create_in(&dir, "../x", 5).is_err());
        // Sorted keys, two spaces, a final newline: as stableStringify writes.
        let raw = fs::read_to_string(set_path(&dir, "casement 3").unwrap()).unwrap();
        assert!(
            raw.starts_with("{\n  \"autoUpdate\": true,\n  \"lastLoaded\": 1234,\n"),
            "{raw}"
        );
        assert!(raw.ends_with("}\n"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn each_window_writes_its_own_entry_keeping_the_others_and_what_it_left_out() {
        let dir = scratch();
        create_in(&dir, "s", 1).unwrap();
        let a = serde_json::json!({ "member": "a", "layout": { "tabs": [{ "title": "build", "shellName": "cmd" }] }, "scrollback": { "p1": "old" } });
        assert!(put_window_in(&dir, "s", a).unwrap());
        assert!(put_window_in(
            &dir,
            "s",
            serde_json::json!({ "member": "b", "layout": { "tabs": [{ "shellName": "bash" }] } })
        )
        .unwrap());
        // A's layout again, without its history: the history saved before stays.
        assert!(put_window_in(
            &dir,
            "s",
            serde_json::json!({ "member": "a", "layout": { "tabs": [] } })
        )
        .unwrap());
        let set = read(&dir, "s");
        let windows = set["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0]["layout"]["tabs"], serde_json::json!([]));
        assert_eq!(windows[0]["scrollback"]["p1"], "old");
        assert_eq!(windows[1]["member"], "b");
        assert!(put_window_in(&dir, "s", serde_json::json!({ "layout": {} })).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_window_of_a_deleted_set_writes_nothing() {
        let dir = scratch();
        assert!(!put_window_in(&dir, "gone", serde_json::json!({ "member": "a" })).unwrap());
        assert!(!set_fields_in(&dir, "gone", Some(false), None).unwrap());
        assert!(!set_path(&dir, "gone").unwrap().exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn its_fields_change_and_it_is_listed_with_its_windows_titles() {
        let dir = scratch();
        create_in(&dir, "pane 1", 10).unwrap();
        put_window_in(&dir, "pane 1", serde_json::json!({ "member": "a", "layout": { "tabs": [{ "title": "build", "shellName": "cmd" }, { "shellName": "bash" }] } })).unwrap();
        set_fields_in(&dir, "pane 1", Some(false), Some(99)).unwrap();
        fs::write(dir.join(DIR).join("not a set.json"), "[]").unwrap();
        assert_eq!(
            list_in(&dir),
            vec![SetSummary {
                name: "pane 1".into(),
                last_loaded: 99,
                auto_update: false,
                windows: vec![vec!["build".into(), "bash".into()]]
            }]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_set_picked_in_the_folder_is_itself_and_one_from_elsewhere_is_copied_in_under_a_free_name()
    {
        let dir = scratch();
        create_in(&dir, "view 1", 1).unwrap();
        assert_eq!(
            take_picked_in(&dir, &set_path(&dir, "view 1").unwrap()).unwrap(),
            "view 1"
        );
        let elsewhere = dir.join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        let file = elsewhere.join("view 1.json");
        fs::write(
            &file,
            r#"{"version":1,"name":"x","windows":[{"member":"a"}]}"#,
        )
        .unwrap();
        assert_eq!(take_picked_in(&dir, &file).unwrap(), "view 1 2");
        assert_eq!(read(&dir, "view 1 2")["name"], "view 1 2");
        assert_eq!(read(&dir, "view 1 2")["windows"][0]["member"], "a");
        let odd = elsewhere.join("my.set.json");
        fs::write(&odd, r#"{"windows":[]}"#).unwrap();
        assert_eq!(take_picked_in(&dir, &odd).unwrap(), "my-set");
        let junk = elsewhere.join("junk.json");
        fs::write(&junk, "{}").unwrap();
        assert!(take_picked_in(&dir, &junk).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
