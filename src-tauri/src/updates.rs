//! Updates: Termpaper saving and quitting for an install over it, and coming back with its windows; and
//! the updater (tauri-plugin-updater: signed bundles, GitHub releases' latest.json).
//!
//! An installer asks a running app to save and quit (installer.rs `close`: the app's named event,
//! `listen`). The app then (`quit_for_update`) writes how it was started (installer.rs `Record`, for the
//! installer's `relaunch`) and its data folder's `MARKER`, has each window save (a window of a set whose
//! Auto-update is on writes itself to its set; a set with it off stays as saved; every window then saves
//! in full and closes), and exits. The next
//! start of the app, within `MARKER_FRESH`, finds the marker (`update_restore`) and restores the last
//! state at once, as Restore Last State would, with no launch window.
//!
//! The updater (Settings' Updates, and a check at start: src/updates.ts) is offered only in a copy the
//! NSIS installer installed (`installed`): its install is that installer, run passive with /UPDATE. Before
//! it runs, the app saves as above but keeps its windows (`update_install`); the installer starts it again
//! (/R) with the same arguments, and the marker brings its windows back.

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

/// The marker's text, written at `now` (ms since 1970).
pub fn marker_text(now: u64) -> String {
    serde_json::json!({ "at": now }).to_string()
}

/// Whether a marker's `text` asks the start at `now` to restore: written, and not long ago.
pub fn marker_fresh(text: &str, now: u64) -> bool {
    let at = serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|v| v["at"].as_u64());
    at.is_some_and(|at| {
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
    if let Err(e) =
        crate::config::write_atomic(&dir.join(MARKER), &marker_text(crate::installer::now_ms()))
    {
        crate::applog::warn(&format!(
            "update: the restore mark could not be written: {e}"
        ));
    }
}

/// How this run was started, for the installer to start it again (installer.rs `relaunch`).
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
    let path = crate::installer::record_path(&std::env::temp_dir(), std::process::id());
    let text = serde_json::to_string(&record).unwrap_or_default();
    if let Err(e) = crate::config::write_atomic(&path, &text) {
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
    let _ = std::fs::remove_file(&path);
    let fresh = marker_fresh(&text, crate::installer::now_ms());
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
}

#[tauri::command]
pub fn update_status(app: tauri::AppHandle) -> Status {
    let exe = std::env::current_exe().unwrap_or_default();
    Status {
        version: app.package_info().version.to_string(),
        installed: installed(&exe),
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
        assert!(marker_fresh(&marker_text(now), now));
        assert!(marker_fresh(&marker_text(now - 9 * 60 * 1000), now));
        assert!(!marker_fresh(&marker_text(now - 11 * 60 * 1000), now));
        // Written later than now (a clock moved back a lot), or not a mark.
        assert!(!marker_fresh(&marker_text(now + 2 * 60 * 1000), now));
        assert!(!marker_fresh("{}", now));
        assert!(!marker_fresh("not json", now));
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

    /// tauri.conf.json's updater: GitHub releases' latest.json, a public key, the bundles signed, and the
    /// NSIS installer run passive.
    #[test]
    fn the_updater_is_wired_to_github_releases() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        // Signed bundles in a release build (scripts/release/build-windows.ps1 passes this file): not in
        // every `tauri build`, which has no private key.
        let release: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.release.conf.json")).unwrap();
        assert_eq!(release["bundle"]["createUpdaterArtifacts"], true);
        assert_eq!(release["bundle"]["active"], true);
        assert!(conf["bundle"].get("createUpdaterArtifacts").is_none());
        let updater = &conf["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"],
            serde_json::json!([
                "https://github.com/hanoixan/Termpaper/releases/latest/download/latest.json"
            ])
        );
        let key = updater["pubkey"].as_str().unwrap();
        // A minisign public key, base64: its text starts "untrusted comment: minisign public key".
        use base64::Engine;
        let text = base64::engine::general_purpose::STANDARD
            .decode(key)
            .unwrap();
        assert!(
            String::from_utf8_lossy(&text).starts_with("untrusted comment: minisign public key")
        );
        assert_eq!(updater["windows"]["installMode"], "passive");
        // The signature names the version it was signed for (the Tauri CLI's trusted comment): an old,
        // validly signed release cannot be passed off as a later one.
        assert_eq!(updater["requireSignedVersion"], true);
        let windows: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        assert_eq!(
            windows["bundle"]["windows"]["nsis"]["installMode"],
            "currentUser"
        );
        assert_eq!(
            windows["bundle"]["windows"]["nsis"]["installerHooks"],
            "windows/hooks.nsh"
        );
        assert!(windows["bundle"]["windows"]["wix"]["upgradeCode"]
            .as_str()
            .is_some_and(|c| c.len() == 36));
    }
}
