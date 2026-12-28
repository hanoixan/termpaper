//! A window's page recycled when its page process holds too much: every POLL, each window's page process
//! footprint is read, and past the platform's threshold the window is asked (`EVENT`) to recycle. The page
//! answers only when it is idle (not focused, no key in the last minute, no full-screen program and no live
//! protocol page in its panes: src/recycle.ts): it saves its session in full, history included, and calls
//! `recycle_page`, which ends its page process as a crash would (`end_page`); crash.rs's reload brings the
//! page back in a new process, and the page restores its panes (shells in their folders, history) from
//! the files it just saved, as after a crash. A busy page says so (`recycle_deferred`) and is asked again at
//! the next poll. Before the page is asked, and again before its process is ended, every pane of the
//! window must be idle at its shell's prompt with nothing running (pane_idle.rs; the ruling of
//! 2026-11-17: a recycle never ends a running program); a window past its threshold but busy is logged,
//! at most once a gap, and tried again at the next poll. Never more than once in GAP for a window. Each recycle is logged, with the footprint
//! before, and the footprint after at the next poll.
//!
//! Why: the soaks' pages grew past what any cache explains, in memory the engine holds outside the page's
//! JS and DOM (reference/designs/soak-test.md, the hunts of 2026-11-14 to 16): WKWebView's GPU-owned
//! memory and dirtied regions, WebKitGTK's own allocator and glibc's held free memory, which only a new
//! process gives back. Thresholds (`threshold_mb`), each far above a working window's page: the Mac
//! 1024 MB (its pages ran 200 to 410 MB in 2-hour soaks, still rising); Linux 768 MB (WebKit's own
//! memory pressure, backend.rs, trims a page at 384 MB, and pages ran 150 to 320 MB); Windows 1024 MB
//! (WebView2's renderers ran 90 to 310 MB, and Chromium purges under pressure). Overrides, for tests:
//! TERMPAPER_RECYCLE_MB (0: never), TERMPAPER_RECYCLE_GAP_MIN, TERMPAPER_RECYCLE_POLL_S.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The event a window is asked to recycle by: `{"footprintMb": n}`.
pub const EVENT: &str = "termpaper://recycle";

#[cfg(target_os = "macos")]
const THRESHOLD_MB: u64 = 1024;
#[cfg(target_os = "linux")]
const THRESHOLD_MB: u64 = 768;
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
const THRESHOLD_MB: u64 = 1024;
const GAP: Duration = Duration::from_secs(30 * 60);
const POLL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Settings {
    pub threshold_mb: u64,
    pub gap: Duration,
    pub poll: Duration,
}

/// The overrides' variables, each with the most it takes (MB; minutes and seconds: a year at most).
const LIMITS: [(&str, f64); 3] = [
    ("TERMPAPER_RECYCLE_MB", 1_048_576.0),
    ("TERMPAPER_RECYCLE_GAP_MIN", 525_600.0),
    ("TERMPAPER_RECYCLE_POLL_S", 31_536_000.0),
];

/// Variable `k`'s number when it is one Termpaper takes (finite, not negative, within its limit), None
/// when it is not set, Err with why it is ignored otherwise.
fn number(var: &impl Fn(&str) -> Option<String>, k: &str) -> Result<Option<f64>, String> {
    let Some(text) = var(k) else {
        return Ok(None);
    };
    let max = LIMITS
        .iter()
        .find(|(name, _)| *name == k)
        .map_or(f64::MAX, |(_, m)| *m);
    match text.trim().parse::<f64>() {
        Ok(v) if v.is_finite() && (0.0..=max).contains(&v) => Ok(Some(v)),
        _ => Err(format!("{k}={text} ignored (a number from 0 to {max})")),
    }
}

/// The platform's settings, each overridden by its variable when it is a number in range.
pub fn settings(var: impl Fn(&str) -> Option<String>) -> Settings {
    let num = |k: &str| number(&var, k).ok().flatten();
    Settings {
        threshold_mb: num("TERMPAPER_RECYCLE_MB").map_or(THRESHOLD_MB, |v| v as u64),
        gap: num("TERMPAPER_RECYCLE_GAP_MIN")
            .and_then(|m| Duration::try_from_secs_f64(m * 60.0).ok())
            .unwrap_or(GAP),
        poll: num("TERMPAPER_RECYCLE_POLL_S")
            .filter(|s| *s >= 1.0)
            .and_then(|s| Duration::try_from_secs_f64(s).ok())
            .unwrap_or(POLL),
    }
}

/// Why each override that is set is ignored (logged at the start).
pub fn ignored(var: impl Fn(&str) -> Option<String>) -> Vec<String> {
    LIMITS
        .iter()
        .filter_map(|(k, _)| number(&var, k).err())
        .collect()
}

/// Whether a page at `footprint_mb` is asked to recycle now: over a threshold that is on (not 0), and its
/// window not recycled within `gap` of `now`.
pub fn due(footprint_mb: f64, s: &Settings, last: Option<Instant>, now: Instant) -> bool {
    s.threshold_mb > 0
        && footprint_mb > s.threshold_mb as f64
        && last.is_none_or(|at| now.saturating_duration_since(at) >= s.gap)
}

/// Each window's last recycle, the footprint it had then, whether its after is logged, and its page
/// process where the engine does not say it (Linux).
#[derive(Default)]
struct Window {
    last: Option<Instant>,
    before_mb: f64,
    after_logged: bool,
    deferred: Option<String>,
    /// When its panes' being busy was last logged (once a gap).
    busy_logged: Option<Instant>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pid: Option<u32>,
    /// Linux: its page has loaded and its web process is not matched yet: the order it loaded in.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    waiting: Option<u64>,
    /// Linux: its waiting is logged.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    unmatched_logged: bool,
}

static WINDOWS: Mutex<Option<HashMap<String, Window>>> = Mutex::new(None);

fn with_window<T>(label: &str, f: impl FnOnce(&mut Window) -> T) -> T {
    let mut all = WINDOWS.lock().unwrap_or_else(|p| p.into_inner());
    f(all
        .get_or_insert_with(Default::default)
        .entry(label.to_string())
        .or_default())
}

/// Window `label` is gone.
pub fn forget(label: &str) {
    if let Some(all) = WINDOWS.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
        all.remove(label);
    }
    #[cfg(target_os = "macos")]
    LOADS_ITSELF
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .retain(|(l, _)| l != label);
}

/// Why window `label`'s panes are busy (pane_idle.rs), as one line, or None when every one is idle.
fn panes_busy(app: &tauri::AppHandle, label: &str) -> Option<String> {
    use tauri::Manager;
    let busy = app.state::<crate::session::SessionManager>().busy_in(label);
    (!busy.is_empty()).then(|| {
        busy.iter()
            .map(|(id, why)| format!("pane {id}: {why}"))
            .collect::<Vec<_>>()
            .join("; ")
    })
}

/// Logs that window `label`, past its threshold, is kept as its panes are busy: at most once a gap.
fn log_busy(label: &str, why: &str, mb: f64, gap: Duration) {
    let now = Instant::now();
    let say = with_window(label, |w| {
        let say = w
            .busy_logged
            .is_none_or(|at| now.saturating_duration_since(at) >= gap);
        if say {
            w.busy_logged = Some(now);
        }
        say
    });
    if say {
        crate::applog::info(&format!(
            "recycle: window {label}'s page at {mb:.0} MB is past its threshold but kept: {why} (tried again at each check)"
        ));
    }
}

/// The watch's gap, for `recycle_page`.
static GAP_NOW: Mutex<Option<Duration>> = Mutex::new(None);

/// Starts the watch (none when the threshold is 0).
pub fn start(app: &tauri::AppHandle) {
    for why in ignored(|k| std::env::var(k).ok()) {
        crate::applog::warn(&format!("recycle: {why}"));
    }
    let s = settings(|k| std::env::var(k).ok());
    *GAP_NOW.lock().unwrap_or_else(|p| p.into_inner()) = Some(s.gap);
    if s.threshold_mb == 0 {
        crate::applog::info("recycle: off (TERMPAPER_RECYCLE_MB=0)");
        return;
    }
    crate::applog::info(&format!(
        "recycle: a window's page past {} MB, idle, at most once in {} min (checked every {} s)",
        s.threshold_mb,
        s.gap.as_secs() / 60,
        s.poll.as_secs()
    ));
    let app = app.clone();
    if let Err(e) = std::thread::Builder::new()
        .name("recycle".into())
        .spawn(move || loop {
            std::thread::sleep(s.poll);
            check(&app, &s);
        })
    {
        crate::applog::warn(&format!("recycle: no watcher thread: {e}"));
    }
}

fn check(app: &tauri::AppHandle, s: &Settings) {
    use tauri::{Emitter, Manager};
    #[cfg(target_os = "linux")]
    match_pages();
    for (label, window) in app.webview_windows() {
        let Some(mb) = footprint_mb(&window) else {
            continue;
        };
        let now = Instant::now();
        let ask = with_window(&label, |w| {
            if let Some(at) = w.last {
                if !w.after_logged && now.saturating_duration_since(at) >= s.poll {
                    w.after_logged = true;
                    crate::applog::info(&format!(
                        "recycle: window {label}'s page now {mb:.0} MB (was {:.0} MB)",
                        w.before_mb
                    ));
                }
            }
            due(mb, s, w.last, now)
        });
        if ask {
            if let Some(why) = panes_busy(app, &label) {
                log_busy(&label, &why, mb, s.gap);
                continue;
            }
            if let Err(e) = window.emit_to(
                window.label(),
                EVENT,
                serde_json::json!({ "footprintMb": mb.round() }),
            ) {
                crate::applog::warn(&format!("recycle: window {label} not asked: {e}"));
            }
        }
    }
}

/// The page says it is busy: logged once a reason, asked again at the next poll.
#[tauri::command]
pub fn recycle_deferred(window: tauri::WebviewWindow, why: String) {
    let label = window.label().to_string();
    let new = with_window(&label, |w| {
        let new = w.deferred.as_deref() != Some(why.as_str());
        w.deferred = Some(why.clone());
        new
    });
    if new {
        crate::applog::info(&format!("recycle: window {label} deferred ({why})"));
    }
}

/// The page is idle and its session saved: its process is ended, and crash.rs's reload brings it back.
/// False, and nothing ended, when a pane has become busy since the ask (pane_idle.rs): the page lets go,
/// and is asked again at a later check.
#[tauri::command]
pub fn recycle_page(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    footprint_mb: f64,
) -> Result<bool, String> {
    let label = window.label().to_string();
    if let Some(why) = panes_busy(&app, &label) {
        let gap = GAP_NOW
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .unwrap_or(GAP);
        log_busy(&label, &why, footprint_mb, gap);
        return Ok(false);
    }
    with_window(&label, |w| {
        w.last = Some(Instant::now());
        w.before_mb = footprint_mb;
        w.after_logged = false;
        w.deferred = None;
        w.busy_logged = None;
        #[cfg(target_os = "linux")]
        {
            // Its new process is matched as its page loads again (`page_ready`).
            w.pid = None;
        }
    });
    crate::applog::info(&format!(
        "recycle: window {label}'s page at {footprint_mb:.0} MB: its process ended, the page comes back from its saved session"
    ));
    crate::dev_harness::page_going(&label);
    mark_recycling(&label);
    after_end(&label, end_page(&window)).map(|()| true)
}

/// What `end_page` answered for a recycle: when it failed, no end of the page comes, so its mark is
/// taken back (a crash after it is a crash).
fn after_end(label: &str, ended: Result<(), String>) -> Result<(), String> {
    if ended.is_err() {
        clear_recycling(label);
    }
    ended
}

/// Ends the window's page process as a crash would: WebView2's renderer crashed (CDP Page.crash),
/// WebKitGTK's web process terminated, WebKit's WebContent process killed. The engines' crash handlers
/// (crash.rs) reload the page.
pub fn end_page(window: &tauri::WebviewWindow) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    #[cfg(target_os = "macos")]
    let label = window.label().to_string();
    window
        .with_webview(move |webview| {
            #[cfg(windows)]
            let ended = (|| -> Result<(), String> {
                use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                use windows::core::w;
                // SAFETY: a COM getter on the window's live controller, on the main thread
                // (`with_webview`); it answers an owned interface or an error.
                let core =
                    unsafe { webview.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
                let handler =
                    CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|result, _| {
                        // Answered with an error once the renderer has gone, as a rule (WebView2 says
                        // the call's target went away): logged as it came. A page that lives on lets go
                        // of its recycle after a while (recycle.ts), and says so.
                        if let Err(e) = result {
                            crate::applog::info(&format!("recycle: Page.crash answered {e}"));
                        }
                        Ok(())
                    }));
                // SAFETY: both strings are static, NUL-terminated wide literals; the handler is a COM
                // object the call takes its own reference to.
                unsafe { core.CallDevToolsProtocolMethod(w!("Page.crash"), w!("{}"), &handler) }
                    .map_err(|e| e.to_string())
            })();
            #[cfg(target_os = "linux")]
            let ended = {
                use webkit2gtk::WebViewExt;
                webview.inner().terminate_web_process();
                Ok(())
            };
            #[cfg(target_os = "macos")]
            let ended = {
                use objc2::runtime::AnyObject;
                use objc2::{msg_send, sel};
                // SAFETY: `with_webview` runs this on the main thread with wry's WKWebView, a live
                // Objective-C object (never null while the window is) retained by the window for at
                // least as long as this closure runs; it is only borrowed here.
                let wk = unsafe { &*(webview.inner() as *const AnyObject) };
                // macOS 26's WebKit ends the process for `_killWebContentProcessAndResetState`, and tells
                // the navigation delegate (crash.rs reloads); plain `_killWebContentProcess` left it
                // running there (a bare WKWebView kept the same pid, and nothing was told).
                // SAFETY (this block's message sends): `wk` is a live WKWebView on the main thread;
                // the private selectors are sent only after respondsToSelector: says it has them,
                // and each send's return type is the one the selector declares.
                let reset: bool = unsafe {
                    msg_send![wk, respondsToSelector: sel!(_killWebContentProcessAndResetState)]
                };
                let plain: bool =
                    unsafe { msg_send![wk, respondsToSelector: sel!(_killWebContentProcess)] };
                if reset {
                    // The reset forgets the page's address too, so a reload loads nothing: the page is
                    // loaded again from its address here, and crash.rs leaves it (`loads_itself`).
                    let url: *mut AnyObject = unsafe { msg_send![wk, URL] };
                    let url: Option<objc2::rc::Retained<AnyObject>> =
                        unsafe { objc2::rc::Retained::retain(url) };
                    if url.is_some() {
                        mark_loads_itself(&label);
                    }
                    let _: () = unsafe { msg_send![wk, _killWebContentProcessAndResetState] };
                    if let Some(url) = url {
                        let request: *mut AnyObject = unsafe {
                            msg_send![objc2::class!(NSURLRequest), requestWithURL: &*url]
                        };
                        let _: *mut AnyObject = unsafe { msg_send![wk, loadRequest: request] };
                    }
                    Ok(())
                } else if plain {
                    let _: () = unsafe { msg_send![wk, _killWebContentProcess] };
                    Ok(())
                } else {
                    Err("this WebKit cannot end a page's process".to_string())
                }
            };
            #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
            let ended = {
                let _ = webview; // Unused on this platform.
                Err("no page process to end on this platform".to_string())
            };
            // The receiver gone (timed out): nobody waits for the answer.
            let _ = tx.send(ended);
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the page process was not ended".to_string())?
}

/// macOS: windows whose page `end_page` loads again itself: their next process ending is not crash.rs's
/// to reload.
/// Each mark with when it was made: one older than `MARK_FOR` is stale (WebKit never said the process
/// ended), and a real crash after it is crash.rs's to reload.
#[cfg(target_os = "macos")]
static LOADS_ITSELF: Mutex<Vec<(String, Instant)>> = Mutex::new(Vec::new());

/// Windows whose page a recycle ended (`recycle_page`), with when: the engine's word that the page's
/// process ended is then logged as the recycle's, at info, not as a crash (crash.rs).
static RECYCLING: Mutex<Vec<(String, Instant)>> = Mutex::new(Vec::new());

fn mark_recycling(label: &str) {
    RECYCLING
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .push((label.to_string(), Instant::now()));
}

/// Whether window `label`'s page process ended for a recycle: a mark from `recycle_page` within
/// `MARK_FOR`. Not taken, as an engine may say it more than once for one end; stale marks are dropped.
// Read by crash.rs's watchers (Windows, Linux); macOS's has no word of a page's process ending.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn recycling(label: &str) -> bool {
    let mut all = RECYCLING.lock().unwrap_or_else(|p| p.into_inner());
    marked(&mut all, label, Instant::now())
}

/// Takes back window `label`'s recycle mark: its page is back, or its end did not happen.
fn clear_recycling(label: &str) {
    RECYCLING
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .retain(|(l, _)| l != label);
}

/// Whether `all` has a fresh mark for `label`, dropping stale ones.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn marked(all: &mut Vec<(String, Instant)>, label: &str, now: Instant) -> bool {
    all.retain(|(_, at)| now.saturating_duration_since(*at) < MARK_FOR);
    all.iter().any(|(l, _)| l == label)
}

/// How long after `end_page` WebKit's word that the page's process ended is taken for the recycle's.
const MARK_FOR: Duration = Duration::from_secs(10);

#[cfg(target_os = "macos")]
fn mark_loads_itself(label: &str) {
    LOADS_ITSELF
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .push((label.to_string(), Instant::now()));
}

/// macOS: whether window `label`'s page process ended under `end_page`, which loads the page again itself
/// (taken once; stale marks dropped).
#[cfg(target_os = "macos")]
pub fn loads_itself(label: &str) -> bool {
    let mut all = LOADS_ITSELF.lock().unwrap_or_else(|p| p.into_inner());
    taken(&mut all, label, Instant::now())
}

/// Takes `label`'s fresh mark from `all`, dropping stale ones.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn taken(all: &mut Vec<(String, Instant)>, label: &str, now: Instant) -> bool {
    all.retain(|(_, at)| now.saturating_duration_since(*at) < MARK_FOR);
    match all.iter().position(|(l, _)| l == label) {
        Some(i) => {
            all.remove(i);
            true
        }
        None => false,
    }
}

/// The window's page process's footprint in MB, or None when it cannot be read.
fn footprint_mb(window: &tauri::WebviewWindow) -> Option<f64> {
    let pid = page_pid(window)?;
    process_mb(pid)
}

/// The order pages loaded in (Linux's matching).
#[cfg(target_os = "linux")]
static LOADED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// The window's page has loaded (window_ready): a recycle's mark is done with, so the reloaded page's
/// own crash is logged as one. Linux: its web process is matched now, or at a later check
/// (`match_pages`); WebKitGTK says no view's process, and each view has its own, started for its first
/// load.
pub fn page_ready(label: &str) {
    clear_recycling(label);
    #[cfg(target_os = "linux")]
    match_ready(label);
}

#[cfg(target_os = "linux")]
fn match_ready(label: &str) {
    with_window(label, |w| {
        w.pid = None;
        w.waiting = Some(LOADED.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
        w.unmatched_logged = false;
    });
    match_pages();
}

/// Linux: matches the windows waiting for their web process with Termpaper's web processes no window
/// has. When as many are free as wait, the process started first goes with the window made first
/// (`made_order`), and so on; otherwise (a process not started yet, or one WebKit keeps spare) they wait
/// for the next check, each logged once.
#[cfg(target_os = "linux")]
fn match_pages() {
    let procs = web_processes();
    let mut all = WINDOWS.lock().unwrap_or_else(|p| p.into_inner());
    let all = all.get_or_insert_with(Default::default);
    let claimed: Vec<u32> = all.values().filter_map(|w| w.pid).collect();
    let free: Vec<(u32, u64)> = procs
        .into_iter()
        .filter(|(p, _)| !claimed.contains(p))
        .collect();
    let waiting: Vec<(String, u64)> = all
        .iter()
        .filter_map(|(l, w)| w.waiting.map(|at| (l.clone(), at)))
        .collect();
    for (label, pid) in matched(waiting.clone(), free.clone()) {
        if let Some(w) = all.get_mut(&label) {
            w.pid = Some(pid);
            w.waiting = None;
        }
    }
    for (label, w) in all.iter_mut() {
        if w.waiting.is_some() && !w.unmatched_logged {
            w.unmatched_logged = true;
            crate::applog::info(&format!(
                "recycle: window {label}'s page process is not matched yet ({} windows waiting, {} web processes free); tried again at each check",
                waiting.len(),
                free.len()
            ));
        }
    }
}

/// The order a window was made in: the main window first, then by the time in its label
/// (`termpaper-<ms>`), then by when its page loaded.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn made_order(label: &str, loaded: u64) -> (u64, u64) {
    let made = if label == "main" {
        0
    } else {
        label
            .rsplit('-')
            .next()
            .and_then(|t| t.parse::<u64>().ok())
            .unwrap_or(u64::MAX)
    };
    (made, loaded)
}

/// The windows waiting (label, load order) matched with the free processes (pid, start time) when as
/// many are free as wait: in the order the windows were made and the processes started. None otherwise.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn matched(mut waiting: Vec<(String, u64)>, mut free: Vec<(u32, u64)>) -> Vec<(String, u32)> {
    if waiting.is_empty() || waiting.len() != free.len() {
        return Vec::new();
    }
    waiting.sort_by_key(|(l, at)| made_order(l, *at));
    free.sort_by_key(|(pid, started)| (*started, *pid));
    waiting
        .into_iter()
        .zip(free)
        .map(|((l, _), (pid, _))| (l, pid))
        .collect()
}

/// Linux: Termpaper's WebKitWebProcess children, each with its start time (clock ticks after boot).
#[cfg(target_os = "linux")]
fn web_processes() -> Vec<(u32, u64)> {
    let me = std::process::id();
    crate::pane_idle::processes()
        .into_iter()
        .filter(|p| p.comm.starts_with("WebKitWebProces") && p.ppid == me)
        .map(|p| (p.pid, p.started))
        .collect()
}

#[cfg(target_os = "linux")]
fn page_pid(window: &tauri::WebviewWindow) -> Option<u32> {
    with_window(window.label(), |w| w.pid)
}

/// Linux: private memory (smaps_rollup's Private_Clean and Private_Dirty), as the soak reads it.
#[cfg(target_os = "linux")]
fn process_mb(pid: u32) -> Option<f64> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).ok()?;
    let kb: u64 = text
        .lines()
        .filter(|l| l.starts_with("Private_Clean:") || l.starts_with("Private_Dirty:"))
        .filter_map(|l| l.split_whitespace().nth(1)?.parse::<u64>().ok())
        .sum();
    Some(kb as f64 / 1024.0)
}

/// macOS: WebKit's own name for the view's WebContent process.
#[cfg(target_os = "macos")]
fn page_pid(window: &tauri::WebviewWindow) -> Option<u32> {
    let (tx, rx) = std::sync::mpsc::channel::<Option<u32>>();
    window
        .with_webview(move |webview| {
            use objc2::runtime::AnyObject;
            use objc2::{msg_send, sel};
            // SAFETY: as in `end_page`: wry's live WKWebView, borrowed on the main thread for this
            // closure; the private selector is sent only after respondsToSelector: says it exists.
            let wk = unsafe { &*(webview.inner() as *const AnyObject) };
            let responds: bool =
                unsafe { msg_send![wk, respondsToSelector: sel!(_webProcessIdentifier)] };
            let pid: i32 = if responds {
                // SAFETY: the selector exists (checked) and answers a pid_t.
                unsafe { msg_send![wk, _webProcessIdentifier] }
            } else {
                0
            };
            // The receiver gone (timed out): nobody waits for the answer.
            let _ = tx.send((pid > 0).then_some(pid as u32));
        })
        .ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok()?
}

/// macOS: the process's physical footprint (what Activity Monitor and the soak show).
#[cfg(target_os = "macos")]
fn process_mb(pid: u32) -> Option<f64> {
    // SAFETY: rusage_info_v2 is plain integers, valid all zero.
    let mut info: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
    // SAFETY: `info` is a live rusage_info_v2, the struct RUSAGE_INFO_V2 asks the call to fill.
    let ok = unsafe {
        libc::proc_pid_rusage(
            pid as i32,
            libc::RUSAGE_INFO_V2,
            &mut info as *mut _ as *mut libc::rusage_info_t,
        )
    };
    (ok == 0).then(|| info.ri_phys_footprint as f64 / 1048576.0)
}

/// Windows: the renderer process whose frames include the view's main frame (WebView2's process
/// extended infos, matched by frame id).
#[cfg(windows)]
fn page_pid(window: &tauri::WebviewWindow) -> Option<u32> {
    let (tx, rx) = std::sync::mpsc::channel::<Option<u32>>();
    window
        .with_webview(move |webview| {
            use webview2_com::GetProcessExtendedInfosCompletedHandler;
            use webview2_com::Microsoft::Web::WebView2::Win32::*;
            use windows::core::Interface;
            // SAFETY (the COM calls below): on the main thread with the window's live controller; each
            // interface is an owned reference from a successful cast or getter, and every out pointer
            // is a live local.
            let found = (|| -> windows::core::Result<()> {
                let core = unsafe { webview.controller().CoreWebView2() }?;
                let mut main = 0u32;
                unsafe { core.cast::<ICoreWebView2_20>()?.FrameId(&mut main) }?;
                let env = unsafe { core.cast::<ICoreWebView2_2>()?.Environment() }?;
                let env = env.cast::<ICoreWebView2Environment13>()?;
                let tx = tx.clone();
                let handler =
                    GetProcessExtendedInfosCompletedHandler::create(Box::new(move |_, infos| {
                        let pid = infos.and_then(|infos| renderer_of(&infos, main));
                        // The receiver gone (timed out): nobody waits for the answer.
                        let _ = tx.send(pid);
                        Ok(())
                    }));
                unsafe { env.GetProcessExtendedInfos(&handler) }
            })();
            // Not logged: polled every few seconds, and an older WebView2 without these interfaces
            // would fill the log; None means "no footprint" to the caller.
            if found.is_err() {
                let _ = tx.send(None);
            }
        })
        .ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok()?
}

#[cfg(windows)]
fn renderer_of(
    infos: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessExtendedInfoCollection,
    main: u32,
) -> Option<u32> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows::core::Interface;
    // SAFETY (the COM calls in this function): `infos` and everything got from it are owned, live
    // interfaces; every out pointer is a live local of the type the method writes.
    let mut count = 0u32;
    unsafe { infos.Count(&mut count) }.ok()?;
    for i in 0..count {
        let Ok(info) = (unsafe { infos.GetValueAtIndex(i) }) else {
            continue;
        };
        let Ok(process) = (unsafe { info.ProcessInfo() }) else {
            continue;
        };
        let mut kind = COREWEBVIEW2_PROCESS_KIND::default();
        if unsafe { process.Kind(&mut kind) }.is_err() || kind != COREWEBVIEW2_PROCESS_KIND_RENDERER
        {
            continue;
        }
        let Ok(frames) = (unsafe { info.AssociatedFrameInfos() }) else {
            continue;
        };
        let Ok(iter) = (unsafe { frames.GetIterator() }) else {
            continue;
        };
        loop {
            let mut has = windows::core::BOOL::default();
            if unsafe { iter.HasCurrent(&mut has) }.is_err() || !has.as_bool() {
                break;
            }
            if let Ok(frame) = unsafe { iter.GetCurrent() } {
                let mut id = 0u32;
                if let Ok(frame2) = frame.cast::<ICoreWebView2FrameInfo2>() {
                    if unsafe { frame2.FrameId(&mut id) }.is_ok() && id == main {
                        let mut pid = 0i32;
                        unsafe { process.ProcessId(&mut pid) }.ok()?;
                        return Some(pid as u32);
                    }
                }
            }
            if unsafe { iter.MoveNext(&mut has) }.is_err() {
                break;
            }
        }
    }
    None
}

/// Windows: the process's private bytes (PrivateUsage).
#[cfg(windows)]
fn process_mb(pid: u32) -> Option<f64> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: opening a process by id takes no pointers; the handle is closed below.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
    // SAFETY: `counters` is a live PROCESS_MEMORY_COUNTERS_EX and the size given is its own; the
    // _EX struct begins with the plain one, so the pointer cast is the documented use.
    let ok = unsafe {
        K32GetProcessMemoryInfo(
            handle,
            &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        )
    };
    // SAFETY: `handle` is the one opened above, closed once. Its failure leaves nothing to do.
    let _ = unsafe { CloseHandle(handle) };
    ok.as_bool()
        .then_some(counters.PrivateUsage as f64 / 1048576.0)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn page_pid(_window: &tauri::WebviewWindow) -> Option<u32> {
    None
}
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn process_mb(_pid: u32) -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(mb: u64, gap_min: u64) -> Settings {
        Settings {
            threshold_mb: mb,
            gap: Duration::from_secs(gap_min * 60),
            poll: POLL,
        }
    }

    #[test]
    fn a_page_is_recycled_past_its_threshold_at_most_once_a_gap() {
        let now = Instant::now();
        let rule = s(1024, 30);
        assert!(!due(1000.0, &rule, None, now));
        assert!(due(1100.0, &rule, None, now));
        // Recycled 10 minutes ago: not again until the gap is over.
        assert!(!due(
            1100.0,
            &rule,
            Some(now - Duration::from_secs(600)),
            now
        ));
        assert!(due(
            1100.0,
            &rule,
            Some(now - Duration::from_secs(1800)),
            now
        ));
        // Off.
        assert!(!due(9999.0, &s(0, 30), None, now));
    }

    #[test]
    fn the_settings_are_the_platforms_unless_overridden() {
        let none = settings(|_| None);
        assert_eq!(none.threshold_mb, THRESHOLD_MB);
        assert_eq!(none.gap, GAP);
        assert_eq!(none.poll, POLL);
        let set = settings(|k| match k {
            "TERMPAPER_RECYCLE_MB" => Some("50".into()),
            "TERMPAPER_RECYCLE_GAP_MIN" => Some("0.5".into()),
            "TERMPAPER_RECYCLE_POLL_S" => Some("5".into()),
            _ => None,
        });
        assert_eq!(set.threshold_mb, 50);
        assert_eq!(set.gap, Duration::from_secs(30));
        assert_eq!(set.poll, Duration::from_secs(5));
        // A poll under a second, or a value that is no number, is ignored.
        let odd = settings(|k| match k {
            "TERMPAPER_RECYCLE_MB" => Some("lots".into()),
            "TERMPAPER_RECYCLE_POLL_S" => Some("0.1".into()),
            _ => None,
        });
        assert_eq!(odd.threshold_mb, THRESHOLD_MB);
        assert_eq!(odd.poll, POLL);
        // Not finite, or past any sense: ignored (never a panic), and said.
        let wild = |k: &str| match k {
            "TERMPAPER_RECYCLE_MB" => Some("inf".to_string()),
            "TERMPAPER_RECYCLE_GAP_MIN" => Some("inf".to_string()),
            "TERMPAPER_RECYCLE_POLL_S" => Some("1e300".to_string()),
            _ => None,
        };
        let w = settings(wild);
        assert_eq!((w.threshold_mb, w.gap, w.poll), (THRESHOLD_MB, GAP, POLL));
        assert_eq!(ignored(wild).len(), 3);
        let nan = settings(|k| (k == "TERMPAPER_RECYCLE_GAP_MIN").then(|| "NaN".to_string()));
        assert_eq!(nan.gap, GAP);
        assert!(ignored(|_| None).is_empty());
    }

    #[test]
    fn windows_that_load_together_each_find_their_own_page_process() {
        // Two windows of a restored session load together: the one made first gets the process started first.
        let waiting = vec![
            ("termpaper-1794868250899".to_string(), 3),
            ("termpaper-1794868249035".to_string(), 2),
        ];
        assert_eq!(
            matched(waiting.clone(), vec![(5002, 900), (5001, 800)]),
            vec![
                ("termpaper-1794868249035".to_string(), 5001),
                ("termpaper-1794868250899".to_string(), 5002)
            ]
        );
        // A process not started yet, or a spare one: nobody is matched now (tried at the next check).
        assert!(matched(waiting.clone(), vec![(5001, 800)]).is_empty());
        assert!(matched(waiting, vec![(5001, 800), (5002, 900), (5003, 950)]).is_empty());
        // The main window comes first.
        assert_eq!(
            matched(
                vec![("termpaper-5".to_string(), 1), ("main".to_string(), 2)],
                vec![(7, 1), (8, 2)]
            )[0],
            ("main".to_string(), 7)
        );
    }

    #[test]
    fn a_recycles_mark_goes_when_the_page_is_back_so_its_next_crash_is_one() {
        let label = format!("mark-ready-{}", uuid::Uuid::new_v4());
        mark_recycling(&label);
        assert!(recycling(&label), "the recycle's end is the recycle's");
        page_ready(&label);
        assert!(!recycling(&label), "the reloaded page's crash is a crash");
    }

    #[test]
    fn a_recycles_mark_goes_when_its_end_of_the_page_failed() {
        let failed = format!("mark-failed-{}", uuid::Uuid::new_v4());
        mark_recycling(&failed);
        assert_eq!(
            after_end(&failed, Err("no webview".into())),
            Err("no webview".into())
        );
        assert!(
            !recycling(&failed),
            "no end came: a crash after it is a crash"
        );
        let ended = format!("mark-ended-{}", uuid::Uuid::new_v4());
        mark_recycling(&ended);
        assert_eq!(after_end(&ended, Ok(())), Ok(()));
        assert!(recycling(&ended), "the end that comes is the recycle's");
        page_ready(&ended);
    }

    #[test]
    fn a_recycles_mark_is_fresh_for_its_window_alone_and_goes_stale() {
        let t = Instant::now();
        let mut all = vec![("main".to_string(), t)];
        assert!(marked(&mut all, "main", t + Duration::from_secs(1)));
        // Not taken: the engine may say the end twice.
        assert!(marked(&mut all, "main", t + Duration::from_secs(2)));
        assert!(!marked(&mut all, "w2", t + Duration::from_secs(2)));
        assert!(!marked(&mut all, "main", t + MARK_FOR));
        assert!(all.is_empty(), "the stale mark is dropped");
    }

    #[test]
    fn a_stale_loads_itself_mark_does_not_hide_a_real_crash() {
        let now = Instant::now();
        let mut all = vec![("w".to_string(), now)];
        assert!(taken(&mut all, "w", now + Duration::from_secs(1)));
        assert!(!taken(&mut all, "w", now + Duration::from_secs(1)));
        let mut stale = vec![("w".to_string(), now)];
        assert!(!taken(&mut stale, "w", now + Duration::from_secs(60)));
        assert!(stale.is_empty());
    }
}
