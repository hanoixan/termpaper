//! Window audio (spec 4.4): the browser arguments every window shares, the
//! window mute, and the window's own "playing audio" signal.

/// Every WebviewWindow's browser arguments. Setting them replaces wry's
/// defaults, so they are repeated here; WebView2 refuses windows of one
/// process with different arguments, so every window uses this one string.
/// src/audio/policy.ts and tauri.conf.json repeat it, and the tests keep
/// them equal.
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=document-user-activation-required";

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
}
