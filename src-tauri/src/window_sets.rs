//! Window sets: windows saved together under a name, in `window-sets/<name>.json`, and loaded together
//! (src/window-sets.ts). The frontend chooses each window's content; this module keeps the file whole
//! while every window of a set writes its own part of it. Each change is a read, a merge (of one
//! window's entry, or of the set's own fields) and an atomic write, one at a time, so two windows
//! saving at once never lose each other's change.
//!
//! A set's file: `{"version": 1, "name", "autoUpdate", "lastLoaded", "windows": [{"member", ...}]}`,
//! each window's entry its layout and history as a window's session file has them, under the id it has
//! in the set (`member`). Written with sorted keys and two-space indentation, as the frontend writes
//! its files. A file bigger than MAX_SET_BYTES, or of a later version, is not read; one picked with
//! Load... from another folder is taken in only once the user has seen what it starts (`Picked`).
//!
//! It also keeps which set each open window is in (`Members`), given before the window is made, so a
//! set loaded while its windows are still opening opens none of them twice.

use crate::config::{self, ConfigError};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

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

/// Whether `name` is a set's name: as src/layout.ts `isValidPresetName` has it (letters, digits, spaces,
/// `-` and `_`, a letter or digit first, at most 64, no space last). A file in the folder with another
/// name is not listed, and Load... takes it as one from elsewhere (renamed by `name_of_file`).
pub fn is_set_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-'))
        && !name.ends_with(' ')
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

/// A set's file is at most this big: a bigger one is not read (its histories are far less).
const MAX_SET_BYTES: u64 = 64 * 1024 * 1024;

/// The set file version this code reads and writes: a newer one is not taken.
const VERSION: u64 = 1;

/// `value` as a set's: an object with its windows, of a version this code knows; else why not.
fn as_set(value: Value, what: &str) -> Result<Map<String, Value>, ConfigError> {
    let not = |why: &str| ConfigError::InvalidPath(format!("{what} {why}"));
    let Value::Object(map) = value else {
        return Err(not("is not a window set"));
    };
    if !map.get("windows").is_some_and(Value::is_array) {
        return Err(not("is not a window set"));
    }
    match map.get("version") {
        None => {}
        Some(v) if v.as_u64() == Some(VERSION) => {}
        Some(_) => return Err(not("is a window set of another version")),
    }
    Ok(map)
}

/// A set's windows (`as_set` has checked they are a list: an error rather than a panic all the same).
fn windows_of(set: &mut Map<String, Value>) -> Result<&mut Vec<Value>, ConfigError> {
    set.get_mut("windows")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| ConfigError::InvalidPath("a window set without its windows".into()))
}

/// A set's file, parsed: None if there is none; an error if it is not a set's, or too big.
fn read_set(path: &Path) -> Result<Option<Map<String, Value>>, ConfigError> {
    match fs::metadata(path) {
        Ok(meta) if meta.len() > MAX_SET_BYTES => {
            return Err(ConfigError::InvalidPath(format!(
                "{} is too big for a window set",
                path.display()
            )))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => {}
    }
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let what = path.display().to_string();
    let value = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}'))
        .map_err(|_| ConfigError::InvalidPath(format!("{what} is not a window set")))?;
    as_set(value, &what).map(Some)
}

/// What the list reads of a set's file: its own fields and its windows' tabs' labels. Every other field
/// (a window's history above all, which can be megabytes) is skipped as it is read, never made a value:
/// a list asked for at each set change in every window parses no history.
#[derive(serde::Deserialize)]
struct Listed {
    version: Option<Value>,
    #[serde(rename = "lastLoaded")]
    last_loaded: Option<Value>,
    #[serde(rename = "autoUpdate")]
    auto_update: Option<Value>,
    windows: Vec<ListedWindow>,
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct ListedWindow {
    layout: ListedLayout,
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct ListedLayout {
    tabs: Vec<ListedTab>,
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct ListedTab {
    title: Option<Value>,
    #[serde(rename = "shellName")]
    shell_name: Option<Value>,
}

/// Set `name`'s summary from its file, as `titles` and `read_set` have it; None for a file that is not a
/// set's (of this version), or too big.
fn summary_of(path: &Path, name: String) -> Option<SetSummary> {
    if fs::metadata(path).ok()?.len() > MAX_SET_BYTES {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let listed: Listed = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    if listed
        .version
        .as_ref()
        .is_some_and(|v| v.as_u64() != Some(VERSION))
    {
        return None;
    }
    let windows = listed
        .windows
        .into_iter()
        .map(|w| {
            w.layout
                .tabs
                .into_iter()
                .filter_map(|t| {
                    t.title
                        .or(t.shell_name)
                        .and_then(|v| v.as_str().map(str::to_string))
                })
                .collect()
        })
        .collect();
    Some(SetSummary {
        last_loaded: listed
            .last_loaded
            .as_ref()
            .and_then(Value::as_u64)
            .unwrap_or(0),
        auto_update: listed
            .auto_update
            .as_ref()
            .and_then(Value::as_bool)
            .unwrap_or(true),
        windows,
        name,
    })
}

/// Every set in the folder, by name (its file's), in no particular order; a file that is not a set's
/// is left out.
pub fn list_in(dir: &Path) -> Vec<SetSummary> {
    config::json_names(&dir.join(DIR))
        .into_iter()
        .filter(|name| is_set_name(name))
        .filter_map(|name| summary_of(&set_path(dir, &name).ok()?, name))
        .collect()
}

/// A new, empty set, auto-updated, loaded `now`. An error if the name is taken (or not a plain one).
pub fn create_in(dir: &Path, name: &str, now: u64) -> Result<(), ConfigError> {
    let _one = crate::session::lock(&CHANGING);
    let path = set_path(dir, name)?;
    if path.exists() {
        return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists).into());
    }
    let set = serde_json::json!({ "version": VERSION, "name": name, "autoUpdate": true, "lastLoaded": now, "windows": [] });
    Ok(config::write_atomic(&path, &text(set))?)
}

/// The set a window leaves as it joins another (`put_window_in`): its name, and the window's id there.
#[derive(Debug, serde::Deserialize)]
pub struct Left {
    pub name: String,
    pub member: String,
}

/// Window `window` (an object with its `member` id) into the set: its entry's fields replaced by those
/// it has (the rest kept: a layout saved without its history keeps the history saved before), or a new
/// entry. False if the set is gone (deleted: the window is a free one now). A window joining this set from
/// another (`left`) is first taken out of that one's file, under the same lock: loading the old set
/// neither opens it again nor counts it. Its old set gone, there is nothing to take it out of.
pub fn put_window_in(
    dir: &Path,
    name: &str,
    window: Value,
    left: Option<&Left>,
) -> Result<bool, ConfigError> {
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
    if let Some(left) = left.filter(|l| l.name != name || l.member != member) {
        let old_path = set_path(dir, &left.name)?;
        if let Some(mut old) = read_set(&old_path)? {
            let windows = windows_of(&mut old)?;
            let before = windows.len();
            windows.retain(|w| w.get("member").and_then(Value::as_str) != Some(&left.member));
            if windows.len() != before {
                config::write_atomic(&old_path, &text(Value::Object(old)))?;
            }
        }
    }
    let path = set_path(dir, name)?;
    let Some(mut set) = read_set(&path)? else {
        return Ok(false);
    };
    let windows = windows_of(&mut set)?;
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
    let plain = plain
        .trim_start_matches(|c: char| !c.is_ascii_alphanumeric())
        .trim_end()
        .to_string();
    if plain.is_empty() {
        "window set".to_string()
    } else {
        plain
    }
}

/// A set picked with Load...: one of the folder's, by name, or one from elsewhere, not yet taken in.
#[derive(Debug, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Picked {
    /// In the sets' folder: loaded as it is.
    InFolder { name: String },
    /// From elsewhere: its contents, shown to the user before anything of it runs (src/launch-popup.ts),
    /// and taken in (`import_in`) only if they say yes. `stem` is the name it would have.
    Elsewhere { stem: String, data: String },
}

/// What a picked file is (`Picked`); an error if it is not a set's, of this version, at most
/// MAX_SET_BYTES.
pub fn picked_in(dir: &Path, picked: &Path) -> Result<Picked, ConfigError> {
    let folder = dir.join(DIR);
    let same = |a: &Path, b: &Path| match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    let stem = picked
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let set =
        read_set(picked)?.ok_or_else(|| ConfigError::InvalidPath(picked.display().to_string()))?;
    if picked.parent().is_some_and(|p| same(p, &folder)) && is_set_name(&stem) {
        return Ok(Picked::InFolder { name: stem });
    }
    Ok(Picked::Elsewhere {
        stem: name_of_file(&stem),
        data: serde_json::to_string(&Value::Object(set)).unwrap_or_default(),
    })
}

/// A set from elsewhere, as the user said yes to (`data`, read again strictly by the frontend), taken
/// into the folder under `stem`'s name or, if that is taken, the first of "<name> 2", "<name> 3"...
/// that is not. Its name.
pub fn import_in(dir: &Path, stem: &str, data: &str) -> Result<String, ConfigError> {
    if data.len() as u64 > MAX_SET_BYTES {
        return Err(ConfigError::InvalidPath(
            "a window set too big to take in".into(),
        ));
    }
    let value = serde_json::from_str::<Value>(data)
        .map_err(|_| ConfigError::InvalidPath("not a window set".into()))?;
    let mut set = as_set(value, "the window set taken in")?;
    let _one = crate::session::lock(&CHANGING);
    let base = name_of_file(stem);
    let name = (1..1000)
        .map(|n| numbered(&base, n))
        .find(|n| set_path(dir, n).is_ok_and(|p| !p.exists()))
        .ok_or_else(|| ConfigError::Io(std::io::Error::from(std::io::ErrorKind::AlreadyExists)))?;
    set.insert("name".into(), Value::String(name.clone()));
    config::write_atomic(&set_path(dir, &name)?, &text(Value::Object(set)))?;
    Ok(name)
}

/// `base`, or for `n` above 1 "<base> <n>", cut so the whole stays a set name (at most 64): a longer
/// one would be written but never listed (`is_set_name`).
fn numbered(base: &str, n: u32) -> String {
    if n == 1 {
        return base.to_string();
    }
    let suffix = format!(" {n}");
    let room = 64 - suffix.len();
    let cut: String = base.chars().take(room).collect();
    format!("{}{suffix}", cut.trim_end())
}

/// Deletes a set's file, under the lock a window's write takes: a write under way ends first, and none
/// brings the file back after.
pub fn delete_in(dir: &Path, name: &str) -> Result<(), ConfigError> {
    let _one = crate::session::lock(&CHANGING);
    match fs::remove_file(set_path(dir, name)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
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
    left: Option<Left>,
) -> Result<bool, String> {
    blocking(&app_handle, move |dir| {
        put_window_in(dir, &name, window, left.as_ref())
    })
    .await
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

/// A set's file, picked in the system's dialog (`file_dialog`) in the sets' folder (see `Picked`), or
/// None for a cancel.
#[tauri::command]
pub async fn pick_window_set(
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<Picked>, String> {
    let folder = config::data_dir(&app_handle)?.join(DIR);
    // It opens in the folder, made if there is none yet.
    if let Err(e) = fs::create_dir_all(&folder) {
        crate::applog::warn(&format!("window sets: {} not made: {e}", folder.display()));
    }
    // The dev harness's answer instead of the dialog (dev_harness.rs; none in any other build).
    let answered = crate::dev_harness::take_dialog_answer();
    let picked = match answered {
        Some(file) => Some(file),
        None => {
            crate::file_dialog::pick_file(window, Some(folder), &crate::file_dialog::WINDOW_SETS)
                .await
        }
    };
    let Some(picked) = picked else {
        return Ok(None);
    };
    blocking(&app_handle, move |dir| picked_in(dir, &picked))
        .await
        .map(Some)
}

/// A set from elsewhere the user said yes to, taken into the folder (`import_in`): its name.
#[tauri::command]
pub async fn window_set_import(
    app_handle: tauri::AppHandle,
    stem: String,
    data: String,
) -> Result<String, String> {
    blocking(&app_handle, move |dir| import_in(dir, &stem, &data)).await
}

#[tauri::command]
pub async fn window_set_delete(app_handle: tauri::AppHandle, name: String) -> Result<(), String> {
    blocking(&app_handle, move |dir| delete_in(dir, &name)).await
}

// ---------------------------------------------------------------------------
// The windows open, and their sets
// ---------------------------------------------------------------------------

/// A window's set and its id there.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Membership {
    pub name: String,
    pub member: String,
}

#[derive(Debug, Default)]
struct WindowEntry {
    set: Option<Membership>,
    titles: Vec<String>,
    /// When its set was given to it: a window assigned before it was made, and never made, is let go
    /// after PENDING_FOR.
    assigned: Option<Instant>,
}

/// How long a window given its set before it was made counts as open without being there.
const PENDING_FOR: Duration = Duration::from_secs(30);

/// Each window's set and tabs, by label: given by the window that opens it before it is made (a set
/// loaded, the last state restored), or by the window itself (a set joined or left; its tabs), and
/// forgotten when it is destroyed. Loading a set reads it, so a window still loading counts as open.
#[derive(Default)]
pub struct Members(Mutex<HashMap<String, WindowEntry>>);

impl Members {
    pub fn assign(&self, label: &str, set: Option<Membership>, now: Instant) {
        let mut all = crate::session::lock(&self.0);
        let entry = all.entry(label.to_string()).or_default();
        entry.set = set;
        entry.assigned = Some(now);
    }

    pub fn titles(&self, label: &str, titles: Vec<String>) {
        crate::session::lock(&self.0)
            .entry(label.to_string())
            .or_default()
            .titles = titles;
    }

    pub fn forget(&self, label: &str) {
        crate::session::lock(&self.0).remove(label);
    }

    /// The windows open (`labels`, the app's windows now), and those given a set before they were made
    /// that are still to come, with their sets and tabs.
    pub fn open(&self, labels: &[String], now: Instant) -> Vec<OpenWindow> {
        open_in(&crate::session::lock(&self.0), labels, now)
    }

    /// Loading set `name` (its windows' ids, `members`): under one lock, so two loads at once never open
    /// a window twice, each member is either open (or still opening: its label, to focus) or given a
    /// window now, before it is made. `here` (the window loading it at start) takes the first of those;
    /// the others get new labels, for the caller to open.
    pub fn claim(
        &self,
        name: &str,
        members: &[String],
        here: Option<&str>,
        labels: &[String],
        now: Instant,
    ) -> Claim {
        let mut all = crate::session::lock(&self.0);
        // Windows given a set but never made (past PENDING_FOR, not among the app's): let go, so the
        // register does not grow with every load whose windows failed to open.
        all.retain(|label, e| {
            labels.contains(label)
                || e.assigned
                    .is_some_and(|at| now.duration_since(at) < PENDING_FOR)
        });
        let open = open_in(&all, labels, now);
        let mut claim = Claim::default();
        for (i, member) in members.iter().enumerate() {
            let found = open.iter().find(|w| {
                w.set
                    .as_ref()
                    .is_some_and(|s| s.name == name && &s.member == member)
            });
            if let Some(w) = found {
                claim.focus.push(w.label.clone());
                continue;
            }
            let label = match here {
                Some(here) if claim.here.is_none() => {
                    claim.here = Some(member.clone());
                    here.to_string()
                }
                _ => {
                    let label = format!(
                        "termpaper-set-{}-{i}",
                        &uuid::Uuid::new_v4().simple().to_string()[..12]
                    );
                    claim.open.push(Opening {
                        member: member.clone(),
                        label: label.clone(),
                    });
                    label
                }
            };
            let entry = all.entry(label).or_default();
            entry.set = Some(Membership {
                name: name.to_string(),
                member: member.clone(),
            });
            entry.assigned = Some(now);
        }
        claim
    }
}

/// The windows open, and those still to come (`Members::open`), from the register as it is.
fn open_in(all: &HashMap<String, WindowEntry>, labels: &[String], now: Instant) -> Vec<OpenWindow> {
    let mut out: Vec<OpenWindow> = labels
        .iter()
        .map(|label| {
            let entry = all.get(label);
            OpenWindow {
                label: label.clone(),
                set: entry.and_then(|e| e.set.clone()),
                titles: entry.map(|e| e.titles.clone()).unwrap_or_default(),
            }
        })
        .collect();
    for (label, entry) in all.iter() {
        let coming = entry
            .assigned
            .is_some_and(|at| now.duration_since(at) < PENDING_FOR);
        if entry.set.is_some() && coming && !labels.contains(label) {
            out.push(OpenWindow {
                label: label.clone(),
                set: entry.set.clone(),
                titles: entry.titles.clone(),
            });
        }
    }
    out
}

/// What loading a set does (`Members::claim`): the windows to focus, the member built in the loading
/// window, and the windows to open, each with the label it was given.
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Claim {
    pub focus: Vec<String>,
    pub here: Option<String>,
    pub open: Vec<Opening>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Opening {
    pub member: String,
    pub label: String,
}

/// Loading set `name` (`Members::claim`), from the window that calls it (`here`: it takes a member).
#[tauri::command]
pub fn window_sets_claim(
    app: tauri::AppHandle,
    members: tauri::State<Members>,
    window: tauri::WebviewWindow,
    name: String,
    ids: Vec<String>,
    here: bool,
) -> Claim {
    use tauri::Manager;
    let labels: Vec<String> = app.webview_windows().into_keys().collect();
    let caller = window.label().to_string();
    members.claim(
        &name,
        &ids,
        here.then_some(caller.as_str()),
        &labels,
        Instant::now(),
    )
}

#[derive(Debug, Serialize, PartialEq)]
pub struct OpenWindow {
    pub label: String,
    pub set: Option<Membership>,
    pub titles: Vec<String>,
}

/// Window `label`'s set (none: a free window): by the window that opens it, before it is made, or by
/// itself.
#[tauri::command]
pub fn window_sets_assign(
    members: tauri::State<Members>,
    label: String,
    name: Option<String>,
    member: Option<String>,
) {
    let set = name
        .zip(member)
        .map(|(name, member)| Membership { name, member });
    members.assign(&label, set, Instant::now());
}

/// The calling window's tabs, as New lists it.
#[tauri::command]
pub fn window_sets_titles(
    members: tauri::State<Members>,
    window: tauri::WebviewWindow,
    titles: Vec<String>,
) {
    members.titles(window.label(), titles);
}

/// The app's windows (and those given a set, still to come), with their sets and tabs.
#[tauri::command]
pub fn window_sets_open(app: tauri::AppHandle, members: tauri::State<Members>) -> Vec<OpenWindow> {
    use tauri::Manager;
    let labels: Vec<String> = app.webview_windows().into_keys().collect();
    members.open(&labels, Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_numbered_name_stays_a_set_name() {
        let long = "a".repeat(64);
        assert_eq!(numbered(&long, 1), long);
        let second = numbered(&long, 2);
        assert!(is_set_name(&second), "{second}");
        assert!(second.ends_with(" 2") && second.len() == 64);
        assert_eq!(numbered("trip", 3), "trip 3");
        // A cut that ends at a space leaves no double space.
        let spaced = format!("{} b", "a".repeat(60));
        assert!(is_set_name(&numbered(&spaced, 10)));
    }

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
        assert!(put_window_in(&dir, "s", a, None).unwrap());
        assert!(put_window_in(
            &dir,
            "s",
            serde_json::json!({ "member": "b", "layout": { "tabs": [{ "shellName": "bash" }] } }),
            None
        )
        .unwrap());
        // A's layout again, without its history: the history saved before stays.
        assert!(put_window_in(
            &dir,
            "s",
            serde_json::json!({ "member": "a", "layout": { "tabs": [] } }),
            None
        )
        .unwrap());
        let set = read(&dir, "s");
        let windows = set["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0]["layout"]["tabs"], serde_json::json!([]));
        assert_eq!(windows[0]["scrollback"]["p1"], "old");
        assert_eq!(windows[1]["member"], "b");
        assert!(put_window_in(&dir, "s", serde_json::json!({ "layout": {} }), None).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_window_joining_another_set_leaves_its_old_one_in_the_same_change() {
        let dir = scratch();
        create_in(&dir, "old", 1).unwrap();
        create_in(&dir, "new", 1).unwrap();
        for member in ["a", "b"] {
            let w = serde_json::json!({ "member": member, "layout": { "tabs": [] } });
            assert!(put_window_in(&dir, "old", w, None).unwrap());
        }
        let left = Left {
            name: "old".into(),
            member: "a".into(),
        };
        let a = serde_json::json!({ "member": "n1", "layout": { "tabs": [] } });
        assert!(put_window_in(&dir, "new", a, Some(&left)).unwrap());
        let old = read(&dir, "old");
        assert_eq!(old["windows"].as_array().unwrap().len(), 1);
        assert_eq!(old["windows"][0]["member"], "b");
        assert_eq!(read(&dir, "new")["windows"][0]["member"], "n1");
        // Listed at once with one window fewer.
        let listed = list_in(&dir);
        let count = |n: &str| listed.iter().find(|s| s.name == n).unwrap().windows.len();
        assert_eq!((count("old"), count("new")), (1, 1));
        // An old set gone leaves nothing to take out; the new one is written still.
        delete_in(&dir, "old").unwrap();
        let a = serde_json::json!({ "member": "n1", "layout": { "tabs": [{ "title": "t" }] } });
        assert!(put_window_in(&dir, "new", a, Some(&left)).unwrap());
        assert!(!set_path(&dir, "old").unwrap().exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_window_of_a_deleted_set_writes_nothing() {
        let dir = scratch();
        assert!(!put_window_in(&dir, "gone", serde_json::json!({ "member": "a" }), None).unwrap());
        assert!(!set_fields_in(&dir, "gone", Some(false), None).unwrap());
        assert!(!set_path(&dir, "gone").unwrap().exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn its_fields_change_and_it_is_listed_with_its_windows_titles() {
        let dir = scratch();
        create_in(&dir, "pane 1", 10).unwrap();
        put_window_in(&dir, "pane 1", serde_json::json!({ "member": "a", "layout": { "tabs": [{ "title": "build", "shellName": "cmd" }, { "shellName": "bash" }] }, "scrollback": { "p1": "a long history" } }), None).unwrap();
        set_fields_in(&dir, "pane 1", Some(false), Some(99)).unwrap();
        // One of a later version is not listed.
        fs::write(
            dir.join(DIR).join("later.json"),
            r#"{ "version": 2, "windows": [] }"#,
        )
        .unwrap();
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
    fn a_set_picked_in_the_folder_is_itself_and_one_from_elsewhere_is_shown_before_it_is_taken_in()
    {
        let dir = scratch();
        create_in(&dir, "view 1", 1).unwrap();
        assert_eq!(
            picked_in(&dir, &set_path(&dir, "view 1").unwrap()).unwrap(),
            Picked::InFolder {
                name: "view 1".into()
            }
        );
        let elsewhere = dir.join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        let file = elsewhere.join("view 1.json");
        fs::write(
            &file,
            r#"{"version":1,"name":"x","windows":[{"member":"a"}]}"#,
        )
        .unwrap();
        let Picked::Elsewhere { stem, data } = picked_in(&dir, &file).unwrap() else {
            panic!("taken as the folder's");
        };
        assert_eq!(stem, "view 1");
        // Nothing is taken in until the user says yes.
        assert!(!set_path(&dir, "view 1 2").unwrap().exists());
        assert_eq!(import_in(&dir, &stem, &data).unwrap(), "view 1 2");
        assert_eq!(read(&dir, "view 1 2")["name"], "view 1 2");
        assert_eq!(read(&dir, "view 1 2")["windows"][0]["member"], "a");
        let odd = elsewhere.join("my.set.json");
        fs::write(&odd, r#"{"windows":[]}"#).unwrap();
        assert!(
            matches!(picked_in(&dir, &odd).unwrap(), Picked::Elsewhere { stem, .. } if stem == "my-set")
        );
        for (name, text) in [
            ("junk.json", "{}"),
            ("newer.json", r#"{"version":2,"windows":[]}"#),
            ("list.json", "[]"),
        ] {
            let path = elsewhere.join(name);
            fs::write(&path, text).unwrap();
            assert!(picked_in(&dir, &path).is_err(), "{name}");
        }
        assert!(import_in(&dir, "x", r#"{"version":2,"windows":[]}"#).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_set_deleted_is_gone_and_a_window_writing_after_does_not_bring_it_back() {
        let dir = scratch();
        create_in(&dir, "s", 1).unwrap();
        delete_in(&dir, "s").unwrap();
        assert!(!put_window_in(&dir, "s", serde_json::json!({ "member": "a" }), None).unwrap());
        assert!(!set_path(&dir, "s").unwrap().exists());
        delete_in(&dir, "s").unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn loading_a_set_claims_its_windows_under_one_lock_so_two_loads_at_once_open_each_once() {
        let members = Members::default();
        let now = Instant::now();
        let ids = vec!["m1".to_string(), "m2".to_string()];
        let first = members.claim("dev", &ids, Some("main"), &["main".into()], now);
        assert_eq!(first.focus, Vec::<String>::new());
        assert_eq!(first.here.as_deref(), Some("m1"));
        assert_eq!(first.open.len(), 1);
        assert_eq!(first.open[0].member, "m2");
        // A second load at once, from another window: m1 is the main window's, m2's is still to come.
        let second = members.claim(
            "dev",
            &ids,
            Some("other"),
            &["main".into(), "other".into()],
            now,
        );
        assert_eq!(second.here, None);
        assert!(second.open.is_empty());
        assert_eq!(
            second.focus,
            vec!["main".to_string(), first.open[0].label.clone()]
        );
    }

    #[test]
    fn only_set_names_are_listed_and_taken_as_the_folders() {
        for ok in ["casement 3", "dev-2", "A_b"] {
            assert!(is_set_name(ok), "{ok}");
        }
        for bad in ["work.v2", "-dev", " x", "x ", "", &"x".repeat(65)] {
            assert!(!is_set_name(bad), "{bad}");
        }
        let dir = scratch();
        fs::create_dir_all(dir.join(DIR)).unwrap();
        fs::write(dir.join(DIR).join("work.v2.json"), r#"{"windows":[]}"#).unwrap();
        assert!(list_in(&dir).is_empty());
        let picked = picked_in(&dir, &dir.join(DIR).join("work.v2.json")).unwrap();
        assert!(matches!(picked, Picked::Elsewhere { stem, .. } if stem == "work-v2"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_window_given_its_set_before_it_is_made_counts_as_open_until_it_is_or_a_while_has_passed() {
        let members = Members::default();
        let now = Instant::now();
        let dev = |m: &str| {
            Some(Membership {
                name: "dev".into(),
                member: m.into(),
            })
        };
        members.assign("w-coming", dev("m1"), now);
        members.assign("main", dev("m2"), now);
        members.titles("main", vec!["cmd".into()]);
        let open = members.open(&["main".into(), "other".into()], now);
        assert_eq!(open.len(), 3);
        assert_eq!(
            open[0],
            OpenWindow {
                label: "main".into(),
                set: dev("m2"),
                titles: vec!["cmd".into()]
            }
        );
        assert_eq!(
            open[1],
            OpenWindow {
                label: "other".into(),
                set: None,
                titles: vec![]
            }
        );
        assert_eq!(open[2].label, "w-coming");
        // Never made: let go.
        assert_eq!(members.open(&["main".into()], now + PENDING_FOR).len(), 1);
        // Destroyed: forgotten.
        members.forget("main");
        assert_eq!(members.open(&["main".into()], now)[0].set, None);
    }
}
