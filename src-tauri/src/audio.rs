//! Window audio (spec 4.4): the browser arguments every window shares, the
//! window mute, and the window's own "playing audio" signal.

/// Every WebviewWindow's browser arguments. Setting them replaces wry's
/// defaults, so they are repeated here; WebView2 refuses windows of one
/// process with different arguments, so every window uses this one string.
/// src/audio/policy.ts and tauri.conf.json repeat it, and the tests keep
/// them equal.
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=document-user-activation-required";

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

#[cfg(windows)]
use tauri::Emitter;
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
pub async fn watch_window_audio(window: tauri::WebviewWindow, watched: tauri::State<'_, Watched>) -> Result<AudioState, String> {
    let first = watched.0.lock().map_err(|e| e.to_string())?.insert(window.label().to_string());
    #[cfg(windows)]
    {
        let target = window.clone();
        on_webview(&window, move |wv| {
            if first {
                let handler = webview2_com::IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(sender) = sender {
                        if let Ok(now) = sender.cast::<ICoreWebView2_8>().and_then(|w| state(&w)) {
                            let _ = target.emit_to(target.label(), "window-audio", now);
                        }
                    }
                    Ok(())
                }));
                let mut token = 0i64;
                unsafe { wv.add_IsDocumentPlayingAudioChanged(&handler, &mut token)? };
            }
            state(wv)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (window, first);
        Ok(AudioState::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_args_keep_wry_defaults_and_require_a_user_activation() {
        assert!(BROWSER_ARGS.starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection "));
        assert!(BROWSER_ARGS.ends_with(" --autoplay-policy=document-user-activation-required"));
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
    fn audio_state_reaches_the_frontend_in_camel_case() {
        let json = serde_json::to_string(&AudioState { muted: true, playing_audio: false }).unwrap();
        assert_eq!(json, r#"{"muted":true,"playingAudio":false}"#);
    }
}
