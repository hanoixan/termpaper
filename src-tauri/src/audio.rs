//! Window audio (spec 4.4): the browser arguments every window shares, the
//! window mute, and the window's own "playing audio" signal.

/// Every WebviewWindow's browser arguments. Setting them replaces wry's
/// defaults, so they are repeated here; WebView2 refuses windows of one
/// process with different arguments, so every window uses this one string.
/// src/audio/policy.ts and tauri.conf.json repeat it, and the tests keep
/// them equal. IsolateSandboxedIframes is set explicitly so every sandboxed
/// frame runs out of process on every launch, and pausing one (capture.rs)
/// cannot stall the terminal (spec 2.4). The background flags keep a
/// hidden or minimized window's timers at full speed: its panes acknowledge
/// output as xterm parses it, and a throttled page would stall its programs.
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=document-user-activation-required";

/// A window's audio, as the frontend sees it (src/audio/window-audio.ts).
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioState {
    pub muted: bool,
    pub playing_audio: bool,
}

/// Labels of the windows whose IsDocumentPlayingAudioChanged handler is
/// registered; a reloaded page must not register it twice.
#[derive(Default)]
pub struct Watched(pub std::sync::Mutex<std::collections::HashSet<String>>);

impl Watched {
    /// Runs `register` unless `label` is already watched, and marks it watched
    /// only when `register` succeeds, so a failed registration is tried again
    /// when the page reloads.
    pub fn register_once<E>(&self, label: &str, register: impl FnOnce() -> Result<(), E>) -> Result<(), E> {
        let mut watched = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !watched.contains(label) {
            register()?;
            watched.insert(label.to_string());
        }
        Ok(())
    }
}

#[cfg(windows)]
use tauri::{Emitter, Manager};
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
#[cfg(windows)]
use windows::core::{Interface, BOOL};

#[cfg(windows)]
fn webview8(webview: &tauri::webview::PlatformWebview) -> windows::core::Result<ICoreWebView2_8> {
    unsafe { webview.controller().CoreWebView2()?.cast::<ICoreWebView2_8>() }
}

#[cfg(windows)]
fn state(webview: &ICoreWebView2_8) -> windows::core::Result<AudioState> {
    let mut muted = BOOL::default();
    let mut playing = BOOL::default();
    unsafe {
        webview.IsMuted(&mut muted)?;
        webview.IsDocumentPlayingAudio(&mut playing)?;
    }
    Ok(AudioState { muted: muted.as_bool(), playing_audio: playing.as_bool() })
}

/// Runs `f` on the window's ICoreWebView2_8. with_webview runs it on the main
/// thread, so the result comes back over a channel, waited for off the async
/// runtime's threads.
#[cfg(windows)]
async fn on_webview<T, F>(window: &tauri::WebviewWindow, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&ICoreWebView2_8) -> windows::core::Result<T> + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |webview| {
            let result = webview8(&webview).and_then(|wv| f(&wv)).map_err(|e| e.to_string());
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    let answer = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(5)))
        .await
        .map_err(|e| e.to_string())?;
    answer.map_err(|_| "the webview did not answer".to_string())?
}

/// The window's mute and whether its document is playing audio.
#[tauri::command]
pub async fn window_audio_state(window: tauri::WebviewWindow) -> Result<AudioState, String> {
    #[cfg(windows)]
    {
        on_webview(&window, |wv| state(wv)).await
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(AudioState::default())
    }
}

/// Mutes or unmutes the whole window: every tab and pane shares its webview.
#[tauri::command]
pub async fn set_window_muted(window: tauri::WebviewWindow, muted: bool) -> Result<AudioState, String> {
    #[cfg(windows)]
    {
        on_webview(&window, move |wv| {
            unsafe { wv.SetIsMuted(muted)? };
            state(wv)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (window, muted);
        Ok(AudioState::default())
    }
}

/// From now on, emits `window-audio` (an AudioState) to this window whenever
/// its document starts or stops playing audio. Returns the state now.
#[tauri::command]
pub async fn watch_window_audio(window: tauri::WebviewWindow) -> Result<AudioState, String> {
    #[cfg(windows)]
    {
        let target = window.clone();
        on_webview(&window, move |wv| {
            // On the main thread, so two watches of one window cannot both register.
            let label = target.label().to_string();
            target.state::<Watched>().register_once(&label, || {
                let emitter = target.clone();
                let handler = webview2_com::IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(sender) = sender {
                        if let Ok(now) = sender.cast::<ICoreWebView2_8>().and_then(|w| state(&w)) {
                            let _ = emitter.emit_to(emitter.label(), "window-audio", now);
                        }
                    }
                    Ok(())
                }));
                // The token is dropped: the webview releases the handler when its
                // controller closes with the window, so no
                // remove_IsDocumentPlayingAudioChanged is needed.
                let mut token = 0i64;
                unsafe { wv.add_IsDocumentPlayingAudioChanged(&handler, &mut token) }
            })?;
            state(wv)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(AudioState::default())
    }
}

/// A real left click at a point of the window's client area, in CSS pixels:
/// trusted input, as the user's own. Only the self-test uses it (spec 6.2).
/// The window is brought to the front for the click, and the click is refused
/// unless the point is inside the window's client area and the window is what
/// lies on top there, so it can never land in another application. The pointer
/// goes back where it was afterwards. Returns whether the window was the
/// foreground window when the click was sent, for the self-test's report.
#[cfg(windows)]
pub fn click(window: &tauri::WebviewWindow, x: f64, y: f64) -> Result<bool, String> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEINPUT, MOUSE_EVENT_FLAGS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, GetForegroundWindow, SetCursorPos, WindowFromPoint, GA_ROOT};
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let origin = window.inner_position().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let (px, py) = ((x * scale).round(), (y * scale).round());
    if !(px >= 0.0 && py >= 0.0 && px < f64::from(size.width) && py < f64::from(size.height)) {
        return Err(format!("({x}, {y}) is outside the window"));
    }
    let point = POINT { x: origin.x + px as i32, y: origin.y + py as i32 };
    // Brought to the front, and kept there for the click, even if Windows refuses it the foreground.
    let _ = window.set_focus();
    let _ = window.set_always_on_top(true);
    let mut before = POINT::default();
    let had_cursor = unsafe { GetCursorPos(&mut before) }.is_ok();
    let result = (|| {
        unsafe { SetCursorPos(point.x, point.y) }.map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(50));
        let top = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        if top != hwnd {
            return Err("another window covers the point".to_string());
        }
        let input = |flags: MOUSE_EVENT_FLAGS| INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        };
        let foreground = unsafe { GetForegroundWindow() } == hwnd;
        let inputs = [input(MOUSEEVENTF_LEFTDOWN), input(MOUSEEVENTF_LEFTUP)];
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            return Err(format!("SendInput sent {sent} of {} inputs", inputs.len()));
        }
        // Let the click be taken from the input queue before the pointer moves away.
        std::thread::sleep(std::time::Duration::from_millis(100));
        Ok(foreground)
    })();
    if had_cursor {
        let _ = unsafe { SetCursorPos(before.x, before.y) };
    }
    let _ = window.set_always_on_top(false);
    result
}

#[cfg(not(windows))]
pub fn click(_window: &tauri::WebviewWindow, _x: f64, _y: f64) -> Result<bool, String> {
    Err("not supported on this platform".into())
}

/// A real Escape key press: trusted input to whatever has the keyboard in
/// the window. Only the self-test uses it. Refused unless the window is the
/// foreground window, so the key can never reach another application.
#[cfg(windows)]
pub fn press_escape(window: &tauri::WebviewWindow) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_ESCAPE,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    std::thread::sleep(std::time::Duration::from_millis(50));
    if unsafe { GetForegroundWindow() } != hwnd {
        return Err("the window is not in the foreground".to_string());
    }
    let input = |flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VK_ESCAPE, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    };
    let inputs = [input(KEYBD_EVENT_FLAGS(0)), input(KEYEVENTF_KEYUP)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err(format!("SendInput sent {sent} of {} inputs", inputs.len()));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn press_escape(_window: &tauri::WebviewWindow) -> Result<(), String> {
    Err("not supported on this platform".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_args_keep_wry_defaults_and_require_a_user_activation() {
        assert!(BROWSER_ARGS.starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection "));
        assert!(BROWSER_ARGS.ends_with(" --autoplay-policy=document-user-activation-required"));
    }

    /// A hidden or minimized window parses at full speed: its panes
    /// acknowledge output as they parse it, and a throttled page would stall
    /// its programs.
    #[test]
    fn a_hidden_window_is_not_throttled() {
        for flag in ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"] {
            assert!(BROWSER_ARGS.split(' ').any(|a| a == flag), "{flag}");
        }
    }

    #[test]
    fn every_sandboxed_frame_runs_out_of_process() {
        assert!(BROWSER_ARGS.contains(" --enable-features=IsolateSandboxedIframes "));
    }

    #[test]
    fn every_configured_window_uses_the_shared_browser_args() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        assert!(!windows.is_empty());
        for window in windows {
            assert_eq!(window["additionalBrowserArgs"].as_str(), Some(BROWSER_ARGS));
        }
    }

    #[test]
    fn a_window_is_watched_only_once_its_registration_succeeds() {
        let watched = Watched::default();
        let mut tries = 0;
        let failed = watched.register_once("w", || {
            tries += 1;
            Err("no webview".to_string())
        });
        assert!(failed.is_err());
        assert!(!watched.0.lock().unwrap().contains("w"), "a failed registration must be retried on reload");
        watched.register_once("w", || { tries += 1; Ok::<(), String>(()) }).unwrap();
        watched.register_once("w", || { tries += 1; Ok::<(), String>(()) }).unwrap();
        assert_eq!(tries, 2, "registered again after the failure, then never twice");
    }

    #[test]
    fn audio_state_reaches_the_frontend_in_camel_case() {
        let json = serde_json::to_string(&AudioState { muted: true, playing_audio: false }).unwrap();
        assert_eq!(json, r#"{"muted":true,"playingAudio":false}"#);
    }
}
