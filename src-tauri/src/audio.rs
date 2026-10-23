//! Window audio (spec 4.4): the browser arguments every window shares, the
//! window mute, and the window's own "playing audio" signal.

/// Every WebviewWindow's browser arguments. Setting them replaces wry's
/// defaults, so they are repeated here; WebView2 refuses windows of one
/// process with different arguments, so every window uses this one string.
/// src/audio/policy.ts and tauri.conf.json repeat it, and the tests keep
/// them equal. IsolateSandboxedIframes is set explicitly so every sandboxed
/// frame runs out of process on every launch, and pausing one (capture.rs)
/// cannot stall the terminal (spec 2.4). The background timer flag keeps a
/// hidden or minimized window's timers at full speed: its panes acknowledge
/// output as xterm parses it, and a throttled page would stall its programs.
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes --disable-background-timer-throttling --autoplay-policy=document-user-activation-required";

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
#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
pub struct Watched(pub std::sync::Mutex<std::collections::HashSet<String>>);

#[cfg_attr(not(windows), allow(dead_code))] // the Windows code's; tested everywhere
impl Watched {
    /// Runs `register` unless `label` is already watched, and marks it watched
    /// only when `register` succeeds, so a failed registration is tried again
    /// when the page reloads.
    pub fn register_once<E>(
        &self,
        label: &str,
        register: impl FnOnce() -> Result<(), E>,
    ) -> Result<(), E> {
        let mut watched = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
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
    unsafe {
        webview
            .controller()
            .CoreWebView2()?
            .cast::<ICoreWebView2_8>()
    }
}

#[cfg(windows)]
fn state(webview: &ICoreWebView2_8) -> windows::core::Result<AudioState> {
    let mut muted = BOOL::default();
    let mut playing = BOOL::default();
    unsafe {
        webview.IsMuted(&mut muted)?;
        webview.IsDocumentPlayingAudio(&mut playing)?;
    }
    Ok(AudioState {
        muted: muted.as_bool(),
        playing_audio: playing.as_bool(),
    })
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
            let result = webview8(&webview)
                .and_then(|wv| f(&wv))
                .map_err(|e| e.to_string());
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    let answer = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(5))
    })
    .await
    .map_err(|e| e.to_string())?;
    answer.map_err(|_| "the webview did not answer".to_string())?
}

/// The window's mute and whether its document is playing audio.
#[tauri::command]
pub async fn window_audio_state(window: tauri::WebviewWindow) -> Result<AudioState, String> {
    #[cfg(windows)]
    {
        on_webview(&window, state).await
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(AudioState::default())
    }
}

/// Mutes or unmutes the whole window: every tab and pane shares its webview.
#[tauri::command]
pub async fn set_window_muted(
    window: tauri::WebviewWindow,
    muted: bool,
) -> Result<AudioState, String> {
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
                let handler = webview2_com::IsDocumentPlayingAudioChangedEventHandler::create(
                    Box::new(move |sender, _| {
                        if let Some(sender) = sender {
                            if let Ok(now) =
                                sender.cast::<ICoreWebView2_8>().and_then(|w| state(&w))
                            {
                                let _ = emitter.emit_to(emitter.label(), "window-audio", now);
                            }
                        }
                        Ok(())
                    }),
                );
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_args_keep_wry_defaults_and_require_a_user_activation() {
        assert!(BROWSER_ARGS
            .starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection "));
        assert!(BROWSER_ARGS.ends_with(" --autoplay-policy=document-user-activation-required"));
    }

    /// A hidden or minimized window parses at full speed: its panes
    /// acknowledge output as they parse it, and a throttled page would stall
    /// its programs.
    #[test]
    fn a_hidden_window_is_not_throttled() {
        assert!(BROWSER_ARGS
            .split(' ')
            .any(|a| a == "--disable-background-timer-throttling"));
    }

    #[test]
    fn every_sandboxed_frame_runs_out_of_process() {
        assert!(BROWSER_ARGS.contains(" --enable-features=IsolateSandboxedIframes "));
    }

    #[test]
    fn every_configured_window_uses_the_shared_browser_args() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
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
        assert!(
            !watched.0.lock().unwrap().contains("w"),
            "a failed registration must be retried on reload"
        );
        watched
            .register_once("w", || {
                tries += 1;
                Ok::<(), String>(())
            })
            .unwrap();
        watched
            .register_once("w", || {
                tries += 1;
                Ok::<(), String>(())
            })
            .unwrap();
        assert_eq!(
            tries, 2,
            "registered again after the failure, then never twice"
        );
    }

    #[test]
    fn audio_state_reaches_the_frontend_in_camel_case() {
        let json = serde_json::to_string(&AudioState {
            muted: true,
            playing_audio: false,
        })
        .unwrap();
        assert_eq!(json, r#"{"muted":true,"playingAudio":false}"#);
    }
}
