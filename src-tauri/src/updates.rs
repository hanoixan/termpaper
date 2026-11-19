//! Updates: Termpaper saving and quitting for an install over it, and coming back with its windows; and
//! the updater (tauri-plugin-updater: signed bundles, GitHub releases' latest.json).
//!
//! An installer asks a running app to save and quit (installer.rs `close`: the app's named event,
//! `listen`). The app then (`quit_for_update`) writes how it was started (installer.rs `Record`, for the
//! installer's `relaunch`) and its data folder's `MARKER`, has each window save (a window of a set whose
//! Auto-update is on writes itself to its set; a set with it off stays as saved; every window then saves
//! in full and closes), and exits. The next start of the same program, within `MARKER_FRESH`, finds the
//! marker (`update_restore`) and restores the last state at once, as Restore Last State would, with no
//! launch window; another program sharing the data folder (a dev build) leaves it be. At its start the app
//! also removes the records an earlier run of its program left (`remove_stale_records`).
//!
//! The updater (Settings' Updates, and a check at start: src/updates.ts) is offered only in a copy the
//! NSIS installer installed (`installed`): its install is that installer, run passive with /UPDATE. Before
//! it runs, the app saves as above but keeps its windows (`update_install`); the installer starts it again
//! (/R) with the same arguments, and the marker brings its windows back. An install that fails takes the
//! marker back.

use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

/// The event each window saves on (src/window-session.ts): `{ close }`, whether it then closes.
pub const EVENT: &str = "update-quit";

/// In the data folder: the next start restores the last state at once.
pub const MARKER: &str = "update-restore.json";

/// A marker older than this is not taken (an update that never started the app again).
pub const MARKER_FRESH: Duration = Duration::from_secs(10 * 60);

/// How long the windows have to save, and then to close.
const SAVE_WAIT: Duration = Duration::from_secs(10);
const CLOSE_WAIT: Duration = Duration::from_secs(10);

/// A quit for an update has begun: a second ask is not heard.
static UPDATING: AtomicBool = AtomicBool::new(false);

/// The windows that have saved since the ask (`update_saved`).
static SAVED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static SAVED_CHANGED: Condvar = Condvar::new();

/// The marker's text, written at `now` (ms since 1970) by program `exe`.
pub fn marker_text(now: u64, exe: &Path) -> String {
    serde_json::json!({ "at": now, "exe": exe }).to_string()
}

/// Whether a marker's `text` asks the start at `now` of program `exe` to restore: written by the same
/// program (a dev build sharing the data folder takes none of an installed copy's), and not long ago.
pub fn marker_fresh(text: &str, now: u64, exe: &Path) -> bool {
    let Ok(mark) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    let same = mark["exe"].as_str().is_some_and(|written| {
        crate::installer::comparable(Path::new(written)).is_some()
            && crate::installer::comparable(Path::new(written)) == crate::installer::comparable(exe)
    });
    same && mark["at"].as_u64().is_some_and(|at| {
        at <= now + 60_000 && now.saturating_sub(at) <= MARKER_FRESH.as_millis() as u64
    })
}

/// Whether this copy was installed by the NSIS installer, whose update the updater runs: its uninstaller
/// beside the program. Not a dev build, nor the MSI's (it updates with the next MSI).
pub fn installed(exe: &Path) -> bool {
    cfg!(windows)
        && exe
            .parent()
            .is_some_and(|dir| dir.join("uninstall.exe").is_file())
}

fn data_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    crate::config::data_dir(app).ok()
}

/// Has every window save (`close`: and close), waiting up to SAVE_WAIT for them to say so.
fn save_all(app: &tauri::AppHandle, close: bool) {
    let labels: HashSet<String> = app.webview_windows().into_keys().collect();
    *crate::session::lock(&SAVED) = Some(HashSet::new());
    if let Err(e) = app.emit(EVENT, serde_json::json!({ "close": close })) {
        crate::applog::warn(&format!(
            "update: the windows could not be asked to save: {e}"
        ));
        return;
    }
    let deadline = Instant::now() + SAVE_WAIT;
    let mut saved = crate::session::lock(&SAVED);
    loop {
        let done = saved
            .as_ref()
            .is_some_and(|s| labels.iter().all(|l| s.contains(l)));
        let left = deadline.saturating_duration_since(Instant::now());
        if done || left.is_zero() {
            if !done {
                crate::applog::warn("update: not every window said it saved in time");
            }
            return;
        }
        saved = SAVED_CHANGED
            .wait_timeout(saved, left)
            .unwrap_or_else(crate::applog::recovered)
            .0;
    }
}

/// The marker, for the next start.
fn write_marker(app: &tauri::AppHandle) {
    let Some(dir) = data_dir(app) else { return };
    let _ = std::fs::create_dir_all(&dir);
    let exe = std::env::current_exe().unwrap_or_default();
    if let Err(e) = crate::config::write_atomic(
        &dir.join(MARKER),
        &marker_text(crate::installer::now_ms(), &exe),
    ) {
        crate::applog::warn(&format!(
            "update: the restore mark could not be written: {e}"
        ));
    }
}

/// The marker taken back: an update that did not happen restores nothing at the next start.
fn remove_marker(app: &tauri::AppHandle) {
    if let Some(dir) = data_dir(app) {
        let _ = std::fs::remove_file(dir.join(MARKER));
    }
}

/// How this run was started, for the installer to start it again (installer.rs `relaunch`), in the user's
/// own folder (installer.rs `records_dir`).
fn write_record(app: &tauri::AppHandle) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let unfocused = app.state::<crate::LaunchArgs>().0.unfocused;
    let record = crate::installer::Record {
        exe,
        args: crate::installer::relaunch_args(crate::self_test::profile(), unfocused),
        at: crate::installer::now_ms(),
    };
    let Some(records) = crate::installer::records_dir() else {
        return;
    };
    let path = crate::installer::record_path(&records, std::process::id());
    let text = serde_json::to_string(&record).unwrap_or_default();
    let written =
        std::fs::create_dir_all(&records).and_then(|_| crate::config::write_atomic(&path, &text));
    if let Err(e) = written {
        crate::applog::warn(&format!(
            "update: how to start again could not be written: {e}"
        ));
    }
}

/// An installer asked: save, close every window, and exit, to be started again.
pub fn quit_for_update(app: &tauri::AppHandle) {
    if UPDATING.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::applog::info("update: an installer asked Termpaper to save and quit");
    write_record(app);
    write_marker(app);
    save_all(app, true);
    let deadline = Instant::now() + CLOSE_WAIT;
    while !app.webview_windows().is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    app.exit(0);
}

/// Listens, all the run, for an installer's ask to save and quit (installer.rs `close`): the named event
/// of this process.
#[cfg(windows)]
pub fn listen(app: &tauri::AppHandle) {
    use std::os::windows::ffi::OsStrExt;
    remove_stale_records();
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            attributes: *const u8,
            manual: i32,
            initial: i32,
            name: *const u16,
        ) -> isize;
        fn WaitForSingleObject(handle: isize, ms: u32) -> u32;
    }
    const INFINITE: u32 = u32::MAX;
    let name: Vec<u16> = std::ffi::OsStr::new(&crate::installer::event_name(std::process::id()))
        .encode_wide()
        .chain(Some(0))
        .collect();
    let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) };
    if event == 0 {
        crate::applog::warn(&format!(
            "update: no installer can ask this run to quit: {}",
            std::io::Error::last_os_error()
        ));
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // The handle stays open for the run: the event lives while the app does.
        if unsafe { WaitForSingleObject(event, INFINITE) } == 0 {
            quit_for_update(&app);
        }
    });
}

#[cfg(not(windows))]
pub fn listen(_app: &tauri::AppHandle) {}

/// Records an earlier run of this program left (an install that never started it again): this run is
/// the program running again, so none of them is to be started.
#[cfg(windows)]
fn remove_stale_records() {
    let (Some(records), Ok(exe)) = (crate::installer::records_dir(), std::env::current_exe())
    else {
        return;
    };
    let own = crate::installer::comparable(&exe);
    for (path, text) in crate::installer::record_files(&records) {
        let mine = serde_json::from_str::<crate::installer::Record>(&text)
            .is_ok_and(|r| own.is_some() && crate::installer::comparable(&r.exe) == own);
        let this_run = path
            .file_name()
            .and_then(|n| crate::installer::record_pid(&n.to_string_lossy()))
            == Some(std::process::id());
        if mine && !this_run {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// A window has saved for the update.
#[tauri::command]
pub fn update_saved(window: tauri::WebviewWindow) {
    if let Some(saved) = crate::session::lock(&SAVED).as_mut() {
        saved.insert(window.label().to_string());
    }
    SAVED_CHANGED.notify_all();
}

/// Whether this start follows an update, its windows to come back at once: the marker, taken (once).
#[tauri::command]
pub fn update_restore(app: tauri::AppHandle) -> bool {
    let Some(path) = data_dir(&app).map(|d| d.join(MARKER)) else {
        return false;
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return false;
    };
    let exe = std::env::current_exe().unwrap_or_default();
    if !marker_fresh(&text, crate::installer::now_ms(), &exe)
        && serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|m| {
            m["exe"].as_str().is_some_and(|w| {
                crate::installer::comparable(Path::new(w)) != crate::installer::comparable(&exe)
            })
        })
    {
        // Another program's (an installed copy's, seen by a dev build): left for it.
        return false;
    }
    let _ = std::fs::remove_file(&path);
    let fresh = marker_fresh(&text, crate::installer::now_ms(), &exe);
    crate::applog::info(&format!(
        "update: restore mark found ({})",
        if fresh { "taken" } else { "too old" }
    ));
    fresh
}

/// What Settings' Updates shows of this copy.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub version: String,
    /// The updater can install here (`installed`).
    pub installed: bool,
    /// This platform has an installer whose updates the updater installs (Windows, for now): elsewhere
    /// Settings shows no Updates section.
    pub supported: bool,
}

#[tauri::command]
pub fn update_status(app: tauri::AppHandle) -> Status {
    let exe = std::env::current_exe().unwrap_or_default();
    Status {
        version: app.package_info().version.to_string(),
        installed: installed(&exe),
        supported: cfg!(windows),
    }
}

/// An update found by `update_check`, as Settings shows it.
#[derive(Debug, Serialize)]
pub struct Available {
    pub version: String,
    pub notes: Option<String>,
}

/// The update `update_check` found, for `update_install`.
#[derive(Default)]
pub struct Found(Mutex<Option<tauri_plugin_updater::Update>>);

/// Asks the endpoint (tauri.conf.json plugins.updater) whether a later version is out.
#[tauri::command]
pub async fn update_check(
    app: tauri::AppHandle,
    found: tauri::State<'_, Found>,
) -> Result<Option<Available>, String> {
    use tauri_plugin_updater::UpdaterExt;
    if !installed(&std::env::current_exe().map_err(|e| e.to_string())?) {
        return Err("this copy was not installed by the installer".into());
    }
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let available = update.as_ref().map(|u| Available {
        version: u.version.clone(),
        notes: u.body.clone(),
    });
    crate::applog::info(&match &available {
        Some(a) => format!("update: {} is available", a.version),
        None => "update: up to date".to_string(),
    });
    *crate::session::lock(&found.0) = update;
    Ok(available)
}

/// Downloads the update found and checks its signature, has the windows save, then runs its installer,
/// which starts Termpaper again; this run ends there (the updater exits it).
#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    found: tauri::State<'_, Found>,
) -> Result<(), String> {
    let update = crate::session::lock(&found.0)
        .take()
        .ok_or("no update to install: check again")?;
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    if UPDATING.swap(true, Ordering::SeqCst) {
        return Err("an update is already under way".into());
    }
    crate::applog::info(&format!("update: installing {}", update.version));
    write_marker(&app);
    let saver = app.clone();
    tauri::async_runtime::spawn_blocking(move || save_all(&saver, false))
        .await
        .map_err(|e| e.to_string())?;
    // On Windows this runs the installer and exits.
    update.install(bytes).map_err(|e| {
        // Not installed: the next start is an ordinary one.
        remove_marker(&app);
        UPDATING.store(false, Ordering::SeqCst);
        e.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_restore_mark_is_taken_only_while_fresh() {
        let now = 10_000_000_000;
        let exe = Path::new(r"C:\Users\u\AppData\Local\Termpaper\termpaper.exe");
        assert!(marker_fresh(&marker_text(now, exe), now, exe));
        assert!(marker_fresh(
            &marker_text(now - 9 * 60 * 1000, exe),
            now,
            exe
        ));
        assert!(!marker_fresh(
            &marker_text(now - 11 * 60 * 1000, exe),
            now,
            exe
        ));
        // Written later than now (a clock moved back a lot), or not a mark.
        assert!(!marker_fresh(
            &marker_text(now + 2 * 60 * 1000, exe),
            now,
            exe
        ));
        assert!(!marker_fresh("{}", now, exe));
        assert!(!marker_fresh("not json", now, exe));
        // Another program's (a dev build sharing the data folder), or one that names none.
        let dev = Path::new(r"D:\Projects\Termpaper\src-tauri\target\release\termpaper.exe");
        assert!(!marker_fresh(&marker_text(now, exe), now, dev));
        assert!(!marker_fresh(&format!("{{\"at\":{now}}}"), now, exe));
    }

    #[test]
    fn only_a_copy_the_installer_installed_updates_itself() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-updates-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("termpaper.exe");
        assert!(!installed(&exe));
        std::fs::write(dir.join("uninstall.exe"), b"").unwrap();
        assert_eq!(installed(&exe), cfg!(windows));
        std::fs::remove_file(dir.join("uninstall.exe")).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }
}
