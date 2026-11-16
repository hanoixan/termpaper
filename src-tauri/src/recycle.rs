//! A window's page recycled when its page process holds too much: every POLL, each window's page process
//! footprint is read, and past the platform's threshold the window is asked (`EVENT`) to recycle. The page
//! answers only when it is idle (not focused, no key in the last minute, no full-screen program and no live
//! protocol page in its panes: src/recycle.ts): it saves its session in full, history included, and calls
//! `recycle_page`, which ends its page process as a crash would (`end_page`); crash.rs's reload brings the
//! page back in a new process, and the page restores its panes (shells in their folders, history) from
//! the files it just saved, as after a crash. A busy page says so (`recycle_deferred`) and is asked again at
//! the next poll. Never more than once in GAP for a window. Each recycle is logged, with the footprint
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

/// The platform's settings, each overridden by its variable when it is a number.
pub fn settings(var: impl Fn(&str) -> Option<String>) -> Settings {
    let num = |k: &str| {
        var(k)
            .and_then(|v| v.trim().parse::<f64>().ok())
            .filter(|v| *v >= 0.0)
    };
    Settings {
        threshold_mb: num("TERMPAPER_RECYCLE_MB").map_or(THRESHOLD_MB, |v| v as u64),
        gap: num("TERMPAPER_RECYCLE_GAP_MIN").map_or(GAP, |m| Duration::from_secs_f64(m * 60.0)),
        poll: num("TERMPAPER_RECYCLE_POLL_S")
            .filter(|s| *s >= 1.0)
            .map_or(POLL, Duration::from_secs_f64),
    }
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
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pid: Option<u32>,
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
}

/// Starts the watch (none when the threshold is 0).
pub fn start(app: &tauri::AppHandle) {
    let s = settings(|k| std::env::var(k).ok());
    if s.threshold_mb == 0 {
        crate::applog::log("recycle: off (TERMPAPER_RECYCLE_MB=0)");
        return;
    }
    crate::applog::log(&format!(
        "recycle: a window's page past {} MB, idle, at most once in {} min (checked every {} s)",
        s.threshold_mb,
        s.gap.as_secs() / 60,
        s.poll.as_secs()
    ));
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("recycle".into())
        .spawn(move || loop {
            std::thread::sleep(s.poll);
            check(&app, &s);
        });
}

fn check(app: &tauri::AppHandle, s: &Settings) {
    use tauri::{Emitter, Manager};
    for (label, window) in app.webview_windows() {
        let Some(mb) = footprint_mb(&window) else {
            continue;
        };
        let now = Instant::now();
        let ask = with_window(&label, |w| {
            if let Some(at) = w.last {
                if !w.after_logged && now.saturating_duration_since(at) >= s.poll {
                    w.after_logged = true;
                    crate::applog::log(&format!(
                        "recycle: window {label}'s page now {mb:.0} MB (was {:.0} MB)",
                        w.before_mb
                    ));
                }
            }
            due(mb, s, w.last, now)
        });
        if ask {
            let _ = window.emit_to(
                window.label(),
                EVENT,
                serde_json::json!({ "footprintMb": mb.round() }),
            );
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
        crate::applog::log(&format!("recycle: window {label} deferred ({why})"));
    }
}

/// The page is idle and its session saved: its process is ended, and crash.rs's reload brings it back.
#[tauri::command]
pub fn recycle_page(window: tauri::WebviewWindow, footprint_mb: f64) -> Result<(), String> {
    let label = window.label().to_string();
    with_window(&label, |w| {
        w.last = Some(Instant::now());
        w.before_mb = footprint_mb;
        w.after_logged = false;
        w.deferred = None;
        #[cfg(target_os = "linux")]
        {
            w.pid = None;
        }
    });
    crate::applog::log(&format!(
        "recycle: window {label}'s page at {footprint_mb:.0} MB: its process ended, the page comes back from its saved session"
    ));
    crate::dev_harness::page_going(&label);
    end_page(&window)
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
                let core =
                    unsafe { webview.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
                let handler =
                    CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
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
                let wk = unsafe { &*(webview.inner() as *const AnyObject) };
                // macOS 26's WebKit ends the process for `_killWebContentProcessAndResetState`, and tells
                // the navigation delegate (crash.rs reloads); plain `_killWebContentProcess` left it
                // running there (a bare WKWebView kept the same pid, and nothing was told).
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
                let _ = webview;
                Err("no page process to end on this platform".to_string())
            };
            let _ = tx.send(ended);
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the page process was not ended".to_string())?
}

/// macOS: windows whose page `end_page` loads again itself: their next process ending is not crash.rs's
/// to reload.
#[cfg(target_os = "macos")]
static LOADS_ITSELF: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[cfg(target_os = "macos")]
fn mark_loads_itself(label: &str) {
    LOADS_ITSELF
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .push(label.to_string());
}

/// macOS: whether window `label`'s page process ended under `end_page`, which loads the page again itself
/// (taken once).
#[cfg(target_os = "macos")]
pub fn loads_itself(label: &str) -> bool {
    let mut all = LOADS_ITSELF.lock().unwrap_or_else(|p| p.into_inner());
    match all.iter().position(|l| l == label) {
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

/// Linux: the window's page has loaded (window_ready): its web process is the one of Termpaper's that no
/// other window has. WebKitGTK says no view's process; each view has its own, started for its first load.
#[cfg(target_os = "linux")]
pub fn page_ready(label: &str) {
    let mine = web_processes();
    let mut all = WINDOWS.lock().unwrap_or_else(|p| p.into_inner());
    let all = all.get_or_insert_with(Default::default);
    let taken: Vec<u32> = all
        .iter()
        .filter(|(l, _)| l.as_str() != label)
        .filter_map(|(_, w)| w.pid)
        .collect();
    let free: Vec<u32> = mine.into_iter().filter(|p| !taken.contains(p)).collect();
    let w = all.entry(label.to_string()).or_default();
    w.pid = match free.as_slice() {
        [one] => Some(*one),
        _ => None,
    };
}
#[cfg(not(target_os = "linux"))]
pub fn page_ready(_label: &str) {}

/// Linux: Termpaper's WebKitWebProcess children.
#[cfg(target_os = "linux")]
fn web_processes() -> Vec<u32> {
    let me = std::process::id();
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.filter_map(|e| e.ok()?.file_name().to_str()?.parse::<u32>().ok())
        .filter(|pid| {
            let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
                return false;
            };
            // pid (comm) state ppid ...: comm may hold spaces, so read after its last ')'.
            let (Some(open), Some(close)) = (stat.find('('), stat.rfind(')')) else {
                return false;
            };
            let comm = &stat[open + 1..close];
            let ppid = stat[close + 1..].split_whitespace().nth(1);
            comm.starts_with("WebKitWebProces") && ppid == Some(me.to_string().as_str())
        })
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
            let wk = unsafe { &*(webview.inner() as *const AnyObject) };
            let responds: bool =
                unsafe { msg_send![wk, respondsToSelector: sel!(_webProcessIdentifier)] };
            let pid: i32 = if responds {
                unsafe { msg_send![wk, _webProcessIdentifier] }
            } else {
                0
            };
            let _ = tx.send((pid > 0).then_some(pid as u32));
        })
        .ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok()?
}

/// macOS: the process's physical footprint (what Activity Monitor and the soak show).
#[cfg(target_os = "macos")]
fn process_mb(pid: u32) -> Option<f64> {
    let mut info: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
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
                        let _ = tx.send(pid);
                        Ok(())
                    }));
                unsafe { env.GetProcessExtendedInfos(&handler) }
            })();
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
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
    let ok = unsafe {
        K32GetProcessMemoryInfo(
            handle,
            &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        )
    };
    let _ = unsafe { CloseHandle(handle) };
    ok.as_bool()
        .then(|| counters.PrivateUsage as f64 / 1048576.0)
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
    }
}
