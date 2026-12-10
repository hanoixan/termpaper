//! The self-test harness (`--self-test`): the scratch profile a run keeps all
//! its state in, and the commands that drive the app the way a user would.
//!
//! Input goes through WebView2's DevTools protocol (`selftest_cdp`): trusted
//! keys, clicks, drags and drops delivered inside the renderer, with no OS
//! input, so the run never moves the user's mouse, keyboard or focus. Windows
//! are shown, minimized and moved only with the non-activating calls.
//!
//! The commands exist only in a `--self-test` run: lib.rs registers them in a
//! second handler that a command reaches only then (`routes_to_self_test`),
//! and each one checks again (`require`). Pages do not reach them, though on
//! Windows they do get Tauri's IPC script and the invoke key (wry adds every
//! initialization script to every frame there, whatever a script asks, and
//! neither Tauri nor wry offers a way out). What keeps a page from calling:
//! its frame is sandboxed with `connect-src 'none'`, so the IPC protocol is
//! refused, and WebView2 delivers no `postMessage` from a frame to the IPC
//! handler; a frame cannot leave its document for the app's own page (the
//! frame navigation guard in `engine.rs`, the app's `frame-src 'none'` and
//! `frame-ancestors 'none'`, and main.ts doing nothing in a frame). The app
//! suite's `frameCannotInvoke` tries all of these.

use crate::cli::Args;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

/// Every self-test command's name starts with this.
pub const COMMAND_PREFIX: &str = "selftest_";

/// Whether an invoked command goes to the self-test handler: a self-test
/// command, in a self-test run. Otherwise it goes to the app's own handler,
/// which has no self-test commands, so outside a self-test run one is unknown.
pub fn routes_to_self_test(command: &str, self_test: bool) -> bool {
    self_test && command.starts_with(COMMAND_PREFIX)
}

/// The run's profile: the one given (`--profile`), or for a self-test run a
/// new folder under `temp`, so a test run never reads or writes the user's
/// own settings, sessions, log or WebView2 data. None for a normal launch
/// without `--profile` (the user's own profile). Absolute, so the channel named after it, and the
/// TERMPAPER_PROFILE its panes get, are the same from any folder.
pub fn choose_profile(args: &Args, temp: &Path, stamp: u64) -> Option<PathBuf> {
    if let Some(dir) = &args.profile {
        return Some(std::path::absolute(dir).unwrap_or_else(|_| PathBuf::from(dir)));
    }
    args.self_test
        .as_ref()
        .map(|_| temp.join(format!("termpaper-selftest-{}-{stamp}", std::process::id())))
}

const WEBVIEW_FOLDER: &str = "WEBVIEW2_USER_DATA_FOLDER";

/// What a pane's shell gets of an environment variable of the app's.
#[derive(Debug, PartialEq)]
pub enum ShellEnv {
    Keep,
    Remove,
    /// The value the user had, before the run set its own.
    Set(String),
}

/// A pane's shell gets none of the run's own variables: the self-test's TERMPAPER_SELFTEST_* (scenes read
/// those through `selftest_env`), and the WebView2 data folder when the run set it (`run_set`), in which case
/// the shell gets the user's own value back, if the user had one (`original`). A folder the user set
/// themselves, in a run that set none, is theirs and stays. Nor does it get Termpaper's pane variables the
/// app itself was started with (from a pane of another run): the pane sets its own. Nor what the app set
/// for itself at start (`kept`: `termenv::kept_from_panes`), such as the session bus address it made up.
/// Nor the dev harness's own variables (`dev_harness::is_variable`).
pub fn shell_env(name: &str, run_set: bool, original: Option<&str>, kept: &[String]) -> ShellEnv {
    if name.starts_with("TERMPAPER_SELFTEST_")
        || crate::dev_harness::is_variable(name)
        || crate::spawn::termenv::not_inherited(name)
        || kept.iter().any(|k| k == name)
    {
        return ShellEnv::Remove;
    }
    if name == WEBVIEW_FOLDER && run_set {
        return original.map_or(ShellEnv::Remove, |v| ShellEnv::Set(v.to_string()));
    }
    ShellEnv::Keep
}

/// The user's own WEBVIEW2_USER_DATA_FOLDER, if any, kept when the run set its own (`set_profile`).
static ORIGINAL_WEBVIEW_FOLDER: OnceLock<Option<String>> = OnceLock::new();

/// `shell_env` for this run.
pub fn shell_env_now(name: &str) -> ShellEnv {
    let original = ORIGINAL_WEBVIEW_FOLDER.get();
    shell_env(
        name,
        original.is_some(),
        original.and_then(|o| o.as_deref()),
        crate::spawn::termenv::kept_from_panes(),
    )
}

/// Settings, sessions, presets and templates (`config::data_dir`).
pub fn data_dir(profile: &Path) -> PathBuf {
    profile.join("data")
}

/// The log (`applog`).
pub fn log_dir(profile: &Path) -> PathBuf {
    profile.join("logs")
}

/// Every window's WebView2 user data (cookies, local storage, caches).
pub fn webview_dir(profile: &Path) -> PathBuf {
    profile.join("webview2")
}

static PROFILE: OnceLock<PathBuf> = OnceLock::new();

/// Fixes the run's profile (once, at start), and points every WebView2 the
/// process makes at its data folder, including ones built without one.
pub fn set_profile(profile: PathBuf) {
    if let Err(e) = std::fs::create_dir_all(webview_dir(&profile)) {
        crate::applog::warn(&format!("self-test: the WebView2 folder not made: {e}"));
    }
    // Before any webview exists. WebView2 takes this over the folder a window asks for. The user's own value,
    // if any, is kept for the shells (`shell_env_now`).
    // Set once a run: a second call keeps the first value, as it should.
    let _ = ORIGINAL_WEBVIEW_FOLDER.set(std::env::var(WEBVIEW_FOLDER).ok());
    std::env::set_var(WEBVIEW_FOLDER, webview_dir(&profile));
    // Set once a run (as above).
    let _ = PROFILE.set(profile);
}

static SELF_TEST_RUN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// This run is a --self-test one (set once, at start).
pub fn mark_self_test_run() {
    SELF_TEST_RUN.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Whether this run is a --self-test one.
pub fn self_test_run() -> bool {
    SELF_TEST_RUN.load(std::sync::atomic::Ordering::SeqCst)
}

/// The run's profile, if it has one (a self-test run always does).
pub fn profile() -> Option<&'static Path> {
    PROFILE.get().map(PathBuf::as_path)
}

/// Gap between a self-test window and the edges of the screen's work area, in logical pixels.
pub const SCREEN_MARGIN: f64 = 20.0;

/// The logical position that puts a `width` Ã— `height` window in the lower right of a work area
/// (logical left, top, width, height), kept inside it when the window is the larger.
pub fn lower_right_of(area: (f64, f64, f64, f64), width: f64, height: f64) -> (f64, f64) {
    let (left, top, w, h) = area;
    let x = (left + w - SCREEN_MARGIN - width).max(left);
    let y = (top + h - SCREEN_MARGIN - height).max(top);
    (x, y)
}

/// Where a self-test window opens: the lower right of the primary screen's work area.
pub fn lower_right(app: &tauri::AppHandle, width: f64, height: f64) -> Option<(f64, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let logical = (
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    );
    Some(lower_right_of(logical, width, height))
}

/// The ShowWindow commands a self-test may use: those that never activate a
/// window (SW_SHOWNOACTIVATE 4, SW_SHOWMINNOACTIVE 7, SW_SHOWNA 8).
pub fn show_allowed(cmd: i32) -> bool {
    matches!(cmd, 4 | 7 | 8)
}

/// DevTools methods refused: those that could bring a window to the front or
/// act on the browser as a whole.
pub fn cdp_allowed(method: &str) -> bool {
    !(method.starts_with("Browser.")
        || matches!(
            method,
            "Page.bringToFront"
                | "Target.activateTarget"
                | "Target.createTarget"
                | "Target.closeTarget"
        ))
}

/// A self-test command called outside a --self-test run.
#[derive(Debug, thiserror::Error)]
#[error("only in a --self-test run")]
pub struct NotSelfTest;

impl From<NotSelfTest> for String {
    fn from(e: NotSelfTest) -> Self {
        e.to_string()
    }
}

/// A second check in every command, after the registration: only in a --self-test run.
fn require(args: &Args) -> Result<(), NotSelfTest> {
    args.self_test.as_ref().map(|_| ()).ok_or(NotSelfTest)
}

fn launch(app: &tauri::AppHandle) -> Args {
    app.state::<crate::LaunchArgs>().0.clone()
}

fn window_of(
    app: &tauri::AppHandle,
    caller: &tauri::WebviewWindow,
    label: Option<&str>,
) -> Result<tauri::WebviewWindow, String> {
    match label {
        None => Ok(caller.clone()),
        Some(label) => app
            .get_webview_window(label)
            .ok_or_else(|| format!("no window {label}")),
    }
}

/// One DevTools method on a window's page (the caller's by default), or on an
/// attached session (an out-of-process frame); its result.
#[tauri::command]
pub async fn selftest_cdp(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    label: Option<String>,
    method: String,
    params: Option<Value>,
    session: Option<String>,
) -> Result<Value, String> {
    require(&launch(&app))?;
    if !cdp_allowed(&method) {
        return Err(format!("{method} is not allowed in a self-test"));
    }
    let target = window_of(&app, &window, label.as_deref())?;
    #[cfg(windows)]
    {
        crate::capture::devtools::call(
            &target,
            session.as_deref(),
            &method,
            params.unwrap_or_else(|| json!({})),
        )
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (target, params, session);
        Err("the self-test's input needs WebView2 (Windows)".into())
    }
}

#[cfg(windows)]
mod win {
    extern "system" {
        pub fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        pub fn SetWindowPos(
            hwnd: isize,
            after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        pub fn GetForegroundWindow() -> isize;
        pub fn GetWindowTextW(hwnd: isize, text: *mut u16, max: i32) -> i32;
        pub fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        pub fn IsIconic(hwnd: isize) -> i32;
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        pub fn GetExitCodeProcess(process: isize, code: *mut u32) -> i32;
        pub fn CloseHandle(handle: isize) -> i32;
    }
    pub const SWP_NOZORDER: u32 = 0x0004;
    pub const SWP_NOACTIVATE: u32 = 0x0010;
    pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    pub const STILL_ACTIVE: u32 = 259;
}

/// ShowWindow with a non-activating command (`show_allowed`) on a window (the
/// caller's by default); whether it is minimized after.
#[tauri::command]
pub fn selftest_show(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    label: Option<String>,
    cmd: i32,
) -> Result<bool, String> {
    require(&launch(&app))?;
    if !show_allowed(cmd) {
        return Err(format!("ShowWindow {cmd} may activate the window: refused"));
    }
    let target = window_of(&app, &window, label.as_deref())?;
    #[cfg(windows)]
    {
        let hwnd = target.hwnd().map_err(|e| e.to_string())?.0 as isize;
        // SAFETY: plain calls on this app's own window handle; no pointers.
        unsafe {
            win::ShowWindow(hwnd, cmd);
            Ok(win::IsIconic(hwnd) != 0)
        }
    }
    #[cfg(not(windows))]
    {
        if cmd == 7 {
            target.minimize().map_err(|e| e.to_string())?;
        }
        target.is_minimized().map_err(|e| e.to_string())
    }
}

/// Moves and sizes a window (physical pixels) without activating it or changing its place in the z-order.
#[tauri::command]
pub fn selftest_place(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    label: Option<String>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    require(&launch(&app))?;
    let target = window_of(&app, &window, label.as_deref())?;
    #[cfg(windows)]
    {
        let hwnd = target.hwnd().map_err(|e| e.to_string())?.0 as isize;
        // SAFETY: a plain call on this app's own window handle; no pointers.
        unsafe {
            win::SetWindowPos(
                hwnd,
                0,
                x,
                y,
                width,
                height,
                win::SWP_NOZORDER | win::SWP_NOACTIVATE,
            );
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (target, x, y, width, height);
        Err("windows only".into())
    }
}

/// The foreground window: its handle, title and process, and whether it is one of this app's.
#[tauri::command]
pub fn selftest_foreground(app: tauri::AppHandle) -> Result<Value, String> {
    require(&launch(&app))?;
    // SAFETY: the title buffer and its length match; `pid` is a live u32 for the call to write.
    #[cfg(windows)]
    unsafe {
        let fg = win::GetForegroundWindow();
        let mut buf = [0u16; 256];
        let n = win::GetWindowTextW(fg, buf.as_mut_ptr(), buf.len() as i32);
        let title = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        let mut pid = 0u32;
        win::GetWindowThreadProcessId(fg, &mut pid);
        let window = app
            .webview_windows()
            .values()
            .any(|w| w.hwnd().map(|h| h.0 as isize == fg).unwrap_or(false));
        Ok(
            json!({ "hwnd": fg, "pid": pid, "title": title, "ours": window || pid == std::process::id() }),
        )
    }
    #[cfg(not(windows))]
    {
        Ok(json!({ "ours": false }))
    }
}

/// Window activations refused so far (`refuse_activation`).
static REFUSED_ACTIVATIONS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// A CBT hook code that is a window about to be activated (HCBT_ACTIVATE): refused in a self-test run.
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub fn refuses(code: i32) -> bool {
    const HCBT_ACTIVATE: i32 = 5;
    code == HCBT_ACTIVATE
}

/// In a self-test run, no window of the app's UI thread may be activated, by anyone: not WebView2 acting on a
/// page's `window.focus()`, not a window shown or focused by mistake. A thread CBT hook refuses each
/// activation (so the foreground never moves) and counts it (`selftest_activations`), so the scene that
/// caused it fails. Called once, on the UI thread, where every window and webview of the app lives.
#[cfg(windows)]
pub fn refuse_activation() {
    extern "system" {
        fn SetWindowsHookExW(
            id: i32,
            proc_: unsafe extern "system" fn(i32, usize, isize) -> isize,
            module: isize,
            thread: u32,
        ) -> isize;
        fn CallNextHookEx(hook: isize, code: i32, wparam: usize, lparam: isize) -> isize;
        fn GetCurrentThreadId() -> u32;
    }
    const WH_CBT: i32 = 5;
    /// # Safety
    /// Called by the system as a CBT hook procedure, with its arguments passed on unchanged.
    unsafe extern "system" fn hook(code: i32, wparam: usize, lparam: isize) -> isize {
        if code >= 0 && refuses(code) {
            REFUSED_ACTIVATIONS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            return 1;
        }
        CallNextHookEx(0, code, wparam, lparam)
    }
    // SAFETY: `hook` has the HOOKPROC signature; a thread hook needs no module. It stays for the
    // process's life (never unhooked): it is meant to.
    let installed = unsafe { SetWindowsHookExW(WH_CBT, hook, 0, GetCurrentThreadId()) };
    crate::applog::log(
        if installed != 0 {
            crate::applog::Level::Info
        } else {
            crate::applog::Level::Warn
        },
        if installed != 0 {
            "self-test: window activation refused on the UI thread"
        } else {
            "self-test: could not install the hook that refuses window activation"
        },
    );
}

/// How many window activations the run has refused (`refuse_activation`).
#[tauri::command]
pub fn selftest_activations(app: tauri::AppHandle) -> Result<u64, String> {
    require(&launch(&app))?;
    Ok(REFUSED_ACTIVATIONS.load(std::sync::atomic::Ordering::SeqCst))
}

/// Values kept across page loads (a window whose renderer the run crashed reloads).
#[derive(Default)]
pub struct Store(Mutex<HashMap<String, String>>);

#[tauri::command]
pub fn selftest_store(
    app: tauri::AppHandle,
    store: tauri::State<Store>,
    key: String,
    value: Option<String>,
) -> Result<Option<String>, String> {
    require(&launch(&app))?;
    let mut map = store.0.lock().unwrap_or_else(crate::applog::recovered);
    Ok(match value {
        Some(v) => map.insert(key, v),
        None => map.get(&key).cloned(),
    })
}

/// Every live session: its id, its window, and whether it is moving to another.
#[tauri::command]
pub fn selftest_sessions(
    app: tauri::AppHandle,
    sessions: tauri::State<crate::session::SessionManager>,
) -> Result<Value, String> {
    require(&launch(&app))?;
    Ok(Value::Array(
        sessions
            .owners()
            .into_iter()
            .map(|(id, owner, moving)| json!({ "id": id, "owner": owner, "moving": moving }))
            .collect(),
    ))
}

/// Whether process `pid` is still running.
#[tauri::command]
pub fn selftest_process_alive(app: tauri::AppHandle, pid: u32) -> Result<bool, String> {
    require(&launch(&app))?;
    // SAFETY: the handle is checked, `code` is a live u32 for the call to write, and the handle is
    // closed once.
    #[cfg(windows)]
    unsafe {
        let handle = win::OpenProcess(win::PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle == 0 {
            return Ok(false);
        }
        let mut code = 0u32;
        let ok = win::GetExitCodeProcess(handle, &mut code) != 0;
        win::CloseHandle(handle);
        Ok(ok && code == win::STILL_ACTIVE)
    }
    #[cfg(not(windows))]
    {
        // SAFETY: signal 0 only checks that `pid` exists; nothing is sent.
        Ok(unsafe { libc::kill(pid as i32, 0) } == 0)
    }
}

/// The app log from byte `from` on, and where it ends now (the next call's `from`).
#[tauri::command]
pub fn selftest_log(app: tauri::AppHandle, from: u64) -> Result<Value, String> {
    require(&launch(&app))?;
    let path = log_dir(profile().ok_or("no profile")?).join("termpaper.log");
    let (text, next) = crate::applog::read_from(&path, from)?;
    Ok(json!({ "text": text, "next": next }))
}

/// Whether `name` is a plain file name a scene may write in the profile's `files` folder.
pub fn plain_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Writes `base64` (decoded) to `name` in the profile's `files` folder, for a scene's program to read; its path.
#[tauri::command]
pub fn selftest_write_file(
    app: tauri::AppHandle,
    name: String,
    base64: String,
) -> Result<String, String> {
    use base64::Engine;
    require(&launch(&app))?;
    if !plain_file_name(&name) {
        return Err(format!("not a plain file name: {name}"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.as_bytes())
        .map_err(|e| e.to_string())?;
    let dir = profile().ok_or("no profile")?.join("files");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&name);
    std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// The folders of the snapshot folder (TERMPAPER_SELFTEST_SNAPSHOTS) a scene may use: the screenshots it
/// compares against, those it took, and where they differ.
pub fn snapshot_folder_allowed(folder: &str) -> bool {
    matches!(folder, "baseline" | "current" | "diff")
}

/// A file of the snapshot folder that scripts/self-test.ps1 names (TERMPAPER_SELFTEST_SNAPSHOTS), in one of
/// its folders (`snapshot_folder_allowed`): read (its contents as base64, or null if there is none), written
/// from `base64`, or removed. Errs when the run was given no snapshot folder.
#[tauri::command]
pub fn selftest_snapshot(
    app: tauri::AppHandle,
    action: String,
    folder: String,
    name: String,
    base64: Option<String>,
) -> Result<Option<String>, String> {
    use base64::Engine;
    require(&launch(&app))?;
    if !snapshot_folder_allowed(&folder) || !plain_file_name(&name) {
        return Err(format!("not a snapshot file: {folder}/{name}"));
    }
    let root = std::env::var("TERMPAPER_SELFTEST_SNAPSHOTS")
        .ok()
        .filter(|r| !r.trim().is_empty())
        .ok_or("no snapshot folder")?;
    let dir = PathBuf::from(root.trim()).join(&folder);
    let path = dir.join(&name);
    match action.as_str() {
        "read" => match std::fs::read(&path) {
            Ok(bytes) => Ok(Some(
                base64::engine::general_purpose::STANDARD.encode(bytes),
            )),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("{}: {e}", path.display())),
        },
        "write" => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(base64.unwrap_or_default().as_bytes())
                .map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
            Ok(None)
        }
        "remove" => {
            if path.is_file() {
                std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            }
            Ok(None)
        }
        _ => Err(format!("no snapshot action {action}")),
    }
}

/// The system's frame (Windows): what DWM's caption buttons and the top band answer, and what each of
/// `points` (CSS px in the caller's client area) hits, found without the pointer (`frame::hits`). Sync,
/// on the main thread, where the window is.
#[tauri::command]
pub fn selftest_frame_hits(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    points: Vec<[f64; 2]>,
) -> Result<Value, String> {
    require(&launch(&app))?;
    #[cfg(windows)]
    return Ok(crate::frame::hits(&window, &points));
    #[cfg(not(windows))]
    {
        let _ = (window, points);
        Err("windows only".into())
    }
}

/// Whether a scene may read environment variable `name`: only the self-test's own (TERMPAPER_SELFTEST_*).
pub fn env_allowed(name: &str) -> bool {
    name.starts_with("TERMPAPER_SELFTEST_") && name.len() > "TERMPAPER_SELFTEST_".len()
}

/// One of the self-test's own environment variables (`env_allowed`), as the run was started with.
#[tauri::command]
pub fn selftest_env(app: tauri::AppHandle, name: String) -> Result<Option<String>, String> {
    require(&launch(&app))?;
    if !env_allowed(&name) {
        return Err(format!("{name} is not a self-test variable"));
    }
    Ok(std::env::var(&name).ok())
}

/// The web engine's settings of a window (the caller's by default): its own menus, keys and surfaces, all off.
#[tauri::command]
pub async fn selftest_engine(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    label: Option<String>,
) -> Result<Value, String> {
    require(&launch(&app))?;
    let target = window_of(&app, &window, label.as_deref())?;
    Ok(crate::engine::read(&target).await?)
}

/// The run's profile folder.
#[tauri::command]
pub fn selftest_profile(app: tauri::AppHandle) -> Result<String, String> {
    require(&launch(&app))?;
    Ok(profile()
        .ok_or("no profile")?
        .to_string_lossy()
        .into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_test_commands_reach_their_handler_only_in_a_self_test_run() {
        assert!(routes_to_self_test("selftest_cdp", true));
        assert!(!routes_to_self_test("selftest_cdp", false));
        assert!(!routes_to_self_test("write_to_pty", true));
        assert!(!routes_to_self_test("write_to_pty", false));
    }

    /// A listed command's own name (its last path segment).
    fn command(listed: &str) -> &str {
        listed.rsplit("::").next().unwrap().trim()
    }

    #[test]
    fn the_app_handler_lists_no_self_test_command() {
        // Outside a self-test run every command goes to the app's handler: none there may be a self-test one.
        let (names, _) = crate::app_commands();
        assert!(names.len() > 20, "{names:?}");
        assert!(
            names.iter().all(|n| !command(n).starts_with(COMMAND_PREFIX)
                && !command(n).starts_with("self_test_")),
            "{names:?}"
        );
    }

    #[test]
    fn every_self_test_command_is_named_with_the_prefix() {
        let (names, _) = crate::harness_commands();
        assert!(names.len() >= 13, "{names:?}");
        assert!(
            names.iter().all(|n| command(n).starts_with(COMMAND_PREFIX)),
            "{names:?}"
        );
    }

    #[test]
    fn a_self_test_run_always_has_a_profile_of_its_own() {
        let temp = Path::new("T");
        let run = Args {
            self_test: Some("app".into()),
            ..Args::default()
        };
        let chosen = choose_profile(&run, temp, 7).unwrap();
        assert!(chosen.starts_with(temp));
        assert!(chosen.to_string_lossy().ends_with("-7"));
        let given = Args {
            profile: Some("P".into()),
            ..run
        };
        // Made absolute, from the folder the app started in.
        let here = std::env::current_dir().unwrap();
        assert_eq!(choose_profile(&given, temp, 7), Some(here.join("P")));
        assert_eq!(choose_profile(&Args::default(), temp, 7), None);
        assert_eq!(
            choose_profile(
                &Args {
                    profile: Some("Q".into()),
                    ..Args::default()
                },
                temp,
                7
            ),
            Some(here.join("Q"))
        );
    }

    #[test]
    fn the_profile_holds_data_log_and_webview_folders() {
        let p = Path::new("prof");
        assert_eq!(data_dir(p), p.join("data"));
        assert_eq!(log_dir(p), p.join("logs"));
        assert_eq!(webview_dir(p), p.join("webview2"));
    }

    #[test]
    fn only_non_activating_show_commands_are_allowed() {
        for cmd in [4, 7, 8] {
            assert!(show_allowed(cmd), "{cmd}");
        }
        // SW_SHOWNORMAL, SW_SHOWMINIMIZED, SW_SHOWMAXIMIZED, SW_SHOW, SW_RESTORE, SW_SHOWDEFAULT activate.
        for cmd in [0, 1, 2, 3, 5, 6, 9, 10, 11] {
            assert!(!show_allowed(cmd), "{cmd}");
        }
    }

    #[test]
    fn a_self_test_window_opens_in_the_lower_right() {
        // A 1920 Ã— 1040 work area (a taskbar below it), 900 Ã— 600 window: 20 px from the right and bottom.
        assert_eq!(
            lower_right_of((0.0, 0.0, 1920.0, 1040.0), 900.0, 600.0),
            (1000.0, 420.0)
        );
        // A second screen to the left of the first.
        assert_eq!(
            lower_right_of((-1280.0, 0.0, 1280.0, 1000.0), 900.0, 600.0),
            (-920.0, 380.0)
        );
        // A window larger than the screen keeps its top left on it.
        assert_eq!(
            lower_right_of((0.0, 0.0, 800.0, 500.0), 900.0, 600.0),
            (0.0, 0.0)
        );
    }

    #[test]
    fn devtools_methods_that_could_activate_a_window_are_refused() {
        assert!(cdp_allowed("Input.dispatchKeyEvent"));
        assert!(cdp_allowed("Runtime.evaluate"));
        assert!(cdp_allowed("Page.crash"));
        assert!(!cdp_allowed("Page.bringToFront"));
        assert!(!cdp_allowed("Target.activateTarget"));
        assert!(!cdp_allowed("Target.createTarget"));
        assert!(!cdp_allowed("Browser.close"));
    }

    #[test]
    fn scenes_write_only_plain_file_names_in_the_profile() {
        for ok in ["paste.txt", "soh-1338.bin", "big_8MB.dat"] {
            assert!(plain_file_name(ok), "{ok}");
        }
        for bad in [
            "",
            "..",
            ".hidden",
            "a/b",
            "a\\b",
            "C:x",
            "x y",
            &"n".repeat(65),
        ] {
            assert!(!plain_file_name(bad), "{bad}");
        }
    }

    #[test]
    fn scenes_use_only_the_snapshot_folders() {
        for ok in ["baseline", "current", "diff"] {
            assert!(snapshot_folder_allowed(ok), "{ok}");
        }
        for bad in ["", ".", "..", "base", "baseline/..", "C:\\"] {
            assert!(!snapshot_folder_allowed(bad), "{bad}");
        }
    }

    #[test]
    fn shells_get_none_of_the_runs_own_variables() {
        // The self-test's own: never.
        assert_eq!(
            shell_env("TERMPAPER_SELFTEST_ROOT", false, None, &[]),
            ShellEnv::Remove
        );
        assert_eq!(
            shell_env("TERMPAPER_SELFTEST_SCENES", true, None, &[]),
            ShellEnv::Remove
        );
        // The WebView2 folder: only when the run set it, and then the user's own value comes back.
        assert_eq!(
            shell_env("WEBVIEW2_USER_DATA_FOLDER", false, None, &[]),
            ShellEnv::Keep
        );
        assert_eq!(
            shell_env("WEBVIEW2_USER_DATA_FOLDER", true, None, &[]),
            ShellEnv::Remove
        );
        assert_eq!(
            shell_env("WEBVIEW2_USER_DATA_FOLDER", true, Some("D:/mine"), &[]),
            ShellEnv::Set("D:/mine".into())
        );
        for name in ["PATH", "PYTHONPATH", "TERMPAPER"] {
            assert_eq!(shell_env(name, true, None, &[]), ShellEnv::Keep, "{name}");
        }
        // The pane variables the app was started with (from another run's pane): the pane sets its own.
        for name in [
            "TERMPAPER_PANE_ID",
            "TERMPAPER_WINDOW",
            "TERMPAPER_PROFILE",
            "TERMPAPER_RUN",
        ] {
            assert_eq!(
                shell_env(name, false, None, &[]),
                ShellEnv::Remove,
                "{name}"
            );
        }
    }

    #[test]
    fn shells_get_none_of_what_the_app_set_for_itself_at_start() {
        let kept = [
            "DBUS_SESSION_BUS_ADDRESS".to_string(),
            "NO_AT_BRIDGE".into(),
        ];
        for name in ["DBUS_SESSION_BUS_ADDRESS", "NO_AT_BRIDGE"] {
            assert_eq!(
                shell_env(name, false, None, &kept),
                ShellEnv::Remove,
                "{name}"
            );
            // A real bus's address, or the user's own NO_AT_BRIDGE: the app set none, the shell keeps it.
            assert_eq!(shell_env(name, false, None, &[]), ShellEnv::Keep, "{name}");
        }
        assert_eq!(shell_env("PATH", false, None, &kept), ShellEnv::Keep);
    }

    #[test]
    fn the_hook_refuses_activation_and_nothing_else() {
        assert!(refuses(5)); // HCBT_ACTIVATE
        for code in [0, 1, 2, 3, 4, 6, 7, 8, 9] {
            assert!(!refuses(code), "{code}");
        }
    }

    #[test]
    fn scenes_read_only_the_self_tests_own_variables() {
        assert!(env_allowed("TERMPAPER_SELFTEST_SCENES"));
        assert!(env_allowed("TERMPAPER_SELFTEST_ROOT"));
        assert!(!env_allowed("TERMPAPER_SELFTEST_"));
        assert!(!env_allowed("PATH"));
        assert!(!env_allowed("USERPROFILE"));
    }

    #[test]
    fn commands_refuse_outside_a_self_test_run() {
        assert!(require(&Args::default()).is_err());
        assert!(require(&Args {
            profile: Some("P".into()),
            ..Args::default()
        })
        .is_err());
        assert!(require(&Args {
            self_test: Some("app".into()),
            ..Args::default()
        })
        .is_ok());
    }
}
