//! A window whose page process dies. WebView2 leaves the window up with a
//! dead page, which cannot close the window (it has no title bar of its own,
//! and closing runs through the page), so its shells would run, unseen, until
//! the app quits. When the renderer exits, the page is reloaded: its first
//! call, `window_ready`, ends the shells of the page that died. A page that
//! keeps dying (more than MAX_RELOADS within RELOAD_WINDOW) closes its window
//! instead, which ends its shells as any window closing does.

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
};

/// Reloads allowed within RELOAD_WINDOW before the window closes instead.
#[cfg(windows)]
const MAX_RELOADS: usize = 3;
#[cfg(windows)]
const RELOAD_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

/// What a process failure does to the window.
#[cfg(windows)]
#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    Reload,
    Close,
    Nothing,
}

/// A window's recent reloads.
#[cfg(windows)]
#[derive(Default)]
pub struct Recovery(std::collections::VecDeque<std::time::Instant>);

#[cfg(windows)]
impl Recovery {
    /// What a process failure of `kind` at `now` does. The page's own renderer
    /// exiting reloads it, or closes the window after MAX_RELOADS within
    /// RELOAD_WINDOW. A hung renderer may recover: nothing (it is logged). Not
    /// an iframe's renderer (the page lives on), the GPU process (WebView2
    /// restarts it), nor the browser process (the webview is gone).
    pub fn after(
        &mut self,
        kind: COREWEBVIEW2_PROCESS_FAILED_KIND,
        now: std::time::Instant,
    ) -> Action {
        if kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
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

/// Watched webviews, by label: the handler is added once, at the first page load.
#[cfg(windows)]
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
            .unwrap()
            .get_or_insert_with(Default::default)
            .insert(label.clone());
        if !first {
            return;
        }
        let app = webview.app_handle().clone();
        let _ = webview.with_webview(move |platform| {
            let added = unsafe { platform.controller().CoreWebView2() }.and_then(|core| {
                let label = label.clone();
                let recovery = std::sync::Mutex::new(Recovery::default());
                let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    if let Some(args) = args {
                        unsafe { args.ProcessFailedKind(&mut kind)? };
                    }
                    let action = recovery
                        .lock()
                        .unwrap()
                        .after(kind, std::time::Instant::now());
                    crate::applog::log(&format!(
                        "window {label}: WebView2 process failed (kind {}): {action:?}",
                        kind.0
                    ));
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
                            let _ = app.run_on_main_thread(move || {
                                if let Some(window) = app2.get_webview_window(&label) {
                                    let _ = window.destroy();
                                }
                            });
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
                crate::applog::log(&format!("crash: ProcessFailed not watched: {e}"));
            }
        });
    }
    #[cfg(not(windows))]
    let _ = webview;
}

/// Window `label` is gone.
pub fn forget(label: &str) {
    #[cfg(windows)]
    if let Some(watched) = WATCHED.lock().unwrap().as_mut() {
        watched.remove(label);
    }
    #[cfg(not(windows))]
    let _ = label;
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };

    use std::time::{Duration, Instant};

    const EXITED: COREWEBVIEW2_PROCESS_FAILED_KIND =
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;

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
        let kind = COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE;
        assert_eq!(
            Recovery::default().after(kind, Instant::now()),
            Action::Nothing
        );
    }

    #[test]
    fn other_process_failures_do_nothing() {
        let mut r = Recovery::default();
        for kind in [
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        ] {
            assert_eq!(r.after(kind, Instant::now()), Action::Nothing);
        }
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
