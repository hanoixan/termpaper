//! A window whose page process dies. The engine leaves the window up with a dead page, which cannot
//! close the window (it has no title bar of its own, and closing runs through the page), so its
//! shells would run, unseen, until the app quits, and the window answers nothing. When the page's
//! process exits, the page is reloaded: its first call, `window_ready`, ends the shells of the page
//! that died, and the window's saved session brings its panes back. A page that keeps dying (more than
//! MAX_RELOADS within RELOAD_WINDOW) closes its window instead, which ends its shells as any window
//! closing does. Windows: WebView2's ProcessFailed; Linux: WebKitGTK's web-process-terminated (the 1-hour
//! soak of 2026-11-12: under WSLg two windows' web processes died with the GPU device, and their windows
//! never answered again); macOS: WebKit's webViewWebContentProcessDidTerminate, through Tauri's
//! `on_web_content_process_terminate` (`terminated`). Each is logged.

/// Told to a window whose frame's process ended (Windows): src/background-page.ts makes its page again.
#[cfg_attr(not(windows), allow(dead_code))]
pub const FRAME_GONE_EVENT: &str = "termpaper://frame-gone";

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
};

/// Reloads allowed within RELOAD_WINDOW before the window closes instead.
const MAX_RELOADS: usize = 3;
const RELOAD_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

/// What failed, as each engine tells it. (WebKitGTK and WebKit tell only of the page's process
/// exiting.)
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Failure {
    /// The page's own process exited (crashed, killed, out of memory).
    PageExited,
    /// The page's process stopped answering: it may come back.
    Unresponsive,
    /// Another process (an iframe's, the GPU's, the browser's): the page lives on, or is gone with the
    /// webview.
    Other,
}

/// What a process failure does to the window.
#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    Reload,
    Close,
    Nothing,
}

/// A window's recent reloads.
#[derive(Default)]
pub struct Recovery(std::collections::VecDeque<std::time::Instant>);

/// WebView2's failure kinds, as `Failure`.
#[cfg(windows)]
pub fn failure_of(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> Failure {
    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
        Failure::PageExited
    } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
        Failure::Unresponsive
    } else {
        Failure::Other
    }
}

impl Recovery {
    /// What a `failure` at `now` does. The page's own process exiting reloads it, or closes the window
    /// after MAX_RELOADS within RELOAD_WINDOW. A hung page may recover: nothing (it is logged). Not an
    /// iframe's process (the page lives on), the GPU process (the engine restarts it), nor the browser
    /// process (the webview is gone).
    pub fn after(&mut self, failure: Failure, now: std::time::Instant) -> Action {
        if failure != Failure::PageExited {
            return Action::Nothing;
        }
        while self
            .0
            .front()
            .is_some_and(|&t| now.duration_since(t) > RELOAD_WINDOW)
        {
            self.0.pop_front();
        }
        if self.0.len() >= MAX_RELOADS {
            return Action::Close;
        }
        self.0.push_back(now);
        Action::Reload
    }
}

/// Whether the frames whose process failed (`args`) include one whose document's address is `ours`: the
/// window's background page (its token's own URLs, or with network access on its site's).
#[cfg(windows)]
fn failed_frames_include(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessFailedEventArgs,
    ours: impl Fn(&str) -> bool,
) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ProcessFailedEventArgs2;
    use windows::core::Interface;
    let Ok(args) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() else {
        return false;
    };
    // SAFETY (each unsafe below): COM calls on live interfaces from the event's own arguments,
    // with live out-pointers, on the thread the event runs on.
    let Ok(frames) = (unsafe { args.FrameInfosForFailedProcess() }) else {
        return false;
    };
    let Ok(it) = (unsafe { frames.GetIterator() }) else {
        return false;
    };
    loop {
        let mut has = windows::core::BOOL::default();
        if unsafe { it.HasCurrent(&mut has) }.is_err() || !has.as_bool() {
            return false;
        }
        if let Ok(frame) = unsafe { it.GetCurrent() } {
            let mut source = windows::core::PWSTR::null();
            if unsafe { frame.Source(&mut source) }.is_ok()
                && ours(&webview2_com::take_pwstr(source))
            {
                return true;
            }
        }
        let mut next = windows::core::BOOL::default();
        if unsafe { it.MoveNext(&mut next) }.is_err() || !next.as_bool() {
            return false;
        }
    }
}

/// Watched webviews, by label: the handler is added once, at the first page load.
#[cfg(any(windows, target_os = "linux"))]
static WATCHED: std::sync::Mutex<Option<std::collections::HashSet<String>>> =
    std::sync::Mutex::new(None);

/// At each page load of a webview: from the first, a process failure does
/// what `Recovery::after` says.
pub fn watch(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        use webview2_com::ProcessFailedEventHandler;

        let label = webview.label().to_string();
        let first = WATCHED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(Default::default)
            .insert(label.clone());
        if !first {
            return;
        }
        let app = webview.app_handle().clone();
        let watched = webview.with_webview(move |platform| {
            // SAFETY (each unsafe in this closure): COM calls on live interfaces (the window's
            // controller, the event's sender and arguments), with live out-pointers.
            let added = unsafe { platform.controller().CoreWebView2() }.and_then(|core| {
                let label = label.clone();
                let recovery = std::sync::Mutex::new(Recovery::default());
                let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    if let Some(args) = args.as_ref() {
                        unsafe { args.ProcessFailedKind(&mut kind)? };
                    }
                    let action = recovery
                        .lock()
            .unwrap_or_else(|e| e.into_inner())
                        .after(failure_of(kind), std::time::Instant::now());
                    // The background page's own frame's process gone (crashed, ended): the page is made
                    // again, rather than leave the engine's crashed-frame face behind the panes. Only its
                    // frames': Termpaper's document of it, or with network access on its site's page in the
                    // wrapper (a cross-site frame of its own); a program's page in a pane ending is no reason.
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                        && args.as_ref().is_some_and(|a| {
                            failed_frames_include(a, |source| {
                                crate::background_page::frame_allowed(&label, source)
                            })
                        })
                    {
                        use tauri::Emitter;
                        if let Err(e) = app.emit_to(
                            tauri::EventTarget::webview_window(label.clone()),
                            FRAME_GONE_EVENT,
                            (),
                        ) {
                            crate::applog::warn(&format!(
                                "window {label}: the background frame's end was not sent: {e}"
                            ));
                        }
                    }
                    // A recycle's end of the page is expected (recycle.rs): said at info, not as a crash.
                    if crate::recycle::recycling(&label) {
                        crate::applog::info(&format!(
                            "window {label}: WebView2 process ended for a recycle (kind {}): {action:?}",
                            kind.0
                        ));
                    } else {
                        crate::applog::error(&format!(
                            "window {label}: WebView2 process failed (kind {}): {action:?}",
                            kind.0
                        ));
                    }
                    match action {
                        Action::Reload => {
                            if let Some(sender) = sender {
                                unsafe { sender.Reload()? };
                            }
                        }
                        Action::Close => {
                            // Its page cannot save it as closed: drop its saved files, which,
                            // left with no closedAt, would make a later quit look like a crash.
                            if let Some(id) =
                                app.state::<crate::window_files::WindowFiles>().take(&label)
                            {
                                if let Ok(dir) = crate::config::data_dir(&app) {
                                    crate::window_files::delete_session_files(&dir, &id);
                                }
                            }
                            // After this handler returns, not inside WebView2's callback.
                            // Destroyed ends its shells; the dead page cannot run a close handler.
                            let (app2, label) = (app.clone(), label.clone());
                            let closed = app.run_on_main_thread(move || {
                                if let Some(window) = app2.get_webview_window(&label) {
                                    if let Err(e) = crate::teardown::destroy(&window) {
                                        crate::applog::error(&format!(
                                            "window {label}: not closed after its page failed: {e}"
                                        ));
                                    }
                                }
                            });
                            if let Err(e) = closed {
                                crate::applog::error(&format!(
                                    "crash: a failed window's close was not queued: {e}"
                                ));
                            }
                        }
                        Action::Nothing => {}
                    }
                    Ok(())
                }));
                // The token is dropped: the webview releases the handler when it closes with the window.
                let mut token = 0i64;
                unsafe { core.add_ProcessFailed(&handler, &mut token) }
            });
            if let Err(e) = added {
                crate::applog::warn(&format!("crash: ProcessFailed not watched: {e}"));
            }
        });
        if let Err(e) = watched {
            crate::applog::warn(&format!("crash: ProcessFailed not watched: {e}"));
        }
    }
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        let label = webview.label().to_string();
        let first = WATCHED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(Default::default)
            .insert(label.clone());
        if !first {
            return;
        }
        let app = webview.app_handle().clone();
        let watched = webview.with_webview(move |platform| {
            use webkit2gtk::WebViewExt;
            let recovery = std::sync::Mutex::new(Recovery::default());
            platform
                .inner()
                .connect_web_process_terminated(move |view, reason| {
                    // Whatever the reason (crashed, over its memory limit, ended for a recycle), the page is
                    // dead.
                    let failure = Failure::PageExited;
                    let action = recovery
                        .lock()
            .unwrap_or_else(|e| e.into_inner())
                        .after(failure, std::time::Instant::now());
                    // A recycle's end of the page is expected (recycle.rs): said at info, not as a crash.
                    if crate::recycle::recycling(&label) {
                        crate::applog::info(&format!(
                            "window {label}: WebKitGTK's web process ended for a recycle ({reason:?}): {action:?}"
                        ));
                    } else {
                        crate::applog::error(&format!(
                            "window {label}: WebKitGTK's web process ended ({reason:?}): {action:?}"
                        ));
                    }
                    act(&app, &label, action, || view.reload());
                });
        });
        if let Err(e) = watched {
            crate::applog::warn(&format!("crash: web process end not watched: {e}"));
        }
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = webview;
}

/// macOS: window `webview`'s web content process ended (Tauri's `on_web_content_process_terminate`).
#[cfg(target_os = "macos")]
pub fn terminated(webview: &tauri::Webview) {
    use tauri::Manager;
    static RECOVERIES: std::sync::Mutex<Option<std::collections::HashMap<String, Recovery>>> =
        std::sync::Mutex::new(None);
    let label = webview.label().to_string();
    // Ended for a recycle, which loads the page again itself (recycle.rs).
    if crate::recycle::loads_itself(&label) {
        crate::applog::info(&format!(
            "window {label}: WebKit's web content process ended for a recycle: loaded again"
        ));
        return;
    }
    let action = RECOVERIES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(Default::default)
        .entry(label.clone())
        .or_default()
        .after(Failure::PageExited, std::time::Instant::now());
    crate::applog::error(&format!(
        "window {label}: WebKit's web content process ended: {action:?}"
    ));
    let target = webview.clone();
    act(webview.app_handle(), &label, action, move || {
        let _ = target.reload();
    });
}

/// Carries out `action` for window `label`: `reload` its page, or close the window (its saved files
/// dropped first: its page cannot save it as closed, and left with no closedAt they would make a later
/// quit look like a crash).
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn act(app: &tauri::AppHandle, label: &str, action: Action, reload: impl FnOnce()) {
    use tauri::Manager;
    match action {
        Action::Reload => reload(),
        Action::Close => {
            if let Some(id) = app.state::<crate::window_files::WindowFiles>().take(label) {
                if let Ok(dir) = crate::config::data_dir(app) {
                    crate::window_files::delete_session_files(&dir, &id);
                }
            }
            let (app2, label) = (app.clone(), label.to_string());
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = app2.get_webview_window(&label) {
                    let _ = crate::teardown::destroy(&window);
                }
            });
        }
        Action::Nothing => {}
    }
}

/// Window `label` is gone.
pub fn forget(label: &str) {
    #[cfg(any(windows, target_os = "linux"))]
    if let Some(watched) = WATCHED.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        watched.remove(label);
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = label;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    const EXITED: Failure = Failure::PageExited;

    #[cfg(windows)]
    #[test]
    fn webview2s_kinds_are_failures() {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        };
        assert_eq!(
            failure_of(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED),
            Failure::PageExited
        );
        assert_eq!(
            failure_of(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE),
            Failure::Unresponsive
        );
        for kind in [
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        ] {
            assert_eq!(failure_of(kind), Failure::Other);
        }
    }

    #[test]
    fn the_page_reloads_when_its_renderer_exits() {
        assert_eq!(
            Recovery::default().after(EXITED, Instant::now()),
            Action::Reload
        );
    }

    #[test]
    fn a_hung_renderer_is_only_logged() {
        // It may come back; reloading would throw away a page that is only slow.
        assert_eq!(
            Recovery::default().after(Failure::Unresponsive, Instant::now()),
            Action::Nothing
        );
    }

    #[test]
    fn other_process_failures_do_nothing() {
        let mut r = Recovery::default();
        assert_eq!(r.after(Failure::Other, Instant::now()), Action::Nothing);
    }

    #[test]
    fn a_page_that_keeps_dying_closes_its_window_after_three_reloads_in_a_minute() {
        let mut r = Recovery::default();
        let t = Instant::now();
        assert_eq!(r.after(EXITED, t), Action::Reload);
        assert_eq!(r.after(EXITED, t + Duration::from_secs(10)), Action::Reload);
        assert_eq!(r.after(EXITED, t + Duration::from_secs(20)), Action::Reload);
        assert_eq!(r.after(EXITED, t + Duration::from_secs(30)), Action::Close);
    }

    #[test]
    fn reloads_more_than_a_minute_apart_go_on() {
        let mut r = Recovery::default();
        let t = Instant::now();
        for i in 0..6 {
            assert_eq!(
                r.after(EXITED, t + Duration::from_secs(25 * i)),
                Action::Reload,
                "exit {i}"
            );
        }
    }
}
