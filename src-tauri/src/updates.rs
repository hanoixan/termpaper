//! Updates: Termpaper saving and quitting for an install over it, and coming back with its windows; and
//! the updater (tauri-plugin-updater: signed bundles, GitHub releases' latest.json).
//!
//! How a copy updates depends on how it was installed (`Kind`, `kind_of`):
//!
//! - Windows' per-user installer (NSIS), a Linux AppImage, and a macOS app in Applications update
//!   themselves (`Kind::updates_itself`): Settings' Updates, and a check at start (src/updates.ts).
//! - A .deb or .rpm, and a Flatpak, update through their package manager; the in-app updater is never
//!   offered for them. A package upgraded while Termpaper runs replaces its program under it; so does a
//!   newer app dragged into Applications: Settings then offers a restart (`replaced`, `update_restart`).
//! - Anything else (a dev build, a copied program, the MSI's copy, an app run from its disk image) shows
//!   where its updates come from instead.
//!
//! Windows: an installer asks a running app to save and quit (installer.rs `close`: the app's named
//! event, `listen`). The app then (`quit_for_update`) writes how it was started (installer.rs `Record`,
//! for the installer's `relaunch`) and its data folder's `MARKER`, has each window save (a window of a set
//! whose Auto-update is on writes itself to its set; a set with it off stays as saved; every window then
//! saves in full, as it is, and closes), writes into the marker the windows that saved (their session ids:
//! `marker_text`), and exits. The next start of the same program (`program`), within `MARKER_FRESH`, finds
//! the marker (`update_restore`) and brings back those windows at once, each as it was (a set's window
//! too, still in its set, not as its set was saved), with its panes' history, and no launch window;
//! another program sharing the data folder (a dev build) leaves it be. At its start the app also removes the records an earlier run of its program left
//! (`remove_stale_records`). The updater's install there is the NSIS installer, run passive with /UPDATE:
//! before it runs, the app saves as above but keeps its windows (`update_install`); the installer starts it
//! again (/R) with the same arguments, and the marker brings its windows back. An install that fails takes
//! the marker back.
//!
//! Linux and macOS: no installer closes Termpaper (a package replaces a running program's files; the
//! updater replaces the AppImage or the app bundle in place). The app starts itself again (`restart`):
//! it writes the marker, has each window save and close as above, leaves a small shell waiting for this
//! process to end that then starts the same program with the same profile and focus rule (installer.rs
//! `relaunch_args`; through LaunchServices on macOS), and exits. The new run cannot hand itself to this
//! one (spawn::instance), as it starts only once this one is gone.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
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

/// How long the shell `restart` leaves waits for this process to end before it starts the program
/// anyway (in tenths of a second): longer than the saving and closing take.
#[cfg_attr(not(unix), allow(dead_code))]
const RESTART_WAIT_TENTHS: u32 = 600;

/// What Linux adds to /proc/self/exe once the program's file has been replaced (a package upgrade).
const DELETED: &str = " (deleted)";

/// A quit for an update has begun: a second ask is not heard.
static UPDATING: AtomicBool = AtomicBool::new(false);

/// The windows that have saved since the ask (`update_saved`), by label: each one's session id, none for a
/// window with nothing to bring back (the launch window, a window with no tab).
static SAVED: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);
static SAVED_CHANGED: Condvar = Condvar::new();

/// The marker's text, written at `now` (ms since 1970) by program `exe`, with the session ids of the
/// windows that saved for the update (none yet while they save).
#[cfg(test)]
pub fn marker_text(now: u64, exe: &Path, windows: &[String]) -> String {
    marker_text_saved(now, exe, windows, false)
}

/// The marker, with `saved`: every window answered that it saved (the windows named are all there are).
pub fn marker_text_saved(now: u64, exe: &Path, windows: &[String], saved: bool) -> String {
    let mut mark = serde_json::json!({ "at": now, "exe": exe, "windows": windows });
    if saved {
        mark["saved"] = serde_json::Value::Bool(true);
    }
    mark.to_string()
}

/// Whether a marker brings back nothing: every window saved and none named a session (only the launch
/// window was open). The next start is then an ordinary one. A marker with no windows otherwise (written
/// before they saved, or a save cut short) brings back the last state.
pub fn marker_restores_nothing(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .is_ok_and(|m| m["saved"] == serde_json::Value::Bool(true))
        && marker_windows(text).is_empty()
}

/// The most windows a marker brings back.
const MARKER_WINDOWS: usize = 256;

/// Whether `id` is a window's session id as the frontend makes them (a UUID: its session file's name).
fn is_window_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The windows a marker's `text` brings back, in order: its session ids that are ones, each once. Empty
/// for a marker written before the windows had said they saved (a run stopped meanwhile): the last
/// state comes back instead.
pub fn marker_windows(text: &str) -> Vec<String> {
    let Ok(mark) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = Vec::new();
    let listed = mark["windows"].as_array().into_iter().flatten();
    for id in listed.filter_map(|v| v.as_str()) {
        if is_window_id(id) && !ids.iter().any(|i| i == id) && ids.len() < MARKER_WINDOWS {
            ids.push(id.to_string());
        }
    }
    ids
}

/// Whether two programs are the same one: on Windows as installer.rs compares paths (case, separators,
/// the long-path form); elsewhere the same absolute path.
pub fn same_program(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        crate::installer::comparable(a).is_some()
            && crate::installer::comparable(a) == crate::installer::comparable(b)
    } else {
        a.is_absolute() && a == b
    }
}

/// Whether a marker's `text` asks the start at `now` of program `exe` to restore: written by the same
/// program (a dev build sharing the data folder takes none of an installed copy's), and not long ago.
pub fn marker_fresh(text: &str, now: u64, exe: &Path) -> bool {
    let Ok(mark) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    let same = mark["exe"]
        .as_str()
        .is_some_and(|written| same_program(Path::new(written), exe));
    same && mark["at"].as_u64().is_some_and(|at| {
        at <= now + 60_000 && now.saturating_sub(at) <= MARKER_FRESH.as_millis() as u64
    })
}

/// This run's program as an install knows it, from its executable `exe`: an AppImage's run is the
/// AppImage file (`appimage`, its `APPIMAGE`; the executable is in a mount made for this run alone), and
/// a program a package has replaced since it started is its path without Linux's " (deleted)".
pub fn program_of(exe: &Path, appimage: Option<&Path>) -> PathBuf {
    if let Some(file) = appimage.filter(|a| a.is_absolute()) {
        return file.to_path_buf();
    }
    match exe.to_str().and_then(|text| text.strip_suffix(DELETED)) {
        Some(path) => PathBuf::from(path),
        None => exe.to_path_buf(),
    }
}

/// The AppImage this run is from (Linux): `APPIMAGE`, a file.
pub(crate) fn appimage() -> Option<PathBuf> {
    // Only this run's own AppImage: APPIMAGE alone is passed on by an AppImage's panes (appimage.rs).
    crate::appimage::this_run_dir()?;
    std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
}

/// The running executable, as installs know it: on macOS with links resolved (started through a link
/// such as `/usr/local/bin/termpaper`, it is still the app in Applications).
fn current_exe() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_default();
    if cfg!(target_os = "macos") {
        return std::fs::canonicalize(&exe).unwrap_or(exe);
    }
    exe
}

/// This run's program (`program_of`).
pub fn program() -> PathBuf {
    program_of(&current_exe(), appimage().as_deref())
}

/// How this copy was installed, which says how it updates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Windows' per-user installer: the updater runs the next one.
    Nsis,
    /// A Linux AppImage: the updater replaces the file.
    AppImage,
    /// A Debian package: apt (or dpkg) installs the next one over it.
    Deb,
    /// An RPM package: dnf, zypper or rpm installs the next one over it.
    Rpm,
    /// A Flatpak: flatpak installs the next one over it.
    Flatpak,
    /// A macOS app in Applications: the updater replaces the bundle.
    App,
    /// Not installed by any of those: a build run in place, a copied program, the MSI's copy (updated with
    /// the next MSI), an app run from its disk image or from anywhere but Applications.
    None,
}

impl Kind {
    /// The updater installs this copy's updates.
    pub fn updates_itself(self) -> bool {
        matches!(self, Kind::Nsis | Kind::AppImage | Kind::App)
    }
}

/// What a copy's surroundings say of how it was installed (`kind_of`).
#[derive(Debug, Clone)]
pub struct Seen<'a> {
    /// The running executable.
    pub exe: &'a Path,
    /// Windows: the NSIS installer's uninstall.exe beside it.
    pub uninstaller: bool,
    /// Linux: in a Flatpak sandbox (/.flatpak-info).
    pub flatpak: bool,
    /// Linux: the AppImage it runs from (`APPIMAGE`, a file).
    pub appimage: Option<&'a Path>,
    /// What Tauri's bundler marked the program as (tauri::utils::platform::bundle_type: deb, rpm,
    /// appimage; none for a build run in place).
    pub bundle: Option<tauri::utils::config::BundleType>,
    /// The user's home folder (macOS: ~/Applications counts as Applications).
    pub home: Option<&'a Path>,
}

impl<'a> Seen<'a> {
    /// Only the executable seen: nothing around it.
    pub fn exe(exe: &'a Path) -> Seen<'a> {
        Seen {
            exe,
            uninstaller: false,
            flatpak: false,
            appimage: None,
            bundle: None,
            home: None,
        }
    }
}

/// How a copy on `os` (std::env::consts::OS) was installed, from what is `seen` of it.
pub fn kind_of(os: &str, seen: &Seen) -> Kind {
    use tauri::utils::config::BundleType;
    match os {
        "windows" if seen.uninstaller => Kind::Nsis,
        // The Flatpak's program is the .deb's: the sandbox says it first.
        "linux" if seen.flatpak => Kind::Flatpak,
        "linux" => match seen.bundle {
            Some(BundleType::AppImage) if seen.appimage.is_some() => Kind::AppImage,
            // A package's program is in /usr (the bundler's /usr/bin/<name>).
            Some(BundleType::Deb) if seen.exe.starts_with("/usr/") => Kind::Deb,
            Some(BundleType::Rpm) if seen.exe.starts_with("/usr/") => Kind::Rpm,
            _ => Kind::None,
        },
        "macos" => match app_bundle(seen.exe) {
            Some(bundle) if in_applications(&bundle, seen.home) => Kind::App,
            _ => Kind::None,
        },
        _ => Kind::None,
    }
}

/// The app bundle (`<Name>.app`) whose program `exe` is: `<Name>.app/Contents/MacOS/<program>`.
pub fn app_bundle(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let named = |p: &Path, name: &str| p.file_name().is_some_and(|n| n == name);
    let is_app = bundle
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("app"));
    (named(macos, "MacOS") && named(contents, "Contents") && is_app).then(|| bundle.to_path_buf())
}

/// Whether `bundle` is directly in /Applications or ~/Applications: where a user puts an app from its
/// disk image, and never a disk image's volume, a translocated copy or a build's own bundle.
fn in_applications(bundle: &Path, home: Option<&Path>) -> bool {
    let Some(parent) = bundle.parent() else {
        return false;
    };
    parent == Path::new("/Applications")
        || home.is_some_and(|h| h.is_absolute() && parent == h.join("Applications"))
}

/// The version in an app bundle's Info.plist `text` (`CFBundleShortVersionString`, as Tauri writes it).
pub fn plist_version(text: &str) -> Option<&str> {
    let key = "<key>CFBundleShortVersionString</key>";
    let rest = text[text.find(key)? + key.len()..].trim_start();
    let rest = rest.strip_prefix("<string>")?;
    let end = rest.find("</string>")?;
    Some(rest[..end].trim())
}

/// Whether a newer program has been installed over this run's since it started, so a restart runs it:
/// a package's (Linux's /proc/self/exe then ends in " (deleted)", `exe_link`), or an app in Applications
/// whose bundle now says another version (`bundle_version`) than this run's (`running`).
pub fn replaced(
    kind: Kind,
    exe_link: Option<&str>,
    bundle_version: Option<&str>,
    running: &str,
) -> bool {
    match kind {
        Kind::Deb | Kind::Rpm => exe_link.is_some_and(|l| l.ends_with(DELETED)),
        Kind::App => bundle_version.is_some_and(|v| v != running),
        _ => false,
    }
}

/// How this copy was installed (`kind_of`), as seen now.
pub fn this_kind() -> Kind {
    let exe = current_exe();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let image = appimage();
    let seen = Seen {
        uninstaller: exe
            .parent()
            .is_some_and(|dir| dir.join("uninstall.exe").is_file()),
        flatpak: cfg!(target_os = "linux") && crate::flatpak::sandboxed(),
        appimage: image.as_deref(),
        bundle: tauri::utils::platform::bundle_type(),
        home: home.as_deref(),
        ..Seen::exe(&exe)
    };
    kind_of(std::env::consts::OS, &seen)
}

/// Whether a newer program is installed over this run's (`replaced`), as seen now.
fn replaced_now(kind: Kind, running: &str) -> bool {
    let link = if cfg!(target_os = "linux") {
        std::fs::read_link("/proc/self/exe")
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    } else {
        None
    };
    let version = if kind == Kind::App {
        app_bundle(&current_exe())
            .and_then(|b| std::fs::read_to_string(b.join("Contents/Info.plist")).ok())
            .and_then(|text| plist_version(&text).map(str::to_string))
    } else {
        None
    };
    // A program gone (an uninstall under the running copy) is no newer one to restart into.
    replaced(kind, link.as_deref(), version.as_deref(), running) && program().is_file()
}

fn data_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    crate::config::data_dir(app).ok()
}

/// Has every window save (`close`: and close), waiting up to SAVE_WAIT for them to say so, then writes
/// the windows that saved into the marker, for the next start (`marker_windows`).
fn save_all(app: &tauri::AppHandle, close: bool) {
    save_all_parking(app, close, false)
}

/// `save_all`, and with `park` each window parks too: its shells released for the next run
/// (restart.rs `collect`).
fn save_all_parking(app: &tauri::AppHandle, close: bool, park: bool) {
    let labels: HashSet<String> = app.webview_windows().into_keys().collect();
    *crate::session::lock(&SAVED) = Some(HashMap::new());
    if let Err(e) = app.emit(EVENT, serde_json::json!({ "close": close, "park": park })) {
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
            .is_some_and(|s| labels.iter().all(|l| s.contains_key(l)));
        let left = deadline.saturating_duration_since(Instant::now());
        if done || left.is_zero() {
            if !done {
                crate::applog::warn("update: not every window said it saved in time");
            }
            let ids = saved_ids(saved.as_ref());
            drop(saved);
            crate::applog::info(&format!("update: {} windows saved to come back", ids.len()));
            write_marker_with(app, &ids, done);
            return;
        }
        saved = SAVED_CHANGED
            .wait_timeout(saved, left)
            .unwrap_or_else(crate::applog::recovered)
            .0;
    }
}

/// The session ids of the windows that saved, by their labels: the main window's first (the next start
/// builds it in its own first window), then by label.
pub fn saved_ids(saved: Option<&HashMap<String, Option<String>>>) -> Vec<String> {
    let mut ids: Vec<(&String, &String)> = saved
        .into_iter()
        .flatten()
        .filter_map(|(label, id)| Some((label, id.as_ref()?)))
        .collect();
    ids.sort_by_key(|(label, _)| (label.as_str() != "main", label.as_str()));
    ids.into_iter().map(|(_, id)| id.clone()).collect()
}

/// Waits up to CLOSE_WAIT for every window to have closed.
fn wait_closed(app: &tauri::AppHandle) {
    let deadline = Instant::now() + CLOSE_WAIT;
    while !app.webview_windows().is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The marker, for the next start: written before the windows save (a run stopped meanwhile brings back
/// its last state), and again with the windows that saved (`save_all`).
fn write_marker(app: &tauri::AppHandle) {
    write_marker_with(app, &[], false);
}

fn write_marker_with(app: &tauri::AppHandle, windows: &[String], saved: bool) {
    let Some(dir) = data_dir(app) else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Err(e) = crate::config::write_atomic(
        &dir.join(MARKER),
        &marker_text_saved(crate::installer::now_ms(), &program(), windows, saved),
    ) {
        crate::applog::warn(&format!(
            "update: the restore mark could not be written: {e}"
        ));
    }
}

/// The marker taken back: an update that did not happen restores nothing at the next start.
fn remove_marker(app: &tauri::AppHandle) {
    if let Some(dir) = data_dir(app) {
        match std::fs::remove_file(dir.join(MARKER)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => crate::applog::warn(&format!(
                "update: the restore mark could not be removed: {e}"
            )),
            _ => {}
        }
    }
}

/// How this run was started, for the installer to start it again (installer.rs `relaunch`), in the user's
/// own folder (installer.rs `records_dir`).
#[cfg(windows)]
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
#[cfg(windows)]
pub fn quit_for_update(app: &tauri::AppHandle) {
    if UPDATING.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::applog::info("update: an installer asked Termpaper to save and quit");
    write_record(app);
    save_and_quit(app);
}

/// Has every window save for the update and close, and exits, as an installer's ask does but leaving no
/// record: whoever asked starts Termpaper again (the dev harness's `app.quit` with `update`). On
/// Windows the shells are kept: handed to a holder for the next run (`hand_on`).
#[cfg_attr(not(any(windows, feature = "dev-harness")), allow(dead_code))]
pub fn save_and_quit(app: &tauri::AppHandle) {
    UPDATING.store(true, Ordering::SeqCst);
    write_marker(app);
    #[cfg(windows)]
    if matches!(hand_on(app, false, false), HandOn::Handed) {
        app.exit(0);
        return;
    }
    // Linux and macOS (only the dev harness quits so): in place, the shells kept; the harness waits
    // for this process to come back.
    #[cfg(unix)]
    {
        let exe = std::env::current_exe().unwrap_or_else(|_| program());
        exec_with_shells(app, &exe, true);
    }
    save_all(app, true);
    wait_closed(app);
    app.exit(0);
}

/// Linux and macOS: every window saved and parked, its shells handed on, and `exe` executed in this
/// process with this run's own arguments (restart.rs `exec`): the shells stay this process's children,
/// and the next image takes them. Returns only if it could not: the shells are then this run's again
/// (taken back in this process) and the windows told so. With `always`, it executes even with no shell
/// to keep (the dev harness's restart for an update, which waits for this process to come back).
#[cfg(unix)]
fn exec_with_shells(app: &tauri::AppHandle, exe: &Path, always: bool) -> String {
    save_all_parking(app, false, true);
    let hand = crate::restart::collect(
        &app.state::<crate::tear_off::TearOffs>(),
        &app.state::<crate::session::SessionManager>(),
    );
    if hand.sessions.is_empty() && !always {
        undo_exec(app, hand);
        return "no shell to keep".into();
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    // As at an exit: this run ends cleanly (no exit runs before an exec).
    crate::applog::info("exit: Termpaper restarts in place");
    let ended = crate::ending(app);
    let e = crate::restart::exec::exec(&hand, exe, &args);
    crate::applog::warn(&format!(
        "restart: {} could not be executed: {e}",
        exe.display()
    ));
    // This run goes on: what its end undid comes back.
    crate::unending(app, ended);
    undo_exec(app, hand);
    e.to_string()
}

#[cfg(unix)]
fn undo_exec(app: &tauri::AppHandle, hand: crate::restart::HandOver) {
    crate::restart::rebuild(
        hand,
        &app.state::<crate::session::SessionManager>(),
        &app.state::<crate::tear_off::TearOffs>(),
        crate::restart::exec::make_session,
    );
    let _ = app.emit("restart-undone", ());
}

/// What became of a hand-over (`hand_on`).
#[cfg(windows)]
#[derive(Debug)]
enum HandOn {
    /// The holder has the shells.
    Handed,
    /// There were no shells to keep.
    Nothing,
    /// The holder could not take them, for this reason.
    Failed(String),
}

/// Windows: every window saved and parked, and its shells handed to a holder (restart.rs, holder.rs),
/// which keeps them for the next run (`start_now`: and starts it, once this one has gone). The marker
/// names the windows to bring back. Unless `Handed` (none to keep, or the holder could not take them),
/// the windows are this run's again, as they were (saved: the caller goes on as before). `even_empty`:
/// with no shells the holder still takes the windows, and starts the next run (`start_now`).
#[cfg(windows)]
fn hand_on(app: &tauri::AppHandle, start_now: bool, even_empty: bool) -> HandOn {
    save_all_parking(app, false, true);
    let mut hand = crate::restart::collect(
        &app.state::<crate::tear_off::TearOffs>(),
        &app.state::<crate::session::SessionManager>(),
    );
    if hand.sessions.is_empty() && !even_empty {
        undo_hand_on(app, hand);
        return HandOn::Nothing;
    }
    hand.relaunch = Some(relaunch(app));
    match crate::holder::start(hand.clone(), start_now) {
        Ok(()) => HandOn::Handed,
        Err(e) => {
            crate::applog::warn(&format!(
                "restart: the shells could not be kept ({e}); they stay"
            ));
            undo_hand_on(app, hand);
            HandOn::Failed(e)
        }
    }
}

/// How the next run is started: this program, with this run's profile and focus.
#[cfg(windows)]
fn relaunch(app: &tauri::AppHandle) -> crate::restart::Relaunch {
    let unfocused = app.state::<crate::LaunchArgs>().0.unfocused;
    crate::restart::Relaunch {
        exe: program(),
        args: crate::installer::relaunch_args(crate::self_test::profile(), unfocused),
    }
}

/// A hand-over that did not happen (or whose install failed): its sessions this run's again, from the
/// holder if it took them, and the windows told to take their shells back.
#[cfg(windows)]
fn undo_hand_on(app: &tauri::AppHandle, hand: crate::restart::HandOver) {
    let hand = crate::holder::take().unwrap_or(hand);
    crate::restart::rebuild(
        hand,
        &app.state::<crate::session::SessionManager>(),
        &app.state::<crate::tear_off::TearOffs>(),
        crate::holder::make_session,
    );
    let _ = app.emit("restart-undone", ());
}

/// The shell `restart` leaves: it waits, up to `tenths` tenths of a second, for process `$1` to end, then
/// runs the rest of its arguments.
#[cfg_attr(not(unix), allow(dead_code))]
fn again_script(tenths: u32) -> String {
    format!(
        "pid=$1; shift; n=0; while kill -0 \"$pid\" 2>/dev/null; do if [ \"$n\" -ge {tenths} ]; then \
         echo \"termpaper-restart: $pid still runs: starting $1 all the same\" >&2; break; fi; \
         n=$((n+1)); sleep 0.1; done; exec \"$@\""
    )
}

/// The command (program first) that starts `program` on `os` again with `args` once process `pid` has
/// ended (waiting up to `tenths` tenths of a second): through LaunchServices on macOS (`open -n`, `-g`
/// for a run whose windows never take the focus), its app bundle; the program itself elsewhere. None for
/// a macOS program outside an app bundle.
#[cfg_attr(not(unix), allow(dead_code))]
pub fn again_command(
    os: &str,
    program: &Path,
    args: &[String],
    unfocused: bool,
    pid: u32,
    tenths: u32,
) -> Option<Vec<String>> {
    let mut line = vec![
        "/bin/sh".to_string(),
        "-c".to_string(),
        again_script(tenths),
        "termpaper-restart".to_string(),
        pid.to_string(),
    ];
    if os == "macos" {
        let bundle = app_bundle(program)?;
        line.extend(["/usr/bin/open".to_string(), "-n".to_string()]);
        if unfocused {
            line.push("-g".to_string());
        }
        line.push(bundle.to_string_lossy().into_owned());
        if !args.is_empty() {
            line.push("--args".to_string());
        }
    } else {
        line.push(program.to_string_lossy().into_owned());
    }
    line.extend(args.iter().cloned());
    Some(line)
}

/// Starts this program again once this run has ended (`again_command`), and has the windows save and
/// close, and exits: Linux and macOS, once a newer program is in place. Run off the main thread.
#[cfg(unix)]
fn restart(app: &tauri::AppHandle) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    // With shells running: the program executed in place, keeping them (restart.rs). It returns only
    // if it could not, or there was none: then as before, a new process once this one has gone.
    if !program().is_file() {
        return Err(format!(
            "{} is not there any more: nothing to start",
            program().display()
        ));
    }
    write_marker(app);
    let why = exec_with_shells(app, &exec_target(), false);
    crate::applog::info(&format!("update: restarting as a new process ({why})"));
    let unfocused = app.state::<crate::LaunchArgs>().0.unfocused;
    let args = crate::installer::relaunch_args(crate::self_test::profile(), unfocused);
    let line = again_command(
        std::env::consts::OS,
        &program(),
        &args,
        unfocused,
        std::process::id(),
        RESTART_WAIT_TENTHS,
    )
    .ok_or("this program is not in an app bundle: start it again yourself")?;
    // The waiting shell first: if it cannot start, nothing has been closed. In the home folder, as a
    // launcher starts the app.
    if !program().is_file() {
        return Err(format!(
            "{} is not there any more: nothing to start",
            program().display()
        ));
    }
    let mut command = std::process::Command::new(&line[0]);
    if let Some(home) = std::env::var_os("HOME").filter(|h| Path::new(h).is_dir()) {
        command.current_dir(home);
    }
    // Started as a launcher starts it: not with the AppImage's own environment (appimage.rs).
    for (name, value) in crate::appimage::changes() {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    // What the waiting shell says (a start that failed) goes to the log's folder.
    let said = crate::log_dir_early()
        .and_then(|dir| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("restart.log"))
                .ok()
        })
        .map_or_else(std::process::Stdio::null, std::process::Stdio::from);
    command
        .args(&line[1..])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(said)
        .process_group(0)
        .spawn()
        .map_err(|e| format!("Termpaper could not be set to start again: {e}"))?;
    crate::applog::info(&format!(
        "update: restarting {} to run the program now installed",
        program().display()
    ));
    write_marker(app);
    save_all(app, true);
    wait_closed(app);
    app.exit(0);
    Ok(())
}

/// Windows: this run's shells handed to a holder, which starts the program again once this run has
/// gone; the windows save, and this run exits. Without shells to keep, the holder is not needed: the
/// next run is started as a restart record (installer.rs) would start it, once this one has gone.
#[cfg(windows)]
fn restart(app: &tauri::AppHandle) -> Result<(), String> {
    write_marker(app);
    if !matches!(hand_on(app, true, false), HandOn::Handed) {
        return Err("Termpaper restarts through its installer here".into());
    }
    crate::applog::info(&format!(
        "update: restarting {} with its shells",
        program().display()
    ));
    app.exit(0);
    Ok(())
}

/// What a restart in place executes: the program now installed (a package's, the AppImage, an app
/// bundle's executable), else this run's.
#[cfg(unix)]
fn exec_target() -> PathBuf {
    let program = program();
    if program.is_file() {
        program
    } else {
        current_exe()
    }
}

/// Listens, all the run, for an installer's ask to save and quit (installer.rs `close`): the named event
/// of this process.
#[cfg(windows)]
pub fn listen(app: &tauri::AppHandle) {
    use std::os::windows::ffi::OsStrExt;
    remove_stale_records();
    use crate::platform::win::{CreateEventW, WaitForSingleObject};
    const INFINITE: u32 = u32::MAX;
    let name: Vec<u16> = std::ffi::OsStr::new(&crate::installer::event_name(std::process::id()))
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: `name` is NUL-terminated; null attributes are allowed; the result is checked.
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
        // SAFETY: `event` is a live handle, never closed while the app runs.
        if unsafe { WaitForSingleObject(event, INFINITE) } == 0 {
            quit_for_update(&app);
        }
    });
}

/// No installer asks a running app to quit here (`restart`).
#[cfg(not(windows))]
pub fn listen(_app: &tauri::AppHandle) {}

/// Every window hears this once a newer program has been installed over this run's (`replaced`): its
/// gear gets its dot at once (src/updates.ts).
pub const REPLACED_EVENT: &str = "update-replaced";

/// How often a package's copy, or an app in Applications, looks whether its program was replaced: a
/// readlink of /proc/self/exe, or a read of the bundle's Info.plist.
const REPLACED_LOOK: Duration = Duration::from_secs(3);

/// Watches, while this run lasts, for another program installed over it (a .deb's or .rpm's upgrade or
/// reinstall, an app replaced in Applications), and once it is: says so in the log and tells every
/// window, and stops. Only then: an in-app update that fails leaves it watching for a later replacement.
/// Copies of other kinds have nothing to watch.
pub fn watch_replaced(app: &tauri::AppHandle) {
    let kind = this_kind();
    if !matches!(kind, Kind::Deb | Kind::Rpm | Kind::App) {
        return;
    }
    let app = app.clone();
    let version = app.package_info().version.to_string();
    std::thread::spawn(move || loop {
        std::thread::sleep(REPLACED_LOOK);
        if replaced_now(kind, &version) {
            crate::applog::info("update: the program was replaced (updated or reinstalled)");
            if let Err(e) = app.emit(REPLACED_EVENT, ()) {
                crate::applog::warn(&format!("update: the windows could not be told: {e}"));
            }
            return;
        }
    });
}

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
            if let Err(e) = std::fs::remove_file(&path) {
                crate::applog::warn(&format!(
                    "update: the stale record {} could not be removed: {e}",
                    path.display()
                ));
            }
        }
    }
}

/// A window has saved for the update: `window_id`, its session, to come back (none: nothing to).
#[tauri::command]
pub fn update_saved(window: tauri::WebviewWindow, window_id: Option<String>) {
    if let Some(saved) = crate::session::lock(&SAVED).as_mut() {
        let id = window_id.filter(|id| is_window_id(id));
        saved.insert(window.label().to_string(), id);
    }
    SAVED_CHANGED.notify_all();
}

/// Whether this start follows an update, its windows to come back at once: the marker, taken (once), and
/// the windows it brings back (`marker_windows`; none: the last state). None for an ordinary start.
#[tauri::command]
pub fn update_restore(app: tauri::AppHandle) -> Option<Vec<String>> {
    let path = data_dir(&app).map(|d| d.join(MARKER))?;
    let text = std::fs::read_to_string(&path).ok()?;
    let exe = program();
    if !marker_fresh(&text, crate::installer::now_ms(), &exe)
        && serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|m| {
            m["exe"]
                .as_str()
                .is_some_and(|w| !same_program(Path::new(w), &exe))
        })
    {
        // Another program's (an installed copy's, seen by a dev build): left for it.
        return None;
    }
    if let Err(e) = std::fs::remove_file(&path) {
        crate::applog::warn(&format!(
            "update: the restore mark could not be removed: {e}"
        ));
    }
    let fresh = marker_fresh(&text, crate::installer::now_ms(), &exe);
    let windows = marker_windows(&text);
    let nothing = marker_restores_nothing(&text);
    crate::applog::info(&format!(
        "update: restore mark found ({}, {} windows{})",
        if fresh { "taken" } else { "too old" },
        windows.len(),
        if nothing {
            ", nothing to bring back"
        } else {
            ""
        }
    ));
    (fresh && !nothing).then_some(windows)
}

/// What Settings' Updates shows of this copy.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub version: String,
    /// The updater can install here (`Kind::updates_itself`).
    pub installed: bool,
    /// This platform has installers (Windows, Linux, macOS): elsewhere Settings shows no Updates section.
    pub supported: bool,
    /// How this copy was installed.
    pub kind: Kind,
    /// std::env::consts::OS.
    pub os: &'static str,
    /// A newer program has been installed over this run's: a restart runs it (`update_restart`).
    pub restart: bool,
}

#[tauri::command]
pub fn update_status(app: tauri::AppHandle) -> Status {
    let kind = this_kind();
    let version = app.package_info().version.to_string();
    Status {
        restart: replaced_now(kind, &version),
        version,
        installed: kind.updates_itself(),
        supported: cfg!(any(windows, target_os = "linux", target_os = "macos")),
        kind,
        os: std::env::consts::OS,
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

/// Asks the endpoint (tauri.conf.json plugins.updater) whether a later version is out; with `include_rcs`
/// (Settings' "Include RCs"), the latest release or release candidate, whichever GitHub created last
/// (update_channel.rs).
#[tauri::command]
pub async fn update_check(
    app: tauri::AppHandle,
    found: tauri::State<'_, Found>,
    include_rcs: Option<bool>,
) -> Result<Option<Available>, String> {
    use tauri_plugin_updater::UpdaterExt;
    if !this_kind().updates_itself() {
        return Err("this copy was not installed by an installer the updater updates".into());
    }
    let (update, shown) = if include_rcs.unwrap_or(false) {
        check_with_candidates(&app).await?
    } else {
        let update = app
            .updater()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?;
        (update, None)
    };
    let available = update.as_ref().map(|u| Available {
        version: shown.clone().unwrap_or_else(|| u.version.clone()),
        notes: u.body.clone(),
    });
    crate::applog::info(&match &available {
        Some(a) => format!("update: {} is available", a.version),
        None => "update: up to date".to_string(),
    });
    *crate::session::lock(&found.0) = update;
    Ok(available)
}

/// The latest release or candidate, whichever GitHub created last, if later than this program
/// (`update_channel::is_later`), and for a candidate its name (`0.3.0-rc.2`) to show: its files fetched
/// from its own tag, as its latest.json names them at the release it becomes.
async fn check_with_candidates(
    app: &tauri::AppHandle,
) -> Result<(Option<tauri_plugin_updater::Update>, Option<String>), String> {
    use crate::update_channel::{
        at_tag, commits_of, is_later, newest, releases_of, repo_of, COMMIT,
    };
    use tauri_plugin_updater::UpdaterExt;
    let endpoint = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("endpoints"))
        .and_then(|e| e.get(0))
        .and_then(|e| e.as_str())
        .unwrap_or_default()
        .to_string();
    let repo = repo_of(&endpoint).ok_or("the updater's endpoint is not a GitHub release")?;
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent("Termpaper")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let get = |path: &str| {
        let request = client
            .get(format!("https://api.github.com/repos/{repo}/{path}"))
            .header("Accept", "application/vnd.github+json");
        async move {
            let text = request
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            serde_json::from_str::<serde_json::Value>(&text).map_err(|e| e.to_string())
        }
    };
    let releases = releases_of(&get("releases?per_page=50").await?);
    let commits = commits_of(&get("tags?per_page=100").await?);
    let Some(chosen) = newest(&releases).cloned() else {
        return Ok((None, None));
    };
    let manifest = chosen.manifest.clone().unwrap_or_default();
    let url = manifest.parse().map_err(|e| format!("{manifest}: {e}"))?;
    let judged = chosen.clone();
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .version_comparator(move |current, remote| {
            is_later(
                remote.version.cmp(&current),
                &judged,
                COMMIT,
                &releases,
                &commits,
            )
        })
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    if !chosen.prerelease {
        return Ok((update, None));
    }
    let update = update.map(|mut u| {
        if let Ok(moved) = at_tag(u.download_url.as_str(), &u.version, &chosen.tag).parse() {
            u.download_url = moved;
        }
        u
    });
    Ok((update, Some(chosen.tag.trim_start_matches('v').to_string())))
}

/// Downloads the update found and checks its signature, then installs it: on Windows the windows save
/// and its installer runs, which starts Termpaper again (this run ends there: the updater exits it); on
/// Linux and macOS the AppImage or the app bundle is replaced in place, and Termpaper starts itself again
/// (`restart`).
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
    #[cfg(windows)]
    {
        write_marker(&app);
        let saver = app.clone();
        // The shells go to a holder for the next run (`hand_on`); none, the windows still save.
        let handed = tauri::async_runtime::spawn_blocking(move || {
            let handed = matches!(hand_on(&saver, false, false), HandOn::Handed);
            if !handed {
                save_all(&saver, false);
            }
            handed
        })
        .await
        .map_err(|e| {
            // The save never finished: nothing is installed, and the next start is an ordinary one.
            remove_marker(&app);
            UPDATING.store(false, Ordering::SeqCst);
            e.to_string()
        })?;
        // This runs the installer and exits.
        update.install(bytes).map_err(|e| {
            // Not installed: the next start is an ordinary one, and the shells are this run's again.
            remove_marker(&app);
            if handed {
                if let Some(hand) = crate::holder::take() {
                    undo_hand_on(&app, hand);
                }
            }
            UPDATING.store(false, Ordering::SeqCst);
            e.to_string()
        })
    }
    // In place: this run goes on until it starts the new one.
    #[cfg(not(windows))]
    {
        if let Err(e) = update.install(bytes) {
            UPDATING.store(false, Ordering::SeqCst);
            return Err(e.to_string());
        }
        crate::applog::info(&format!("update: {} installed", update.version));
        let restarter = app.clone();
        tauri::async_runtime::spawn_blocking(move || restart(&restarter))
            .await
            .map_err(|e| e.to_string())?
            .inspect_err(|_| UPDATING.store(false, Ordering::SeqCst))
    }
}

/// Starts Termpaper again with its windows, to run the newer program installed over this one (a
/// package's upgrade, an app replaced in Applications: `replaced`).
#[tauri::command]
pub async fn update_restart(app: tauri::AppHandle) -> Result<(), String> {
    let version = app.package_info().version.to_string();
    if !replaced_now(this_kind(), &version) {
        return Err("Termpaper's program has not been replaced".into());
    }
    restart_guard()?;
    let restarter = app.clone();
    tauri::async_runtime::spawn_blocking(move || restart(&restarter))
        .await
        .map_err(|e| e.to_string())?
        .inspect_err(|_| UPDATING.store(false, Ordering::SeqCst))
}

/// Takes the one restart (or update) that may be under way: refused while another is.
fn restart_guard() -> Result<(), String> {
    if UPDATING.swap(true, Ordering::SeqCst) {
        return Err("an update is already under way".into());
    }
    Ok(())
}

/// Settings' Restart Termpaper: the program started again with its windows and shells, no update
/// needed. Never a restart that ends the shells while there are shells: if they cannot be kept, it
/// fails and this run goes on.
#[tauri::command]
pub async fn app_restart(app: tauri::AppHandle) -> Result<(), String> {
    restart_guard()?;
    let restarter = app.clone();
    tauri::async_runtime::spawn_blocking(move || restart_any(&restarter))
        .await
        .map_err(|e| e.to_string())?
        .inspect_err(|_| UPDATING.store(false, Ordering::SeqCst))
}

/// Windows: as an update's restart, and without shells the holder still starts the next run (with an
/// empty hand-over) once this one has gone.
#[cfg(windows)]
fn restart_any(app: &tauri::AppHandle) -> Result<(), String> {
    write_marker(app);
    let failed = match hand_on(app, true, true) {
        HandOn::Handed => None,
        HandOn::Nothing => Some("Termpaper could not start again".to_string()),
        HandOn::Failed(e) => Some(format!("Termpaper could not keep its shells: {e}")),
    };
    if let Some(why) = failed {
        // This run goes on: the next start restores nothing it did not save itself.
        remove_marker(app);
        return Err(why);
    }
    crate::applog::info(&format!("restart: restarting {}", program().display()));
    app.exit(0);
    Ok(())
}

/// Linux and macOS: the program executed in place, shells or none (restart.rs), so the same process
/// comes back. It returns only if the program could not be executed: nothing was ended then (the
/// windows and shells are back as they were), and the restart fails rather than start a new process,
/// which would end the shells.
#[cfg(unix)]
fn restart_any(app: &tauri::AppHandle) -> Result<(), String> {
    write_marker(app);
    let why = exec_with_shells(app, &exec_target(), true);
    remove_marker(app);
    Err(format!("Termpaper could not start again: {why}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A restart (an update's or the app's) never starts while one is under way, and leaves the flag set.
    #[test]
    fn a_restart_is_refused_while_one_is_under_way() {
        UPDATING.store(true, Ordering::SeqCst);
        assert_eq!(
            restart_guard(),
            Err("an update is already under way".to_string())
        );
        assert!(UPDATING.load(Ordering::SeqCst));
        UPDATING.store(false, Ordering::SeqCst);
        assert_eq!(restart_guard(), Ok(()));
        assert!(UPDATING.load(Ordering::SeqCst));
        UPDATING.store(false, Ordering::SeqCst);
    }

    /// An installed program's path, in this platform's own form.
    fn installed_exe() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(r"C:\Users\u\AppData\Local\Termpaper\termpaper.exe")
        } else {
            PathBuf::from("/usr/bin/termpaper")
        }
    }

    fn dev_exe() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(r"D:\Projects\Termpaper\src-tauri\target\release\termpaper.exe")
        } else {
            PathBuf::from("/home/u/Termpaper/src-tauri/target/release/termpaper")
        }
    }

    #[test]
    fn a_mark_from_a_save_that_ended_with_no_windows_restores_nothing() {
        let exe = &installed_exe();
        // Every window answered and none named a session (only the launch window was open): an
        // ordinary start, the launch window again.
        assert!(marker_restores_nothing(&marker_text_saved(
            1,
            exe,
            &[],
            true
        )));
        // Written before they saved, a save cut short, or an older mark: the last state comes back.
        assert!(!marker_restores_nothing(&marker_text_saved(
            1,
            exe,
            &[],
            false
        )));
        assert!(!marker_restores_nothing(&marker_text(1, exe, &[])));
        assert!(!marker_restores_nothing("{\"at\":1,\"windows\":[]}"));
        // Windows named: they come back.
        assert!(!marker_restores_nothing(&marker_text_saved(
            1,
            exe,
            &["a1".to_string()],
            true
        )));
    }

    #[test]
    fn a_restore_mark_names_the_windows_that_saved() {
        let exe = &installed_exe();
        let ids = ["0f1e-aa".to_string(), "b2".to_string()];
        assert_eq!(marker_windows(&marker_text(1, exe, &ids)), ids);
        // Written before they saved (a run stopped meanwhile), or not a mark: none, the last state.
        assert!(marker_windows(&marker_text(1, exe, &[])).is_empty());
        assert!(marker_windows("{\"at\":1}").is_empty());
        assert!(marker_windows("not json").is_empty());
        // Only what could be a session file's name, each once.
        let odd = r#"{"windows":["a1","../x","a1","",7,"b c","c-3"]}"#;
        assert_eq!(marker_windows(odd), ["a1", "c-3"]);
    }

    #[test]
    fn the_main_window_comes_back_first() {
        let saved: HashMap<String, Option<String>> = [
            ("termpaper-9", Some("w9")),
            ("main", Some("w0")),
            ("termpaper-2", Some("w2")),
            ("termpaper-5", None),
        ]
        .into_iter()
        .map(|(l, id)| (l.to_string(), id.map(str::to_string)))
        .collect();
        assert_eq!(saved_ids(Some(&saved)), ["w0", "w2", "w9"]);
        assert!(saved_ids(None).is_empty());
    }

    #[test]
    fn a_restore_mark_is_taken_only_while_fresh() {
        let now = 10_000_000_000;
        let exe = &installed_exe();
        assert!(marker_fresh(&marker_text(now, exe, &[]), now, exe));
        assert!(marker_fresh(
            &marker_text(now - 9 * 60 * 1000, exe, &[]),
            now,
            exe
        ));
        assert!(!marker_fresh(
            &marker_text(now - 11 * 60 * 1000, exe, &[]),
            now,
            exe
        ));
        // Written later than now (a clock moved back a lot), or not a mark.
        assert!(!marker_fresh(
            &marker_text(now + 2 * 60 * 1000, exe, &[]),
            now,
            exe
        ));
        assert!(!marker_fresh("{}", now, exe));
        assert!(!marker_fresh("not json", now, exe));
        // Another program's (a dev build sharing the data folder), or one that names none.
        assert!(!marker_fresh(&marker_text(now, exe, &[]), now, &dev_exe()));
        assert!(!marker_fresh(&format!("{{\"at\":{now}}}"), now, exe));
    }

    #[test]
    fn the_same_program_is_the_same_path() {
        assert!(same_program(&installed_exe(), &installed_exe()));
        assert!(!same_program(&installed_exe(), &dev_exe()));
        assert!(!same_program(
            Path::new("termpaper"),
            Path::new("termpaper")
        ));
        if cfg!(windows) {
            assert!(same_program(
                Path::new(r"C:\Apps\Termpaper\termpaper.exe"),
                Path::new(r"c:\apps\termpaper\TERMPAPER.EXE")
            ));
        } else {
            // Case counts off Windows.
            assert!(!same_program(
                Path::new("/usr/bin/termpaper"),
                Path::new("/usr/bin/Termpaper")
            ));
        }
    }

    // Unix paths: absolute only off Windows (the Windows install is tested on every host).
    #[cfg(unix)]
    #[test]
    fn an_appimages_program_is_its_file_and_a_replaced_one_its_path() {
        let mounted = Path::new("/tmp/.mount_TermpaABC/usr/bin/termpaper");
        let file = Path::new("/home/u/Applications/Termpaper.AppImage");
        assert_eq!(program_of(mounted, Some(file)), file);
        assert_eq!(program_of(mounted, None), mounted);
        assert_eq!(program_of(mounted, Some(Path::new("relative"))), mounted);
        assert_eq!(
            program_of(Path::new("/usr/bin/termpaper (deleted)"), None),
            Path::new("/usr/bin/termpaper")
        );
    }

    #[test]
    fn the_per_user_installers_copy_is_known_by_its_uninstaller() {
        let exe = Path::new(r"C:\Users\u\AppData\Local\Termpaper\termpaper.exe");
        assert_eq!(kind_of("windows", &Seen::exe(exe)), Kind::None);
        let nsis = Seen {
            uninstaller: true,
            ..Seen::exe(exe)
        };
        assert_eq!(kind_of("windows", &nsis), Kind::Nsis);
        // Not elsewhere: an uninstall.exe means nothing to Linux or macOS.
        assert_eq!(kind_of("linux", &nsis), Kind::None);
    }

    // Unix paths: absolute only off Windows.
    #[cfg(unix)]
    #[test]
    fn each_install_is_known_by_its_surroundings() {
        use tauri::utils::config::BundleType;
        let usr = Path::new("/usr/bin/termpaper");
        let seen = Seen::exe;
        // Linux: the bundler's mark, where a package puts the program.
        let deb = Seen {
            bundle: Some(BundleType::Deb),
            ..seen(usr)
        };
        assert_eq!(kind_of("linux", &deb), Kind::Deb);
        let rpm = Seen {
            bundle: Some(BundleType::Rpm),
            ..seen(usr)
        };
        assert_eq!(kind_of("linux", &rpm), Kind::Rpm);
        // The .deb's program copied elsewhere is no package's.
        let copied = Seen {
            bundle: Some(BundleType::Deb),
            ..seen(Path::new("/home/u/bin/termpaper"))
        };
        assert_eq!(kind_of("linux", &copied), Kind::None);
        // The Flatpak's program is the .deb's: the sandbox comes first.
        let flatpak = Seen {
            flatpak: true,
            bundle: Some(BundleType::Deb),
            ..seen(Path::new("/app/bin/termpaper"))
        };
        assert_eq!(kind_of("linux", &flatpak), Kind::Flatpak);
        let file = Path::new("/home/u/Termpaper.AppImage");
        let appimage = Seen {
            bundle: Some(BundleType::AppImage),
            appimage: Some(file),
            ..seen(Path::new("/tmp/.mount_x/usr/bin/termpaper"))
        };
        assert_eq!(kind_of("linux", &appimage), Kind::AppImage);
        // APPIMAGE set around a program not from one (a dev build started from an AppImage's shell).
        let dev = Seen {
            appimage: Some(file),
            ..seen(Path::new("/home/u/Termpaper/target/release/termpaper"))
        };
        assert_eq!(kind_of("linux", &dev), Kind::None);
        assert_eq!(kind_of("linux", &seen(usr)), Kind::None);
        // macOS: an app in Applications.
        let home = Path::new("/Users/u");
        let mac = |exe: &'static str| Seen {
            home: Some(home),
            ..Seen::exe(Path::new(exe))
        };
        assert_eq!(
            kind_of(
                "macos",
                &mac("/Applications/Termpaper.app/Contents/MacOS/termpaper")
            ),
            Kind::App
        );
        assert_eq!(
            kind_of(
                "macos",
                &mac("/Users/u/Applications/Termpaper.app/Contents/MacOS/termpaper")
            ),
            Kind::App
        );
        for elsewhere in [
            // Its disk image, a translocated copy, a build's bundle, a program outside a bundle.
            "/Volumes/Termpaper/Termpaper.app/Contents/MacOS/termpaper",
            "/private/var/folders/x/AppTranslocation/1/d/Termpaper.app/Contents/MacOS/termpaper",
            "/Users/u/src/target/release/bundle/macos/Termpaper.app/Contents/MacOS/termpaper",
            "/Applications/Termpaper.app/Contents/Resources/termpaper",
            "/Users/u/src/target/release/termpaper",
        ] {
            assert_eq!(kind_of("macos", &mac(elsewhere)), Kind::None, "{elsewhere}");
        }
        assert!(Kind::Nsis.updates_itself());
        assert!(Kind::AppImage.updates_itself());
        assert!(Kind::App.updates_itself());
        for kind in [Kind::Deb, Kind::Rpm, Kind::Flatpak, Kind::None] {
            assert!(!kind.updates_itself(), "{kind:?}");
        }
    }

    #[test]
    fn a_newer_program_installed_over_this_run_asks_for_a_restart() {
        assert!(replaced(
            Kind::Deb,
            Some("/usr/bin/termpaper (deleted)"),
            None,
            "0.1.0"
        ));
        assert!(replaced(
            Kind::Rpm,
            Some("/usr/bin/termpaper (deleted)"),
            None,
            "0.1.0"
        ));
        assert!(!replaced(
            Kind::Deb,
            Some("/usr/bin/termpaper"),
            None,
            "0.1.0"
        ));
        // A dev build rebuilt under its run is no installed copy's.
        assert!(!replaced(
            Kind::None,
            Some("/src/target/release/termpaper (deleted)"),
            None,
            "0.1.0"
        ));
        assert!(replaced(Kind::App, None, Some("0.2.0"), "0.1.0"));
        assert!(!replaced(Kind::App, None, Some("0.1.0"), "0.1.0"));
        assert!(!replaced(Kind::App, None, None, "0.1.0"));
        let plist = "<plist><dict>\n  <key>CFBundleName</key>\n  <string>Termpaper</string>\n  \
                     <key>CFBundleShortVersionString</key>\n  <string>0.2.0</string>\n</dict></plist>";
        assert_eq!(plist_version(plist), Some("0.2.0"));
        assert_eq!(plist_version("<plist></plist>"), None);
    }

    #[test]
    fn a_restart_waits_for_this_run_then_starts_the_same_program() {
        let args = vec![
            "--profile".to_string(),
            "/p".to_string(),
            "--unfocused".to_string(),
        ];
        let line = again_command(
            "linux",
            Path::new("/usr/bin/termpaper"),
            &args,
            true,
            42,
            600,
        )
        .unwrap();
        assert_eq!(&line[..2], ["/bin/sh", "-c"]);
        assert!(line[2].contains("-ge 600"), "{}", line[2]);
        assert_eq!(
            &line[3..],
            [
                "termpaper-restart",
                "42",
                "/usr/bin/termpaper",
                "--profile",
                "/p",
                "--unfocused"
            ]
        );
        let app = Path::new("/Applications/Termpaper.app/Contents/MacOS/termpaper");
        let line = again_command("macos", app, &args, true, 7, 600).unwrap();
        assert_eq!(
            &line[4..],
            [
                "7",
                "/usr/bin/open",
                "-n",
                "-g",
                "/Applications/Termpaper.app",
                "--args",
                "--profile",
                "/p",
                "--unfocused"
            ]
        );
        let line = again_command("macos", app, &[], false, 7, 600).unwrap();
        assert_eq!(
            &line[5..],
            ["/usr/bin/open", "-n", "/Applications/Termpaper.app"]
        );
        assert_eq!(
            again_command(
                "macos",
                Path::new("/usr/local/bin/termpaper"),
                &[],
                false,
                7,
                600
            ),
            None
        );
    }

    /// The waiting shell itself: it starts the command only once the process it waits for has ended,
    /// and gives up waiting after its bound.
    #[cfg(unix)]
    #[test]
    fn the_restart_shell_waits_for_the_process_then_runs_the_command() {
        let dir =
            std::env::temp_dir().join(format!("termpaper-restart-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mark = dir.join("started");
        let touch = [
            "/usr/bin/env".to_string(),
            "touch".to_string(),
            mark.to_string_lossy().into_owned(),
        ];
        let line = |pid: u32, tenths: u32| {
            let mut line =
                again_command("linux", Path::new("/unused"), &[], false, pid, tenths).unwrap();
            line.truncate(5);
            line.extend(touch.iter().cloned());
            line
        };
        let run = |line: Vec<String>| {
            std::process::Command::new(&line[0])
                .args(&line[1..])
                .spawn()
                .unwrap()
        };
        let mut sleeper = std::process::Command::new("sleep")
            .arg("1")
            .spawn()
            .unwrap();
        let started = Instant::now();
        let mut shell = run(line(sleeper.id(), 100));
        // Reaped here as it ends, so `kill -0` sees it gone.
        sleeper.wait().unwrap();
        shell.wait().unwrap();
        assert!(mark.exists());
        assert!(started.elapsed() >= Duration::from_millis(900), "it waited");
        std::fs::remove_file(&mark).unwrap();
        // A process that never ends: started after the bound all the same.
        let mut forever = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let begun = Instant::now();
        run(line(forever.id(), 5)).wait().unwrap();
        assert!(mark.exists());
        assert!(begun.elapsed() < Duration::from_secs(10));
        let _ = forever.kill();
        let _ = forever.wait();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
