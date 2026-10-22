//! No browser surface (reference/designs/no-browser-surface.md): the web
//! engine under every window shows nothing of its own. On Windows (WebView2)
//! each webview's settings turn off, at the source and for every frame in it
//! (the program's pages too): the engine's context menus and accelerator keys
//! (reload, find, print, save, view source, zoom, caret browsing, history),
//! its zoom and pinch and swipe gestures, the link status bubble, autofill and
//! password prompts, its built-in error and crash pages, and its devtools in
//! release builds. Set again at every page load, so a reloaded page keeps them.
//! wry and Tauri expose none of this for macOS (WKWebView) and Linux
//! (WebKitGTK); there the app's documents do what they can themselves
//! (src/context-menu.ts, the page runtime), and the rest is in the
//! sub-project D backlog.

/// Each setting, as `name = value` (what `apply` sets, what `read` reports).
pub const SETTINGS: &[(&str, bool)] = &[
    ("AreDefaultContextMenusEnabled", false),
    ("AreBrowserAcceleratorKeysEnabled", false),
    ("IsStatusBarEnabled", false),
    ("IsZoomControlEnabled", false),
    ("IsPinchZoomEnabled", false),
    ("IsSwipeNavigationEnabled", false),
    ("IsGeneralAutofillEnabled", false),
    ("IsPasswordAutosaveEnabled", false),
    ("IsBuiltInErrorPageEnabled", false),
    ("AreDevToolsEnabled", cfg!(debug_assertions)),
];

#[cfg(windows)]
mod win {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings, ICoreWebView2Settings3, ICoreWebView2Settings4, ICoreWebView2Settings5, ICoreWebView2Settings6,
    };
    use windows::core::{Interface, BOOL};

    pub fn settings(webview: &tauri::webview::PlatformWebview) -> windows::core::Result<ICoreWebView2Settings> {
        unsafe { webview.controller().CoreWebView2()?.Settings() }
    }

    /// Sets one setting by name; false if this WebView2 does not have it.
    pub fn set(s: &ICoreWebView2Settings, name: &str, on: bool) -> windows::core::Result<bool> {
        unsafe {
            match name {
                "AreDefaultContextMenusEnabled" => s.SetAreDefaultContextMenusEnabled(on)?,
                "IsStatusBarEnabled" => s.SetIsStatusBarEnabled(on)?,
                "IsZoomControlEnabled" => s.SetIsZoomControlEnabled(on)?,
                "IsBuiltInErrorPageEnabled" => s.SetIsBuiltInErrorPageEnabled(on)?,
                "AreDevToolsEnabled" => s.SetAreDevToolsEnabled(on)?,
                "AreBrowserAcceleratorKeysEnabled" => match s.cast::<ICoreWebView2Settings3>() {
                    Ok(s) => s.SetAreBrowserAcceleratorKeysEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                "IsGeneralAutofillEnabled" | "IsPasswordAutosaveEnabled" => match s.cast::<ICoreWebView2Settings4>() {
                    Ok(s) if name == "IsGeneralAutofillEnabled" => s.SetIsGeneralAutofillEnabled(on)?,
                    Ok(s) => s.SetIsPasswordAutosaveEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                "IsPinchZoomEnabled" => match s.cast::<ICoreWebView2Settings5>() {
                    Ok(s) => s.SetIsPinchZoomEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                "IsSwipeNavigationEnabled" => match s.cast::<ICoreWebView2Settings6>() {
                    Ok(s) => s.SetIsSwipeNavigationEnabled(on)?,
                    Err(_) => return Ok(false),
                },
                _ => return Ok(false),
            }
        }
        Ok(true)
    }

    /// Reads one setting by name; None if this WebView2 does not have it.
    pub fn get(s: &ICoreWebView2Settings, name: &str) -> windows::core::Result<Option<bool>> {
        let mut v = BOOL::default();
        unsafe {
            match name {
                "AreDefaultContextMenusEnabled" => s.AreDefaultContextMenusEnabled(&mut v)?,
                "IsStatusBarEnabled" => s.IsStatusBarEnabled(&mut v)?,
                "IsZoomControlEnabled" => s.IsZoomControlEnabled(&mut v)?,
                "IsBuiltInErrorPageEnabled" => s.IsBuiltInErrorPageEnabled(&mut v)?,
                "AreDevToolsEnabled" => s.AreDevToolsEnabled(&mut v)?,
                "AreBrowserAcceleratorKeysEnabled" => match s.cast::<ICoreWebView2Settings3>() {
                    Ok(s) => s.AreBrowserAcceleratorKeysEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                "IsGeneralAutofillEnabled" | "IsPasswordAutosaveEnabled" => match s.cast::<ICoreWebView2Settings4>() {
                    Ok(s) if name == "IsGeneralAutofillEnabled" => s.IsGeneralAutofillEnabled(&mut v)?,
                    Ok(s) => s.IsPasswordAutosaveEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                "IsPinchZoomEnabled" => match s.cast::<ICoreWebView2Settings5>() {
                    Ok(s) => s.IsPinchZoomEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                "IsSwipeNavigationEnabled" => match s.cast::<ICoreWebView2Settings6>() {
                    Ok(s) => s.IsSwipeNavigationEnabled(&mut v)?,
                    Err(_) => return Ok(None),
                },
                _ => return Ok(None),
            }
        }
        Ok(Some(v.as_bool()))
    }
}

/// Turns the engine's own surface off for `webview` (every setting of SETTINGS).
pub fn apply(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        let label = webview.label().to_string();
        let _ = webview.with_webview(move |platform| {
            let result = win::settings(&platform).and_then(|s| {
                let mut missing = Vec::new();
                for (name, on) in SETTINGS {
                    if !win::set(&s, name, *on)? {
                        missing.push(*name);
                    }
                }
                Ok(missing)
            });
            match result {
                Ok(missing) if missing.is_empty() => {}
                Ok(missing) => crate::applog::log(&format!("window {label}: this WebView2 has no setting {}", missing.join(", "))),
                Err(e) => crate::applog::log(&format!("window {label}: the engine's settings were not set: {e}")),
            }
        });
    }
    #[cfg(not(windows))]
    let _ = webview;
}

/// Each setting's value now, by name (null where this WebView2 lacks it); for the self-test.
pub async fn read(window: &tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .with_webview(move |platform| {
                let read = win::settings(&platform).map(|s| {
                    SETTINGS
                        .iter()
                        .map(|(name, _)| (name.to_string(), serde_json::json!(win::get(&s, name).ok().flatten())))
                        .collect::<serde_json::Map<_, _>>()
                });
                let _ = tx.send(read.map_err(|e| e.to_string()));
            })
            .map_err(|e| e.to_string())?;
        let map = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(2)))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "the webview did not answer".to_string())??;
        Ok(serde_json::Value::Object(map))
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(serde_json::Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_engine_surface_is_off_and_devtools_only_in_debug_builds() {
        for name in [
            "AreDefaultContextMenusEnabled",
            "AreBrowserAcceleratorKeysEnabled",
            "IsStatusBarEnabled",
            "IsZoomControlEnabled",
            "IsPinchZoomEnabled",
            "IsSwipeNavigationEnabled",
            "IsGeneralAutofillEnabled",
            "IsPasswordAutosaveEnabled",
            "IsBuiltInErrorPageEnabled",
        ] {
            assert_eq!(SETTINGS.iter().find(|(n, _)| *n == name).map(|(_, v)| *v), Some(false), "{name}");
        }
        assert_eq!(SETTINGS.iter().find(|(n, _)| *n == "AreDevToolsEnabled").map(|(_, v)| *v), Some(cfg!(debug_assertions)));
    }

    #[test]
    fn every_window_gets_them_at_every_page_load() {
        let lib = include_str!("lib.rs");
        let hook = &lib[lib.find(".on_page_load(").expect("an on_page_load hook")..];
        let hook = &hook[..hook.find("})").unwrap()];
        assert!(hook.contains("engine::apply(webview)"), "{hook}");
    }
}
